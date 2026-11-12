const MAX_BYTES = 2 * 1024 * 1024;
const reject = message => { throw Object.assign(new Error(message), { status: 400 }); };
function normalizeRows(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 10000) reject('Import between 1 and 10,000 dataset records.');
  if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) reject('Each imported row must be an object with named columns.');
  const columns = [...new Set(rows.flatMap(Object.keys))];
  if (!columns.length || columns.length > 200) reject('Import between 1 and 200 columns.');
  if (columns.some(key => !key.trim() || ['__proto__', 'prototype', 'constructor'].includes(key))) reject('Invalid column name.');
  return { columns, rows, preview: rows.slice(0, 5) };
}
function checkXlsxArchive(buffer) {
  // Bound declared uncompressed ZIP size before ExcelJS inflates any entries.
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) reject('The XLSX file is not a supported ZIP workbook.');
  const count = buffer.readUInt16LE(end + 10); let offset = buffer.readUInt32LE(end + 16), expanded = 0;
  if (count > 1000 || offset >= end) reject('Workbook archive is too complex.');
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50) reject('Malformed workbook archive.');
    expanded += buffer.readUInt32LE(offset + 24);
    if (expanded > 32 * 1024 * 1024) reject('Expanded workbook exceeds the 32 MB import limit.');
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
}
async function parseUpload(body) {
  const format = String(body.format || '').toLowerCase();
  if (!['json', 'jsonl', 'xlsx'].includes(format)) reject('Choose JSON, JSONL or XLSX.');
  if (format !== 'xlsx') {
    if (typeof body.fileText !== 'string' || Buffer.byteLength(body.fileText) > MAX_BYTES) reject('Dataset files must be 2 MB or smaller.');
    try { return normalizeRows(format === 'json' ? JSON.parse(body.fileText.replace(/^\uFEFF/, '')) : body.fileText.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line))); }
    catch (error) { if (error.status) throw error; reject('Invalid JSON data. JSON must contain an array of objects; JSONL must contain one object per line.'); }
  }
  if (typeof body.fileBase64 !== 'string' || body.fileBase64.length > Math.ceil(MAX_BYTES * 4 / 3)) reject('Workbook must be 2 MB or smaller.');
  const buffer = Buffer.from(body.fileBase64, 'base64'); checkXlsxArchive(buffer);
  const ExcelJS = require('exceljs'); const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(buffer); } catch { reject('Cannot read this workbook. Use an unencrypted XLSX file.'); }
  const sheet = body.sheetName ? workbook.getWorksheet(body.sheetName) : workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 2 || sheet.rowCount > 10001 || sheet.columnCount > 200) reject('Choose a sheet with a header and up to 10,000 data rows and 200 columns.');
  const text = cell => { const value = cell.value; if (value instanceof Date) return value.toISOString(); if (value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)) return value.result ?? ''; return cell.text; };
  const headers = [];
  sheet.getRow(1).eachCell({ includeEmpty: true }, cell => headers.push(String(text(cell) ?? '').trim()));
  if (headers.some(header => !header) || new Set(headers).size !== headers.length) reject('Workbook column headers must be non-empty and unique.');
  const rows = [];
  for (let index = 2; index <= sheet.rowCount; index++) {
    const row = Object.fromEntries(headers.map((header, col) => [header, text(sheet.getRow(index).getCell(col + 1))]));
    if (Object.values(row).some(value => value !== '' && value != null)) rows.push(row);
  }
  return { ...normalizeRows(rows), sheets: workbook.worksheets.map(worksheet => worksheet.name), sheetName: sheet.name };
}
function mapRows(parsed, body) {
  normalizeRows(parsed.rows);
  if (!parsed.columns.includes(body.textColumn)) reject('Choose the dataset content column.');
  if (body.idColumn && (!parsed.columns.includes(body.idColumn) || body.idColumn === body.textColumn)) reject('Choose a separate, valid ID column.');
  const records = parsed.rows.map(row => ({ text: typeof row[body.textColumn] === 'object' ? JSON.stringify(row[body.textColumn]) : String(row[body.textColumn] ?? '').trim(), external_id: body.idColumn ? String(row[body.idColumn] ?? '').trim() : '', source_row: row }));
  if (records.some(record => !record.text || record.text === 'null')) reject('The content column contains missing values. Correct them before importing.');
  if (body.idColumn && records.some(record => !record.external_id)) reject('The selected ID column contains missing IDs.');
  const ids = records.map(record => record.external_id).filter(Boolean);
  if (new Set(ids).size !== ids.length) reject('Duplicate IDs in the selected ID column.');
  return records;
}
module.exports = { parseUpload, mapRows, normalizeRows, checkXlsxArchive };
