const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const reject = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
async function passwordHash(password, salt = crypto.randomBytes(16).toString('hex')) {
  const value = await scrypt(password, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt}$${value.toString('hex')}`;
}
async function passwordMatches(password, hash) {
  const parts = String(hash || '').split('$');
  const candidate = await passwordHash(password, parts[1] || '00000000000000000000000000000000');
  const expected = Buffer.from(String(hash || '')); const actual = Buffer.from(candidate);
  return parts[0] === 'scrypt' && actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) reject('Use a password between 12 and 256 characters.');
}
async function invitation(database, code) {
  if (typeof code !== 'string' || !code.trim()) reject('Enter your invitation code.');
  const [member] = await database('members', { query: { select: 'id,project_id,name,email,role,active,invite_expires_at,account_id', code_hash: `eq.${digest(code.trim())}`, active: 'eq.true', limit: '1' } });
  if (!member?.invite_expires_at || member.account_id || Date.parse(member.invite_expires_at) <= Date.now()) reject('This invitation is invalid, expired or already used.', 401);
  return member;
}
async function session(database, accountId, memberId) {
  const token = `SESSION-${crypto.randomBytes(32).toString('base64url')}`;
  await database('account_sessions', { method: 'POST', body: { token_hash: digest(token), account_id: accountId, member_id: memberId, expires_at: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString() } });
  return token;
}
async function accept(database, body) {
  validatePassword(body.password);
  const member = await invitation(database, body.code);
  if (!member.email) reject('This invitation needs an email address. Contact the project manager.');
  const email = member.email.toLowerCase();
  await database('rpc/account_login_attempt', { method: 'POST', body: { p_key: digest(email) } });
  const [existing] = await database('accounts', { query: { email: `eq.${email}`, limit: '1' } });
  if (existing && !(await passwordMatches(body.password, existing.password_hash))) reject('An account already exists for this invitation email. Enter its existing password.', 401);
  const accountId = existing?.id || crypto.randomUUID();
  const token = `SESSION-${crypto.randomBytes(32).toString('base64url')}`;
  await database('rpc/account_accept_invitation', { method: 'POST', body: {
    p_code_hash: digest(body.code.trim()), p_account_id: accountId, p_email: email,
    p_password_hash: existing?.password_hash || await passwordHash(body.password),
    p_replacement_hash: digest(crypto.randomBytes(32).toString('hex')),
    p_token_hash: digest(token), p_expires_at: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
  } });
  return token;
}
async function login(database, body) {
  const email = String(body.email || '').trim().toLowerCase();
  if (!email || typeof body.password !== 'string' || body.password.length > 256) reject('Enter your email and password.', 401);
  await database('rpc/account_login_attempt', { method: 'POST', body: { p_key: digest(email) } });
  const [account] = await database('accounts', { query: { email: `eq.${email}`, limit: '1' } });
  if (!(await passwordMatches(body.password, account?.password_hash))) reject('Email or password was not recognized.', 401);
  const members = await database('members', { query: { account_id: `eq.${account.id}`, active: 'eq.true' } });
  if (!members.length) reject('This account has no active project access.', 403);
  if (!body.memberId && members.length > 1) {
    const projects = await Promise.all(members.map(async member => { const [project] = await database('projects', { query: { id: `eq.${member.project_id}`, select: 'name', limit: '1' } }); return { memberId: member.id, name: project?.name || 'Project', role: member.role }; }));
    return { projects };
  }
  const member = body.memberId ? members.find(row => row.id === body.memberId) : members[0];
  if (!member) reject('Project access denied.', 403);
  return { token: await session(database, account.id, member.id) };
}
module.exports = { accept, login, invitation, passwordHash, passwordMatches };
