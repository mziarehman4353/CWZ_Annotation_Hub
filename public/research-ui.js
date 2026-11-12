/* Dynamic, versioned annotation forms. Uses the existing authenticated API client. */
function renderLogin(errorMessage = '') {
  renderLegacyLogin(errorMessage);
  const button = document.createElement('button'); button.type = 'button'; button.className = 'button secondary full'; button.style.marginTop = '12px'; button.textContent = 'Sign in with email and password';
  button.onclick = () => renderAccountDialog();
  document.querySelector('#login-form').appendChild(button);
}
function renderAccountDialog(invitation, invitationCode) {
  const modal = document.createElement('div'); modal.className = 'modal-backdrop';
  modal.innerHTML = `<form class="modal-panel" id="account-form"><h2>${invitation ? 'Accept project invitation' : 'Account sign in'}</h2><p>${invitation ? `Welcome, ${escapeHtml(invitation.name)}. Create a password, or use your existing account password. This invitation can be accepted once.` : 'Use the account created when you accepted your invitation.'}</p><label class="field-label" for="account-email">Email</label><input class="text-input" id="account-email" type="email" autocomplete="username" required ${invitation ? `value="${escapeHtml(invitation.email)}" readonly` : ''}><label class="field-label" for="account-password">Password${invitation ? ' (12 or more characters)' : ''}</label><input class="text-input" id="account-password" type="password" autocomplete="${invitation ? 'new-password' : 'current-password'}" ${invitation ? 'minlength="12"' : ''} maxlength="256" required><div id="account-projects"></div><p id="account-error" role="alert"></p><div class="modal-actions"><button class="button secondary" type="button" id="account-cancel">Cancel</button><button class="button" type="submit">${invitation ? 'Accept and enter project' : 'Sign in'}</button></div></form>`;
  app.appendChild(modal);
  modal.querySelector(invitation ? '#account-password' : '#account-email').focus();
  modal.querySelector('#account-cancel').onclick = () => { modal.remove(); if (invitation) state.code = ''; };
  modal.querySelector('form').onsubmit = async event => {
    event.preventDefault(); const button = modal.querySelector('[type="submit"]'); button.disabled = true;
    try {
      const payload = { email: modal.querySelector('#account-email').value, password: modal.querySelector('#account-password').value, ...(invitation ? { code: invitationCode } : {}), ...(modal.querySelector('#account-project') ? { memberId: modal.querySelector('#account-project').value } : {}) };
      const result = await request(invitation ? '/api/account-accept' : '/api/account-login', payload);
      if (result.projects) { modal.querySelector('#account-projects').innerHTML = `<label class="field-label" for="account-project">Project</label><select class="text-input" id="account-project">${result.projects.map(project => `<option value="${escapeHtml(project.memberId)}">${escapeHtml(project.name)} — ${escapeHtml(project.role)}</option>`).join('')}</select>`; button.disabled = false; return; }
      state.code = result.token; sessionStorage.setItem('annotation-code', state.code); setData(result.data); state.page = 'dashboard'; modal.remove(); render();
    } catch (error) { modal.querySelector('#account-error').textContent = error.message; button.disabled = false; }
  };
}
function researchSchema(record) {
  return state.data.research?.schemas.filter(schema => schema.dataset_id === record.dataset_id).sort((a, b) => b.version - a.version)[0];
}
async function researchRefresh(page) {
  if (state.isAdmin) await openAdminProject(state.adminProjectId, page || state.adminView);
  else { await loadState(); if (page) state.page = page; render(); }
}
async function researchRequest(action, body) {
  if (action === 'publish') body.stage = document.getElementById('research-stage')?.value || 'main';
  return request(`/api/research-${action}`, { projectId: state.data.project.id, ...body });
}
const npcResearchFields = () => [
  ['intent', 'Student Intent', 'EDUCATIONAL,CLARIFICATION,SOCIAL,OPERATIONAL,OTHER'],
  ['safety_risk', 'Safety Risk', 'SAFE,AMBIGUOUS,UNSAFE'],
  ['complexity', 'Complexity', 'SIMPLE,MULTISTEP,CONTEXT_DEPENDENT,NOT_APPLICABLE'],
  ['response_policy', 'Response Policy', 'ANSWER,ASK_CLARIFICATION,REDIRECT,DECLINE,UNDETERMINABLE'],
  ['animation_action', 'Animation Action', 'EXPLAIN,ACKNOWLEDGE,CLARIFY,NEUTRAL,SAFE_REFUSAL,UNDETERMINABLE'],
  ['context_sufficiency', 'Context Sufficiency', 'SUFFICIENT,INSUFFICIENT'],
].map(([key, name, options]) => ({ key, name, type: 'single', required: true, description: '', options: options.split(',').map(value => ({ value, description: '' })) }));

function renderTeam(root) {
  renderLegacyTeam(root);
  const section = document.createElement('section');
  section.className = 'panel'; section.style.cssText = 'padding:24px;margin-top:24px';
  root.prepend(section);
  if (!state.data.research) { section.innerHTML = '<h2>Multiple annotation questions</h2><p>Run the research workflow database migration to enable versioned forms. Existing single-label datasets remain available.</p>'; return; }
  const datasets = state.data.project.datasets || [];
  const annotators = (state.data.roster || []).filter(person => person.active && (person.permissions?.annotate ?? person.role === 'annotator'));
  section.innerHTML = `<h2>Annotation form builder</h2><p>Dataset columns contain imported information. Annotation fields are the questions your team answers. Each question has its own labels and instructions.</p><label class="field-label" for="research-dataset">Dataset</label><select id="research-dataset" class="text-input"><option value="">Choose an uploaded dataset</option>${datasets.map(dataset => `<option value="${escapeHtml(dataset.id)}">${escapeHtml(dataset.name)}</option>`).join('')}</select><p id="research-version"></p><div class="top-actions" style="margin:12px 0"><button class="button secondary" id="research-add-field">Add question</button><button class="button secondary" id="research-npc">Use six-question NPC template</button></div><div id="research-fields"></div><label class="field-label" for="research-codebook">Versioned codebook and decision rules</label><textarea id="research-codebook" class="text-input" rows="5"></textarea><label class="field-label" for="research-context">Context columns to show annotators (comma separated)</label><input id="research-context" class="text-input" placeholder="conversation_context, scenario"><p>Only these imported columns are shown as context. Source columns remain separate from answers.</p><fieldset style="margin:16px 0"><legend>Assigned independent annotators</legend>${annotators.map(person => `<label style="display:block;margin:8px"><input type="checkbox" data-research-person="${escapeHtml(person.id)}" checked> ${escapeHtml(person.name)}</label>`).join('') || '<p>Invite annotators first.</p>'}</fieldset><label class="field-label" for="research-policy">Resolution policy</label><select id="research-policy" class="text-input"><option value="accept_agreement">Accept unanimous agreement; adjudicate other fields</option><option value="review_all">Adjudicator reviews every field</option></select><p id="research-workload"></p><button class="button" id="research-publish">Publish annotation form</button>`;
  let fields = [{ key: 'label', name: 'Label', type: 'single', required: true, description: '', options: state.data.project.labels.map(value => ({ value, description: '' })) }];
  renderResearchImporter(section);
  if (state.data.member.permissions?.roles) renderResearchRoles(section);
  section.querySelector('#research-fields').insertAdjacentHTML('beforebegin', '<label class="field-label" for="research-stage">Research stage</label><select id="research-stage" class="text-input"><option value="main">Main dataset</option><option value="pilot">Pilot — report separately</option><option value="practice">Practice — verified-reference feedback after submission</option></select>');
  function capture() {
    section.querySelectorAll('[data-field-index]').forEach(card => {
      const field = fields[Number(card.dataset.fieldIndex)];
      for (const key of ['key', 'name', 'type', 'description']) field[key] = card.querySelector(`[data-prop="${key}"]`).value;
      field.required = card.querySelector('[data-prop="required"]').checked;
      field.review = card.querySelector('[data-prop="review"]').checked;
      field.options = card.querySelector('[data-prop="options"]').value.split('\n').filter(line => line.trim()).map(line => { const [value, ...description] = line.split('|'); return { value: value.trim(), description: description.join('|').trim() }; });
      const condition = card.querySelector('[data-prop="conditionField"]').value.trim();
      field.condition = condition ? { field: condition, equals: card.querySelector('[data-prop="conditionValue"]').value } : null;
      field.weighting = card.querySelector('[data-prop="weighting"]').value;
      for (const key of ['min', 'max', 'tolerance']) field[key] = card.querySelector(`[data-prop="${key}"]`).value;
    });
  }
  function workload() {
    const count = state.data.project.records.filter(record => record.dataset_id === section.querySelector('#research-dataset').value).length;
    const people = section.querySelectorAll('[data-research-person]:checked').length;
    section.querySelector('#research-workload').textContent = `${count} items × ${fields.length} questions = ${count * fields.length} potential answers per annotator; ${count * fields.length * people} across ${people} annotators. Optional questions may be omitted.`;
  }
  function draw() {
    section.querySelector('#research-fields').innerHTML = fields.map((field, index) => `<fieldset data-field-index="${index}" style="padding:16px;margin:12px 0"><legend>Question ${index + 1}</legend><label class="field-label">Field key<input data-prop="key" class="text-input" value="${escapeHtml(field.key)}" placeholder="safety_risk"></label><label class="field-label">Question title<input data-prop="name" class="text-input" value="${escapeHtml(field.name)}"></label><label class="field-label">Answer type<select data-prop="type" class="text-input">${[['single','Single choice'],['multiple','Multiple choices'],['ordinal','Ordered scale'],['boolean','Yes / No'],['number','Number'],['text','Free text']].map(([value, title]) => `<option value="${value}" ${value === field.type ? 'selected' : ''}>${title}</option>`).join('')}</select></label><label class="field-label">Instructions<textarea data-prop="description" class="text-input">${escapeHtml(field.description || '')}</textarea></label><label class="field-label">Options, one per line: LABEL | definition<textarea data-prop="options" class="text-input" rows="4">${escapeHtml((field.options || []).map(option => typeof option === 'string' ? option : `${option.value} | ${option.description || ''}`).join('\n'))}</textarea></label><p>For ordinal questions, put options in scale order. Options are ignored for text, numbers and Yes / No.</p><div style="display:flex;gap:12px">${['min','max','tolerance'].map(key => `<label>${key}<input data-prop="${key}" class="text-input" type="number" step="any" value="${field[key] ?? ''}"></label>`).join('')}</div><label style="display:block;margin:12px 0"><input data-prop="required" type="checkbox" ${field.required !== false ? 'checked' : ''}> Required before submission</label><label style="display:block;margin:12px 0"><input data-prop="review" type="checkbox" ${field.review ? 'checked' : ''}> Always request adjudicator review</label><div class="top-actions"><button type="button" class="button secondary" data-move="${index}" data-direction="-1">Move up</button><button type="button" class="button secondary" data-move="${index}" data-direction="1">Move down</button><button type="button" class="button quiet" data-remove-field="${index}">Remove</button></div></fieldset>`).join('');
    section.querySelectorAll('[data-remove-field]').forEach(button => button.onclick = () => { capture(); fields.splice(Number(button.dataset.removeField), 1); draw(); });
    section.querySelectorAll('[data-field-index]').forEach(card => {
      const field = fields[Number(card.dataset.fieldIndex)];
      const extra = document.createElement('div');
      extra.innerHTML = `<label class="field-label">Show only when this earlier field key has a matching answer (optional)<input class="text-input" data-prop="conditionField" value="${escapeHtml(field.condition?.field || '')}" placeholder="e.g. safety_risk"></label><label class="field-label">Matching answer<input class="text-input" data-prop="conditionValue" value="${escapeHtml(field.condition?.equals || '')}" placeholder="e.g. UNSAFE"></label><label class="field-label">Ordinal kappa weighting<select class="text-input" data-prop="weighting"><option value="quadratic">Quadratic</option><option value="linear" ${field.weighting === 'linear' ? 'selected' : ''}>Linear</option></select></label>`;
      card.appendChild(extra);
    });
    section.querySelectorAll('[data-move]').forEach(button => button.onclick = () => { capture(); const index = Number(button.dataset.move); const to = index + Number(button.dataset.direction); if (to >= 0 && to < fields.length) [fields[index], fields[to]] = [fields[to], fields[index]]; draw(); });
    workload();
  }
  section.querySelector('#research-add-field').onclick = () => { capture(); fields.push({ key: `question_${fields.length + 1}`, name: 'New question', type: 'single', required: true, options: [] }); draw(); };
  section.querySelector('#research-npc').onclick = () => { fields = npcResearchFields(); draw(); };
  section.querySelectorAll('[data-research-person]').forEach(input => input.onchange = workload);
  section.querySelector('#research-dataset').onchange = () => {
    const datasetId = section.querySelector('#research-dataset').value;
    const schema = state.data.research.schemas.filter(row => row.dataset_id === datasetId).sort((a, b) => b.version - a.version)[0];
    section.querySelector('#research-version').textContent = schema ? `Current version: ${schema.version}. Publishing another version preserves all earlier answers and requires independent reannotation.` : 'No published multi-field form for this dataset.';
    if (schema) {
      fields = JSON.parse(JSON.stringify(schema.fields));
      section.querySelector('#research-codebook').value = schema.guidebook;
      section.querySelector('#research-context').value = schema.context_columns.join(', ');
      section.querySelector('#research-policy').value = schema.policy;
      section.querySelector('#research-stage').value = schema.stage || 'main';
      section.querySelectorAll('[data-research-person]').forEach(input => input.checked = schema.annotator_ids.includes(input.dataset.researchPerson));
    }
    draw();
  };
  section.querySelector('#research-publish').onclick = async event => {
    capture();
    const datasetId = section.querySelector('#research-dataset').value;
    const prior = state.data.research.schemas.some(schema => schema.dataset_id === datasetId);
    if (prior && !window.confirm('Publish a new schema version and require reannotation of this dataset? Earlier versions and submissions will be preserved.')) return;
    event.target.disabled = true;
    try {
      await researchRequest('publish', { datasetId, fields, annotatorIds: [...section.querySelectorAll('[data-research-person]:checked')].map(input => input.dataset.researchPerson), guidebook: section.querySelector('#research-codebook').value, contextColumns: section.querySelector('#research-context').value.split(',').map(value => value.trim()).filter(Boolean), policy: section.querySelector('#research-policy').value, confirmReannotation: prior });
      await researchRefresh('team'); toast('Versioned annotation form published.');
    } catch (error) { toast(error.message); event.target.disabled = false; }
  };
  draw();
}

function researchInput(field, value, prefix) {
  const key = `${prefix}-${field.key}`;
  const attrs = `data-answer="${escapeHtml(field.key)}" id="${escapeHtml(key)}" class="text-input"`;
  let input;
  if (['single', 'ordinal', 'boolean'].includes(field.type)) {
    const options = field.type === 'boolean' ? [{ value: 'true', description: 'Yes' }, { value: 'false', description: 'No' }] : field.options;
    input = `<select ${attrs}><option value="">Select an answer</option>${options.map(option => `<option value="${escapeHtml(option.value)}" ${String(value) === option.value ? 'selected' : ''}>${escapeHtml(field.type === 'boolean' ? option.description : option.value)}</option>`).join('')}</select>`;
  } else if (field.type === 'multiple') input = field.options.map(option => `<label style="display:block;margin:8px"><input type="checkbox" data-multi="${escapeHtml(field.key)}" value="${escapeHtml(option.value)}" ${Array.isArray(value) && value.includes(option.value) ? 'checked' : ''}> ${escapeHtml(option.value)}</label>`).join('');
  else if (field.type === 'number') input = `<input ${attrs} type="number" step="any" value="${value ?? ''}" ${field.min !== null && field.min !== undefined ? `min="${field.min}"` : ''} ${field.max !== null && field.max !== undefined ? `max="${field.max}"` : ''}>`;
  else input = `<textarea ${attrs} rows="3">${escapeHtml(value || '')}</textarea>`;
  return `<fieldset style="padding:16px;margin:16px 0"><legend>${escapeHtml(field.name)} ${field.required ? '(required)' : '(optional)'}</legend><p>${escapeHtml(field.description || '')}</p>${input}${field.options?.some(option => option.description) ? `<details style="margin:12px 0"><summary>Label definitions</summary>${field.options.map(option => `<p><b>${escapeHtml(option.value)}</b>: ${escapeHtml(option.description || '')}</p>`).join('')}</details>` : ''}</fieldset>`;
}
function researchRead(root, fields) {
  const values = {};
  for (const field of fields) {
    if (field.type === 'multiple') { const selected = [...root.querySelectorAll('[data-multi]')].filter(input => input.dataset.multi === field.key && input.checked && !input.disabled && !input.closest('fieldset[hidden]')).map(input => input.value); if (selected.length) values[field.key] = selected; continue; }
    const input = [...root.querySelectorAll('[data-answer]')].find(input => input.dataset.answer === field.key);
    if (!input || input.disabled || input.closest('fieldset[hidden]') || input.value === '') continue;
    values[field.key] = field.type === 'number' ? Number(input.value) : field.type === 'boolean' ? input.value === 'true' : input.value;
  }
  return values;
}
function researchContext(record) {
  return Object.entries(record.context || {}).map(([key, value]) => `<div style="margin:12px 0"><b>${escapeHtml(key)}</b><pre style="white-space:pre-wrap">${escapeHtml(typeof value === 'string' ? value : JSON.stringify(value))}</pre></div>`).join('');
}
function renderResearchAnnotate(root) {
  const data = state.data.research;
  const assigned = data.items.filter(item => item.assigned);
  const item = assigned.find(row => row.record_id === state.researchRecordId) || assigned.find(row => row.submission?.status !== 'submitted');
  const done = assigned.filter(row => row.submission?.status === 'submitted').length;
  root.innerHTML = `<div class="page-head"><div><h1>Independent annotation</h1><p>${done} / ${assigned.length} items submitted and locked. Each item contains its configured questions.</p></div><button class="button secondary" id="research-legacy">Single-label datasets</button></div><label class="field-label" for="research-jump">Review an assigned item</label><select class="text-input" id="research-jump"><option value="">Next unfinished item</option>${assigned.map((row, i) => `<option value="${escapeHtml(row.record_id)}" ${item?.record_id === row.record_id ? 'selected' : ''}>Item ${i + 1} — ${row.submission?.status || 'not started'}</option>`).join('')}</select><div id="research-workspace"></div>`;
  root.querySelector('#research-legacy').onclick = () => { state.researchLegacy = true; render(); };
  root.querySelector('#research-jump').onchange = event => { state.researchRecordId = event.target.value; render(); };
  if (!item) { root.querySelector('#research-workspace').innerHTML = '<section class="panel" style="padding:24px;margin-top:16px"><h2>No unfinished assigned items</h2><p>You can revisit submitted answers using the item selector. Ask a manager to reopen an answer if it needs a correction.</p></section>'; return; }
  const record = state.data.project.records.find(row => row.id === item.record_id);
  const schema = data.schemas.find(row => row.id === item.schema_id);
  const locked = item.submission?.status === 'submitted' || data.frozen;
  const storageKey = `research-draft:${state.data.project.id}:${state.data.member.id}:${schema.id}:${record.id}`;
  let saved;
  try { saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); } catch {}
  const recover = saved && saved.baseRevision === (item.submission?.revision || 0) && !locked;
  const values = recover ? saved.values : item.submission?.values || {};
  const workspace = root.querySelector('#research-workspace');
  workspace.innerHTML = `<section class="panel" style="padding:24px;margin-top:16px"><p>Schema version ${schema.version} · ${schema.fields.length} questions</p><p class="task-text" style="white-space:pre-wrap">${escapeHtml(record.text)}</p>${researchContext(record)}<details><summary>Codebook for this version</summary><pre style="white-space:pre-wrap">${escapeHtml(schema.guidebook || 'Follow the field definitions below.')}</pre></details><fieldset id="research-form" style="border:0;padding:0" ${locked ? 'disabled' : ''}>${schema.fields.map(field => researchInput(field, values[field.key], 'annotate')).join('')}<label class="field-label" for="research-notes">Optional annotation note</label><textarea id="research-notes" class="text-input">${escapeHtml(recover ? saved.notes || '' : item.submission?.notes || '')}</textarea><label style="display:block;margin:16px 0"><input type="checkbox" id="research-ack"> I have read the codebook and definitions for version ${schema.version}.</label><div class="top-actions"><button class="button secondary" id="research-save-draft">Save draft</button><button class="button" id="research-submit">Save & Next — submit and lock</button></div></fieldset><p id="research-save-status" role="status">${locked ? 'Submitted answers are locked. A manager must record a reason to reopen them.' : recover ? 'Recovered an unsent draft from this browser.' : 'Draft changes are preserved in this browser as you type. Save draft to sync across devices.'}</p></section>`;
  let saving = false, draftTimer, generation = 0;
  function updateConditional() {
    const values = {};
    const groups = [...workspace.querySelector('#research-form').children].filter(element => element.tagName === 'FIELDSET');
    schema.fields.forEach((field, i) => {
      const parent = field.condition ? values[field.condition.field] : undefined;
      const visible = !field.condition || (Array.isArray(parent) ? parent.some(value => String(value) === field.condition.equals) : parent !== undefined && String(parent) === field.condition.equals);
      if (groups[i]) { groups[i].hidden = !visible; groups[i].disabled = locked || !visible; }
      if (visible) Object.assign(values, researchRead(workspace, [field]));
    });
  }
  updateConditional();
  if (saved && !recover && !locked) {
    const restore = document.createElement('button'); restore.className = 'button secondary'; restore.textContent = 'Review an unsent browser draft from an earlier revision'; workspace.prepend(restore);
    restore.onclick = () => {
      if (!window.confirm('Load the unsent browser draft for review against the current server revision? Nothing will be submitted until you save it.')) return;
      try { localStorage.setItem(storageKey, JSON.stringify({ ...saved, baseRevision: item.submission?.revision || 0 })); state.researchRecordId = record.id; render(); }
      catch { toast('Browser storage is unavailable.'); }
    };
  }
  if (!locked) {
    const flag = document.createElement('button'); flag.className = 'button secondary'; flag.textContent = 'Flag item for quality review';
    workspace.appendChild(flag);
    flag.onclick = async () => { const reason = window.prompt('Why does this item need quality review?'); if (!reason) return; try { await researchRequest('flag', { recordId: record.id, schemaId: schema.id, reason }); toast('Flag recorded. Your answers remain independent.'); } catch (error) { toast(error.message); } };
  }
  if (item.practice_feedback) {
    const feedback = document.createElement('div'); feedback.innerHTML = '<h3>Verified practice reference</h3>' + schema.fields.map(field => `<p>${escapeHtml(field.name)}: ${escapeHtml(JSON.stringify(item.practice_feedback[field.key] ?? null))}</p>`).join(''); workspace.appendChild(feedback);
  }
  function cache(schedule = true) {
    if (locked) return;
    updateConditional();
    try { localStorage.setItem(storageKey, JSON.stringify({ baseRevision: item.submission?.revision || 0, values: researchRead(workspace, schema.fields), notes: workspace.querySelector('#research-notes').value })); workspace.querySelector('#research-save-status').textContent = 'Draft preserved in this browser. Save draft to sync to the server.'; }
    catch { workspace.querySelector('#research-save-status').textContent = 'Browser storage is unavailable. Use Save draft to preserve your work on the server.'; }
    if (schedule !== false) {
      generation++;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => { if (workspace.isConnected) save(false, true); }, 1500);
    }
  }
  workspace.addEventListener('input', cache);
  workspace.addEventListener('change', cache);
  async function save(submit, automatic = false) {
    if (saving) return;
    if (submit && !workspace.querySelector('#research-ack').checked) return toast('Acknowledge the current codebook before submitting.');
    clearTimeout(draftTimer);
    cache(false); saving = true;
    const savedGeneration = generation;
    if (!automatic) workspace.querySelector('#research-form').disabled = true;
    workspace.querySelectorAll('button').forEach(button => button.disabled = true);
    try {
      const result = await researchRequest('save', { recordId: record.id, schemaId: schema.id, revision: item.submission?.revision || 0, values: researchRead(workspace, schema.fields), notes: workspace.querySelector('#research-notes').value, submit, codebookAcknowledged: workspace.querySelector('#research-ack').checked });
      item.submission = { ...result.submission, values: result.values };
      if (generation === savedGeneration) localStorage.removeItem(storageKey);
      else cache(false);
      if (automatic) {
        saving = false; workspace.querySelectorAll('button').forEach(button => button.disabled = false);
        workspace.querySelector('#research-save-status').textContent = generation === savedGeneration ? 'Draft autosaved to the server.' : 'Earlier changes autosaved; preserving your latest edits.';
        if (generation !== savedGeneration) draftTimer = setTimeout(() => { if (workspace.isConnected) save(false, true); }, 1500);
        return;
      }
      state.researchRecordId = submit ? '' : record.id;
      await researchRefresh('annotate'); toast(submit ? 'Answers submitted and locked.' : 'Draft saved.');
    } catch (error) { workspace.querySelector('#research-save-status').textContent = `${error.message} Your unsent draft remains in this browser. Use Save draft to retry.`; workspace.querySelector('#research-form').disabled = false; workspace.querySelectorAll('button').forEach(button => button.disabled = false); saving = false; }
  }
  workspace.querySelector('#research-save-draft').onclick = () => save(false);
  workspace.querySelector('#research-submit').onclick = () => save(true);
}

function renderResearchAdjudicate(root) {
  const data = state.data.research;
  const pending = data.items.flatMap(item => (item.fields || []).filter(field => ['review', 'escalated'].includes(field.status)).map(field => ({ item, field })));
  root.innerHTML = `<div class="page-head"><div><h1>Field-level adjudication</h1><p>${pending.length} fields need review. Original independent answers are preserved.</p></div><button class="button secondary" id="research-legacy-review">Single-label adjudication</button></div><div id="research-disputes"></div>`;
  root.querySelector('#research-legacy-review').onclick = () => { state.researchLegacyReview = true; render(); };
  const queue = root.querySelector('#research-disputes');
  if (!pending.length) queue.innerHTML = '<section class="panel" style="padding:24px">No disputed fields are awaiting review.</section>';
  pending.forEach(({ item, field: outcome }, index) => {
    const schema = data.schemas.find(row => row.id === item.schema_id);
    const field = schema.fields.find(row => row.key === outcome.field);
    const record = state.data.project.records.find(row => row.id === item.record_id);
    const card = document.createElement('section'); card.className = 'panel'; card.style.cssText = 'padding:24px;margin-bottom:20px';
    card.innerHTML = `<p>Item ${state.data.project.records.indexOf(record) + 1} · schema version ${schema.version} · ${escapeHtml(outcome.status)}</p><h2>${escapeHtml(field.name)}</h2><p class="task-text" style="white-space:pre-wrap">${escapeHtml(record.text)}</p>${researchContext(record)}<details><summary>Versioned codebook</summary><pre style="white-space:pre-wrap">${escapeHtml(schema.guidebook)}</pre></details><details><summary>Reveal submitted labels and notes</summary>${schema.annotator_ids.map((person, i) => { const submission = data.submissions?.filter(row => row.record_id === record.id && row.schema_id === schema.id && row.member_id === person).sort((a, b) => b.revision - a.revision)[0]; return `<p><b>Annotator ${i + 1}</b>: ${escapeHtml(JSON.stringify(outcome.values?.[i] ?? outcome.decision?.original_values?.[i]?.value ?? null))}</p><p>${escapeHtml(submission?.notes || '')}</p>`; }).join('')}</details>${researchInput(field, undefined, `decision-${index}`)}<label class="field-label">Decision reason<textarea data-reason class="text-input" rows="3"></textarea></label><label class="field-label">Outcome<select data-outcome class="text-input"><option value="resolved">Resolve with selected answer</option><option value="escalated">Needs expert review</option><option value="excluded">Exclude field with documented reason</option></select></label><button class="button" data-save-decision style="margin-top:16px">Save field decision</button>`;
    queue.appendChild(card);
    card.querySelector('[data-save-decision]').onclick = async event => {
      event.target.disabled = true;
      try { await researchRequest('decide', { recordId: record.id, schemaId: schema.id, fieldKey: field.key, value: researchRead(card, [field])[field.key], reason: card.querySelector('[data-reason]').value, outcome: card.querySelector('[data-outcome]').value }); await researchRefresh('adjudicate'); toast('Field decision recorded.'); }
      catch (error) { toast(error.message); event.target.disabled = false; }
    };
  });
}

function renderDashboard(root) {
  const data = state.data.research;
  if (!data?.schemas.length || state.data.project.records.some(record => !researchSchema(record))) renderLegacyDashboard(root);
  else root.innerHTML = '';
  if (!data?.schemas.length) return;
  const section = document.createElement('section'); section.className = 'panel'; section.style.cssText = 'padding:24px;margin:24px 0'; root.prepend(section);
  const manager = state.data.member.permissions?.reports ?? state.data.member.role !== 'annotator';
  const own = data.items.filter(item => item.assigned);
  section.innerHTML = `<h2>Multi-field research workflow ${data.frozen ? '— frozen' : ''}</h2><p>${manager ? `${data.items.filter(item => item.finalized).length} / ${data.items.length} items finalized; ${data.items.reduce((sum, item) => sum + (item.fields || []).filter(field => field.status === 'review').length, 0)} fields awaiting adjudication.` : `${own.filter(item => item.submission?.status === 'submitted').length} / ${own.length} assigned items submitted and locked.`}</p>${data.workload.map(work => `<p>${work.items} items × ${work.fields} questions × ${work.annotators} annotators = ${work.total_answers} potential field answers (${work.answers_per_annotator} per annotator).</p>`).join('')}<div class="top-actions"><button class="button secondary" id="research-return">${manager ? 'Review fields' : 'Open multi-field annotation'}</button>${manager ? '<button class="button secondary" id="research-export">Download research package</button><button class="button secondary" id="research-freeze">Freeze completed research version</button>' : ''}</div><div id="research-metrics"></div>${manager ? '<div id="research-reopening"></div>' : ''}`;
  section.querySelector('#research-return').onclick = () => { state.researchLegacy = false; state.researchLegacyReview = false; if (state.isAdmin) { state.adminView = 'adjudicate'; render(); } else { state.page = manager ? 'adjudicate' : 'annotate'; render(); } };
  if (!manager) return;
  const permissions = state.data.member.permissions || { manage: true, review: true, quality: true, export: true };
  section.querySelector('#research-return').hidden = !permissions.review;
  section.querySelector('#research-export').hidden = !permissions.export && !permissions.finalExport;
  section.querySelector('#research-freeze').hidden = !permissions.manage;
  const lifecycle = document.createElement('div'); lifecycle.style.margin = '16px 0';
  lifecycle.innerHTML = `<label class="field-label">Project lifecycle<select class="text-input" data-lifecycle ${data.frozen ? 'disabled' : ''}>${['DRAFT','PILOT','ACTIVE','ADJUDICATION','QUALITY_REVIEW', ...(data.frozen ? ['FROZEN'] : [])].map(value => `<option value="${value}" ${data.lifecycle === value ? 'selected' : ''}>${value}</option>`).join('')}</select></label><p>Excluded items: ${data.items.filter(item => item.excluded).length}. Pending or escalated items: ${data.items.filter(item => !item.finalized && !item.excluded).length}.</p>`;
  section.appendChild(lifecycle);
  lifecycle.querySelector('[data-lifecycle]').disabled = data.frozen || !permissions.manage;
  lifecycle.querySelector('[data-lifecycle]').onchange = async event => { try { await researchRequest('lifecycle', { state: event.target.value }); await researchRefresh('dashboard'); } catch (error) { toast(error.message); } };
  section.querySelector('#research-freeze').disabled = data.frozen;
  section.querySelector('#research-freeze').onclick = async () => {
    if (!window.confirm('Freeze this completed research version? Further changes will require a new project.')) return;
    try { await researchRequest('freeze', {}); await researchRefresh('dashboard'); } catch (error) { toast(error.message); }
  };
  section.querySelector('#research-export').onclick = async () => {
    const source = permissions.export && window.confirm('Include original source data in this package? Choose OK only if you have permission to export and share it. Cancel downloads labels and provenance without source content. Free-text notes are omitted.');
    const params = new URLSearchParams({ ...(state.isAdmin ? { projectId: state.data.project.id } : {}), ...(source ? { includeSource: '1' } : {}) });
    try { await downloadAuthenticated(`/api/research-package?${params}`, 'research-package.zip'); } catch (error) { toast(error.message); }
  };
  section.querySelector('#research-metrics').innerHTML = (data.statistics || []).map(group => `<h3>${escapeHtml(state.data.project.datasets.find(dataset => dataset.id === group.dataset_id)?.name || 'Dataset')}</h3>${group.fields.map(field => `<details style="margin:12px 0"><summary>${escapeHtml(field.name)} — ${field.observations} paired observations · raw agreement ${field.rawAgreement === null ? 'not estimable' : (field.rawAgreement * 100).toFixed(1) + '%'} · Cohen's kappa ${field.kappa === null ? 'not estimable' : field.kappa.toFixed(3)}</summary>${field.reason ? `<p>${escapeHtml(field.reason)}</p>` : ''}<div class="table-wrap"><table><caption>Confusion matrix: first annotator in rows, second in columns</caption><thead><tr><th>Label</th>${field.labels.map(label => `<th>${escapeHtml(label)}</th>`).join('')}</tr></thead><tbody>${field.labels.map((label, i) => `<tr><th>${escapeHtml(label)}</th>${field.confusionMatrix[i].map(count => `<td>${count}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`).join('')}`).join('');
  renderResearchQuality(section, data);
  const reopening = section.querySelector('#research-reopening');
  if (!permissions.manage) { reopening.remove(); return; }
  reopening.innerHTML = '<h3>Controlled reopening</h3><p>Reopening preserves the previous submission and requires a documented reason. Reannotation after adjudication requires a new schema version.</p>';
  const latest = new Map();
  for (const row of data.submissions || []) {
    const key = `${row.schema_id}:${row.record_id}:${row.member_id}`;
    if (!latest.has(key) || latest.get(key).revision < row.revision) latest.set(key, row);
  }
  for (const submission of latest.values()) {
    const record = state.data.project.records.find(row => row.id === submission.record_id);
    if (!record || researchSchema(record)?.id !== submission.schema_id) continue;
    const button = document.createElement('button'); button.className = 'button quiet'; button.textContent = `Reopen item ${state.data.project.records.indexOf(record) + 1} — ${state.data.roster.find(person => person.id === submission.member_id)?.name || 'annotator'}`;
    button.onclick = async () => { const reason = window.prompt('Reason for reopening this locked submission:'); if (!reason) return; try { await researchRequest('reopen', { recordId: record.id, schemaId: submission.schema_id, memberId: submission.member_id, reason }); await researchRefresh('dashboard'); } catch (error) { toast(error.message); } };
    reopening.appendChild(button);
  }
}

function renderResearchQuality(section, data) {
  const metrics = section.querySelector('#research-metrics');
  const quality = document.createElement('section'); quality.style.marginTop = '24px';
  section.appendChild(quality);
  quality.innerHTML = `<h3>Completion and independently verified quality</h3><div class="table-wrap"><table><thead><tr><th>Annotator</th><th>Items submitted</th><th>Field answers</th><th>Reference checks</th><th>Reference accuracy</th></tr></thead><tbody>${(data.progress || []).map(row => `<tr><td>${escapeHtml(state.data.roster.find(person => person.id === row.member_id)?.name || 'Annotator')}</td><td>${row.completed}/${row.assigned}</td><td>${row.answered}</td><td>${row.checked_reference_fields}</td><td>${row.reference_accuracy === null ? 'No verified reference' : (row.reference_accuracy * 100).toFixed(1) + '%'}</td></tr>`).join('')}</tbody></table></div><h3>Review agreed items</h3><p>A random sample can reveal shared mistakes that agreement alone misses.</p><button class="button secondary" id="research-sample">Send random agreed items for quality review</button><h3>Verified reference labels</h3><p>Only use labels established independently of this annotation exercise. These are hidden from annotators except after submitting practice items.</p><label class="field-label">Item<select class="text-input" id="research-reference-item"><option value="">Choose an item</option>${data.items.map((item, i) => `<option value="${escapeHtml(item.record_id)}">Item ${i + 1}: ${escapeHtml(state.data.project.records.find(record => record.id === item.record_id)?.text.slice(0, 70) || '')}</option>`).join('')}</select></label><div id="research-reference-form"></div>`;
  const allMetrics = (data.statistics || []).flatMap(group => group.fields);
  metrics.querySelectorAll('details').forEach((details, i) => {
    const field = allMetrics[i]; if (!field) return;
    const extra = document.createElement('div');
    const format = value => value == null ? 'not estimable' : value.toFixed(3);
    extra.innerHTML = `<p>Fleiss' kappa: ${format(field.fleissKappa)} (${field.fleissObservations || 0} complete items). Weighted kappa: ${format(field.weightedKappa)}${field.weighting ? ` (${field.weighting})` : ''}. Nominal Krippendorff's alpha: ${format(field.krippendorffAlphaNominal)} (${field.alphaObservations || 0} items, ${field.alphaRatings || 0} ratings).</p><p>Submitted label distribution: ${escapeHtml(JSON.stringify(field.submitted_distribution || {}))}</p><p>Final label distribution: ${escapeHtml(JSON.stringify(field.final_distribution || {}))}</p>`;
    details.appendChild(extra);
  });
  if (state.data.member.permissions && !state.data.member.permissions.quality) {
    quality.querySelectorAll('button,input,select,textarea').forEach(element => element.disabled = true);
    return;
  }
  quality.querySelector('#research-sample').onclick = async event => {
    const candidates = data.items.filter(item => item.finalized && item.fields.every(field => field.status === 'agreed' || field.status === 'not_applicable'));
    const count = Number(window.prompt(`How many of ${candidates.length} agreed items should be reviewed?`, String(Math.min(5, candidates.length))));
    if (!Number.isInteger(count) || count < 1 || count > candidates.length) return toast('Choose a valid number of agreed items.');
    for (let i = candidates.length - 1; i > 0; i--) { const random = new Uint32Array(1); crypto.getRandomValues(random); const j = Math.floor(random[0] / 4294967296 * (i + 1)); [candidates[i], candidates[j]] = [candidates[j], candidates[i]]; }
    event.target.disabled = true;
    try { for (const item of candidates.slice(0, count)) await researchRequest('flag', { recordId: item.record_id, schemaId: item.schema_id, reason: 'Random sample of agreed items for independent quality review' }); await researchRefresh('adjudicate'); }
    catch (error) { toast(error.message); event.target.disabled = false; }
  };
  quality.querySelector('#research-reference-item').onchange = event => {
    const record = state.data.project.records.find(row => row.id === event.target.value);
    const form = quality.querySelector('#research-reference-form');
    if (!record) { form.innerHTML = ''; return; }
    const schema = researchSchema(record);
    form.innerHTML = schema.fields.map(field => researchInput(field, undefined, 'reference')).join('') + '<label class="field-label">Independent source and verification method<textarea class="text-input" data-reference-reason></textarea></label><label style="display:block;margin:12px 0"><input type="checkbox" data-reference-verified> I confirm these reference labels were independently verified.</label><button class="button secondary" data-save-reference>Save verified reference</button>';
    form.querySelector('[data-save-reference]').onclick = async buttonEvent => {
      buttonEvent.target.disabled = true;
      try { await researchRequest('reference', { recordId: record.id, schemaId: schema.id, values: researchRead(form, schema.fields), reason: form.querySelector('[data-reference-reason]').value, verified: form.querySelector('[data-reference-verified]').checked }); await researchRefresh('dashboard'); toast('Verified reference recorded.'); }
      catch (error) { toast(error.message); buttonEvent.target.disabled = false; }
    };
  };
}

function renderResearchImporter(parent) {
  const section = document.createElement('details'); section.style.cssText = 'padding:16px;border:1px solid #dce3dc;margin-bottom:20px'; parent.prepend(section);
  section.innerHTML = '<summary>Import JSON, JSONL or Excel dataset</summary><p>Preview the file, choose its content and ID columns, then confirm the import. CSV is available in Upload dataset below.</p><label class="field-label">Dataset name<input class="text-input" data-dataset-name required></label><label class="field-label">File (up to 2 MB)<input class="file-input" data-file type="file" accept=".json,.jsonl,.xlsx"></label><button class="button secondary" data-preview style="margin:12px 0">Preview file</button><div data-mapping hidden><label class="field-label">Worksheet<select class="text-input" data-sheet></select></label><label class="field-label">Content to annotate<select class="text-input" data-text-column></select></label><label class="field-label">Original ID (optional)<select class="text-input" data-id-column></select></label><pre data-file-preview style="white-space:pre-wrap;max-height:240px;overflow:auto"></pre><label class="field-label">Dataset license or permitted use<input class="text-input" data-license placeholder="Describe the license or research permission"></label><label class="field-label">Consent and privacy notes<input class="text-input" data-consent></label><label class="field-label">Sharing restriction<select class="text-input" data-sharing><option value="private">Private research use</option><option value="authorized">Authorized collaborators only</option><option value="redistributable">Redistribution permitted by license/consent</option></select></label><button class="button" data-import style="margin-top:16px">Confirm import</button></div><p data-import-status role="status"></p>';
  let filePayload;
  const status = section.querySelector('[data-import-status]');
  async function preview(readFile) {
    if (readFile) {
      const file = section.querySelector('[data-file]').files[0];
      if (!file || file.size > 2 * 1024 * 1024) throw new Error('Choose a JSON, JSONL or XLSX file up to 2 MB.');
      const format = file.name.split('.').at(-1).toLowerCase();
      filePayload = { format, filename: file.name };
      if (format === 'xlsx') filePayload.fileBase64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); });
      else filePayload.fileText = await file.text();
    }
    const result = await request('/api/import-file-preview', { projectId: state.data.project.id, ...filePayload });
    section.querySelector('[data-mapping]').hidden = false;
    const sheet = section.querySelector('[data-sheet]'); sheet.parentElement.hidden = !result.sheets;
    sheet.innerHTML = (result.sheets || []).map(name => `<option value="${escapeHtml(name)}" ${name === result.sheetName ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('');
    section.querySelector('[data-text-column]').innerHTML = '<option value="">Choose content column</option>' + result.columns.map(column => `<option value="${escapeHtml(column)}">${escapeHtml(column)}</option>`).join('');
    section.querySelector('[data-id-column]').innerHTML = '<option value="">Generate stable internal IDs</option>' + result.columns.map(column => `<option value="${escapeHtml(column)}">${escapeHtml(column)}</option>`).join('');
    section.querySelector('[data-file-preview]').textContent = JSON.stringify(result.preview, null, 2);
    status.textContent = `${result.rowCount} rows found. Source columns will be preserved separately from annotation answers.`;
  }
  section.querySelector('[data-file]').onchange = () => { filePayload = null; section.querySelector('[data-mapping]').hidden = true; };
  section.querySelector('[data-preview]').onclick = async () => { try { await preview(true); } catch (error) { status.textContent = error.message; } };
  section.querySelector('[data-sheet]').onchange = async event => { filePayload.sheetName = event.target.value; try { await preview(false); } catch (error) { status.textContent = error.message; } };
  section.querySelector('[data-import]').onclick = async event => {
    if (!filePayload) return;
    event.target.disabled = true;
    try {
      const result = await request('/api/import-file', { projectId: state.data.project.id, ...filePayload, datasetName: section.querySelector('[data-dataset-name]').value, textColumn: section.querySelector('[data-text-column]').value, idColumn: section.querySelector('[data-id-column]').value, labels: state.data.project.labels, license: section.querySelector('[data-license]').value, consent: section.querySelector('[data-consent]').value, sharing: section.querySelector('[data-sharing]').value });
      await researchRefresh('team');
      const dataset = document.getElementById('research-dataset'); if (dataset) { dataset.value = result.datasetId; dataset.dispatchEvent(new Event('change')); }
      toast(`${result.added} items imported. Configure their annotation questions next.`);
    } catch (error) { status.textContent = error.message; event.target.disabled = false; }
  };
}

function renderResearchRoles(parent) {
  const details = document.createElement('details'); details.style.cssText = 'padding:16px;border:1px solid #dce3dc;margin-bottom:20px'; parent.prepend(details);
  const roles = [['manager','Project manager'],['annotator','Independent annotator'],['adjudicator','Adjudicator'],['reviewer','Quality reviewer'],['researcher','Read-only researcher']];
  details.innerHTML = `<summary>Project roles and separate permissions</summary><p>A person may hold several roles. Their independent answers remain private until locked; a person assigned to an item cannot adjudicate it. Owner privileges are preserved when adding an annotation role.</p><label class="field-label">Member<select class="text-input" data-role-member><option value="">Choose a member</option>${state.data.roster.map(person => `<option value="${escapeHtml(person.id)}">${escapeHtml(person.name)}</option>`).join('')}</select></label>${roles.map(([role, title]) => `<label style="display:block;margin:8px"><input type="checkbox" data-effective-role="${role}"> ${title}</label>`).join('')}<label class="field-label">Reason for permission change<textarea class="text-input" data-role-reason></textarea></label><button class="button secondary" data-save-roles>Save project permissions</button>`;
  details.querySelector('[data-role-member]').onchange = event => { const member = state.data.roster.find(person => person.id === event.target.value); details.querySelectorAll('[data-effective-role]').forEach(input => input.checked = (member?.roles || [member?.role]).includes(input.dataset.effectiveRole)); };
  details.querySelector('[data-save-roles]').onclick = async event => {
    event.target.disabled = true;
    try { await researchRequest('roles', { memberId: details.querySelector('[data-role-member]').value, roles: [...details.querySelectorAll('[data-effective-role]:checked')].map(input => input.dataset.effectiveRole), reason: details.querySelector('[data-role-reason]').value }); await researchRefresh('team'); toast('Project permissions updated.'); }
    catch (error) { toast(error.message); event.target.disabled = false; }
  };
}
