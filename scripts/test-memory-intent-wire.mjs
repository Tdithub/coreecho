// [localpatch:memory-intent-wire] 自然语言表态的桥接侧接线：离线单测（零网络）。
// 覆盖：关键词预筛不拉候选池、匹配到目标才动作、匹配不到放行、盘点私聊答/群里不答、
//       动作失败要可见、超长消息不判、候选池拉取失败不猜。
import { createMemoryIntentWire } from '../src/bridge/memory-intent-wire.js';
import { detectMemoryIntent } from '../src/memory-intent.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (e) { fail += 1; console.log(`  ❌ ${name}: ${e?.message ?? e}`); }
}
const eq = (a, b, msg) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg || ''} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg || '断言失败'); };

const CANDIDATES = [
  { id: 'm1', text: '主人说喜欢吃麻辣火锅，微辣' },
  { id: 'm2', text: '上次和主人吵架了，后来和好了' },
  { id: 'm3', text: '主人下周要去杭州出差' },
];

function makeWire(overrides = {}) {
  const calls = [];
  const wire = createMemoryIntentWire({
    detect: detectMemoryIntent,
    fetchCandidates: async () => CANDIDATES,
    applyAction: async (action, payload) => {
      calls.push({ action, payload });
      return { ok: true, items: [{ gist: '主人说喜欢吃麻辣火锅，微辣' }, { gist: '主人下周要去杭州出差' }] };
    },
    ...overrides,
  });
  return { wire, calls };
}

async function main() {
  console.log('\n[预筛：不表态就不拉候选池]');
  await t('普通聊天不拉候选池、不动卡', async () => {
    let fetched = 0;
    const { wire, calls } = makeWire({ fetchCandidates: async () => { fetched += 1; return CANDIDATES; } });
    const r = await wire.handle('今天天气不错');
    eq(r.handled, false);
    eq(fetched, 0, '普通聊天不该拉候选池');
    eq(calls.length, 0);
  });
  await t('空/过短/超长消息不判', async () => {
    const { wire } = makeWire();
    eq((await wire.handle('')).handled, false);
    eq((await wire.handle('嗯')).handled, false);
    eq((await wire.handle('哈哈哈'.repeat(80))).handled, false, '超长消息不判');
  });

  console.log('\n[keep：匹配到目标才动]');
  await t('「记住我喜欢吃麻辣火锅」→ keep m1', async () => {
    const { wire, calls } = makeWire();
    const r = await wire.handle('记住我喜欢吃麻辣火锅');
    eq(r.handled, true);
    eq(r.op, 'keep');
    eq(r.id, 'm1');
    eq(calls.length, 1);
    eq(calls[0].action, 'keep');
    eq(calls[0].payload.id, 'm1');
    assert(/留住了/.test(r.reply), '回复要说明留住了');
  });
  await t('匹配不到目标就放行、不动卡', async () => {
    const { wire, calls } = makeWire();
    const r = await wire.handle('记住明天股票要涨');
    eq(r.handled, false, '匹配不到目标就放行');
    eq(r.reason, 'no-target');
    eq(calls.length, 0, '绝不猜着动一条');
  });

  console.log('\n[letgo：前置宾语也能匹配]');
  await t('「吵架的事忘了吧」→ let-go m2（mode=down）', async () => {
    const { wire, calls } = makeWire();
    const r = await wire.handle('吵架的事忘了吧');
    eq(r.handled, true);
    eq(r.op, 'letgo');
    eq(r.id, 'm2');
    eq(calls[0].action, 'let-go');
    eq(calls[0].payload.mode, 'down');
    assert(/放下了/.test(r.reply), '回复要说明放下了');
  });

  console.log('\n[inventory：私聊答、群里不答]');
  await t('私聊「你还记得什么」→ 给清单', async () => {
    const { wire, calls } = makeWire();
    const r = await wire.handle('你还记得什么');
    eq(r.handled, true);
    eq(r.op, 'inventory');
    eq(calls[0].action, 'inventory');
    assert(r.reply.includes('记得这些'), '要给出清单');
  });
  await t('群里盘点 → 不答（不公开念日记）', async () => {
    const { wire, calls } = makeWire({ allowInventory: () => false });
    const r = await wire.handle('你还记得什么');
    eq(r.handled, false);
    eq(r.reason, 'inventory-not-allowed');
    eq(calls.length, 0, '群里不公开念日记');
  });

  console.log('\n[失败必须可见]');
  await t('插件回 ok:false → 说「没弄成」并带原因', async () => {
    const { wire } = makeWire({ applyAction: async () => ({ ok: false, code: 'MEMORY_NOT_FOUND', error: '记忆不存在', hint: '刷新重试' }) });
    const r = await wire.handle('记住我喜欢吃麻辣火锅');
    eq(r.handled, true);
    eq(r.failed, true);
    assert(/没弄成/.test(r.reply), '失败要说出来');
    assert(/记忆不存在/.test(r.reply), '带上插件给的原因');
  });
  await t('动作抛异常 → 也要可见', async () => {
    const { wire } = makeWire({ applyAction: async () => { throw new Error('boom'); } });
    const r = await wire.handle('吵架的事忘了吧');
    eq(r.failed, true);
    assert(/boom/.test(r.reply), '异常也要可见');
  });
  await t('候选池拉取失败 → 不表态、不动卡', async () => {
    const { wire, calls } = makeWire({ fetchCandidates: async () => { throw new Error('卡读不出来'); } });
    const r = await wire.handle('记住我喜欢吃麻辣火锅');
    eq(r.handled, false, '候选池拉不到就不表态');
    eq(r.reason, 'candidates-unavailable');
    eq(calls.length, 0);
  });

  console.log(`\n[memory-intent-wire] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main();
