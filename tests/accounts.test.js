const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-accounts-'));
process.env.LOCAL_DATA_FILE = path.join(folder, 'data.json');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE, JSON.stringify({
  projects: [{ id: 'p', name: 'First', labels: ['Yes'] }, { id: 'q', name: 'Second', labels: ['Yes'] }],
  members: [
    { id: 'a', project_id: 'p', name: 'A', email: 'a@example.com', role: 'annotator', code_hash: hash('invite-one'), active: true, invite_expires_at: new Date(Date.now() + 600000).toISOString() },
    { id: 'b', project_id: 'q', name: 'A', email: 'a@example.com', role: 'annotator', code_hash: hash('invite-two'), active: true, invite_expires_at: new Date(Date.now() + 600000).toISOString() },
    { id: 'expired', project_id: 'p', name: 'Expired', email: 'old@example.com', role: 'annotator', code_hash: hash('expired'), active: true, invite_expires_at: '2020-01-01T00:00:00Z' },
  ], records: [], datasets: [], annotations: [],
}));
const { handle } = require('../lib/api');
const { database } = require('../lib/local-db');
async function call(action, body = {}, token, method = 'POST') {
  const result = {};
  await handle({ method, query: { action }, body, headers: { 'x-access-code': token } }, { status(status) { result.status = status; return this; }, json(body) { result.body = body; }, setHeader() {} });
  return result;
}
test('single-use expiring invitations establish accounts with scoped revocable sessions', async () => {
  try {
    assert.equal((await call('login', { code: 'expired' })).status, 401);
    assert.equal((await call('state', {}, 'invite-one', 'GET')).status, 401, 'invitation is not a permanent login credential');
    const pending = await call('login', { code: 'invite-one' });
    assert.equal(pending.body.invitation.email, 'a@example.com');
    assert.equal((await call('account-accept', { code: 'invite-one', password: 'short' })).status, 400);
    const accepted = await call('account-accept', { code: 'invite-one', password: 'A strong research password' });
    assert.equal(accepted.status, 200);
    assert.match(accepted.body.token, /^SESSION-/);
    assert.equal(accepted.body.data.project.id, 'p');
    assert.equal((await call('account-accept', { code: 'invite-one', password: 'A strong research password' })).status, 401);
    assert.equal((await call('account-login', { email: 'a@example.com', password: 'wrong' })).status, 401);
    assert.equal((await call('account-accept', { code: 'invite-two', password: 'Different password long enough' })).status, 401, 'existing account password is required');
    assert.equal((await call('account-accept', { code: 'invite-two', password: 'A strong research password' })).status, 200);
    const selection = await call('account-login', { email: 'a@example.com', password: 'A strong research password' });
    assert.equal(selection.body.projects.length, 2);
    const login = await call('account-login', { email: 'a@example.com', password: 'A strong research password', memberId: 'b' });
    assert.equal(login.body.data.project.id, 'q');
    await call('account-logout', {}, login.body.token);
    assert.equal((await call('state', {}, login.body.token, 'GET')).status, 401);
    const firstToken = accepted.body.token;
    await database('members', { method: 'PATCH', query: { id: 'eq.a' }, body: { active: false } });
    assert.equal((await call('state', {}, firstToken, 'GET')).status, 401);
    const data = JSON.parse(fs.readFileSync(process.env.LOCAL_DATA_FILE));
    assert.equal(data.accounts.length, 1);
    assert.ok(!JSON.stringify(data).includes('A strong research password'));
    assert.ok(!JSON.stringify(data).includes(firstToken));
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
