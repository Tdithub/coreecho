import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createLab} from './legacy.mjs';
import {observe} from './shadow.mjs';

const bytes = readFileSync(new URL('./contract.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '0e97bd714cb067b736cd7c0df178df6a89d244d90653ba654a71c989920c3747');
const {write, group, direct, expected, ...binding} = JSON.parse(bytes);
const options = (context = group, source = binding) => ({enabled: true, context, bindings: [source]});
const open = {id: 'alpha', limit: 20};
const seed = async () => createLab().call('review_write', write);
function fallback(result, code) {
  assert.equal(result.personView, undefined);
  assert.equal(result.diagnostic.code, code);
  assert.ok(result.diagnostic.hint.length);
  assert.equal(result.audit, undefined);
  assert.deepEqual(Object.keys(result), ['legacy']);
}

test('S01 默认关闭，不读取上下文、绑定或页面，不改变原调用', async () => {
  const operation = await seed();
  let reads = 0;
  const opts = {...options(), enabled: false, get bindings() { reads++; return [binding]; }};
  const result = observe(operation, opts);
  assert.equal(reads, 0, 'OFF_IS_INERT');
  assert.deepEqual(result, {legacy: expected.write}, 'OFF_IS_INERT');
  assert.equal(result.legacy, operation.legacy);
  for (const opt of [undefined, {}, {enabled: 'true'}]) {
    assert.deepEqual(Reflect.ownKeys(observe(operation, opt)), ['legacy']);
  }
});

test('S02 精确群聊授权阳性，私密行不改变表达，内部资料不随旁路结果序列化', async () => {
  const op = await seed();
  const result = observe(op, options());
  assert.deepEqual(result.personView, expected.public, 'GROUP_POSITIVE');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {legacy: expected.write, personView: expected.public});
  const publicOnly = {...binding, rows: [binding.rows[0]], authorEntries: [], releases: [binding.releases[0]]};
  assert.deepEqual(observe(op, options(group, publicOnly)).personView, result.personView);
  assert.deepEqual(observe(op, options(direct)).personView, expected.private);
  for (const context of [{...group, audience: 'room:other'}, {...direct, person:'person:B', audience:'person:B'}]) {
    assert.deepEqual(observe(op, options(context)).personView, []);
  }
});

test('S03 认人只影响回想排序，群私场景不改事实与作者状态', async () => {
  const op = await seed();
  const a = observe(op, options()), b = observe(op, options({...group, person: 'person:B'}));
  assert.deepEqual(a.audit?.order, expected.orderA, 'PERSON_ORDER');
  assert.deepEqual(b.audit.order, expected.orderB, 'PERSON_ORDER');
  assert.deepEqual(a.audit.review, b.audit.review);
  assert.deepEqual(a.audit.review, observe(op, options(direct)).audit.review);
  assert.deepEqual(a.audit.review.decision.supported, expected.after);
  assert.deepEqual(a.audit.review.decision.inactiveSourceIds, ['miss']);
  assert.equal(a.audit.review.state, 'needs_review');
  assert.equal(a.audit.review.current, null);
  assert.deepEqual(a.audit.review.history, binding.authorEntries);
  assert.deepEqual(a.audit.review.decision.strength, {});
});

test('S04 写入、打开、翻页、修改：开关两侧工具返回和整个内存状态逐次相等', async () => {
  const baseline = createLab(), shadow = createLab();
  const args = [['review_write', write], ['review_open', open], ['review_open', {...open, offset: 20}],
    ['review_write', {...write, body: 'author:self 许可公开，我改口了。'}]];
  const opts = options(), before = structuredClone(opts);
  for (const [index, [name, input]] of args.entries()) {
    const old = await baseline.call(name, input), op = await shadow.call(name, input);
    const result = observe(op, opts);
    assert.deepEqual(result.legacy, old.legacy);
    assert.deepEqual(shadow.snapshot(), baseline.snapshot());
    assert.deepEqual(opts, before);
    if (index === 0) assert.deepEqual(result.legacy, expected.write);
    if (index === 1) assert.deepEqual(result.legacy, expected.open);
    if (index === 2) {
      assert.equal(result.legacy.result.text, '私密');
      assert.equal(result.legacy.result.openCount, 2);
    }
    if (index !== 3) {
      assert.deepEqual(result.personView, expected.public);
      assert.deepEqual(result.audit.review.decision.history, binding.rows);
      assert.equal(result.audit.review.state, 'needs_review');
    } else {
      assert.equal(result.legacy.result.updated, true);
      fallback(result, 'UNBOUND_PAGE');
    }
  }
  const {opens,writes,saves,pages} = shadow.snapshot();
  assert.deepEqual([opens,writes,saves,pages.length,pages[0].openCount], [2,2,4,1,2]);
});

test('S05 标题歧义、ID 优先、并发命中，不能串用最近页面', async () => {
  const lab = createLab();
  await lab.call('review_write', write);
  await lab.call('review_write', {...write, id:'beta', title:'约定乙'});
  const [alpha,beta] = await Promise.all([lab.call('review_open', {id:'alpha', title:'约定乙'}),
    lab.call('review_open', {title:'约定乙'})]);
  assert.equal(alpha.legacy.result.id, undefined);
  assert.equal(alpha.receipt.id, 'alpha');assert.equal(beta.receipt.id, 'beta');
  fallback(observe(beta, options()), 'UNBOUND_PAGE');
  assert.deepEqual(observe(alpha, options()).personView, expected.public);
  for (const input of [{id:'unknown',title:'约定甲'}, {title:'约定'}]) {
    const op = await lab.call('review_open', input);
    assert.equal(op.legacy.ok, false);fallback(observe(op, options()), 'LEGACY_FAILED');
  }
  assert.deepEqual(lab.snapshot().pages.map(p => p.openCount), [1,1]);
});

test('S06 写失败、桩抛错、打开保存失败和其他提示钩子失败不可等同', async () => {
  const lab = createLab();
  for (const [input, opt] of [[write,{failSave:true}], [write,{throwStore:true}], [{...write,body:'',text:'替代'},{}]]) {
    const op = await lab.call('review_write', input, opt);
    assert.equal(op.legacy.ok, false);fallback(observe(op,options()),'LEGACY_FAILED');
  }
  const ok = await lab.call('review_write',write,{venueHint(){throw Error('虚构提示失败');}});
  assert.deepEqual(observe(ok, options()).legacy, expected.write);
  const failed = await lab.call('review_open', open, {failSave:true});
  assert.deepEqual(failed.legacy, expected.open);
  fallback(observe(failed, options()),'UNCONFIRMED_SAVE');
  const {pages,opens,writes,saves} = lab.snapshot();
  assert.deepEqual([pages[0].openCount,opens,writes,saves],[0,1,4,1]);
});

test('S07 身份、场景、私密或时间不确定时关闭旁路；正文和自报人员无权补齐', async () => {
  const op = await seed();
  for (const patch of [{confirmed:false},{person:''},{scene:'direct'},{privacy:'private'},
    {scene:'unknown'},{audience:null},{cutoff:[3]},{cutoff:[3,10,-1]}]) {
    fallback(observe(op, options({...group,...patch})), 'INVALID_CONTEXT');
  }
  fallback(observe(op, options({...direct,audience:'person:B'})), 'INVALID_CONTEXT');
  for (const bindings of [[],[binding,binding],[{...binding,page:{...binding.page,sourceText:'替换'}}]]) {
    fallback(observe(op, {...options(),bindings}), 'UNBOUND_PAGE');
  }
  const changed = await createLab().call('review_write',{...write,body:'author:self',persons:['person:A'],scene:'group',releases:binding.releases});
  fallback(observe(changed,options()),'UNBOUND_PAGE');
});

test('S08 时间截止与版本授权逐一生效；重复授权、改文、无授权都无输出', async () => {
  const op = await seed();
  const at = cutoff => observe(op, options({...group,cutoff}));
  assert.deepEqual(at([2,10,0]).personView, []);
  assert.deepEqual(at([2,10,1]).personView, expected.public);
  const before = at([3,10,0]);assert.deepEqual(before.audit.review.decision.supported,expected.before);
  assert.equal(before.audit.review.state,'authored');
  assert.equal(at([3,10,1]).audit.review.state,'needs_review');
  assert.deepEqual(at([3,10,0]).audit,before.audit);
  const altered = structuredClone(binding);altered.rows[0].text = '修改版';
  for(const input of [altered,{...binding,releases:[]},{...binding,releases:[...binding.releases,binding.releases[0]]}]) {
    assert.deepEqual(observe(op,options(group,input)).personView,[]);
  }
});

test('S09 旁路异常不重试，不泄露错误载荷，不污染工具返回和下次读取', async () => {
  const lab = createLab(), op = await lab.call('review_write',write);
  const broken = {...binding, rows:[...binding.rows,{...binding.rows[0],text:'不可公开的错误载荷'}]};
  const result = observe(op,options(group,broken));
  fallback(result,'SHADOW_FAILED');assert.equal(result.legacy,op.legacy);
  assert.ok(!JSON.stringify(result.diagnostic).includes('不可公开'));
  const saved = structuredClone(op), source = structuredClone(binding);
  const good = observe(op,options());
  assert.equal(Reflect.set(good.personView[0],'text','污染'), false);
  assert.equal(Reflect.set(good.audit.review.decision.history[0],'text','污染'), false);
  assert.deepEqual(observe(op,options()).personView,expected.public);
  assert.deepEqual(binding,source);assert.deepEqual(op,saved);
  assert.equal(lab.snapshot().saves,1);assert.equal(lab.snapshot().opens,0);
});
