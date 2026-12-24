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

export const MEMORY_STAGE_VERSION = 2; // v2：加量子层（感时在中间的枢纽结构）

// [localpatch:schema-lowinfo] 2026-12-11：低信息记录不进「一直记得」盘点（判据与入卡闸同口径，单一来源）
import { isLowInfoRecord } from './schema.js?rev=20261224-v51-correction-note-retry';

export const MEMORY_STAGES = Object.freeze(['staging', 'long', 'quantum', 'archive']);

export const DEFAULT_STAGE_CONFIG = Object.freeze({
  enabled: false,       // 行为变化（注入时标注「刚发生」），默认关，灰度开
  // [localpatch:stage-recalib] 2026-12-07 PC 端一年尺度仿真校准：真实卡 W 分布集中在 0–2.14
  //   （weight0≤2.0、峰值 2.14），旧阈值 7/5 是按手工模拟值定的，线上一年 0 次自然晋升、
  //   新记录当天全沉。阈值跟数据走：晋升线 1.6、沉没线 0.8（滞回 1.36）。
  longMinW: 1.6,        // 晋升门槛（对齐真实 W 分布头部）
  hysteresis: 0.85,     // 掉出长期门槛 = 1.6 × 0.85 = 1.36
  minAgeDays: 0.5,      // 入库半天内不晋升
  flashThreshold: 0.8,  // 入库时 I 或 A ≥ 此值 → 突发事件直通长期（一次性，见 promotedBy）
  promoteGraceDays: 7,  // 晋升适应期：N 天内不判 W 掉出（防 W 在掉出线附近抖动）
  longSilenceDays: 30,  // 长期层连续 N 天没被想起 → 退回感时层（永久记忆除外）
  silenceDecay: 0.8,    // 沉默降级同时轻压 W（×0.8）：降级即降权，堵死「掉出→W没变→再晋升」循环
  sinkW: 0.8,           // 感时层 W < 此值 → 沉入量子层（细节淡忘、语义保留）
  floatDays: 2.0,       // 量子层沉下去的记忆，N 天内被重新想起 → 浮回感时（细节恢复）
  quantumDecayFactor: 0.8, // 量子层衰减乘子（比感时慢——只剩语义，可衰的很少）
  archiveMaxW: 0.3,     // 量子层 W < 此值 → 归档（与 memory-tier 对齐，归档不删）
  stagingCeilMult: 2.0, // 感时层重放上限 = min(weight0 × 此值, longCeil)：睡眠巩固能把 W 爬过晋升线
  // [localpatch:stage-pending] 2026-12-08 用户拍板「降档让她参与」：掉档先挂起提议，
  // 表态（keep/letGo）或超时才落档。超时按 from 分档——各档挂起期贴各档时间常数。
  pendingTimeoutDays: 3,      // staging→quantum（感时尺度几天，沉下去也容易浮回）
  pendingTimeoutLongDays: 7, // long→staging（沉默线 30 天的 1/4，给顺口救回留窗口）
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
    promoteGraceDays: Math.max(0, num(raw.promoteGraceDays, d.promoteGraceDays)),
    longSilenceDays: Math.max(1, num(raw.longSilenceDays, d.longSilenceDays)),
    silenceDecay: Math.min(1, Math.max(0.1, num(raw.silenceDecay, d.silenceDecay))),
    sinkW: Math.max(0, Math.min(10, num(raw.sinkW, d.sinkW))),
    floatDays: Math.max(0.5, num(raw.floatDays, d.floatDays)),
    quantumDecayFactor: Math.min(1, Math.max(0.05, num(raw.quantumDecayFactor, d.quantumDecayFactor))),
    archiveMaxW: Math.max(0, Math.min(10, num(raw.archiveMaxW, d.archiveMaxW))),
    stagingCeilMult: Math.max(0.5, Math.min(10, num(raw.stagingCeilMult, d.stagingCeilMult))),
    pendingTimeoutDays: Math.max(0.5, num(raw.pendingTimeoutDays, d.pendingTimeoutDays)),
    pendingTimeoutLongDays: Math.max(0.5, num(raw.pendingTimeoutLongDays, d.pendingTimeoutLongDays)),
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

/** 沉寂年龄（天）：按 lastSeenAt 算，不按 weightAt（与 forget-v2 口径一致）。
 *  时间戳兼容两种形态：数值毫秒 / ISO 字符串（存储层写的是字符串，Number() 会 NaN 回落 now，
 *  导致每跳 age=0 量子层判「刚被想起」无限浮起——2026-12-07 模拟抓到的真实 bug）。 */
export function silenceAgeDays(record, now = Date.now()) {
  const raw = record?.lastSeenAt ?? record?.createdAt ?? record?.weightAt ?? now;
  const ref = tsOf(raw);
  if (!Number.isFinite(ref)) return 0; // 解析不出（防御）：当 0 天，不误判老
  return Math.max(0, (now - ref) / 86_400_000);
}

/** [localpatch:stage-ignition] 统一时间戳解析：数值毫秒 / ISO 字符串都吃，失败给 NaN。
 *  2026-12-08 stage 点火抖动的预防性加固——线上 lastSeenAt/pendingDemotion.at 是 ISO 或数值
 *  视写入方而定，Number(ISO)=NaN 的暗雷在浮起/超时判定里出现一次就够。 */
export function tsOf(raw) {
  if (raw === null || raw === undefined || raw === '') return NaN;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  const p = Date.parse(raw);
  return Number.isFinite(p) ? p : NaN;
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
 * 四层（2026-12-07 用户定稿）：记忆卡(long) ↔ 感时(staging，枢纽) ↔ 量子(quantum) ↔ 归档(archive)。
 * 感时记忆在中间——所有流动都经过它，不存在跳层：
 *   入口：入库一律 staging；I/A ≥ flashThreshold 的突发事件直接 long。
 *   staging → long    W ≥ longMinW(1.6) 且满 minAgeDays(0.5)
 *   long → staging    W < longMinW × hysteresis（1.36）或沉默 longSilenceDays(30)（permanent 除外）
 *   staging → quantum W < sinkW(0.8)：细节淡忘、语义保留（沉下去变模糊）
 *   quantum → staging 沉下去后 floatDays(2) 内被重新想起（lastSeenAt 新）→ 浮回感时
 *   quantum → archive W 继续衰减 < archiveMaxW(0.3)：彻底不进检索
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

  // 量子层：浮起（沉没之后又被想起 → 细节从场景文件回来）或继续衰到归档。
  //   [localpatch:stage-pending] 2026-12-08 浮起改 sunkAt 口径（PC 端提议）：「沉下去之后
  //   又被想起」（lastSeenAt > sunkAt）是语义正确的浮起判定，替代 floatDays + 刚放手豁免
  //   的组合（豁免是打补丁）。老数据/没写 sunkAt 的回退 floatDays 判定（向后兼容）。
  if (from === 'quantum') {
    const sunkAt = Number(record?.sunkAt) || 0;
    if (sunkAt > 0) {
      // [localpatch:stage-ignition] seenAt 用 tsOf（ISO 兼容）——Number(ISO)=NaN||0 歪打正着
      //   不浮，但那是巧合不是语义；显式解析后 ISO/数值都正确。
      const seenAt = tsOf(record?.lastSeenAt);
      if (Number.isFinite(seenAt) && seenAt > sunkAt) return settle(from, 'staging', 'refloated');
    } else {
      const letGoAt = Number(record?.letGoAt) || 0;
      const recentLetGo = letGoAt > 0 && (now ?? Date.now()) - letGoAt < c.floatDays * 86_400_000;
      if (!recentLetGo && age <= c.floatDays) return settle(from, 'staging', 'refloated');
    }
    if (w < c.archiveMaxW) return settle(from, 'archive', 'w<archiveMaxW');
    return { stage: 'quantum', reason: 'hold', changed: false, from };
  }

  // 快速入口：突发事件（I/A 高）直通长期，一生只走一次（promotedBy='flash' 防抖）——
  //   eIntensity 是永久字段，不设一次性就会「掉出→isFlash 又拉回」永远 ping-pong
  //   （PC 端一年仿真观测到 1.4 万次晋升抖动的根源之一）。
  if (from === 'staging' && isFlash(record, c) && record?.promotedBy !== 'flash') {
    return settle(from, 'long', 'flash');
  }

  // 感时层：先判沉没（W 低 → 模糊化），再判晋升
  if (from === 'staging') {
    if (w < c.sinkW) return settle(from, 'quantum', 'sink');
    if (w >= c.longMinW && age >= c.minAgeDays) return settle(from, 'long', 'w>=longMinW');
    return { stage: 'staging', reason: w >= c.longMinW ? 'too-fresh' : 'w<longMinW', changed: false, from };
  }

  // from === 'long'
  // 晋升适应期：刚晋升的记忆先站稳 N 天，W 掉出判定暂缓（防 W 在掉出线附近抖动；
  //   沉默 30 天线在适应期外，天然不冲突）。
  const promotedAt = Number(record?.promotedAt) || 0;
  if (promotedAt > 0 && (now ?? Date.now()) - promotedAt < c.promoteGraceDays * 86_400_000) {
    return { stage: 'long', reason: 'grace', changed: false, from };
  }
  // 出口①：W 跌破滞回线 → 回感时（不是直接归档，感时是枢纽）
  if (w < c.longMinW * c.hysteresis) return settle(from, 'staging', 'w<downW');
  // 出口②：连续 N 天没被想起。satiation 低（腻了）门槛缩短。
  //   沉默降级同时会轻压 W（refreshMemoryStages 的 silenceDecay）——只降 stage 不降 W
  //   会让规则下一跳又把它拉回来，形成掉出-晋升循环。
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
 * 睡眠重放上限：
 *   staging 卡 min(weight0 × stagingCeilMult(2), longCeil)——PC 端一年仿真发现 weight0≤2.0
 *   是死上限时 W 永远爬不过晋升线（峰值 2.14 全是回冲攒的）；乘 2 让睡眠巩固真正参与晋升
 *   （weight0=1.0 → 能爬到 2.0，跨过 longMinW=1.6）。
 *   long 卡 wMax×ceilRatio。
 *   quantum / archive 不重放：重放是「固化」，沉下去的模糊记忆不再固化——浮回感时才有资格。
 *   老数据无 weight0 时退回 wMax × replayCeilRatio（与旧行为一致）。
 */
export function replayCeilingFor(record, wMax = 10, cfg = DEFAULT_STAGE_CONFIG) {
  const c = normalizeStageConfig(cfg);
  const stage = stageOf(record);
  if (stage === 'long') return wMax * c.longCeilRatio;
  if (stage === 'quantum' || stage === 'archive') return 0;
  const w0 = num(record?.weight0, NaN);
  if (!Number.isFinite(w0)) return NaN;
  return Math.min(w0 * c.stagingCeilMult, wMax * c.longCeilRatio);
}

// [localpatch:stage-observability] T9 验收的数据源：分层结算的可观测一行（2026-12-10）
//
// 为什么要：T9 判据是「没有晋升→掉出→再晋升的抖动」，但 plugin.log 里
// 没有任何 promoted/demoted 记录 → 不是没抖动，是**看不见**。
// 口径：一天一行（维护器日级结算后打），平时采样、异常立刻打（同 prompt-budget 那套）。
export const STAGE_ALERT = Object.freeze({
  promoteMaxRatio: 0.1,   // 一天晋升次数 > 记录数的 10% → 像抖动
  demoteMaxRatio: 0.2,    // 一天降档 > 20% → 像规则太激进
});

/**
 * 把 refreshMemoryStages 的 stamp 变成一行摘要 + 违规项。
 * @param {{promoted, demoted, proposed, counts, enabled, skipped}} stamp
 * @param {{records:number}} [ctx] 卡里记录总数（算比例用）
 * @returns {{line, violations, over}}
 */
export function stageDigest(stamp, { records = 0, alert = STAGE_ALERT, headW = null, headAgeDays = null } = {}) {
  const st = stamp && typeof stamp === 'object' ? stamp : {};
  const cfg = { ...STAGE_ALERT, ...(alert && typeof alert === 'object' ? alert : {}) };
  const n = Math.max(0, Number(records) || 0);
  const promoted = Number(st.promoted) || 0;
  const demoted = Number(st.demoted) || 0;
  const proposed = Number(st.proposed) || 0;
  const violations = [];
  if (st.enabled !== true) {
    return { line: '[stage] disabled（stage.enabled 不是 true，分层没在跑）', violations: [], over: false };
  }
  if (n > 0 && promoted / n > Number(cfg.promoteMaxRatio)) {
    violations.push(`promoted ${promoted}/${n}>${(Number(cfg.promoteMaxRatio) * 100).toFixed(0)}%（像抖动）`);
  }
  if (n > 0 && demoted / n > Number(cfg.demoteMaxRatio)) {
    violations.push(`demoted ${demoted}/${n}>${(Number(cfg.demoteMaxRatio) * 100).toFixed(0)}%（规则可能太激进）`);
  }
  // [localpatch:t9-head] 2026-12-11 真机第二天：promoted/demoted 全 0 看着像「很稳」，
  //   也可能是「阈值永远够不着」——两种都没法从 present 的字段区分。补一个 head：
  //   staging 里最高的 W（距晋升门槛多远），一行就能分清「安静有理由」和「根本推不动」。
  //   而且这里必须配一条真违规：**head 已经过线却一条没晋升** = 晋升链路断了，不是稳。
  //   [localpatch:t9-head-age] 2026-12-11 21:05 真机误报修正：第一版只比 W，于是刚入库 1.7 小时
  //   的新记忆（w=1.88，新鲜度权重）立刻触发「过线没晋升」。晋升判据是 W **且** 满 minAgeDays，
  //   所以报警也必须带上年龄：head 太新 → 不是链路断，是规则在等它变老（打 headAge 标注，不报违规）。
  const head = Number(headW);
  // 「没传年龄」和「年龄=0」是两件事：Number(null)=0 会把未知当成刚入库，
  // 于是老调用方（只喂 W）反而被静音。显式判 null/undefined，未知就按老口径报警。
  const hasHeadAge = headAgeDays !== null && headAgeDays !== undefined && Number.isFinite(Number(headAgeDays));
  const headAge = hasHeadAge ? Number(headAgeDays) : NaN;
  const longMinW = Number(cfg.longMinW ?? DEFAULT_STAGE_CONFIG.longMinW);
  const minAgeDays = Number(cfg.minAgeDays ?? DEFAULT_STAGE_CONFIG.minAgeDays);
  const hasHead = Number.isFinite(head) && head > 0 && Number.isFinite(longMinW) && longMinW > 0;
  const headOver = hasHead && head >= longMinW;
  const headTooFresh = headOver && hasHeadAge && headAge < minAgeDays;
  if (headOver && promoted === 0 && !headTooFresh) {
    violations.push(`head ${head.toFixed(2)}≥${longMinW} 但 promoted=0（过线没晋升，像链路断了）`);
  }
  const c = st.counts && typeof st.counts === 'object' ? st.counts : {};
  const parts = [`promoted=${promoted}`, `demoted=${demoted}`, `proposed=${proposed}`];
  if (n > 0) parts.push(`records=${n}`);
  if (st.counts) parts.push(`staging=${c.staging ?? 0} long=${c.long ?? 0} quantum=${c.quantum ?? 0} archive=${c.archive ?? 0}`);
  // [localpatch:t9-ready] 趋势指标（不报违规）：真够格晋升的条数
  const ready = Number(st.readyToRise);
  if (Number.isFinite(ready)) parts.push(`ready=${ready}`);
  if (hasHead) {
    parts.push(`head=${head.toFixed(2)}/${longMinW}`);
    if (hasHeadAge) parts.push(`headAge=${headAge.toFixed(1)}d`);
    if (headTooFresh) parts.push(`(太新<${minAgeDays}d，还在等)`);
  }
  const over = violations.length > 0;
  return { line: `[stage] ${parts.join(' ')}${over ? ` ⚠ ${violations.join(', ')}` : ''}`, violations, over };
}

/**
 * 批量结算一张卡的 stage（纯计算，返回要写回的记录列表）。
 * @returns {{changed: Array<{record, from, to, reason}>, counts: {staging,long,archive}}}
 */
/**
 * [localpatch:t9-ready] 2026-12-11 拍板：阈值调不调，等一周的数字。
 *
 * PC 真机：staging 稳态压在 1.55~1.59，门槛 1.6 永远差 0.011——
 *   是参数校准问题（longMinW 1.6→1.5 会立刻放 124 条，其中可能混着
 *   低信息闸拦剩的存量垃圾；加回放有顶穿 W0=2.0 风险）。
 *   两个变化（低信息闸、分层刚开）都会动这个分布——现在调 = 拿旧分布
 *   校准新系统。所以加一个只读计数，一周后按走势拍板：
 *
 *   readyToRise 稳定 0~2   → 确实压死，届时降门槛
 *   readyToRise 缓慢上升   → 系统在自愈（什么都不用做）
 *   readyToRise 忽大忽小   → 稳态还在晃，继续等
 *
 * 纯读不写、不进 violations（它是趋势指标，不是报警）。
 */
export function countReadyToRise(card, { now = Date.now(), cfg } = {}) {
  const c = normalizeStageConfig(cfg);
  const list = card?.records || [];
  let ready = 0;
  let near = 0;   // 1.2~1.6 桶（差一点够格的）
  for (const rec of list) {
    if (!rec || stageOf(rec) !== 'staging') continue;
    const w = Math.max(0, Number(rec.weight) || 0);
    // 与 resolveStage 完全同口径：silenceAgeDays(record, now) 再套 satiation。
    // [2026-12-11 实测修正] 第一版写成 effectiveAgeDays(rec, now)——
    //   把毫秒时间戳当 ageDays 传进去，年龄恒为天文数字，「太新」永远判不出来。
    const age = effectiveAgeDays(rec, silenceAgeDays(rec, now), c);
    if (w >= c.longMinW && age >= c.minAgeDays) ready += 1;
    else if (w >= 1.2) near += 1;
  }
  return { ready, near, longMinW: c.longMinW, minAgeDays: c.minAgeDays };
}

export function settleCardStages(card, { now = Date.now(), cfg } = {}) {
  const changed = [];
  const counts = { staging: 0, long: 0, quantum: 0, archive: 0 };
  for (const record of card?.records || []) {
    const r = resolveStage(record, { now, cfg });
    counts[r.stage] += 1;
    if (r.changed) changed.push({ record, from: r.from, to: r.stage, reason: r.reason });
  }
  return { changed, counts };
}

/**
 * [localpatch:memory-stage-keep] 掉层提示快照：从 changed 提取轻量通知（不含 record 引用，
 * 防大对象进 maintain 返回值）。掉出那一刻一次性产生（stage 已变，下一跳就是 hold，天然不刷屏）。
 * 消费端：bridge 把它注入认知块「你注意到这些事正在变模糊」→ 她可以主动 keepMemoryRecord 保留。
 */
export function demotionNotices(changed, { maxChars = 40, maxItems = 8 } = {}) {
  const notices = [];
  for (const item of changed || []) {
    if (item.to === 'long' && item.kind !== 'confirmed') continue; // 晋升不是提示对象
    const rec = item.record ?? {};
    notices.push({
      // [localpatch:stage-pending] 双事件口径：proposed（挂起提议）/ confirmed（超时落档）。
      //   a8892a9 接的 stage-demotions.jsonl 消费端只需透传 kind，按 kind 分开统计。
      kind: item.kind ?? 'proposed',
      id: rec.id ?? null,
      gist: String(rec.gist ?? rec.text ?? '').trim().slice(0, maxChars),
      // [localpatch:stage-attribution] 同 stageInventory：归属另给，不进 gist。
      //   注意这是落盘字段——只有本次及以后新产生的提议带 who，老账本没有，读端要容忍空。
      who: String(rec.isSelf === true ? '我' : (rec.speaker || '')).trim(),
      from: item.from,
      to: item.to,
      reason: item.reason,
      weight: Math.round((num(rec.weight, 0)) * 100) / 100,
    });
    if (notices.length >= maxItems) break;
  }
  return notices;
}

/**
 * [localpatch:stage-pending] 当前挂起的降档提议清单：PC 端攒批唤醒（3–5 条问一次）的查询接口。
 * stamp.notices 只在变更那一跳有；挂起跨 tick 存在，攒批要随时能查「哪些在等她表态」。
 * 返回轻量快照：{ id, gist, from, to, at, daysLeft（超时剩余天数）}，按剩余天数升序（快超时的排前）。
 */
export function pendingDemotions(card, { maxItems = 8, now = Date.now(), cfg } = {}) {
  const c = normalizeStageConfig(cfg);
  const DAY_MS = 86_400_000;
  const out = [];
  for (const rec of card?.records || []) {
    const pend = rec?.pendingDemotion;
    if (!pend) continue;
    const timeoutDays = pend.from === 'long' ? c.pendingTimeoutLongDays : c.pendingTimeoutDays;
    const age = Math.max(0, (now - (Number(pend.at) || 0)) / DAY_MS);
    out.push({
      id: rec.id ?? null,
      gist: String(rec.gist ?? rec.text ?? '').trim().slice(0, 40),
      from: pend.from,
      to: pend.to,
      at: Number(pend.at) || 0,
      // [localpatch:stage-pending-since] 「第一次挂起」的真实时刻。攒批闸的「静满 2 小时」
      //   要的就是它：以前只有 daysLeft，桥接反推出来的 pendingSince 是个很小的数，
      //   用不上，seenAt 只能在刷新时重记——一次重启就把「静了多久」清零。
      pendingSince: Number(pend.at) || 0,
      reason: pend.reason,
      daysLeft: Math.round(Math.max(0, timeoutDays - age) * 10) / 10,
    });
    if (out.length >= maxItems) break;
  }
  out.sort((a, b) => a.daysLeft - b.daysLeft);
  return out;
}

/**
 * [localpatch:memory-stage-inventory] 记忆盘点（她主动回想时看到的清单，2026-12-07 补「读」侧）：
 * 按层列出记忆摘要——「我记得哪些事」。轻量快照（id / 摘要 / W / 上次想起 / keep 次数），
 * 不含 record 引用。排序：W 降序（先看到最重要的事实）。
 * bridge 消费：她主动回想 / 终端记忆流渲染 / 认知块「你一直记得的事」。
 */
export function stageInventory(card, { stage = 'long', maxItems = 20, maxChars = 40, now = Date.now() } = {}) {
  const items = [];
  const list = card?.records || [];
  for (const rec of list) {
    if (stageOf(rec) !== stage) continue;
    // [2026-12-11 实机]「一直记得」里出现 nihao／你还记得我是谁不——低信息不该占这个位
    if (isLowInfoRecord(rec)) continue;
    items.push({
      id: rec.id ?? null,
      gist: String(rec.gist ?? rec.text ?? '').trim().slice(0, maxChars),
      // [localpatch:stage-attribution] 「一直记得」也要能回答是谁的事（2026-12-12）。
      //   与 core/mind-model.js recalledRefs 同一口径：isSelf→我，否则取 speaker；
      //   拿不到就空串，渲染侧不指名。不拼进 gist——gist 会被 slice 截，名字在头部先被切掉。
      who: String(rec.isSelf === true ? '我' : (rec.speaker || '')).trim(),
      weight: Math.round(num(rec.weight, 0) * 100) / 100,
      silenceDays: Math.round(silenceAgeDays(rec, now) * 10) / 10,
      keepCount: Math.max(0, Math.floor(Number(rec.keepCount) || 0)),
    });
    if (items.length >= maxItems) break;
  }
  items.sort((a, b) => b.weight - a.weight);
  return items;
}

/**
 * [localpatch:stage-postpone] 「再看看」= 延长一次表态窗口（2026-12-08 备用，未接线）：
 * 挂起的降档提议把 at 往后推 days 天——她想再想想就给时间，但 postponeCount 钳上限 2 次，
 * 第三次「再看看」不再推（总得表态或让超时落档）。真机攒批问话的回复分布里
 * 「再看看」高频出现时再接线（bridge handleReply → 此函数）。
 */
export function postponeLimitOf(cfg) {
  return 2;
}
