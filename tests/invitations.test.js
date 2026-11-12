const {test}=require('node:test');
const assert=require('node:assert/strict');
process.env.SUPABASE_URL='https://database.example';
process.env.SUPABASE_SERVICE_ROLE_KEY='test-database-key';
process.env.ADMIN_PASSWORD='test-admin-password';
process.env.RESEND_API_KEY='test-email-key';
process.env.EMAIL_FROM='Annotation Hub <onboarding@resend.dev>';
delete process.env.LOCAL_DATA_FILE;
const {handle}=require('../lib/api');
async function call(action,body,cookie){
  const result={headers:{}};
  const response={status(value){result.status=value;return this;},json(value){result.body=value;},setHeader(key,value){result.headers[key]=value;}};
  await handle({method:'POST',query:{action},headers:{cookie},body},response);
  return result;
}
function mockProvider(providerStatus,providerBody,{duplicate=false}={}){
  const requests=[];
  global.fetch=async (url,options={})=>{
    requests.push({url:String(url),...options});
    if(String(url).startsWith('https://api.resend.com/')) return {ok:providerStatus<400,status:providerStatus,json:async()=>providerBody};
    const address=new URL(url);
    let body=[];
    if(address.pathname.endsWith('/projects')) body=[{id:'project-1',name:'Test project',labels:['Yes'],guidebook:''}];
    if(address.pathname.endsWith('/members')&&(!options.method||options.method==='GET'))body=duplicate?[{id:'existing-member'}]:[];
    if(address.pathname.endsWith('/members')&&options.method==='POST')body=[{id:'new-member'}];
    return {ok:true,status:200,text:async()=>JSON.stringify(body)};
  };
  return requests;
}
for(const [name,status,body,expected] of [
  ['testing restrictions',403,{name:'validation_error',message:'You can only send testing emails to your own email address'},/testing mode/],
  ['unverified sender',403,{name:'validation_error',message:'The example.com domain is not verified'},/sender domain is not verified/],
  ['invalid API key',401,{name:'validation_error',message:'API key is invalid'},/API key or its sending permissions/],
  ['sending limit',429,{name:'rate_limit_exceeded',message:'Too many requests'},/sending limit/],
])test(`invitation exposes actionable ${name} error and rolls back member`,async()=>{
  const requests=mockProvider(status,body);
  const login=await call('admin-login',{password:process.env.ADMIN_PASSWORD});
  const cookie=login.headers['Set-Cookie'].split(';')[0];
  const response=await call('admin-invite',{projectId:'project-1',name:'Invitee',email:'invitee@example.com',role:'annotator'},cookie);
  assert.equal(response.status,502); assert.match(response.body.error,expected);
  assert.ok(requests.some(r=>r.method==='DELETE'),'Undelivered invitation must not leave active access');
  assert.ok(!JSON.stringify(response.body).includes(process.env.RESEND_API_KEY));
});
test('duplicate project member is reported without sending email',async()=>{
  const requests=mockProvider(200,{id:'email-1'},{duplicate:true});
  const login=await call('admin-login',{password:process.env.ADMIN_PASSWORD});
  const response=await call('admin-invite',{projectId:'project-1',name:'Invitee',email:'invitee@example.com'},login.headers['Set-Cookie'].split(';')[0]);
  assert.equal(response.status,409); assert.match(response.body.error,/already has active access/);
  assert.ok(!requests.some(r=>r.url.startsWith('https://api.resend.com/')));
});
test('successful invitation emails a code while keeping it out of the API response',async()=>{
  const requests=mockProvider(200,{id:'email-1'});
  const login=await call('admin-login',{password:process.env.ADMIN_PASSWORD});
  const response=await call('admin-invite',{projectId:'project-1',name:'Invitee',email:'invitee@example.com'},login.headers['Set-Cookie'].split(';')[0]);
  assert.equal(response.status,201); assert.equal(response.body.sent,true); assert.equal(response.body.code,undefined);
  const mail=requests.find(r=>r.url.startsWith('https://api.resend.com/'));
  assert.match(JSON.parse(mail.body).text,/HUB-/);
  assert.match(JSON.parse(mail.body).text,/https:\/\/textannotation\.vercel\.app/);
  assert.ok(!requests.some(r=>r.method==='DELETE'));
});
