/**
 * retrieval-layers.js — 边⑧：检索分层（稳定锚恒定 + 近期按需）。
 *
 * 设计意图（用户 2026-12-03）：「你是谁」这类稳定认知不跟「昨天聊了啥」抢位置。
 * 第一轮恒定注入稳定锚（人格/场景/人物/图式），第二轮按需填近期情景，
 * 二者不混在一池里竞争 —— 防近因偏差（永远被新记忆影响）。
 *
 * 纯函数：只做「分层 + 预算」的组合，不读文件、不检索。
 */
export const RETRIEVAL_LAYERS_VERSION = 1;

export const DEFAULT_LAYER_BUDGET = Object.freeze({
  stableMaxChars: 2400,   // 稳定锚预算（恒定，先用）
  recentMaxChars: 2600,   // 近期情景预算（填剩余）
  totalMaxChars: 5000,
});

const clip = (s, max) => {
  const text = String(s ?? '');
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
};

/**
 * 组合两层。
 * @param {object} opts {
 *   stable: string[],   // 第一轮稳定锚（有序：人格→场景→人物→图式）
 *   recent: string[],   // 第二轮近期情景（按相关度/近因排序）
 *   budget?: { stableMaxChars, recentMaxChars, totalMaxChars }
 * }
 */
export function composeRetrievalLayers({ stable = [], recent = [], budget = DEFAULT_LAYER_BUDGET } = {}) {
  const b = { ...DEFAULT_LAYER_BUDGET, ...(budget && typeof budget === 'object' ? budget : {}) };
  const stableList = Array.isArray(stable) ? stable.map(String) : [];
  const recentList = Array.isArray(recent) ? recent.map(String) : [];

  // 稳定锚恒定：先占预算，且每段都有下限保护（不被近期挤掉）
  const stableBlock = stableList.filter(Boolean).join('\n\n');
  const stableClipped = clip(stableBlock, b.stableMaxChars);

  // 近期按需：填剩余预算
  const remaining = Math.max(0, (b.recentMaxChars) - stableClipped.length);
  let recentBlock = '';
  let used = 0;
  for (const seg of recentList) {
    if (used >= remaining) break;
    const part = clip(seg, remaining - used);
    recentBlock = recentBlock ? `${recentBlock}\n\n${part}` : part;
    used += part.length;
  }

  return {
    stableBlock: stableClipped,
    recentBlock,
    combined: [stableClipped, recentBlock].filter(Boolean).join('\n\n'),
    stableChars: stableClipped.length,
    recentChars: recentBlock.length,
  };
}
