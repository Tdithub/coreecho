import {test} from 'node:test';
import assert from 'node:assert/strict';
import {strictView} from './strict.mjs';
import {incremental} from './incremental.mjs';

const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const absent={...scope,operationId:'a',eventId:'meeting',claimId:'attendance',rootId:'gate',
  speakerKey:'self',occurredDay:1,recordedDay:1,millis:10,ordinal:1,visibility:'private',
  assertionKind:'verified',claimStatus:'supported',sourceType:'verification',direction:-1,text:'模拟门岗：未到'};
const present={...absent,operationId:'b',rootId:'sheet',ordinal:2,direction:1,text:'模拟签到：已到'};
const fix={...absent,operationId:'c',rootId:'notice',claimId:'postponed',ordinal:3,direction:0,
  text:'模拟改期',reason:'改期通知',link:['correction','a'],supersedesClaimIds:['attendance']};
const review={...fix,operationId:'d',rootId:'receipt',claimId:'cancelled',ordinal:4,
  text:'模拟取消',reason:'取消回执',link:['correction','c'],supersedesClaimIds:['postponed']};

function compareRows(...rows){
  const view=incremental(scope);
  for(const row of rows)view.append(row);
  function at(ordinal=99){
    const out=view.asOf(1,10,ordinal);
    assert.deepEqual(out,strictView(rows,scope).asOf(1,10,ordinal));
    return out;
  }
  return {view,at};
}

test('相反核验无论谁在后都保留冲突，不按最后一条定性',()=>{
  for(const [first,last] of [[absent,present],[present,absent]]){
    const {at}=compareRows({...first,ordinal:1},{...last,ordinal:2});
    assert.deepEqual(at(1).decision.supported,['attendance']);
    const d=at().decision;
    assert.equal(d.unresolvedConflicts,1);
    assert.deepEqual(d.supported,[]);
    assert.deepEqual([d.activeNegative,d.activePositive],[0,0]);
    assert.deepEqual(d.conflicts[0].rootIds,['gate','sheet']);
  }
});

test('同一纠正重放幂等；换操作号重用纠正主张也不重复撤销',()=>{
  const retry={...fix,operationId:'retry',ordinal:4};
  const {view,at}=compareRows(absent,present,fix,structuredClone(fix),retry);
  const out=at();
  assert.equal(view.append(structuredClone(fix)),false);
  assert.deepEqual(at(),out);
  assert.deepEqual(out.decision.correctionAudit.map(a=>a.status),['APPLIED','CLAIM_REUSE']);
  assert.deepEqual(out.revisions.map(r=>r.revokedSources),[[],[],['a','b'],[]]);
  assert.deepEqual(out.decision.supported,['postponed']);
});

test('连续纠正只保留末次有效主张，回看中间截面不复活旧冲突',()=>{
  const {at}=compareRows(review,present,absent,fix);
  const d=at().decision;
  assert.deepEqual(d.supported,['cancelled']);
  assert.deepEqual(d.inactiveSourceIds,['a','b','c']);
  assert.equal(d.unresolvedConflicts,0);
  assert.deepEqual(at(3).decision.supported,['postponed']);
  assert.equal(at(2).decision.unresolvedConflicts,1);
  assert.deepEqual(at().decision,d);
});

test('同主体同事件同主张，其他议题的核验和纠正均不得串入',()=>{
  const foreign=[present,fix].map(r=>({...r,topic:'reliability.delivery'}));
  const {view,at}=compareRows(absent);
  const before=at();
  for(const row of foreign)assert.throws(()=>view.append(row),/WRONG_SCOPE/);
  assert.deepEqual(strictView([absent,...foreign],scope).asOf(1),before);
  assert.deepEqual(at(),before);
  assert.deepEqual(before.decision.negative,['attendance']);
});

test('纠正后仍能追溯双方原文、历次依据和撤销时的冲突',()=>{
  const rows=[absent,present,fix,review];
  const {decision:d,revisions}=compareRows(...rows).at();
  assert.deepEqual(d.history,rows);
  assert.deepEqual(d.roots,['gate','notice','receipt','sheet']);
  assert.deepEqual(d.correctionAudit.map(({record:r})=>[r.link,r.basis]),[['a','改期通知'],['c','取消回执']]);
  assert.deepEqual(revisions[2].from.conflicts[0].sources,[absent,present]);
  assert.deepEqual(revisions[2].to.conflicts,[]);
});
