const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const html = fs.readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8').replace('<script src="/research-ui.js"></script>', `<script>${fs.readFileSync(require('node:path').join(__dirname, '../public/research-ui.js'), 'utf8')}</script>`);
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
function browser({ failProject = false } = {}) {
  const requests = [];
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error));
  const project = { id: 'project-1', name: 'Research project', guidebook: 'Read the statement carefully.', labels: ['Yes', 'No'], records: [] };
  const dom = new JSDOM(html, {
    url: 'http://localhost', runScripts: 'dangerously', virtualConsole: console,
    beforeParse(window) {
      window.fetch = async (url, options = {}) => {
        requests.push({ url, body: options.body ? JSON.parse(options.body) : null });
        const action = url.split('?')[0];
        const response = action === '/api/status' ? { adminEnabled: true }
          : action === '/api/admin-state' ? { adminEmail: 'admin@example.com', emailConfigured: true, projects: [{ ...project, recordCount: 0, memberCount: 1, created_at: '2026-11-11' }] }
          : action === '/api/admin-project-state' ? (failProject ? { error: 'Project service is unavailable.' } : { project, member: { id: 'admin', name: 'Administrator', role: 'lead' }, roster: [{ id: 'person-1', name: 'Member', email: 'member@example.com', role: 'annotator', active: true }], annotatorCount: 1 })
          : action === '/api/admin-invite' ? { email: 'new@example.com' }
          : action === '/api/import-rows' ? { added: 1 }
          : { ok: true };
        return { ok: !(failProject && action === '/api/admin-project-state'), json: async () => response };
      };
    },
  });
  return { dom, requests, errors, document: dom.window.document };
}
test('admin opens dataset, member invite, guidebook, overview, adjudication and returns home', async () => {
  const b = browser();
  try {
    await tick();
    b.document.querySelector('[data-project-view="team"]').click(); await tick();
    assert.ok(b.document.querySelector('#csv-file'), 'Dataset file chooser is reachable directly');
    assert.ok(b.document.querySelector('#dataset-name'));
    b.document.querySelector('#sentiment-labels').click();
    assert.equal(b.document.querySelector('#dataset-labels').value, 'Positive, Neutral, Negative');
    assert.ok(b.document.querySelector('#text-column'), 'Text column mapping is present');
    b.document.querySelector('#invite-member').click();
    assert.ok(b.document.querySelector('#invite-email'));
    b.document.querySelector('#invite-name').value = 'New member';
    b.document.querySelector('#invite-email').value = 'new@example.com';
    b.document.querySelector('#invite-email').closest('form').dispatchEvent(new b.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    assert.ok(b.requests.some(r => r.url === '/api/admin-invite' && r.body.projectId === 'project-1'));
    b.document.querySelector('[data-admin-nav="guidebook"]').click();
    assert.ok(b.document.querySelector('#guidebook-file'));
    b.document.querySelector('[data-admin-view="dashboard"]').click();
    assert.equal(b.document.querySelector('h1').textContent, 'Research project');
    b.document.querySelector('[data-go="team"]').click();
    assert.ok(b.document.querySelector('#csv-file'));
    b.document.querySelector('[data-admin-nav="adjudicate"]').click();
    assert.equal(b.document.querySelector('h1').textContent, 'Research project');
    assert.match(b.document.body.textContent, /No disagreements to resolve/);
    b.document.querySelector('[data-admin-home]').click(); await tick();
    assert.match(b.document.querySelector('h1').textContent, /Research projects/);
    assert.equal(b.errors.length, 0, b.errors.map(String).join('\n'));
  } finally { b.dom.window.close(); }
});
test('failed project requests preserve navigation and show a persistent error', async () => {
  const b = browser({ failProject: true });
  try {
    await tick(); b.document.querySelector('[data-project-view="team"]').click(); await tick();
    assert.match(b.document.querySelector('#admin-feedback').textContent, /Project service is unavailable/);
    assert.ok(b.document.querySelector('[data-admin-project]'), 'Project list remains usable');
    assert.equal(b.document.querySelector('[data-admin-project]').disabled, false);
    assert.equal(b.errors.length, 0);
  } finally { b.dom.window.close(); }
});
test('annotator saves without reloading project and revises a numbered record', async () => {
  const calls = [];
  let rejectSave = false;
  const dom = new JSDOM(html, { url: 'http://localhost', runScripts: 'dangerously', beforeParse(window) {
    window.sessionStorage.setItem('annotation-code', 'annotator');
    window.fetch = async (url, options = {}) => {
      calls.push(url);
      const project = { id: 'p', name: 'Project', guidebook: '', labels: ['Default'], datasets: [{ id: 'd1', name: 'Reviews', labels: ['Positive', 'Negative'] }, { id: 'd2', name: 'Topics', labels: ['Science', 'Sports'] }], records: [{ id: 'r1', dataset_id: 'd1', text: 'First', annotations: {} }, { id: 'r2', dataset_id: 'd2', text: 'Second', annotations: {} }] };
      const body = url === '/api/status' ? { adminEnabled: false } : url === '/api/state' ? { project, member: { id: 'a', name: 'Annotator', role: 'annotator' }, annotatorCount: 1 } : rejectSave ? { error: 'Save failed. Retry.' } : { ok: true };
      return { ok: !(url === '/api/annotate' && rejectSave), json: async () => body };
    };
  } });
  try {
    await tick();
    const d = dom.window.document;
    d.querySelector('[data-page="annotate"]').click();
    d.querySelector('[data-label="Positive"]').click();
    d.querySelector('#submit-label').click(); await tick();
    assert.equal(d.querySelector('.task-text').textContent, 'Second');
    assert.ok(d.querySelector('[data-label="Science"]'));
    assert.equal(d.querySelector('[data-label="Positive"]'), null);
    assert.equal(calls.filter(url => url === '/api/state').length, 1);
    const select = d.querySelector('#revise-record'); select.value = 'r1'; select.dispatchEvent(new dom.window.Event('change'));
    assert.equal(d.querySelector('.task-text').textContent, 'First');
    assert.ok(d.querySelector('[data-label="Positive"]').classList.contains('selected'));
    d.querySelector('[data-label="Negative"]').click();
    rejectSave = true;
    d.querySelector('#submit-label').click(); await tick();
    assert.equal(d.querySelector('.task-text').textContent, 'Second');
    assert.ok(d.querySelector('#retry-annotations'));
    rejectSave = false;
    d.querySelector('#retry-annotations').click(); await tick();
    assert.match(d.querySelector('#revise-record option[value="r1"]').textContent, /Negative/);
    assert.equal(calls.filter(url => url === '/api/state').length, 1);
  } finally { dom.window.close(); }
});

test('dataset upload sends its name and selected label choices', async () => {
  const b = browser();
  try {
    await tick();
    b.document.querySelector('[data-project-view="team"]').click(); await tick();
    b.document.querySelector('#dataset-name').value = 'Customer reviews';
    b.document.querySelector('#sentiment-labels').click();
    b.document.querySelector('#paste-records').value = 'Excellent service';
    b.document.querySelector('#import-paste').click(); await tick();
    const upload = b.requests.find(request => request.url === '/api/import-rows');
    assert.equal(upload.body.datasetName, 'Customer reviews');
    assert.deepEqual(upload.body.labels, ['Positive', 'Neutral', 'Negative']);
    assert.deepEqual(upload.body.records, ['Excellent service']);
    assert.equal(b.errors.length, 0);
  } finally { b.dom.window.close(); }
});

test('slow saves do not delay navigation; queued revisions save in order and survive refresh', async () => {
  const pending = [];
  const calls = [];
  let stored;
  function open(saved) {
    return new JSDOM(html, { url: 'http://localhost', runScripts: 'dangerously', beforeParse(window) {
      window.sessionStorage.setItem('annotation-code', 'annotator');
      if (saved) window.sessionStorage.setItem('annotation-pending:p:a', saved);
      window.fetch = async (url, options = {}) => {
        if (url === '/api/annotate') {
          calls.push(JSON.parse(options.body));
          return new Promise(resolve => pending.push(resolve));
        }
        const body = url === '/api/status' ? { adminEnabled: false } : { project: { id: 'p', name: 'Project', guidebook: '', labels: ['Yes', 'No'], records: [{ id: '1', text: 'First', annotations: {} }, { id: '2', text: 'Second', annotations: {} }] }, member: { id: 'a', name: 'Annotator', role: 'annotator' }, annotatorCount: 1 };
        return { ok: true, json: async () => body };
      };
    } });
  }
  let dom = open();
  try {
    await tick();
    let d = dom.window.document;
    d.querySelector('[data-page="annotate"]').click();
    d.querySelector('[data-label="Yes"]').click();
    d.querySelector('#submit-label').click();
    // No tick or server response: navigation must happen in the click itself.
    assert.equal(d.querySelector('.task-text').textContent, 'Second');
    d.querySelector('[data-label="No"]').click(); d.querySelector('#submit-label').click();
    assert.match(d.body.textContent, /Saving 2 decision/);
    assert.equal(calls.length, 1, 'Only one request in flight');
    const select = d.querySelector('#revise-record'); select.value = '1'; select.dispatchEvent(new dom.window.Event('change'));
    d.querySelector('[data-label="No"]').click(); d.querySelector('#submit-label').click();
    assert.equal(calls.length, 1);
    const leave = new dom.window.Event('beforeunload', { cancelable: true });
    dom.window.dispatchEvent(leave); assert.equal(leave.defaultPrevented, true);
    pending.shift()({ ok: true, json: async () => ({ ok: true }) }); await tick();
    assert.deepEqual(calls[1], { recordId: '2', label: 'No' });
    pending.shift()({ ok: false, json: async () => ({ error: 'Connection lost' }) }); await tick();
    assert.match(d.querySelector('#annotation-save-status').textContent, /Connection lost/);
    stored = dom.window.sessionStorage.getItem('annotation-pending:p:a');
    assert.equal(JSON.parse(stored).length, 2);
    dom.window.close();
    dom = open(stored); await tick(); d = dom.window.document;
    d.querySelector('[data-page="annotate"]').click();
    assert.match(d.body.textContent, /all caught up/);
    assert.ok(d.querySelector('#retry-annotations'));
    d.querySelector('#retry-annotations').click();
    assert.deepEqual(calls.at(-1), { recordId: '2', label: 'No' });
    pending.shift()({ ok: true, json: async () => ({ ok: true }) }); await tick();
    assert.deepEqual(calls.at(-1), { recordId: '1', label: 'No' });
    pending.shift()({ ok: true, json: async () => ({ ok: true }) }); await tick();
    assert.equal(d.querySelector('#annotation-save-status').hidden, true);
    assert.equal(dom.window.sessionStorage.getItem('annotation-pending:p:a'), '[]');
  } finally { dom.window.close(); }
});
