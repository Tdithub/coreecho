import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {openHistory} from './history.mjs';

const day=d=>Date.UTC(2026,0,d,12);
const page=(id,d=1,extra={})=>({type:'page',id,operationId:`add-${id}`,body:`虚构约定 ${id}`,
  subject:'甲',topic:'约定',occurredAt:day(1),recordedAt:day(d),baseRevision:0,...extra});
const edge=(from,to,extra={})=>({type:'link',from,to,operationId:`link-${from}-${to}`,
  fromRevision:1,toRevision:1,kind:'counter',recordedAt:day(6),reason:'出现新证据',...extra});
const at=(h,d=10)=>h.at('甲','约定',day(d));
function setup(...ops) {
  const file=join(mkdtempSync(join(tmpdir(),'coreecho-synthetic-')),'test.jsonl');
  writeFileSync(file,'',{flag:'wx'});
  const h=openHistory(file);
  for (const op of ops) h.write(op);
  return {h,file};
}
const original=page('old',1,{body:'甲没来，我很失望'});
const verify=page('check',5,{body:'原来双方已经确认改期'});
const correct=edge('old','check',{kind:'correction',reason:'核对双方改期记录'});
const change=page('old',7,{operationId:'edit-old',baseRevision:1,body:'我误会了甲'});

test('只把最近 200 页放入窗口；窗外版本仍能建立关联',()=>{
  const {h,file}=setup(...Array.from({length:201},(_,i)=>page(String(i+1))));
  h.write(edge('1','201'));
  const v=at(openHistory(file));
  assert.equal(v.count,201);
  assert.equal(v.hot().length,200);
  assert.equal(v.hot().at(-1).id,'2');
  assert.equal(v.related('201')[0].from.body,'虚构约定 1');
});
test('回放区分事情发生、核验入库、建立关系、改写四个时点',()=>{
  const {h}=setup(original,verify,correct,change);
  assert.equal(at(h,3).count,1);
  assert.equal(at(h,3).get('check'),undefined);
  assert.equal(at(h,5).get('check').body,verify.body);
  assert.deepEqual(at(h,5).related('old'),[]);
  assert.equal(at(h,6).related('old')[0].link.reason,correct.reason);
  assert.equal(at(h,6).get('old',2),undefined);
  assert.equal(at(h,7).get('old').body,change.body);
  assert.equal(at(h,7).related('old')[0].from.body,original.body);
});
test('不能借补记把后来才获知的信息写回过去',()=>{
  const {h}=setup(original,verify);
  assert.throws(()=>h.write(page('late',3)),/BACKDATED_WRITE/);
  assert.throws(()=>h.write(page('future',5,{occurredAt:day(7)})),/BAD_TIME/);
  assert.throws(()=>h.write(edge('old','check',{recordedAt:day(3)})),/LINK_BEFORE_ENDPOINT/);
});
test('拒绝断链、缺失版本、自指、跨人和跨议题；拒绝不写盘',()=>{
  const {h,file}=setup(page('a'),page('b'),page('c',1,{subject:'乙'}),page('d',1,{topic:'技术'}));
  const before=readFileSync(file);
  for (const [op,code] of [[edge('a','z'),/MISSING_VERSION/],[edge('a','b',{toRevision:2}),/MISSING_VERSION/],
    [edge('a','a'),/SELF_LINK/],[edge('a','c'),/CROSS_SCOPE/],[edge('a','d'),/CROSS_SCOPE/],
    [edge('a','b',{kind:'unknown'}),/BAD_LINK/]]) assert.throws(()=>h.write(op),code);
  assert.deepEqual(readFileSync(file),before);
  assert.equal(at(h).count,2);
});
test('三页成环、换版后反向成环均拒绝',()=>{
  const {h}=setup(page('a'),page('b'),page('c'),edge('a','b'),edge('b','c'),
    page('a',6,{baseRevision:1,operationId:'revise-a'}));
  for(const id of ['b','c']) assert.throws(()=>h.write(edge(id,'a',{toRevision:2})),/CYCLE/);
});
test('拒绝过期的更新和身份替换；查询不可改写历史',()=>{
  const {h}=setup(original,change);
  assert.throws(()=>h.write({...change,operationId:'stale'}),/STALE_WRITE/);
  assert.throws(()=>h.write({...change,baseRevision:2,operationId:'wrong',subject:'乙'}),/IDENTITY_CHANGE/);
  assert.throws(()=>{at(h).get('old').body='篡改';},TypeError);
  assert.equal(at(h).get('old',0),undefined);
  assert.equal(at(h).get('old',1).body,original.body);
});
test('新进程重建页、旧关联和操作索引；字段顺序变化仍幂等',()=>{
  const {file}=setup(original,verify,correct,change);
  const before=readFileSync(file);
  const code=`import {openHistory} from ${JSON.stringify(new URL('./history.mjs',import.meta.url).href)};
    import assert from 'node:assert/strict';
    const h=openHistory(process.argv[1]);
    const view=h.at('甲','约定',${day(7)});
    assert.equal(view.get('old').revision,2);
    assert.equal(view.related('check')[0].from.body,'甲没来，我很失望');
    for (const op of JSON.parse(process.argv[2])) {
      assert.equal(h.write(Object.fromEntries(Object.entries(op).reverse())),false);
      assert.throws(()=>h.write({...op, recordedAt:op.recordedAt+1}),/OP_CONFLICT/);
    }`;
  execFileSync(process.execPath,['--input-type=module','-e',code,file,JSON.stringify([original,correct,change])]);
  assert.deepEqual(readFileSync(file),before);
});
test('半条尾记录触发拒读，不自动删历史或当空库',()=>{
  const {file}=setup(original);
  appendFileSync(file,'{"operationId":');
  const before=readFileSync(file);
  assert.throws(()=>openHistory(file),/INCOMPLETE_TAIL/);
  assert.deepEqual(readFileSync(file),before);
});
