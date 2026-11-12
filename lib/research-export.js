const crypto = require('node:crypto');
const zlib = require('node:zlib');
const Papa = require('papaparse');
const { currentSchema, itemOutcome, answersFor, effectiveSnapshot } = require('./research');
const { archived } = require('./visibility');

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const local = [], central = []; let offset = 0;
  for (const [filename, content] of Object.entries(files)) {
    const name = Buffer.from(filename); const data = Buffer.from(content); const compressed = zlib.deflateRawSync(data); const checksum = crc32(data);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8); header.writeUInt16LE(33, 12); header.writeUInt32LE(checksum, 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);
    const directory = Buffer.alloc(46); directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt16LE(0x800, 8); directory.writeUInt16LE(8, 10); directory.writeUInt16LE(33, 14); directory.writeUInt32LE(checksum, 16); directory.writeUInt32LE(compressed.length, 20); directory.writeUInt32LE(data.length, 24); directory.writeUInt16LE(name.length, 28); directory.writeUInt32LE(offset, 42);
    central.push(directory, name); offset += header.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
function csv(rows, columns) { return '\uFEFF' + Papa.unparse({ fields: columns, data: rows.map(row => columns.map(key => { const value = row[key]; return value && typeof value === 'object' ? JSON.stringify(value) : value ?? ''; })) }, { escapeFormulae: true }); }
function researchPackage(snapshot, context, report, { includeSource = false, includeNotes = false, finalOnly = false } = {}) {
  snapshot=effectiveSnapshot(snapshot);
  const pseudonym = value => !value ? null : value === 'admin' ? 'administrator' : `researcher_${crypto.createHash('sha256').update(`${context.project.id}:${value}`).digest('hex').slice(0, 16)}`;
  function redact(value, key) {
    if (['actor_id', 'created_by', 'member_id'].includes(key)) return pseudonym(value);
    if (key === 'annotator_ids') return value.map(pseudonym);
    if (!includeNotes && key === 'notes') return undefined;
    if (Array.isArray(value)) return value.map(item => redact(item));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redact(item, name)]).filter(([, item]) => item !== undefined));
    return value;
  }
  const submissions = snapshot.submissions.map(submission => ({ ...submission, member_id: pseudonym(submission.member_id), ...(includeNotes ? {} : { notes: '' }) }));
  const long = submissions.flatMap(submission => Object.entries(answersFor(snapshot, submission)).map(([field_key, value]) => ({ ...submission, field_key, value })));
  const finals = [], disagreements = [], wide = [], finalDataset = [];
  for (const record of context.records) {
    if(archived(snapshot,'record',record.id)||archived(snapshot,'dataset',record.dataset_id))continue;
    const schema = currentSchema(snapshot, record); if (!schema) continue;
    const selectedContent = schema.text_column && record.source_row && Object.hasOwn(record.source_row, schema.text_column) ? record.source_row[schema.text_column] : record.text;
    const revised=snapshot.events.filter(event=>event.type==='record_revised'&&event.record_id===record.id).at(-1);
    const annotationText = revised ? revised.text : typeof selectedContent === 'object' ? JSON.stringify(selectedContent) : String(selectedContent ?? '');
    const item = itemOutcome(snapshot, schema, record);
    for (const field of item.fields) {
      finals.push({ record_id: record.id, external_id: includeSource ? record.external_id : '', dataset_id: record.dataset_id, schema_id: schema.id, schema_version: schema.version, field_key: field.field, final_value: field.final, resolution_method: field.status, item_finalized: item.finalized, item_status: item.finalization_status, adjudicator_id: pseudonym(field.decision?.actor_id), adjudicated_at: field.decision?.at || '', reason: field.decision?.reason || '' });
      if (['review', 'escalated', 'excluded', 'adjudicated'].includes(field.status)) disagreements.push({ record_id: record.id, schema_id: schema.id, field_key: field.field, status: field.status, values: field.values || field.decision?.original_values?.map(row => row.value) || [], final_value: field.final });
    }
    const row = { record_id: record.id, dataset_id: record.dataset_id, schema_id: schema.id, item_finalized: item.finalized };
    schema.fields.forEach(field => schema.annotator_ids.forEach((member, index) => {
      const submission = submissions.filter(entry => entry.record_id === record.id && entry.schema_id === schema.id && entry.member_id === pseudonym(member)).sort((a, b) => b.revision - a.revision)[0];
      row[`${field.key}_annotator_${index + 1}`] = submission?.status === 'submitted' ? answersFor(snapshot, submission)[field.key] ?? '' : '';
    }));
    item.fields.forEach(field => { row[`${field.field}_final`] = field.final; row[`${field.field}_status`] = field.status; }); wide.push(row);
    if (item.finalized) finalDataset.push({ record_id: record.id, dataset_id: record.dataset_id, schema_id: schema.id, schema_version: schema.version, ...(includeSource ? { external_id: record.external_id || '', text: annotationText, source: record.source_row || {} } : {}), ...Object.fromEntries(item.fields.map(field => [`final_${field.field}`, field.final])) });
  }
  const files = {
    'annotations_long.csv': csv(long, ['id','record_id','schema_id','member_id','revision','status','field_key','value','notes','started_at','submitted_at']),
    'annotations_wide.csv': csv(wide, [...new Set(wide.flatMap(Object.keys))]),
    'final_dataset.csv': csv(finalDataset, [...new Set(['record_id','dataset_id','schema_id','schema_version', ...finalDataset.flatMap(Object.keys)])]),
    'field_results.csv': csv(finals, ['record_id','external_id','dataset_id','schema_id','schema_version','field_key','final_value','resolution_method','item_finalized','item_status','adjudicator_id','adjudicated_at','reason']),
    'disagreements.csv': csv(disagreements, ['record_id','schema_id','field_key','status','values','final_value']),
    'adjudication_log.csv': csv(redact(snapshot.decisions), ['id','record_id','schema_id','field_key','outcome','value','reason','actor_id','at','policy','original_values']),
    'audit_log.csv': csv(redact(snapshot.events), ['id','type','actor_id','at','record_id','schema_id','submission_id','decision_id','reason']),
    'agreement_report.csv': csv((report.statistics || []).flatMap(group => group.fields.map(field => ({ schema_id: group.schema_id, dataset_id: group.dataset_id, stage: group.stage, ...field }))), ['schema_id','dataset_id','stage','key','name','observations','rawAgreement','kappa','fleissKappa','fleissObservations','weightedKappa','weighting','krippendorffAlphaNominal','alphaObservations','alphaRatings','reason','labels','confusionMatrix','submitted_distribution','final_distribution']),
    'quality_report.csv': csv(redact(report.progress || []), ['schema_id','member_id','assigned','completed','answered','checked_reference_fields','correct_reference_fields','reference_accuracy']),
    'schema_versions.json': JSON.stringify(redact(snapshot.schemas), null, 2),
    'research_history.json': JSON.stringify(redact(snapshot), null, 2),
    'codebook.txt': snapshot.schemas.map(schema => `Dataset ${schema.dataset_id} — version ${schema.version}\n${schema.guidebook}\n\n${schema.fields.map(field => `${field.name} (${field.key}, ${field.type}, ${field.required ? 'required' : 'optional'})\n${field.description}\n${field.options.map(option => `${option.value}: ${option.description}`).join('\n')}`).join('\n\n')}`).join('\n\n---\n\n'),
  };
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  files['codebook.html'] = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Research codebook</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:850px;margin:48px auto;padding:24px;color:#18372c}section{break-before:page}pre{white-space:pre-wrap;font:inherit}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccd7d0;padding:8px;text-align:left}@media print{body{margin:0;padding:0}}</style><h1>Versioned research codebook</h1><p>Use your browser's Print command to save this codebook as PDF.</p>${snapshot.schemas.map(schema => `<section><h2>Dataset ${escape(schema.dataset_id)} · version ${schema.version}</h2><p>Stage: ${escape(schema.stage)} · Resolution policy: ${escape(schema.policy)}</p><pre>${escape(schema.guidebook)}</pre>${schema.fields.map(field => `<h3>${escape(field.name)}</h3><p>${escape(field.key)} · ${escape(field.type)} · ${field.required ? 'Required' : 'Optional'}</p><pre>${escape(field.description)}</pre>${field.condition ? `<p>Shown when ${escape(field.condition.field)} equals ${escape(field.condition.equals)}.</p>` : ''}<table><thead><tr><th>Label</th><th>Definition</th></tr></thead><tbody>${field.options.map(option => `<tr><td>${escape(option.value)}</td><td>${escape(option.description)}</td></tr>`).join('')}</tbody></table>`).join('')}</section>`).join('')}</html>`;
  if (includeSource) {
    files['original_dataset.json'] = JSON.stringify(context.records.map(record => ({ record_id: record.id, external_id: record.external_id, dataset_id: record.dataset_id, text: record.text, source: record.source_row || {} })), null, 2);
    files['original_dataset.csv'] = csv(context.records.map(record => ({ record_id: record.id, external_id: record.external_id, dataset_id: record.dataset_id, text: record.text, source: record.source_row || {} })), ['record_id','external_id','dataset_id','text','source']);
  }
  if (finalOnly) for (const name of Object.keys(files)) if (!['final_dataset.csv','agreement_report.csv','codebook.txt','codebook.html','schema_versions.json'].includes(name)) delete files[name];
  const manifest = { format_version: 1, project_id: context.project.id, exported_at: new Date().toISOString(), research_revision: snapshot.revision, frozen: report.frozen, lifecycle: report.lifecycle, datasets: context.datasets.map(dataset => ({ id: dataset.id, version: 1, source_hash: dataset.source_hash || null, import_settings: dataset.import_settings || {} })), schemas: snapshot.schemas.map(schema => ({ id: schema.id, dataset_id: schema.dataset_id, version: schema.version, stage: schema.stage, policy: schema.policy, annotators: schema.annotator_ids.length })), includes_source: includeSource, includes_notes: includeNotes, identities: 'Project-scoped pseudonyms; free text and source content may still contain identifiers', missing_values: 'Missing pairs excluded from reliability; undefined metrics are blank in CSV and null in JSON', unresolved_policy: 'Only finalized items appear in final_dataset.csv. Excluded and pending outcomes remain explicit in field_results.csv; excluded items do not contribute final labels.', statistics_basis: 'Original locked submissions under each current schema, never adjudicated labels', files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, { sha256: crypto.createHash('sha256').update(content).digest('hex'), bytes: Buffer.byteLength(content) }])) };
  files['project_manifest.json'] = JSON.stringify(manifest, null, 2);
  return { bytes: zip(files), manifest };
}
module.exports = { researchPackage, zip, crc32 };
