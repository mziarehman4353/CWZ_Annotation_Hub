const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.SUPABASE_URL = 'https://database.example';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-database-key';
process.env.ADMIN_PASSWORD = 'test-admin-password';
process.env.EMAIL_PROVIDER = 'gmail';
process.env.GMAIL_USER = 'sender@gmail.com';
process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
process.env.EMAIL_FROM = 'onboarding@resend.dev';
delete process.env.LOCAL_DATA_FILE;
const transports = [];
const messages = [];
let failure;
require('nodemailer').createTransport = options => {
  transports.push(options);
  return { sendMail: async message => {
    messages.push(message);
    if (failure) throw failure;
    return { accepted: [message.to], rejected: [] };
  } };
};
const { handle } = require('../lib/api');
async function call(action, body, cookie, method = 'POST') {
  const result = { headers: {} };
  await handle({ method, query: { action }, headers: { cookie }, body }, {
    status(value) { result.status = value; return this; },
    json(value) { result.body = value; }, setHeader(key, value) { result.headers[key] = value; },
  });
  return result;
}
function mockDatabase() {
  const requests = []; messages.length = 0;
  global.fetch = async (url, options = {}) => {
    assert.ok(String(url).startsWith('https://database.example/'), 'Gmail mode must not call Resend');
    requests.push({ url: String(url), ...options });
    const table = new URL(url).pathname.split('/').pop();
    const body = table === 'projects' ? [{ id: 'project-1', name: 'Test', labels: ['Yes'] }]
      : table === 'members' && options.method === 'POST' ? [{ id: 'member-1' }] : [];
    return { ok: true, text: async () => JSON.stringify(body) };
  };
  return requests;
}
async function invite() {
  const login = await call('admin-login', { password: process.env.ADMIN_PASSWORD });
  return call('admin-invite', { projectId: 'project-1', name: 'Member', email: 'member@example.com' }, login.headers['Set-Cookie'].split(';')[0]);
}
test('Gmail sends invitations and admin notices from the Gmail account with TLS', async () => {
  mockDatabase(); failure = undefined;
  const response = await invite();
  assert.equal(response.status, 201); assert.equal(response.body.sent, true);
  assert.equal(response.body.code, undefined);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].from.address, 'sender@gmail.com');
  assert.equal(messages[0].to, 'member@example.com');
  assert.match(messages[0].text, /HUB-/);
  assert.equal(transports[0].host, 'smtp.gmail.com');
  assert.equal(transports[0].port, 465); assert.equal(transports[0].secure, true);
  assert.equal(transports[0].auth.pass, 'abcdefghijklmnop');
});
for (const [code, expected] of [['EAUTH', /Google App Password/], ['ETIMEDOUT', /connect to Gmail/]]) {
  test(`Gmail ${code} reports a useful error and rolls back the undelivered member`, async () => {
    const requests = mockDatabase(); failure = Object.assign(new Error('secret provider response'), { code });
    const response = await invite();
    assert.equal(response.status, 502); assert.match(response.body.error, expected);
    assert.ok(requests.some(request => request.method === 'DELETE'));
    assert.ok(!JSON.stringify(response.body).includes('secret provider response'));
    assert.ok(!JSON.stringify(response.body).includes('abcdefghijklmnop'));
  });
}
test('admin email status reflects Gmail configuration rather than Resend settings', async () => {
  mockDatabase(); failure = undefined;
  const login = await call('admin-login', { password: process.env.ADMIN_PASSWORD });
  const response = await call('admin-state', null, login.headers['Set-Cookie'].split(';')[0], 'GET');
  assert.equal(response.status, 200);
  assert.equal(response.body.emailProvider, 'gmail');
  assert.equal(response.body.emailConfigured, true);
  assert.equal(response.body.emailTestingMode, false);
});
