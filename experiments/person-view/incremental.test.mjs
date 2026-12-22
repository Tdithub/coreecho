import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {deserialize} from 'node:v8';
import {incremental} from './incremental.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:lab',topic:'reliability.appointment'};
const registry=[{...scope,operationId:'post',eventId:'visit',claimId:'absent',rootId:'board',
  speakerKey:'self',occurredDay:1,recordedDay:1,millis:70,ordinal:1,assertionKind:'verified',
  claimStatus:'supported',sourceType:'verification',visibility:'public',direction:-1,text:'模拟公告：未到场'}];
const notice=structuredClone(registry[0]);
const recall={...scope,operationId:'read',action:'recall',target:'post',occurredDay:1,
  recordedDay:1,millis:71,ordinal:1,visibility:'private'};
const fix={...notice,operationId:'check',claimId:'delayed',rootId:'log',recordedDay:2,millis:40,
  direction:0,visibility:'private',text:'模拟内部核对：延期',reason:'登记簿',
  link:['correction','post'],supersedesClaimIds:['absent']};
const final={...fix,operationId:'review',claimId:'cancelled',rootId:'receipt',ordinal:2,
  text:'模拟内部复核：取消',reason:'回执',link:['correction','check'],supersedesClaimIds:['delayed']};
const expectedGroup=[{text:notice.text}];

function check(view,rows,...cutoff){
  const expected=strictView(rows,scope,registry).asOf(...cutoff);
  const result=view.asOf(...cutoff);
  assert.deepEqual(result,expected);
  return result;
}

test('顺序追加只重算新增修订，回想改变命中数但不增加修订',()=>{
  const view=incremental(scope,registry),rows=[];
  for(const [row,reused,rebuilt] of [[notice,0,1],[recall,1,0],[fix,1,1],[final,2,1]]){
    assert.equal(view.append(structuredClone(row)),true);
    rows.push(row);
    const out=check(view,rows,row.recordedDay);
    assert.equal(out.decision.hits,row===notice?0:1);
    assert.deepEqual(view.stats(),{reused,rebuilt});
  }
  check(view,rows,3);
  assert.deepEqual(view.stats(),{reused:3,rebuilt:0});
});

test('迟到的中间纠正使后续拒绝改为生效，仅重算受影响后缀',()=>{
  const view=incremental(scope,registry);
  view.append(notice);view.append(final);
  const before=check(view,[notice,final],2);
  assert.equal(before.revisions.at(-1).type,'rejected-correction');
  view.append(fix);
  const after=check(view,[notice,final,fix],2);
  assert.equal(after.revisions.at(-1).type,'correction');
  assert.deepEqual(view.stats(),{reused:1,rebuilt:2});
  assert.deepEqual(before.decision.supported,['absent']);
});

test('幂等重试与冲突拒绝不污染事件或已缓存修订',()=>{
  const view=incremental(scope,registry);
  view.append(notice);view.append(fix);
  check(view,[notice,fix],2);
  assert.equal(view.append(structuredClone(fix)),false);
  assert.throws(()=>view.append({...fix,supersedesClaimIds:['other']}),/OP_CONFLICT/);
  assert.throws(()=>view.append({...fix,operationId:'collision'}),/AMBIGUOUS_ORDER/);
  for(const patch of [{subjectKey:'person:other'},{topic:'other'}]){
    assert.throws(()=>view.append({...final,...patch}),/WRONG_SCOPE/);
  }
  assert.deepEqual(view.exportRows(),[notice,fix]);
  check(view,[notice,fix],2);
  assert.deepEqual(view.stats(),{reused:2,rebuilt:0});
});

test('输入、导出及查询结果均不能反向修改缓存或公开授权',()=>{
  const proofs=structuredClone(registry),input=structuredClone(fix);
  const view=incremental(scope,proofs);
  view.append(notice);view.append(input);
  proofs[0].text='替换凭据';input.link[1]='missing';
  const out=check(view,[notice,fix],2);
  out.group[0].text='替换公告';
  out.decision.history[1].link[1]='missing';
  out.revisions[1].operations[0][0]='changed';
  view.exportRows()[1].supersedesClaimIds.length=0;
  assert.deepEqual(view.exportRows(),[notice,fix]);
  check(view,[notice,fix],2);
  view.append(final);
  check(view,[notice,fix,final],2);
});

test('同刻按序号回看纠正链，私密复核不改公开历史，未授权时默认不公开',()=>{
  const rows=[notice,fix,final],view=incremental(scope,registry),closed=incremental(scope);
  for(const row of rows){view.append(row);closed.append(row)}
  for(const [cutoff,claim] of [[[2],'cancelled'],[[2,40,1],'delayed'],[[2,39],'absent'],[[2,40,2],'cancelled']]){
    const out=check(view,rows,...cutoff);
    assert.deepEqual(out.decision.supported,[claim]);
    assert.deepEqual(out.group,expectedGroup);
  }
  assert.deepEqual(closed.asOf(2).group,[]);
  assert.deepEqual(view.asOf(2).decision.inactiveSourceIds,['post','check']);
});

test('跨进程仅重载原始事件和独立授权，各历史截面与增量及全量逐字段相等',()=>{
  const rows=[notice,recall,final,fix],view=incremental(scope,registry);
  for(const row of rows){view.append(row);view.asOf(2)}
  const cutoffs=[[1,69],[1,70],[1],[2,40,1],[2]];
  const expected=cutoffs.map(c=>check(view,rows,...c));
  assert.deepEqual(expected.at(-1).group,expectedGroup);
  assert.deepEqual(expected.at(-1).decision.supported,['cancelled']);
  // JSON 用于原始事件；返回值用 V8 保留审计对象中值为 undefined 的字段。
  const result=execFileSync(process.execPath,['--input-type=module','-e',`
    import {readFileSync} from 'node:fs';
    import {serialize} from 'node:v8';
    import {incremental} from './incremental.mjs';
    const {scope,registry,rows,cutoffs}=JSON.parse(readFileSync(0,'utf8'));
    const view=incremental(scope,registry);
    for(const row of rows)view.append(row);
    process.stdout.write(serialize(cutoffs.map(c=>view.asOf(...c))));
  `],{cwd:new URL('.',import.meta.url),input:JSON.stringify({scope,registry,rows:view.exportRows(),cutoffs})});
  assert.deepEqual(deserialize(result),expected);
});
