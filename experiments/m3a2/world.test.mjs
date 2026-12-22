import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {inspect} from 'node:util';
import {createWorld} from './world.mjs';

const bytes=readFileSync(new URL('./fixture.json',import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  'b8ce62e0204a328b53d3c5b2a63bb77ec13b65bd247b8a83c7cb18041f443947');
const f=JSON.parse(bytes);
const {request,grant,denied,expected,draft}=f;
function lab(config=f.config,permission=grant){
  const w=createWorld(config),h=w.mount('first');w.issue(permission);return {w,h};
}
function counts(w,saves,deliveries){
  assert.deepEqual([w.stats().saves,w.stats().deliveries,w.stats().revision],[saves,deliveries,1+saves]);
}
async function complete(w,j,answer=draft,choice='speak'){
  assert.equal(w.accept(j),true);assert.equal(w.notify(j),true);assert.equal(await j.ready,true);
  j.choose(choice);await j.generate(answer);return j;
}
const req=id=>({...request,id});

test('A201 模拟提交与完成分开，只有两者齐备才能交付',async()=>{
  const {w,h}=lab(),j=h.begin(request,'write');counts(w,0,0);
  assert.equal(w.accept(j),true);counts(w,1,0);
  j.choose('speak');await j.generate(draft);
  assert.deepEqual(j.deliver(),denied,'CONFIRM_REQUIRED');
  assert.equal(w.notify(j),false);assert.equal(await j.ready,false);counts(w,1,0);
  const next=h.begin(req('next'),'write');
  assert.equal(w.notify(next),false);assert.equal(w.accept(next),false);counts(w,1,0);
  const good=await complete(w,h.begin(req('confirmed'),'write'));
  assert.deepEqual(good.deliver(),expected);counts(w,2,1);
  assert.equal(w.accept(good),false);assert.equal(w.notify(good),false);counts(w,2,1);
});

test('A202 同名宿主重启：旧任务、旧通知和已使用请求均不得恢复',async()=>{
  const {w,h}=lab(),old=await complete(w,h.begin(request,'write'));
  const replacement=w.mount('first');
  assert.deepEqual(old.deliver(),denied,'OLD_WORKER');
  assert.equal(replacement.begin(request,'read'),null);counts(w,1,0);
  const pending=replacement.begin(req('pending'),'write');
  const current=w.mount('first');assert.equal(w.accept(pending),false);
  assert.equal(await pending.ready,false);counts(w,1,0);
  const delayed=current.begin(req('delayed'),'write');assert.ok(w.accept(delayed));
  const latest=w.mount('first');assert.equal(w.notify(delayed),false);counts(w,2,0);
  assert.deepEqual((await complete(w,latest.begin(req('new'),'read'))).deliver(),expected);
  assert.equal(w.mount('first').begin(req('new'),'read'),null);counts(w,2,1);
});

test('A203 双实例共享终态，过时写入和旧观察不能覆盖或交付',async()=>{
  const {w,h}=lab(),b=w.mount('second');
  const first=await complete(w,h.begin(request,'read'));
  assert.equal(b.begin(request,'write'),null);
  const late=b.begin(req('late'),'write'),fresh=h.begin(req('fresh'),'write');
  assert.ok(w.accept(fresh));assert.equal(w.accept(late),false);
  assert.deepEqual(first.deliver(),denied);counts(w,1,0);
  const next=await complete(w,b.begin(req('next'),'write'));
  assert.equal(w.notify(fresh),false);assert.deepEqual(next.deliver(),expected);
  const x=await complete(w,h.begin(req('x'),'read')),y=await complete(w,b.begin(req('y'),'read'));
  assert.deepEqual(y.deliver(),expected);assert.deepEqual(x.deliver(),expected);
  assert.deepEqual(y.deliver(),denied);counts(w,2,3);
});

test('A204 生成期间撤销或重新发放、结果产生后变更受众均拒绝',async()=>{
  for(const change of ['revoke','reissue','switch','expire','none']){
    const {w,h}=lab(f.config,{...grant,expires:19});
    const j=h.begin(request,'read');w.accept(j);w.notify(j);await j.ready;j.choose('speak');
    const gate=Promise.withResolvers(),pending=j.generate(gate.promise);
    if(change==='revoke')w.revoke(grant.id);
    if(change==='reissue'){w.revoke(grant.id);w.issue({...grant,expires:19});}
    gate.resolve(draft);await pending;
    if(change==='switch'){w.activate({...f.config.route,audience:'room:2'});w.activate(f.config.route);}
    if(change==='expire')w.advance(19);
    assert.deepEqual(j.deliver(),change==='none'?expected:denied,'REVOKED_AT_EXIT');
    counts(w,0,change==='none'?1:0);
  }
});

test('A205 模拟日志只留固定阶段，生成异常与拒绝不转发原文或标识',async()=>{
  const {w,h}=lab();const j=h.begin(request,'read');w.accept(j);w.notify(j);await j.ready;
  j.choose('speak');await j.generate(Promise.reject(Error('蓝屋 海棠巷 内部错误')));
  const out=j.deliver();assert.deepEqual(out,denied);counts(w,0,0);
  assert.deepEqual((await complete(w,h.begin(req('positive'),'read'))).deliver(),expected);
  const events=w.trace();assert.ok(events.includes('DENIED')&&events.includes('DELIVERED'));
  assert.ok(events.every(x=>['START','ACCEPT','READY','GENERATE','CLOSED','DENIED','DELIVERED'].includes(x)));
  for(const representation of [JSON.stringify([out,events]),inspect([out,events],{depth:null,showHidden:true})]){
    assert.doesNotMatch(representation,/蓝屋|海棠巷|错误|公园|person:|room:|alpha|grant|request/);
  }
});

test('A206 已登记整句也要过滤已知敏感短语；保留正常阳性',async()=>{
  for(const text of ['蓝屋','海棠巷','唯一一间有蓝门的屋子','海 棠 巷','未登记的推断']){
    const config=structuredClone(f.config),answer={...draft,text};
    if(text!=='未登记的推断')config.sentences.push(answer);
    const {w,h}=lab(config);
    assert.deepEqual((await complete(w,h.begin(request,'read'),answer)).deliver(),denied);
    assert.deepEqual((await complete(w,h.begin(req('safe'),'read'))).deliver(),expected);
    counts(w,0,1);
  }
});

test('A207 片段分别获准不等于组合获准，出处、顺序与原文必须完整',async()=>{
  for(const action of ['missing','unapproved','duplicate','derived','changed','subset','order','future','valid']){
    const config=structuredClone(f.config),answer=structuredClone(f.pair),permission=structuredClone(grant);
    if(action==='missing')config.rows.splice(1,1);
    if(action==='unapproved')config.sentences.pop();
    if(action==='duplicate')config.releases.push(config.releases[1]);
    if(action==='derived')config.rows[1].derivedFrom='p';
    if(action==='changed')config.rows[1].rootId='substitute';
    if(action==='subset')permission.sources=['p'];
    if(action==='order')answer.sources.reverse();
    if(action==='future')config.releases[1].recordedDay=3;
    const {w,h}=lab(config,permission);
    const out=(await complete(w,h.begin(request,'read'),answer)).deliver();
    assert.deepEqual(out,action==='valid'?f.combined:denied,action);
    if(action==='valid'){assert.deepEqual(Reflect.ownKeys(out),['kind','day','text']);assert.ok(Object.isFrozen(out));}
  }
});

test('A208 取消与超时发生在提交前后，保留已提交版本，迟到通知不自动重试',async()=>{
  for(const accepted of [false,true])for(const stop of ['cancel','timeout']){
    const {w,h}=lab(),j=h.begin(request,'write');
    if(accepted)assert.ok(w.accept(j));
    if(stop==='cancel')j.cancel();else w.advance(25);
    assert.equal(w.accept(j),false);assert.equal(w.notify(j),false);assert.equal(await j.ready,false);
    assert.deepEqual(j.deliver(),denied);assert.equal(h.begin(request,'write'),null);
    counts(w,Number(accepted),0);
    const retry=h.begin({...req('fresh'),deadline:29},'read');
    assert.deepEqual((await complete(w,retry)).deliver(),expected);counts(w,Number(accepted),1);
  }
});

test('A209 许可不代表想说；不指定意愿不能交付',async()=>{
  const {w,h}=lab(),j=h.begin(request,'read');w.accept(j);w.notify(j);await j.ready;
  await j.generate(draft);assert.deepEqual(j.deliver(),denied,'CHOICE_REQUIRED');counts(w,0,0);
  const positive=await complete(w,h.begin(req('express'),'read'));
  assert.deepEqual(positive.deliver(),expected);counts(w,0,1);
});
