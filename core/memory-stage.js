// [localpatch:memory-stage] 记忆分层状态机：感时(staging) → 长期(long) → 归档(archive)。
//
// 设计（2026-12-07 用户拍板）：
//   · 不拆存储池。记录都在 card.records 里，stage 是记录上的一个字段，由 W 和时间线决定升降。
//   · 晋升门槛 W ≥ longMinW(7/10)，降级门槛 W < longMinW × hysteresis(0.85 = 6)——滞回防抖，
//     避免一条 W 在 7 附近抖动的记忆反复升降。
//   · 入库半天内(minAgeDays)不晋升：刚进来的事再重要也先在感时层放一放。
//   · 新颖度进时间线：effectiveAge = ageDays × (2 − satiationScale)。
//     satiation ∈ [0,1]，1 = 刚见（算原年龄），0 = 早就腻了（算 2 倍年龄）。
//     一条常被想起的老事 satiation 低 → 算老 → 更快掉出长期。这是 satiation 的第二个作用点
//     （第一个是检索打折 retrievalScore），不冲突。
//   · 睡眠重放上限由 stage 决定（见 ceilingFor）：staging 卡 weight0（固有重要度，到了就停），
//     long 卡 wMax × ceilRatio(9.7)——晋升后能靠日积月累的重放慢慢爬，但每夜仍只 +1%。
//     不动 weight0：它保持「入库固有重要度」的语义，晋升/降级不用来回改它。
//
// 纯函数、零 IO：输入记录快照，输出 { stage, reason, changed }，调用方负责写回。

export const MEMORY_STAGE_VERSION = 1;

export const MEMORY_STAGES = Object.freeze(['staging', 'long', 'archive']);

export const DEFAULT_STAGE_CONFIG = Object.freeze({
  enabled: false,       // 行为变化（注入时标注「刚发生」），默认关，灰度开
  longMinW: 7.0,        // 晋升门槛（W 满 10）
  hysteresis: 0.85,     // 降级门槛 = longMinW × 0.85 = 5.95
  minAgeDays: 0.5,      // 入库半天内不晋升
  flashThreshold: 0.8,  // 入库时 I 或 A ≥ 此值 → 突发事件，直接 long（不等半天）
  longSilenceDays: 30,  // 长期层连续 N 天没被想起 → 退回感时层（永久记忆除外）
  archiveMaxW: 0.3,     // 感时层 W < 此值 → 归档（与 memory-tier.archiveMaxW 对齐）
  satiationInTimeline: true, // 新颖度进时间线：satiation 低（腻了）→ 出口②的天数缩短
  longCeilRatio: 0.97,  // 长期层重放上限 = wMax × 0.97
});

const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);

export function normalizeStageConfig(input) {
  const d = DEFAULT_STAGE_CONFIG;
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  return {
    enabled: raw.enabled === true,
    longMinW: Math.max(0, Math.min(10, num(raw.longMinW, d.longMinW))),
    hysteresis: Math.min(1, Math.max(0.5, num(raw.hysteresis, d.hysteresis))),
    minAgeDays: Math.max(0, num(raw.minAgeDays, d.minAgeDays)),
    flashThreshold: Math.min(1, Math.max(0, num(raw.flashThreshold, d.flashThreshold))),
    longSilenceDays: Math.max(1, num(raw.longSilenceDays, d.longSilenceDays)),
    archiveMaxW: Math.max(0, Math.min(10, num(raw.archiveMaxW, d.archiveMaxW))),
    satiationInTimeline: raw.satiationInTimeline !== false,
    longCeilRatio: Math.min(1, Math.max(0.5, num(raw.longCeilRatio, d.longCeilRatio))),
  };
}

/** 记录当前 stage；老数据没有字段 → 按已有规则推断（permanent/高 W 算 long，否则 staging）。 */
export function stageOf(record) {
  const s = String(record?.stage ?? '').trim();
  if (MEMORY_STAGES.includes(s)) return s;
  // 老数据兜底：W ≥ longMinW 的视为 long（不让存量记录一夜之间全部「降级」）
  return num(record?.weight, 0) >= DEFAULT_STAGE_CONFIG.longMinW ? 'long' : 'staging';
}

/** 沉寂年龄（天）：按 lastSeenAt 算，不按 weightAt（与 forget-v2 口径一致）。 */
export function silenceAgeDays(record, now = Date.now()) {
  const ref = num(record?.lastSeenAt, num(record?.createdAt, num(record?.weightAt, now)));
  return Math.max(0, (now - ref) / 86_400_000);
}

/** 新颖度进时间线：effectiveAge = ageDays × (2 − satiationScale)。 */
export function effectiveAgeDays(record, ageDays, cfg = DEFAULT_STAGE_CONFIG) {
  const c = normalizeStageConfig(cfg);
  const base = Math.max(0, num(ageDays, 0));
  if (!c.satiationInTimeline) return base;
  const sat = Math.min(1, Math.max(0, num(record?.satiationScale, 1)));
  return base * (2 - sat);
}

/**
 * 出口②的实际沉默天数门槛：satiation 低的（腻了、早就不新鲜）门槛缩短。
 * silenceLimit = longSilenceDays × satiationScale   → sat=1 满 30 天，sat=0.3 只要 9 天。
 * 这样「新颖度进时间线」有了真实作用点：不新鲜的长期记忆更容易被清出去。
 */
export function silenceLimitDays(record, cfg = DEFAULT_STAGE_CONFIG) {
  const c = normalizeStageConfig(cfg);
  if (!c.satiationInTimeline) return c.longSilenceDays;
  const sat = Math.min(1, Math.max(0, num(record?.satiationScale, 1)));
  return Math.max(1, c.longSilenceDays * sat);
}

/**
 * 算一条记录应处的 stage（不写回）。
 *
 * 长期层必须有足够大的出口，否则只进不出、一年后几千条，注入和维护成本失控（2026-12-07 用户拍板）。
 * 三个出口：
 *   ① W < longMinW×hysteresis（5.95）        → staging
 *   ② 连续 longSilenceDays(30) 天没被想起     → staging（不管 W 多高；permanent 除外）
 *   ③ staging 且 W < archiveMaxW(0.3)         → archive（与 memory-tier 的 archive 口径对齐，归档不删）
 * 一个快速入口：flashThreshold——入库时 I 或 A ≥ 0.8 的突发事件直接 long，不等半天。
 *
 * @returns {{stage: string, reason: string, changed: boolean, from: string}}
 */
export function resolveStage(record, { ageDays, now, cfg } = {}) {
  const c = normalizeStageConfig(cfg);
  const from = stageOf(record);
  const w = num(record?.weight, 0);
  const age = ageDays ?? silenceAgeDays(record, now);

  // 归档层不回头（归档是终点，由容量淘汰管）
  if (from === 'archive') return { stage: 'archive', reason: 'archived', changed: false, from };

  // 永久记忆（pinned/anchor/flashbulb/重要度高）恒 long，不走「没人想起」出口
  if (isPermanent(record)) return settle(from, 'long', 'permanent');

  // 出口③：感时层低 W → 归档（不删，但不进默认检索）
  if (from === 'staging' && w < c.archiveMaxW) return settle(from, 'archive', 'w<archiveMaxW');

  // 快速入口：突发事件（I/A 高）不等半天
  if (from === 'staging' && isFlash(record, c)) return settle(from, 'long', 'flash');

  const downW = c.longMinW * c.hysteresis;
  if (from === 'staging') {
    if (w >= c.longMinW && age >= c.minAgeDays) return settle(from, 'long', 'w>=longMinW');
    return { stage: 'staging', reason: w >= c.longMinW ? 'too-fresh' : 'w<longMinW', changed: false, from };
  }
  // from === 'long'
  // 出口①：W 跌破滞回线
  if (w < downW) return settle(from, 'staging', 'w<downW');
  // 出口②：连续 N 天没被想起。按 lastSeenAt 算（与 forget-v2 口径一致），不管 W 多高。
  // satiation 低（腻了）的记录门槛缩短（见 silenceLimitDays）。
  if (age >= silenceLimitDays(record, c)) return settle(from, 'staging', 'silence');
  return { stage: 'long', reason: 'hold', changed: false, from };
}

function settle(from, to, reason) {
  return { stage: to, reason, changed: from !== to, from };
}

function isFlash(record, cfg) {
  const c = normalizeStageConfig(cfg);
  const I = num(record?.eIntensity, 0);
  const A = num(record?.eArousal, 0);
  return I >= c.flashThreshold || A >= c.flashThreshold;
}

function isPermanent(record) {
  if (!record) return false;
  if (record.pinned === true || record.anchor === true || record.flashbulb === true) return true;
  return num(record.importance, 0) >= 85;
}

/**
 * 睡眠重放上限：staging 卡 weight0（固有重要度），long 卡 wMax×ceilRatio。
 * 老数据无 weight0 时退回 wMax × replayCeilRatio（与旧行为一致）。
 */
export function replayCeilingFor(record, wMax = 10, cfg = DEFAULT_STAGE_CONFIG) {
  const c = normalizeStageConfig(cfg);
  const stage = stageOf(record);
  if (stage === 'long') return wMax * c.longCeilRatio;
  const w0 = num(record?.weight0, NaN);
  return Number.isFinite(w0) ? Math.min(w0, wMax) : NaN;
}

/**
 * 批量结算一张卡的 stage（纯计算，返回要写回的记录列表）。
 * @returns {{changed: Array<{record, from, to, reason}>, counts: {staging,long,archive}}}
 */
export function settleCardStages(card, { now = Date.now(), cfg } = {}) {
  const changed = [];
  const counts = { staging: 0, long: 0, archive: 0 };
  for (const record of card?.records || []) {
    const r = resolveStage(record, { now, cfg });
    counts[r.stage] += 1;
    if (r.changed) changed.push({ record, from: r.from, to: r.stage, reason: r.reason });
  }
  return { changed, counts };
}
