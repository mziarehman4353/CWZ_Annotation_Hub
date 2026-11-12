const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { JSDOM, VirtualConsole } = require('jsdom');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-research-ui-'));
process.env.LOCAL_DATA_FILE = path.join(folder, 'data.json');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE, JSON.stringify({
  projects: [{ id: 'p', name: 'NPC', labels: ['Yes','No'], guidebook: '' }], datasets: [{ id: 'd', project_id: 'p', name: 'Messages', labels: ['Yes','No'] }],
  records: [{ id: 'r', project_id: 'p', dataset_id: 'd', text: 'Explain neural networks' }], annotations: [],
  members: ['manager','a','b'].map(id => ({ id, project_id: 'p', role: id === 'manager' ? 'manager' : 'annotator', active: true, name: id, code_hash: hash(id) })),
}));
const { handle } = require('../lib/api');
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8').replace('<script src="/research-ui.js"></script>', () => `<script>${fs.readFileSync(path.join(__dirname, '../public/research-ui.js'), 'utf8')}</script>`);
const tick = () => new Promise(resolve => setTimeout(resolve, 25));
async function until(predicate) { for (let i = 0; i < 100; i++) { if (predicate()) return; await tick(); } assert.fail('UI condition did not become ready'); }
function browser(code) {
  const errors = [], requests = [];
  const virtualConsole = new VirtualConsole(); virtualConsole.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM(html, { url: 'http://localhost', runScripts: 'dangerously', virtualConsole, beforeParse(window) {
    window.sessionStorage.setItem('annotation-code', code); window.confirm = () => true;
    window.fetch = async (url, options = {}) => {
      const parsed = new URL(url, 'http://localhost'), body = options.body ? JSON.parse(options.body) : {};
      requests.push({ action: parsed.pathname, body }); const result = {};
      await handle({ method: options.method || 'GET', query: { ...Object.fromEntries(parsed.searchParams), action: parsed.pathname.slice(5) }, body, headers: options.headers || {} }, {
        status(status) { result.status = status; return this; }, json(data) { result.body = JSON.parse(JSON.stringify(data)); }, setHeader() {},
      });
      return { ok: result.status < 400, status: result.status, json: async () => result.body };
    };
  } });
  return { dom, document: dom.window.document, errors, requests };
}

test('manager publishes six questions; annotators resume drafts, submit independently, and resolve one disputed field', async () => {
  const browsers = [];
  try {
    const manager = browser('manager'); browsers.push(manager);
    await until(() => manager.document.querySelector('[data-page="team"]'));
    manager.document.querySelector('[data-page="team"]').click();
    manager.document.querySelector('#research-dataset').value = 'd'; manager.document.querySelector('#research-dataset').dispatchEvent(new manager.dom.window.Event('change'));
    manager.document.querySelector('#research-npc').click();
    assert.equal(manager.document.querySelectorAll('[data-field-index]').length, 6);
    manager.document.querySelector('#research-codebook').value = 'Read all six definitions.';
    assert.match(manager.document.querySelector('#research-workload').textContent, /6 questions per record · 2 annotators/);
    manager.document.querySelector('#research-publish').click();
    await until(() => manager.requests.some(row => row.action === '/api/research-publish'));
    await until(() => manager.document.querySelector('#research-publish') && !manager.document.querySelector('#research-publish').disabled);
    const a = browser('a'); browsers.push(a); await until(() => a.document.querySelector('[data-page="annotate"]'));
    a.document.querySelector('[data-page="annotate"]').click();
    assert.equal(a.document.querySelectorAll('[data-answer]').length, 6);
    const first = a.document.querySelector('[data-answer="intent"]'); first.value = 'EDUCATIONAL'; first.dispatchEvent(new a.dom.window.Event('change', { bubbles: true }));
    assert.equal(a.dom.window.localStorage.length, 1);
    await until(() => a.document.querySelector('#research-save-status')?.textContent.includes('Draft autosaved to the server'));
    a.document.querySelector('#research-save-draft').click();
    await until(() => a.requests.some(row => row.action === '/api/research-save'));
    await until(() => a.document.querySelector('#research-save-draft') && !a.document.querySelector('#research-save-draft').disabled);
    assert.equal(a.document.querySelector('[data-answer="intent"]').value, 'EDUCATIONAL');
    const answers = { intent:'EDUCATIONAL', safety_risk:'SAFE', complexity:'SIMPLE', response_policy:'ANSWER', animation_action:'EXPLAIN', context_sufficiency:'SUFFICIENT' };
    for (const [key, value] of Object.entries(answers)) a.document.querySelector(`[data-answer="${key}"]`).value = value;
    a.document.querySelector('#research-ack').checked = true; a.document.querySelector('#research-submit').click();
    await until(() => a.document.querySelector('#research-workspace')?.textContent.includes('No unfinished assigned items'));
    const b = browser('b'); browsers.push(b); await until(() => b.document.querySelector('[data-page="annotate"]')); b.document.querySelector('[data-page="annotate"]').click();
    assert.equal(b.document.querySelector('[data-answer="intent"]').value, '', 'other annotator answers are not prefilled');
    for (const [key, value] of Object.entries({ ...answers, safety_risk:'AMBIGUOUS' })) b.document.querySelector(`[data-answer="${key}"]`).value = value;
    b.document.querySelector('#research-ack').checked = true; b.document.querySelector('#research-submit').click();
    await until(() => b.document.querySelector('#research-workspace')?.textContent.includes('No unfinished assigned items'));
    await until(() => a.dom.window.eval('researchPending.length === 0') && b.dom.window.eval('researchPending.length === 0'));
    await manager.dom.window.eval('loadState()');
    manager.document.querySelector('[data-page="adjudicate"]').click();
    assert.equal(manager.document.querySelectorAll('[data-save-decision]').length, 1);
    manager.document.querySelector('[data-answer="safety_risk"]').value = 'UNSAFE';
    manager.document.querySelector('[data-reason]').value = 'The third label follows the codebook.';
    manager.document.querySelector('[data-save-decision]').click();
    await until(() => manager.document.querySelector('#research-disputes')?.textContent.includes('No disputed fields'));
    manager.document.querySelector('[data-page="dashboard"]').click();
    assert.match(manager.document.querySelector('.content').textContent, /1 \/ 1 items finalized/);
    for (const browser of browsers) assert.deepEqual(browser.errors, []);
  } finally { for (const browser of browsers) browser.dom.window.close(); fs.rmSync(folder, { recursive: true, force: true }); }
});
