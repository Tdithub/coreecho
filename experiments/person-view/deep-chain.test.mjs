import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {mixed,reopen} from './mixed.mjs';
import {strictView} from './strict.mjs';
import {incremental} from './incremental.mjs';
import {viewpoint} from './viewpoint.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const bytes=readFileSync(new URL('./deep-cases.json',import.meta.url));
assert.equal(sha(bytes),'853c842d009505dec170f31815520d99f818be58c3174873e95ad13896ce3bb8');
const {scope,event,depth,checkpoints,invalidAt257,gap,opinion}=JSON.parse(bytes);
const at=ordinal=>({recordedDay:1,millis:10,ordinal});
const row=i=>({...scope,...at(i),occurredDay:1,eventId:event,operationId:`p${i}`,claimId:`c${i}`,rootId:`r${i}`,
  speakerKey:'self',visibility:'private',assertionKind:'verified',claimStatus:'supported',sourceType:'verification',
  direction:i?0:-1,text:`模拟核验 ${i}`,...(i?{reason:`receipt-${i}`,link:['correction',`p${i-1}`],supersedesClaimIds:[`c${i-1}`]}:{})});
const rows=Array.from({length:depth+1},(_,i)=>row(i));
const refs=i=>[{...scope,eventId:event,operationId:`p${i}`,claimId:`c${i}`,rootId:`r${i}`}];

test('256 次实际撤销：倒序到达、缓存重开与各历史截面都只采纳当时的末项',()=>{
  const model=mixed([...rows].reverse(),scope,[],{interval:32});
  const data=model.encode(),restored=reopen(data,sha(data),scope);
  for(const [i,claim,negative,roots,revoked] of checkpoints){
    const out=restored.current(1,10,i),v=out.decision;
    assert.deepEqual(out.group,[]);
    assert.deepEqual(v.supported,[claim]);assert.equal(v.activeNegative,negative);
    assert.equal(v.rootCount,roots);assert.equal(v.inactiveSourceIds.length,revoked);
    assert.deepEqual(v.history,rows.slice(0,i+1));assert.deepEqual(v.facts[0].sources,[rows[i]]);
    assert.deepEqual(v.inactiveSourceIds,rows.slice(0,i).map(r=>r.operationId));
    assert.deepEqual(restored.revision(i).to.accepted,v.acceptance);
  }
  const end=restored.asOf(1);
  assert.deepEqual(end,strictView(rows,scope).asOf(1));
  assert.equal(end.decision.correctionAudit.length,depth);
  for(let i=1;i<=depth;i++){
    const a=end.decision.correctionAudit[i-1];
    assert.equal(a.status,'APPLIED');assert.equal(a.record.basis,`receipt-${i}`);
    assert.deepEqual(a.identities,[[scope.subjectKey,scope.topic,event,`c${i-1}`]]);
    assert.deepEqual(end.revisions[i].revokedSources,[`p${i-1}`]);
  }
});

for(const [label,claimId,targets,link,status] of invalidAt257)test(`拒绝无效尾项：${label}`,()=>{
  const h=incremental(scope);for(const r of rows)h.append(r);
  const before=h.current(1).decision;
  h.append({...row(depth+1),claimId,supersedesClaimIds:targets,link:['correction',link]});
  const after=h.current(1).decision;
  assert.equal(after.correctionAudit.at(-1).status,status);
  assert.deepEqual(after.correctionAudit.slice(0,-1),before.correctionAudit);
  for(const k of ['facts','roots','inactiveSourceIds','acceptance','negative','positive'])assert.deepEqual(after[k],before[k],k);
  assert.deepEqual(after.supported,['c256']);assert.deepEqual(h.current(1,10,256).decision,before);
});

test('缺少第 128 次核验时不能跳接；按原始记录时间补齐后重建，旧批次不变',()=>{
  const old=mixed(rows.filter(r=>r.ordinal!==gap.missing),scope);
  const d=old.current(1).decision;
  assert.deepEqual(d.supported,[gap.lastSupported]);assert.equal(d.inactiveSourceIds.length,gap.inactiveCount);
  assert.equal(d.correctionAudit.filter(a=>a.status==='UNKNOWN_TARGET').length,gap.rejectedCount);
  const next=old.extend([row(gap.missing)]);
  assert.deepEqual(next.current(1).decision.supported,[gap.afterInsert]);
  assert.deepEqual(next.current(1,10,127),old.current(1,10,127));assert.deepEqual(old.current(1).decision,d);
});

test('被修正的观点不复活，只有本人明确另写且引用有效末项才生效',()=>{
  const first={...scope,...at(opinion.writtenAfter),millis:11,id:'first',author:'self',previous:null,
    text:'先确认时间',reason:'第二次核验',refs:refs(2)};
  const later={...first,id:'later',previous:'first',millis:13,refs:refs(depth),reason:'最终核验',text:opinion.laterText};
  const history=rows.map(r=>r.ordinal>opinion.writtenAfter?{...r,millis:12}:r);
  const h=viewpoint({rows:history,scope,authorEntries:[first,later]});
  assert.equal(h.review(1,11).state,opinion.during);
  const paused=h.review(1,12,3);assert.equal(paused.state,opinion.after);assert.equal(paused.current,null);
  assert.deepEqual(paused.basis.withdrawn.map(r=>r.operationId),[opinion.withdrawn]);
  assert.equal(h.review(1,12,256).current,null);
  const final=h.review(1,13);assert.deepEqual(final.current,later);assert.deepEqual(final.history,[first,later]);
});
