const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-permissions-'));
process.env.LOCAL_DATA_FILE = path.join(folder, 'data.json');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE, JSON.stringify({ projects: [{ id: 'p', name: 'Research', labels: ['A','B'], guidebook: '' }], datasets: [{ id:'d', project_id:'p', name:'Messages', labels:['A','B'] }], records: [{ id:'r', project_id:'p', dataset_id:'d', text:'Sensitive source text' }], annotations: [], members: ['owner','a','judge','reader'].map(id => ({ id, project_id:'p', name:id, role: id === 'owner' ? 'lead' : 'annotator', active:true, code_hash:hash(id) })) }));
const { handle } = require('../lib/api');
async function call(action, body = {}, member = 'owner', method = 'POST') {
  const result = { headers:{} }; await handle({ method, query:{ action }, body, headers:{'x-access-code':member} }, {status(status){result.status=status;return this;},json(body){result.body=body;},send(body){result.body=body;},setHeader(key,value){result.headers[key]=value;}}); return result;
}
test('owner annotation stays blinded, adjudicators act separately, and researchers receive aggregate/final outputs', async () => {
  try {
    for (const [memberId,roles] of [['owner',['manager','annotator']], ['judge',['adjudicator']], ['reader',['researcher']]]) assert.equal((await call('research-roles',{memberId,roles,reason:'Research responsibilities'})).status,200);
    const schema = (await call('research-publish',{datasetId:'d',annotatorIds:['owner','a'],fields:[{key:'label',options:['A','B','C']}]})).body.schema;
    const save = (member,value) => call('research-save',{recordId:'r',schemaId:schema.id,values:{label:value},submit:true,codebookAcknowledged:true},member);
    assert.equal((await save('a','B')).status,200);
    const blind = (await call('state',{},'owner','GET')).body;
    assert.equal(blind.member.permissions.manage,true); assert.equal(blind.member.permissions.annotate,true);
    assert.equal(blind.research.submissions.length,0);
    assert.equal(blind.research.statistics[0].fields[0].observations,0);
    assert.deepEqual(blind.research.statistics[0].fields[0].submitted_distribution,{});
    assert.equal((await call('research-package',{},'owner','GET')).status,403);
    assert.equal((await save('owner','A')).status,200);
    assert.equal((await call('research-decide',{recordId:'r',schemaId:schema.id,fieldKey:'label',value:'C',reason:'Third label'},'owner')).status,403,'an annotating owner cannot adjudicate their own item');
    assert.equal((await call('research-decide',{recordId:'r',schemaId:schema.id,fieldKey:'label',value:'C',reason:'Independent adjudication'},'judge')).status,200);
    assert.equal((await call('research-publish',{datasetId:'d',annotatorIds:['owner','a'],fields:[{key:'label',options:['A']}]},'judge')).status,403);
    const reader = (await call('state',{},'reader','GET')).body;
    assert.equal(reader.research.submissions,undefined); assert.equal(reader.research.decisions,undefined); assert.equal(reader.research.items[0].fields[0].decision,undefined);
    assert.equal(reader.research.items[0].fields[0].final,'C');
    assert.ok(!JSON.stringify(reader).includes('Sensitive source text'));
    assert.equal((await call('research-decide',{recordId:'r',schemaId:schema.id,fieldKey:'label',value:'A',reason:'Unauthorized'},'reader')).status,403);
    const output = await call('research-package',{},'reader','GET'); assert.equal(output.status,200); assert.ok(Buffer.isBuffer(output.body));
    assert.ok(!output.body.includes(Buffer.from('annotations_long.csv')),'final-only package excludes individual annotations');
  } finally { fs.rmSync(folder,{recursive:true,force:true}); }
});
