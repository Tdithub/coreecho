import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mixed,reopen} from './mixed.mjs';
import {sample} from './scale-mixed.mjs';

// Independent expectations for this fixed ten-operation cycle. No production data.
const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const n=10000,rows=Array.from({length:n},(_,i)=>sample(i));
const bytes=mixed(rows,scope).encode();
const view=reopen(bytes,createHash('sha256').update(bytes).digest('hex'),scope);
const accepted=[],thoughts=[];
let active=null,step=0;
function verify(v){
  assert.equal(v.accepted.length,accepted.length);
  assert.equal(v.stance,active===null?null:'cautious');
  assert.deepEqual(v.negative,active===null?[]:[active]);
  assert.equal(v.positive.length+v.pending.length+v.conflicts.length,0);
  assert.equal(v.interpretations.length,thoughts.length);
  for(let i=0;i<thoughts.length;i++){
    const [op,day,text]=v.interpretations[i];
    assert.equal(op,thoughts[i][0]);assert.equal(day,thoughts[i][1]);assert.equal(text,'也许是我误会了');
  }
  for(let i=0;i<accepted.length;i++){
    const f=v.accepted[i],exp=accepted[i];
    assert.equal(f.eventId,exp.event);assert.equal(f.claimId,exp.claim);assert.equal(f.status,'supported');
    assert.equal(f.rootIds.length,exp.roots.length);
    for(let j=0;j<exp.roots.length;j++)assert.equal(f.rootIds[j],exp.roots[j]);
  }
}
const stream=view.iterate();
for(let i=0;i<n;i++){
  const p=i%10,e=Math.floor(i/10),day=1+Math.floor(i/400),start=40*(day-1),event=`e${e}`;
  if(p===2)continue;
  const {value:v}=stream.next();step++;
  assert.deepEqual(v.operations,[[`op${i}`,'private']]);assert.equal(v.recordedDay,day);
  assert.equal(v.millis,i%400);assert.equal(v.ordinal,1);assert.equal(v.rejected.length,0);
  verify(v.from);
  if(p===0){
    active=`c${e}`;accepted.splice(start,0,{event,claim:active,roots:[`r${e}`]});
  }else if(p===3){
    assert.equal(v.type,'reflection');thoughts.push([`op${i}`,day]);
  }else if(p===4){
    const shared=`joint${Math.floor(e/2)}`;
    accepted[start].roots.unshift(shared);
    assert.deepEqual(v.excluded,e%2?[[`op${i}`,'SHARED_ROOT',shared]]:[]);
  }else if(p>=5&&p<=7){
    assert.equal(v.type,'retelling');assert.deepEqual(v.excluded,[[`op${i}`,'DERIVED',`op${10*e}`]]);
  }else if(p>=8){
    active=null;const replaced=accepted.splice(p===8?start:e,1)[0];
    assert.equal(v.correction[0].status,'APPLIED');
    assert.deepEqual(v.correction[0].identities,[[scope.subjectKey,scope.topic,event,replaced.claim]]);
    assert.deepEqual(v.revokedSources,(p===8?[0,4,5,6,7]:[8]).map(j=>`op${10*e+j}`));
    accepted.push({event,claim:`fix${i}`,roots:[`verify${i}`]});
  }
  verify(v.to);
}
assert.equal(step,9000);assert.equal(stream.next().done,true);
const {decision:d,group}=view.current(31);
assert.deepEqual(group,[]);assert.equal(d.attempts,1000);assert.equal(d.hits,1000);
assert.equal(d.statements.length,1000);assert.equal(d.sharedRoots.length,500);
for(let i=0;i<1000;i++)assert.equal(d.strength[`op${i*10}`],1);
console.log(`PASS ${step} revisions, ${2*step} snapshots, ${d.hits} targeted recalls`);
