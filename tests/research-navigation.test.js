const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { JSDOM, VirtualConsole } = require('jsdom');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'hub-next-'));
process.env.LOCAL_DATA_FILE=path.join(folder,'data.json');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
fs.writeFileSync(process.env.LOCAL_DATA_FILE,JSON.stringify({projects:[{id:'p',name:'Study',labels:['Y','N'],guidebook:''}],datasets:[{id:'d',project_id:'p',name:'Messages',labels:['Y','N']}],records:Array.from({length:6},(_,i)=>({id:`r${i+1}`,project_id:'p',dataset_id:'d',text:`Message ${i+1}`,position:i+1,source_row:{source:`source ${i+1}`}})),members:[{id:'a',project_id:'p',name:'Alice',role:'annotator',active:true,code_hash:hash('a')},{id:'manager',project_id:'p',name:'Manager',role:'manager',active:true,code_hash:hash('manager')}],annotations:[]}));
const {handle}=require('../lib/api');
async function api(action,body={},code='manager',method='POST'){
  const result={};await handle({method,query:{action},body,headers:{'x-access-code':code}},{status(status){result.status=status;return this;},json(body){result.body=JSON.parse(JSON.stringify(body));},setHeader(){}});return result;
}
const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8').replace('<script src="/research-ui.js"></script>',()=>`<script>${fs.readFileSync(path.join(__dirname,'../public/research-ui.js'),'utf8')}</script>`);
const tick=()=>new Promise(resolve=>setTimeout(resolve,20));
async function until(predicate){for(let i=0;i<150;i++){if(predicate())return;await tick();}assert.fail('Timed out waiting for UI');}
function browser(code,slow=false){
  const requests=[],gates=[],errors=[];let failNext=false,blockDraft=false;
  const virtualConsole=new VirtualConsole();virtualConsole.on('jsdomError',error=>errors.push(error));
  const dom=new JSDOM(html,{url:'http://localhost',runScripts:'dangerously',virtualConsole,beforeParse(window){
    window.sessionStorage.setItem('annotation-code',code);window.confirm=()=>true;
    window.fetch=async(url,options={})=>{
      const action=url.split('?')[0].slice(5),body=options.body?JSON.parse(options.body):{};requests.push({action,body});
      if(action==='research-save'&&((body.submit&&slow)||(!body.submit&&blockDraft))){await new Promise(resolve=>gates.push(resolve));if(failNext){failNext=false;throw new Error('Temporary offline connection');}}
      const result=await api(action,body,options.headers?.['x-access-code'],options.method||'GET');return{ok:result.status<400,json:async()=>result.body};
    };
  }});
  return{dom,document:dom.window.document,requests,gates,errors,fail(){failNext=true;},blockDraft(){blockDraft=true;}};
}
test('Save & Next advances immediately, validates all fields once, remembers codebook, retries and preserves Previous answers',async()=>{
  const browsers=[];
  try{
    const published=await api('research-publish',{datasetId:'d',annotatorIds:['a'],fields:[{key:'intent',name:'Intent',options:['Y','N']},{key:'safety',name:'Safety',options:['Y','N']}]});assert.equal(published.status,200);
    const a=browser('a',true);browsers.push(a);await until(()=>a.document.querySelector('[data-page="annotate"]'));a.document.querySelector('[data-page="annotate"]').click();
    a.dom.window.eval('state.researchLegacy=true');a.document.querySelector('[data-page="annotate"]').click();
    assert.equal(a.document.querySelectorAll('[data-answer]').length,2,'entering annotation resets the old single-label view');
    assert.match(a.document.querySelector('[data-annotation-dataset]').textContent,/2 fields per record/);
    const fill=()=>a.document.querySelectorAll('[data-answer]').forEach(input=>{input.value='Y';input.dispatchEvent(new a.dom.window.Event('change',{bubbles:true}));});
    fill();a.document.querySelector('#research-ack').checked=true;a.document.querySelector('#research-submit').click();
    assert.equal(a.document.querySelector('[data-current-record]').textContent,'Record 2 of 6');
    assert.equal(a.document.querySelectorAll('[data-answer]').length,2);
    assert.equal(a.document.querySelector('#research-ack').closest('label').hidden,true);
    a.document.querySelector('#research-submit').click();assert.equal(a.document.querySelector('[data-current-record]').textContent,'Record 2 of 6','required questions validated before navigation');
    fill();a.document.querySelector('#research-submit').click();assert.equal(a.document.querySelector('[data-current-record]').textContent,'Record 3 of 6');
    await until(()=>a.gates.length===1);assert.equal(a.dom.window.eval('researchPending.length'),2,'both submissions preserved while network is blocked');
    a.document.querySelector('#research-previous').click();assert.equal(a.document.querySelector('[data-current-record]').textContent,'Record 2 of 6');assert.equal(a.document.querySelector('[data-answer="intent"]').value,'Y');assert.equal(a.document.querySelector('#research-form').disabled,true);
    a.document.querySelector('#research-next').click();assert.equal(a.document.querySelector('[data-current-record]').textContent,'Record 3 of 6');
    a.fail();a.gates.shift()();await until(()=>a.document.querySelector('[data-retry-research]'));
    assert.equal(a.dom.window.eval('researchPending.length'),2);
    a.document.querySelector('[data-retry-research]').click();await until(()=>a.gates.length===1);a.gates.shift()();await until(()=>a.gates.length===1);a.gates.shift()();await until(()=>a.dom.window.eval('researchPending.length===0'));
    assert.match(a.document.querySelector('[data-research-progress]').textContent,/2 saved and locked/);
    assert.equal(a.requests.filter(request=>request.action==='state').length,1,'no full-project reload on Save & Next');
    a.blockDraft();fill();await until(()=>a.gates.length===1);
    a.document.querySelector('#research-submit').click();assert.equal(a.document.querySelector('[data-current-record]').textContent,'Record 4 of 6','a draft autosave does not block next-record navigation');
    a.gates.shift()();await until(()=>a.gates.length===1);a.gates.shift()();await until(()=>a.dom.window.eval('researchPending.length===0'));
    const latest=await api('research-state',{},'a');assert.equal(latest.body.items.find(item=>item.record_id==='r3').submission.revision,2,'submission waits for and uses the autosave revision');
    const manager=browser('manager');browsers.push(manager);await until(()=>manager.document.querySelector('.research-dataset-table'));
    assert.equal(manager.document.querySelectorAll('.research-dataset-table tbody tr').length,5);
    assert.match(manager.document.querySelector('.research-dataset-table').textContent,/Alice/);
    assert.match(manager.document.querySelector('.research-dataset-table').textContent,/source 1/);
    assert.match(manager.document.querySelector('.research-dataset-table').textContent,/intent_final/);
    manager.document.querySelector('[data-results-next]').click();assert.equal(manager.document.querySelectorAll('.research-dataset-table tbody tr').length,1);assert.match(manager.document.querySelector('[data-results-page]').textContent,/6–6 of 6/);
    for(const item of browsers)assert.deepEqual(item.errors,[]);
  }finally{for(const browser of browsers)browser.dom.window.close();fs.rmSync(folder,{recursive:true,force:true});}
});
