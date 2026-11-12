const fs = require('node:fs');
const crypto = require('node:crypto');
const file = process.env.LOCAL_DATA_FILE;
const hash = code => crypto.createHash('sha256').update(code).digest('hex');
let store = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { projects: [] };
if (!store.members) {
  const migrated = { projects: [], members: [], records: [], annotations: [] };
  for (const project of store.projects) {
    const { codes = [], records = [], ...settings } = project;
    migrated.projects.push({ ...settings, created_at: new Date().toISOString() });
    const ids = new Map();
    for (const person of codes) {
      const id = crypto.randomUUID(); ids.set(person.code, id);
      migrated.members.push({ id, project_id: project.id, name: person.name, role: person.role, email: person.email || null, active: person.active !== false, code_hash: hash(person.code), created_at: new Date().toISOString() });
    }
    for (const record of records) {
      const { annotations = {}, ...row } = record;
      migrated.records.push({ ...row, project_id: project.id, position: migrated.records.length + 1 });
      for (const [code, label] of Object.entries(annotations)) if (ids.has(code)) migrated.annotations.push({ id: crypto.randomUUID(), project_id: project.id, record_id: row.id, member_id: ids.get(code), label });
    }
  }
  store = migrated;
}
if (!store.datasets) store.datasets = [];
if (!store.research) store.research = {};
for (const table of ['accounts', 'account_sessions', 'account_attempts']) if (!store[table]) store[table] = [];
function save() {
  const temporary = `${file}.tmp`;
  const descriptor = fs.openSync(temporary, 'w');
  try { fs.writeFileSync(descriptor, JSON.stringify(store, null, 2)); fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
  fs.renameSync(temporary, file);
}
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
async function database(path, { method = 'GET', body, query = {}, prefer = '' } = {}) {
  const [table, search] = path.split('?');
  if (search) query = { ...Object.fromEntries(new URLSearchParams(search)), ...query };
  if (table === 'rpc/account_login_attempt') {
    let attempt = store.account_attempts.find(row => row.key === body.p_key);
    if (!attempt) { attempt = { key: body.p_key, since: Date.now(), count: 0 }; store.account_attempts.push(attempt); }
    if (Date.now() - attempt.since >= 15 * 60000) { attempt.since = Date.now(); attempt.count = 0; }
    if (attempt.count >= 20) reject('Too many sign-in attempts. Try again in 15 minutes.', 429);
    attempt.count++; save(); return null;
  }
  if (table === 'rpc/account_accept_invitation') {
    const member = store.members.find(row => row.active && row.code_hash === body.p_code_hash && !row.account_id && Date.parse(row.invite_expires_at) > Date.now());
    if (!member || member.email.toLowerCase() !== body.p_email) reject('Invitation is invalid, expired or already used.', 401);
    const before = structuredClone(store);
    if (!store.accounts.some(account => account.id === body.p_account_id)) {
      if (store.accounts.some(account => account.email === body.p_email)) reject('Account already exists. Sign in with its existing password.', 409);
      store.accounts.push({ id: body.p_account_id, email: body.p_email, password_hash: body.p_password_hash, created_at: new Date().toISOString() });
    }
    member.account_id = body.p_account_id; member.code_hash = body.p_replacement_hash; member.invite_expires_at = null;
    store.account_sessions.push({ id: crypto.randomUUID(), token_hash: body.p_token_hash, account_id: body.p_account_id, member_id: member.id, expires_at: body.p_expires_at });
    try { save(); } catch (error) { store = before; throw error; }
    return null;
  }
  if (table === 'rpc/research_snapshot') {
    return structuredClone(store.research[body.p_project_id] || { revision: 0, schemas: [], submissions: [], answers: [], decisions: [], events: [] });
  }
  if (table === 'rpc/research_export_snapshot') {
    return structuredClone({ research: store.research[body.p_project_id] || { revision: 0, schemas: [], submissions: [], answers: [], decisions: [], events: [] }, project: store.projects.find(row => row.id === body.p_project_id), records: store.records.filter(row => row.project_id === body.p_project_id), datasets: store.datasets.filter(row => row.project_id === body.p_project_id) });
  }
  if (table === 'rpc/research_commit') {
    const snapshot = store.research[body.p_project_id] || { revision: 0, schemas: [], submissions: [], answers: [], decisions: [], events: [] };
    if (snapshot.revision !== body.p_revision) reject('Research data changed. Reload and retry.', 409);
    const next = structuredClone(snapshot);
    for (const key of ['schemas', 'submissions', 'answers', 'decisions', 'events']) next[key].push(...(body.p_writes[key] || []));
    next.revision++;
    store.research[body.p_project_id] = next;
    try { save(); } catch (error) { store.research[body.p_project_id] = snapshot; throw error; }
    return { revision: next.revision };
  }
  if (table === 'rpc/create_project') {
    const project_id = crypto.randomUUID(); const member_id = crypto.randomUUID();
    store.projects.push({ id: project_id, name: body.p_name, guidebook: body.p_guidebook, labels: body.p_labels, created_at: new Date().toISOString() });
    store.members.push({ id: member_id, project_id, name: body.p_lead_name, email: body.p_lead_email, role: 'lead', code_hash: body.p_code_hash, active: true, created_at: new Date().toISOString() });
    save(); return { project_id, member_id };
  }
  if (table === 'rpc/adjudicate_record') {
    const record = store.records.find(row => row.id === body.p_record_id && row.project_id === body.p_project_id);
    if (!record) reject('Record not found.', 404);
    const annotators = store.members.filter(row => row.project_id === body.p_project_id && row.active && row.role === 'annotator');
    if (annotators.length < 2 || !annotators.every(person => store.annotations.some(row => row.record_id === record.id && row.member_id === person.id))) reject('Every annotator must submit before adjudication.', 409);
    record.adjudication = body.p_label; save(); return null;
  }
  const rows = store[table]; if (!rows) reject('Unknown table.');
  const matches = row => Object.entries(query).every(([key, value]) => !String(value).startsWith('eq.') || String(row[key]) === String(value).slice(3));
  let selected = rows.filter(matches);
  if (method === 'GET') {
    if (query.order) { const [key, direction] = query.order.split('.'); selected.sort((a,b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (direction === 'desc' ? -1 : 1)); }
    return selected.slice(Number(query.offset || 0), Number(query.offset || 0) + Number(query.limit || rows.length)).map(row => query.select ? Object.fromEntries(query.select.split(',').map(key => [key, row[key]])) : { ...row });
  }
  if (method === 'PATCH') { selected.forEach(row => Object.assign(row, body)); save(); return selected; }
  if (method === 'DELETE') { store[table] = rows.filter(row => !matches(row));
    const ids = new Set(selected.map(row => row.id));
    if (table === 'projects') {
      for (const child of ['members', 'records', 'annotations', 'datasets']) store[child] = store[child].filter(row => !ids.has(row.project_id));
    }
    if (table === 'datasets') {
      const removed = new Set(store.records.filter(row => ids.has(row.dataset_id)).map(row => row.id));
      store.records = store.records.filter(row => !ids.has(row.dataset_id));
      store.annotations = store.annotations.filter(row => !removed.has(row.record_id));
    }
    if (table === 'records' || table === 'members') store.annotations = store.annotations.filter(row => !ids.has(row[table === 'records' ? 'record_id' : 'member_id']));
    save(); return null; }
  const inserted = [];
  for (const input of Array.isArray(body) ? body : [body]) {
    if (table === 'members' && rows.some(row => row.active && row.project_id === input.project_id && row.email && row.email === input.email)) reject('This email already has active project access.', 409);
    if (table === 'records' && input.external_id && rows.some(row => row.project_id === input.project_id && row.external_id === input.external_id)) reject('This record ID already exists.', 409);
    if (table === 'annotations') {
      if (!store.records.some(row => row.id === input.record_id && row.project_id === input.project_id)) reject('Record not found in this project.', 404);
      const existing = rows.find(row => row.record_id === input.record_id && row.member_id === input.member_id);
      if (existing) { if (!prefer.includes('merge-duplicates')) reject('Already labeled.', 409); Object.assign(existing, input); store.records.find(row => row.id === input.record_id).adjudication = null; inserted.push(existing); continue; }
    }
    const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...(table === 'members' ? { active: true } : {}), ...(table === 'records' ? { position: rows.length + 1, adjudication: null } : {}), ...input };
    if (table === 'annotations') store.records.find(record => record.id === input.record_id).adjudication = null;
    rows.push(row); inserted.push(row);
  }
  save(); return inserted;
}
module.exports = { database };
