const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'hub-late-'));
process.env.LOCAL_DATA_FILE=path.join(folder,'data.json');process.env.RESEND_API_KEY='test';process.env.EMAIL_FROM='test@example.com';
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE,JSON.stringify({projects:[{id:'p',name:'Study',labels:['Y','N'],guidebook:''}],datasets:[{id:'d',project_id:'p',name:'Messages',labels:['Y','N']}],records:[{id:'r1',project_id:'p',dataset_id:'d',text:'First'},{id:'r2',project_id:'p',dataset_id:'d',text:'Second'}],members:['manager','a','b'].map(id=>({id,project_id:'p',name:id,role:id==='manager'?'manager':'annotator',active:true,code_hash:hash(id)})),annotations:[]}));
const {handle}=require('../lib/api');const {database}=require('../lib/local-db');
async function call(action,body={},code='manager',method='POST'){const result={};await handle({method,query:{action},body,headers:{'x-access-code':code}},{status(status){result.status=status;return this;},json(body){result.body=body;},setHeader(){}});return result;}
test('late annotators receive published questions without resetting original answers or schema versions',async()=>{
  const originalFetch=global.fetch;
  try{
    const schema=(await call('research-publish',{datasetId:'d',annotatorIds:['a'],fields:[{key:'intent',options:['Y','N']},{key:'safety',options:['Y','N']}]})).body.schema;
    const save=(code,recordId,safety='Y')=>call('research-save',{recordId,schemaId:schema.id,values:{intent:'Y',safety},submit:true,codebookAcknowledged:true},code);
    assert.equal((await save('a','r1')).status,200);assert.equal((await save('a','r2')).status,200);
    const before=await database('rpc/research_snapshot',{body:{p_project_id:'p'}});
    const second=await call('state',{},'b','GET');assert.equal(second.status,200);assert.equal(second.body.research.items.filter(item=>item.assigned).length,2);assert.equal(second.body.research.schemas[0].fields.length,2);assert.equal(second.body.research.schemas[0].id,schema.id);assert.equal(second.body.research.submissions,undefined);
    assert.equal((await save('b','r1','N')).status,200);
    assert.equal((await call('research-decide',{recordId:'r1',schemaId:schema.id,fieldKey:'safety',value:'Y',reason:'Independent decision for the original two-rater group'})).status,200);
    let mail;
    global.fetch=async(url,options)=>{if(String(url).includes('resend.com')){const sent=JSON.parse(options.body);if(sent.text.includes('HUB-'))mail=sent;}return{ok:true,json:async()=>({id:'mail'})};};
    const invited=await call('invite',{name:'Third annotator',email:'third@example.com'});assert.equal(invited.status,201);assert.ok(mail.text.includes('HUB-'));
    const code=mail.text.match(/HUB-[A-Z0-9_-]+/)[0];
    const accepted=await call('account-accept',{code,password:'A long invitation password'});assert.equal(accepted.status,200);const token=accepted.body.token;
    const third=accepted.body.data.research;assert.equal(third.items.filter(item=>item.assigned).length,2);assert.equal(third.schemas[0].annotator_ids.length,3);assert.equal(third.schemas[0].version,1);
    assert.equal((await save(token,'r1')).status,200);
    const report=(await call('research-state')).body;
    assert.equal(report.items.find(item=>item.record_id==='r1').fields.find(field=>field.field==='safety').status,'review','a decision for an earlier rater group cannot finalize an expanded group');
    assert.equal(report.statistics[0].fields[0].fleissObservations,1);
    const after=await database('rpc/research_snapshot',{body:{p_project_id:'p'}});assert.equal(after.schemas.length,1);for(const answer of before.answers)assert.ok(after.answers.some(row=>row.id===answer.id&&row.value===answer.value));
    assert.equal((await call('state',{},'b','GET')).body.research.schemas[0].annotator_ids.length,3);
    assert.equal((await database('rpc/research_snapshot',{body:{p_project_id:'p'}})).events.filter(event=>event.type==='schema_annotator_assigned').length,2,'assignment repair is idempotent');
  }finally{global.fetch=originalFetch;fs.rmSync(folder,{recursive:true,force:true});}
});
