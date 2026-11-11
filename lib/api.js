const crypto = require('node:crypto');

const SUPABASE_URL = process.env.SUPABASE_URL?.replace(/\/$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function ensureConfigured() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    const error = new Error('Hosted database is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel.');
    error.status = 503;
    throw error;
  }
}

async function database(path, { method = 'GET', body, query = {} } = {}) {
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
    headers.Prefer = 'return=representation';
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
    throw error;
  }
  return result;
}

async function rpc(name, body) {
  return database(`rpc/${name}`, { method: 'POST', body });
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
  const members = await database('members', {
    query: {
      select: 'id,project_id,name,role,active',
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
  return { ...members[0], code: code.trim() };
}

function accessCodeFromRequest(request) {
  const header = request.headers['x-access-code'];
  return Array.isArray(header) ? header[0] : header;
}

async function requireMember(request) {
  return authenticate(accessCodeFromRequest(request));
}

async function projectById(id) {
  const projects = await database('projects', {
    query: { select: 'id,name,guidebook,labels', id: `eq.${id}`, limit: '1' },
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
  const [records, activeMembers, roster] = await Promise.all([
    database('records', {
      query: { select: 'id,text,adjudication', project_id: `eq.${member.project_id}`, order: 'position.asc', limit: '10000' },
    }),
    database('members', {
      query: { select: 'id,name,role,active', project_id: `eq.${member.project_id}`, active: 'eq.true' },
    }),
    member.role === 'lead'
      ? database('members', {
          query: { select: 'id,name,role,active', project_id: `eq.${member.project_id}`, order: 'created_at.asc' },
        })
      : Promise.resolve(undefined),
  ]);
  const annotations = records.length
    ? await database('annotations', {
        query: { select: 'record_id,member_id,label', project_id: `eq.${member.project_id}`, limit: '50000' },
      })
    : [];
  const activeMemberIds = new Set(activeMembers.map((activeMember) => activeMember.id));
  const byRecord = new Map(records.map((record) => [record.id, {}]));
  for (const annotation of annotations) {
    if (activeMemberIds.has(annotation.member_id) && (member.role === 'lead' || annotation.member_id === member.id)) {
      byRecord.get(annotation.record_id)[annotation.member_id] = annotation.label;
    }
  }
  return {
    project: {
      ...project,
      records: records.map((record) => ({ ...record, annotations: byRecord.get(record.id) })),
    },
    member: { id: member.id, name: member.name, role: member.role, code: member.code },
    roster,
    annotatorCount: activeMembers.filter((activeMember) => activeMember.role === 'annotator').length,
  };
}

function send(response, status, value) {
  response.status(status).json(value);
}

function fail(response, error) {
  const status = Number(error.status) || 500;
  if (status >= 500) console.error(error);
  send(response, status, { error: status >= 500 ? 'The hosted service could not complete that request.' : error.message });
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
  return { name, labels, guidebook: String(body.guidebook || '').slice(0, 30000) };
}

async function createProject(body) {
  const { name, labels, guidebook } = validateProjectInput(body);
  const code = createAccessCode();
  const created = await rpc('create_project', {
    p_name: name,
    p_guidebook: guidebook,
    p_labels: labels,
    p_lead_name: 'Project lead',
    p_code_hash: hashCode(code),
  });
  return { code, projectId: created.project_id };
}

async function handle(request, response) {
  try {
    if (request.method === 'GET' && request.query.action === 'status') {
      const projects = await database('projects', { query: { select: 'id', limit: '1' } });
      return send(response, 200, { setupAvailable: projects.length === 0, sampleAccess: false });
    }

    if (request.method !== 'POST') return send(response, 405, { error: 'Method not allowed.' });
    const body = typeof request.body === 'string' ? JSON.parse(request.body) : (request.body || {});
    const action = request.query.action;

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

    if (action === 'login') {
      const member = await authenticate(body.code);
      return send(response, 200, await getProjectState(member));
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
      if (member.role !== 'lead') {
        const error = new Error('Only the project lead can invite annotators.');
        error.status = 403;
        throw error;
      }
      const name = String(body.name || '').trim().slice(0, 80);
      if (!name) {
        const error = new Error('Enter a name for this annotator.');
        error.status = 400;
        throw error;
      }
      const code = createAccessCode();
      await database('members', {
        method: 'POST',
        body: { project_id: member.project_id, name, role: 'annotator', code_hash: hashCode(code) },
      });
      return send(response, 201, { code, name });
    }

    if (action === 'revoke') {
      if (member.role !== 'lead') {
        const error = new Error('Only the project lead can revoke an annotator code.');
        error.status = 403;
        throw error;
      }
      const targets = await database('members', {
        query: {
          select: 'id',
          id: `eq.${body.memberId}`,
          project_id: `eq.${member.project_id}`,
          role: 'eq.annotator',
          active: 'eq.true',
          limit: '1',
        },
      });
      if (!targets.length) {
        const error = new Error('Active annotator not found.');
        error.status = 404;
        throw error;
      }
      await database(`members?id=eq.${targets[0].id}`, { method: 'PATCH', body: { active: false } });
      return send(response, 200, { ok: true });
    }

    if (action === 'project-update') {
      if (member.role !== 'lead') {
        const error = new Error('Only the project lead can edit project settings.');
        error.status = 403;
        throw error;
      }
      const project = validateProjectInput(body);
      await database(`projects?id=eq.${member.project_id}`, { method: 'PATCH', body: project });
      return send(response, 200, { ok: true });
    }

    if (action === 'records') {
      if (member.role !== 'lead') {
        const error = new Error('Only the project lead can import records.');
        error.status = 403;
        throw error;
      }
      const rows = Array.isArray(body.records) ? body.records : [];
      const texts = rows.map((row) => String(row).trim()).filter(Boolean).slice(0, 10000);
      if (!texts.length) {
        const error = new Error('Add at least one non-empty record.');
        error.status = 400;
        throw error;
      }
      for (let offset = 0; offset < texts.length; offset += 200) {
        await database('records', {
          method: 'POST',
          body: texts.slice(offset, offset + 200).map((text) => ({ project_id: member.project_id, text })),
        });
      }
      return send(response, 201, { added: texts.length });
    }

    if (action === 'annotate') {
      if (member.role !== 'annotator') {
        const error = new Error('Only annotators can label records.');
        error.status = 403;
        throw error;
      }
      const project = await projectById(member.project_id);
      if (!project.labels.includes(body.label)) {
        const error = new Error('Choose one of this project’s labels.');
        error.status = 400;
        throw error;
      }
      await database('annotations', {
        method: 'POST',
        body: { project_id: member.project_id, record_id: body.recordId, member_id: member.id, label: body.label },
      });
      return send(response, 200, { ok: true });
    }

    if (action === 'adjudicate') {
      if (member.role !== 'lead') {
        const error = new Error('Only the project lead can adjudicate.');
        error.status = 403;
        throw error;
      }
      const project = await projectById(member.project_id);
      if (!project.labels.includes(body.label)) {
        const error = new Error('Choose one of this project’s labels.');
        error.status = 400;
        throw error;
      }
      await rpc('adjudicate_record', {
        p_project_id: member.project_id,
        p_record_id: body.recordId,
        p_label: body.label,
      });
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

module.exports = { handle };
