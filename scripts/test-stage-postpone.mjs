// [localpatch:stage-postpone] 「再看看」：挂起的降档提议顺延窗口（core 纯函数，离线）。
// 覆盖：顺延 3 天 / 上限 2 次 / 没有挂起不假装推 / keep 能清掉挂起。
import { postponeDemotion, keepMemoryRecord } from '../core/index.js';

let pass = 0;
let fail = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✅ ${name}`); } catch (e) { fail += 1; console.log(`  ❌ ${name}: ${e?.message ?? e}`); }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg || '断言失败'); };
const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg || ''} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`); };

const DAY = 86_400_000;
const now = 1_800_000_000_000;
const makeCard = () => ({
  records: [{
    id: 'a', text: '一起看过的电影', weight: 0.5, stage: 'staging',
    pendingDemotion: { at: now, from: 'staging', to: 'quantum', reason: 'silence' },
  }],
});

console.log('\n[postponeDemotion]');
t('顺延 3 天：at 往后推、计数 +1、daysLeft 变大', () => {
  const card = makeCard();
  const r = postponeDemotion(card, 'a', { days: 3, now });
  assert(r.postponed, '应成功');
  eq(card.records[0].pendingDemotion.at, now + 3 * DAY);
  eq(card.records[0].postponeCount, 1);
  assert(r.daysLeft > 0, r.daysLeft);
});
t('第二次还能推，第三次到达上限（必须表态）', () => {
  const card = makeCard();
  eq(postponeDemotion(card, 'a', { days: 3, now }).postponed, true);
  eq(postponeDemotion(card, 'a', { days: 3, now }).postponed, true);
  eq(card.records[0].postponeCount, 2);
  const third = postponeDemotion(card, 'a', { days: 3, now });
  eq(third.postponed, false);
  eq(third.note, 'limit-reached');
});
t('从当前 at 推（不是从 now）：早期说「再看看」窗口整体顺延', () => {
  const card = makeCard();
  card.records[0].pendingDemotion.at = now + 2 * DAY; // 已经挂了两天
  postponeDemotion(card, 'a', { days: 3, now });
  eq(card.records[0].pendingDemotion.at, now + 5 * DAY);
});
t('没有挂起提议 → no-pending，不假装推', () => {
  const card = { records: [{ id: 'a', text: 'x', weight: 0.5 }] };
  const r = postponeDemotion(card, 'a', { now });
  eq(r.postponed, false);
  eq(r.note, 'no-pending');
});
t('记录不存在也安全', () => {
  const r = postponeDemotion({ records: [] }, 'missing', { now });
  eq(r.postponed, false);
});
t('推过之后 keep：挂起清掉，延后的窗口不再有意义', () => {
  const card = makeCard();
  postponeDemotion(card, 'a', { days: 3, now });
  const k = keepMemoryRecord(card, 'a', { now: now + 1000 });
  assert(k.kept);
  eq(card.records[0].pendingDemotion, undefined);
});

console.log(`\n结果：${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
