const crypto = require('node:crypto');
const { categoricalReliability } = require('./statistics');
const { ROLE_PERMISSIONS } = require('./permissions');
const { archived } = require('./visibility');
const TABLES = ['schemas', 'submissions', 'answers', 'decisions', 'events'];
const error = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const id = () => crypto.randomUUID();
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const present = value => value !== undefined && value !== null && value !== '' && (!Array.isArray(value) || value.length > 0);
function isVisible(field, values) {
  if (!field.condition) return true;
  const value = values[field.condition.field];
  return Array.isArray(value) ? value.some(item => String(item) === field.condition.equals) : present(value) && String(value) === field.condition.equals;
}
const indexes = new WeakMap();
const assignmentSnapshots = new WeakMap();
function effectiveSnapshot(snapshot) {
  if(!snapshot)return snapshot;
  if(assignmentSnapshots.has(snapshot))return assignmentSnapshots.get(snapshot);
  const extra=new Map();
  for(const event of snapshot.events||[])if(event.type==='schema_annotator_assigned'){if(!extra.has(event.schema_id))extra.set(event.schema_id,new Set());extra.get(event.schema_id).add(event.member_id);}
  if(!extra.size)return snapshot;
  const result={...snapshot,schemas:snapshot.schemas.map(schema=>extra.has(schema.id)?({...schema,configured_annotator_ids:schema.configured_annotator_ids||schema.annotator_ids,annotator_ids:[...new Set([...schema.annotator_ids,...extra.get(schema.id)])]}):schema)};
  assignmentSnapshots.set(snapshot,result);assignmentSnapshots.set(result,result);return result;
}
function index(snapshot) {
  if (indexes.has(snapshot)) return indexes.get(snapshot);
  const result = { schemas: new Map(), submissions: new Map(), answers: new Map(), decisions: new Map(), flags: new Set(), references: new Map() };
  for (const schema of effectiveSnapshot(snapshot).schemas) if (!result.schemas.has(schema.dataset_id) || result.schemas.get(schema.dataset_id).version < schema.version) result.schemas.set(schema.dataset_id, schema);
  for (const row of snapshot.submissions) { const key = `${row.schema_id}:${row.record_id}:${row.member_id}`; if (!result.submissions.has(key) || result.submissions.get(key).revision < row.revision) result.submissions.set(key, row); }
  for (const row of snapshot.answers) { if (!result.answers.has(row.submission_id)) result.answers.set(row.submission_id, {}); result.answers.get(row.submission_id)[row.field_key] = row.value; }
  for (const row of snapshot.decisions) result.decisions.set(`${row.schema_id}:${row.record_id}:${row.field_key}`, row);
  for (const row of snapshot.events) {
    if (row.type === 'quality_flagged') result.flags.add(`${row.schema_id}:${row.record_id}:${row.field_key || '*'}`);
    if (row.type === 'reference_verified') result.references.set(`${row.schema_id}:${row.record_id}`, row);
  }
  indexes.set(snapshot, result); return result;
}

function validateFields(input) {
  if (!Array.isArray(input) || !input.length || input.length > 100) error('Create between 1 and 100 annotation fields.');
  const keys = new Set();
  return input.map((field, order) => {
    if (!field || typeof field !== 'object' || Array.isArray(field)) error('Each annotation field must be an object.');
    const key = String(field.key || '').trim();
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || keys.has(key)) error('Each field needs a unique key using lowercase letters, numbers and underscores.');
    keys.add(key);
    const condition = field.condition?.field ? { field: String(field.condition.field), equals: String(field.condition.equals ?? '') } : null;
    if (condition && (condition.field === key || !keys.has(condition.field))) error('Conditional questions must depend on an earlier question.');
    const name = String(field.name || key).trim();
    const type = field.type || 'single';
    if (!['single', 'multiple', 'ordinal', 'text', 'number', 'boolean'].includes(type)) error('Unsupported annotation field type.');
    const options = (Array.isArray(field.options) ? field.options : []).map(option => typeof option === 'string' ? { value: option.trim(), description: '' } : { value: String(option?.value || '').trim(), description: String(option?.description || '').trim() });
    if (['single', 'multiple', 'ordinal'].includes(type) && (!options.length || options.some(option => !option.value) || new Set(options.map(option => option.value)).size !== options.length)) error(`Define distinct, non-empty options for ${name}.`);
    const min = field.min === '' || field.min == null ? null : Number(field.min);
    const max = field.max === '' || field.max == null ? null : Number(field.max);
    if ((min !== null && !Number.isFinite(min)) || (max !== null && !Number.isFinite(max)) || (min !== null && max !== null && min > max)) error('Invalid numerical limits.');
    const tolerance = field.tolerance == null || field.tolerance === '' ? 0 : Number(field.tolerance);
    if (!Number.isFinite(tolerance) || tolerance < 0) error('Numerical tolerance must be non-negative.');
    return { key, name, type, display: field.display === 'radio' ? 'radio' : 'dropdown', order, options, required: field.required !== false, description: String(field.description || ''), condition, review: field.review === true || type === 'text', weighting: field.weighting === 'linear' ? 'linear' : 'quadratic', min, max, tolerance };
  });
}

function validateValues(schema, input, complete) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) error('Provide answers keyed by annotation field.');
  if (Object.keys(input).some(key => !schema.fields.some(field => field.key === key))) error('Unknown annotation field.');
  const values = {};
  for (const field of schema.fields) {
    if (!isVisible(field, values)) continue;
    const value = input[field.key];
    if (!present(value)) { if (complete && field.required) error(`Answer ${field.name} before submitting.`); continue; }
    const allowed = field.options.map(option => option.value);
    if (['single', 'ordinal'].includes(field.type) && !allowed.includes(value)) error(`Invalid label for ${field.name}.`);
    if (field.type === 'multiple' && (!Array.isArray(value) || value.some(option => !allowed.includes(option)) || new Set(value).size !== value.length)) error(`Invalid choices for ${field.name}.`);
    if (field.type === 'boolean' && typeof value !== 'boolean') error(`Choose Yes or No for ${field.name}.`);
    if (field.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value) || (field.min !== null && value < field.min) || (field.max !== null && value > field.max))) error(`Invalid number for ${field.name}.`);
    if (field.type === 'text' && (typeof value !== 'string' || value.length > 10000)) error(`Invalid text for ${field.name}.`);
    values[field.key] = field.type === 'multiple' ? [...value].sort() : value;
  }
  return values;
}

function currentSchema(snapshot, record) {
  return index(snapshot).schemas.get(record.dataset_id);
}
function latestSubmission(snapshot, schemaId, recordId, memberId) {
  return index(snapshot).submissions.get(`${schemaId}:${recordId}:${memberId}`);
}
function answersFor(snapshot, submission) {
  return { ...(index(snapshot).answers.get(submission?.id) || {}) };
}
function fieldOutcome(snapshot, schema, record, field) {
  const submissions = schema.annotator_ids.map(memberId => latestSubmission(snapshot, schema.id, record.id, memberId));
  const complete = submissions.every(row => row?.status === 'submitted');
  const values = submissions.map(row => row?.status === 'submitted' ? answersFor(snapshot, row)[field.key] : undefined);
  if (!complete) return { field: field.key, status: 'waiting', final: null };
  if (submissions.every(submission => !isVisible(field, answersFor(snapshot, submission)))) return { field: field.key, status: 'not_applicable', final: null };
  const previousDecision = index(snapshot).decisions.get(`${schema.id}:${record.id}:${field.key}`);
  const decision = previousDecision && schema.annotator_ids.every(memberId=>previousDecision.original_values?.some(row=>row.member_id===memberId)) ? previousDecision : null;
  if (decision) return { field: field.key, status: decision.outcome === 'resolved' ? 'adjudicated' : decision.outcome, final: decision.value ?? null, decision };
  if (index(snapshot).flags.has(`${schema.id}:${record.id}:${field.key}`) || index(snapshot).flags.has(`${schema.id}:${record.id}:*`)) return { field: field.key, status: 'review', final: null, values: values.map(value => value ?? null), quality_flag: true };
  const supplied = values.filter(present);
  const agreed = !field.review && (field.type === 'number' ? supplied.length > 0 && Math.max(...supplied) - Math.min(...supplied) <= field.tolerance : supplied.every(value => equal(value, supplied[0])));
  if (!supplied.length && !field.required) return { field: field.key, status: 'not_applicable', final: null };
  // An optional omission versus a supplied value is a disagreement, not a vote to discard the answer.
  if (agreed && supplied.length === values.length && schema.policy === 'accept_agreement') return { field: field.key, status: 'agreed', final: supplied[0] };
  return { field: field.key, status: 'review', final: null, values: values.map(value => value ?? null) };
}
function itemOutcome(snapshot, schema, record) {
  const fields = schema.fields.map(field => fieldOutcome(snapshot, schema, record, field));
  const finalized = fields.every(field => ['agreed', 'adjudicated', 'not_applicable'].includes(field.status));
  const excluded = fields.some(field => field.status === 'excluded') && fields.every(field => ['agreed','adjudicated','not_applicable','excluded'].includes(field.status));
  return { record_id: record.id, schema_id: schema.id, fields, finalized, excluded, finalization_status: finalized ? 'finalized' : excluded ? 'excluded' : 'pending' };
}

function command(snapshot, context, action, body) {
  snapshot=effectiveSnapshot(snapshot);
  const { projectId, actor, manager, records: rawRecords, datasets, members } = context;
  let records=rawRecords;
  const writes = Object.fromEntries(TABLES.map(table => [table, []]));
  const now = new Date().toISOString();
  const event = (type, details) => writes.events.push({ id: id(), project_id: projectId, type, actor_id: actor, at: now, ...details });
  if (action === 'research-manage') {
    if (!context.canAdmin) error('System administrator access is required.',403);
    const { entityType, entityId, operation } = body;
    const found = entityType === 'project' ? entityId === projectId : entityType === 'dataset' ? datasets.some(row=>row.id===entityId) : entityType === 'record' ? records.some(row=>row.id===entityId) : entityType === 'member' ? members.some(row=>row.id===entityId) : false;
    if (!found) error('Target not found in this project.',404);
    if (!['archive','restore','update','rename'].includes(operation)) error('Choose delete/archive, restore, rename or update.');
    if (!String(body.reason||'').trim()) error('A deletion or restoration reason is required.');
    const entity = entityType==='dataset'?datasets.find(row=>row.id===entityId):entityType==='record'?records.find(row=>row.id===entityId):entityType==='member'?members.find(row=>row.id===entityId):null;
    if(operation==='rename'){
      if(entityType!=='dataset'||!String(body.name||'').trim())error('Provide a dataset name.');
      event('entity_renamed',{entity_type:entityType,entity_id:entityId,name:String(body.name).trim().slice(0,120),reason:String(body.reason).trim()});return{writes,result:{ok:true}};
    }
    if(operation==='update'){
      if(entityType!=='record'||!String(body.text||'').trim())error('Provide the updated record text.');
      if(snapshot.events.some(event=>event.type==='project_frozen'))error('Frozen research cannot be edited. Create a new project version.',409);
      const prior=currentSchema(snapshot,entity);
      if(!prior)error('Use the ordinary record editor for unconfigured records.');
      const schema={...prior,configured_annotator_ids:undefined,id:id(),version:Math.max(...snapshot.schemas.filter(row=>row.dataset_id===entity.dataset_id).map(row=>row.version))+1,created_at:now,created_by:actor};
      writes.schemas.push(schema);
      event('record_revised',{record_id:entityId,schema_id:schema.id,text:String(body.text).trim(),reason:String(body.reason).trim()});
      event('schema_published',{schema_id:schema.id,dataset_id:entity.dataset_id,version:schema.version,reason:'Source record revision requires independent reannotation.'});
      return{writes,result:{ok:true,reannotationRequired:true}};
    }
    event(operation==='archive'?'entity_archived':'entity_restored',{entity_type:entityType,entity_id:entityId,entity_name:entity?.name||entity?.text?.slice(0,80)||entityId,reason:String(body.reason).trim()});
    return {writes,result:{ok:true}};
  }
  if(archived(snapshot,'project',projectId))error('Restore this deleted project before changing it.',409);
  records=records.filter(record=>!archived(snapshot,'record',record.id)&&!archived(snapshot,'dataset',record.dataset_id));
  if (snapshot.events.some(row => row.type === 'project_frozen')) error('This research version is frozen. Create a new project for further changes.', 409);
  if (action === 'research-publish') {
    if (!manager) error('Project manager access is required.', 403);
    if (!datasets.some(dataset => dataset.id === body.datasetId)) error('Dataset not found.', 404);
    if(archived(snapshot,'dataset',body.datasetId))error('Restore this deleted dataset before publishing.',409);
    const legacyIds = new Set(context.legacyAnnotations?.map(row => row.record_id));
    if (records.some(record => record.dataset_id === body.datasetId && legacyIds.has(record.id))) error('This dataset already contains legacy annotations. Import a separate dataset to use a new multi-field schema without reinterpreting prior labels.', 409);
    if (!Array.isArray(body.annotatorIds)) error('Choose assigned annotators.');
    if (body.contextColumns !== undefined && !Array.isArray(body.contextColumns)) error('Context columns must be a list.');
    const annotatorIds = [...new Set(body.annotatorIds || [])];
    if (!annotatorIds.length || annotatorIds.some(memberId => archived(snapshot,'member',memberId)||!members.some(member => member.id === memberId && (member.permissions ? member.permissions.annotate : member.role === 'annotator') && member.active))) error('Assign at least one active annotator.');
    const team=snapshot.events.filter(event=>event.type==='project_team_configured').at(-1);
    if(team&&annotatorIds.length<team.required_annotators)error(`This project requires ${team.required_annotators} annotators. Add or select the remaining team members before starting.`);
    if(team?.adjudicator_required&&!members.some(member=>member.active&&!archived(snapshot,'member',member.id)&&!annotatorIds.includes(member.id)&&member.roles?.includes('adjudicator')&&member.permissions?.review))error('Add a separate adjudicator before starting annotation.');
    const prior = snapshot.schemas.filter(row => row.dataset_id === body.datasetId);
    const textColumn = body.textColumn ? String(body.textColumn) : null;
    const datasetRecords = records.filter(record => record.dataset_id === body.datasetId);
    const sourceColumn = textColumn && datasetRecords.some(record => record.source_row && Object.hasOwn(record.source_row, textColumn));
    if (textColumn && (sourceColumn || textColumn !== 'text') && datasetRecords.some(record => !record.source_row || !Object.hasOwn(record.source_row, textColumn) || record.source_row[textColumn] == null || String(record.source_row[textColumn]).trim() === '')) error('The chosen text column must contain content for every record.');
    if (prior.length && body.confirmReannotation !== true) error('Publishing a new version requires explicit reannotation confirmation.', 409);
    const schema = { id: id(), project_id: projectId, dataset_id: body.datasetId, version: prior.length + 1, stage: ['practice','pilot','main'].includes(body.stage) ? body.stage : 'main', fields: validateFields(body.fields), annotator_ids: annotatorIds, policy: body.policy === 'review_all' ? 'review_all' : 'accept_agreement', guidebook: String(body.guidebook || ''), context_columns: [...new Set((body.contextColumns || []).map(String))], created_at: now, created_by: actor };
    schema.text_column = textColumn;
    writes.schemas.push(schema); event('schema_published', { schema_id: schema.id, dataset_id: body.datasetId, version: schema.version });
    return { writes, result: { schema } };
  }
  if (action === 'research-freeze') {
    if (!manager) error('Project manager access is required.', 403);
    const items = records.filter(record => currentSchema(snapshot, record));
    if (items.length !== records.length) error('Keep legacy and versioned research in separate projects before freezing a research version.', 409);
    if (!items.length || items.some(record => { const result = itemOutcome(snapshot, currentSchema(snapshot, record), record); return !result.finalized && !result.excluded; })) error('Resolve or explicitly exclude every research item before freezing.', 409);
    event('project_frozen', {}); return { writes, result: { ok: true } };
  }
  if (action === 'research-lifecycle') {
    if (!manager) error('Project manager access is required.', 403);
    if (!['DRAFT','PILOT','ACTIVE','ADJUDICATION','QUALITY_REVIEW'].includes(body.state)) error('Choose a valid project lifecycle state. Use Freeze to lock a completed version.');
    event('lifecycle_changed', { state: body.state }); return { writes, result: { ok: true } };
  }
  if (action === 'research-roles') {
    if (!(context.canRoles ?? actor === 'admin')) error('Only the project owner or system administrator can change role permissions.', 403);
    const target = members.find(member => member.id === body.memberId);
    if (!target) error('Choose a project member.');
    if (!Array.isArray(body.roles) || !body.roles.length || body.roles.some(role => role === 'lead' || !Object.hasOwn(ROLE_PERMISSIONS, role))) error('Choose valid project roles.');
    const roles = [...new Set(body.roles)];
    if (!String(body.reason || '').trim()) error('Document the reason for this permission change.');
    event('member_roles_changed', { member_id: target.id, roles, reason: String(body.reason).trim() });
    return { writes, result: { ok: true } };
  }
  if(action==='research-assign'){
    if(!manager)error('Project manager access is required.',403);
    const target=members.find(member=>member.id===body.memberId&&member.active&&(member.permissions?.annotate??member.role==='annotator')&&!archived(snapshot,'member',member.id));
    if(!target)error('Choose an active annotator.');
    const schemas=snapshot.schemas.filter(schema=>!snapshot.schemas.some(other=>other.dataset_id===schema.dataset_id&&other.version>schema.version)&&!archived(snapshot,'dataset',schema.dataset_id));
    for(const schema of schemas)if(!schema.annotator_ids.includes(target.id))event('schema_annotator_assigned',{schema_id:schema.id,member_id:target.id,reason:'Project manager assigned an annotator to existing published work.'});
    return{writes,result:{ok:true,assigned:schemas.length}};
  }
  const record = records.find(row => row.id === body.recordId);
  if (!record) error('Record not found in this project.', 404);
  if (archived(snapshot,'project',projectId) || archived(snapshot,'record',record.id) || archived(snapshot,'dataset',record.dataset_id) || archived(snapshot,'member',actor)) error('This item or membership has been deleted/archived.',404);
  const schema = currentSchema(snapshot, record);
  if (!schema || schema.id !== body.schemaId) error('The annotation schema changed. Reload before continuing.', 409);
  if (action === 'research-flag') {
    if (!manager && !context.canQuality && !schema.annotator_ids.includes(actor)) error('Item is not assigned to you.', 403);
    if (!String(body.reason || '').trim()) error('A quality flag reason is required.');
    if (body.fieldKey && !schema.fields.some(field => field.key === body.fieldKey)) error('Unknown annotation field.');
    if (snapshot.decisions.some(decision => decision.schema_id === schema.id && decision.record_id === record.id && (!body.fieldKey || body.fieldKey === decision.field_key))) error('A decided field requires a new schema version for another review.', 409);
    event('quality_flagged', { schema_id: schema.id, record_id: record.id, field_key: body.fieldKey || null, reason: String(body.reason).trim() });
    return { writes, result: { ok: true } };
  }
  if (action === 'research-reference') {
    if (!(context.canQuality ?? manager)) error('Quality reviewer access is required.', 403);
    if (body.verified !== true || !String(body.reason || '').trim()) error('Confirm that the reference labels were independently verified and document their source.');
    const values = validateValues(schema, body.values, true);
    event('reference_verified', { schema_id: schema.id, record_id: record.id, values, reason: String(body.reason).trim() });
    return { writes, result: { ok: true } };
  }
  const latest = latestSubmission(snapshot, schema.id, record.id, body.memberId || actor);
  if (action === 'research-reopen') {
    if (!manager) error('Project manager access is required.', 403);
    if (!String(body.reason || '').trim()) error('A reopening reason is required.');
    if (!latest || latest.status !== 'submitted') error('No locked submission to reopen.', 409);
    if (snapshot.decisions.some(row => row.schema_id === schema.id && row.record_id === record.id)) error('Adjudicated items require a new schema version for reannotation.', 409);
    const submission = { ...latest, id: id(), revision: latest.revision + 1, status: 'draft', updated_at: now, submitted_at: null };
    writes.submissions.push(submission);
    for (const [field_key, value] of Object.entries(answersFor(snapshot, latest))) writes.answers.push({ id: id(), project_id: projectId, submission_id: submission.id, field_key, value });
    event('submission_reopened', { record_id: record.id, submission_id: submission.id, previous_submission_id: latest.id, reason: String(body.reason).trim() });
    return { writes, result: { ok: true } };
  }
  if (action === 'research-save') {
    if (!schema.annotator_ids.includes(actor) || !(context.canAnnotate ?? !manager)) error('Only assigned independent annotators can submit.', 403);
    if (latest?.status === 'submitted') error('This submission is locked. Ask a manager to reopen it.', 409);
    if ((latest?.revision || 0) !== Number(body.revision || 0)) error('This draft changed in another session. Reload before saving.', 409);
    const acknowledged = snapshot.submissions.some(row => row.schema_id === schema.id && row.member_id === actor && row.codebook_acknowledged_at);
    if (body.submit === true && body.codebookAcknowledged !== true && !acknowledged) error('Acknowledge the current codebook before submitting.');
    const values = validateValues(schema, body.values, body.submit === true);
    const submission = { id: id(), project_id: projectId, schema_id: schema.id, record_id: record.id, member_id: actor, revision: (latest?.revision || 0) + 1, status: body.submit === true ? 'submitted' : 'draft', started_at: latest?.started_at || now, updated_at: now, submitted_at: body.submit === true ? now : null, codebook_acknowledged_at: body.submit === true ? now : null, notes: String(body.notes || '').slice(0, 10000) };
    writes.submissions.push(submission);
    for (const [field_key, value] of Object.entries(values)) writes.answers.push({ id: id(), project_id: projectId, submission_id: submission.id, field_key, value });
    event(body.submit ? 'submission_locked' : 'draft_saved', { record_id: record.id, schema_id: schema.id, submission_id: submission.id });
    if (body.submit) {
      const next = { ...snapshot, submissions: [...snapshot.submissions, submission], answers: [...snapshot.answers, ...writes.answers] };
      if (itemOutcome(next, schema, record).finalized) event('item_finalized', { record_id: record.id, schema_id: schema.id, method: schema.policy });
    }
    return { writes, result: { submission, values } };
  }
  if (action === 'research-decide') {
    if (!(context.canDecide ?? manager)) error('Adjudicator access is required.', 403);
    if (schema.annotator_ids.includes(actor)) error('An independent adjudicator must resolve this item; its annotators cannot adjudicate their own work.', 403);
    const field = schema.fields.find(row => row.key === body.fieldKey);
    if (!field) error('Annotation field not found.', 404);
    const outcome = fieldOutcome(snapshot, schema, record, field);
    if (!['review', 'escalated', 'excluded'].includes(outcome.status)) error('This field is not awaiting adjudication.', 409);
    if (!String(body.reason || '').trim()) error('An adjudication reason is required.');
    const resolution = body.outcome || 'resolved';
    if (!['resolved', 'escalated', 'excluded'].includes(resolution)) error('Invalid resolution outcome.');
    let value = null;
    if (resolution === 'resolved') {
      value = validateValues({ fields: [{ ...field, condition: null, required: true }] }, { [field.key]: body.value }, true)[field.key];
    }
    const decision = { id: id(), project_id: projectId, schema_id: schema.id, record_id: record.id, field_key: field.key, value, outcome: resolution, reason: String(body.reason).trim(), actor_id: actor, at: now, policy: schema.policy, original_values: schema.annotator_ids.map(member_id => ({ member_id, submission_id: latestSubmission(snapshot, schema.id, record.id, member_id).id, value: answersFor(snapshot, latestSubmission(snapshot, schema.id, record.id, member_id))[field.key] ?? null })) };
    writes.decisions.push(decision); event('field_adjudicated', { decision_id: decision.id, record_id: record.id, schema_id: schema.id });
    if (itemOutcome({ ...snapshot, decisions: [...snapshot.decisions, decision] }, schema, record).finalized) event('item_finalized', { record_id: record.id, schema_id: schema.id, method: 'adjudication' });
    return { writes, result: { decision } };
  }
  error('Unknown research operation.', 404);
}

function view(snapshot, context) {
  snapshot=effectiveSnapshot(snapshot);
  const { records: allRecords, actor, manager } = context;
  const records = allRecords.filter(record=>!archived(snapshot,'record',record.id)&&!archived(snapshot,'dataset',record.dataset_id));
  const inspect = context.inspect ?? manager;
  const canInspect = recordId => {
    const record = records.find(row => row.id === recordId);
    if (!record) return false;
    const schema = currentSchema(snapshot, record);
    return !schema?.annotator_ids.includes(actor) || latestSubmission(snapshot, schema.id, recordId, actor)?.status === 'submitted';
  };
  const items = records.filter(record => currentSchema(snapshot, record)).map(record => {
    const schema = currentSchema(snapshot, record);
    const submission = latestSubmission(snapshot, schema.id, record.id, actor);
    const reference = snapshot.events.filter(event => event.type === 'reference_verified' && event.schema_id === schema.id && event.record_id === record.id).at(-1);
    const outcome = manager && canInspect(record.id) ? itemOutcome(snapshot, schema, record) : {};
    if (outcome.fields && !inspect) outcome.fields = outcome.fields.map(({ field, status, final }) => ({ field, status, final }));
    return { record_id: record.id, schema_id: schema.id, assigned: schema.annotator_ids.includes(actor), submission: submission ? { ...submission, values: answersFor(snapshot, submission) } : null, flagged: snapshot.events.some(event => event.type === 'quality_flagged' && event.schema_id === schema.id && event.record_id === record.id && (manager || event.actor_id === actor)), ...(schema.stage === 'practice' && reference && submission?.status === 'submitted' ? { practice_feedback: reference.values } : {}), ...outcome };
  });
  const statistics = manager ? snapshot.schemas.filter(schema => !snapshot.schemas.some(other => other.dataset_id === schema.dataset_id && other.version > schema.version)).map(schema => {
    const schemaRecords = records.filter(record => record.dataset_id === schema.dataset_id && canInspect(record.id));
    return { schema_id: schema.id, dataset_id: schema.dataset_id, stage: schema.stage, fields: schema.fields.map(field => {
      const pairs = schemaRecords.map(record => schema.annotator_ids.map(memberId => {
        const submission = latestSubmission(snapshot, schema.id, record.id, memberId);
        return submission?.status === 'submitted' ? answersFor(snapshot, submission)[field.key] : undefined;
      }));
      const eligible = ['single', 'ordinal', 'boolean'].includes(field.type);
      const result = eligible ? categoricalReliability(pairs, field.options.map(option => option.value), { ordinal: field.type === 'ordinal', weighting: field.weighting }) : { observations: 0, rawAgreement: null, kappa: null, reason: 'Categorical reliability is not applicable to this field type', labels: [], confusionMatrix: [] };
      const submittedCounts = {}, finalCounts = {};
      for (const pair of pairs) for (const value of pair) if (present(value)) { const key = JSON.stringify(value); submittedCounts[key] = (submittedCounts[key] || 0) + 1; }
      for (const record of schemaRecords) { const outcome = fieldOutcome(snapshot, schema, record, field); if (['agreed','adjudicated'].includes(outcome.status)) { const key = JSON.stringify(outcome.final); finalCounts[key] = (finalCounts[key] || 0) + 1; } }
      return { key: field.key, name: field.name, ...result, submitted_distribution: submittedCounts, final_distribution: finalCounts };
    }) };
  }) : undefined;
  const workload = snapshot.schemas.filter(schema => !snapshot.schemas.some(other => other.dataset_id === schema.dataset_id && other.version > schema.version)).map(schema => {
    const count = records.filter(record => record.dataset_id === schema.dataset_id).length;
    return { schema_id: schema.id, items: count, fields: schema.fields.length, required_fields: schema.fields.filter(field => field.required).length, annotators: schema.annotator_ids.length, answers_per_annotator: count * schema.fields.length, total_answers: count * schema.fields.length * schema.annotator_ids.length };
  });
  const progress = manager ? snapshot.schemas.filter(schema => !snapshot.schemas.some(other => other.dataset_id === schema.dataset_id && other.version > schema.version)).flatMap(schema => schema.annotator_ids.map(member_id => {
    const assigned = records.filter(record => record.dataset_id === schema.dataset_id && canInspect(record.id));
    let completed = 0, answered = 0, checked = 0, correct = 0;
    for (const record of assigned) {
      const submission = latestSubmission(snapshot, schema.id, record.id, member_id);
      if (submission?.status !== 'submitted') continue;
      completed++;
      const values = answersFor(snapshot, submission); answered += Object.keys(values).length;
      const reference = snapshot.events.filter(event => event.type === 'reference_verified' && event.schema_id === schema.id && event.record_id === record.id).at(-1);
      if (reference) for (const [key, value] of Object.entries(reference.values)) { checked++; if (equal(values[key], value)) correct++; }
    }
    return { schema_id: schema.id, member_id, assigned: assigned.length, completed, answered, checked_reference_fields: checked, correct_reference_fields: correct, reference_accuracy: checked ? correct / checked : null };
  })) : undefined;
  const frozen = snapshot.events.some(row => row.type === 'project_frozen');
  return { team: snapshot.events.filter(event=>event.type==='project_team_configured').at(-1) || null, revision: snapshot.revision, schemas: snapshot.schemas, items, statistics, workload, progress, frozen, lifecycle: frozen ? 'FROZEN' : snapshot.events.filter(event => event.type === 'lifecycle_changed').at(-1)?.state || (snapshot.schemas.length ? 'ACTIVE' : 'DRAFT'), ...(manager && inspect ? { decisions: snapshot.decisions.filter(row => canInspect(row.record_id)), events: snapshot.events.filter(row => !row.record_id || canInspect(row.record_id)), submissions: snapshot.submissions.filter(row => row.status === 'submitted' && canInspect(row.record_id)).map(row => ({ ...row, current: latestSubmission(snapshot, row.schema_id, row.record_id, row.member_id)?.id === row.id, values: answersFor(snapshot, row) })) } : {}) };
}
module.exports = { TABLES, command, view, currentSchema, latestSubmission, answersFor, itemOutcome, validateFields, validateValues, isVisible, effectiveSnapshot };
