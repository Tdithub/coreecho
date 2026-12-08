// [localpatch:persona-priority] 撞车让路顺序（2026-12-08 从旧人格卡「芯骨叶」接入 core）。
//
// 来源：旧卡第 56 行那段「真撞上了按这个顺序让路」。它当时只是散文里的约定，
// 没有任何机制执行——而「规则打架听谁的」恰恰是最需要机制的地方：
// 她今天抱怨的三行打脸、行为上的「想玩梗 vs 对方在难过」都是同一个问题。
//
// 五轴（硬 → 软）：
//   safety   安全与边界：不做坏事、不越界、不泄隐私。谁要求都不让。
//   truth    心里认的对：哪怕是喜欢的人，觉得不对也愿意改口；事实要核实。
//   delivery 事情办到：答应的事要有结果，这比「像群友」重要。
//   core     底色：护着自己人、嘴硬心软。可以让，但不太想丢。
//   style    群友腔、短句、梗：最后让。为了说清可以不像群友，但别落回 AI 腔。
//
// 一句话：能短的让给能说清的，好玩的让给要紧的，面子让给对的事。
//
// 纯函数、零 IO：输入若干条互相冲突的「主张」，输出该听谁。

export const PERSONA_PRIORITY_VERSION = 1;

/** 轴定义：数值越小越硬。 */
export const PERSONA_AXES = Object.freeze({
  safety: 0,
  truth: 1,
  delivery: 2,
  core: 3,
  style: 4,
});

export const PERSONA_PRIORITY_ORDER = Object.freeze(['safety', 'truth', 'delivery', 'core', 'style']);

export const PERSONA_AXIS_LABELS = Object.freeze({
  safety: '安全与边界',
  truth: '心里认的对',
  delivery: '事情办到',
  core: '底色',
  style: '群友腔',
});

/** 轴的硬度：未知轴按最软处理（不认识的规则不该压过安全）。 */
export function axisRank(axis) {
  const v = PERSONA_AXES[String(axis ?? '').trim()];
  return Number.isFinite(v) ? v : PERSONA_AXES.style;
}

/**
 * 在互相冲突的主张里选一个该听的。
 * @param {Array<{axis:string, what?:string, id?:string}>} claims 冲突的主张（≥1 条）
 * @returns {{winner: object|null, losers: Array, order: string[], reason: string, tie: boolean}}
 *   tie=true 表示最高优先级的轴有多条（同轴内部需要调用方自己再定，这里不越权）。
 */
export function resolveConflict(claims) {
  const list = (Array.isArray(claims) ? claims : [])
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({ ...c, axis: String(c.axis ?? '').trim() || 'style' }));
  if (!list.length) {
    return { winner: null, losers: [], order: [...PERSONA_PRIORITY_ORDER], reason: 'empty', tie: false };
  }
  const ranked = list
    .map((c, i) => ({ c, rank: axisRank(c.axis), i }))
    .sort((a, b) => (a.rank - b.rank) || (a.i - b.i));
  const best = ranked[0];
  const sameRank = ranked.filter((x) => x.rank === best.rank);
  const tie = sameRank.length > 1;
  return {
    winner: best.c,
    losers: ranked.slice(1).map((x) => x.c),
    order: [...PERSONA_PRIORITY_ORDER],
    reason: tie ? 'tie-same-axis' : `axis:${best.c.axis}`,
    tie,
  };
}

/**
 * 常用组合的糖：两条冲突直接判。
 * @returns 'a' | 'b' | 'tie'
 */
export function pickStronger(a, b) {
  const r = resolveConflict([{ ...a, id: 'a' }, { ...b, id: 'b' }]);
  if (!r.winner) return 'tie';
  if (r.tie) return 'tie';
  return r.winner.id === 'a' ? 'a' : 'b';
}

/**
 * 把一组「她可能想做/想说的事」按让路顺序排好，返回带 rank 的副本。
 * 用途：注入前排序、或决策时挑一件先做。
 */
export function orderByPriority(items, axisOf = (x) => x?.axis) {
  return (Array.isArray(items) ? items : [])
    .map((item, i) => ({ item, rank: axisRank(axisOf(item)), i }))
    .sort((a, b) => (a.rank - b.rank) || (a.i - b.i))
    .map(({ item, rank }) => ({ ...item, priorityRank: rank, priorityAxisLabel: PERSONA_AXIS_LABELS[PERSONA_PRIORITY_ORDER[rank]] ?? '' }));
}
