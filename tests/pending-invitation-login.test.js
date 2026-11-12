const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'hub-pending-login-'));process.env.LOCAL_DATA_FILE=path.join(folder,'data.json');
const {passwordHash}=require('../lib/accounts');const {handle}=require('../lib/api');
async function call(body){const result={};await handle({method:'POST',query:{action:'account-login'},body,headers:{}},{status(status){result.status=status;return this;},json(body){result.body=body;},setHeader(){}});return result;}
test('existing accounts can choose pending invitations; expired, revoked and other-account memberships remain inaccessible',async()=>{
try{
 const hash=await passwordHash('Existing account password');const future=new Date(Date.now()+3600000).toISOString();const old='2020-01-01T00:00:00Z';
 const row=(id,project_id,extra={})=>({id,project_id,email:'member@example.com',name:id,role:'annotator',active:true,code_hash:crypto.createHash('sha256').update(id).digest('hex'),...extra});
 fs.writeFileSync(process.env.LOCAL_DATA_FILE,JSON.stringify({projects:['old','first','second','expired','foreign','revoked'].map(id=>({id,name:id,labels:['Y','N'],guidebook:''})),accounts:[{id:'account',email:'member@example.com',password_hash:hash},{id:'other',email:'other@example.com',password_hash:hash}],members:[row('old-member','old',{account_id:'account'}),row('invite-one','first',{invite_expires_at:future}),row('invite-two','second',{invite_expires_at:future}),row('expired-invite','expired',{invite_expires_at:old}),row('foreign-member','foreign',{account_id:'other'}),row('revoked-invite','revoked',{invite_expires_at:future})],annotations:[],records:[],datasets:[],research:{old:{revision:1,schemas:[],submissions:[],answers:[],decisions:[],events:[{type:'entity_archived',entity_type:'project',entity_id:'old'}]},second:{revision:1,schemas:[],submissions:[],answers:[],decisions:[],events:[{type:'member_roles_changed',member_id:'invite-two',roles:['adjudicator']}]},revoked:{revision:1,schemas:[],submissions:[],answers:[],decisions:[],events:[{type:'entity_archived',entity_type:'member',entity_id:'revoked-invite'}]}}}));
 const {database}=require('../lib/local-db');
 assert.equal((await call({email:'member@example.com',password:'wrong'})).status,401);
 let options=await call({email:'member@example.com',password:'Existing account password'});assert.equal(options.status,200);assert.deepEqual(options.body.projects.map(project=>project.name).sort(),['first','second']);assert.equal(options.body.projects.find(project=>project.name==='second').role,'adjudicator');
 assert.equal((await database('members',{query:{id:'eq.invite-two'}}))[0].account_id,undefined,'listing invitations does not consume them');
 const selected=await call({email:'member@example.com',password:'Existing account password',memberId:'invite-two'});assert.equal(selected.status,200);assert.equal(selected.body.data.project.id,'second');assert.equal(selected.body.data.member.permissions.review,true);assert.equal(selected.body.data.member.permissions.annotate,false);
 assert.equal((await database('members',{query:{id:'eq.invite-two'}}))[0].account_id,'account');assert.equal((await database('members',{query:{id:'eq.expired-invite'}}))[0].account_id,undefined);
 assert.equal((await call({email:'member@example.com',password:'Existing account password',memberId:'foreign-member'})).status,403);
 assert.equal((await call({email:'member@example.com',password:'Existing account password',memberId:'revoked-invite'})).status,403);
 for(const [project,revision] of [['first',0],['second',1]])await database('rpc/research_commit',{body:{p_project_id:project,p_revision:revision,p_writes:{events:[{type:'entity_archived',entity_type:'project',entity_id:project}]}}});
 const expired=await call({email:'member@example.com',password:'Existing account password'});assert.equal(expired.status,200);assert.equal(expired.body.data.accountStatus,'invitation_expired');assert.match(expired.body.data.message,/invitation.*expired/);assert.equal(expired.body.data.project,undefined);
}finally{fs.rmSync(folder,{recursive:true,force:true});}
});
