const { test } = require('node:test');
const assert = require('node:assert/strict');
const research = require('../lib/research');
function study() {
  let snapshot = { revision:0, schemas:[], submissions:[], answers:[], decisions:[], events:[] };
  const context = { projectId:'p', actor:'manager', manager:true, records:[{id:'r',dataset_id:'d'}], datasets:[{id:'d'}], members:['a','b'].map(id => ({id,role:'annotator',active:true})), legacyAnnotations:[] };
  return { context, get snapshot(){return snapshot;}, run(action,body,overrides={}) { const operation=research.command(snapshot,{...context,...overrides},action,body); snapshot={...snapshot,revision:snapshot.revision+1,...Object.fromEntries(research.TABLES.map(key=>[key,[...snapshot[key],...operation.writes[key]]]))}; return operation.result; } };
}
test('conditional required fields, verified practice feedback, quality sampling and documented exclusions', () => {
  const studyData=study();
  const schema=studyData.run('research-publish',{datasetId:'d',annotatorIds:['a','b'],stage:'practice',fields:[{key:'applies',type:'boolean'},{key:'reason',options:['X','Y'],condition:{field:'applies',equals:'true'}}]}).schema;
  assert.throws(()=>studyData.run('research-reference',{recordId:'r',schemaId:schema.id,values:{applies:false},reason:'Expert source'}),/independently verified/);
  studyData.run('research-reference',{recordId:'r',schemaId:schema.id,values:{applies:false},reason:'Independent expert reference',verified:true});
  for(const actor of ['a','b']) studyData.run('research-save',{recordId:'r',schemaId:schema.id,values:{applies:false},submit:true,codebookAcknowledged:true},{actor,manager:false});
  let item=research.itemOutcome(studyData.snapshot,schema,studyData.context.records[0]);
  assert.equal(item.finalized,true); assert.equal(item.fields[1].status,'not_applicable');
  const practice=research.view(studyData.snapshot,{...studyData.context,actor:'a',manager:false});
  assert.deepEqual(practice.items[0].practice_feedback,{applies:false});
  assert.equal(research.view(studyData.snapshot,studyData.context).progress[0].reference_accuracy,1);
  studyData.run('research-flag',{recordId:'r',schemaId:schema.id,fieldKey:'applies',reason:'Random agreed-item quality sample'});
  item=research.itemOutcome(studyData.snapshot,schema,studyData.context.records[0]); assert.equal(item.finalized,false); assert.equal(item.fields[0].status,'review');
  studyData.run('research-decide',{recordId:'r',schemaId:schema.id,fieldKey:'applies',outcome:'excluded',reason:'Insufficient source evidence'});
  item=research.itemOutcome(studyData.snapshot,schema,studyData.context.records[0]); assert.equal(item.finalized,false); assert.equal(item.excluded,true);
  studyData.run('research-freeze',{});
  assert.equal(research.view(studyData.snapshot,studyData.context).frozen,true);
});
test('numeric tolerances, set comparisons, escalation and schema versions preserve earlier answers', () => {
  const studyData=study();
  const fields=[{key:'score',type:'number',min:0,max:1,tolerance:0.1},{key:'tags',type:'multiple',options:['X','Y']},{key:'note',type:'text'}];
  const schema=studyData.run('research-publish',{datasetId:'d',annotatorIds:['a','b'],fields}).schema;
  for(const [actor,score,tags] of [['a',0.5,['X','Y']],['b',0.55,['Y','X']]]) studyData.run('research-save',{recordId:'r',schemaId:schema.id,values:{score,tags,note:'Same explanation'},submit:true,codebookAcknowledged:true},{actor,manager:false});
  let item=research.itemOutcome(studyData.snapshot,schema,studyData.context.records[0]); assert.equal(item.fields.filter(field=>field.status==='agreed').length,2); assert.equal(item.fields[2].status,'review');
  studyData.run('research-decide',{recordId:'r',schemaId:schema.id,fieldKey:'note',outcome:'escalated',reason:'Needs an expert'});
  assert.equal(research.itemOutcome(studyData.snapshot,schema,studyData.context.records[0]).finalized,false);
  studyData.run('research-decide',{recordId:'r',schemaId:schema.id,fieldKey:'note',value:'Expert explanation',reason:'Independent expert reviewed the item'});
  assert.equal(research.itemOutcome(studyData.snapshot,schema,studyData.context.records[0]).finalized,true);
  const oldAnswers=JSON.stringify(studyData.snapshot.answers);
  const next=studyData.run('research-publish',{datasetId:'d',annotatorIds:['a','b'],fields,confirmReannotation:true}).schema;
  assert.equal(next.version,2); assert.equal(studyData.snapshot.schemas.length,2); assert.equal(JSON.stringify(studyData.snapshot.answers),oldAnswers);
  assert.throws(()=>studyData.run('research-save',{recordId:'r',schemaId:next.id,values:{score:0.5,tags:['X'],note:'New version'},submit:true},{actor:'a',manager:false}),/Acknowledge/);
  assert.equal(research.view(studyData.snapshot,{...studyData.context,actor:'a',manager:false}).items[0].submission,null);
  assert.equal(research.view(studyData.snapshot,studyData.context).statistics[0].fields[0].observations,0);
});
