import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLab} from './legacy.mjs';
import {observe} from './shadow.mjs';
import fixture from './contract.json' with {type:'json'};

const {write, group, expected, direct, ...binding} = fixture;
const enabled = {enabled:true, context:group, bindings:[binding]};
function absent(result) {
  assert.deepEqual(Object.keys(result), ['legacy']);
  assert.equal(result.audit, undefined);
  assert.ok(result.diagnostic?.code && result.diagnostic?.hint);
}

test('B01 两个长 ID 经旧接口截为同一值，不能给不唯一的页面生成旁路', async () => {
  const lab = createLab(), id = 'x'.repeat(64);
  const opts = {...enabled, bindings:[{...binding,page:{...binding.page,id}}]};
  await lab.call('review_write',{...write,id:id+'a'});
  const second = await lab.call('review_write',{...write,id:id+'b'});
  assert.deepEqual(lab.snapshot().pages.map(r=>r.id),[id,id]);
  absent(observe(second,opts));
  const opened = await lab.call('review_open',{id});
  assert.equal(opened.legacy.ok,true);
  absent(observe(opened,opts));
});

test('B02 不接受伪造、拼接或事后篡改的成功回执', async () => {
  const lab = createLab();
  await lab.call('review_write',write);
  await lab.call('review_write',{...write,id:'beta',title:'另一页'});
  const a = await lab.call('review_open',{id:'alpha'});
  const b = await lab.call('review_open',{id:'beta'});
  absent(observe({legacy:b.legacy,receipt:a.receipt},enabled));
  absent(observe(structuredClone(a),enabled));
  assert.equal(Reflect.set(a.receipt.page.memberIds,0,'changed'),false);
  assert.deepEqual(observe(a,enabled).personView,expected.public);
  a.legacy.result.text = '替换后的旧结果';
  absent(observe(a,enabled));
});

test('B03 同一页打开 100 次：计数只有 100 次，人物档案与事实、历史和权重不随打开变化', async () => {
  const old = createLab(), on = createLab();
  const profiles = {liking:0.3, strength:{meet:2}, people:[{id:'person:A',title:'虚构甲'}]};
  const inputs = structuredClone({...enabled,profiles}),original = structuredClone(inputs);
  await old.call('review_write',write);
  const first = observe(await on.call('review_write',write),inputs);
  assert.deepEqual(first.audit.review.decision.supported,expected.after);
  for(let n=1;n<=100;n++){
    const args = {title:'约定甲'}, clock={now:1767225600000+n};
    const off = observe(await old.call('review_open',args,clock));
    const operation = await on.call('review_open',args,clock);
    const result = observe(operation,inputs);
    assert.deepEqual(result.legacy,off.legacy);
    assert.equal(result.legacy.result.openCount,n);
    assert.deepEqual(result.audit,first.audit);assert.deepEqual(result.personView,expected.public);
    assert.deepEqual(observe(operation,inputs).audit,first.audit);
    assert.deepEqual(on.snapshot(),old.snapshot());
  }
  const {opens,writes,saves,pages}=on.snapshot();
  assert.deepEqual([opens,writes,saves,pages[0].openCount,pages[0].lastOpenedAt],[100,1,101,100,1767225600100]);
  assert.deepEqual(inputs,original);
});

test('B04 旧版 201 页留 200 页，淘汰页不打开也不产生旁路', async () => {
  const lab=createLab();await lab.call('review_write',write);
  for(let i=0;i<200;i++)await lab.call('review_write',{...write,id:`p${i}`});
  assert.equal(lab.snapshot().pages.length,200);
  const missing=await lab.call('review_open',{id:'alpha'});
  assert.equal(missing.legacy.ok,false);absent(observe(missing,enabled));
  assert.equal(lab.snapshot().saves,201);
});

test('B05 不接受未分配身份；页写入时间不能晚于历史查询截止', async () => {
  const now=Date.UTC(2026,0,3,0,0,0,11);
  const op=await createLab().call('review_write',write,{now});
  const opts={...enabled, bindings:[{...binding,page:{...binding.page,at:now}}]};
  absent(observe(op,opts));
  assert.deepEqual(observe(op,{...opts,context:{...group,cutoff:[3,11,1]}}).personView,expected.public);
  absent(observe(op,{...opts,context:{...group,cutoff:[3,11,1],person:'legacy:unassigned'}}));
});

test('B06 识别跨主体和同刻的作者依据，不把打开操作当本人改口', async () => {
  const op=await createLab().call('review_write',write);
  const entry=binding.authorEntries[0];
  for(const patch of [{refs:[{...entry.refs[0],subjectKey:'person:B'}]},
    {refs:[{...entry.refs[0],topic:'other'}]},{recordedDay:1,millis:12,ordinal:1}]) {
    const result=observe(op,{...enabled,bindings:[{...binding,authorEntries:[{...entry,...patch}]}]});
    assert.equal(result.audit.review.state,'unwritten');
    assert.deepEqual(result.audit.review.rejected,[['v1','INVALID_BASIS']]);
  }
  await assert.rejects(createLab().call('read_file',{}),/Only review/);
});
