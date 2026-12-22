// Independent oracle for the fixed ten-operation synthetic sequence only.
// No decision, correction or history implementation is used for the expectations.
import assert from 'node:assert/strict';
import {checkpointed} from './checkpoint.mjs';
import {make} from './scale.mjs';
const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const index=checkpointed(scope);
const N=10000;
for(let i=0;i<N;i++)index.append(make(i));
const accepted=[];
let active=[];
function verify(snapshot){
  assert.equal(snapshot.stance,active.length?'cautious':null);
  assert.deepEqual(snapshot.negative,active);
  for(const key of ['positive','pending','conflicts','interpretations'])assert.deepEqual(snapshot[key],[]);
  assert.equal(snapshot.accepted.length,accepted.length);
  for(let k=0;k<accepted.length;k++){
    const x=snapshot.accepted[k],y=accepted[k];
    assert.equal(x.eventId,y.event);assert.equal(x.claimId,y.claim);
    assert.equal(x.status,'supported');assert.equal(x.rootIds.length,1);assert.equal(x.rootIds[0],y.root);
  }
}
let count=0;
for(const v of index.iterate()){
  const i=count++,e=Math.floor(i/10),step=i%10,day=1+Math.floor(i/400);
  const event=`e${e}`,claim=`c${e}`,source=`op${i-step}`,id=`op${i}`;
  verify(v.from);
  const {from,to,...details}=v;
  const expected={...scope,recordedDay:day,type:'observation',operations:[[id,'private']],visibility:'internal',
    excluded:[],correction:[],rejected:[],revokedSources:[],millis:i%400,ordinal:1};
  if(step===0){
    // Originals precede same-day corrections, with 40 events per day.
    accepted.splice(40*(day-1),0,{event,claim,root:`r${e}`});active=[claim];
  }else if(step<8){
    expected.type='retelling';expected.excluded=[[id,'DERIVED',source]];
  }else{
    const target=step===8?claim:`fix${i-1}`;
    accepted.splice(step===8?40*(day-1):e,1);
    accepted.push({event,claim:`fix${i}`,root:`verify${i}`});active=[];
    expected.type='correction';
    expected.revokedSources=step===8?Array.from({length:8},(_,j)=>`op${i-8+j}`):[`op${i-1}`];
    expected.correction=[{status:'APPLIED',identities:[[scope.subjectKey,scope.topic,event,target]],record:{
      id,subject:scope.subjectKey,topic:scope.topic,event,claim:`fix${i}`,root:`verify${i}`,day,occurred:day,
      text:`合成约定 ${e} 记录 ${step}`,effect:0,derived:undefined,type:'correction',kind:'direct',source:'verification',
      basis:'合成核对',verified:true,link:step===8?source:`op${i-1}`,targets:[target]}}];
  }
  assert.deepEqual(details,expected);verify(v.to);
}
assert.equal(count,N);
console.log(`PASS ${count} synthetic revisions; ${count*2} before/after snapshots; ${index.stats().checkpoints} checkpoints`);
