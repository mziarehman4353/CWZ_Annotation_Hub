const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const research = require('../lib/research');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('PostgreSQL migrations, atomic research commits, privileges and invitation redemption', async () => {
  const db = await PGlite.create();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    // PGlite supplies gen_random_uuid in core; the hosted-only extension is unnecessary here.
    const schema = read('supabase/schema.sql').replace('create extension if not exists pgcrypto;', '');
    const migrations = ['20261112_dataset_labels.sql', '20261112_accounts.sql', '20261112_import_metadata.sql', '20261112_research_workflow.sql'].map(file => read(`supabase/migrations/${file}`));
    for (let pass = 0; pass < 2; pass++) { await db.exec(schema); for (const migration of migrations) await db.exec(migration); }
    const projectId = crypto.randomUUID(), datasetId = crypto.randomUUID(), recordId = crypto.randomUUID(), a = crypto.randomUUID(), b = crypto.randomUUID();
    await db.query('insert into projects(id,name) values($1,$2)', [projectId, 'Research']);
    await db.query('insert into datasets(id,project_id,name,labels) values($1,$2,$3,$4)', [datasetId, projectId, 'Messages', JSON.stringify(['A','B'])]);
    await db.query('insert into records(id,project_id,dataset_id,text) values($1,$2,$3,$4)', [recordId, projectId, datasetId, 'Example']);
    for (const member of [a,b]) await db.query('insert into members(id,project_id,name,email,role,code_hash,invite_expires_at) values($1,$2,$3,$4,$5,$6,now()+interval \'1 day\')', [member,projectId,'Annotator',`${member}@example.com`,'annotator',member]);
    const snapshot = async () => (await db.query('select research_snapshot($1) as snapshot', [projectId])).rows[0].snapshot;
    const context = { projectId, actor: 'admin', manager: true, records: [{ id: recordId, dataset_id: datasetId }], datasets: [{ id: datasetId }], members: [a,b].map(id => ({ id, active: true, role: 'annotator' })), legacyAnnotations: [] };
    const run = async (action, body, override = {}) => { const state = await snapshot(); const operation = research.command(state, { ...context, ...override }, action, body); await db.query('select research_commit($1,$2,$3)', [projectId,state.revision,JSON.stringify(operation.writes)]); return operation.result; };
    const { schema: published } = await run('research-publish', { datasetId, annotatorIds: [a,b], fields: [{ key: 'label', options: ['A','B','C'] }] });
    for (const [actor, label] of [[a,'A'],[b,'B']]) await run('research-save', { recordId, schemaId: published.id, values: { label }, submit: true, codebookAcknowledged: true }, { actor, manager: false });
    await run('research-decide', { recordId, schemaId: published.id, fieldKey: 'label', value: 'C', reason: 'Third label justified' });
    const state = await snapshot(); assert.equal(state.answers.length, 2); assert.equal(state.decisions[0].value, 'C');
    assert.equal((await db.query('select count(*)::integer as count from research_fields')).rows[0].count,1);
    assert.equal((await db.query('select count(*)::integer as count from research_field_options')).rows[0].count,3);
    await assert.rejects(db.query('update records set text=$2 where id=$1',[recordId,'Changed source']),/immutable/);
    await assert.rejects(db.query('delete from datasets where id=$1',[datasetId]),/immutable/);
    assert.equal(research.itemOutcome(state, published, context.records[0]).finalized, true);
    await assert.rejects(db.query('select research_commit($1,$2,$3)', [projectId,0,'{}']), /changed/);
    const event = { id: crypto.randomUUID(), project_id: projectId, type: 'test', at: new Date().toISOString() };
    const bad = { ...event, project_id: crypto.randomUUID(), id: crypto.randomUUID() };
    await assert.rejects(db.query('select research_commit($1,$2,$3)', [projectId,state.revision,JSON.stringify({ events: [event,bad] })]), /scope/);
    assert.equal((await snapshot()).revision, state.revision, 'failed transaction rolls back its revision and inserts');
    await db.exec('set role anon;');
    await assert.rejects(db.query('select research_snapshot($1)', [projectId]), /permission denied/);
    await assert.rejects(db.query('select * from research_answers'), /permission denied/);
    await db.exec('reset role;');
    const accountId = crypto.randomUUID();
    await db.query('select account_accept_invitation($1,$2,$3,$4,$5,$6,now()+interval \'8 hours\')', [a,accountId,`${a}@example.com`,'password-hash','replacement-hash','session-hash']);
    await assert.rejects(db.query('select account_accept_invitation($1,$2,$3,$4,$5,$6,now()+interval \'8 hours\')', [a,accountId,`${a}@example.com`,'password-hash','replacement-hash','other-session-hash']), /already used/);
    assert.equal((await db.query('select count(*)::integer as count from account_sessions')).rows[0].count, 1);
  } finally { await db.close(); }
});
