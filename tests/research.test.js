const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-research-'));
process.env.LOCAL_DATA_FILE = path.join(folder, 'data.json');
process.env.ADMIN_PASSWORD = 'research-test';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE, JSON.stringify({
  projects: [{ id: 'p', name: 'NPC research', labels: ['Y', 'N'], guidebook: 'Legacy guide' }, { id: 'foreign', name: 'Foreign', labels: ['Y'] }],
  members: ['manager', 'a', 'b'].map(id => ({ id, project_id: 'p', role: id === 'manager' ? 'manager' : 'annotator', name: id, active: true, code_hash: hash(id) })),
  datasets: [{ id: 'd', project_id: 'p', name: 'NPC messages', labels: ['Y', 'N'] }],
  records: [{ id: 'r1', dataset_id: 'd', project_id: 'p', text: 'Explain networks', source_row: { history: 'Earlier conversation', hidden: 'DO NOT EXPOSE' } }, { id: 'r2', dataset_id: 'd', project_id: 'p', text: 'Second item' }],
  annotations: [],
}));
const { handle } = require('../lib/api');
const { database } = require('../lib/local-db');
const { validateFields, validateValues } = require('../lib/research');
const fields = ['intent', 'safety', 'complexity', 'policy', 'animation', 'context'].map(key => ({ key, name: key, type: 'single', required: true, options: [{ value: 'A', description: 'First answer' }, { value: 'B', description: 'Second answer' }, { value: 'C', description: 'Third answer' }] }));
const values = Object.fromEntries(fields.map(field => [field.key, 'A']));
async function call(action, body = {}, code = 'manager', method = 'POST', query = {}) {
  const result = { headers: {} };
  await handle({ method, query: { action, ...query }, body, headers: { 'x-access-code': code } }, {
    status(status) { result.status = status; return this; }, json(body) { result.body = body; }, send(body) { result.body = body; }, setHeader(key, value) { result.headers[key] = value; },
  });
  return result;
}
function unzip(buffer) {
  const files = {}; let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18), nameSize = buffer.readUInt16LE(offset + 26), extraSize = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameSize).toString();
    const start = offset + 30 + nameSize + extraSize;
    files[name] = zlib.inflateRawSync(buffer.subarray(start, start + size)).toString(); offset = start + size;
  }
  return files;
}

test('complete multi-field workflow, isolation, locks, history, package and frozen sources', async () => {
  try {
    assert.equal((await call('research-publish', { datasetId: 'd', fields, annotatorIds: ['a', 'b'] }, 'a')).status, 403);
    assert.equal((await call('research-publish', { projectId: 'foreign', datasetId: 'd', fields, annotatorIds: ['a', 'b'] })).status, 403);
    const published = await call('research-publish', { datasetId: 'd', fields, annotatorIds: ['a', 'b'], guidebook: 'Version one rules', contextColumns: ['history'] });
    assert.equal(published.status, 200); const schemaId = published.body.schema.id;
    const save = (recordId, answers, extra = {}, member = 'a') => call('research-save', { recordId, schemaId, values: answers, submit: true, codebookAcknowledged: true, ...extra }, member);
    assert.equal((await save('r1', { intent: 'A' })).status, 400, 'all required questions enforced');
    assert.equal((await save('r1', values, { codebookAcknowledged: false })).status, 400);
    const draft = await save('r1', { intent: 'A' }, { submit: false });
    assert.equal(draft.status, 200);
    assert.equal((await save('r1', values)).status, 409, 'stale revision rejected');
    assert.equal((await save('r1', values, { revision: 1 })).status, 200);
    assert.equal((await save('r1', values, { revision: 2 })).status, 409, 'submitted answer locked');
    const own = await call('state', {}, 'a', 'GET');
    assert.equal(own.body.research.items[0].submission.values.intent, 'A');
    assert.equal(own.body.research.decisions, undefined);
    assert.equal(own.body.research.statistics, undefined);
    assert.deepEqual(own.body.project.records[0].context, { history: 'Earlier conversation' });
    assert.ok(!JSON.stringify(own.body).includes('DO NOT EXPOSE'));
    const blind = await call('state', {}, 'b', 'GET');
    assert.equal(blind.body.research.items[0].submission, null);
    assert.ok(!JSON.stringify(blind.body.research).includes('Version one rules"},"'), 'other answers absent');
    assert.equal((await call('annotate', { recordId: 'r1', label: 'Y' }, 'b')).status, 409);
    assert.equal((await call('record-delete', { recordId: 'r1', projectId: 'p' })).status, 409);
    assert.equal((await call('research-decide', { recordId: 'r1', schemaId, fieldKey: 'safety', value: 'C', reason: 'Test' })).status, 409, 'cannot adjudicate incomplete item');
    assert.equal((await save('r1', { ...values, safety: 'B', complexity: 'B' }, {}, 'b')).status, 200);
    let report = (await call('research-state')).body;
    let item = report.items.find(row => row.record_id === 'r1');
    assert.equal(item.fields.filter(field => field.status === 'agreed').length, 4);
    assert.equal(item.fields.filter(field => field.status === 'review').length, 2);
    assert.equal(item.finalized, false);
    assert.equal(report.workload[0].total_answers, 24);
    assert.equal(report.statistics[0].fields[1].rawAgreement, 0);
    assert.equal((await call('research-decide', { recordId: 'r1', schemaId, fieldKey: 'safety', value: 'C' })).status, 400, 'reason required');
    assert.equal((await call('research-decide', { recordId: 'r1', schemaId, fieldKey: 'safety', value: 'C', reason: 'Third label fits the codebook' }, 'a')).status, 403);
    assert.equal((await call('research-decide', { recordId: 'r1', schemaId, fieldKey: 'safety', value: 'C', reason: 'Third label fits the codebook' })).status, 200);
    assert.equal((await call('research-decide', { recordId: 'r1', schemaId, fieldKey: 'complexity', value: 'C', reason: 'Reviewed complexity' })).status, 200);
    report = (await call('research-state')).body;
    assert.equal(report.items[0].finalized, true);
    assert.equal(report.statistics[0].fields[1].rawAgreement, 0, 'adjudication does not change original agreement');
    assert.equal((await call('research-freeze')).status, 409, 'unfinished second item prevents freeze');
    assert.equal((await save('r2', values, { codebookAcknowledged: false })).status, 200, 'codebook acknowledgement applies across records of this schema');
    assert.equal((await call('research-reopen', { recordId: 'r2', schemaId, memberId: 'a', reason: 'Correct annotation' })).status, 200);
    assert.equal((await save('r2', { ...values, intent: 'B' }, { revision: 2 })).status, 200);
    assert.equal((await save('r2', { ...values, intent: 'B' }, {}, 'b')).status, 200);
    assert.equal((await call('research-publish', { datasetId: 'd', fields, annotatorIds: ['a', 'b'] })).status, 409, 'schema version requires explicit reannotation');
    const snapshot = await database('rpc/research_snapshot', { body: { p_project_id: 'p' } });
    assert.ok(snapshot.events.some(event => event.type === 'item_finalized'));
    assert.equal(snapshot.answers.filter(row => row.submission_id === snapshot.submissions.find(row => row.record_id === 'r1' && row.member_id === 'a' && row.status === 'submitted').id).find(row => row.field_key === 'safety').value, 'A');
    assert.equal((await call('research-package', {}, 'a', 'GET')).status, 403);
    const output = await call('research-package', {}, 'manager', 'GET');
    assert.equal(output.status, 200);
    const files = unzip(output.body);
    const manifest = JSON.parse(files['project_manifest.json']);
    assert.equal(manifest.includes_source, false);
    assert.equal(files['original_dataset.json'], undefined);
    for (const [name, metadata] of Object.entries(manifest.files)) assert.equal(hash(files[name]), metadata.sha256, name);
    assert.ok(!files['research_history.json'].includes('"member_id": "a"'));
    assert.equal((await call('research-freeze')).status, 200);
    assert.equal((await call('research-reopen', { recordId: 'r2', schemaId, memberId: 'a', reason: 'Frozen edit' })).status, 409);
    assert.equal((await call('dataset-clear', { projectId: 'p' })).status, 409);
    const sourceOutput = await call('research-package', {}, 'manager', 'GET', { includeSource: '1' });
    assert.equal(sourceOutput.status, 200);
    assert.match(unzip(sourceOutput.body)['original_dataset.json'], /Explain networks/);
    const persisted = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE));
    assert.equal(persisted.research.p.events.filter(event => event.type === 'research_exported').length, 2);
    await assert.rejects(database('rpc/research_commit', { body: { p_project_id: 'p', p_revision: 0, p_writes: {} } }), /changed/);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

test('field validation supports optional, numerical, boolean and set-valued questions', () => {
  const fields = validateFields([{ key: 'yes', type: 'boolean' }, { key: 'score', type: 'number', min: 0, max: 10 }, { key: 'tags', type: 'multiple', options: ['X', 'Y'] }, { key: 'note', type: 'text', required: false }]);
  assert.deepEqual(validateValues({ fields }, { yes: false, score: 0, tags: ['Y', 'X'] }, true), { yes: false, score: 0, tags: ['X', 'Y'] });
  assert.throws(() => validateValues({ fields }, { yes: false, score: 11, tags: ['X'] }, true), /number/);
  assert.throws(() => validateFields([{ key: 'duplicate', options: ['A'] }, { key: 'duplicate', options: ['A'] }]), /unique/);
});
