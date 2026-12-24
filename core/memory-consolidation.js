/**
 * memory-consolidation.js —— §27 三机制：效价翻转 / 闪光灯 / 睡眠巩固
 *
 * 来源：情绪加权记忆系统设计定稿 v18 §27（py 源码 encode_with_update:1140 /
 *      encode_flashbulb:1159 / sleep_consolidate:1170），用户 2026-11-21 m01618 定调：
 *      三个都是核心机制，不是探索层——
 *        · 效价翻转：防「喜欢/讨厌」同 target 矛盾副本，挂记忆卡 ingest；
 *        · 闪光灯：「每个信息权重不一样」的落地，高惊讶+高情绪 → 加固 W、满置信、带情景快照、慢衰减；
 *        · 睡眠巩固：不是衰减配角，是「core 判断要不要休眠 + 活跃度控制」+ 离线重放巩固。
 *
 * [localpatch:memory-consolidation] 边界（与项目现状的关系）：
 *   1. 本模块是**纯函数、零 IO、零写文件**。它只算「该不该合并 / 该不该打闪光灯标记 /
 *      重放后每条记录的新值」，返回决策与新记录快照；真正写 memory-card.json 由宿主
 *      （plugins/coreecho/lib/memory-card.js）在 ingest / 维护期执行。理由同 forgetting-curve：
 *      避免双头写同一字段，也避开 ?rev=20261117-inboxids 双实例坑。
 *   2. 字段用记忆卡现有命名：weight / confidence / emotional(eValencePos/eValenceNeg/eArousal/eIntensity)
 *      / eLabel / versions / flashbulb / snapshot。W_MAX 复用 forgetting-curve.js 的导出（同刻度 10）。
 *   3. 三条不变式（v18 §一）：进 W 的量非负；效价符号只在检索/抑制/决策通路；删除前必经淡化池。
 *      本模块只动 W/confidence/情绪强度（衰减/boost），不引入负 W。
 *   4. 全部默认关（enabled:false），零接线——先备能力，接 ingest / 维护期是后续会话的事。
 */

import { W_MAX, DEFAULT_FORGETTING_CONFIG } from './forgetting-curve.js?rev=20261224-v51-correction-note-retry';
// [localpatch:memory-stage] 重放上限由 stage 决定（staging 卡 weight0 / long 卡 9.7）。
import { stageOf, DEFAULT_STAGE_CONFIG } from './memory-stage.js?rev=20261224-v51-correction-note-retry';
import { supersededMemoryIds } from './correction-state.js?rev=20261224-v51-correction-note-retry';

export const CONSOLIDATION_VERSION = 1;

/** v18 参数默认值（py 源码 :437-519），键名沿用大纲常量。 */
export const DEFAULT_CONSOLIDATION_CONFIG = Object.freeze({
  enabled: false,
  // §27a 效价翻转
  conflictTheta: 0.3,   // CONFLICT_THETA：新旧效价绝对值都要 > 这个才判冲突
  updateBoost: 0.5,     // UPDATE_BOOST：翻转更新时 W 的加成
  confBoost: 0.05,      // CONF_BOOST：成功更新/重放的置信度加成
  confMax: 1.0,         // CONF_MAX
  // §27b 闪光灯
  flashSurprise: 0.7,   // FLASH_SURPRISE：惊讶度阈值
  flashI: 0.5,          // FLASH_I：强度阈值
  flashBoost: 1.5,      // FLASH_BOOST：闪光灯 W 加成
  /**
   * [spec-sync-2026-12-01] FLASH_DECAY_FACTOR 0.3 → 0.5，与 forgetting-curve 同源同值。
   * 设计稿 v33「正性记忆保护」：闪光灯不再近乎永生（0.3 会把闪光灯半衰拉到普通记忆的
   * 3.3 倍，一年尺度上等于永久）。两处若不一致，同一条记录在「日常衰减」与「睡眠衰减」
   * 两条路径上会得到不同的 λ，那是双头写。
   */
  flashDecayFactor: 0.5,// FLASH_DECAY_FACTOR：衰减乘子（越<1 越牢，交给 forgetting-curve 用）
  // §27c 睡眠巩固
  replayTheta: 1.0,     // REPLAY_THETA：W ≥ 此值参与离线重放
  // [localpatch:sleep-w0-ceiling] v50 死上限=W0：boost ∝W（REPLAY_BOOST·W）而非常数 +0.3。
  //   REPLAY_BOOST 由 0.3 校准回 0.01（设计稿 v26 2D 扫描 sed=0.002 / RB=0.01），
  //   封顶改为编码时的固有重要度 weight0（见 sleepConsolidate），不再靠 replayCeilRatio 顶格限流。
  replayBoost: 0.01,    // REPLAY_BOOST：重放 W 加成（∝W 系数）
  /**
   * [localpatch:sleep-replay-topn] 每晚最多重放几条（0 = 不限）。
   *
   * 为什么需要这个上限：py 的 sleep_consolidate 是**演示里手动调一次**，所以
   * `W += REPLAY_BOOST`（+0.3）看不出问题。接成真实系统后它是**每天跑一次**的：
   * 实测线上卡 W ≥ REPLAY_THETA 的有 295/2000 条，若每晚全部 +0.3，而遗忘一天只
   * 衰 −2%（λ0=0.02），不到 30 天整张卡就被顶到 W_MAX＝10——权重排序彻底拉平，
   * 「谁更重要」这个信息就没了。人的睡眠重放本来也是**挑一部分**（近期/重要的），
   * 不是把全部记忆重放一遍。
   *
   * 口径：按 W 从高到低取前 replayTopN 条重放；够阈值但没被挑中的，照常按 λ 衰减
   * （即「未重放者继续衰减」，不改变 py 的单条公式）。
   * 另外已经贴到 W_MAX 附近（≥ wMax×replayCeilRatio）的不再参与重放——它们已经够牢了，
   * 再强化只是把名额浪费在顶格的那几条上（实测线上卡 120 夜后仍会有 24 条并列 10.00）。
   */
  replayTopN: 24,       // 每夜重放上限（条）
  replayCeilRatio: 0.97, // 已到 wMax 的这个比例就不再重放（0.97×10 = 9.7）
  /**
   * [spec-sync-2026-12-01] SLEEP_EMO_DECAY 0.05 → 0.002（设计稿 v30「每晚校准」原文：
   * 「SLEEP_EMO_DECAY 0.05→0.002（情绪 365 晚不剥光）」）。
   *
   * 本文件此前停在 v26 的 0.05（当时理由：0.3 太狠 → 5%），但 v30 又往下压了两档。
   * 0.05 每晚剥 5%，365 晚后残留 0.05^? —— 实际 (1-0.05)^365 ≈ 7e-9，情绪一年被剥光，
   * 与「情绪淡化交给 λ(label)、不走睡眠暴力剥离」的语义相反。0.002 一年残留 0.48，
   * 情绪记忆一年后还留一半强度。Python 侧现值同为 0.002。
   */
  sleepEmoDecay: 0.002, // SLEEP_EMO_DECAY：情绪剥离比例（V/A/I 都乘 1-d）
  /**
   * [localpatch:no-sleep-weight-decay] 2026-12-06：睡眠巩固不再衰减 weight（修 double-count）。
   * 之前的「白天 0.01 + 夜里 0.01」两写点叠加成 2%/天，半衰 69→23 天。现在 weight 衰减
   * 唯一归 forgetting-curve（λ0=0.01）；本字段保留仅为配置向后兼容，sleepConsolidate 已不读它。
   */
  lambda0: DEFAULT_FORGETTING_CONFIG.lambda0, // LAMBDA0：已弃用（睡眠不再衰减 weight），保留兼容
  wMax: W_MAX,
  // 休眠判断（活跃度控制，core 要不要睡一觉）
  idleMsForSleep: 30 * 60 * 1000, // 空闲 30 分钟可进入睡眠巩固
  minRecordsForSleep: 1,          // 至少这么多条记录才值得跑一轮
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, fb, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, lo, hi) : fb;
};
const round = (v) => Math.round(clamp(v, 0, W_MAX) * 10000) / 10000;

/** 归一化配置（默认关；所有阈值收口到合理区间，防配置写坏）。 */
export function normalizeConsolidationConfig(input) {
  const d = DEFAULT_CONSOLIDATION_CONFIG;
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return Object.freeze({
    enabled: raw.enabled === true,
    conflictTheta: num(raw.conflictTheta, d.conflictTheta, 0, 1),
    updateBoost: num(raw.updateBoost, d.updateBoost, 0, 5),
    confBoost: num(raw.confBoost, d.confBoost, 0, 1),
    confMax: 1.0,
    flashSurprise: num(raw.flashSurprise, d.flashSurprise, 0, 1),
    flashI: num(raw.flashI, d.flashI, 0, 1),
    flashBoost: num(raw.flashBoost, d.flashBoost, 0, 5),
    flashDecayFactor: num(raw.flashDecayFactor, d.flashDecayFactor, 0.05, 1),
    replayTheta: num(raw.replayTheta, d.replayTheta, 0, W_MAX),
    replayBoost: num(raw.replayBoost, d.replayBoost, 0, 5),
    replayTopN: Math.max(0, Math.floor(num(raw.replayTopN, d.replayTopN, 0, 10000))),
    replayCeilRatio: num(raw.replayCeilRatio, d.replayCeilRatio, 0, 1),
    sleepEmoDecay: num(raw.sleepEmoDecay, d.sleepEmoDecay, 0, 1),
    lambda0: num(raw.lambda0, d.lambda0, 0, 0.2),
    wMax: W_MAX,
    idleMsForSleep: num(raw.idleMsForSleep, d.idleMsForSleep, 60 * 1000, 24 * 3600 * 1000),
    minRecordsForSleep: Math.max(0, Math.floor(num(raw.minRecordsForSleep, d.minRecordsForSleep, 0, 1e6))),
  });
}

/** 从记忆卡记录取有符号效价 V = Vpos − Vneg（兼容长名 eValencePos/eValenceNeg）。 */
function valenceOf(rec) {
  const pos = num(rec?.eValencePos ?? rec?.Vpos ?? 0, 0, 0, 1);
  const neg = num(rec?.eValenceNeg ?? rec?.Vneg ?? 0, 0, 0, 1);
  return pos - neg;
}

/**
 * §27a 效价翻转合并（encode_with_update）。
 * 输入：incoming 新记忆（需有 target 字段），existing 已有记录数组，config。
 * 返回：Object.freeze({ action:'update'|'add', targetId, record, reason })——
 *   · update：找到同 target 且新旧效价符号相反、绝对值都过阈值的旧记录，返回**合并后的新记录副本**
 *     （gist/效价/A/I/label 用新的，W+updateBoost，confidence+confBoost，versions 追加一条，
 *      id/at 保留旧记录的——是"更新"不是"新建"）；宿主持 targetId 覆盖它。
 *   · add：没有可合并的，返回 action:'add'，record = incoming 原样（不复制、不改）。
 * 纯函数：不修改 incoming / existing / existing 里的任何元素；incoming 不必是完整记忆卡记录。
 */
export function resolveByTarget(incoming, existing = [], config = DEFAULT_CONSOLIDATION_CONFIG) {
  const cfg = config?.enabled === undefined ? normalizeConsolidationConfig(config) : config;
  const target = incoming?.target;
  const newV = valenceOf(incoming);
  const list = Array.isArray(existing) ? existing : [];
  if (target != null && target !== '' && list.length) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
       const old = list[i];
       if (!old || old.target !== target) continue;
       const id = String(old.id ?? '').trim();
       if (!id) continue;
       const superseded = list.some((item) => id && item?.source === 'correction' && String(item?.corrects ?? '').trim() === id);
      if (superseded || Number(old.correctedAt) > 0 || (Array.isArray(old.corrections) && old.corrections.length > 0)) continue;
      const oldV = valenceOf(old);
      // 符号相反（乘积<0）且两边强度都过阈值 → 冲突更新
      if (oldV * newV < 0 && Math.abs(oldV) > cfg.conflictTheta && Math.abs(newV) > cfg.conflictTheta) {
        const oldVersions = Array.isArray(old.versions) ? old.versions : [];
        const version = Object.freeze({
          at: incoming.at ?? new Date().toISOString(),
          Vpos: num(incoming.eValencePos ?? incoming.Vpos, 0, 0, 1),
          Vneg: num(incoming.eValenceNeg ?? incoming.Vneg, 0, 0, 1),
          A: num(incoming.eArousal ?? incoming.A, 0, 0, 1),
          I: num(incoming.eIntensity ?? incoming.I, 0, 0, 1),
          label: typeof incoming.eLabel === 'string' ? incoming.eLabel : (incoming.label ?? '中性'),
          why: 'update',
        });
        const merged = Object.freeze({
          ...old,
          text: typeof incoming.text === 'string' ? incoming.text.slice(0, 4000) : old.text,
          gist: typeof incoming.gist === 'string' ? incoming.gist.slice(0, 1200) : old.gist,
          eValencePos: version.Vpos, eValenceNeg: version.Vneg,
          eArousal: version.A, eIntensity: version.I,
          eLabel: version.label,
          weight: round(num(old.weight, 0, 0, W_MAX) + cfg.updateBoost),
          confidence: Math.min(1, Math.round((num(old.confidence, 0, 0, 1) + cfg.confBoost) * 10000) / 10000),
          versions: Object.freeze([...oldVersions, version]),
          updatedBy: 'conflict-update',
        });
        return Object.freeze({ action: 'update', targetId: old.id ?? null, record: merged, reason: 'valence-flip' });
      }
    }
  }
  return Object.freeze({ action: 'add', targetId: null, record: incoming, reason: 'no-conflict' });
}

/**
 * §27b 闪光灯标记（encode_flashbulb）。
 * 输入：一条记忆卡记录（或任意带 eIntensity 的对象）+ surprise（0~1）+ config。
 * 满足 surprise > flashSurprise 且 I > flashI → 返回**新记录副本**（不动入参）：
 *   flashbulb:true / snapshot（当时的情境 ctx，若传）/ weight+flashBoost / confidence=1 /
 *   flashDecayFactor（供 forgetting-curve 衰减时乘）。
 * 不满足 → 返回原记录（同一引用）。
 */
export function applyFlashbulb(record, surprise, ctx = {}, config = DEFAULT_CONSOLIDATION_CONFIG) {
  const cfg = config?.enabled === undefined ? normalizeConsolidationConfig(config) : config;
  const s = num(surprise, 0, 0, 1);
  const I = num(record?.eIntensity ?? record?.I, 0, 0, 1);
  if (!(s > cfg.flashSurprise && I > cfg.flashI)) return record;
  const snap = ctx && typeof ctx === 'object' && !Array.isArray(ctx) ? ctx : {};
  return Object.freeze({
    ...record,
    flashbulb: true,
    snapshot: Object.freeze({ ...snap }),
    weight: round(num(record?.weight, 0, 0, W_MAX) + cfg.flashBoost),
    confidence: 1.0,
    flashDecayFactor: cfg.flashDecayFactor,
  });
}

/**
 * 闪光灯记忆的衰减乘子（给 forgetting-curve 的 λ 乘）：闪光灯记录更牢。
 * 没有 flashbulb 标记返回 1（不改变正常衰减）。
 */
export function flashbulbDecayFactor(record, config = DEFAULT_CONSOLIDATION_CONFIG) {
  const cfg = config?.enabled === undefined ? normalizeConsolidationConfig(config) : config;
  return record?.flashbulb === true ? cfg.flashDecayFactor : 1;
}

/**
 * §27c 休眠判断（活跃度控制）：core 要不要睡一觉。
 * 输入：{ lastActivityAt, now, recordCount, config }。
 * 返回 Object.freeze({ shouldSleep, reason, idleMs })。
 *   · 关着 → false（默认关，零行为变化）；
 *   · 记录数不够 → false；
 *   · 空闲 ≥ idleMsForSleep → true。
 * 纯判断，不触发任何动作；宿主拿 shouldSleep 决定要不要调 sleepConsolidate。
 */
export function shouldSleep({ lastActivityAt, now = Date.now(), recordCount = 0, config = DEFAULT_CONSOLIDATION_CONFIG } = {}) {
  const cfg = config?.enabled === undefined ? normalizeConsolidationConfig(config) : config;
  const last = Number(lastActivityAt);
  const curr = Number(now);
  const idleMs = Number.isFinite(last) && Number.isFinite(curr) ? Math.max(0, curr - last) : 0;
  if (cfg.enabled !== true) return Object.freeze({ shouldSleep: false, reason: 'disabled', idleMs });
  if (recordCount < cfg.minRecordsForSleep) return Object.freeze({ shouldSleep: false, reason: 'too-few-records', idleMs });
  if (idleMs < cfg.idleMsForSleep) return Object.freeze({ shouldSleep: false, reason: 'still-active', idleMs });
  return Object.freeze({ shouldSleep: true, reason: 'idle', idleMs });
}

/**
 * §27c 睡眠巩固（sleep_consolidate）：离线重放高 W 记忆 → 强化；未重放者继续衰减；全员情绪剥离。
 * 输入：记忆卡记录数组 + config + now（只用于审计时间戳）。
 * 返回 Object.freeze({ records, replayed, decayed, audit })：
 *   · records：新数组（每条都是新冻结副本，不动入参）；
 *   · 高 W（≥ replayTheta）：weight+replayBoost·W（封顶 weight0）、confidence+confBoost、replayed+1；
 *     但每夜最多重放 replayTopN 条（按 W 从高到低挑，0 = 不限）；够阈值却没被挑中的
 *     按「未重放者」处理——人的睡眠重放本来就是挑一部分，不是全量重放。
 *   · 低 W（未重放）：weight 不动（[localpatch:no-sleep-weight-decay] 衰减只归 forgetting-curve），decayed+1；
 *   · 全员：eIntensity/eValencePos/eValenceNeg/eArousal 各 ×(1−sleepEmoDecay)（情绪剥离，烈度随时间钝化）。
 * 不变式：W ∈ [0,wMax]，情绪分量 ∈ [0,1]，不删除任何记录（删除归淡化池/维护器）。
 */
export function sleepConsolidate(records = [], config = DEFAULT_CONSOLIDATION_CONFIG, now = Date.now()) {
  const cfg = config?.enabled === undefined ? normalizeConsolidationConfig(config) : config;
  const list = Array.isArray(records) ? records : [];
  const supersededIds = supersededMemoryIds(list);
  const d = cfg.sleepEmoDecay;
  // [localpatch:sleep-replay-topn] 先挑出这一夜真正要重放的那几条（按 W 降序，最多 replayTopN）。
  //   用下标而不是 id 作键：记录没有 id 也能跑（纯函数不假设形状）。
  //   已经贴到 W_MAX 附近（≥ wMax×replayCeilRatio）的不参与：它们够牢了，名额留给还在
  //   往上走的那些，否则每夜的重放名额全被顶格的那几条占掉，其余永远轮不到。
  // [localpatch:sleep-w0-ceiling] 死上限=W0：重放只回血到编码时的固有重要度，不无限膨胀。
  //   有 weight0 用 weight0 作上限；老记录缺 weight0 回退 wMax×replayCeilRatio（旧行为）。
  // [localpatch:memory-stage] 上限由 stage 决定：
  //   staging 卡 min(weight0 × stagingCeilMult(2), longCeil)——PC 端一年仿真发现 weight0≤2.0
  //     死上限时 W 永远爬不过晋升线；乘 2 让睡眠巩固真正参与晋升（1.0 → 2.0 跨过 1.6）；
  //   long 卡 wMax×longCeilRatio(9.7)；quantum/archive 由 replayCeilingFor 管（不重放）。
  //   老数据无 stage 字段：stageOf 按 W≥longMinW 推断，行为与旧版一致。
  const ceilingOf = (rec) => {
    const stageCfg = cfg.stage ?? DEFAULT_STAGE_CONFIG;
    const longCeil = cfg.wMax * (stageCfg.longCeilRatio ?? DEFAULT_STAGE_CONFIG.longCeilRatio);
    if (stageOf(rec) === 'long') return longCeil;
    const w0 = Number(rec?.weight0);
    if (Number.isFinite(w0)) {
      const mult = stageCfg.stagingCeilMult ?? DEFAULT_STAGE_CONFIG.stagingCeilMult;
      return Math.min(num(w0, 0, 0, cfg.wMax) * mult, longCeil);
    }
    return cfg.wMax * cfg.replayCeilRatio;
  };
  const replayIdx = new Set();
  if (cfg.replayTopN > 0) {
    const eligible = [];
    list.forEach((rec, i) => {
      const w = num(rec?.weight, 0, 0, cfg.wMax);
      if (!supersededIds.has(String(rec?.id ?? '').trim())
        && !(Number(rec?.correctedAt) > 0)
        && !(Array.isArray(rec?.corrections) && rec.corrections.length > 0)
        && w >= cfg.replayTheta && w < ceilingOf(rec)) eligible.push(i);
    });
    eligible.sort((a, b) => num(list[b]?.weight, 0, 0, cfg.wMax) - num(list[a]?.weight, 0, 0, cfg.wMax));
    for (const i of eligible.slice(0, cfg.replayTopN)) replayIdx.add(i);
  }
  let replayed = 0;
  let decayed = 0;
  const out = list.map((rec, idx) => {
    const base = rec ?? {};
    if (supersededIds.has(String(base?.id ?? '').trim())
      || Number(base?.correctedAt) > 0
      || (Array.isArray(base?.corrections) && base.corrections.length > 0)) return Object.freeze({ ...base });
    const w = num(base.weight, 0, 0, cfg.wMax);
    const isReplay = cfg.replayTopN > 0
      ? replayIdx.has(idx)
      : (w >= cfg.replayTheta && w < ceilingOf(base));
    let newW;
    let newConf;
    if (isReplay) {
      // [localpatch:sleep-w0-ceiling] boost ∝W（REPLAY_BOOST·W），且封顶 W0（固有重要度）。
      newW = round(Math.min(w + cfg.replayBoost * w, ceilingOf(base)));
      newConf = round(num(base.confidence, 0, 0, 1) + cfg.confBoost);
      replayed += 1;
    } else {
      // [localpatch:no-sleep-weight-decay] 修复衰减 double-count：睡眠巩固不再衰减 weight。
      // weight 衰减只归 refreshForgetting（清醒期遗忘 λ0=0.01 → 69 天半衰）。睡眠只做
      // 重放 boost + 情绪剥离（sleepEmoDecay），否则两个写点叠加成 2%/天、半衰塌到 23 天。
      newW = round(w);
      newConf = num(base.confidence, 0, 0, 1);
      decayed += 1;
    }
    const strip = (x) => Math.round(num(x, 0, 0, 1) * (1 - d) * 10000) / 10000;
    const patched = {
      ...base,
      weight: newW,
      confidence: newConf > 1 ? 1 : newConf,
      eIntensity: strip(base.eIntensity ?? base.I),
      eValencePos: strip(base.eValencePos ?? base.Vpos),
      eValenceNeg: strip(base.eValenceNeg ?? base.Vneg),
      eArousal: strip(base.eArousal ?? base.A),
      lastSleepAt: new Date(Number(now) || Date.now()).toISOString(),
    };
    return Object.freeze(patched);
  });
  return Object.freeze({
    records: Object.freeze(out),
    replayed,
    decayed,
    audit: Object.freeze({ action: 'sleep', at: new Date(Number(now) || Date.now()).toISOString(),
      replayed, decayed, replayTopN: cfg.replayTopN, note: `重放 ${replayed} 条 + 情绪剥离` }),
  });
}
