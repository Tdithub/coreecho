// [localpatch:memory-stage] 记忆分层状态机：单测 + 90 天模拟。
// 2026-12-07 二次校准：阈值对齐真实卡 W 分布（PC 端一年仿真：weight0≤2.0、峰值 2.14）——
// longMinW 1.6 / downW 1.36 / sinkW 0.8。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MEMORY_STAGES, DEFAULT_STAGE_CONFIG, normalizeStageConfig, stageOf, silenceAgeDays,
  effectiveAgeDays, resolveStage, replayCeilingFor, settleCardStages, demotionNotices, stageInventory, pendingDemotions,
} from '../src/memory-stage.js';
import { decayWeight } from '../src/forgetting-curve.js';
import { createEmptyCard, addMemoryRecord, refreshMemoryStages, refreshForgetting, normalizeMemoryCardConfig, keepMemoryRecord, letGoMemoryRecord, postponeDemotion } from '../src/memory-card.js';
import { sleepConsolidate } from '../src/memory-consolidation.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DAY = 86_400_000;
const NOW = Date.parse('2026-10-01T12:00:00+08:00');
const ON = { stage: { enabled: true } };
const rec = (over = {}) => ({
  id: 'r1', text: 't', weight: 1.0, weight0: 1.0, confidence: 0.9, lastSeenAt: NOW,
  createdAt: NOW, eValencePos: 0.5, eValenceNeg: 0, eLabel: 'joy', eIntensity: 0.5,
  ...over,
});

test('stageOf：有字段用字段，老数据按 W≥longMinW 推断', () => {
  assert.equal(stageOf(rec({ stage: 'long' })), 'long');
  assert.equal(stageOf(rec({ weight: 1.7 })), 'long', '老数据 W≥1.6 → long');
  assert.equal(stageOf(rec({ weight: 1.5 })), 'staging', '老数据 W<1.6 → staging');
});

test('resolveStage：晋升要 W≥1.6 且入库满半天', () => {
  const fresh = resolveStage(rec({ weight: 1.9, stage: 'staging', lastSeenAt: NOW }), { ageDays: 0.1 });
  assert.equal(fresh.stage, 'staging', '刚入库不满半天不晋升');
  assert.equal(fresh.reason, 'too-fresh');
  const ok = resolveStage(rec({ weight: 1.9, stage: 'staging' }), { ageDays: 1 });
  assert.equal(ok.stage, 'long');
  assert.equal(ok.changed, true);
  assert.equal(resolveStage(rec({ weight: 1.5, stage: 'staging' }), { ageDays: 1 }).reason, 'w<longMinW');
});

test('resolveStage：降级有滞回（1.6 升 1.36 降），W 在 1.36–1.6 之间不动', () => {
  assert.equal(resolveStage(rec({ weight: 1.35, stage: 'long' }), { ageDays: 1 }).stage, 'staging', 'W<1.36 降级');
  assert.equal(resolveStage(rec({ weight: 1.45, stage: 'long' }), { ageDays: 1 }).stage, 'long', '1.36–1.6 之间滞回保持');
  assert.equal(resolveStage(rec({ weight: 1.9, stage: 'long' }), { ageDays: 1 }).reason, 'hold');
});

test('resolveStage：永久记忆恒 long，归档不回头', () => {
  assert.equal(resolveStage(rec({ weight: 0.2, pinned: true, stage: 'staging' }), { ageDays: 0 }).stage, 'long', 'pinned 直接 long');
  assert.equal(resolveStage(rec({ weight: 1.9, stage: 'archive' }), { ageDays: 1 }).stage, 'archive', '归档层不回头');
});

test('silenceAgeDays：ISO 字符串与数值毫秒都解析（线上存储是字符串）', () => {
  const iso = rec({ lastSeenAt: '2026-10-01T12:00:00+08:00' });
  assert.equal(silenceAgeDays(iso, NOW), 0, 'ISO 字符串解析');
  const num = rec({ lastSeenAt: NOW - 5 * DAY });
  assert.equal(Math.round(silenceAgeDays(num, NOW)), 5, '数值毫秒解析');
});

test('effectiveAgeDays：新颖度进时间线，satiation 低算更老', () => {
  assert.equal(effectiveAgeDays(rec({ satiationScale: 1 }), 100), 100, '刚见 → 原年龄');
  assert.equal(effectiveAgeDays(rec({ satiationScale: 0 }), 100), 200, '腻了 → 2 倍年龄');
  assert.equal(effectiveAgeDays(rec({ satiationScale: 0.5 }), 100), 150);
  assert.equal(effectiveAgeDays(rec({ satiationScale: 0 }), 100, { satiationInTimeline: false }), 100, '可关');
});

test('replayCeilingFor：staging 卡 min(2×weight0, 9.7)，long 卡 9.7，quantum 不重放', () => {
  // [stage-recalib] 钉死 PC 端要求的「W 峰值可达 longMinW」：weight0=1.0 → 上限 2.0，跨过 1.6
  assert.equal(replayCeilingFor(rec({ stage: 'staging', weight0: 1.0 })), 2.0, 'weight0×2 = 2.0 能跨过晋升线 1.6');
  assert.equal(replayCeilingFor(rec({ stage: 'staging', weight0: 6 })), 9.7, '封顶 longCeil');
  assert.equal(replayCeilingFor(rec({ stage: 'long', weight0: 1.0 })), 9.7, '晋升后上限 9.7');
  assert.equal(replayCeilingFor(rec({ stage: 'quantum', weight0: 6 })), 0, '量子层不重放');
  assert.ok(Number.isNaN(replayCeilingFor({ stage: 'staging' })), '无 weight0 → NaN，调用方回退旧行为');
});

test('settleCardStages：纯计算不改入参，返回变更列表', () => {
  const card = { records: [rec({ id: 'a', weight: 1.9, stage: 'staging', lastSeenAt: NOW - 5 * DAY }), rec({ id: 'b', weight: 1.2, stage: 'long' })] };
  const { changed, counts } = settleCardStages(card, { now: NOW, cfg: ON });
  assert.equal(changed.length, 2);
  assert.equal(card.records[0].stage, 'staging', '纯函数不写回');
  // b 是 long、W=1.2：先掉出长期回感时（枢纽——长期掉出必须先经过感时，不直接沉量子）
  assert.deepEqual([changed[0].to, changed[1].to], ['long', 'staging'], '长期掉出 → 先回感时（枢纽）');
  assert.deepEqual(counts, { staging: 1, long: 1, quantum: 0, archive: 0 });
});

test('refreshMemoryStages：默认关不结算；开启后写回 + stamp', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '1', conversationKey: 'private:1', text: '测试' }, ON, NOW);
  const r = card.records[0];
  r.weight = 1.9; r.weight0 = 1.9; r.lastSeenAt = NOW - 2 * DAY; r.createdAt = NOW - 2 * DAY;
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
  const quiet = resolveStage(rec({ weight: 2.0, stage: 'long', satiationScale: 1, lastSeenAt: NOW - 29 * DAY }), { ageDays: 29 });
  assert.equal(quiet.stage, 'long', '29 天还在长期');
  const gone = resolveStage(rec({ weight: 2.0, stage: 'long', satiationScale: 1, lastSeenAt: NOW - 31 * DAY }), { ageDays: 31 });
  assert.equal(gone.stage, 'staging', '31 天没人提 → 感时层');
  assert.equal(gone.reason, 'silence', 'reason=silence，W 再高也留不住');
  // satiation 低（腻了）→ 门槛缩短到 30×0.3=9 天
  const stale = resolveStage(rec({ weight: 2.0, stage: 'long', satiationScale: 0.3 }), { ageDays: 10 });
  assert.equal(stale.stage, 'staging', 'satiation=0.3 → 10 天就掉出');
  // permanent 不走这个口
  const pinned = resolveStage(rec({ weight: 2.0, stage: 'long', pinned: true, lastSeenAt: NOW - 100 * DAY }), { ageDays: 100 });
  assert.equal(pinned.stage, 'long', 'pinned 一辈子没人提也留在长期');
});

test('感时层 W < 0.8 → 沉入量子层（细节淡忘、语义保留），不是直接归档', () => {
  const r = resolveStage(rec({ weight: 0.7, stage: 'staging' }), { ageDays: 1 });
  assert.equal(r.stage, 'quantum', 'W 低于 sinkW 的感时记忆沉入量子');
  assert.equal(r.reason, 'sink');
  // W 在 0.8–1.6 之间：留感时继续等晋升
  assert.equal(resolveStage(rec({ weight: 1.0, stage: 'staging' }), { ageDays: 1 }).stage, 'staging');
});

test('量子层：刚被想起 → 浮回感时；W 继续衰减 < 0.3 → 归档', () => {
  const up = resolveStage(rec({ weight: 1.0, stage: 'quantum', lastSeenAt: NOW - 0.5 * DAY }), { ageDays: 0.5 });
  assert.equal(up.stage, 'staging', '刚被想起 → 浮回感时');
  assert.equal(up.reason, 'refloated');
  const gone = resolveStage(rec({ weight: 0.2, stage: 'quantum' }), { ageDays: 40 });
  assert.equal(gone.stage, 'archive', '量子层 W<0.3 → 归档');
  assert.equal(gone.reason, 'w<archiveMaxW');
  assert.equal(resolveStage(rec({ weight: 0.5, stage: 'quantum' }), { ageDays: 20 }).stage, 'quantum', '沉着没人提但 W 没到底：留量子');
});

test('量子层衰减乘子 0.8 + 不参与睡眠重放', () => {
  const q = decayWeight(10, { intensity: 0, steps: 100, stage: 'quantum' });
  const stag = decayWeight(10, { intensity: 0, steps: 100, stage: 'staging' });
  const lng = decayWeight(10, { intensity: 0, steps: 100, stage: 'long' });
  assert.ok(q > stag, `quantum(${q}) 比 staging(${stag}) 慢`);
  assert.ok(lng > q, `long(${lng}) 比 quantum(${q}) 慢`);
  assert.equal(replayCeilingFor(rec({ stage: 'quantum', weight0: 6 })), 0, '量子层不重放（固化只属于还没沉的记忆）');
});

test('快速入口：I 或 A ≥ 0.8 的突发事件直通长期，一生只走一次', () => {
  const fresh = resolveStage(rec({ weight: 1.2, stage: 'staging', eIntensity: 0.9 }), { ageDays: 0 });
  assert.equal(fresh.stage, 'long', 'I=0.9 的突发事件直接长期');
  assert.equal(fresh.reason, 'flash');
  const calm = resolveStage(rec({ weight: 1.2, stage: 'staging', eIntensity: 0.3 }), { ageDays: 0 });
  assert.equal(calm.stage, 'staging', '普通事件照旧等半天');
  // [stage-recalib] flash 一次性：直通掉出后不再直通（eIntensity 是永久字段）
  const again = resolveStage(rec({ weight: 1.2, stage: 'staging', eIntensity: 0.9, promotedBy: 'flash' }), { ageDays: 0 });
  assert.equal(again.stage, 'staging', '走过一次直通车的 flash 记录不再直通');
  assert.equal(again.reason, 'w<longMinW');
});

test('晋升适应期：刚晋升 7 天内 W 掉出判定暂缓，第 8 天起照常', () => {
  const inGrace = resolveStage(rec({ weight: 1.0, stage: 'long', promotedAt: NOW - 3 * DAY }), { ageDays: 3, now: NOW });
  assert.equal(inGrace.stage, 'long', '适应期内 W<1.36 也不掉出');
  assert.equal(inGrace.reason, 'grace');
  const out = resolveStage(rec({ weight: 1.0, stage: 'long', promotedAt: NOW - 8 * DAY }), { ageDays: 8, now: NOW });
  assert.equal(out.stage, 'staging', '适应期过，W<1.36 掉出');
});

test('长期层衰减乘子 0.6：比感时慢、能掉到 0（无地板）', () => {
  const long = decayWeight(10, { intensity: 0, steps: 100, stage: 'long' });
  const stag = decayWeight(10, { intensity: 0, steps: 100, stage: 'staging' });
  const old = decayWeight(10, { intensity: 0, steps: 100 });
  assert.ok(long > stag, `long(${long}) 应比 staging(${stag}) 衰减慢`);
  assert.equal(stag, old, '无 stage 字段行为与旧版一致');
  assert.ok(decayWeight(10, { intensity: 0, steps: 2000, stage: 'long' }) < 0.05, 'long 衰到底能跌破 0.05（θ2），出口不会被地板挡住');
});

test('flash 晋升：promotedBy=flash + W 抬到晋升线（写回逻辑）', () => {
  const card = { records: [rec({ id: 'f1', weight: 0.9, stage: 'staging', eIntensity: 0.95 })] };
  const out = refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW);
  assert.equal(out.promoted, 1);
  const r = card.records[0];
  assert.equal(r.stage, 'long');
  assert.equal(r.promotedBy, 'flash', '直通一次性标记');
  assert.equal(r.weight, 1.6, 'W 抬到晋升线（从 1.6 起步衰减）');
});

test('沉默降级三段式：挂起提议 → 她没表态 → 7 天超时落档并压 W', () => {
  const card = { records: [rec({ id: 's1', weight: 1.9, stage: 'long', lastSeenAt: NOW - 31 * DAY, promotedAt: NOW - 60 * DAY })] };
  // 第一跳：掉档判定 → 挂起提议（不写 stage、不压 W——她还有 7 天表态窗口）
  const t1 = refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW);
  const r = card.records[0];
  assert.equal(t1.proposed, 1, '挂起提议产生');
  assert.equal(r.stage, 'long', '挂起期间保持原层');
  assert.deepEqual(r.pendingDemotion, { at: NOW, from: 'long', to: 'staging', reason: 'silence' }, '提议带完整信息');
  assert.equal(t1.notices[0].kind, 'proposed', '第一跳事件是 proposed');
  assert.equal(r.weight, 1.9, '挂起期间不压 W');
  // 第 3 天（staging 档超时）：还在挂——long 档要等 7 天
  const t2 = refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW + 3 * DAY);
  assert.equal(t2.confirmed ?? t2.demoted, 0, 'long→staging 的挂起期是 7 天，第 3 天不落档');
  assert.ok(r.pendingDemotion, '仍在挂起');
  // 第 8 天：超时落档 + 压 W
  const t3 = refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW + 8 * DAY);
  assert.equal(t3.demoted, 1, '超时落档');
  assert.equal(r.stage, 'staging', '落档生效');
  assert.ok(r.weight < 1.6, `落档压 W 到 ${r.weight}（<1.6，不再立刻晋升）`);
  assert.ok(!r.pendingDemotion, '挂起清空');
  assert.equal(t3.notices[0].kind, 'confirmed', '落档事件是 confirmed');
  // 落档后不再回弹
  assert.equal(resolveStage(r, { ageDays: 39, now: NOW + 8 * DAY }).stage, 'staging', '压 W 之后不回弹');
});

test('keep 拒绝提议：挂起被清，永不落档', () => {
  const card = { records: [rec({ id: 's2', weight: 1.9, stage: 'long', lastSeenAt: NOW - 31 * DAY, promotedAt: NOW - 60 * DAY })] };
  refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW);
  assert.ok(card.records[0].pendingDemotion, '已挂起');
  const k = keepMemoryRecord(card, 's2', { boost: 1, now: NOW + DAY });
  assert.equal(k.kept, true);
  assert.ok(!card.records[0].pendingDemotion, 'keep 清掉提议');
  // 再结算（已过超时线）：不再落档（W 被 keep 抬到线上了，也不该再判掉）
  const t = refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW + 10 * DAY);
  assert.equal(t.demoted, 0, 'keep 表态后永不落档');
  assert.equal(card.records[0].stage, 'long', '保持长期层');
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
// 阈值校准版（longMinW 1.6 / sinkW 0.8，符合真实 W 分布）。三条记忆各走一条完整路径：
//   big：weight0=2.0 起步 1.2，靠「被想起回冲 + 睡眠重放（上限 2×weight0=4.0）」爬过 1.6 晋升
//   faded：weight0=1.8 起步 1.8 晋升后没人提 → 沉默掉出（W 被压）→ 沉量子 → 归档
//   small：weight0=0.5 起步 0.5 → 沉量子 → 归档
// 统计：晋升总次数不得远超记录数（PC 端旧版一年 1.4 万次的 ping-pong 必须消失）。
test('模拟 90 天（校准阈值）：重放可达晋升线；沉默掉出压 W；无 ping-pong', () => {
  const cfg = normalizeMemoryCardConfig({
    stage: { enabled: true },
    forgetting: { enabled: true },
    consolidation: { enabled: true },
  });
  const card = createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '1', conversationKey: 'private:1' };
  addMemoryRecord(card, { ...base, text: '大事' }, cfg, NOW);
  addMemoryRecord(card, { ...base, text: '小事' }, cfg, NOW);
  addMemoryRecord(card, { ...base, text: '曾经重要' }, cfg, NOW);
  const [big, small, faded] = card.records;
  for (const [r, w0, w] of [[big, 2.0, 1.2], [small, 0.5, 0.5], [faded, 1.8, 1.8]]) {
    r.weight = w; r.weight0 = w0; r.eIntensity = 0.5; r.eLabel = 'joy'; r.lastSeenAt = NOW; r.createdAt = NOW;
  }
  let promotions = 0;
  const timeline = [];
  for (let day = 0; day <= 90; day += 1) {
    const t = NOW + day * DAY;
    if (day > 0 && day % 3 === 0) {
      // 大事每 3 天被想起一次（回冲 r·(1−W/10)，比旧模拟的真实口径）
      big.lastSeenAt = t;
      big.weight = Math.min(10, big.weight + 0.08 * (1 - big.weight / 10));
    }
    if (day > 0) {
      card.lastForgetDate = undefined;
      refreshForgetting(card, cfg, t);
      const slept = sleepConsolidate(card.records, { ...cfg.consolidation, stage: cfg.stage }, t);
      slept.records.forEach((r, i) => { card.records[i].weight = r.weight; });
      card.lastMaintenanceAt = t;
      const st = refreshMemoryStages(card, cfg, t);
      promotions += st.promoted;
    }
    if (day % 15 === 0 || day === 90) {
      timeline.push({ day, big: [round(big.weight), big.stage], small: [round(small.weight), small.stage], faded: [round(faded.weight), faded.stage] });
    }
  }
  assert.equal(big.stage, 'long', '常被想起的大事应在长期层');
  assert.ok(big.weight >= 1.6, `大事 W 应爬过晋升线，实际 ${big.weight}`);
  assert.ok(['staging', 'quantum', 'archive'].includes(small.stage), '小事不进长期');
  // 曾经重要：沉默掉出 → 压 W → 不再立刻晋升（无 ping-pong）
  assert.ok(faded.stage !== 'long' || faded.weight >= 1.36, `没人想起的应掉出长期或仍在适应期，实际 ${faded.weight}/${faded.stage}`);
  assert.ok(promotions <= 6, `90 天晋升总次数 ${promotions} 应有上界（记录数 3 × 允许偶发重升），ping-pong 已死`);
  console.log('\n  day | big           | small         | faded');
  for (const row of timeline) {
    console.log(`  ${String(row.day).padStart(3)} | ${row.big[0].toFixed(2).padStart(5)} ${row.big[1].padEnd(8)}| ${row.small[0].toFixed(2).padStart(5)} ${row.small[1].padEnd(8)}| ${row.faded[0].toFixed(2).padStart(5)} ${row.faded[1]}`);
  }
  console.log(`  晋升总次数：${promotions}`);
});

function round(x) { return Math.round(x * 100) / 100; }

test('掉层提示 + 主动保留：掉出那一刻有 notice；她 keep 一条记忆 +1 并浮起', () => {
  const card = { records: [
    rec({ id: 'x1', weight: 2.0, stage: 'long', lastSeenAt: NOW - 40 * DAY, promotedAt: NOW - 60 * DAY }),
    rec({ id: 'x2', weight: 1.0, stage: 'staging', lastSeenAt: NOW - 40 * DAY }),
  ] };
  const { changed } = settleCardStages(card, { now: NOW, cfg: ON });
  const notices = demotionNotices(changed);
  assert.ok(notices.length >= 1, '掉层有提示');
  assert.equal(notices[0].id, 'x1');
  assert.equal(notices[0].to, 'staging', '长期掉出 → 提示从 long 到 staging');
  assert.ok('weight' in notices[0], '提示带当时 W');
  assert.ok(!('record' in notices[0]), '快照不含 record 引用');

  // 主动保留：量子层的记忆，keep +1 浮回感时
  const card2 = { records: [rec({ id: 'q1', weight: 0.5, stage: 'quantum', lastSeenAt: NOW - 10 * DAY })] };
  const r = keepMemoryRecord(card2, 'q1', { boost: 1, now: NOW });
  assert.equal(r.kept, true);
  assert.equal(r.from, 'quantum');
  assert.equal(card2.records[0].stage, 'staging', '量子层 keep 后浮回感时');
  assert.ok(card2.records[0].weight > 0.5, 'W +1');
  assert.equal(card2.records[0].keepCount, 1, 'keepCount 记账');
  assert.equal(card2.records[0].lastSeenAt, NOW, '沉默钟归零（主动想起=复习）');
  assert.equal(keepMemoryRecord(card2, 'nope', {}).kept, false);
  keepMemoryRecord(card2, 'q1', { boost: 99, now: NOW });
  assert.ok(card2.records[0].weight <= 10, '封顶 W_MAX=10');
});

test('盘点 + 主动遗忘：她能看到自己记得什么，也能放下', () => {
  const card = { records: [
    rec({ id: 'L1', gist: '主人的生日', weight: 1.9, stage: 'long', lastSeenAt: NOW - 2 * DAY, keepCount: 3 }),
    rec({ id: 'L2', gist: '上次一起玩的梗', weight: 1.7, stage: 'long', lastSeenAt: NOW - 5 * DAY }),
    rec({ id: 'S1', gist: '临时闲聊', weight: 1.0, stage: 'staging', lastSeenAt: NOW }),
  ] };
  const inv = stageInventory(card, { stage: 'long', now: NOW });
  assert.equal(inv.length, 2, '只列长期层');
  assert.equal(inv[0].id, 'L1', 'W 降序，最重要的排前');
  assert.equal(inv[0].gist, '主人的生日');
  assert.equal(inv[0].keepCount, 3, '盘点带 keep 次数');
  assert.ok('silenceDays' in inv[0], '盘点带沉默天数');

  // 放手 down（默认）：逐档降 + 压 W 到稳态区，下一跳不被推回
  const c1 = { records: [rec({ id: 'd1', weight: 1.9, stage: 'long', promotedAt: NOW - 30 * DAY })] };
  letGoMemoryRecord(c1, 'd1', { now: NOW });
  assert.equal(c1.records[0].stage, 'staging', '长期 → 降一档到感时');
  assert.ok(c1.records[0].weight <= 1.36, `W 压到 ${c1.records[0].weight}（掉出线以下）`);
  assert.equal(resolveStage(c1.records[0], { ageDays: 1 }).stage, 'staging', '下一跳不被推回长期');

  const c2 = { records: [rec({ id: 'g1', weight: 1.2, stage: 'staging', lastSeenAt: NOW - DAY })] };
  const r1 = letGoMemoryRecord(c2, 'g1', { now: NOW });
  assert.equal(r1.letGo, true);
  assert.equal(c2.records[0].stage, 'quantum', '感时 → 降一档到量子');
  assert.ok(c2.records[0].weight < 0.8 && c2.records[0].weight >= 0.4, `W 压到 ${c2.records[0].weight}（沉没线与归档线之间）`);
  assert.equal(c2.records[0].letGoCount, 1, '放手记账');
  assert.equal(resolveStage(c2.records[0], { ageDays: 1, now: NOW }).stage, 'quantum', '下一跳留量子稳态（不归档不浮起）');

  const c5 = { records: [rec({ id: 'q2', weight: 0.6, stage: 'quantum' })] };
  letGoMemoryRecord(c5, 'q2', { now: NOW });
  assert.equal(c5.records[0].stage, 'archive', '量子 → 降一档到归档（第四档）');

  // 放手 suppress：走压抑通道（还能被闯入召回）
  const c3 = { records: [rec({ id: 'g2', weight: 1.9, stage: 'long', eValenceNeg: 0.8, lastSeenAt: NOW - DAY })] };
  const r2 = letGoMemoryRecord(c3, 'g2', { mode: 'suppress', now: NOW });
  assert.equal(r2.note, 'suppressed');
  assert.equal(c3.records[0].forgetState, 'unconscious', '压抑：不去想但没真忘');

  // 放手 archive：彻底归档
  const c4 = { records: [rec({ id: 'g3', weight: 1.9, stage: 'long', lastSeenAt: NOW - DAY })] };
  const r3 = letGoMemoryRecord(c4, 'g3', { mode: 'archive', now: NOW });
  assert.equal(c4.records[0].stage, 'archive', '彻底归档');
  assert.equal(resolveStage(c4.records[0], { ageDays: 1 }).stage, 'archive', '归档不回头');

  assert.equal(letGoMemoryRecord(c4, 'nope').letGo, false);
});

test('场景指针：入库带 platform+conversationKey+sceneAt（浮起时按指针拉场景文件）', () => {
  const card = createEmptyCard(NOW);
  addMemoryRecord(card, { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '1', conversationKey: 'private:1', text: '指针测试' }, ON, NOW);
  const r = card.records[0];
  assert.ok(r.sceneAt > 0, '入库写 sceneAt（事件原始时刻）');
  assert.equal(r.conversationKey, 'private:1', '会话键随记');
  assert.equal(r.platform, 'qq', '平台随记');
  // 被想起刷新 lastSeenAt 不影响 sceneAt（指针永不变）
  r.lastSeenAt = NOW + 30 * DAY;
  assert.notEqual(r.sceneAt, r.lastSeenAt, 'sceneAt ≠ lastSeenAt，指针稳定');
});

test('pendingDemotions：挂起提议随时可查，按剩余天数升序（攒批唤醒接口）', () => {
  const card = { records: [
    rec({ id: 'p1', text: '最近想给主人做的手工', weight: 1.9, stage: 'long', lastSeenAt: NOW - 31 * DAY, promotedAt: NOW - 60 * DAY }),
    rec({ id: 'p2', text: '上次说的电影', weight: 0.7, stage: 'staging', lastSeenAt: NOW - DAY }),
  ] };
  refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW);
  const pend = pendingDemotions(card, { now: NOW });
  assert.equal(pend.length, 2, '两条挂起提议随时可查');
  // p1 是 long 档（7 天），p2 是 staging 档（3 天）——p2 剩余少排前
  assert.equal(pend[0].id, 'p2');
  assert.equal(pend[0].daysLeft, 3, 'staging 档 3 天');
  assert.equal(pend[1].id, 'p1');
  assert.equal(pend[1].daysLeft, 7, 'long 档 7 天');
  // [localpatch:stage-pending-since] 真实挂起时刻要带回去：攒批闸的「静满 2 小时」靠它，
  //   只给 daysLeft 的话，桥接反推不出时刻，一次重启就把静默清零。
  assert.equal(pend[0].pendingSince, NOW, 'staging 这条此刻挂起');
  assert.ok(pend[1].pendingSince > 0 && pend[1].pendingSince <= NOW, 'long 这条带真实挂起时刻');
  // 过 4 天：先跑结算（p2 的 staging 档 3 天超时落档），再查——查询本身不结算
  refreshMemoryStages(card, normalizeMemoryCardConfig(ON), NOW + 4 * DAY);
  const later = pendingDemotions(card, { now: NOW + 4 * DAY });
  assert.equal(later.length, 1, '超时的那条已被落档结算掉');
  assert.equal(later[0].id, 'p1');
  assert.equal(later[0].daysLeft, 3, 'p1 剩 3 天');
  // keep 清掉后查询为空
  keepMemoryRecord(card, 'p1', { now: NOW + 4 * DAY });
  assert.equal(pendingDemotions(card, { now: NOW + 4 * DAY }).length, 0, '表态后清空');
});

test('点火钉子：ISO 时间戳全链路 + 同批记录连续跳只许一批事件', () => {
  // 用 ISO 字符串时间戳构造（线上存储形态），走 refreshMemoryStages 六跳：
  // ① 挂起只发生一次；② 未超时绝不落档；③ 事件总数封顶；④ stage 全程稳定。
  const NOW2 = Date.now();
  const isoRec = (id, w) => ({
    id, text: `话头${id}`, weight: w, weight0: w, confidence: 0.9,
    stage: 'staging',
    lastSeenAt: new Date(NOW2 - 3 * DAY).toISOString(),  // ISO 字符串（存储形态）
    createdAt: new Date(NOW2 - 3 * DAY).toISOString(),
    eValencePos: 0.5, eValenceNeg: 0, eLabel: 'joy', eIntensity: 0.5,
  });
  const card = { records: [isoRec('a', 0.42), isoRec('b', 0.59), isoRec('c', 0.61), isoRec('d', 0.74), isoRec('e', 0.77)] };
  const cfg = normalizeMemoryCardConfig(ON);
  let events = 0;
  for (let hop = 1; hop <= 6; hop += 1) {
    const s = refreshMemoryStages(card, cfg, NOW2 + hop * 60_000);
    events += s.notices.length + s.promoted;
    for (const r of card.records) {
      assert.equal(r.stage, 'staging', `跳${hop} ${r.id}：挂起期间 stage 不动`);
      assert.ok(r.pendingDemotion, `跳${hop} ${r.id}：挂起保留`);
      assert.equal(r.pendingDemotion.from, 'staging');
      assert.equal(r.pendingDemotion.to, 'quantum');
    }
  }
  assert.equal(events, 5, `六跳总事件数 = 5（首跳挂起一批，之后零重复）——实际 ${events}`);
  // 超时三天后：一次性落档（一批 confirmed），之后归零
  const t3 = refreshMemoryStages(card, cfg, NOW2 + 3 * DAY + 60_000);
  assert.equal(t3.notices.length, 5, '超时一次性落档一批');
  assert.equal(t3.notices[0].kind, 'confirmed');
  for (const r of card.records) {
    assert.equal(r.stage, 'quantum', '落档生效');
    assert.ok(!r.pendingDemotion, '挂起清空');
    assert.ok(r.sunkAt > 0, '沉没时刻写入');
  }
  // 落档后再跳：ISO lastSeenAt 不触发浮起（沉默的旧记忆），stage 稳
  const after = refreshMemoryStages(card, cfg, NOW2 + 3 * DAY + 120_000);
  assert.equal(after.notices.length + after.promoted, 0, '落档后不再翻');
  for (const r of card.records) assert.equal(r.stage, 'quantum', '沉没稳定');
});

test('postponeDemotion：「再看看」延长窗口一次，上限 2 次（备用，未接线）', () => {
  const DAY_MS = 86_400_000;
  const card = { records: [rec({ id: 'pp', weight: 0.5, stage: 'staging', lastSeenAt: NOW - 5 * DAY, createdAt: NOW - 5 * DAY })] };
  const cfg = normalizeMemoryCardConfig(ON);
  refreshMemoryStages(card, cfg, NOW);
  assert.ok(card.records[0].pendingDemotion, '已挂起');
  // 第 1 次「再看看」：窗口 +3 天
  const r1 = postponeDemotion(card, 'pp', { days: 3, now: NOW + DAY });
  assert.equal(r1.postponed, true);
  // 原本第 4 天（staging 档 3 天超时）该落档——推迟后不落
  const t4 = refreshMemoryStages(card, cfg, NOW + 4 * DAY);
  assert.equal(t4.demoted, 0, '推迟后原超时点不落档');
  assert.ok(card.records[0].pendingDemotion, '仍在挂起');
  // 第 7 天（推迟后的超时点）落档
  const t7 = refreshMemoryStages(card, cfg, NOW + 7 * DAY + 60_000);
  assert.equal(t7.demoted, 1, '推迟后的超时点正常落档');
  // 没挂起 / 不存在：不炸
  assert.equal(postponeDemotion(card, 'pp').note, 'no-pending');
  assert.equal(postponeDemotion(card, 'nope').postponed, false);
  // 上限：重新挂起一条，连续推 3 次只成功 2 次
  const card2 = { records: [rec({ id: 'p3', weight: 0.5, stage: 'staging', lastSeenAt: NOW - 5 * DAY, createdAt: NOW - 5 * DAY })] };
  refreshMemoryStages(card2, cfg, NOW);
  assert.equal(postponeDemotion(card2, 'p3', { days: 3, now: NOW }).postponed, true, '第 1 次推');
  assert.equal(postponeDemotion(card2, 'p3', { days: 3, now: NOW }).postponed, true, '第 2 次推');
  const r3 = postponeDemotion(card2, 'p3', { days: 3, now: NOW });
  assert.equal(r3.postponed, false, '第 3 次不再推——总得表态或让超时落档');
  assert.equal(r3.note, 'limit-reached');
  assert.equal(card2.records[0].postponeCount, 2, '记账钳 2');
});

test('注入排序：分层优先于时间（她反馈「一分钟前和三周前挨着排」）', async () => {
  const mem = await import('../src/memory-card.js');
  // 同节内混排：量子层的新事 vs 长期层的旧事 —— 长期必须在前
  const card = mem.createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '1', conversationKey: 'private:1' };
  mem.addMemoryRecord(card, { ...base, text: '三周前的重要事' }, {}, NOW - 21 * DAY);
  mem.addMemoryRecord(card, { ...base, text: '一分钟前的小事' }, {}, NOW - 60_000);
  const [old, fresh] = card.records;
  old.weight = 3.2; old.stage = 'long'; old.clarity = 'clear';
  fresh.weight = 0.5; fresh.stage = 'quantum'; fresh.clarity = 'vivid';
  const out = mem.renderMemoryCard(card, { config: { enabled: true }, now: NOW, full: false });
  const iOld = out.indexOf('三周前的重要事');
  const iNew = out.indexOf('一分钟前的小事');
  assert.ok(iOld >= 0 && iNew >= 0, '两条都在注入块里');
  assert.ok(iOld < iNew, `长期层的旧事应排在量子层的新事前面（${iOld} < ${iNew}）`);
  // 同层内 W 高的在前：两条同时间戳（避免被分到不同节），只让 W 不同
  const card2 = mem.createEmptyCard(NOW);
  mem.addMemoryRecord(card2, { ...base, text: '低W的事' }, {}, NOW - 60_000);
  mem.addMemoryRecord(card2, { ...base, text: '高W的事' }, {}, NOW - 60_000);
  const [low, high] = card2.records;
  low.weight = 1.7; low.stage = 'long';
  high.weight = 2.6; high.stage = 'long';
  const out2 = mem.renderMemoryCard(card2, { config: { enabled: true }, now: NOW, full: false });
  const iLow = out2.indexOf('低W的事');
  const iHigh = out2.indexOf('高W的事');
  assert.ok(iLow >= 0 && iHigh >= 0);
  assert.ok(iHigh < iLow, `同层内 W 高的在前（${iHigh} < ${iLow}）`);
});

// ── [localpatch:stage-observability] T9 的数据源 ──
test('stageDigest：真机量级不误报；抖动与激进降档各自能触发', async () => {
  const m = await import('../src/memory-stage.js');
  const real = { enabled: true, promoted: 0, demoted: 2, proposed: 1, counts: { staging: 120, long: 88, quantum: 9, archive: 4 } };
  const d = m.stageDigest(real, { records: 2708 });
  assert.equal(d.over, false, '一天晋升 0、降 2 不该报抖动');
  assert.match(d.line, /promoted=0 demoted=2 proposed=1 records=2708/);
  assert.match(d.line, /staging=120 long=88/);
  // 抖动：晋升次数占记录数比例过高
  const jitter = m.stageDigest({ enabled: true, promoted: 400, demoted: 5, proposed: 0, counts: { staging: 1, long: 1, quantum: 0, archive: 0 } }, { records: 2708 });
  assert.equal(jitter.over, true);
  assert.ok(jitter.violations.some((v) => v.includes('像抖动')));
  // 激进降档
  const harsh = m.stageDigest({ enabled: true, promoted: 0, demoted: 900, proposed: 0, counts: {} }, { records: 2708 });
  assert.ok(harsh.violations.some((v) => v.includes('太激进')));
  // 关着时说清楚，而不是假装 0
  const off = m.stageDigest({ enabled: false, promoted: 0, demoted: 0, proposed: 0, counts: null });
  assert.match(off.line, /disabled/);
  assert.equal(off.over, false);
});

test('stageDigest：head 让「安静」和「推不动」分得开（2026-12-11 真机第二天）', async () => {
  const m = await import('../src/memory-stage.js');
  // 真机：promoted=0 demoted=0 一整天，staging 最高 W 只有 1.589，门槛 1.6。
  // 没有 head 时这行只能读成「很稳」；有 head 才看得出「差 0.011 就过线」。
  const quiet = { enabled: true, promoted: 0, demoted: 0, proposed: 0, counts: { staging: 1285, long: 80, quantum: 0, archive: 0 } };
  const d = m.stageDigest(quiet, { records: 1365, headW: 1.589 });
  assert.equal(d.over, false, '够不着门槛 + 没有升降 = 安静，不是违规');
  assert.match(d.line, /head=1\.59\/1\.6/, 'head 要和门槛一起显示，否则读者还得自己查阈值');
  // 真的过线却一条没晋升 → 晋升链路断了，必须报（默认带年龄：老记忆）
  const broken = m.stageDigest(quiet, { records: 1365, headW: 1.62, headAgeDays: 3 });
  assert.equal(broken.over, true);
  assert.ok(broken.violations.some((v) => v.includes('过线没晋升')));
  // [localpatch:t9-head-age] 2026-12-11 21:05 真机误报：head 是刚入库 1.7 小时的新记忆
  //   （w=1.88 全来自新鲜度权重），minAgeDays=0.5 本来就该拦。只比 W 会把它报成「链路断了」。
  const fresh = m.stageDigest(quiet, { records: 1365, headW: 1.88, headAgeDays: 0.07 });
  assert.equal(fresh.over, false, 'head 太新不算违规——规则在等它满 minAgeDays');
  assert.match(fresh.line, /headAge=0\.1d/, '年龄要打在行里，否则读者分不清 1.88 是「新」还是「卡住」');
  assert.match(fresh.line, /太新/);
  // 同一条 head 变老之后（越过 minAgeDays）就该报——年龄是唯一变量
  const aged = m.stageDigest(quiet, { records: 1365, headW: 1.88, headAgeDays: 0.6 });
  assert.equal(aged.over, true, '过了 minAgeDays 仍 promoted=0 → 这才是链路断');
  // 过线但确实晋升了 → 正常，不报
  const ok = m.stageDigest({ ...quiet, promoted: 3 }, { records: 1365, headW: 1.62, headAgeDays: 3 });
  assert.equal(ok.over, false);
  // 没喂年龄 ≠ 年龄 0：未知按老口径仍要报（否则老调用方被静音），且行里不假装知道年龄
  const unknownAge = m.stageDigest(quiet, { records: 1365, headW: 1.62 });
  assert.equal(unknownAge.over, true, '不知道多大 → 不能替它开脱');
  assert.doesNotMatch(unknownAge.line, /headAge=/, '没数据就别写 0.0d');
  // 没喂 head → 不加字段、不判（老调用方零成本）
  const legacy = m.stageDigest(quiet, { records: 1365 });
  assert.doesNotMatch(legacy.line, /head=/);
  assert.equal(legacy.over, false);
});

// ── [localpatch:t9-observability] 「返回值漏字段」这个坑 ──
// 2026-12-11 点火时抓到：core 的 maintainMemoryCard 明明返回了 stage（enabled:true），
// 插件壳 runMemoryCardMaintenance 的返回对象里**漏了** stage，于是计时器那侧
// stageDigest(undefined) 天天打「[stage] disabled（stage.enabled 不是 true）」——
// 看着像配置没开，实际是字段在传输层掉了。两个断言：① undefined 也要说 disabled（症状）；② 传输层必须带 stage。
test('stageDigest：传 undefined 与「返回对象漏 stage」都要能被抓住', async () => {
  const m = await import('../src/memory-stage.js');
  const undef = m.stageDigest(undefined, { records: 1331 });
  assert.match(undef.line, /disabled/, 'undefined 会被当成 disabled：所以漏字段看起来像没开');

  const src = fs.readFileSync(path.join(ROOT, 'plugins/coreecho/lib/memory-card.js'), 'utf8');
  const at = src.lastIndexOf('export function runMemoryCardMaintenance');
  assert.ok(at > 0, '找不到 runMemoryCardMaintenance');
  const body = src.slice(at, src.indexOf("\n}\n", at));
  assert.match(body, /stage:\s*result\.stage/, 'runMemoryCardMaintenance 的返回对象必须带 stage（否则 T9 永远零行）');
  assert.match(body, /stageNotices:\s*result\.stageNotices/, 'notices 也要带出去：认知块/掉层落盘靠它');
});

// 同一个坑的第二个实例（2026-12-12）：低信息闸的数出来了，映射手写漏字段 → 日志永远不响。
// 判据同 #178：core 有这个字段、插件壳的返回对象也必须显式带上，缺了不报错只沉默。
test('runMemoryCardMaintenance 的返回对象必须带 skippedLowInfo（否则「跳过无信息短句」永远不响）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'plugins/coreecho/lib/memory-card.js'), 'utf8');
  const at = src.lastIndexOf('export function runMemoryCardMaintenance');
  assert.ok(at > 0, '找不到 runMemoryCardMaintenance');
  const body = src.slice(at, src.indexOf("\n}\n", at));
  assert.match(body, /skippedLowInfo:\s*result\.skippedLowInfo/, '漏了它，插件里 result.skippedLowInfo > 0 永远为假');
});

// ── [localpatch:t9-ready] readyToRise：阈值调不调，等一周的数字 ──
test('countReadyToRise：够格=1（太新不算、差一点不算、低权重不算）', async () => {
  const m = await import('../src/memory-stage.js');
  const now = Date.now();
  const D = 86_400_000;
  const card = { records: [
    { id: 'a', text: '够格的旧记忆', weight: 1.8, stage: 'staging', createdAt: new Date(now - 5 * D).toISOString() },
    { id: 'b', text: 'W 够但太新', weight: 1.8, stage: 'staging', createdAt: new Date(now - 0.1 * D).toISOString() },
    { id: 'c', text: '差一点', weight: 1.45, stage: 'staging', createdAt: new Date(now - 5 * D).toISOString() },
    { id: 'd', text: '低权重', weight: 0.9, stage: 'staging', createdAt: new Date(now - 5 * D).toISOString() },
  ] };
  const r = m.countReadyToRise(card, { now });
  assert.equal(r.ready, 1, '只有 a 真够格（W≥1.6 且 age≥0.5d）');
  assert.equal(r.near, 2, '1.2+ 桶：c 与 b（太新的也在桶里）');
  // 年龄口径修正的回归钉子：effectiveAgeDays(rec, silenceAgeDays(rec, now))——
  // 第一版误传毫秒时间戳当 ageDays，「太新」永远判不出
  const tooFresh = m.countReadyToRise({ records: [card.records[1]] }, { now });
  assert.equal(tooFresh.ready, 0, '太新的一条不算 ready');
});

test('stageDigest 行里带 ready（趋势指标，不报违规）', async () => {
  const m = await import('../src/memory-stage.js');
  const out = m.stageDigest({ enabled: true, promoted: 0, demoted: 0, proposed: 0, counts: { staging: 4, long: 0 }, readyToRise: 2 }, { records: 4 });
  assert.match(out.line, /ready=2/);
  assert.equal(out.over, false, 'ready 是趋势指标不是报警');
});

// ── 接线钉子（2026-12-11，t9-ready-wire）────────────────────────────────
// 开发侧把 countReadyToRise 写好、也测好了，但**没人调用**：插件不喂，
// stageDigest 行里的 ready=N 就永远不会出现（#178：三层里最易丢的是中间那层）。
// 这条只钉「调用点存在」，不重复测口径（口径在上面和 core 的 33 条里）。
test('t9-ready 接线：插件真的把 ready 喂进 stageDigest', () => {
  const pluginSrc = fs.readFileSync(
    new URL('../plugins/coreecho/lib/memory-card.js', import.meta.url),
    'utf8',
  );
  const facadeSrc = fs.readFileSync(new URL('../core/index.js', import.meta.url), 'utf8');
  assert.ok(pluginSrc.includes('countReadyToRise'), '插件没 import countReadyToRise');
  assert.ok(pluginSrc.includes('readyToRise: readyCount.ready'), '插件没把 ready 喂给 stageDigest');
  assert.ok(facadeSrc.includes('countReadyToRise'), 'core/index.js 门面没导出 countReadyToRise');
});

test('[归属] 盘点与掉层提示都带 who：是我 / 是谁说的；没有就空串', () => {
  const card = { records: [
    rec({ id: 'a', gist: '一起吃饭', weight: 1.9, stage: 'long', lastSeenAt: NOW - 2 * DAY, speaker: '土豆' }),
    rec({ id: 'b', gist: '我自己的想法', weight: 1.8, stage: 'long', lastSeenAt: NOW - 3 * DAY, isSelf: true }),
  ] };
  const inv = stageInventory(card, { stage: 'long', now: NOW });
  const byId = new Map(inv.map((i) => [i.id, i.who]));
  assert.equal(byId.get('a'), '土豆', '别人的事带名字');
  assert.equal(byId.get('b'), '我', '自己的事标我');

  const changed = [
    { to: 'quantum', from: 'staging', kind: 'proposed', reason: 'sink', record: rec({ id: 'c', gist: '晚安', speaker: '土豆' }) },
    { to: 'quantum', from: 'staging', kind: 'proposed', reason: 'sink', record: rec({ id: 'd', gist: '随便一句' }) },
  ];
  const notices = demotionNotices(changed);
  assert.equal(notices.find((n) => n.id === 'c').who, '土豆', '掉层提示带说话人');
  assert.equal(notices.find((n) => n.id === 'd').who, '', '没有说话人就空串，不指名');
});
