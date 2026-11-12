const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');const {JSDOM,VirtualConsole}=require('jsdom');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'hub-team-'));
process.env.LOCAL_DATA_FILE=path.join(folder,'data.json');process.env.ADMIN_PASSWORD='team-test-password';process.env.RESEND_API_KEY='test';process.env.EMAIL_FROM='test@example.com';
fs.writeFileSync(process.env.LOCAL_DATA_FILE,JSON.stringify({projects:[],members:[],datasets:[],records:[],annotations:[]}));
const {handle}=require('../lib/api');let cookie;
async function call(action,body={},code,admin=false,method='POST',query={}){const result={headers:{}};await handle({method,query:{action,...query},body,headers:{...(code?{'x-access-code':code}:{}),...(admin?{cookie}:{})}},{status(status){result.status=status;return this;},json(body){result.body=JSON.parse(JSON.stringify(body));},setHeader(key,value){result.headers[key]=value;}});return result;}
test('project creation configures annotators and an independent adjudicator; deleted-project users can sign in safely',async()=>{
 const originalFetch=global.fetch;let dom;
 try{
  const invites=new Map();global.fetch=async(url,options)=>{const mail=JSON.parse(options.body);if(mail.text.includes('HUB-'))invites.set(Array.isArray(mail.to)?mail.to[0]:mail.to,mail.text.match(/HUB-[A-Z0-9_-]+/)[0]);return{ok:true,json:async()=>({id:'mail'})};};
  cookie=(await call('admin-login',{password:process.env.ADMIN_PASSWORD})).headers['Set-Cookie'].split(';')[0];
  const made=await call('admin-create-project',{name:'Team research',labels:['Y','N'],team:{annotatorCount:2,annotators:[{name:'Alice',email:'a@example.com'},{name:'Bob',email:'b@example.com'}],adjudicator:{name:'Judge',email:'judge@example.com'}}},null,true);
  assert.equal(made.status,201);assert.deepEqual(made.body.warnings,[]);const projectId=made.body.projectId;
  let admin=(await call('admin-project-state',{},null,true,'GET',{projectId})).body;
  assert.equal(admin.research.team.required_annotators,2);
  const annotators=admin.roster.filter(person=>person.permissions.annotate);assert.equal(annotators.length,2);
  const judge=admin.roster.find(person=>person.email==='judge@example.com');assert.equal(judge.permissions.review,true);assert.equal(judge.permissions.annotate,false);assert.deepEqual(judge.roles,['adjudicator']);
  const imported=await call('import-rows',{projectId,datasetName:'Messages',records:['Hello'],labels:['Y','N']},null,true);
  const setup={projectId,datasetId:imported.body.datasetId,fields:[{key:'intent',options:['Y','N']}],annotatorIds:[annotators[0].id]};
  assert.equal((await call('research-publish',setup,null,true)).status,400,'planned annotator count is enforced');
  setup.annotatorIds=annotators.map(person=>person.id);assert.equal((await call('research-publish',setup,null,true)).status,200);
  const accepted=await call('account-accept',{code:invites.get('a@example.com'),password:'A long account password'});assert.equal(accepted.status,200);const token=accepted.body.token;
  assert.equal((await call('research-manage',{projectId,entityType:'project',entityId:projectId,operation:'archive',reason:'Study deleted'},null,true)).status,200);
  const blocked=await call('account-login',{email:'a@example.com',password:'incorrect'});assert.equal(blocked.status,401);
  const signed=await call('account-login',{email:'a@example.com',password:'A long account password'});assert.equal(signed.status,200);assert.match(signed.body.token,/^ACCOUNT-/);assert.equal(signed.body.data.accountStatus,'project_deleted');assert.match(signed.body.data.message,/project has been deleted/);assert.equal(signed.body.data.project,undefined);
  assert.equal((await call('state',{},signed.body.token,false,'GET')).status,200);
  assert.equal((await call('research-state',{projectId},signed.body.token)).status,401,'notice session cannot access research data');
  assert.equal((await call('admin-state',{},signed.body.token,false,'GET')).status,401);
  const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8').replace('<script src="/research-ui.js"></script>',()=>`<script>${fs.readFileSync(path.join(__dirname,'../public/research-ui.js'),'utf8')}</script>`);const errors=[];const console=new VirtualConsole();console.on('jsdomError',error=>errors.push(error));
  dom=new JSDOM(html,{url:'http://localhost',runScripts:'dangerously',virtualConsole:console,beforeParse(window){window.sessionStorage.setItem('annotation-code',signed.body.token);window.fetch=async(url,options={})=>{const parsed=new URL(url,'http://localhost');const result=await call(parsed.pathname.slice(5),options.body?JSON.parse(options.body):{},options.headers?.['x-access-code'],false,options.method||'GET',Object.fromEntries(parsed.searchParams));return{ok:result.status<400,json:async()=>result.body};};}});
  for(let i=0;i<150&&!dom.window.document.querySelector('[data-account-signout]');i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.match(dom.window.document.body.textContent,/You're signed in/);assert.match(dom.window.document.body.textContent,/ask the administrator/);assert.equal(dom.window.document.querySelector('[data-project-delete],#delete-project,[data-delete-current-project]'),null);assert.deepEqual(errors,[]);
  const next=await call('admin-create-project',{name:'New project',labels:['Y','N']},null,true);const invited=await call('admin-invite',{projectId:next.body.projectId,name:'Alice',email:'a@example.com'},null,true);assert.equal(invited.status,201);
  const available=await call('state',{},signed.body.token,false,'GET');assert.equal(available.body.accountStatus,'project_available','an old deleted-project notice detects the new invitation');
  assert.equal((await call('account-login',{email:'a@example.com',password:'incorrect'})).status,401);
  const active=await call('account-login',{email:'a@example.com',password:'A long account password'});assert.equal(active.status,200);assert.equal(active.body.data.project.id,next.body.projectId);assert.equal(active.body.projects,undefined,'deleted project is not shown as a project choice');
  assert.equal((await call('account-accept',{code:invites.get('a@example.com'),password:'A long account password'})).status,401,'password sign-in redeems the pending invitation once');
  dom.window.close();
  dom=new JSDOM(html,{url:'http://localhost',runScripts:'dangerously',virtualConsole:console,beforeParse(window){window.confirm=()=>true;window.fetch=async(url,options={})=>{const parsed=new URL(url,'http://localhost');const result=await call(parsed.pathname.slice(5),options.body?JSON.parse(options.body):{},null,true,options.method||'GET',Object.fromEntries(parsed.searchParams));return{ok:result.status<400,json:async()=>result.body};};}});
  for(let i=0;i<150&&!dom.window.document.querySelector('[data-team-count]');i++)await new Promise(resolve=>setTimeout(resolve,20));
  const form=dom.window.document.querySelector('#admin-create-project-form');assert.ok(form.querySelector('[data-team-judge-email]'));
  const count=form.querySelector('[data-team-count]');count.value='3';count.dispatchEvent(new dom.window.Event('change'));assert.equal(form.querySelectorAll('[data-team-person]').length,3);
  form.querySelector('#admin-project-name').value='Created through team form';form.dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
  for(let i=0;i<150&&!dom.window.eval('state.data?.research?.team?.required_annotators===3');i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(dom.window.eval('state.data.research.team.required_annotators'),3);assert.deepEqual(errors,[]);
 }finally{if(dom)dom.window.close();global.fetch=originalFetch;fs.rmSync(folder,{recursive:true,force:true});}
});
