const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'hub-admin-research-'));
process.env.LOCAL_DATA_FILE=path.join(folder,'data.json');process.env.ADMIN_PASSWORD='admin-test-password';
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE,JSON.stringify({projects:[{id:'p',name:'Study',labels:['Y','N'],guidebook:''}],datasets:[{id:'d',project_id:'p',name:'Dataset',labels:['Y','N']}],records:[{id:'r',project_id:'p',dataset_id:'d',text:'Original source'}],members:[{id:'manager',project_id:'p',name:'Manager',role:'manager',active:true,code_hash:hash('manager')},{id:'a',project_id:'p',name:'Annotator',role:'annotator',active:true,code_hash:hash('a')}],annotations:[]}));
const {handle}=require('../lib/api');const {database}=require('../lib/local-db');let cookie;
const {JSDOM,VirtualConsole}=require('jsdom');
async function call(action,body={},code='manager',admin=false,method='POST',query={}){const result={headers:{}};await handle({method,query:{action,...query},body,headers:{'x-access-code':code,...(admin?{cookie}:{})}},{status(status){result.status=status;return this;},json(body){result.body=body;},setHeader(key,value){result.headers[key]=value;}});return result;}
test('admin edits create a new annotation version, deletes archive entities, and restores retain source and answers',async()=>{
try{
  const login=await call('admin-login',{password:process.env.ADMIN_PASSWORD});cookie=login.headers['Set-Cookie'].split(';')[0];
  const published=await call('research-publish',{datasetId:'d',annotatorIds:['a'],fields:[{key:'intent',options:['Y','N']},{key:'safety',options:['Y','N']}]});const schemaId=published.body.schema.id;
  assert.equal((await call('research-save',{recordId:'r',schemaId,values:{intent:'Y',safety:'N'},submit:true,codebookAcknowledged:true},'a')).status,200);
  assert.equal((await call('research-manage',{entityType:'record',entityId:'r',operation:'archive',reason:'Unauthorized'})).status,403);
  const edit=await call('record-update',{projectId:'p',recordId:'r',text:'Revised source'},null,true);assert.equal(edit.status,200);assert.equal(edit.body.reannotationRequired,true);
  let own=(await call('state',{},'a',false,'GET')).body;assert.equal(own.project.records[0].text,'Revised source');assert.equal(own.research.items[0].submission,null);
  let snapshot=await database('rpc/research_snapshot',{body:{p_project_id:'p'}});assert.equal(snapshot.schemas.length,2);assert.equal(snapshot.answers.length,2);assert.equal((await database('records',{query:{id:'eq.r'}}))[0].text,'Original source');
  const restore=async(type,id)=>{assert.equal((await call('research-manage',{projectId:'p',entityType:type,entityId:id,operation:'restore',reason:'Restore test'},null,true)).status,200);};
  assert.equal((await call('record-delete',{projectId:'p',recordId:'r'},null,true)).status,200);assert.equal((await call('state',{},'a',false,'GET')).body.project.records.length,0);await restore('record','r');
  assert.equal((await call('dataset-delete',{projectId:'p',datasetId:'d'},null,true)).status,200);assert.equal((await call('state',{},'a',false,'GET')).body.project.datasets.length,0);await restore('dataset','d');
  assert.equal((await call('member-delete',{projectId:'p',memberId:'a'},null,true)).status,200);assert.equal((await call('state',{},'a',false,'GET')).status,403);assert.equal((await call('login',{code:'a'},'a')).status,403);await restore('member','a');
  assert.equal((await call('state',{},'a',false,'GET')).status,200);
  assert.equal((await call('project-delete',{projectId:'p'},null,true)).status,200);assert.equal((await call('state',{},'a',false,'GET')).status,403);
  const adminState=await call('admin-state',{},null,true,'GET');assert.equal(adminState.body.projects[0].archived,true);await restore('project','p');
  snapshot=await database('rpc/research_snapshot',{body:{p_project_id:'p'}});assert.equal(snapshot.answers.length,2);assert.equal(snapshot.events.filter(event=>event.type==='entity_archived').length,4);
  const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8').replace('<script src="/research-ui.js"></script>',()=>`<script>${fs.readFileSync(path.join(__dirname,'../public/research-ui.js'),'utf8')}</script>`);
  const errors=[];const console=new VirtualConsole();console.on('jsdomError',error=>errors.push(error));
  const dom=new JSDOM(html,{url:'http://localhost',runScripts:'dangerously',virtualConsole:console,beforeParse(window){window.confirm=()=>true;window.fetch=async(url,options={})=>{const parsed=new URL(url,'http://localhost');const result=await call(parsed.pathname.slice(5),options.body?JSON.parse(options.body):{},undefined,true,options.method||'GET',Object.fromEntries(parsed.searchParams));return{ok:result.status<400,json:async()=>result.body};};}});
  try{
    const until=async(predicate)=>{for(let i=0;i<150;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,20));}assert.fail('Admin controls did not appear');};
    await until(()=>dom.window.document.querySelector('[data-project-delete]'));
    dom.window.document.querySelector('[data-project-view="team"]').click();await until(()=>dom.window.document.querySelector('[data-delete-current-project]'));
    assert.equal(dom.window.document.querySelector('[data-delete-dataset]').closest('details'),null,'dataset Delete is visible outside collapsed setup');
    assert.equal(dom.window.document.querySelector('#delete-record').closest('details'),null,'record controls are visible');
    assert.deepEqual(errors,[]);
  }finally{dom.window.close();}
}finally{fs.rmSync(folder,{recursive:true,force:true});}
});
