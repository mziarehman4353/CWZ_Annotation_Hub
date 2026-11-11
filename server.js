const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = path.join(__dirname, 'data.json');

function sampleProject() {
  const examples = [
    ['A city council approves a new protected bike lane.', 'Supported'],
    ['The report says the policy reduced emergency-room visits by 12%.', 'Supported'],
    ['The proposal would make public transit free for all residents.', 'Unclear'],
    ['The study found no measurable change in household energy use.', 'Unsupported'],
    ['A pilot program will open three neighborhood cooling centers.', 'Supported'],
    ['Researchers surveyed 640 people across four counties.', 'Unclear'],
    ['The grant was awarded to the regional food bank.', 'Unsupported'],
    ['The article does not name the organization behind the claim.', 'Unclear'],
  ];
  return {
    id: crypto.randomUUID(),
    name: 'Community Policy Study',
    guidebook: 'Decide whether each statement is supported by the source material.\n\nSupported: The source directly states or clearly establishes the claim.\n\nUnsupported: The source contradicts the claim or provides no evidence for it.\n\nUnclear: The source is ambiguous, incomplete, or does not give enough context.\n\nWork independently. Do not discuss labels until the record reaches adjudication.',
    labels: ['Supported', 'Unsupported', 'Unclear'],
    codes: [
      { code: 'HUB-LEAD-73Q', name: 'Project lead', role: 'lead' },
      { code: 'HUB-MAYA-4KP', name: 'Maya', role: 'annotator' },
      { code: 'HUB-LEO-9RM', name: 'Leo', role: 'annotator' },
    ],
    records: examples.map(([text], index) => ({
      id: `sample-${index + 1}`,
      text,
      annotations: {},
      adjudication: null,
    })),
  };
}

function loadStore() {
  if (fs.existsSync(DATA_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch (error) {
      console.error('Could not read data.json:', error.message);
    }
  }
  const store = { projects: [sampleProject()] };
  saveStore(store);
  return store;
}

function saveStore(store) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
}

const store = loadStore();

function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function fail(response, status, message) {
  sendJson(response, status, { error: message });
}

function getMember(code) {
  if (typeof code !== 'string') return null;
  for (const project of store.projects) {
    const member = project.codes.find((entry) => entry.code === code.trim() && entry.active !== false);
    if (member) return { project, member };
  }
  return null;
}

function requireMember(request, response) {
  const code = request.headers['x-access-code'];
  const result = getMember(code);
  if (!result) fail(response, 401, 'That access code was not recognized.');
  return result;
}

function getProjectState(project, member) {
  const activeCodes = project.codes.filter((entry) => entry.active !== false);
  const records = project.records.map((record) => {
    const annotations = member.role === 'lead'
      ? Object.fromEntries(Object.entries(record.annotations).filter(([code]) => activeCodes.some((entry) => entry.code === code)))
      : (record.annotations[member.code] ? { [member.code]: record.annotations[member.code] } : {});
    return { ...record, annotations };
  });
  return {
    project: { id: project.id, name: project.name, guidebook: project.guidebook, labels: project.labels, records },
    member,
    roster: member.role === 'lead' ? project.codes : undefined,
    annotatorCount: activeCodes.filter((entry) => entry.role === 'annotator').length,
  };
}

async function readBody(request) {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 2_000_000) throw new Error('Request is too large.');
  }
  return raw ? JSON.parse(raw) : {};
}

function makeCode() {
  return `HUB-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

const app = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (request.method === 'GET' && url.pathname === '/api/status') {
    return sendJson(response, 200, { setupAvailable: false, sampleAccess: true });
  }
  if (request.method === 'GET' && url.pathname === '/') {
    const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
    return;
  }

  try {
    if (request.method === 'POST' && url.pathname === '/api/login') {
      const body = await readBody(request);
      const result = getMember(body.code);
      if (!result) return fail(response, 401, 'That access code was not recognized.');
      return sendJson(response, 200, getProjectState(result.project, result.member));
    }

    if (request.method === 'GET' && url.pathname === '/api/state') {
      const result = requireMember(request, response);
      if (!result) return;
      return sendJson(response, 200, getProjectState(result.project, result.member));
    }

    if (request.method === 'POST' && url.pathname === '/api/annotate') {
      const result = requireMember(request, response);
      if (!result) return;
      if (result.member.role !== 'annotator') return fail(response, 403, 'Only annotators can label records.');
      const body = await readBody(request);
      const record = result.project.records.find((entry) => entry.id === body.recordId);
      if (!record) return fail(response, 404, 'Record not found.');
      if (!result.project.labels.includes(body.label)) return fail(response, 400, 'Choose one of this project’s labels.');
      if (record.annotations[result.member.code]) return fail(response, 409, 'This record has already been labeled by you.');
      record.annotations[result.member.code] = body.label;
      saveStore(store);
      return sendJson(response, 200, { ok: true });
    }

    if (request.method === 'POST' && url.pathname === '/api/adjudicate') {
      const result = requireMember(request, response);
      if (!result) return;
      if (result.member.role !== 'lead') return fail(response, 403, 'Only the project lead can adjudicate.');
      const body = await readBody(request);
      const record = result.project.records.find((entry) => entry.id === body.recordId);
      if (!record) return fail(response, 404, 'Record not found.');
      if (!result.project.labels.includes(body.label)) return fail(response, 400, 'Choose one of this project’s labels.');
      const annotatorCount = result.project.codes.filter((entry) => entry.role === 'annotator' && entry.active !== false).length;
      if (annotatorCount < 2 || Object.keys(record.annotations).length < annotatorCount) return fail(response, 409, 'Every annotator must submit before adjudication.');
      record.adjudication = body.label;
      saveStore(store);
      return sendJson(response, 200, { ok: true });
    }

    if (request.method === 'POST' && url.pathname === '/api/project') {
      const result = requireMember(request, response);
      if (!result) return;
      if (result.member.role !== 'lead') return fail(response, 403, 'Only a project lead can create a project.');
      const body = await readBody(request);
      const name = String(body.name || '').trim().slice(0, 100);
      const labels = Array.isArray(body.labels) ? body.labels.map((label) => String(label).trim()).filter(Boolean).slice(0, 12) : [];
      if (!name || !labels.length) return fail(response, 400, 'Enter a project name and at least one label.');
      const project = {
        id: crypto.randomUUID(),
        name,
        guidebook: String(body.guidebook || '').slice(0, 30000),
        labels: [...new Set(labels)],
        codes: [],
        records: [],
      };
      const code = makeCode();
      project.codes.push({ code, name: 'Project lead', role: 'lead' });
      store.projects.push(project);
      saveStore(store);
      return sendJson(response, 201, { code, projectId: project.id });
    }

    if (request.method === 'POST' && url.pathname === '/api/invite') {
      const result = requireMember(request, response);
      if (!result) return;
      if (result.member.role !== 'lead') return fail(response, 403, 'Only the project lead can invite annotators.');
      const body = await readBody(request);
      const name = String(body.name || '').trim().slice(0, 80);
      if (!name) return fail(response, 400, 'Enter a name for this annotator.');
      const code = makeCode();
      result.project.codes.push({ code, name, role: 'annotator' });
      saveStore(store);
      return sendJson(response, 201, { code, name });
    }

    if (request.method === 'POST' && url.pathname === '/api/revoke') {
      const result = requireMember(request, response);
      if (!result) return;
      if (result.member.role !== 'lead') return fail(response, 403, 'Only the project lead can revoke an annotator code.');
      const body = await readBody(request);
      const target = result.project.codes.find((entry) => entry.code === body.memberCode && entry.role === 'annotator' && entry.active !== false);
      if (!target) return fail(response, 404, 'Active annotator not found.');
      target.active = false;
      saveStore(store);
      return sendJson(response, 200, { ok: true });
    }

    if (request.method === 'POST' && (url.pathname === '/api/project-update' || url.pathname === '/api/project/update')) {
      const result = requireMember(request, response);
      if (!result) return;
      if (result.member.role !== 'lead') return fail(response, 403, 'Only the project lead can edit project settings.');
      const body = await readBody(request);
      const name = String(body.name || '').trim().slice(0, 100);
      const labels = Array.isArray(body.labels) ? body.labels.map((label) => String(label).trim()).filter(Boolean).slice(0, 12) : [];
      if (!name || !labels.length) return fail(response, 400, 'Enter a project name and at least one label.');
      result.project.name = name;
      result.project.guidebook = String(body.guidebook || '').slice(0, 30000);
      result.project.labels = [...new Set(labels)];
      saveStore(store);
      return sendJson(response, 200, { ok: true });
    }

    if (request.method === 'POST' && url.pathname === '/api/records') {
      const result = requireMember(request, response);
      if (!result) return;
      if (result.member.role !== 'lead') return fail(response, 403, 'Only the project lead can import records.');
      const body = await readBody(request);
      const rows = Array.isArray(body.records) ? body.records : [];
      const records = rows.map((row) => String(row).trim()).filter(Boolean).slice(0, 10000);
      if (!records.length) return fail(response, 400, 'Add at least one non-empty record.');
      for (const text of records) result.project.records.push({ id: crypto.randomUUID(), text, annotations: {}, adjudication: null });
      saveStore(store);
      return sendJson(response, 201, { added: records.length });
    }

    return fail(response, 404, 'Not found.');
  } catch (error) {
    console.error(error);
    return fail(response, error instanceof SyntaxError ? 400 : 500, error instanceof SyntaxError ? 'Invalid JSON request.' : error.message || 'Server error.');
  }
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`Annotation Hub is running at http://localhost:${PORT}`);
  if (store.projects[0]?.records.length === 8) {
    console.log('Sample codes: HUB-LEAD-73Q (lead), HUB-MAYA-4KP, HUB-LEO-9RM (annotators)');
  }
});
