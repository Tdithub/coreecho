import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deserialize,serialize} from 'node:v8';
import {mixed,reopen} from './mixed.mjs';
import {strictView} from './strict.mjs';
import {counterPairs} from './offline-m2/isolation.mjs';

const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const fact=i=>({...scope,operationId:`p${i}`,eventId:`e${i}`,claimId:`c${i}`,rootId:`r${i}`,
  recordedDay:1,occurredDay:1,millis:i,ordinal:1,speakerKey:'self',text:`约定 ${i}`,
  sourceType:'verification',visibility:'public',assertionKind:'verified',claimStatus:'supported',direction:-1});
const extra=i=>({...fact(i),link:['supplement',`p${i-1}`]});
const rows=[fact(1),extra(2),extra(3),extra(4)];
const fix={...fact(5),eventId:'e1',direction:0,visibility:'private',link:['correction','p1'],
  supersedesClaimIds:['c1'],reason:'核实原约定已取消'};
const digest=b=>createHash('sha256').update(b).digest('hex');
function check(model,batch,grants=[]){
  const cold=strictView(batch,scope,grants);
  for(const ms of [0,1,2,3,4,5,6])assert.deepEqual(model.asOf(1,ms),cold.asOf(1,ms));
}

test('补充链接保留原文和指向；纠正首条只重算首事件和纠正本身',()=>{
  const old=mixed(rows,scope,rows,{interval:2});
  const h=old.extend([fix]);
  assert.equal(old.stats().components,4);
  assert.equal(h.stats().rebuiltRows,2);assert.equal(h.stats().reusedRows,3);
  assert.deepEqual(h.current(1).decision.inactiveSourceIds,['p1']);
  assert.deepEqual(h.current(1).decision.negative,['c2','c3','c4']);
  assert.deepEqual(h.current(1).decision.history.slice(1,4),rows.slice(1));
  assert.deepEqual(h.current(1).group,[{text:'约定 1'}]);
  check(h,[...rows,fix],rows);check(old,rows,rows);
});

test('迟到的关联目标不授权撤销，不改变已经发生的回想',()=>{
  const recall={...scope,operationId:'look',action:'recall',target:'p1',recordedDay:1,occurredDay:1,millis:0,ordinal:2};
  const start=mixed([rows[1],recall],scope);
  const h=start.extend([rows[0]]);
  assert.equal(h.stats().reusedRows,1);assert.equal(h.current(1).decision.hits,0);
  assert.deepEqual(h.current(1).decision.correctionAudit,[]);
  check(h,[rows[1],recall,rows[0]]);
});

test('明确反证和佐证仍保留证据关系，反证必须有独立根',()=>{
  for(const kind of ['counter','corroborate']){
    const b={...fact(2),direction:kind==='counter'?1:-1,link:[kind,'p1']};
    const h=mixed([fact(1)],scope).extend([b]);
    assert.equal(h.stats().rebuiltRows,2);
    assert.deepEqual(counterPairs(h.current(1).decision.facts),kind==='counter'?[['p1','p2']]:[]);
    check(h,[fact(1),b]);
    const shared=mixed([fact(1),{...b,rootId:'r1'}],scope);
    assert.deepEqual(counterPairs(shared.current(1).decision.facts),[]);
  }
});

test('带撤销名单的补充关联不能走普通联想路径；错指与反思仍要核对来源',()=>{
  const bad={...extra(2),supersedesClaimIds:['c1'],reason:'未经授权'};
  const thought={...fact(3),assertionKind:'interpretation',direction:0,rootId:null,claimId:null,link:['reinterpret','p1']};
  const batch=[fact(1),bad,thought];
  const h=mixed(batch,scope);
  assert.equal(h.stats().components,1);
  assert.equal(h.current(1).decision.correctionAudit[0].status,'WRONG_SCOPE');
  assert.deepEqual(h.current(1).decision.rejected,[['p3','INVALID_REFLECTION']]);
  assert.deepEqual(h.current(1).decision.inactiveSourceIds,[]);check(h,batch);
});

test('旧分组缓存仅用原始输入重建，随后补证不串组；未知缓存版本拒绝',()=>{
  const raw=deserialize(mixed(rows,scope).encode());
  assert.equal(raw.version,3);
  const old=serialize({...raw,version:2,changes:[],points:[],pool:[],attempts:[]});
  const updated=reopen(old,digest(old),scope).extend([fix]);
  assert.equal(updated.stats().reusedRows,3);check(updated,[...rows,fix]);
  const later=serialize({...raw,version:999});
  assert.throws(()=>reopen(later,digest(later),scope),/CACHE/);
});
