// [localpatch:v19-alignment] 「当前心境」→ 有符号效价 V_cur：情绪滤镜（§9 affect 因子 / §29 检索滤镜）
// 的唯一换算入口。桥接（src/bridge.js）与插件宿主（plugins/coreecho/lib/*）都用这一份，避免两处表漂移。
//
// 为什么需要：state/mood.json 存的是七档情绪名 + 强度(0-100)（拟人化的「这几天有连续的脾气」），
// 而设计文稿 v19 的 V_cur 是有符号效价（正效价情绪 → V>0）。这里只做「情绪名 → 效价方向 × 强度」
// 的投影，**不写任何存储权重 W**（不变式②：进 W 的量全非负；符号只出现在 V 与检索/抑制公式）。
//
// 强度低于 STRENGTH_FLOOR 视为「没什么波澜」→ V=0（滤镜中性），与 moodPromptLine 的门槛一致。

/** 七档情绪 → 效价方向（-1..1）。0 = 中性/无方向。 */
export const MOOD_VALENCE = Object.freeze({
  平静: 0,
  开心: 0.55,
  兴奋: 0.7,
  想念: 0.25,
  低落: -0.6,
  烦躁: -0.5,
  疲惫: -0.3,
});

/** 强度低于此值视作「没什么波澜」，V 归 0（滤镜退化为中性）。 */
export const MOOD_STRENGTH_FLOOR = 25;

/**
 * 把 mood 状态（或直接给的情绪名/强度）投影成 V_cur。
 * @param {{emotion?:string,intensity?:number}|string|null} mood
 * @returns {{V:number,Vcp:number,Vcn:number,emotion:string,intensity:number}}
 */
export function valenceFromMood(mood) {
  const src = mood && typeof mood === 'object' ? mood : {};
  const emotion = typeof mood === 'string' ? mood : String(src.emotion ?? '平静');
  const intensityRaw = Number(src.intensity);
  const intensity = Number.isFinite(intensityRaw) ? Math.max(0, Math.min(100, intensityRaw)) : 0;
  const dir = Number(MOOD_VALENCE[emotion]) || 0;
  const strength = intensity >= MOOD_STRENGTH_FLOOR ? intensity / 100 : 0;
  const v = Math.max(-1, Math.min(1, dir * strength));
  return Object.freeze({
    V: v,
    Vcp: v > 0 ? v : 0,
    Vcn: v < 0 ? -v : 0,
    emotion,
    intensity,
  });
}

/**
 * 从 state 目录读 mood.json 并投影成 V_cur；读不到返回 null（调用方据此关滤镜）。
 * 候选顺序与桥接一致：优先 <stateDir>/state/mood.json，其次 <stateDir>/mood.json。
 * @param {string} stateDir
 * @param {{readFileSync:Function}} fsMod 注入 fs（便于测试）
 * @param {(raw:any)=>any} [decay] 可选衰减函数（桥接侧的 decayMood）
 * @param {number} [now]
 */
export function readMoodValence(stateDir, fsMod, decay = null, now = Date.now()) {
  if (!stateDir || !fsMod) return null;
  const candidates = [
    `${stateDir}/state/mood.json`,
    `${stateDir}/mood.json`,
  ];
  for (const file of candidates) {
    let raw = null;
    try {
      raw = JSON.parse(fsMod.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!raw || typeof raw !== 'object') continue;
    let state = raw;
    if (typeof decay === 'function') {
      try { state = decay(raw, now) ?? raw; } catch { state = raw; }
    }
    return valenceFromMood(state);
  }
  return null;
}

// ── 回想闭环的情绪再激活（设计稿 v24：step() / recall_with_feedback 第④步）────────────
//
// 设计稿原文（系统规格/emotion_memory_system.py:1776-1781）：
//   src = relevant or picked
//   rvp = sum(m.Vp for m in src) / len(src); rvn = sum(m.Vn for m in src) / len(src)
//   new_V = (clamp(RHO_V*V_cur[0] + G_REXP*rvp, 0, 1), clamp(RHO_V*V_cur[1] + G_REXP*rvn, 0, 1))
//
// 读法：**心境有惯性（ρ 保留上一刻），但刚想起来的事会把它拽一把（γ 注入）**。
// 这不是「换一个情绪」，是「回想之后心气变了一点」——设计稿把它放在回想闭环的最后一步，
// 因为它同时依赖「检索到了什么」和「我现在是什么心境」。
//
// 边界（为什么只碰 V_cur 不碰 W）：不变式②——进 W 的量全非负，符号只出现在 V 与检索/抑制公式。
// 这里改的是当下心境（V_cur），不写任何记忆权重，也不落盘（是否持久化由宿主决定）。
//
// 为什么要抽成 @param 级纯函数：三处口径必须同一份算术，各写一遍必然漂移——
//   ① 唤醒时的记忆二次重排（core/recall-rerank.js → 注入日志/唤醒 meta 里报数）
//   ② 决策终端（core/core-terminal.js → queryCore 的 reactivation 字段）
//   ③ 以后的桌面宿主（runtime/，此刻由宿主传入 mood）
export const RHO_V = 0.9;
export const G_REXP = 0.3;
/** 相关度门槛，与设计稿 RECHARGE_THETA 同值：低于它不算「真的想起来了」，只算随机撞见。 */
export const REACTIVATE_THETA = 0.4;

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/**
 * 从「回想起来的记录」算唤起的平均情绪（设计稿的 rvp / rvn）。纯函数、零 IO。
 *
 * 设计稿用**简单平均**而不是 W 加权：回想的强度已经体现在「有没有被检索到」这一步，
 * 再按 W 加权会让高权重旧事压倒眼前这件事（实测过一版加权，情绪拽过去的幅度过大）。
 *
 * @param {Array<{rec?:object,rel?:number}|object>} picks 重排结果（{rec, rel}）或裸记录
 * @param {{theta?:number}} [options] 相关度门槛；拿不到 rel 的记录视为相关
 * @returns {{Vp:number,Vn:number,count:number,relevantCount:number,source:string,usedAll:boolean}}
 */
export function evokedFromRecall(picks, { theta = REACTIVATE_THETA } = {}) {
  const list = Array.isArray(picks) ? picks : [];
  const th = Number.isFinite(Number(theta)) ? clamp01(theta) : REACTIVATE_THETA;
  const normalize = (item) => (item && typeof item === 'object' && item.rec && typeof item.rec === 'object'
    ? { rec: item.rec, rel: Number(item.rel) }
    : { rec: item && typeof item === 'object' ? item : null, rel: NaN });
  const rows = list.map(normalize).filter((row) => row.rec);
  if (!rows.length) {
    return { Vp: 0, Vn: 0, count: 0, relevantCount: 0, source: 'empty', usedAll: false };
  }
  const relevant = rows.filter((row) => !Number.isFinite(row.rel) || row.rel >= th);
  const src = relevant.length ? relevant : rows;
  let vp = 0;
  let vn = 0;
  for (const row of src) {
    // 兼容两种字段名：记忆卡的 eValencePos/Neg，或 Python 侧的 Vp/Vn。
    vp += clamp01(row.rec.eValencePos ?? row.rec.Vp);
    vn += clamp01(row.rec.eValenceNeg ?? row.rec.Vn);
  }
  const round4 = (v) => Math.round(v * 10000) / 10000;
  return {
    Vp: round4(vp / src.length),
    Vn: round4(vn / src.length),
    count: src.length,
    relevantCount: relevant.length,
    source: relevant.length ? 'relevant' : 'picked',
    usedAll: relevant.length === 0,
  };
}

/**
 * 情绪再激活：把当下的心境朝「刚想起来的事」拽一把。纯函数、零 IO、不改入参。
 *
 * 没想起任何东西（count=0）就**原样返回**：心境不会因为「这一轮什么都没想起来」自己往下掉，
 * 那是睡眠巩固（SLEEP_EMO_DECAY）的事，不该在这里顺手做。
 *
 * @param {{V?:number,Vcp?:number,Vcn?:number}} valence 当前心境 V_cur（valenceFromMood 的形状）
 * @param {{Vp?:number,Vn?:number,count?:number}} evoked   evokedFromRecall 的结果
 * @param {{rho?:number,gamma?:number}} [cfg]
 * @returns {{applied:boolean,before:object,after:object,delta:object,rho:number,gamma:number,count:number}}
 */
export function reactivateValence(valence, evoked, { rho = RHO_V, gamma = G_REXP } = {}) {
  const vc = valence && typeof valence === 'object' ? valence : {};
  const sign = Number(vc.V);
  const beforeVcp = clamp01(vc.Vcp ?? (Number.isFinite(sign) && sign > 0 ? sign : 0));
  const beforeVcn = clamp01(vc.Vcn ?? (Number.isFinite(sign) && sign < 0 ? -sign : 0));
  const before = { Vcp: beforeVcp, Vcn: beforeVcn, V: Math.max(-1, beforeVcp - beforeVcn) };
  const ev = evoked && typeof evoked === 'object' ? evoked : {};
  const count = Math.max(0, Math.round(Number(ev.count) || 0));
  const r = Number.isFinite(Number(rho)) ? Number(rho) : RHO_V;
  const g = Number.isFinite(Number(gamma)) ? Number(gamma) : G_REXP;
  const round4 = (v) => Math.round(v * 10000) / 10000;
  if (count === 0) {
    return {
      applied: false,
      before,
      after: { ...before },
      delta: { Vcp: 0, Vcn: 0, V: 0 },
      rho: r,
      gamma: g,
      count: 0,
    };
  }
  const afterVcp = clamp01(r * beforeVcp + g * clamp01(ev.Vp));
  const afterVcn = clamp01(r * beforeVcn + g * clamp01(ev.Vn));
  const after = { Vcp: round4(afterVcp), Vcn: round4(afterVcn), V: round4(afterVcp - afterVcn) };
  return {
    applied: true,
    before: { Vcp: round4(before.Vcp), Vcn: round4(before.Vcn), V: round4(before.V) },
    after,
    delta: {
      Vcp: round4(after.Vcp - before.Vcp),
      Vcn: round4(after.Vcn - before.Vcn),
      V: round4(after.V - before.V),
    },
    rho: r,
    gamma: g,
    count,
  };
}

/**
 * [localpatch:mood-single-writer] 全局心境 V_cur 的**持久化形状**。
 *
 * 设计稿 `save_state(memories, path, V_cur)`（py:1705）把 `V_cur` 和记忆写进**同一个状态文件**，
 * 而唯一的写者是回想闭环第④步 `out["V_cur"] = new_V`（py:1783）。这里照抄这个口径：
 *   · 存到记忆卡的 `card.moodValence`，与 records 同一个 JSON、同一次原子落盘；
 *   · 写者是记忆卡维护环（core/memory-card.js 的 maintainMemoryCard），全仓只此一处；
 *   · `state/mood.json` 降级为**先验**：卡里还没有值时拿它投初值，之后只供拟人档文案。
 *
 * 为什么不直接复用 mood.json：那一份是「这几天有连续的脾气」的七档拟人状态，会被
 * decayMood 每 6 小时 −15、跨日 ×0.3 抹平；而 V_cur 是记忆检索的输入，只在回想时按
 * ρ/γ 变化。两件事共用一个文件的结果就是「读它的人算出来恒为 0」（实测 2026-12-01：
 * mood.json 已 18 天没动，强度按衰减掉到 0，于是情绪滤镜/attention/闯入/再激活四条链全退化）。
 */
export const MOOD_VALENCE_VERSION = 1;

/** 空初值：at 为空串表示「从来没有写过」，调用方据此回落到先验。 */
export function emptyMoodValence() {
  return { version: MOOD_VALENCE_VERSION, Vcp: 0, Vcn: 0, at: '' };
}

/**
 * 收敛任意来源的 V_cur 形状（坏值一律归零，不抛）。
 * @param {any} raw 接受 {Vcp,Vcn} / {Vp,Vn} / {V}
 */
export function normalizeMoodValence(raw) {
  const base = emptyMoodValence();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const sign = Number(raw.V);
  const vcp = Number.isFinite(Number(raw.Vcp)) ? Number(raw.Vcp)
    : (Number.isFinite(Number(raw.Vp)) ? Number(raw.Vp)
      : (Number.isFinite(sign) && sign > 0 ? sign : 0));
  const vcn = Number.isFinite(Number(raw.Vcn)) ? Number(raw.Vcn)
    : (Number.isFinite(Number(raw.Vn)) ? Number(raw.Vn)
      : (Number.isFinite(sign) && sign < 0 ? -sign : 0));
  const at = typeof raw.at === 'string' && Number.isFinite(Date.parse(raw.at)) ? new Date(raw.at).toISOString() : '';
  return { version: MOOD_VALENCE_VERSION, Vcp: clamp01(vcp), Vcn: clamp01(vcn), at };
}

/**
 * 从记忆卡读出当前心境；卡里从没写过 → null（调用方回落到 mood.json 先验）。
 * @param {{moodValence?:object}} card
 * @returns {{Vcp:number,Vcn:number,V:number,at:string}|null}
 */
export function cardMoodValence(card) {
  const v = card && typeof card === 'object' ? card.moodValence : null;
  if (!v || typeof v !== 'object') return null;
  const norm = normalizeMoodValence(v);
  if (!norm.at) return null;
  return { Vcp: norm.Vcp, Vcn: norm.Vcn, V: norm.Vcp - norm.Vcn, at: norm.at };
}

/**
 * 把一轮回想的结果写进记忆卡的持久化形状（**纯函数**：不改入参，返回新对象）。
 * 差值小于 1e-4 视为没变，返回 null —— 免得每分钟的维护都因为浮点尾巴重写 6MB 的卡。
 *
 * @param {{Vcp?:number,Vcn?:number}|null} next reactivation 的 after（或任意 V_cur）
 * @param {number} now
 * @param {object} [prev] 卡里已有的 moodValence
 * @returns {{version:number,Vcp:number,Vcn:number,at:string}|null}
 */
export function applyMoodValence(next, now = Date.now(), prev = null) {
  if (!next || typeof next !== 'object') return null;
  const target = normalizeMoodValence(next);
  if (!Number.isFinite(Number(next.Vcp)) && !Number.isFinite(Number(next.Vcn)) && !Number.isFinite(Number(next.V))) return null;
  const before = normalizeMoodValence(prev);
  const same = Math.abs(before.Vcp - target.Vcp) < 1e-4 && Math.abs(before.Vcn - target.Vcn) < 1e-4;
  if (same && before.at) return null;
  return { version: MOOD_VALENCE_VERSION, Vcp: target.Vcp, Vcn: target.Vcn, at: new Date(Number(now) || Date.now()).toISOString() };
}

export default valenceFromMood;
