const { test } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { parseUpload, mapRows } = require('../lib/imports');
test('JSON and JSONL preserve source context, Unicode and zero-valued identifiers', async () => {
  const text = JSON.stringify([{ item: 0, message: 'こんにちは', context: { previous: 'Hello' } }]);
  const parsed = await parseUpload({ format: 'json', fileText: text });
  assert.equal(mapRows(parsed, { textColumn: 'message', idColumn: 'item' })[0].external_id, '0');
  assert.deepEqual(parsed.rows[0].context, { previous: 'Hello' });
  assert.equal((await parseUpload({ format: 'jsonl', fileText: text.slice(1, -1) })).rows.length, 1);
  await assert.rejects(parseUpload({ format: 'jsonl', fileText: '{broken}' }), /Invalid JSON/);
  assert.throws(() => mapRows({ columns: ['text'], rows: [{ text: '' }] }, { textColumn: 'text' }), /missing/);
  assert.throws(() => mapRows({ columns: ['id','text'], rows: [{ id: 'same', text: 'A' }, { id: 'same', text: 'B' }] }, { textColumn: 'text', idColumn: 'id' }), /Duplicate/);
});
test('XLSX import previews selectable sheets and does not evaluate formulas', async () => {
  const workbook = new ExcelJS.Workbook(); const sheet = workbook.addWorksheet('Messages');
  sheet.addRow(['id', 'utterance', 'history']); sheet.addRow([0, 'A multilingual message: مرحبا', 'Previous']); sheet.addRow([1, { formula: '1+1', result: 2 }, 'Earlier']);
  const second = workbook.addWorksheet('Other'); second.addRow(['text']); second.addRow(['Another item']);
  const fileBase64 = Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64');
  const parsed = await parseUpload({ format: 'xlsx', fileBase64 });
  assert.deepEqual(parsed.sheets, ['Messages','Other']);
  assert.equal(parsed.rows[1].utterance, 2);
  assert.equal(mapRows(parsed, { textColumn: 'utterance', idColumn: 'id' })[0].external_id, '0');
  assert.equal((await parseUpload({ format: 'xlsx', fileBase64, sheetName: 'Other' })).rows[0].text, 'Another item');
  await assert.rejects(parseUpload({ format: 'xlsx', fileBase64: Buffer.from('not a workbook').toString('base64') }), /supported ZIP/);
});
