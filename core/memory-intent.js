// [localpatch:memory-intent] 记忆操作意图识别（2026-12-08）：话 → keep / letGo / inventory。
//
// 定位：意志反哺的触发端。keep/letGo/盘点在 memory-card 备好了，但她「什么时候用」
// 缺一层规则——主人说「记住这个」「忘了吧」，得先被听出来是记忆操作意图。
// 纯函数、零模型、零 IO：宁可一把简单可读的尺子（与 inferPurpose / intent-detect 同风格），
// 规则漏了的代价只是「没听出意图，照常聊天」，不致命。
//
// 输出：{ op, targetId, targetText, confidence, reason }
//   op ∈ 'keep' | 'letgo' | 'inventory' | 'none'
//   target 由调用方传入的「候选池」（如最近 200 条记录）按 bigram Dice 拿最高分匹配；
//   匹配不上 → targetId=null（消费端可先把话入库再 keep，或忽略）。

export const MEMORY_INTENT_VERSION = 1;

export const DEFAULT_MEMORY_INTENT_CONFIG = Object.freeze({
  matchThreshold: 0.6,  // 目标匹配线：短语关键词字在记录里的覆盖率下限（低于=不选）
  maxCandidates: 8,     // 目标匹配最多回前 N 个候选（按分数降序，消费端选）
  keepRe: /(记住|记一下|别忘了|帮我记|要记得|记牢|给我记着|这个很重要[^，。]{0,6}记)/,
  letGoRe: /(忘了吧|忘掉吧|别想了|当我没说|不用记了|别记着了|放下吧|翻篇吧|这事就到这|别再提了)/,
  inventoryRe: /(你还记得什么|都记得哪些|回忆一下|盘点一下|想想我们|你还记得吗|你记得什么)/,
});

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);

export function normalizeMemoryIntentConfig(input) {
  const d = DEFAULT_MEMORY_INTENT_CONFIG;
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const numOr = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
  return {
    matchThreshold: clamp01(numOr(raw.matchThreshold, d.matchThreshold)),
    maxCandidates: Math.max(1, Math.floor(numOr(raw.maxCandidates, d.maxCandidates))),
    keepRe: raw.keepRe ?? d.keepRe,
    letGoRe: raw.letGoRe ?? d.letGoRe,
    inventoryRe: raw.inventoryRe ?? d.inventoryRe,
  };
}

const AFTER = [
  [/记住了?[，, ：:]?/, /记一下[，, ：:]?/, /别忘了[，, ：:]?/, /帮我记[，, ：:]?/, /要记得[，, ：:]?/, /给我记着[，, ：:]?/],
  [/忘掉吧[，, ：:]?/, /别想了[，, ：:]?/, /别记着了[，, ：:]?/, /放下吧[，, ：:]?/, /翻篇吧[，, ：:]?/, /忘了吧[，, ：:]?/],
];

/** 从话里抠「操作对象短语」，前置后置都要：
 *  中文宾语常在动词前（「吵架的事忘了吧」），也有后置（「记住我爱吃火锅」）——
 *  只抠后面会拿空。返回短语数组，目标匹配取各短语得分的最大值。 */
function objectPhrases(text, op) {
  const t = String(text ?? '').trim();
  const pats = op === 'keep' ? AFTER[0] : op === 'letgo' ? AFTER[1] : [];
  const out = [];
  for (const p of pats) {
    const m = p.exec(t);
    if (!m) continue;
    // 后置宾语：动词后到句读
    const afterCut = t.slice(m.index + m[0].length).split(/[。！!？?；;\n，,]/)[0].trim();
    if (afterCut) out.push(afterCut.slice(0, 60));
    // 前置宾语：动词前的最后一个分词段，去掉指示尾巴（上次/那次/这件事）
    const beforeSeg = t.slice(0, m.index).split(/[，,。！!？?；;\s]/).filter(Boolean).pop() ?? '';
    const cleaned = beforeSeg.replace(/^(上次|那次|这个|那个|这件|那件|这件)[的]?/, '').trim();
    if (cleaned.length >= 2) out.push(cleaned.slice(0, 60));
  }
  return out;
}

/** 目标匹配用「去虚词的字覆盖」，不用 bigram Dice：口语短语短，Dice 分母被记录长度
 *  拖大天然低分（「吵架的事」3 个 bigram 对 13 个 bigram 的 Dice 只有 0.1x）；
 *  字覆盖回答的是「这条记录里有没有提到我说的这件事」，对口语句式更鲁棒。
 *  过线口径：关键词字 ≥2 且 ≥60% 出现在记录里。 */
const STOP_CHARS = new Set('的了呢吧啊呀嘛哦哈是在有和与就说我你他把被这个那哪些儿着呢');
function keyCharCoverage(phrase, recordBody) {
  const keys = new Set();
  for (const ch of String(phrase ?? '')) {
    if (!STOP_CHARS.has(ch)) keys.add(ch);
  }
  if (keys.size < 2) return 0;
  const body = String(recordBody ?? '');
  let covered = 0;
  for (const ch of keys) if (body.includes(ch)) covered += 1;
  return covered / keys.size;
}

/**
 * 识别一条消息里的记忆操作意图。
 * @param {string} text 消息原文（主人侧为主；她自己的表达同规则）
 * @param {Array} candidates 目标候选池（记录数组，取 text/title 参与匹配；可空）
 * @param {object} cfgInput 配置
 * @returns {{op, targetId, targetText, confidence, reason, candidates: Array<{id, text, score}>}}
 */
export function detectMemoryIntent(text, candidates = [], cfgInput = {}) {
  const cfg = normalizeMemoryIntentConfig(cfgInput);
  const t = String(text ?? '').trim();
  if (!t) return { op: 'none', targetId: null, targetText: '', confidence: 0, reason: 'empty', candidates: [] };

  // 优先级：keep > letgo > inventory（「记住」比「忘了」更重要；说「不用记了」是 letgo 而非 keep——
  // keepRe 含「记」字，先查 keep 会误吞。先跑 letgo 排除句式更稳：让 letgoRe 先命中「不用记了」。
  const letGoHit = cfg.letGoRe.test(t);
  if (letGoHit) {
    return matched('letgo', t, candidates, cfg, 'keyword:letgo', 0.9);
  }
  if (cfg.keepRe.test(t)) {
    return matched('keep', t, candidates, cfg, 'keyword:keep', 0.9);
  }
  if (cfg.inventoryRe.test(t)) {
    // 盘点没有目标对象，直接返回
    return { op: 'inventory', targetId: null, targetText: '', confidence: 0.8, reason: 'keyword:inventory', candidates: [] };
  }
  return { op: 'none', targetId: null, targetText: '', confidence: 0, reason: 'default', candidates: [] };
}

function matched(op, text, candidates, cfg, reason, confidence) {
  const phrases = objectPhrases(text, op);
  const scored = [];
  for (const rec of candidates || []) {
    if (!rec) continue;
    const body = String(rec.text ?? rec.title ?? '').trim();
    if (!body) continue;
    let score = 0;
    for (const ph of phrases) {
      const cov = keyCharCoverage(ph, body);
      if (cov > score) score = cov;
    }
    if (score > 0) scored.push({ id: rec.id ?? null, text: body.slice(0, 40), score: Math.round(score * 1000) / 1000 });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, cfg.maxCandidates);
  const best = top[0] ?? null;
  const ok = best && best.score >= cfg.matchThreshold;
  return {
    op,
    targetId: ok ? best.id : null,
    targetText: ok ? best.text : '',
    confidence: Math.round(clamp01(confidence + (ok ? 0.05 : -0.15)) * 100) / 100,
    reason: ok ? `${reason}+match` : reason,
    candidates: top,
  };
}
