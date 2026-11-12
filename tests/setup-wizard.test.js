const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {JSDOM,VirtualConsole}=require('jsdom');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'hub-wizard-'));
process.env.LOCAL_DATA_FILE=path.join(folder,'data.json');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE,JSON.stringify({projects:[{id:'p',name:'Study',labels:['Yes','No'],guidebook:''}],members:[{id:'manager',project_id:'p',name:'Manager',role:'manager',active:true,code_hash:hash('manager')},{id:'a',project_id:'p',name:'Alice',role:'annotator',active:true,code_hash:hash('a')}],datasets:[],records:[],annotations:[]}));
const {handle}=require('../lib/api');
const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8').replace('<script src="/research-ui.js"></script>',()=>`<script>${fs.readFileSync(path.join(__dirname,'../public/research-ui.js'),'utf8')}</script>`);
async function api(action,body={},code='manager',method='POST'){const result={};await handle({method,query:{action},body,headers:{'x-access-code':code}},{status(status){result.status=status;return this;},json(body){result.body=JSON.parse(JSON.stringify(body));},setHeader(){}});return result;}
const tick=()=>new Promise(resolve=>setTimeout(resolve,20));
async function until(predicate){for(let i=0;i<200;i++){if(predicate())return;await tick();}assert.fail('Wizard did not reach expected state');}
function browser(code){const errors=[],requests=[];const console=new VirtualConsole();console.on('jsdomError',error=>errors.push(error));const dom=new JSDOM(html,{url:'http://localhost',runScripts:'dangerously',virtualConsole:console,beforeParse(window){window.sessionStorage.setItem('annotation-code',code);window.confirm=()=>true;window.fetch=async(url,options={})=>{const action=url.split('?')[0].slice(5),body=options.body?JSON.parse(options.body):{};requests.push({action,body});const result=await api(action,body,options.headers?.['x-access-code'],options.method||'GET');return{ok:result.status<400,json:async()=>result.body};};}});return{dom,document:dom.window.document,errors,requests};}
test('guided upload creates the requested field count, persists radio/dropdown choices and labels one record at a time',async()=>{
  const browsers=[];
  try{
    const manager=browser('manager');browsers.push(manager);await until(()=>manager.document.querySelector('[data-page="team"]'));manager.document.querySelector('[data-page="team"]').click();
    assert.equal(manager.document.querySelectorAll('.setup-question').length,1);
    assert.equal(manager.document.querySelector('#setup-count-label').hidden,true);
    const csv='uid,comment,other\n1,How are you?,PRIVATE\n2,Goodbye,SECRET';
    const upload=manager.document.querySelector('#setup-upload');Object.defineProperty(upload,'files',{value:[{name:'messages.csv',size:csv.length,text:async()=>csv}],configurable:true});upload.dispatchEvent(new manager.dom.window.Event('change'));
    await until(()=>manager.document.querySelector('#setup-text-column').options.length===4);
    assert.deepEqual([...manager.document.querySelector('#setup-text-column').options].slice(1).map(option=>option.value),['uid','comment','other']);
    manager.document.querySelector('#setup-text-column').value='comment';manager.document.querySelector('#setup-text-column').dispatchEvent(new manager.dom.window.Event('change'));
    const multi=manager.document.querySelector('[name="setup-mode"][value="multi"]');multi.checked=true;multi.dispatchEvent(new manager.dom.window.Event('change'));
    const count=manager.document.querySelector('#setup-field-count');count.value='2';count.dispatchEvent(new manager.dom.window.Event('change'));
    assert.equal(manager.document.querySelectorAll('.setup-question').length,2);
    const cards=manager.document.querySelectorAll('.setup-question');
    cards[0].querySelector('[data-prop="name"]').value='Intent';cards[0].querySelector('[data-prop="options"]').value='Question, Greeting, Other';cards[0].querySelector('[data-prop="display"]').value='radio';
    cards[1].querySelector('[data-prop="name"]').value='Safety';cards[1].querySelector('[data-prop="options"]').value='Safe\nUnsafe\nUncertain';
    count.value='3';count.dispatchEvent(new manager.dom.window.Event('change'));assert.equal(manager.document.querySelectorAll('.setup-question').length,3);count.value='2';count.dispatchEvent(new manager.dom.window.Event('change'));assert.equal(manager.document.querySelector('[data-prop="name"]').value,'Intent');
    manager.document.querySelector('#research-publish').click();
    await until(()=>manager.requests.some(row=>row.action==='research-publish'));
    await until(()=>!manager.document.querySelector('#research-publish').disabled);
    const publish=manager.requests.find(row=>row.action==='research-publish').body;
    assert.equal(publish.textColumn,'comment');assert.equal(publish.fields.length,2);assert.equal(publish.fields[0].key,'intent');assert.equal(publish.fields[0].display,'radio');
    const a=browser('a');browsers.push(a);await until(()=>a.document.querySelector('[data-page="annotate"]'));a.document.querySelector('[data-page="annotate"]').click();
    assert.equal(a.document.querySelector('.task-text').textContent,'How are you?');assert.equal(a.document.querySelectorAll('[data-radio="intent"]').length,3);assert.equal(a.document.querySelectorAll('[data-answer="safety"]').length,1);
    const radio=a.document.querySelector('[data-radio="intent"][value="Greeting"]');radio.checked=true;radio.dispatchEvent(new a.dom.window.Event('change',{bubbles:true}));a.document.querySelector('[data-answer="safety"]').value='Safe';a.document.querySelector('#research-ack').checked=true;a.document.querySelector('#research-submit').click();
    assert.equal(a.document.querySelector('.task-text').textContent,'Goodbye');await until(()=>a.dom.window.eval('researchPending.length===0'));
    const state=(await api('state',{},'a','GET')).body;assert.deepEqual(state.research.items[0].submission.values,{intent:'Greeting',safety:'Safe'});assert.ok(!JSON.stringify(state).includes('PRIVATE'));
    await manager.dom.window.eval('loadState()');manager.document.querySelector('[data-page="team"]').click();const dataset=manager.document.querySelector('#research-dataset');dataset.value=publish.datasetId;dataset.dispatchEvent(new manager.dom.window.Event('change'));assert.equal(manager.document.querySelector('#setup-field-count').value,'2');assert.equal(manager.document.querySelector('[data-prop="display"]').value,'radio');
    const single=manager.document.querySelector('[name="setup-mode"][value="single"]');single.checked=true;single.dispatchEvent(new manager.dom.window.Event('change'));assert.equal(manager.document.querySelectorAll('.setup-question').length,1);assert.equal(manager.document.querySelector('#setup-count-label').hidden,true);
    manager.document.querySelector('#research-publish').click();await until(()=>manager.requests.filter(row=>row.action==='research-publish').length===2);await until(()=>!manager.document.querySelector('#research-publish').disabled);
    const updated=(await api('research-state')).body;assert.equal(updated.schemas.length,2);assert.equal(updated.schemas[1].fields.length,1);assert.equal(updated.submissions[0].values.intent,'Greeting','earlier annotations are preserved when setup changes');
    for(const browser of browsers)assert.deepEqual(browser.errors,[]);
  }finally{for(const browser of browsers)browser.dom.window.close();fs.rmSync(folder,{recursive:true,force:true});}
});
