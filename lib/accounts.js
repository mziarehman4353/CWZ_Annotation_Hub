const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const {archived}=require('./visibility');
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
  const {members,deleted,expired}=await availableMemberships(database,account);
  if(!members.length)return{token:accountToken(account),...membershipNotice(account,{deleted,expired})};
  if (!body.memberId && members.length > 1) {
    const projects = members.map(member => ({ memberId: member.id, name: member.project_name, role: member.effective_role || member.role, invitation: !member.account_id }));
    return { projects };
  }
  const member = body.memberId ? members.find(row => row.id === body.memberId) : members[0];
  if (!member) reject('Project access denied.', 403);
  return { token: await enterMembership(database,account,member) };
}
async function availableMemberships(database,account){
  const [linked,byEmail]=await Promise.all([
    database('members',{query:{account_id:`eq.${account.id}`,active:'eq.true'}}),
    database('members',{query:{email:`eq.${account.email.toLowerCase()}`,active:'eq.true'}}),
  ]);
  const candidates=new Map(linked.map(member=>[member.id,member]));
  for(const member of byEmail)if(!member.account_id&&member.invite_expires_at)candidates.set(member.id,member);
  const members=[];let deleted=false,expired=false;
  for(const member of candidates.values()){
    const [project]=await database('projects',{query:{id:`eq.${member.project_id}`,select:'id,name',limit:'1'}});
    const snapshot=project?await database('rpc/research_snapshot',{method:'POST',body:{p_project_id:member.project_id}}):null;
    if(!project||archived(snapshot,'project',member.project_id)){deleted=true;continue;}
    if(archived(snapshot,'member',member.id))continue;
    if(!member.account_id&&!(Date.parse(member.invite_expires_at)>Date.now())){expired=true;continue;}
    const role=snapshot?.events?.filter(event=>event.type==='member_roles_changed'&&event.member_id===member.id).at(-1)?.roles?.join(', ');
    members.push({...member,project_name:project.name,effective_role:role});
  }
  return{members,deleted,expired};
}
function membershipNotice(account,{deleted,expired}){return{accountStatus:expired?'invitation_expired':deleted?'project_deleted':'no_project',account:{email:account.email},message:expired?'Your invitation to the new project has expired. Please ask the administrator to send a new invitation.':deleted?'Your project has been deleted. Kindly ask the administrator to add you to the appropriate project.':'You have no active project assignment. Kindly ask the administrator to add you to the appropriate project.'};}
async function enterMembership(database,account,member){
  if(member.account_id)return session(database,account.id,member.id);
  const token=`SESSION-${crypto.randomBytes(32).toString('base64url')}`;
  try{
    await database('rpc/account_accept_invitation',{method:'POST',body:{p_code_hash:member.code_hash,p_account_id:account.id,p_email:account.email,p_password_hash:account.password_hash,p_replacement_hash:digest(crypto.randomBytes(32).toString('hex')),p_token_hash:digest(token),p_expires_at:new Date(Date.now()+8*60*60*1000).toISOString()}});
    return token;
  }catch(error){
    const [current]=await database('members',{query:{id:`eq.${member.id}`,account_id:`eq.${account.id}`,active:'eq.true',limit:'1'}});
    if(!current)throw error;
    return session(database,account.id,member.id);
  }
}
function accountToken(account){const payload=Buffer.from(JSON.stringify({id:account.id,exp:Date.now()+8*60*60*1000})).toString('base64url');return `ACCOUNT-${payload}.${crypto.createHmac('sha256',account.password_hash).update(`account-notice:${payload}`).digest('base64url')}`;}
async function accountNotice(database,token){
  let payload,signature,account;try{[payload,signature]=token.slice(8).split('.');const parsed=JSON.parse(Buffer.from(payload,'base64url').toString());if(parsed.exp<=Date.now())reject('Your session expired. Sign in again.',401);[account]=await database('accounts',{query:{id:`eq.${parsed.id}`,limit:'1'}});if(!account)reject('Sign in again.',401);const expected=crypto.createHmac('sha256',account.password_hash).update(`account-notice:${payload}`).digest('base64url');if(!signature||signature.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))reject('Sign in again.',401);}catch(error){reject('Your account session expired. Sign in again.',401);}
  const {members,deleted,expired}=await availableMemberships(database,account);
  return members.length?{accountStatus:'project_available',account:{email:account.email},message:'Your project is available. Continue with your email and password to open your project or accept its invitation.'}:membershipNotice(account,{deleted,expired});
}
module.exports = { accept, login, invitation, passwordHash, passwordMatches, accountNotice };
