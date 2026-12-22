import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {deserialize} from 'node:v8';
import {checkpointed} from './checkpoint.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
const miss={...scope,operationId:'a',eventId:'visit',claimId:'attendance',rootId:'gate',
  speakerKey:'self',occurredDay:1,recordedDay:1,millis:10,ordinal:1,visibility:'private',
  assertionKind:'verified',claimStatus:'supported',sourceType:'verification',direction:-1,text:'模拟未到'};
const next={...miss,operationId:'b',eventId:'lunch',claimId:'met',rootId:'booking',
  occurredDay:2,recordedDay:2,direction:1,text:'模拟午餐赴约'};
const echo={...miss,operationId:'echo',recordedDay:2,millis:20,sourceType:'diary',derivedFrom:'a'};
const third={...next,operationId:'c',eventId:'walk',claimId:'joined',rootId:'roster',
  occurredDay:3,recordedDay:3,text:'模拟参加徒步'};
const present={...miss,operationId:'present',rootId:'sheet',recordedDay:3,millis:20,direction:1,text:'模拟签到'};
const fix={...present,operationId:'fix',claimId:'delayed',rootId:'notice',ordinal:2,direction:0,
  text:'模拟改期',reason:'通知',link:['correction','a'],supersedesClaimIds:['attendance']};
const note={...next,operationId:'note',recordedDay:3,millis:20,ordinal:3,sourceType:'diary',derivedFrom:'b'};
const review={...fix,operationId:'review',claimId:'cancelled',rootId:'receipt',ordinal:4,
  text:'模拟取消',reason:'回执',link:['correction','fix'],supersedesClaimIds:['delayed']};
const rows=[miss,next,echo,third,present,fix,note,review];

function load(input){
  const h=checkpointed(scope,{interval:3});
  for(const row of input)assert.equal(h.append(structuredClone(row)),true);
  return h;
}
function check(h,input){
  const expected=strictView(input,scope).asOf(31).revisions;
  assert.equal(h.stats().size,expected.length);
  for(let i=expected.length-1;i>=0;i--)assert.deepEqual(h.revision(i),expected[i],`revision ${i}`);
}

test('跨检查点倒查交错事件：复述、相反核验及连续纠正逐条等于冷回放',()=>{
  const h=load(rows);
  check(h,rows);
  assert.ok(h.stats().checkpoints>0);
  assert.equal(h.revision(2).type,'retelling');
  assert.equal(h.revision(4).to.conflicts.length,1);
  assert.deepEqual(h.revision(5).revokedSources,['a','echo','present']);
  assert.deepEqual(h.revision(7).revokedSources,['fix']);
});

test('迟到补入同刻的中间纠正，已读后缀按序号重排并重新判定',()=>{
  const partial=rows.filter(r=>r!==fix),h=load(partial);
  check(h,partial);
  assert.equal(h.revision(6).type,'rejected-correction');
  assert.equal(h.append(structuredClone(fix)),true);
  check(h,[...partial,fix]);
  assert.equal(h.revision(7).type,'correction');
});

test('越界、重放、同号异文、同刻撞号和异作用域均不改变已存修订',()=>{
  assert.throws(()=>load([]).revision(0),RangeError);
  const h=load(rows);
  for(const i of [-1,rows.length])assert.throws(()=>h.revision(i),RangeError);
  assert.equal(h.append(structuredClone(fix)),false);
  assert.throws(()=>h.append({...fix,reason:'不同凭据'}),/OP_CONFLICT/);
  assert.throws(()=>h.append({...note,operationId:'collision'}),/AMBIGUOUS_ORDER/);
  for(const patch of [{subjectKey:'person:other'},{topic:'other'}]){
    assert.throws(()=>h.append({...third,operationId:'foreign',recordedDay:4,...patch}),/WRONG_SCOPE/);
  }
  check(h,rows);
  assert.equal(h.exportRows().length,rows.length);
});

test('修改返回的嵌套来源、操作和导出行，不污染历史或后续追加',()=>{
  const h=load(rows.slice(0,6)),rev=h.revision(5),exported=h.exportRows();
  Reflect.set(rev.from.conflicts[0].sources[0],'text','污染');
  Reflect.set(rev.operations[0],0,'污染');
  Reflect.set(exported.find(r=>r.operationId==='fix').link,1,'污染');
  assert.equal(h.exportRows().find(r=>r.operationId==='fix').link[1],'a');
  check(h,rows.slice(0,6));
  for(const row of [note,review])assert.equal(h.append(structuredClone(row)),true);
  check(h,rows);
});

test('仅将乱序追加后的导出行传给新进程，重启后每一版都能恢复',()=>{
  const h=load([miss,next,third,echo,present,note,fix,review]);
  const result=execFileSync(process.execPath,['--input-type=module','-e',`
    import {readFileSync} from 'node:fs';
    import {serialize} from 'node:v8';
    import {checkpointed} from './checkpoint.mjs';
    const {scope,rows}=JSON.parse(readFileSync(0,'utf8'));
    const h=checkpointed(scope,{interval:3});
    for(const row of rows)h.append(row);
    process.stdout.write(serialize(rows.map((_,i)=>h.revision(i))));
  `],{cwd:new URL('.',import.meta.url),input:JSON.stringify({scope,rows:h.exportRows()})});
  assert.deepEqual(deserialize(result),strictView(rows,scope).asOf(31).revisions);
});
