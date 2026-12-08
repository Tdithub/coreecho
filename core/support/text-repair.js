// [core-support] 工程支撑，非设计稿机制：不实现设计文稿里的任何机制，只做文本整形。
// [localpatch:text-repair] 文本修复（2026-12-08）：把「模型/外部写入的坏文本」挡在提示词外。
//
// 来由：真机注入里【昨天】一行是这样的——
//   「土豆昨天跟他说了昨天跟他说了昨天跟他说了，他却说他没记住昨天跟他说了昨天跟他说了
//     昨天跟他说了，他却说他没记住昨天跟他说了昨天跟他说了昨天他却说他没记住。。」
// 重复三遍 + 尾部「。。」。写入方（*-daily.json 的生成器）不在本仓库，
// 读取侧原来只是纯透传，于是坏文本原样进了提示词。
//
// 原则：不猜「本来应该是什么」，只做保守的形状修复——
//   · 连续/近似重复的句段只留一份（模型自重复的典型形态）；
//   · 重复标点折叠；
//   · 总长按预算截断（截在句读处）。
// 纯函数、零 IO；判据住 core（P7），宿主只管在拼提示词前调一次。

// 逗号也切：重复单元常以逗号收尾，只按句号切会把整行当一段、压不动（真机那行就是）。
const SENT_SPLIT = /[。！!？?；;，,\n]+/;

/** 归一化用于相似度比较：去空白与标点，只留字。 */
function bare(s) {
  return String(s ?? '').replace(/[\s。！？!?；;，,、：:""''（）()【】\[\]…—-]/g, '');
}

/** 两句是否「差不多」（重复重复的形态：一句是另一句的前缀/包含，或字面重合 ≥0.75）。 */
export function isNearDuplicate(a, b) {
  const x = bare(a);
  const y = bare(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const short = x.length <= y.length ? x : y;
  const long = x.length <= y.length ? y : x;
  if (short.length >= 6 && long.includes(short)) return true;   // 一句包含另一句
  // 字符 bigram 重合率
  const grams = (s) => {
    const set = new Set();
    for (let i = 0; i + 1 < s.length; i += 1) set.add(s.slice(i, i + 2));
    return set;
  };
  const A = grams(x);
  const B = grams(y);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter += 1;
  const dice = (2 * inter) / (A.size + B.size);
  if (dice >= 0.75) return true;
  // 短句放宽：≤6 字时用覆盖率（「今天很累」vs「今天真的很累」这种插字重复）
  if (Math.min(x.length, y.length) <= 6) {
    const cover = inter / Math.min(A.size, B.size);
    return cover >= 0.6;
  }
  return false;
}

/** 压段内三连重复：「A 昨天跟他说了昨天跟他说了昨天跟他说了」→「A 昨天跟他说了」。 */
export function collapseInnerRepeat(text, { minUnit = 4, passes = 3 } = {}) {
  let out = String(text ?? '');
  for (let i = 0; i < Math.max(1, passes); i += 1) {
    const before = out;
    // 懒匹配最短重复单元，重复出现 ≥2 次即压成一次
    out = out.replace(/(.{4,}?)\1{1,}/gu, '$1');
    if (out === before) break;
  }
  return out;
}

/** 折叠重复标点：「。。」→「。」「，，」→「，」「！！」→「！」。 */
export function tidyPunctuation(text) {
  let s = String(text ?? '');
  s = s.replace(/([。！？!?；;，,、])\1+/g, '$1');
  s = s.replace(/[…]{2,}/g, '…');
  s = s.replace(/\s{2,}/g, ' ');
  return s.trim();
}

/**
 * 压缩重复句段：保留首次出现，丢掉近似重复的后继。
 * @param {string} text 原文
 * @param {object} [opts]
 * @param {number} [opts.maxSegments] 最多保留几段（默认 12）
 * @returns {{ text: string, dropped: number, segments: number }}
 *   dropped = 被判为重复而丢掉的段数（可观测；>0 说明上游有坏文本）
 */
export function compactRepetition(text, { maxSegments = 12 } = {}) {
  const src = String(text ?? '').trim();
  if (!src) return { text: '', dropped: 0, segments: 0 };
  const parts = src.split(SENT_SPLIT).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { text: '', dropped: 0, segments: 0 };
  const kept = [];
  let dropped = 0;
  for (const raw of parts) {
    // 先压段内三连重复，再判跨段重复
    const part = collapseInnerRepeat(raw).trim();
    if (!part) continue;
    if (kept.some((k) => isNearDuplicate(k, part))) { dropped += 1; continue; }
    kept.push(part);
    if (kept.length >= Math.max(1, Math.floor(maxSegments))) break;
  }
  const joined = tidyPunctuation(kept.join('；'));
  return { text: joined, dropped, segments: kept.length };
}

/**
 * 一站式：压缩重复 → 折叠标点 → 按预算截断（尽量断在句读处）。
 * @returns {{ text: string, dropped: number, truncated: boolean, chars: number }}
 */
export function repairPromptText(text, { maxChars = 110, maxSegments = 12 } = {}) {
  const { text: compacted, dropped, segments } = compactRepetition(text, { maxSegments });
  const limit = Math.max(8, Math.floor(Number(maxChars) || 110));
  let out = compacted;
  let truncated = false;
  if (out.length > limit) {
    // 优先断在最后一句读处，避免半句话
    const cut = out.slice(0, limit);
    const lastStop = Math.max(
      cut.lastIndexOf('；'), cut.lastIndexOf('，'), cut.lastIndexOf('、'),
    );
    out = lastStop >= Math.floor(limit * 0.6) ? cut.slice(0, lastStop) : cut;
    out = `${tidyPunctuation(out)}…`;
    truncated = true;
  }
  return { text: out, dropped, truncated, chars: out.length, segments };
}
