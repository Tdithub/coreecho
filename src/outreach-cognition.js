// [localpatch:outreach-cognition] 主动搭话的认知决策链（proactive）——并进 core。
//
// 把「想做 → 回想目的 → 认知 → 决策 → 反馈记账」收成 core 层的两个函数，
// QQ / 桥接只做前端：selectPurpose 选出「想做」→ cognizeOutreach 拿认知结论 → 发送；
// 主人回应 → noteOutreachFeedback 记好感 delta。
import { outreachPurpose } from './purpose-engine.js?rev=20261224-v51-correction-note-retry';
import { cognize } from '../core/mind-model.js?rev=20261224-v51-correction-note-retry';
import { applyLikingFeedback } from '../core/liking.js?rev=20261224-v51-correction-note-retry';

export const OUTREACH_COGNITION_VERSION = 1;

/**
 * 想做 → 认知决策：把 purpose-engine 选出的「想做」喂给 cognize。
 * @param {object} candidate selectPurpose 返回的候选（带 need/action/text/emotion/topic…）
 * @param {Array}  memories  记忆池（cognize 回想用）
 * @param {*}      target    回想对象（主动搭话通常是 'owner'）
 * @param {object} opts      cognize 的 opts（V_cur / stance / kappaLike / likingCfg / …）
 * @returns {{purpose:string, candidate:object, cognition:object, direction:string, lean:string}}
 *   · purpose  = outreachPurpose(need,action) 映射出的回想目的（answer/regulate/plan）
 *   · cognition= cognize 完整结果（recalled/lean/decision/conclusion/mood/liking）
 *   · direction/lean = 给话术用的方向（结论 direction 优先，其次 lean）
 */
export function cognizeOutreach(candidate, memories, target, opts = {}) {
  const purpose = outreachPurpose(candidate?.need, candidate?.action);
  const cognition = cognize(
    String(candidate?.text ?? candidate?.purpose ?? ''),
    purpose,
    memories,
    opts.V_cur ?? 0,
    target ?? null,
    opts,
  );
  return {
    purpose,
    candidate,
    cognition,
    direction: cognition?.conclusion?.direction ?? cognition?.lean ?? '',
    lean: cognition?.lean ?? '',
  };
}

/**
 * 反馈 → 好感 delta：主动搭话后主人回应（新记忆），算这次反馈对目标好感造成的增量。
 * @param {object} cognition cognizeOutreach 返回的 cognition（带 liking 累计量 wp/wn/sum/net）
 * @param {object} feedback  新入库的一条反馈记忆（带 eValencePos/eValenceNeg/weight/confidence）
 * @param {object} cfg       liking 配置（与 aggregateValence 同口径）
 * @returns {applyLikingFeedback 的返回} { before, after, delta, contribution }
 */
export function noteOutreachFeedback(cognition, feedback, cfg = {}) {
  const before = cognition?.liking ?? {};
  return applyLikingFeedback(before, feedback, cfg);
}

// [localpatch:purpose-cooled-link] 2026-12-08 cooled → 好感/认知联动（用户拍板 B+A）：
// ① cooledFeedbackRecord：把「主动搭话被晾」折成一条轻负效价反馈记忆，
//    bridge 在 cooled 结算时调 noteOutreachFeedback(cognition, cooledFeedbackRecord(...))。
//    分寸：冷落不是吵架——负效价轻（0.2 + streak×0.02 封顶 0.3），十次被晾也只把
//    connect 压到冷淡；tauLike 时间衰减让旧怨自动和解，主人后来热情回应写正账回来。
// ② frustrationOf：冷落连击 → 挫败感压 V_cur（走已有 MOOD_WEIGHT 通路），
//    bridge 在 cognizeOutreach 调用时 V_cur − frustrationOf(streak)。
//    一次被晾影响几小时心境，自然消退（连击清零即恢复）。

/**
 * 冷落连击 → 挫败感（压 V_cur 的负向量，0~0.2）。
 * @param {number} coolStreak 冷落连击数（state.coolStreak，钳 0~9）
 * @returns {number} 0.02×streak 封顶 0.2——一次被晾 0.02（轻微），五次以上 0.2（明显低落）
 */
export function frustrationOf(coolStreak) {
  const streak = Math.max(0, Math.min(9, Number(coolStreak) || 0));
  return Math.round(Math.min(0.2, 0.02 * streak) * 1000) / 1000;
}

/**
 * 「主动搭话被晾」→ 轻负效价反馈记忆（applyLikingFeedback / noteOutreachFeedback 吃的形状）。
 * @param {object} opts { now, coolStreak, topic? }
 * @returns 反馈记录：weight 3、confidence 0.7、eValenceNeg 轻负（0.2~0.3，随 streak 微调）
 */
export function cooledFeedbackRecord({ now = Date.now(), coolStreak = 1, topic = '' } = {}) {
  const streak = Math.max(1, Math.min(9, Number(coolStreak) || 1));
  const neg = Math.round(Math.min(0.3, 0.2 + (streak - 1) * 0.02) * 1000) / 1000;
  const t = String(topic ?? '').trim().slice(0, 24);
  return {
    weight: 3,
    confidence: 0.7,
    eValencePos: 0,
    eValenceNeg: neg,
    eLabel: 'sad',
    // 冷落是轻微的失望，不是恐惧/愤怒——label 用 sad，进 liking 聚合时自然轻。
    text: t ? `主动提「${t}」被晾了` : '主动找主人说话被晾了',
    at: now,
  };
}
