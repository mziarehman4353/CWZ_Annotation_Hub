const crypto = require('node:crypto');
const Papa = require('papaparse');
const mammoth = require('mammoth');
const pdfParse = require('pdf-parse');
const { datasetStatistics } = require('./statistics');
const research = require('./research');
const { researchPackage } = require('./research-export');
const accounts = require('./accounts');
const { parseUpload, mapRows } = require('./imports');
const { permissionsFor } = require('./permissions');
const { archived } = require('./visibility');

const SUPABASE_URL = process.env.SUPABASE_URL?.replace(/\/$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mziarehman4353@gmail.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const EMAIL_FROM = process.env.EMAIL_FROM;
const EMAIL_PROVIDER = (process.env.EMAIL_PROVIDER || 'resend').trim().toLowerCase();
const GMAIL_USER = (process.env.GMAIL_USER || ADMIN_EMAIL).trim();
const GMAIL_APP_PASSWORD = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s/g, '');
let gmailTransport;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

function ensureConfigured() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    const error = new Error('Hosted database is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel.');
    error.status = 503;
    throw error;
  }
}

async function database(path, { method = 'GET', body, query = {}, prefer } = {}) {
  if (process.env.LOCAL_DATA_FILE) return require('./local-db').database(path, { method, body, query, prefer });
  ensureConfigured();
  const url = new URL(`${SUPABASE_URL}/rest/v1/${path}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    Accept: 'application/json',
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers.Prefer = prefer || 'return=representation';
  }
  const response = await fetch(url, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let result;
  try { result = text ? JSON.parse(text) : null; }
  catch { result = text; }
  if (!response.ok) {
    const error = new Error(result?.message || result?.error || 'Database request failed.');
    error.status = response.status;
    error.code = result?.code;
    throw error;
  }
  return result;
}

async function rpc(name, body) {
  return database(`rpc/${name}`, { method: 'POST', body });
}

async function researchSnapshot(projectId) {
  try { return research.effectiveSnapshot(await rpc('research_snapshot', { p_project_id: projectId })); }
  catch (error) { if (['PGRST202', '42883', '42P01'].includes(error.code)) return null; throw error; }
}

async function ensureAnnotatorWork(member, onlyIfUnassigned=true) {
  for(let attempt=0;attempt<4;attempt++){
    const snapshot=await researchSnapshot(member.project_id);
    if(!snapshot?.schemas?.length||snapshot.events.some(event=>event.type==='project_frozen')||archived(snapshot,'project',member.project_id)||archived(snapshot,'member',member.id))return snapshot;
    const effective=permissionsFor(member,snapshot);if(!effective.permissions.annotate||member.active===false)return snapshot;
    const schemas=snapshot.schemas.filter(schema=>!snapshot.schemas.some(other=>other.dataset_id===schema.dataset_id&&other.version>schema.version)&&!archived(snapshot,'dataset',schema.dataset_id));
    if(onlyIfUnassigned&&schemas.some(schema=>schema.annotator_ids.includes(member.id)))return snapshot;
    const missing=schemas.filter(schema=>!schema.annotator_ids.includes(member.id));if(!missing.length)return snapshot;
    const at=new Date().toISOString();
    const events=missing.map(schema=>({id:crypto.randomUUID(),project_id:member.project_id,type:'schema_annotator_assigned',schema_id:schema.id,member_id:member.id,actor_id:member.id,at,reason:'Project annotator assigned to published datasets during onboarding.'}));
    try{await rpc('research_commit',{p_project_id:member.project_id,p_revision:snapshot.revision,p_writes:{events}});return research.effectiveSnapshot({...snapshot,revision:snapshot.revision+1,events:[...snapshot.events,...events]});}
    catch(error){if(attempt===3||!['P0001','409'].includes(String(error.code||error.status)))throw error;}
  }
}

async function allProjectRows(table, projectId, select, extra = {}) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const page = await database(table, { query: { project_id: `eq.${projectId}`, order: 'id.asc', offset: String(offset), limit: '500', ...(select ? { select } : {}), ...extra } });
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}

function hashCode(code) {
  return crypto.createHash('sha256').update(code.trim()).digest('hex');
}

function createAccessCode() {
  return `HUB-${crypto.randomBytes(24).toString('base64url').toUpperCase()}`;
}

async function authenticate(code) {
  if (typeof code !== 'string' || !code.trim()) {
    const error = new Error('Enter an access code.');
    error.status = 401;
    throw error;
  }
  if (code.startsWith('SESSION-')) {
    const [session] = await database('account_sessions', { query: { token_hash: `eq.${hashCode(code)}`, limit: '1' } });
    if (!session || Date.parse(session.expires_at) <= Date.now()) throw Object.assign(new Error('Your session expired. Sign in again.'), { status: 401 });
    const [member] = await database('members', { query: { select: 'id,project_id,name,email,role,active,account_id', id: `eq.${session.member_id}`, active: 'eq.true', limit: '1' } });
    if (!member || member.account_id !== session.account_id) throw Object.assign(new Error('Project access has been revoked.'), { status: 401 });
    return permissionsFor({ ...member, code }, await researchSnapshot(member.project_id));
  }
  const members = await database('members', {
    query: {
      select: 'id,project_id,name,email,role,active,invite_expires_at',
      code_hash: `eq.${hashCode(code)}`,
      active: 'eq.true',
      limit: '1',
    },
  });
  if (!members.length) {
    const error = new Error('That access code was not recognized.');
    error.status = 401;
    throw error;
  }
  if (members[0].invite_expires_at) throw Object.assign(new Error('Accept this invitation and create an account before continuing.'), { status: 401 });
  return permissionsFor({ ...members[0], code: code.trim() }, await researchSnapshot(members[0].project_id));
}

function accessCodeFromRequest(request) {
  const header = request.headers['x-access-code'];
  return Array.isArray(header) ? header[0] : header;
}

async function requireMember(request) {
  const member = await authenticate(accessCodeFromRequest(request));
  const snapshot = await researchSnapshot(member.project_id);
  if(archived(snapshot,'project',member.project_id)||archived(snapshot,'member',member.id)) throw Object.assign(new Error('Your project access has been removed.'),{status:403});
  return member;
}

function safeEqual(left, right) {
  const leftBytes = Buffer.from(String(left));
  const rightBytes = Buffer.from(String(right));
  return leftBytes.length === rightBytes.length && crypto.timingSafeEqual(leftBytes, rightBytes);
}

function signAdminSession(expiresAt) {
  const payload = Buffer.from(JSON.stringify({ exp: expiresAt })).toString('base64url');
  const signature = crypto.createHmac('sha256', ADMIN_PASSWORD).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function adminSessionIsValid(request) {
  if (!ADMIN_PASSWORD) return false;
  const cookies = String(request.headers.cookie || '').split(';');
  const cookie = cookies.map((part) => part.trim()).find((part) => part.startsWith('annotation_admin='));
  if (!cookie) return false;
  const token = cookie.slice('annotation_admin='.length);
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;
  const expected = crypto.createHmac('sha256', ADMIN_PASSWORD).update(payload).digest('base64url');
  if (!safeEqual(signature, expected)) return false;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Date.now(); }
  catch { return false; }
}

function requireAdmin(request) {
  if (!adminSessionIsValid(request)) {
    const error = new Error('Admin login required.');
    error.status = 401;
    throw error;
  }
}

function canManageProject(member) {
  return member.permissions ? member.permissions.manage : member.role === 'lead' || member.role === 'manager';
}

function canReport(member) { return member.permissions ? member.permissions.reports : canManageProject(member); }

function requireProjectManager(member) {
  if (!canManageProject(member)) {
    const error = new Error('Project manager access is required.');
    error.status = 403;
    throw error;
  }
}

function emailIsConfigured() {
  if (EMAIL_PROVIDER === 'gmail') return Boolean(GMAIL_USER && GMAIL_APP_PASSWORD);
  return EMAIL_PROVIDER === 'resend' && Boolean(RESEND_API_KEY && EMAIL_FROM);
}

function requireEmailProvider() {
  if (!emailIsConfigured()) {
    const error = new Error(EMAIL_PROVIDER === 'gmail'
      ? 'Gmail delivery is not configured. Set GMAIL_USER and GMAIL_APP_PASSWORD in Vercel, then redeploy.'
      : 'Email delivery is not configured. Set EMAIL_PROVIDER to gmail with GMAIL_USER and GMAIL_APP_PASSWORD, or configure RESEND_API_KEY and EMAIL_FROM.');
    error.status = 503; error.publicMessage = error.message; throw error;
  }
}

async function sendGmail(to, subject, text) {
  if (!gmailTransport) {
    gmailTransport = require('nodemailer').createTransport({
      host: 'smtp.gmail.com', port: 465, secure: true,
      auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
      disableFileAccess: true, disableUrlAccess: true,
    });
  }
  try {
    const result = await gmailTransport.sendMail({ from: { name: 'Annotation Hub', address: GMAIL_USER }, to, subject, text });
    if (result.rejected?.length || !result.accepted?.length) {
      throw Object.assign(new Error('Recipient rejected'), { code: 'EENVELOPE' });
    }
  } catch (cause) {
    let message = 'Gmail could not send this invitation. Check the sender account and try again.';
    if (cause.code === 'EAUTH') message = 'Gmail rejected the login. Enable Google 2-Step Verification and use a Google App Password in GMAIL_APP_PASSWORD, then redeploy. Your regular Gmail password will not work.';
    else if (['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'EDNS'].includes(cause.code)) message = 'The app could not connect to Gmail. Retry shortly and check whether Google blocked the server connection.';
    else if (cause.responseCode === 421 || cause.responseCode === 454) message = 'Gmail temporarily limited sending. Wait before retrying and check your account sending limits.';
    else if (cause.code === 'EENVELOPE') message = 'Gmail rejected the recipient. Check the member email address and try again.';
    const error = new Error(message); error.status = 502; error.publicMessage = message;
    console.error('Gmail delivery failed:', { code: cause.code, responseCode: cause.responseCode });
    throw error;
  }
}

async function sendEmail(to, subject, text) {
  requireEmailProvider();
  if (EMAIL_PROVIDER === 'gmail') return sendGmail(to, subject, text);
  let response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: EMAIL_FROM, to: [to], subject, text }),
    });
  } catch {
    const error = new Error('Email delivery service could not be reached. Try again shortly.');
    error.status = 502; error.publicMessage = error.message; throw error;
  }
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    const providerMessage = String(details.message || details.error || '').toLowerCase();
    let message = 'Email delivery was rejected. Check your sender verification and Resend account configuration.';
    if (/only.*(testing|test).*email|own email address/.test(providerMessage)) {
      message = 'Resend is in testing mode and can only email the account owner. Verify your own domain in Resend, then set EMAIL_FROM in Vercel to an address on that verified domain and redeploy before inviting other members.';
    } else if (/domain.*(not verified|not.*verif)|verify.*domain/.test(providerMessage)) {
      message = 'The sender domain is not verified in Resend. Verify the domain, set EMAIL_FROM in Vercel to an address on that exact domain, then redeploy.';
    } else if (response.status === 401 || /api.?key|restricted_api_key|permission/.test(providerMessage)) {
      message = 'Resend rejected the API key or its sending permissions. Update RESEND_API_KEY in Vercel with a valid key authorized for your sender domain, then redeploy.';
    } else if (response.status === 429 || /quota|limit.*exceed/.test(providerMessage)) {
      message = 'The email service has reached a sending limit. Check your Resend quota and retry later.';
    } else if (/from.*(invalid|missing)|invalid.*from/.test(providerMessage)) {
      message = 'EMAIL_FROM is invalid. Use a verified sender address, for example Annotation Hub <invites@yourdomain.com>, then redeploy.';
    }
    const error = new Error(message);
    error.status = 502;
    error.publicMessage = message;
    console.error('Email delivery rejected:', { status: response.status, name: details.name || 'unknown' });
    throw error;
  }
}

async function notifyAdmin(subject, text) {
  if (!emailIsConfigured()) return;
  try { await sendEmail(ADMIN_EMAIL, subject, text); }
  catch (error) { console.error('Admin notification failed:', error.message); }
}

async function projectById(id) {
  const projects = await database('projects', {
    query: { select: 'id,name,guidebook,guidebook_filename,guidebook_mime,guidebook_file_base64,labels', id: `eq.${id}`, limit: '1' },
  });
  if (!projects.length) {
    const error = new Error('Project not found.');
    error.status = 404;
    throw error;
  }
  return projects[0];
}

async function getProjectState(member) {
  const project = await projectById(member.project_id);
  let researchSnapshotData = await researchSnapshot(member.project_id);
  if(member.id!=='admin'&&(archived(researchSnapshotData,'project',member.project_id)||archived(researchSnapshotData,'member',member.id)))throw Object.assign(new Error('Your project access has been removed.'),{status:403});
  member = permissionsFor(member, researchSnapshotData);
  if(member.permissions.annotate)researchSnapshotData=await ensureAnnotatorWork(member);
  const inspectLegacy = (member.permissions.manage || member.permissions.review) && !member.permissions.annotate;
  const [records, activeMembers, roster, datasets] = await Promise.all([
    allProjectRows('records', member.project_id, 'id,text,adjudication,dataset_id,source_row,external_id,position').then(rows => rows.sort((a,b) => (a.position || 0) - (b.position || 0))),
    allProjectRows('members', member.project_id, 'id,name,email,role,active', { active: 'eq.true' }),
    canReport(member)
      ? allProjectRows('members', member.project_id, 'id,name,email,role,active')
      : Promise.resolve(undefined),
    allProjectRows('datasets', member.project_id, 'id,name,labels,import_settings'),
  ]);
  const annotations = records.length
    ? await allProjectRows('annotations', member.project_id, 'record_id,member_id,label')
    : [];
  const activeMemberIds = new Set(activeMembers.filter((person) => person.role === 'annotator').map((person) => person.id));
  const byRecord = new Map(records.map((record) => [record.id, {}]));
  for (const annotation of annotations) {
    if (activeMemberIds.has(annotation.member_id) && (inspectLegacy || annotation.member_id === member.id)) {
      if (byRecord.has(annotation.record_id)) byRecord.get(annotation.record_id)[annotation.member_id] = annotation.label;
    }
  }
  let researchState;
  try {
    const snapshot = researchSnapshotData;
    if (snapshot) researchState = research.view(snapshot, { records, actor: member.id, manager: canReport(member), inspect: member.permissions.manage || member.permissions.review || member.permissions.quality });
  } catch (error) {
    if (!['PGRST202', '42883', '42P01'].includes(error.code)) throw error;
  }
  return {
    research: researchState,
    project: {
      id: project.id,
      name: project.name,
      guidebook: project.guidebook,
      guidebookFilename: project.guidebook_filename,
      labels: project.labels,
      datasets: datasets.filter(dataset=>!archived(researchSnapshotData,'dataset',dataset.id)).map(dataset=>({...dataset,name:researchSnapshotData?.events.filter(event=>event.type==='entity_renamed'&&event.entity_type==='dataset'&&event.entity_id===dataset.id).at(-1)?.name||dataset.name})),
      records: records.filter(record=>!archived(researchSnapshotData,'record',record.id)&&!archived(researchSnapshotData,'dataset',record.dataset_id)).map(({ source_row, ...record }) => {
        const schema = researchState?.schemas.filter(row => row.dataset_id === record.dataset_id).sort((a, b) => b.version - a.version)[0];
        const sourceAllowed = member.permissions.manage || member.permissions.review || member.permissions.quality || member.permissions.annotate;
        if (schema?.text_column && source_row && Object.hasOwn(source_row, schema.text_column)) record.text = typeof source_row[schema.text_column] === 'object' ? JSON.stringify(source_row[schema.text_column]) : String(source_row[schema.text_column] ?? '');
        const revision=researchSnapshotData?.events.filter(event=>event.type==='record_revised'&&event.record_id===record.id).at(-1);if(revision)record.text=revision.text;
        return { ...record, ...(!sourceAllowed ? { text: 'Source content is restricted to the annotation and review team.', external_id: undefined } : {}), ...(member.permissions.manage && !member.permissions.annotate ? { source: source_row || {} } : {}), context: sourceAllowed && schema ? Object.fromEntries(schema.context_columns.filter(key => source_row && Object.hasOwn(source_row, key)).map(key => [key, source_row[key]])) : {}, annotations: byRecord.get(record.id) };
      }),
    },
    member: { id: member.id, name: member.name, email: member.email, role: member.role, roles: member.roles, permissions: member.permissions, code: member.code },
    roster: roster?.filter(person=>!archived(researchSnapshotData,'member',person.id)).map(person => { const effective = permissionsFor(person, researchSnapshotData); return canManageProject(member) ? effective : { ...effective, email: undefined }; }),
    statistics: inspectLegacy ? datasetStatistics(records, annotations, [...activeMemberIds], datasets) : undefined,
    annotatorCount: activeMembers.filter((activeMember) => activeMember.role === 'annotator').length,
  };
}

function send(response, status, value) {
  response.status(status).json(value);
}

function fail(response, error) {
  const status = Number(error.status) || 500;
  if (status >= 500) console.error(error);
  send(response, status, { error: error.publicMessage || (status >= 500 ? 'The hosted service could not complete that request.' : error.message) });
}

function validateProjectInput(body) {
  const name = String(body.name || '').trim().slice(0, 100);
  const labels = Array.isArray(body.labels)
    ? [...new Set(body.labels.map((label) => String(label).trim()).filter(Boolean))].slice(0, 12)
    : [];
  if (!name || !labels.length) {
    const error = new Error('Enter a project name and at least one label.');
    error.status = 400;
    throw error;
  }
  return { name, labels, guidebook: String(body.guidebook || '').slice(0, 200000) };
}

async function createProject(body) {
  const { name, labels, guidebook } = validateProjectInput(body);
  let team;
  if(body.team){
    const count=Number(body.team.annotatorCount);if(!Number.isInteger(count)||count<1||count>100)throw Object.assign(new Error('Choose between 1 and 100 annotators.'),{status:400});
    const clean=person=>({name:String(person?.name||'').trim(),email:String(person?.email||'').trim().toLowerCase()});
    const annotators=(Array.isArray(body.team.annotators)?body.team.annotators:[]).map(clean).filter(person=>person.name||person.email);const adjudicator=clean(body.team.adjudicator);
    const people=[...annotators,...(adjudicator.name||adjudicator.email?[adjudicator]:[])];
    if(annotators.length>count||people.some(person=>!person.name||!/^\S+@\S+\.\S+$/.test(person.email))||new Set(people.map(person=>person.email)).size!==people.length)throw Object.assign(new Error('Use a name and unique valid email for each team member. The adjudicator must be a different person.'),{status:400});
    team={annotatorCount:count,annotators,adjudicator:adjudicator.email?adjudicator:null};
  }
  const code = createAccessCode();
  const created = await rpc('create_project', {
    p_name: name,
    p_guidebook: guidebook,
    p_labels: labels,
    p_lead_name: String(body.leadName || 'Project lead').trim().slice(0, 80),
    p_lead_email: String(body.leadEmail || ADMIN_EMAIL).trim().toLowerCase(),
    p_code_hash: hashCode(code),
  });
  const warnings=[];
  if(team){
    await rpc('research_commit',{p_project_id:created.project_id,p_revision:0,p_writes:{events:[{id:crypto.randomUUID(),project_id:created.project_id,type:'project_team_configured',actor_id:created.member_id,at:new Date().toISOString(),required_annotators:team.annotatorCount,adjudicator_required:true}]}});
    await Promise.all([...team.annotators.map(person=>({...person,role:'annotator'})),...(team.adjudicator?[{...team.adjudicator,role:'adjudicator'}]:[])].map(async person=>{
      try{await createMemberInvite(created.project_id,{...person,projectName:name},person.role);}catch(error){warnings.push(`${person.email}: ${error.publicMessage||error.message}`);}
    }));
  }
  return { code, projectId: created.project_id, warnings };
}

async function createMemberInvite(projectId, body, role) {
  requireEmailProvider();
  const email = String(body.email || '').trim().toLowerCase();
  const name = String(body.name || '').trim().slice(0, 80);
  if (!/^\S+@\S+\.\S+$/.test(email) || !name) {
    const error = new Error('Enter the member name and a valid email address.');
    error.status = 400;
    throw error;
  }
  const existing = await database('members', {
    query: { select: 'id', project_id: `eq.${projectId}`, email: `eq.${email}`, active: 'eq.true', limit: '1' },
  });
  if (existing.length) {
    const error = new Error('This email already has active access to this project. Manage the existing member in Dataset & members.');
    error.status = 409; throw error;
  }
  const code = createAccessCode();
  const inserted = await database('members', {
    method: 'POST',
    body: { project_id: projectId, name, email, role:role==='adjudicator'?'annotator':role, code_hash: hashCode(code), invite_expires_at: new Date(Date.now() + 7 * 86400000).toISOString() },
  });
  try {
    if(role==='adjudicator'){
      for(let attempt=0;attempt<4;attempt++){const snapshot=await researchSnapshot(projectId);try{await rpc('research_commit',{p_project_id:projectId,p_revision:snapshot.revision,p_writes:{events:[{id:crypto.randomUUID(),project_id:projectId,type:'member_roles_changed',member_id:inserted[0].id,roles:['adjudicator'],actor_id:'admin',at:new Date().toISOString(),reason:'Dedicated adjudicator invited to the project.'}]}});break;}catch(error){if(attempt===3)throw error;}}
    }
    await sendEmail(email, `Your access to ${String(body.projectName || 'Annotation Hub')}`, `Hello ${name},\n\nYou have been invited as a ${role} to ${String(body.projectName || 'an annotation project')}.\n\nOpen your workspace:\nhttps://textannotation.vercel.app\n\nYour one-time invitation code is:\n${code}\n\nEnter this code at the website to accept your invitation and create an account, or use your existing account password. This invitation expires in 7 days. Keep the code private.`);
  } catch (error) {
    const memberId = inserted?.[0]?.id;
    if (memberId) await database(`members?id=eq.${memberId}`, { method: 'DELETE' }).catch(() => {});
    throw error;
  }
  if(role==='annotator')await ensureAnnotatorWork({...inserted[0],project_id:projectId,role,active:true},false).catch(error=>console.error('Assignment deferred until annotator sign-in:',{status:error.status||error.code}));
  await notifyAdmin('Project member invited', `${name} (${email}) was invited as ${role} to ${String(body.projectName || 'an annotation project')}.`);
  return { id: inserted?.[0]?.id, name, email, role, sent: true };
}

function parseCsv(csvText) {
  if (typeof csvText !== 'string' || Buffer.byteLength(csvText, 'utf8') > MAX_UPLOAD_BYTES) {
    const error = new Error('CSV file is empty or larger than 2 MB.');
    error.status = 413;
    throw error;
  }
  const parsed = Papa.parse(csvText.replace(/^\uFEFF/, ''), {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (header) => header.trim(),
  });
  const parseError = parsed.errors.find(entry => entry.code !== 'TooFewFields' && !(entry.code === 'UndetectableDelimiter' && parsed.meta.fields?.length === 1));
  if (parseError) {
    const error = new Error(`Could not read CSV: ${parseError.message}`);
    error.status = 400;
    throw error;
  }
  if (!parsed.meta.fields?.length) {
    const error = new Error('CSV must have a header row.');
    error.status = 400;
    throw error;
  }
  return parsed;
}

async function extractGuidebook(buffer, mime) {
  if (mime === 'application/pdf') {
    const parsed = await pdfParse(buffer);
    return parsed.text;
  }
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return (await mammoth.extractRawText({ buffer })).value;
  }
  const error = new Error('Guidebooks must be PDF or DOCX files.');
  error.status = 400;
  throw error;
}

function csvResponse(response, filename, rows) {
  response.setHeader('Content-Type', 'text/csv; charset=utf-8');
  response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return response.status(200).send(`\uFEFF${Papa.unparse(rows, { escapeFormulae: true })}`);
}

async function insertRecords(projectId, records, datasetId = null) {
  for (let offset = 0; offset < records.length; offset += 200) {
    await database('records', {
      method: 'POST',
      body: records.slice(offset, offset + 200).map((record) => ({
        project_id: projectId,
        dataset_id: datasetId,
        external_id: record.external_id || null,
        text: record.text,
        source_row: record.source_row || null,
      })),
    });
  }
}

function datasetSettings(body, project) {
  const name = String(body.datasetName || body.name || 'Uploaded dataset').trim().slice(0, 100);
  const raw = body.labels === undefined ? project.labels : body.labels;
  if (!Array.isArray(raw)) throw Object.assign(new Error('Enter dataset labels.'), { status: 400 });
  const labels = [...new Set(raw.map(label => String(label).trim()).filter(Boolean))];
  if (!name || !labels.length || labels.length > 12 || labels.some(label => label.length > 80)) {
    throw Object.assign(new Error('Enter a dataset name and 1?12 labels (up to 80 characters each).'), { status: 400 });
  }
  return { name, labels };
}

async function importDataset(project, body, records) {
  const settings = datasetSettings(body, project);
  const source_hash = crypto.createHash('sha256').update(JSON.stringify(records)).digest('hex');
  const existing = await database('datasets', { query: { select: 'id', project_id: `eq.${project.id}`, source_hash: `eq.${source_hash}`, limit: '1' } });
  if (existing.length) throw Object.assign(new Error('This dataset content has already been imported. Existing records were preserved.'), { status: 409 });
  const [dataset] = await database('datasets', { method: 'POST', body: { project_id: project.id, ...settings, source_hash, import_settings: { text_column: body.textColumn || null, id_column: body.idColumn || null, filename: String(body.filename || ''), license: String(body.license || ''), consent: String(body.consent || ''), sharing: String(body.sharing || 'private') } } });
  try { await insertRecords(project.id, records, dataset.id); }
  catch (error) {
    await database('datasets', { method: 'DELETE', query: { id: `eq.${dataset.id}`, project_id: `eq.${project.id}` } });
    throw error;
  }
  return dataset;
}

async function labelsForRecord(project, recordId) {
  const [record] = await database('records', { query: { select: 'id,dataset_id', id: `eq.${recordId}`, project_id: `eq.${project.id}`, limit: '1' } });
  if (!record) throw Object.assign(new Error('Record not found.'), { status: 404 });
  const snapshot = await researchSnapshot(project.id);
  if (snapshot?.schemas.some(schema => schema.dataset_id === record.dataset_id)) throw Object.assign(new Error('Use the versioned multi-field workflow for this record.'), { status: 409 });
  if (snapshot?.events.some(event => event.type === 'project_frozen')) throw Object.assign(new Error('This research project is frozen.'), { status: 409 });
  if (!record.dataset_id) return project.labels;
  const [dataset] = await database('datasets', { query: { select: 'labels', id: `eq.${record.dataset_id}`, project_id: `eq.${project.id}`, limit: '1' } });
  if (!dataset) throw Object.assign(new Error('Dataset not found.'), { status: 404 });
  return dataset.labels;
}

async function authorizeProjectManager(request, projectId) {
  if (adminSessionIsValid(request)) {
    requireAdmin(request);
    return { admin: true, member: null, project: await projectById(projectId) };
  }
  const member = await requireMember(request);
  requireProjectManager(member);
  if (projectId && member.project_id !== projectId) {
    const error = new Error('You can only manage your assigned project.');
    error.status = 403;
    throw error;
  }
  return { admin: false, member, project: await projectById(member.project_id) };
}

async function exportProjectCsv(response, project, member) {
  const inspect = canManageProject(member) && !member.permissions?.annotate;
  const [records, annotations, roster] = await Promise.all([
    database('records', {
      query: { select: 'id,external_id,text,adjudication', project_id: `eq.${project.id}`, order: 'position.asc', limit: '10000' },
    }),
    database('annotations', {
      query: { select: 'record_id,member_id,label', project_id: `eq.${project.id}`, limit: '50000' },
    }),
    inspect
      ? database('members', { query: { select: 'id,name,role,active', project_id: `eq.${project.id}`, active: 'eq.true' } })
      : Promise.resolve([]),
  ]);
  const rosterById = new Map(roster.map((person) => [person.id, person]));
  const rows = [];
  for (const record of records) {
    const labels = annotations.filter((annotation) => annotation.record_id === record.id &&
      (inspect ? rosterById.has(annotation.member_id) : annotation.member_id === member.id));
    if (inspect) {
      if (!labels.length) rows.push({ record_id: record.id, external_id: record.external_id || '', text: record.text, member_name: '', label: '', adjudication: record.adjudication || '' });
      else for (const annotation of labels) rows.push({
        record_id: record.id,
        external_id: record.external_id || '',
        text: record.text,
        member_name: rosterById.get(annotation.member_id)?.name || '',
        label: annotation.label,
        adjudication: record.adjudication || '',
      });
    } else {
      rows.push({ record_id: record.id, external_id: record.external_id || '', text: record.text, label: labels[0]?.label || '' });
    }
  }
  return csvResponse(response, `${project.name.replace(/[^a-z0-9-_]+/gi, '-')}-annotations.csv`, rows);
}

async function handle(request, response) {
  try {
    if (request.method === 'GET' && request.query.action === 'research-package') {
      const member = adminSessionIsValid(request) ? null : await requireMember(request);
      if (member && !member.permissions?.export && !member.permissions?.finalExport) throw Object.assign(new Error('Research export permission is required.'), { status: 403 });
      if (member && request.query.projectId && request.query.projectId !== member.project_id) throw Object.assign(new Error('Project access denied.'), { status: 403 });
      const access = { member, project: await projectById(member?.project_id || request.query.projectId) };
      const project = access.project;
      const exported=await rpc('research_export_snapshot', { p_project_id: project.id });
      const {records,datasets}=exported;const snapshot=research.effectiveSnapshot(exported.research);
      const actor = access.member?.id || 'admin';
      if (records.some(record => { const schema = research.currentSchema(snapshot, record); return schema?.annotator_ids.includes(actor) && research.latestSubmission(snapshot, schema.id, record.id, actor)?.status !== 'submitted'; })) throw Object.assign(new Error('Submit and lock all your independent assignments before viewing other annotators in research exports.'), { status: 403 });
      const report = research.view(snapshot, { records, actor, manager: true });
      const finalOnly = member && !member.permissions.export;
      const output = researchPackage(snapshot, { project, records, datasets }, report, { includeSource: !finalOnly && request.query.includeSource === '1', includeNotes: !finalOnly && request.query.includeNotes === '1', finalOnly });
      await rpc('research_commit', { p_project_id: project.id, p_revision: snapshot.revision, p_writes: { events: [{ id: crypto.randomUUID(), project_id: project.id, type: 'research_exported', actor_id: actor, at: new Date().toISOString(), manifest: output.manifest }] } });
      response.setHeader('Content-Type', 'application/zip');
      response.setHeader('Content-Disposition', 'attachment; filename="research-package.zip"');
      response.setHeader('Cache-Control', 'no-store');
      return response.status(200).send(output.bytes);
    }
    if (request.method === 'GET' && request.query.action === 'state') {
      const token=accessCodeFromRequest(request);if(typeof token==='string'&&token.startsWith('ACCOUNT-'))return send(response,200,await accounts.accountNotice(database,token));
      return send(response, 200, await getProjectState(await requireMember(request)));
    }

    if (request.method === 'GET' && request.query.action === 'status') {
      const projects = await database('projects', { query: { select: 'id', limit: '1' } });
      return send(response, 200, {
        setupAvailable: projects.length === 0,
        sampleAccess: Boolean(process.env.LOCAL_DATA_FILE),
        adminEnabled: Boolean(ADMIN_PASSWORD),
      });
    }

    if (request.method === 'POST' && request.query.action === 'admin-login') {
      if (!ADMIN_PASSWORD || typeof request.body?.password !== 'string' || !safeEqual(request.body.password, ADMIN_PASSWORD)) {
        const error = new Error('Admin password is incorrect.');
        error.status = 401;
        throw error;
      }
      response.setHeader('Set-Cookie', `annotation_admin=${signAdminSession(Date.now() + 8 * 60 * 60 * 1000)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=28800`);
      return send(response, 200, { ok: true });
    }

    if (request.method === 'POST' && request.query.action === 'admin-logout') {
      response.setHeader('Set-Cookie', 'annotation_admin=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
      return send(response, 200, { ok: true });
    }

    if (request.method === 'GET' && request.query.action === 'admin-state') {
      requireAdmin(request);
      const projects = await database('projects', {
        query: { select: 'id,name,labels,created_at', order: 'created_at.desc', limit: '500' },
      });
      const summaries = await Promise.all(projects.map(async (project) => {
        const [records, members] = await Promise.all([
          database('records', { query: { select: 'id,dataset_id', project_id: `eq.${project.id}`, limit: '10000' } }),
          database('members', { query: { select: 'id', project_id: `eq.${project.id}`, active: 'eq.true', limit: '1000' } }),
        ]);
        const snapshot=await researchSnapshot(project.id);
        return { ...project, archived:archived(snapshot,'project',project.id), recordCount: records.filter(row=>!archived(snapshot,'record',row.id)&&!archived(snapshot,'dataset',row.dataset_id)).length, memberCount: members.filter(row=>!archived(snapshot,'member',row.id)).length };
      }));
      return send(response, 200, { adminEmail: ADMIN_EMAIL, emailConfigured: emailIsConfigured(), emailProvider: EMAIL_PROVIDER, emailTestingMode: EMAIL_PROVIDER === 'resend' && /@resend\.dev(?:>|\s|$)/i.test(EMAIL_FROM || ''), projects: summaries });
    }

    if (request.method === 'GET' && request.query.action === 'admin-project-state') {
      requireAdmin(request);
      const projectId = String(request.query.projectId || '');
      return send(response, 200, await getProjectState({ id: 'admin', project_id: projectId, name: 'Administrator', role: 'lead', code: '' }));
    }

    if (request.method === 'GET' && request.query.action === 'guidebook-download') {
      const projectId = String(request.query.projectId || '');
      const member = adminSessionIsValid(request) ? null : await requireMember(request);
      if (member && projectId !== member.project_id) {
        return send(response, 403, { error: 'You can only download your project guidebook.' });
      }
      const access = { project: await projectById(projectId) };
      if (!access.project.guidebook_file_base64) {
        const error = new Error('No original guidebook file is available.');
        error.status = 404;
        throw error;
      }
      const filename = String(access.project.guidebook_filename || 'guidebook').replace(/[\\/\r\n"]/g, '_');
      response.setHeader('Content-Type', access.project.guidebook_mime || 'application/octet-stream');
      response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return response.status(200).send(Buffer.from(access.project.guidebook_file_base64, 'base64'));
    }

    if (request.method === 'GET' && request.query.action === 'export') {
      const member = await requireMember(request);
      const project = await projectById(member.project_id);
      return exportProjectCsv(response, project, member);
    }

    if (request.method === 'GET' && request.query.action === 'admin-export') {
      requireAdmin(request);
      const project = await projectById(String(request.query.projectId || ''));
      return exportProjectCsv(response, project, { id: 'admin', project_id: project.id, role: 'lead' });
    }

    if (request.method !== 'POST') return send(response, 405, { error: 'Method not allowed.' });
    const body = typeof request.body === 'string' ? JSON.parse(request.body) : (request.body || {});
    const action = request.query.action;

    if (action === 'account-accept') {
      const token = await accounts.accept(database, body);
      const member = await authenticate(token);
      return send(response, 200, { token, data: await getProjectState(member) });
    }
    if (action === 'account-login') {
      const result = await accounts.login(database, body);
      if(result.accountStatus)return send(response,200,{token:result.token,data:{accountStatus:result.accountStatus,account:result.account,message:result.message}});
      return send(response, 200, result.token ? { token: result.token, data: await getProjectState(await authenticate(result.token)) } : result);
    }
    if (action === 'account-logout') {
      const token = accessCodeFromRequest(request);
      if (typeof token === 'string' && token.startsWith('SESSION-')) await database('account_sessions', { method: 'DELETE', query: { token_hash: `eq.${hashCode(token)}` } });
      return send(response, 200, { ok: true });
    }

    if (action.startsWith('research-')) {
      const access = adminSessionIsValid(request)
        ? { project: await projectById(body.projectId), member: { id: 'admin', role: 'lead' } }
        : { member: await requireMember(request) };
      const member = access.member;
      const project = access.project || await projectById(member.project_id);
      if (body.projectId && body.projectId !== project.id) throw Object.assign(new Error('Project access denied.'), { status: 403 });
      const [snapshot, records, datasets, members, legacyAnnotations] = await Promise.all([
        researchSnapshot(project.id),
        allProjectRows('records', project.id),
        allProjectRows('datasets', project.id),
        allProjectRows('members', project.id),
        allProjectRows('annotations', project.id),
      ]);
      const effective = permissionsFor(member, snapshot);
      const context = { projectId: project.id, actor: member.id, canAdmin:adminSessionIsValid(request), manager: effective.permissions.manage, canAnnotate: effective.permissions.annotate, canDecide: effective.permissions.review, canQuality: effective.permissions.quality, canRoles: effective.permissions.roles, canReport: effective.permissions.reports, records, datasets, members: members.map(person => permissionsFor(person, snapshot)), legacyAnnotations };
      if (action === 'research-state') return send(response, 200, research.view(snapshot, { ...context, manager: context.canReport, inspect: effective.permissions.manage || effective.permissions.review || effective.permissions.quality }));
      const { writes, result } = research.command(snapshot, context, action, body);
      await rpc('research_commit', { p_project_id: project.id, p_revision: snapshot.revision, p_writes: writes });
      return send(response, 200, result);
    }

    const protectedActions = ['project-update', 'guidebook-upload', 'dataset-update', 'dataset-delete', 'record-update', 'record-delete', 'dataset-clear', 'project-delete', 'member-delete', 'member-update', 'admin-role', 'admin-revoke', 'revoke', 'import-csv', 'import-rows', 'import-file', 'records', 'offline-import'];
    if(adminSessionIsValid(request)&&['project-delete','dataset-delete','record-delete','member-delete','dataset-clear','record-update'].includes(action)){
      const projectId=body.projectId;
      const snapshot=await researchSnapshot(projectId);
      if(snapshot&&(snapshot.schemas.length||snapshot.events.length)){
        const [records,datasets,members]=await Promise.all([allProjectRows('records',projectId),allProjectRows('datasets',projectId),allProjectRows('members',projectId)]);
        const context={projectId,actor:'admin',canAdmin:true,manager:true,records,datasets,members};
        if(action==='record-update'){
          const record=records.find(record=>record.id===body.recordId);
          if(record&&research.currentSchema(snapshot,record)){
            const operation=research.command(snapshot,context,'research-manage',{entityType:'record',entityId:body.recordId,operation:'update',text:body.text,reason:'Administrator edited source text and created a new schema version for reannotation.'});
            await rpc('research_commit',{p_project_id:projectId,p_revision:snapshot.revision,p_writes:operation.writes});return send(response,200,operation.result);
          }
        } else {
        const kind=action.split('-')[0];
        const targets=action==='dataset-clear'?[...datasets.map(row=>['dataset',row.id]),...records.filter(row=>!row.dataset_id).map(row=>['record',row.id])]:[[kind,body[`${kind}Id`]]];
        const writes=Object.fromEntries(research.TABLES.map(key=>[key,[]]));
        for(const [entityType,entityId] of targets){const operation=research.command(snapshot,context,'research-manage',{entityType,entityId,operation:'archive',reason:'Administrator deleted this entity from the dashboard; research history retained.'});for(const key of research.TABLES)writes[key].push(...operation.writes[key]);}
        await rpc('research_commit',{p_project_id:projectId,p_revision:snapshot.revision,p_writes:writes});
        return send(response,200,{ok:true,archived:true});
        }
      }
    }
    if (protectedActions.includes(action)) {
      const member = adminSessionIsValid(request) ? null : await requireMember(request);
      const projectId = member?.project_id || body.projectId;
      if (body.projectId && member && member.project_id !== body.projectId) throw Object.assign(new Error('Project access denied.'), { status: 403 });
      const snapshot = projectId ? await researchSnapshot(projectId) : null;
      if (snapshot?.events.some(event => event.type === 'project_frozen') && !['revoke', 'admin-revoke'].includes(action)) throw Object.assign(new Error('This research project is frozen. Create a new project to make changes.'), { status: 409 });
      if (snapshot?.schemas.length) {
        if (['project-delete', 'dataset-clear', 'member-delete', 'admin-role'].includes(action)) throw Object.assign(new Error('This action would alter versioned research provenance. Preserve this project and create a new version or project instead.'), { status: 409 });
        if (['record-update', 'record-delete', 'dataset-delete', 'dataset-update'].includes(action)) {
          const [record] = body.recordId ? await database('records', { query: { id: `eq.${body.recordId}`, project_id: `eq.${projectId}`, limit: '1' } }) : [];
          if (snapshot.schemas.some(schema => schema.dataset_id === (record?.dataset_id || body.datasetId))) throw Object.assign(new Error('Published research source data is immutable. Import a new dataset instead.'), { status: 409 });
        }
        if (action === 'offline-import') throw Object.assign(new Error('Use the multi-field workspace to save versioned answers; legacy offline uploads are disabled for this project.'), { status: 409 });
      }
    }

    if (action === 'admin-create-project') {
      requireAdmin(request);
      const { name } = validateProjectInput(body);
      const project = await createProject({ ...body, leadName: 'Research administrator', leadEmail: ADMIN_EMAIL });
      await notifyAdmin('Research project created', `Project "${name}" was created by the administrator.`);
      return send(response, 201, { projectId: project.projectId, name, warnings:project.warnings });
    }

    if (action === 'import-file-preview' || action === 'import-file') {
      const access = await authorizeProjectManager(request, body.projectId);
      const parsed = await parseUpload(body);
      if (action === 'import-file-preview') return send(response, 200, { columns: parsed.columns, preview: parsed.preview, rowCount: parsed.rows.length, sheets: parsed.sheets, sheetName: parsed.sheetName });
      const dataset = await importDataset(access.project, body, mapRows(parsed, body));
      return send(response, 201, { added: parsed.rows.length, datasetId: dataset.id });
    }

    if (action === 'admin-invite') {
      requireAdmin(request);
      const project = await projectById(body.projectId);
      const role = body.role === 'manager' ? 'manager' : body.role==='adjudicator'?'adjudicator':'annotator';
      const invited = await createMemberInvite(project.id, { ...body, projectName: project.name }, role);
      return send(response, 201, invited);
    }

    if (action === 'admin-revoke' || action === 'admin-role') {
      requireAdmin(request);
      const memberRows = await database('members', {
        query: { select: 'id,project_id,role,name', id: `eq.${body.memberId}`, project_id: `eq.${body.projectId}`, active: 'eq.true', limit: '1' },
      });
      if (!memberRows.length) {
        const error = new Error('Active project member not found.');
        error.status = 404;
        throw error;
      }
      const target = memberRows[0];
      if (target.role === 'lead') {
        const error = new Error('Project owner access cannot be changed here.');
        error.status = 400;
        throw error;
      }
      if (action === 'admin-revoke') {
        await database(`members?id=eq.${target.id}`, { method: 'PATCH', body: { active: false } });
        await notifyAdmin('Project member access revoked', `${target.name}'s access was revoked from project ${body.projectId}.`);
        return send(response, 200, { ok: true });
      }
      if (!['manager', 'annotator'].includes(body.role)) {
        const error = new Error('Choose manager or annotator.');
        error.status = 400;
        throw error;
      }
      await database(`members?id=eq.${target.id}`, { method: 'PATCH', body: { role: body.role } });
      await notifyAdmin('Project role changed', `${target.name}'s project role changed to ${body.role}.`);
      return send(response, 200, { ok: true });
    }

    if (action === 'dataset-update' || action === 'dataset-delete') {
      const access = await authorizeProjectManager(request, body.projectId);
      const query = { id: `eq.${body.datasetId}`, project_id: `eq.${access.project.id}` };
      const [dataset] = await database('datasets', { query });
      if (!dataset) return send(response, 404, { error: 'Dataset not found.' });
      if (action === 'dataset-delete') await database('datasets', { method: 'DELETE', query });
      else {
        const settings = datasetSettings(body, access.project);
        const records = await database('records', { query: { select: 'id,adjudication', dataset_id: `eq.${dataset.id}`, project_id: `eq.${access.project.id}`, limit: '10000' } });
        const recordIds = new Set(records.map(record => record.id));
        const annotations = await database('annotations', { query: { select: 'record_id,label', project_id: `eq.${access.project.id}`, limit: '50000' } });
        if (annotations.some(row => recordIds.has(row.record_id) && !settings.labels.includes(row.label)) || records.some(row => row.adjudication && !settings.labels.includes(row.adjudication))) {
          return send(response, 409, { error: 'A label is already used in this dataset. Keep used labels when editing.' });
        }
        await database('datasets', { method: 'PATCH', query, body: settings });
      }
      return send(response, 200, { ok: true });
    }

    if (['record-update', 'record-delete', 'dataset-clear', 'project-delete', 'member-update', 'member-delete'].includes(action)) {
      const access = await authorizeProjectManager(request, body.projectId);
      const projectId = access.project.id;
      const query = { project_id: `eq.${projectId}` };
      const bad = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
      if (action.startsWith('member-') || action === 'project-delete') {
        if (!access.admin) bad('Administrator access is required.', 403);
      }
      if (action === 'project-delete') {
        await database('projects', { method: 'DELETE', query: { id: `eq.${projectId}` } });
      } else if (action.startsWith('member-')) {
        query.id = `eq.${body.memberId}`;
        const rows = await database('members', { query });
        if (!rows.length) bad('Member not found.', 404);
        if (action === 'member-delete') {
          await database('members', { method: 'DELETE', query });
        } else {
          const name = String(body.name || '').trim().slice(0, 80);
          const email = String(body.email || '').trim().toLowerCase();
          if (!name || !/^\S+@\S+\.\S+$/.test(email)) bad('Enter a name and valid email.');
          await database('members', { method: 'PATCH', query, body: { name, email, active: body.active !== false } });
        }
      } else {
        if (action !== 'dataset-clear') {
          query.id = `eq.${body.recordId}`;
          if (!(await database('records', { query })).length) bad('Record not found.', 404);
        }
        if (action === 'record-update') {
          const text = String(body.text || '').trim();
          if (!text || text.length > 200000) bad('Enter record text (up to 200,000 characters).');
          await database('records', { method: 'PATCH', query, body: { text, adjudication: null } });
        } else {
          await database('records', { method: 'DELETE', query });
          if (action === 'dataset-clear') await database('datasets', { method: 'DELETE', query: { project_id: `eq.${projectId}` } });
        }
      }
      return send(response, 200, { ok: true });
    }

    if (action === 'project-update') {
      const access = await authorizeProjectManager(request, body.projectId);
      const settings = validateProjectInput(body);
      await database(`projects?id=eq.${access.project.id}`, { method: 'PATCH', body: settings });
      await notifyAdmin('Project guidebook or labels updated', `${settings.name} was updated.`);
      return send(response, 200, { ok: true });
    }

    if (action === 'bootstrap') {
      const expected = process.env.SETUP_KEY;
      if (!expected || typeof body.setupKey !== 'string') {
        const error = new Error('Project setup is not available. Check the Vercel SETUP_KEY setting.');
        error.status = 403;
        throw error;
      }
      const actualBytes = Buffer.from(body.setupKey);
      const expectedBytes = Buffer.from(expected);
      if (actualBytes.length !== expectedBytes.length || !crypto.timingSafeEqual(actualBytes, expectedBytes)) {
        const error = new Error('The setup key is incorrect.');
        error.status = 403;
        throw error;
      }
      const projects = await database('projects', { query: { select: 'id', limit: '1' } });
      if (projects.length) {
        const error = new Error('The first project has already been created.');
        error.status = 409;
        throw error;
      }
      const result = await createProject(body);
      return send(response, 201, result);
    }

    if (action === 'import-preview') {
      await authorizeProjectManager(request, body.projectId);
      const parsed = parseCsv(body.csvText);
      return send(response, 200, { headers: parsed.meta.fields, sample: parsed.data.slice(0, 5), rowCount: parsed.data.length });
    }

    if (action === 'import-csv') {
      const access = await authorizeProjectManager(request, body.projectId);
      const parsed = parseCsv(body.csvText);
      if (!parsed.meta.fields.includes(body.textColumn)) {
        const error = new Error('Choose a text column from this CSV.');
        error.status = 400;
        throw error;
      }
      if (body.idColumn && !parsed.meta.fields.includes(body.idColumn)) {
        const error = new Error('Choose an ID column from this CSV.');
        error.status = 400;
        throw error;
      }
      const records = mapRows({ columns: parsed.meta.fields, rows: parsed.data }, body);
      if (!records.length) {
        const error = new Error('No non-empty records were found in the chosen text column.');
        error.status = 400;
        throw error;
      }
      const externalIds = records.map(record => record.external_id).filter(Boolean);
      if (new Set(externalIds).size !== externalIds.length) return send(response, 400, { error: 'Duplicate IDs in the selected ID column. Choose a unique ID column or omit it.' });
      if (body.textColumn && body.idColumn === body.textColumn) return send(response, 400, { error: 'Select different columns for text and record IDs.' });
      const dataset = await importDataset(access.project, body, records);
      await notifyAdmin('Dataset imported', `${records.length} records were imported into ${access.project.name}.`);
      return send(response, 201, { added: records.length, datasetId: dataset.id });
    }

    if (action === 'import-rows') {
      const access = await authorizeProjectManager(request, body.projectId);
      const records = Array.isArray(body.records)
        ? body.records.map((text) => ({ text: String(text || '').trim() })).filter((record) => record.text).slice(0, 10000)
        : [];
      if (!records.length) {
        const error = new Error('Add at least one non-empty record.');
        error.status = 400;
        throw error;
      }
      const dataset = await importDataset(access.project, body, records);
      await notifyAdmin('Dataset imported', `${records.length} pasted records were imported into ${access.project.name}.`);
      return send(response, 201, { added: records.length, datasetId: dataset.id });
    }

    if (action === 'offline-import') {
      const member = await requireMember(request);
      if (member.role !== 'annotator' || !member.permissions.annotate) {
        const error = new Error('Only annotators can upload offline annotations.');
        error.status = 403;
        throw error;
      }
      const parsed = parseCsv(body.csvText);
      const fieldsByLower = new Map(parsed.meta.fields.map((field) => [field.toLowerCase(), field]));
      const idColumn = fieldsByLower.get('record_id') || fieldsByLower.get('id');
      const labelColumn = fieldsByLower.get('label');
      if (!idColumn || !labelColumn) {
        const error = new Error('The offline CSV must include record_id (or id) and label columns.');
        error.status = 400;
        throw error;
      }
      const [project, records] = await Promise.all([
        projectById(member.project_id),
        database('records', { query: { select: 'id,external_id,dataset_id', project_id: `eq.${member.project_id}`, limit: '10000' } }),
      ]);
      const datasets = await database('datasets', { query: { select: 'id,labels', project_id: `eq.${member.project_id}` } });
      const labelsByRecord = new Map(records.map(record => [record.id, record.dataset_id ? (datasets.find(dataset => dataset.id === record.dataset_id)?.labels || []) : project.labels]));
      const recordById = new Map(records.flatMap((record) => [
        [record.id, record.id],
        ...(record.external_id && idColumn.toLowerCase() !== 'record_id' ? [[record.external_id, record.id]] : []),
      ]));
      const upsertsById = new Map();
      let skipped = 0;
      for (const row of parsed.data) {
        const recordId = recordById.get(String(row[idColumn] || '').trim());
        const label = String(row[labelColumn] || '').trim();
        if (!recordId || !labelsByRecord.get(recordId)?.includes(label)) { skipped += 1; continue; }
        if (upsertsById.has(recordId)) {
          return send(response, 400, { error: 'Duplicate record IDs in upload. Keep one label per record.' });
        }
        upsertsById.set(recordId, { project_id: member.project_id, record_id: recordId, member_id: member.id, label });
      }
      const upserts = [...upsertsById.values()];
      if (upserts.length) {
        for (let offset = 0; offset < upserts.length; offset += 200) {
          await database('annotations', {
            method: 'POST',
            query: { on_conflict: 'record_id,member_id' },
            body: upserts.slice(offset, offset + 200),
            prefer: 'resolution=merge-duplicates,return=minimal',
          });
        }
        await notifyAdmin('Offline annotations uploaded', `${upserts.length} labels were uploaded to ${project.name} by ${member.name}; ${skipped} rows were skipped.`);
      }
      return send(response, 200, { imported: upserts.length, skipped });
    }

    if (action === 'guidebook-upload') {
      const access = await authorizeProjectManager(request, body.projectId);
      const filename = String(body.filename || '').trim().slice(0, 180);
      const mime = String(body.mime || '').toLowerCase();
      const base64 = String(body.fileBase64 || '').replace(/^data:[^,]*;base64,/, '');
      if (!filename || base64.length > Math.ceil(MAX_UPLOAD_BYTES * 4 / 3)) {
        const error = new Error('Choose a guidebook file no larger than 2 MB.');
        error.status = 413;
        throw error;
      }
      const buffer = Buffer.from(base64, 'base64');
      if (buffer.length > MAX_UPLOAD_BYTES) {
        const error = new Error('Guidebook files must be 2 MB or smaller.');
        error.status = 413;
        throw error;
      }
      const guidebook = (await extractGuidebook(buffer, mime)).trim().slice(0, 200000);
      if (!guidebook) {
        const error = new Error('No readable text was found in that guidebook.');
        error.status = 400;
        throw error;
      }
      await database(`projects?id=eq.${access.project.id}`, {
        method: 'PATCH',
        body: { guidebook, guidebook_filename: filename, guidebook_mime: mime, guidebook_file_base64: buffer.toString('base64') },
      });
      await notifyAdmin('Project guidebook updated', `${filename} was uploaded to ${access.project.name}.`);
      return send(response, 200, { ok: true, filename, extractedCharacters: guidebook.length });
    }

    if (action === 'login') {
      const [pending] = typeof body.code === 'string' ? await database('members', { query: { select: 'invite_expires_at', code_hash: `eq.${hashCode(body.code)}`, active: 'eq.true', limit: '1' } }) : [];
      if (pending?.invite_expires_at) {
        const invited = await accounts.invitation(database, body.code);
        return send(response, 200, { invitation: { name: invited.name, email: invited.email, role: invited.role, expiresAt: invited.invite_expires_at } });
      }
      const member = await authenticate(body.code);
      return send(response, 200, await getProjectState(member));
    }

    if (action === 'admin-adjudicate') {
      requireAdmin(request);
      const project = await projectById(body.projectId);
      if (!(await labelsForRecord(project, body.recordId)).includes(body.label)) return send(response, 400, { error: 'Choose a project label.' });
      await rpc('adjudicate_record', { p_project_id: project.id, p_record_id: body.recordId, p_label: body.label });
      await notifyAdmin('Record adjudicated', `A record was resolved in ${project.name}.`);
      return send(response, 200, { ok: true });
    }

    const member = await requireMember(request);
    if (action === 'state') return send(response, 200, await getProjectState(member));

    if (action === 'project') {
      if (member.role !== 'lead') {
        const error = new Error('Only a project lead can create a project.');
        error.status = 403;
        throw error;
      }
      return send(response, 201, await createProject(body));
    }

    if (action === 'invite') {
      requireProjectManager(member);
      const role = body.role === 'manager' && member.role === 'lead' ? 'manager' : body.role==='adjudicator'?'adjudicator':'annotator';
      const project = await projectById(member.project_id);
      const invited = await createMemberInvite(member.project_id, { ...body, projectName: project.name }, role);
      return send(response, 201, invited);
    }

    if (action === 'revoke') {
      requireProjectManager(member);
      const targets = await database('members', {
        query: {
          select: 'id,role,name',
          id: `eq.${body.memberId}`,
          project_id: `eq.${member.project_id}`,
          active: 'eq.true',
          limit: '1',
        },
      });
      if (!targets.length || (member.role === 'manager' && targets[0].role !== 'annotator') || targets[0].role === 'lead') {
        const error = new Error('Active project member not found or cannot be removed.');
        error.status = 404;
        throw error;
      }
      await database(`members?id=eq.${targets[0].id}`, { method: 'PATCH', body: { active: false } });
      const project = await projectById(member.project_id);
      await notifyAdmin('Project member access revoked', `${targets[0].name}'s access was revoked in ${project.name}.`);
      return send(response, 200, { ok: true });
    }

    if (action === 'records') {
      requireProjectManager(member);
      const rows = Array.isArray(body.records) ? body.records : [];
      const texts = rows.map((row) => String(row).trim()).filter(Boolean).slice(0, 10000);
      if (!texts.length) {
        const error = new Error('Add at least one non-empty record.');
        error.status = 400;
        throw error;
      }
      const project = await projectById(member.project_id);
      const dataset = await importDataset(project, body, texts.map(text => ({ text })));
      await notifyAdmin('Dataset imported', `${texts.length} records were imported into ${project.name} by ${member.name}.`);
      return send(response, 201, { added: texts.length, datasetId: dataset.id });
    }

    if (action === 'annotate') {
      if (member.role !== 'annotator' || !member.permissions.annotate) {
        const error = new Error('Only annotators can label records.');
        error.status = 403;
        throw error;
      }
      const project = await projectById(member.project_id);
      if (!(await labelsForRecord(project, body.recordId)).includes(body.label)) {
        const error = new Error('Choose one of this project’s labels.');
        error.status = 400;
        throw error;
      }
      await database('annotations', {
        method: 'POST',
        query: { on_conflict: 'record_id,member_id' },
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: { project_id: member.project_id, record_id: body.recordId, member_id: member.id, label: body.label },
      });
      return send(response, 200, { ok: true });
    }

    if (action === 'adjudicate') {
      requireProjectManager(member);
      if (member.permissions.annotate) throw Object.assign(new Error('Use an independent adjudicator for legacy decisions.'), { status: 403 });
      const project = await projectById(member.project_id);
      if (!(await labelsForRecord(project, body.recordId)).includes(body.label)) {
        const error = new Error('Choose one of this project’s labels.');
        error.status = 400;
        throw error;
      }
      await rpc('adjudicate_record', {
        p_project_id: member.project_id,
        p_record_id: body.recordId,
        p_label: body.label,
      });
      await notifyAdmin('Record adjudicated', `A record was resolved in ${project.name} by ${member.name}.`);
      return send(response, 200, { ok: true });
    }

    return send(response, 404, { error: 'Not found.' });
  } catch (error) {
    if (error.code === '23505') error.status = 409;
    if (error.code === '23503') error.status = 404;
    if (error.code === 'P0001') error.status = 409;
    fail(response, error);
  }
}

module.exports = { handle, parseCsv, adminSessionIsValid };
