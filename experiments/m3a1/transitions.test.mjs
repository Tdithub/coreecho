import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGate} from './project.mjs';
import policy from './contract.json' with {type:'json'};
import base from '../m3a/contract.json' with {type:'json'};

const {page,scope,rows,releases,authorEntries,write}=base;
const {route,request,denied}=policy;
const binding={page,scope,rows,releases,authorEntries};
const grant={id:'g',route,request,page,release:releases[0],issued:10,expires:20};
function prepare(bindings=[binding]) {
  const g=createGate({bindings});
  g.activate(route);g.advance(10);g.enable(true);g.issue(grant);
  return g;
}
const start=g=>g.begin(request,'review_write',write);
const send=(g,op)=>g.public(op.ticket,route,request);

test('T01 逐一更改受众、身份、场景和请求字段，拒绝且不能更正后重试',async()=>{
  const changes=[{session:'other'},{person:'person:B'},{visitor:'person:B'},{confirmed:false},
    {audience:'room:2'},{scene:'direct'},{privacy:'private'}];
  const queries=[{id:'another'},{subject:'person:B'},{topic:'elsewhere'},{pageId:'beta'},{cutoff:[3,10,2]}];
  for(const [r,q] of [...changes.map(x=>[{...route,...x},request]),...queries.map(x=>[route,{...request,...x}])]){
    const g=prepare(),op=await start(g);
    assert.deepEqual(g.public(op.ticket,r,q),denied);
    assert.deepEqual(send(g,op),denied);
    assert.deepEqual(g.logs(),['DENIED','DENIED']);
  }
});

test('T02 错页和二次规范化冲突无输出，计数仍由旧工具决定',async()=>{
  const id='x'.repeat(63),p={...page,id},q={...request,pageId:id};
  const g=prepare([{...binding,page:p}]);
  await g.begin({...q,id:'seed'},'review_write',{...write,id:id+' Z',title:'甲',body:'甲正文'});
  await g.begin({...q,id:'other'},'review_write',{...write,id});
  g.issue({...grant,request:q,page:p});
  const op=await g.begin(q,'review_open',{id});
  assert.equal(op.legacy.result.text,'甲正文');
  assert.deepEqual(g.public(op.ticket,route,q),denied);
  assert.deepEqual(g.snapshot().pages.map(x=>x.openCount),[0,1]);
  const other=prepare();const mismatch=await other.begin(request,'review_write',{...write,id:'beta'});
  assert.deepEqual(send(other,mismatch),denied);
});

test('T03 重写后恢复原文、同值重写尚未返回，都不能复活旧页票',async()=>{
  for(const pending of [false,true]){
    const g=prepare(),op=await start(g);
    if(!pending)await g.begin({...request,id:'edit'},'review_write',{...write,body:'替换'});
    const other=g.begin({...request,id:'restore'},'review_write',write);
    if(!pending)await other;
    assert.deepEqual(send(g,op),denied,'STALE_PAGE');
    await other;
    assert.equal(g.snapshot().opens,0);
  }
});

test('T04 在途撤销、重发、临时重复、时钟倒退、改写工具返回均失效',async()=>{
  for(const action of ['revoke','replace','duplicate','clock','result']){
    const g=prepare(),pending=start(g);
    if(action==='revoke')g.revoke('g');
    if(action==='replace')g.issue(grant);
    if(action==='duplicate'){g.issue({...grant,id:'d'});g.revoke('d');}
    if(action==='clock')g.advance(9);
    const op=await pending;
    if(action==='result')op.legacy.result.title='内部异常标记';
    assert.deepEqual(send(g,op),denied,action);
    assert.equal(g.snapshot().writes,1);
  }
});

test('T05 并发两页两主体共享同一访问者，逆序输出不可串用',async()=>{
  const person='person:B';
  const otherPage={...page,id:'beta',title:'乙页'};
  const otherRow={...rows[0],subjectKey:person,operationId:'beta-op',rootId:'beta-root',text:'图书馆签到'};
  const otherRelease={...releases[0],source:{...releases[0].source,subjectKey:person,operationId:'beta-op',rootId:'beta-root',text:'图书馆签到'}};
  const q={...request,id:'other',subject:person,pageId:'beta'};
  const g=prepare([binding,{page:otherPage,scope:{...scope,subjectKey:person},rows:[otherRow],releases:[otherRelease]}]);
  g.issue({...grant,id:'g2',request:q,page:otherPage,release:otherRelease});
  const [a,b]=await Promise.all([start(g),g.begin(q,'review_write',{...write,id:'beta',title:'乙页'})]);
  assert.deepEqual(g.public(b.ticket,route,q),{kind:'historical-observation',day:1,text:'图书馆签到'});
  assert.deepEqual(send(g,a),policy.public);
  assert.deepEqual(g.logs(),['ALLOWED','ALLOWED']);
  assert.equal(g.snapshot().saves,2);
});

test('T06 旧回执、票副本、其他实验实例及旧包装体都不是出站票',async()=>{
  const g=prepare(),op=await start(g),h=prepare();
  for(const token of [structuredClone(op.ticket),op,op.legacy,{},null]){
    assert.deepEqual(g.public(token,route,request),denied);
  }
  assert.deepEqual(send(h,op),denied);
  assert.deepEqual(send(g,op),policy.public);
});

test('T07 带私密正文的旧输出在开关两侧相同，不能出现在公开对象或日志',async()=>{
  const off=prepare(),on=prepare();off.enable(false);
  const calls=[[request,'review_write',write],[{...request,id:'open'},'review_open',{id:'alpha'}]];
  for(const [q,method,args] of calls){
    if(q.id==='open')for(const g of [off,on])g.issue({...grant,id:'open',request:q});
    const a=await off.begin(q,method,args),b=await on.begin(q,method,args);
    assert.deepEqual(a.legacy,b.legacy);
    if(method==='review_open')assert.ok(b.legacy.result.text.includes('私密'));
    assert.deepEqual(off.public(a.ticket,route,q),denied);
    assert.deepEqual(on.public(b.ticket,route,q),policy.public);
    assert.deepEqual(on.snapshot(),off.snapshot());
  }
  assert.deepEqual(on.logs(),['ALLOWED','ALLOWED']);
  assert.deepEqual(off.logs(),['DENIED','DENIED']);
});
