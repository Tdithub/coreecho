// [localpatch:outreach-cognition] 主动搭话的认知决策链（proactive）——并进 core。
//
// 把「想做 → 回想目的 → 认知 → 决策 → 反馈记账」收成 core 层的两个函数，
// QQ / 桥接只做前端：selectPurpose 选出「想做」→ cognizeOutreach 拿认知结论 → 发送；
// 主人回应 → noteOutreachFeedback 记好感 delta。
import { outreachPurpose } from './purpose-engine.js?rev=20261207-v16';
import { cognize } from '../core/mind-model.js?rev=20261207-v16';
import { applyLikingFeedback } from '../core/liking.js?rev=20261207-v16';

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
