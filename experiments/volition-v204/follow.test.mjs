import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {strictView} from '../person-view/strict.mjs';
import {replay,sources} from '../volition-v203/replay.mjs';
import {follow,select,snapshots} from './follow.mjs';

function locked(file,hash) {
  const raw=readFileSync(new URL(file,import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'),hash);
  return raw;
}
locked('plan.md','aeceb8c7602a22c19080867b177b4a4601c2164195b516c38fe9a786dfff7d4b');
const want=JSON.parse(locked('expected.json','ede2757de4779b26381e9b647144a9d26627a13f3e419e59a6f3d830863879f4'));
const end=[25,0,0], checked=['lan','contrary','log'], original=replay(1);

test('五组各六个截面：旧记录、逐句来源、命题、对照结果和事实根',()=>{
  const all=snapshots();
  assert.deepEqual(Object.keys(all),Object.keys(want.timeline));
  for(const [name,sequence] of Object.entries(want.timeline)) {
    assert.equal(all[name].length,6);
    sequence.forEach((key,i)=>{
      const {history,result,evidence}=all[name][i], expected=want.states[key];
      assert.deepEqual(history,original(...want.clocks[i]));
      assert.equal(history.old.judgment,want.judgment);
      const verified=key==='verified';
      assert.deepEqual(evidence,{claims:verified?want.checkedClaims:want.claims,
        roots:verified?want.checkedRoots:want.roots,
        events:verified?['evening12','evening19','meeting12']:['evening12','evening19']});
      if(!expected) {assert.equal(result,null);assert.equal(history.unresolved,null);return;}
      assert.equal(history.unresolved.text,want.question);
      const statements=expected.reports.map((id,j)=>{
        const [speaker,root,claim,recorded,text]=want.statements[id];
        const [status,comparison]=expected.checks[j];
        return {id,speaker,root,claim,recorded,text,status,comparison};
      });
      const subject=key==='none'?{}:{event:'meeting12',day:12,time:'20:00'};
      assert.deepEqual(result,{question:'question',...subject,detail:expected.detail,
        statements,statementRoots:[...new Set(statements.map(r=>r.root))],
        pending:expected.pending,verification:verified?want.verification:null,allReasons:'open'});
    });
  }
});

test('没有材料时连待核对的会议、日期和钟点都不能提前出现',()=>{
  const noNews=follow([])(...end).result;
  for(const field of ['event','day','time']) assert.equal(Object.hasOwn(noNews,field),false,field);
  for(const ids of [['lan'],['retold'],checked,['log']]) {
    assert.deepEqual(follow(ids)(20,1000,2).result,noNews);
  }
});

test('同根两次发言不增加独立证据；不把转述当第二份证实',()=>{
  const {result,evidence}=follow(['lan','retold'])(...end);
  assert.deepEqual(result.statements.map(r=>r.speaker),['person:lan','person:friend']);
  assert.deepEqual(result.statementRoots,['messageLan']);
  assert.deepEqual(result.pending,['present']);
  assert.equal(result.detail,'unverified');
  assert.deepEqual(evidence.roots,want.roots);
});

test('同一核对记录无需先听到解释；单一反向说法不能决定事实',()=>{
  const only=follow(['log'])(...end);
  assert.deepEqual(only.result.verification,want.verification);
  assert.deepEqual(only.result.statements,[]);
  assert.equal(only.result.allReasons,'open');
  const other=follow(['contrary'])(...end);
  assert.equal(other.result.detail,'unverified');
  assert.deepEqual(other.result.pending,['absent']);
});

test('记录发生于12日但23日才可见；未来冲突不污染旧截面',()=>{
  const at=follow(checked), before=at(23,36000000,0);
  assert.equal(before.result.detail,'disputed');
  assert.equal(at(...end).result.verification.occurred,12);
  assert.deepEqual(at(23,36000000,0),before);
  const rows=select(checked);
  const bad=follow(checked,[...rows,{...rows[2],text:'冲突'}]);
  assert.deepEqual(bad(23,36000000,0),before);
  assert.throws(()=>bad(...end),/OP_CONFLICT/);
  assert.equal(at(19,72000000,1).result,null);
});

test('同根伪验证被 M2 拒绝，错事件或错日期不支持原主张',()=>{
  const scope={subjectKey:'person:lan',topic:'shared.walk'};
  for(const change of [{rootId:'messageLan'},{eventId:'otherEvent'},{occurredDay:11}]) {
    const rows=select(checked); Object.assign(rows[2],change);
    const d=strictView([...sources(1),...rows],scope).asOf(25).decision;
    assert.equal(d.allegations[0].status,'pending');
    if(change.rootId) {
      assert.ok(d.rejected.some(([id,why])=>id==='log' && why==='STATEMENT_ROOT'));
      assert.deepEqual(d.supported,want.claims);
    }
    assert.throws(()=>follow(checked,rows)(...end),/INVALID_HISTORY/);
  }
});

test('乱序、相同副本、他人与其他议题不改变结果，外部修改不回流',()=>{
  const rows=select(checked), expected=follow(checked)(...end);
  const at=follow(checked,[...rows.toReversed(),rows[1],{...rows[2],subjectKey:'person:other'},
    {...rows[1],topic:'other'}]);
  rows[2].text='篡改输入';
  const result=at(...end); assert.deepEqual(result,expected);
  result.result.statements[0].text='篡改返回值';
  assert.deepEqual(at(...end),expected);
});

test('显式无新增与丢失记录分开；拒绝改写、错时、冒名与陌生来源',()=>{
  assert.equal(follow([])(...end).result.detail,'unknown');
  assert.throws(()=>follow(checked,[])(...end),/INVALID_HISTORY/);
  for(const alter of [r=>r[1].allegation.occurredDay=11,r=>r[1].speakerKey='person:lan',
    r=>r[2].topic='other',r=>r[2].subjectKey='person:other',r=>r[2].text='所有原因都清楚了',
    r=>r[2].recordedDay=24]) {
    const rows=select(checked);alter(rows);
    assert.throws(()=>follow(checked,rows)(...end),/INVALID_HISTORY/);
  }
  assert.throws(()=>follow(['unknown']),/BAD_SELECTION/);
  assert.throws(()=>follow(['lan','lan']),/BAD_SELECTION/);
});
