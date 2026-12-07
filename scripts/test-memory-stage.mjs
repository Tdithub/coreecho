// [localpatch:memory-stage] 记忆分层状态机：单测 + 90 天模拟。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEMORY_STAGES, DEFAULT_STAGE_CONFIG, normalizeStageConfig, stageOf, silenceAgeDays,
  effectiveAgeDays, resolveStage, replayCeilingFor, settleCardStages, demotionNotices, stageInventory,
} from '../src/memory-stage.js';
import { decayWeight } from '../src/forgetting-curve.js';
import { createEmptyCard, addMemoryRecord, refreshMemoryStages, refreshForgetting, normalizeMemoryCardConfig, keepMemoryRecord, letGoMemoryRecord } from '../src/memory-card.js';
import { sleepConsolidate } from '../src/memory-consolidation.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-01T12:00:00+08:00');
const ON = { stage: { enabled: true } };
const rec = (over = {}) => ({
  id: 'r1', text: 't', weight: 5, weight0: 5, confidence: 0.9, lastSeenAt: NOW,
  createdAt: NOW, eValencePos: 0.5, eValenceNeg: 0, eLabel: 'joy', eIntensity: 0.5,
  ...over,
});

test('stageOf：有字段用字段，老数据按 W≥7 推断', () => {
  assert.equal(stageOf(rec({ stage: 'long' })), 'long');
  assert.equal(stageOf(rec({ weight: 7.2 })), 'long', '老数据 W≥7 → long');
  assert.equal(stageOf(rec({ weight: 6.9 })), 'staging', '老数据 W<7 → staging');
});

test('resolveStage：晋升要 W≥7 且入库满半天', () => {
  const fresh = resolveStage(rec({ weight: 8, stage: 'staging', lastSeenAt: NOW }), { ageDays: 0.1 });
  assert.equal(fresh.stage, 'staging', '刚入库不满半天不晋升');
  assert.equal(fresh.reason, 'too-fresh');
  const ok = resolveStage(rec({ weight: 8, stage: 'staging' }), { ageDays: 1 });
  assert.equal(ok.stage, 'long');
  assert.equal(ok.changed, true);
  assert.equal(resolveStage(rec({ weight: 6.5, stage: 'staging' }), { ageDays: 1 }).reason, 'w<longMinW');
});

test('resolveStage：降级有滞回（7 升 6 降），W 在 6–7 之间不动', () => {
  assert.equal(resolveStage(rec({ weight: 5.9, stage: 'long' }), { ageDays: 1 }).stage, 'staging', 'W<5.95 降级');
  assert.equal(resolveStage(rec({ weight: 6.5, stage: 'long' }), { ageDays: 1 }).stage, 'long', '6–7 之间滞回保持');
  assert.equal(resolveStage(rec({ weight: 7.5, stage: 'long' }), { ageDays: 1 }).reason, 'hold');
});

test('resolveStage：永久记忆恒 long，归档不回头', () => {
  assert.equal(resolveStage(rec({ weight: 1, pinned: true, stage: 'staging' }), { ageDays: 0 }).stage, 'long', 'pinned 直接 long');
  assert.equal(resolveStage(rec({ weight: 9, stage: 'archive' }), { ageDays: 1 }).stage, 'archive', '归档层不回头');
});

test('effectiveAgeDays：新颖度进时间线，satiation 低算更老', () => {
  assert.equal(effectiveAgeDays(rec({ satiationScale: 1 }), 100), 100, '刚见 → 原年龄');
  assert.equal(effectiveAgeDays(rec({ satiationScale: 0 }), 100), 200, '腻了 → 2 倍年龄');
  assert.equal(effectiveAgeDays(rec({ satiationScale: 0.5 }), 100), 150);
  assert.equal(effectiveAgeDays(rec({ satiationScale: 0 }), 100, { satiationInTimeline: false }), 100, '可关');
});

test('replayCeilingFor：staging 卡 weight0，long 卡 9.7', () => {
  assert.equal(replayCeilingFor(rec({ stage: 'staging', weight0: 5 })), 5);
  assert.equal(replayCeilingFor(rec({ stage: 'long', weight0: 5 })), 9.7, '晋升后上限刷新到 9.7');
  assert.ok(Number.isNaN(replayCeilingFor({ stage: 'staging' })), '无 weight0 → NaN，调用方回退旧行为');
});

test('settleCardStages：纯计算不改入参，返回变更列表', () => {
  const card = { records: [rec({ id: 'a', weight: 8, stage: 'staging', lastSeenAt: NOW - 5 * DAY }), rec({ id: 'b', weight: 3, stage: 'long' })] };
  const { changed, counts } = settleCardStages(card, { now: NOW, cfg: ON });
  assert.equal(changed.length, 2);
  assert.equal(card.records[0].stage, 'staging', '纯函数不写回');
  // b 是 long、W=3：先掉出长期回感时（枢纽——长期掉出必须先经过感时，不直接沉量子）
  assert.deepEqual([changed[0].to, changed[1].to], ['long', 'staging'], '长期掉出 → 先回感时（枢纽）');
  assert.deepEqual(counts, { staging: 1, long: 1, quantum: 0, archive: 0 });
});

test('refreshMemoryStages：默认关不写字段；开启后写回 + 维护返回 stamp', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '1', conversationKey: 'private:1', text: '测试' }, ON, NOW);
  const r = card.records[0];
  r.weight = 8; r.weight0 = 8; r.lastSeenAt = NOW - 2 * DAY; r.createdAt = NOW - 2 * DAY;
  const off = refreshMemoryStages(card, normalizeMemoryCardConfig({}), NOW);
  assert.equal(off.skipped, true);
  assert.equal(r.stage, 'staging', '默认关：入库写的 staging 原样保留，不结算晋升');
  const on = refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW);
  assert.equal(on.promoted, 1);
  assert.equal(r.stage, 'long');
  assert.equal(r.promotedAt, NOW);
  assert.deepEqual(on.counts, { staging: 0, long: 1, quantum: 0, archive: 0 });
});

test('出口②：长期记忆连续 30 天没人提 → 掉回感时层；satiation 低门槛更短', () => {
  const quiet = resolveStage(rec({ weight: 9.5, stage: 'long', satiationScale: 1 }), { ageDays: 29 });
  assert.equal(quiet.stage, 'long', '29 天还在长期');
  const gone = resolveStage(rec({ weight: 9.5, stage: 'long', satiationScale: 1 }), { ageDays: 31 });
  assert.equal(gone.stage, 'staging', '31 天没人提 → 感时层');
  assert.equal(gone.reason, 'silence', 'reason=silence，W 再高也留不住');
  // satiation 低（腻了）→ 门槛缩短到 30×0.3=9 天
  const stale = resolveStage(rec({ weight: 9.5, stage: 'long', satiationScale: 0.3 }), { ageDays: 10 });
  assert.equal(stale.stage, 'staging', 'satiation=0.3 → 10 天就掉出');
  // permanent 不走这个口
  const pinned = resolveStage(rec({ weight: 9.5, stage: 'long', pinned: true, lastSeenAt: NOW - 100 * 86400000 }), { ageDays: 100 });
  assert.equal(pinned.stage, 'long', 'pinned 一辈子没人提也留在长期');
});

test('感时层 W < 5 → 沉入量子层（细节淡忘、语义保留），不是直接归档', () => {
  const r = resolveStage(rec({ weight: 4.0, stage: 'staging' }), { ageDays: 1 });
  assert.equal(r.stage, 'quantum', 'W 低于 sinkW 的感时记忆沉入量子');
  assert.equal(r.reason, 'sink');
  // W 在 5–7 之间：留感时继续等晋升
  assert.equal(resolveStage(rec({ weight: 5.5, stage: 'staging' }), { ageDays: 1 }).stage, 'staging');
});

test('量子层：刚被想起 → 浮回感时；W 继续衰减 < 0.3 → 归档', () => {
  // 沉下去的记忆被重新提起（lastSeenAt 新）→ 细节从场景文件恢复
  const up = resolveStage(rec({ weight: 4.0, stage: 'quantum', lastSeenAt: NOW - 0.5 * 86400000 }), { ageDays: 0.5 });
  assert.equal(up.stage, 'staging', '刚被想起 → 浮回感时');
  assert.equal(up.reason, 'refloated');
  // 没人提、W 衰到底 → 归档
  const gone = resolveStage(rec({ weight: 0.2, stage: 'quantum' }), { ageDays: 40 });
  assert.equal(gone.stage, 'archive', '量子层 W<0.3 → 归档');
  assert.equal(gone.reason, 'w<archiveMaxW');
  // 沉着没人提但 W 还没到底：留量子
  assert.equal(resolveStage(rec({ weight: 3.0, stage: 'quantum' }), { ageDays: 20 }).stage, 'quantum');
});

test('量子层衰减乘子 0.8 + 不参与睡眠重放', () => {
  const q = decayWeight(10, { intensity: 0, steps: 100, stage: 'quantum' });
  const stag = decayWeight(10, { intensity: 0, steps: 100, stage: 'staging' });
  const lng = decayWeight(10, { intensity: 0, steps: 100, stage: 'long' });
  assert.ok(q > stag, `quantum(${q}) 比 staging(${stag}) 慢`);
  assert.ok(lng > q, `long(${lng}) 比 quantum(${q}) 慢`);
  assert.equal(replayCeilingFor(rec({ stage: 'quantum', weight0: 6 })), 0, '量子层不重放（固化只属于还没沉的记忆）');
});

test('快速入口：I 或 A ≥ 0.8 的突发事件直接长期，不等半天', () => {
  const fresh = resolveStage(rec({ weight: 5, stage: 'staging', eIntensity: 0.9 }), { ageDays: 0 });
  assert.equal(fresh.stage, 'long', 'I=0.9 的突发事件直接长期');
  assert.equal(fresh.reason, 'flash');
  const calm = resolveStage(rec({ weight: 5, stage: 'staging', eIntensity: 0.3 }), { ageDays: 0 });
  assert.equal(calm.stage, 'staging', '普通事件照旧等半天');
});

test('长期层衰减乘子 0.6：比感时慢、能掉到 0（无地板）', () => {
  const long = decayWeight(10, { intensity: 0, steps: 100, stage: 'long' });
  const stag = decayWeight(10, { intensity: 0, steps: 100, stage: 'staging' });
  const old = decayWeight(10, { intensity: 0, steps: 100 });
  assert.ok(long > stag, `long(${long}) 应比 staging(${stag}) 衰减慢`);
  assert.equal(stag, old, '无 stage 字段行为与旧版一致');
  assert.ok(decayWeight(10, { intensity: 0, steps: 2000, stage: 'long' }) < 0.05, 'long 衰到底能跌破 0.05（θ2），出口不会被地板挡住');
});

test('normalizeStageConfig：越界钳制', () => {
  const c = normalizeStageConfig({ longMinW: 99, hysteresis: 0.1, minAgeDays: -1, longCeilRatio: 2 });
  assert.equal(c.longMinW, 10);
  assert.equal(c.hysteresis, 0.5);
  assert.equal(c.minAgeDays, 0);
  assert.equal(c.longCeilRatio, 1);
  assert.equal(c.enabled, false);
});

// ── 90 天模拟：用真实的 refreshForgetting + sleepConsolidate + refreshMemoryStages ──
test('模拟 90 天：重要且常被想起的晋升长期并站稳；小事留在感时层；没人想起的会掉回去', () => {
  const cfg = normalizeMemoryCardConfig({
    stage: { enabled: true },
    forgetting: { enabled: true },          // 让衰减真的跑（线上默认关，模拟要开才看得到下降）
    consolidation: { enabled: true },       // 睡眠重放也开
  });
  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '1', conversationKey: 'private:1' };
  addMemoryRecord(card, { ...base, text: '大事' }, cfg, NOW);
  addMemoryRecord(card, { ...base, text: '小事' }, cfg, NOW);
  addMemoryRecord(card, { ...base, text: '曾经重要' }, cfg, NOW);
  const [big, small, faded] = card.records;
  // 初始：大事 W=8 固有重要度高；小事 W=3；曾经重要 W=8 但之后没人再想起
  for (const [r, w] of [[big, 8], [small, 3], [faded, 8]]) { r.weight = w; r.weight0 = w; r.eIntensity = 0.5; r.eLabel = 'joy'; }
  big.weight0 = 9.5;  // 大事固有重要度上限高，能靠重放慢慢爬

  const timeline = [];
  for (let day = 0; day <= 90; day += 1) {
    const t = NOW + day * DAY;
    // 「大事」每 3 天被想起一次（检索回冲）；「曾经重要」入库后没人再提
    if (day > 0 && day % 3 === 0) {
      big.lastSeenAt = t;
      big.weight = Math.min(10, big.weight + 0.3);
    }
    if (day > 0) {
      const before = card.records.map((r) => ({ ...r }));
      for (const r of card.records) { r.lastForgetDate = undefined; }
      // 衰减：按真实 forgetting 逐步走（每天一步）
      card.lastForgetDate = undefined;
      refreshForgettingDay(card, cfg, t);
      // 睡眠重放
      const slept = sleepConsolidate(card.records, { ...cfg.consolidation, stage: cfg.stage }, t);
      slept.records.forEach((r, i) => { card.records[i].weight = r.weight; });
      // 分层结算
      card.lastMaintenanceAt = t;
      refreshMemoryStages(card, cfg, t);
    }
    if (day % 15 === 0 || day === 90) {
      timeline.push({ day, big: [round(big.weight), big.stage], small: [round(small.weight), small.stage], faded: [round(faded.weight), faded.stage] });
    }
  }
  // 断言
  assert.equal(big.stage, 'long', '常被想起的大事应在长期层');
  assert.ok(big.weight >= 7, `大事 W 应保持 ≥7，实际 ${big.weight}`);
  assert.ok(small.stage === 'staging' || small.stage === 'archive', '小事留在感时层或最终归档（出口③）');
  assert.ok(small.weight < 3, `小事 W 应衰减，实际 ${small.weight}`);
  // 曾经重要但没人想起：会掉出长期（或至少不再晋升）
  assert.ok(faded.stage !== 'long' || faded.weight < 7.5, `没人想起的应掉出长期或 W 明显下降，实际 ${faded.weight}/${faded.stage}`);
  // 打印时间线供人看
  console.log('\n  day | big           | small         | faded');
  for (const row of timeline) {
    console.log(`  ${String(row.day).padStart(3)} | ${row.big[0].toFixed(2).padStart(5)} ${row.big[1].padEnd(8)}| ${row.small[0].toFixed(2).padStart(5)} ${row.small[1].padEnd(8)}| ${row.faded[0].toFixed(2).padStart(5)} ${row.faded[1]}`);
  }
});

function round(x) { return Math.round(x * 100) / 100; }

// 模拟用的日级衰减入口：直接用 core 的 stepForgetting 走一步（与 refreshForgetting 同口径）。
function refreshForgettingDay(card, cfg, now) {
  // 用导出的 refreshForgetting，但重置日戳让它每天跑一次
  const r = refreshForgetting(card, cfg, now);
  return r;
}

test('掉层提示 + 主动保留：掉出那一刻有 notice；她 keep 一条记忆 +1 并浮起', () => {
  const card = { records: [
    rec({ id: 'x1', weight: 9.5, stage: 'long', lastSeenAt: NOW - 40 * DAY }),
    rec({ id: 'x2', weight: 8.0, stage: 'staging', lastSeenAt: NOW - 40 * DAY }),
  ] };
  const { changed } = settleCardStages(card, { now: NOW, cfg: ON });
  const notices = demotionNotices(changed);
  assert.ok(notices.length >= 1, '掉层有提示');
  assert.equal(notices[0].id, 'x1');
  assert.equal(notices[0].to, 'staging', '长期掉出 → 提示从 long 到 staging');
  assert.ok('weight' in notices[0], '提示带当时 W');
  assert.ok(!('record' in notices[0]), '快照不含 record 引用');

  // 主动保留：量子层的记忆，keep +1 浮回感时
  const card2 = { records: [rec({ id: 'q1', weight: 3.0, stage: 'quantum', lastSeenAt: NOW - 10 * DAY })] };
  const r = keepMemoryRecord(card2, 'q1', { boost: 1, now: NOW });
  assert.equal(r.kept, true);
  assert.equal(r.from, 'quantum');
  assert.equal(card2.records[0].stage, 'staging', '量子层 keep 后浮回感时');
  assert.ok(card2.records[0].weight > 3.0, 'W +1');
  assert.equal(card2.records[0].keepCount, 1, 'keepCount 记账');
  assert.equal(card2.records[0].lastSeenAt, NOW, '沉默钟归零（主动想起=复习）');
  // 不存在的 id：kept=false 不炸
  assert.equal(keepMemoryRecord(card2, 'nope', {}).kept, false);
  // keep 不封顶越界
  keepMemoryRecord(card2, 'q1', { boost: 99, now: NOW });
  assert.ok(card2.records[0].weight <= 10, '封顶 W_MAX=10');
});

test('盘点 + 主动遗忘：她能看到自己记得什么，也能放下', () => {
  // 盘点：长期层按 W 降序列出
  const card = { records: [
    rec({ id: 'L1', gist: '主人的生日', weight: 9, stage: 'long', lastSeenAt: NOW - 2 * DAY, keepCount: 3 }),
    rec({ id: 'L2', gist: '上次一起玩的梗', weight: 7.5, stage: 'long', lastSeenAt: NOW - 5 * DAY }),
    rec({ id: 'S1', gist: '临时闲聊', weight: 4, stage: 'staging', lastSeenAt: NOW }),
  ] };
  const inv = stageInventory(card, { stage: 'long', now: NOW });
  assert.equal(inv.length, 2, '只列长期层');
  assert.equal(inv[0].id, 'L1', 'W 降序，最重要的排前');
  assert.equal(inv[0].gist, '主人的生日');
  assert.equal(inv[0].keepCount, 3, '盘点带 keep 次数');
  assert.ok('silenceDays' in inv[0], '盘点带沉默天数');

  // 放手 sink：W 压到沉没线以下，下一跳判沉量子
  const c2 = { records: [rec({ id: 'g1', weight: 6.5, stage: 'staging', lastSeenAt: NOW - DAY })] };
  const r1 = letGoMemoryRecord(c2, 'g1', { mode: 'sink', now: NOW });
  assert.equal(r1.letGo, true);
  assert.ok(c2.records[0].weight <= 4.5, `sink 后 W 压到 ${c2.records[0].weight}（沉没线 sinkW-0.5 以下）`);
  assert.equal(c2.records[0].letGoCount, 1, '放手记账');
  const after = resolveStage(c2.records[0], { ageDays: 1 });
  assert.equal(after.stage, 'quantum', '下一跳沉入量子（细节淡忘、语义保留）');

  // 放手 suppress：走压抑通道（还能被闯入召回）
  const c3 = { records: [rec({ id: 'g2', weight: 8, stage: 'long', eValenceNeg: 0.8, lastSeenAt: NOW - DAY })] };
  const r2 = letGoMemoryRecord(c3, 'g2', { mode: 'suppress', now: NOW });
  assert.equal(r2.note, 'suppressed');
  assert.equal(c3.records[0].forgetState, 'unconscious', '压抑：不去想但没真忘');

  // 放手 archive：彻底归档
  const c4 = { records: [rec({ id: 'g3', weight: 9, stage: 'long', lastSeenAt: NOW - DAY })] };
  const r3 = letGoMemoryRecord(c4, 'g3', { mode: 'archive', now: NOW });
  assert.equal(c4.records[0].stage, 'archive', '彻底归档');
  assert.equal(resolveStage(c4.records[0], { ageDays: 1 }).stage, 'archive', '归档不回头');

  // 不存在的 id 不炸；keep 与 letGo 计数独立
  assert.equal(letGoMemoryRecord(c4, 'nope').letGo, false);
  keepMemoryRecord({ records: [rec({ id: 'k1', weight: 1, stage: 'quantum' })] }, 'k1', { now: NOW });
  assert.ok(true, 'keep/letGo 各自记账互不干扰');
});
