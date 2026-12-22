import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {mixed,reopen} from './mixed.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:A',topic:'reliability.appointment'};
const record=(n,root='register')=>({...scope,operationId:`p${n}`,eventId:`e${n}`,claimId:`c${n}`,rootId:root,
  occurredDay:1,recordedDay:1,millis:n,ordinal:1,speakerKey:'self',assertionKind:'verified',
  claimStatus:'supported',sourceType:'verification',direction:-1,visibility:'private',text:`虚构签到 ${n}`});
const compare=(batch,rows)=>{
  const cold=strictView(rows,scope);
  for(const t of [1,2,3,4,5])assert.deepEqual(batch.asOf(1,t),cold.asOf(1,t));
};

test('补入更早的同根核验，旧组复用但首次来源和排除原因随之更新',()=>{
  const prior=mixed([record(2),record(4)],scope);
  const next=prior.extend([record(1)]);
  assert.equal(next.stats().reusedRows,2);
  assert.equal(next.current(1).decision.rootCount,1);
  assert.deepEqual(next.revision(0).excluded,[]);
  assert.deepEqual(next.revision(1).excluded,[['p2','SHARED_ROOT','register']]);
  assert.deepEqual(prior.revision(0).excluded,[]);
  compare(next,[record(2),record(4),record(1)]);
});
test('缓存恢复后新增共根转述，原直接事实不能再拿转述本身作证',()=>{
  const rows=[record(1),record(2),record(4,'independent')];
  const bytes=mixed(rows,scope).encode();
  const prior=reopen(bytes,createHash('sha256').update(bytes).digest('hex'),scope);
  const report={...record(3),assertionKind:'report',sourceType:'original',direction:0,
    allegation:{eventId:'e1',claimId:'c1',occurredDay:1,claimStatus:'pending'}};
  const next=prior.extend([report]);
  assert.equal(next.stats().reusedRows,1);
  assert.deepEqual(next.current(1).decision.supported,['c4']);
  assert.deepEqual(next.current(1).decision.pending,['c1']);
  compare(next,[...rows,report]);compare(prior,rows);
});
test('操作号碰撞和跨人物追加整批拒绝，已发布批次不变',()=>{
  const old=mixed([record(2)],scope);
  assert.throws(()=>old.extend([record(1),{...record(2),text:'不同正文'}]),/OP_CONFLICT/);
  assert.throws(()=>old.extend([record(1),{...record(3),subjectKey:'person:B'}]),/WRONG_SCOPE/);
  assert.deepEqual(old.exportRows(),[record(2)]);
});
