import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {inspect} from 'node:util';
import {createGate} from './project.mjs';
import data from './contract.json' with {type:'json'};

const raw = readFileSync(new URL('../m3a/contract.json', import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),data.base);
const {write,page,scope,rows,releases,authorEntries} = JSON.parse(raw);
const binding = {page,scope,rows,releases,authorEntries};
const {route,request,privateRoute,denied} = data;
const permit = (patch={}) => ({id:'grant',route,request,page,release:releases[0],issued:10,expires:20,...patch});
const prepare = (bindings=[binding],r=route,now=10) => {
  const g=createGate({bindings});g.enable(true);g.advance(now);g.activate(r);return g;
};
const start = (g,req=request) => g.begin(req,'review_write',write);
const send = (g,ticket) => g.public(ticket,route,request);
function minimal(value,keys) {
  assert.deepEqual(Reflect.ownKeys(value),keys);
  assert.ok(Object.isFrozen(value));
  for(const k of keys)assert.ok(['string','number','boolean'].includes(typeof value[k]));
  for(const repr of [JSON.stringify(value),inspect(value,{showHidden:true,depth:null})]){
    for(const marker of data.forbidden)assert.ok(!repr.includes(marker),marker);
  }
}

test('A101 最终公开对象重建，只含已批准的三项，不传播旧工具正文',async()=>{
  const g=prepare();await start(g,{...request,id:'seed'});g.issue(permit());
  const {legacy,ticket}=await g.begin(request,'review_open',{id:'alpha'});
  assert.match(legacy.result.text,/私密/);
  const before=g.snapshot();const result=send(g,ticket);
  assert.deepEqual(result,data.public,'EXACT_OUTPUT');minimal(result,data.publicFields);
  assert.deepEqual(g.snapshot(),before);assert.equal(before.opens,1);
});

test('A102 同文异源不代替精确授权；重复、缺失、跨主体或跨议题均拒绝',async()=>{
  const other={...rows[0],operationId:'different',rootId:'other',ordinal:2};
  for(const patch of [{rows:[other]}, {rows:[...rows,rows[0]]}, {releases:[]},
    {releases:[...releases,releases[0]]},{scope:{...scope,subjectKey:'person:B'}},
    {scope:{...scope,topic:'other'}},{rows:[{...rows[0],text:'改文'}]}]){
    const g=prepare([{...binding,...patch}]);g.issue(permit());
    assert.deepEqual(send(g,(await start(g)).ticket),denied);
  }
  const ok=prepare([{...binding,rows:[...rows,other]}]);ok.issue(permit());
  assert.deepEqual(send(ok,(await start(ok)).ticket),data.public);
});

test('A103 打开保存伪成功、写入失败、抛错均无输出，不重试',async()=>{
  for(const [method,args,opts] of [['review_open',{id:'alpha'},{failSave:true}],
    ['review_write',write,{failSave:true}],['review_open',{id:'alpha'},{throwStore:true}]]){
    const g=prepare();await start(g,{...request,id:'seed'});g.issue(permit());
    const {legacy,ticket}=await g.begin(request,method,args,opts);
    assert.equal(legacy.ok,method==='review_open'&&!!opts.failSave);
    const before=g.snapshot();assert.equal(before.opens+before.writes,2);assert.equal(before.saves,1);
    assert.deepEqual(send(g,ticket),denied);assert.deepEqual(send(g,ticket),denied);
    assert.deepEqual(g.snapshot(),before);
  }
});

test('A104 每次请求只能尝试一次，失败、重复和撤销重发均不复活',async()=>{
  const g=prepare();g.issue(permit());const {ticket}=await start(g);
  assert.deepEqual(send(g,ticket),data.public);
  assert.deepEqual(send(g,ticket),denied,'ONCE_ONLY');
  for(const action of ['revoke','replace','reissue','duplicate','late']){
    const h=prepare();if(action!=='late')h.issue(permit());
    const op=await start(h);
    if(action==='revoke'||action==='reissue')h.revoke('grant');
    if(['replace','reissue','late'].includes(action))h.issue(permit());
    if(action==='duplicate')h.issue(permit({id:'other'}));
    assert.deepEqual(send(h,op.ticket),denied,action);
    assert.deepEqual(send(h,op.ticket),denied);
  }
});

test('A105 投影时按独立单调时间重查，不能靠旧截止时间延长许可',async()=>{
  for(const now of [19,20,21]){
    const g=prepare();g.issue(permit());const {ticket}=await start(g);g.advance(now);
    assert.deepEqual(send(g,ticket),now<20?data.public:denied,'AT_EXPIRY');
  }
  const g=prepare([binding],route,9);g.issue(permit());const {ticket}=await start(g);g.advance(10);
  assert.deepEqual(send(g,ticket),denied);
  const earlier={...request,cutoff:[2,10,0]};const h=prepare();h.issue(permit({request:earlier}));
  assert.deepEqual(h.public((await start(h,earlier)).ticket,route,earlier),denied);
});

test('A106 日志、异常、序列化对照：失败只返回固定拒绝码，不含侧信道字段',async()=>{
  const g=prepare();g.issue(permit());const {ticket}=await start(g);
  const bad={...route,get session(){throw Error('内部异常标记');}};
  const result=g.public(ticket,bad,request);
  assert.deepEqual(result,denied);minimal(result,data.denialFields);
  assert.deepEqual(send(g,ticket),denied);assert.deepEqual(g.logs(),['DENIED','DENIED']);
  assert.deepEqual(Reflect.ownKeys(ticket),[]);
  assert.deepEqual(g.public({},route,request),denied);
  assert.ok(g.logs().every(x=>data.logAllowlist.includes(x)));
});

test('A107 默认关、切关再开及旧操作重放不会增加副作用',async()=>{
  const g=prepare();g.issue(permit());const {ticket}=await start(g);
  g.enable(false);g.enable(true);
  assert.deepEqual(send(g,ticket),denied,'SWITCH_OFF');
  const h=createGate({bindings:[binding]});h.activate(route);h.advance(10);h.issue(permit());
  const off=await start(h);h.enable(true);assert.deepEqual(send(h,off.ticket),denied);
  const next={...request,id:'later'};h.issue(permit({id:'later',request:next}));
  const on=await h.begin(next,'review_open',{id:'alpha'});
  assert.deepEqual(h.public(on.ticket,route,next),data.public);
  assert.equal(h.snapshot().opens,1);assert.equal(h.snapshot().writes,1);
});

test('A108 切换群私会话前后的票不可互换，私密结果只走独立接收端',async()=>{
  const g=prepare([binding],privateRoute);
  const grant=permit({route:privateRoute,release:releases[1]});g.issue(grant);
  const a=await start(g);assert.deepEqual(g.public(a.ticket,privateRoute,request),denied);
  assert.deepEqual(g.direct(a.ticket,privateRoute,request),denied);
  const next={...request,id:'next'};g.issue({...grant,request:next,id:'next'});
  const b=await g.begin(next,'review_open',{id:'alpha'});
  assert.deepEqual(g.direct(b.ticket,privateRoute,next),data.private);
  g.activate(route);g.issue(permit());const c=await start(g);
  g.activate(privateRoute);g.activate(route);g.issue(permit());assert.deepEqual(send(g,c.ticket),denied);
});
