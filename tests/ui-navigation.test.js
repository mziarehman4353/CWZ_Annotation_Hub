const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM, VirtualConsole } = require('jsdom');
const html = fs.readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8');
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
