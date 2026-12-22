import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {createWorld} from './world.mjs';
import f from './fixture.json' with {type:'json'};

const {config,grant,request,expected,denied,draft}=f;
function setup(c=config){
  const w=createWorld(c),h=w.mount('a');w.issue(grant);return {w,h};
}
async function ready(w,j){
  assert.ok(w.accept(j));assert.ok(w.notify(j));assert.equal(await j.ready,true);
  j.choose('speak');return j;
}
async function result(w,j){
  await ready(w,j);await j.generate(draft);return j.deliver();
}

test('B01 切到新群后新许可不继承原群的整句与来源批准',async()=>{
  const {w,h}=setup();const audience='room:other';
  w.activate({...config.route,audience});w.issue({...grant,audience});
  assert.deepEqual(await result(w,h.begin({...request,audience},'read')),denied);
  assert.equal(w.stats().deliveries,0);
});

test('B02 记忆正文改写可保存，但不能沿用旧版表达批准',async()=>{
  const {w,h}=setup(),changed={...config.page,body:'独立新版本'};
  const j=h.begin(request,'write',changed);await ready(w,j);
  assert.deepEqual(w.page('alpha'),changed);assert.equal(w.stats().saves,1);
  await j.generate(draft);assert.deepEqual(j.deliver(),denied);
  assert.deepEqual(await result(w,h.begin({...request,id:'read-new'},'read')),denied);
});

test('B03 同主体同议题的另一页没有整句批准，不影响原页请求',async()=>{
  const {w,h}=setup({...config,otherPages:[{...config.page,id:'beta'}]});
  const j=await ready(w,h.begin(request,'read'));await j.generate(draft);
  w.issue({...grant,id:'g2',pageId:'beta'});
  const other=h.begin({...request,id:'r2',grantId:'g2',pageId:'beta'},'write');
  assert.deepEqual(await result(w,other),denied);
  assert.deepEqual(j.deliver(),expected);assert.equal(w.stats().revision,1);
  assert.equal(w.stats().saves,1);assert.equal(w.stats().deliveries,1);
});

test('B04 生成未完成就改主意：及时结束等待，不代答、不重试、不改记忆',async()=>{
  for(const change of ['defer','clarify','decline','cancel','expire','restart']){
    const {w,h}=setup();const j=await ready(w,h.begin(request,'read'));
    const pending=Promise.withResolvers(),completion=j.generate(pending.promise);
    if(change==='cancel')j.cancel();else if(change==='expire')w.advance(25);
    else if(change==='restart')w.mount('a');else j.choose(change);
    const outcome=await Promise.race([completion,setImmediate('pending')]);
    pending.resolve(draft);await completion;
    assert.equal(outcome,false,change);
    assert.equal(w.stats().deliveries,0);assert.equal(w.stats().saves,0);
    assert.deepEqual(w.page('alpha'),config.page);
    assert.equal(w.trace().filter(x=>x==='GENERATE').length,1);
    assert.equal(w.trace().includes('DENIED'),false);
    j.choose('speak');assert.deepEqual(j.deliver(),denied);
  }
});

test('B05 未接受、明确未写及重复通知不得改变权威页或误废他人观察',async()=>{
  const {w,h}=setup(),b=w.mount('b');const old=await ready(w,h.begin(request,'read'));
  await old.generate(draft);
  const proposal=b.begin({...request,id:'new'},'write',{...config.page,body:'不应保存'});
  assert.equal(w.stats().saves,0);assert.deepEqual(w.page('alpha'),config.page);
  w.discard(proposal);assert.equal(await proposal.ready,false);
  assert.equal(w.accept(proposal),false);assert.equal(w.notify(proposal),false);
  assert.equal(w.stats().saves,0);assert.deepEqual(w.page('alpha'),config.page);
  assert.deepEqual(old.deliver(),expected);assert.equal(w.stats().deliveries,1);
});

test('B06 暂缓不是失败：不启动生成，不做交付尝试；新请求可表达另一句已获准的观察',async()=>{
  const {w,h}=setup();const a=h.begin(request,'read');w.accept(a);w.notify(a);await a.ready;
  a.choose('defer');await setImmediate();
  assert.deepEqual(w.trace(),['START','ACCEPT','READY']);
  const b=await ready(w,h.begin({...request,id:'next'},'read'));
  await b.generate({sources:['q'],text:'展览开放。'});
  assert.deepEqual(b.deliver(),{kind:'historical-observation',day:1,text:'展览开放。'});
  assert.deepEqual(w.page('alpha'),config.page);assert.equal(w.stats().deliveries,1);
  assert.equal(w.stats().saves,0);
});
