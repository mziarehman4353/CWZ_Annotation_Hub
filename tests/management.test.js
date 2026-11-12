const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-management-'));
process.env.LOCAL_DATA_FILE = path.join(folder, 'data.json');
process.env.ADMIN_PASSWORD = 'test-password';
const hash = code => crypto.createHash('sha256').update(code).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE, JSON.stringify({
  projects: [{ id: 'p', name: 'Project', labels: ['Positive', 'Negative'], guidebook: '' }, { id: 'other', name: 'Other', labels: ['Positive'] }],
  members: [{ id: 'a', project_id: 'p', name: 'Annotator', role: 'annotator', active: true, code_hash: hash('annotator') }, { id: 'm', project_id: 'p', role: 'manager', active: true, code_hash: hash('manager') }],
  records: [{ id: 'r', project_id: 'p', text: 'Text', adjudication: 'Positive' }, { id: 'foreign', project_id: 'other', text: 'Other' }], annotations: []
}));
const { handle } = require('../lib/api');
async function call(action, body, code, cookie) {
  const result = { headers: {} };
  await handle({ method: 'POST', query: { action }, body, headers: { 'x-access-code': code, cookie } }, {
    status(status) { result.status = status; return this; }, json(body) { result.body = body; }, setHeader(key, value) { result.headers[key] = value; }
  });
  return result;
}
test('revisions, scoped management and cascaded deletion', async () => {
  try {
    assert.equal((await call('record-delete', { projectId: 'p', recordId: 'r' }, 'annotator')).status, 403);
    assert.equal((await call('record-delete', { projectId: 'other', recordId: 'foreign' }, 'manager')).status, 403);
    assert.equal((await call('annotate', { recordId: 'foreign', label: 'Positive' }, 'annotator')).status, 404);
    assert.equal((await call('annotate', { recordId: 'r', label: 'Positive' }, 'annotator')).status, 200);
    assert.equal((await call('annotate', { recordId: 'r', label: 'Negative' }, 'annotator')).status, 200);
    let data = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE));
    assert.equal(data.annotations.length, 1);
    assert.equal(data.annotations[0].label, 'Negative');
    assert.equal(data.records[0].adjudication, null);
    assert.equal((await call('record-update', { projectId: 'p', recordId: 'r', text: '' }, 'manager')).status, 400);
    assert.equal((await call('record-update', { projectId: 'p', recordId: 'r', text: 'Revised', prediction: 'Positive' }, 'manager')).status, 200);
    assert.equal((await call('member-delete', { projectId: 'p', memberId: 'a' }, 'manager')).status, 403);
    const login = await call('admin-login', { password: process.env.ADMIN_PASSWORD });
    const cookie = login.headers['Set-Cookie'].split(';')[0];
    assert.equal((await call('member-update', { projectId: 'p', memberId: 'a', name: 'Updated', email: 'updated@example.com' }, null, cookie)).status, 200);
    assert.equal((await call('import-rows', { projectId: 'p', records: ['Not allowed'], labels: ['Yes'] }, 'annotator')).status, 403);
    assert.equal((await call('import-rows', { projectId: 'p', records: ['Invalid labels'], labels: [] }, 'manager')).status, 400);
    const imported = await call('import-rows', { projectId: 'p', datasetName: 'Sentiment', labels: ['Positive', 'Neutral', 'Negative'], records: ['Great service', 'Average service'] }, 'manager');
    assert.equal(imported.status, 201);
    data = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE));
    const sentimentRecord = data.records.find(row => row.dataset_id === imported.body.datasetId);
    assert.equal((await call('annotate', { recordId: sentimentRecord.id, label: 'Neutral' }, 'annotator')).status, 200);
    const second = await call('import-csv', { projectId: 'p', datasetName: 'Topics', labels: ['Sports', 'Science'], csvText: 'text\nA football match', textColumn: 'text' }, null, cookie);
    assert.equal(second.status, 201);
    data = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE));
    const topicRecord = data.records.find(row => row.dataset_id === second.body.datasetId);
    assert.equal((await call('annotate', { recordId: topicRecord.id, label: 'Neutral' }, 'annotator')).status, 400);
    assert.equal((await call('annotate', { recordId: topicRecord.id, label: 'Sports' }, 'annotator')).status, 200);
    assert.equal((await call('offline-import', { csvText: `record_id,label\n${topicRecord.id},Science` }, 'annotator')).body.imported, 1);
    assert.equal((await call('dataset-update', { projectId: 'p', datasetId: imported.body.datasetId, datasetName: 'Renamed sentiment', labels: ['Positive', 'Neutral', 'Negative', 'Mixed'] }, 'manager')).status, 200);
    assert.equal((await call('dataset-update', { projectId: 'p', datasetId: imported.body.datasetId, datasetName: 'Sentiment', labels: ['Positive'] }, 'manager')).status, 409);
    assert.equal((await call('dataset-delete', { projectId: 'other', datasetId: imported.body.datasetId }, 'manager')).status, 403);
    assert.equal((await call('dataset-delete', { projectId: 'p', datasetId: second.body.datasetId }, null, cookie)).status, 200);
    data = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE));
    assert.ok(data.records.some(row => row.dataset_id === imported.body.datasetId));
    assert.ok(!data.records.some(row => row.dataset_id === second.body.datasetId));
    assert.ok(!data.annotations.some(row => row.record_id === topicRecord.id));
    assert.equal((await call('dataset-clear', { projectId: 'p' }, 'manager')).status, 200);
    data = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE));
    assert.equal(data.annotations.length, 0);
    assert.deepEqual(data.records.map(r => r.id), ['foreign']);
    assert.equal((await call('project-delete', { projectId: 'p' }, null, cookie)).status, 200);
    data = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE));
    assert.equal(data.members.length, 0);
    assert.deepEqual(data.projects.map(p => p.id), ['other']);
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
