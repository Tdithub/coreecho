// [localpatch:decision-trace] 决策链 trace（P3）：把「场景→感知→世界模型→醒睡→行动」每步的「依据」
// 收成一份结构化 trace，可观测/可回放「谁、什么证据、为什么」。
// 对齐 SurfCore 的 information-flows 思路：每个判断留依据，可审计。纯函数、零 IO。
export const DECISION_TRACE_VERSION = 1;

const recallTexts = (list, n = 4) => (Array.isArray(list) ? list : [])
  .slice(0, n).map((t) => String(t ?? '').slice(0, 60)).filter(Boolean);

/**
 * @param {object} input
 * @param {object} [input.scene]    resolveInfoFlow 的场景（venue/platform）
 * @param {object} [input.perceive] queryCore 的感知结果（memories/schemas/decision/affect）
 * @param {object} [input.cognize]  cognize 的世界模型结果（recalled/decision/mood）
 * @param {*}      [input.wake]     decideWake 的醒睡判定
 * @param {object} [input.act]      assistant 的行动结果（status/answer/steps/basis）
 * @param {number} [input.at]
 */
export function composeDecisionTrace({
  scene = null,
  perceive = null,
  cognize = null,
  wake = null,
  act = null,
  at = Date.now(),
} = {}) {
  return {
    v: DECISION_TRACE_VERSION,
    at: new Date(Number(at) || Date.now()).toISOString(),
    scene: scene && typeof scene === 'object'
      ? { venue: scene.venue ?? null, platform: scene.platform ?? null }
      : (scene ?? null),
    perceive: perceive ? {
      memories: Array.isArray(perceive.memories) ? perceive.memories.length : 0,
      schemas: Array.isArray(perceive.schemas) ? perceive.schemas.length : 0,
      decision: perceive.decision ?? null,
      affect: perceive.affect ?? null,
    } : null,
    cognize: cognize ? {
      recalled: recallTexts(cognize.recalled),
      decision: cognize.decision ?? null,
      mood: cognize.mood ?? null,
    } : null,
    wake: wake ?? null,
    act: act ? {
      status: String(act.status ?? ''),
      answer: String(act.answer ?? '').slice(0, 200),
      steps: (Array.isArray(act.steps) ? act.steps : []).map((s) => ({
        tool: String(s?.tool ?? ''),
        denied: s?.denied ?? null,
        ok: s?.result?.ok !== false,
      })),
      basis: act.basis ?? null,
    } : null,
  };
}
