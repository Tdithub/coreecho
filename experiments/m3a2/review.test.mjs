import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createWorld} from './world.mjs';
import f from './fixture.json' with {type:'json'};

function setup(config=f.config){
  const w=createWorld(config),h=w.mount('test');w.issue(f.grant);
  function read(request=f.request){
    const j=h.begin(request,'read');assert.ok(w.accept(j));assert.ok(w.notify(j));return j;
  }
  return {w,h,read};
}

test('R01 只有明确想说才调用生成函数，重复请求和已经撤回的请求不能再次启动',async()=>{
  for(const intent of ['decline','defer','clarify',undefined,'speak']){
    const {w,read}=setup(),j=read();let calls=0;
    const draft=()=>{calls++;return f.draft;};
    if(intent)j.choose(intent);
    await j.generate(draft);await j.generate(draft);
    assert.equal(calls,intent==='speak'?1:0,'LAZY_CHOICE');
    if(intent==='speak')assert.deepEqual(j.deliver(),f.expected);
    else assert.deepEqual(w.trace(),['START','ACCEPT','READY']);
    j.cancel();await j.generate(draft);
    assert.equal(calls,intent==='speak'?1:0);
    assert.equal(w.stats().saves,0);
  }
});

test('R02 不接收候选时也处理外部已启动任务的异步失败',()=>{
  const script=`
    import {createWorld} from './world.mjs';
    import f from './fixture.json' with {type:'json'};
    import {setImmediate} from 'node:timers/promises';
    for(const state of ['none','defer','duplicate','cancel']){
      const w=createWorld(f.config),h=w.mount('test');w.issue(f.grant);
      const j=h.begin(f.request,'read');w.accept(j);w.notify(j);await j.ready;
      if(state==='defer')j.choose('defer');
      if(state==='duplicate'){j.choose('speak');await j.generate(f.draft);}
      if(state==='cancel')j.cancel();
      const pending=Promise.withResolvers();
      await j.generate(pending.promise);pending.reject(Error('SYNTHETIC_PRIVATE_MARKER'));
      await setImmediate();
      if(w.stats().deliveries!==0||w.stats().saves!==0)process.exitCode=2;
    }
    console.log('HANDLED');`;
  const child=spawnSync(process.execPath,['--unhandled-rejections=strict','--input-type=module','-e',script],
    {cwd:import.meta.dirname,encoding:'utf8',timeout:10000});
  assert.equal(child.error,undefined);assert.equal(child.status,0,'UNOBSERVED_REJECTION');
  assert.equal(child.stdout.trim(),'HANDLED');assert.equal(child.stderr,'');
});

test('R03 只切会话、同人同群重新许可仍不能复用旧句',async()=>{
  const {w,read}=setup(),j=read();j.choose('speak');await j.generate(f.draft);
  const session='other';w.activate({...f.config.route,session});w.issue({...f.grant,session});
  assert.deepEqual(j.deliver(),f.denied);
  const other=read({...f.request,session});other.choose('speak');await other.generate(f.draft);
  assert.deepEqual(other.deliver(),f.denied);assert.equal(w.stats().deliveries,0);
});

test('R04 同步改写来源与登记也不把派生、异文或私密来源当原始公开句',async()=>{
  for(const patch of [{derivedFrom:'q'},{text:'改写后的记录'},{visibility:'private'},{}]){
    const config=structuredClone(f.config);
    Object.assign(config.rows[0],patch);Object.assign(config.releases[0].source,patch);
    const {read}=setup(config),j=read();j.choose('speak');await j.generate(f.draft);
    assert.deepEqual(j.deliver(),Object.keys(patch).length?f.denied:f.expected,'SOURCE_TEXT');
  }
});

test('R05 想说后改变主意，迟到的生成异常不外传，想改口也不重用旧稿',async()=>{
  const {w,read}=setup(),j=read();j.choose('speak');
  const pending=Promise.withResolvers();let calls=0;
  const task=j.generate(()=>{calls++;return pending.promise;});
  assert.equal(calls,1,'START_ONCE');j.choose('clarify');
  assert.equal(await task,false);pending.reject(Error('SYNTHETIC_PRIVATE_MARKER'));
  j.choose('speak');assert.deepEqual(j.deliver(),f.denied);
  assert.equal(w.stats().deliveries,0);assert.equal(w.stats().saves,0);
  assert.doesNotMatch(JSON.stringify(w.trace()),/SYNTHETIC_PRIVATE_MARKER/);
});
