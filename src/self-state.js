// [localpatch:self-state] 自身状态（心境 + 醒睡 + 自我 + 目的）——「她现在是谁、什么状态」。
// 与「外部信息」（场景/时间/人物/好感/意图/载体）相对的「她自己的状态」维度。
// 纯函数、零 IO。
export const SELF_STATE_VERSION = 1;

/**
 * @param {object} raw
 * @param {object} [raw.mood]    心境 { Vcp, Vcn }（正/负效价）
 * @param {string} [raw.wake]    醒睡 'act'|'maybe'|'quiet'（quiet=睡着）
 * @param {object} [raw.self]    self-model 输出（buildSelfModel 的 {worldview,values,identity,state,text}）
 * @param {string} [raw.purpose] 她此刻的「想做」（P1 意图 / purpose-engine）
 */
export function normalizeSelfState(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mood = src.mood && typeof src.mood === 'object'
    ? { Vcp: Number(src.mood.Vcp) || 0, Vcn: Number(src.mood.Vcn) || 0 }
    : null;
  return {
    mood,
    wake: ['act', 'maybe', 'quiet'].includes(src.wake) ? src.wake : null,
    self: src.self && typeof src.self === 'object' ? src.self : null,
    purpose: typeof src.purpose === 'string' ? src.purpose.trim() : '',
  };
}

/** 心境净值 V = Vcp - Vcn（喂 assistant 的 V_cur）。没有心境就 0。 */
export function moodNetValence(selfState) {
  const mood = selfState?.mood;
  if (!mood) return 0;
  return (Number(mood.Vcp) || 0) - (Number(mood.Vcn) || 0);
}

/** 醒睡是否「睡着」——quiet 表示不该动作（主动开口门控；被叫醒另说）。 */
export function isAsleep(selfState) {
  return selfState?.wake === 'quiet';
}
