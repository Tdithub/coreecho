import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {project} from './precise.mjs';
const raw=readFileSync(new URL('e03-v02.json',import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),'993487a50cbf1f4bf03005f0685ca5f19b35c28d1c9fd558cf608f53cab1a927');
const f=JSON.parse(raw),[subject,topic,event]=f.scope;
const base={subject,topic,event,type:'fact'};
const prior=f.rows.map(r=>({...base,...r}));
const fix={...base,...f.fix,type:'correction'};
const run=(rows,d=6)=>project(f.scope,rows,d);
for(const [key,patch,status] of f.tests)test(`E03-${key} ${patch.kind??status}`,()=>{
  const op={...fix,...patch};
  const rows=[...prior,op];
  if(key==='j')rows.push(structuredClone(op));
  if(key==='l')rows.push({...base,...f.late});
  const past=run(rows,4);
  assert.deepEqual(past,{audit:[],facts:prior,summary:f.before});
  if(key==='k') return;
  const out=run(rows),ok=status==='APPLIED';
  assert.deepEqual(out.summary,ok?f.after:f.before);
  assert.equal(out.audit.length,1);assert.equal(out.audit[0].status,status);
  assert.deepEqual(out.audit[0].record,op);
  assert.deepEqual(out.facts.slice(0,4),prior);assert.equal(out.facts[0].affect,'失望');
  if(ok){
    assert.deepEqual(out.audit[0].identities,[['person:A','reliability.appointment','ec1','A']]);
    assert.equal(out.facts.length,key==='l'?6:5);
    assert.deepEqual(out.facts[4],op);
    if(key==='l')assert.deepEqual(out.facts[5],{...base,...f.late});
  }else assert.deepEqual(out.facts,prior);
});
test('E03 缺依据、缺稳定身份、自指、无根、未核验均不得撤销',()=>{
  for(const patch of [{id:''},{root:''},{basis:''},{verified:false},{targets:['C']},{id:'c1'}]){
    const v=run([...prior,{...fix,...patch}]);assert.deepEqual(v.summary,f.before);
    assert.notEqual(v.audit[0].status,'APPLIED');
  }
});
test('E03 已有主张不能重新作为纠正来源构成循环',()=>{
  const v=run([...prior,fix,{...fix,id:'c7',claim:'A',targets:['C'],link:'c5',day:6}]);
  assert.deepEqual(v.summary,f.after);assert.equal(v.audit[1].status,'CLAIM_REUSE');
});
