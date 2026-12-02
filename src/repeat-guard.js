// 重复发送守卫：同一段对话里，模型会把自己已经回过的话再答一遍，用户侧看到的是
// 「我发一次，它回两遍」。
//
// 真实成因（见 state/ 日志与 docs/cases）：模型在长回合里自己调 compress 把上下文压成
// 摘要，摘要里露出的旧话题又被当成新消息，于是照原样再答一遍。桥接管不到模型怎么读
// 上下文，只能在**发送出口**拦住「刚刚自己已经发过的高度相似的话」。
//
// 判据只读最近的自己消息（isSelf），不新增持久化字段；纯函数，状态由调用方传入。

export const DEFAULT_REPEAT_WINDOW_MS = 15 * 60_000;
export const DEFAULT_REPEAT_SIMILARITY = 0.7;
export const DEFAULT_REPEAT_MIN_CHARS = 6;
export const DEFAULT_REPEAT_MAX_HITS = 3;

function positiveNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

export function repeatGuardOptions(sendCfg = {}) {
  const threshold = Number(sendCfg?.repeatGuardSimilarity);
  return {
    windowMs: positiveNumber(sendCfg?.repeatGuardWindowMs, DEFAULT_REPEAT_WINDOW_MS),
    threshold: Number.isFinite(threshold) ? Math.min(1, Math.max(0.5, threshold)) : DEFAULT_REPEAT_SIMILARITY,
    minChars: positiveNumber(sendCfg?.repeatGuardMinChars, DEFAULT_REPEAT_MIN_CHARS)
  };
}

// 只留「有意义」的字符：空白/标点/符号全部丢掉，大小写拉平。
// 「？小美鱼 你又现编的吧」→「小美鱼你又现编的吧」，
// 「小美鱼，你又现编」→「小美鱼你又现编」，两者才可比。
export function normalizeRepeatText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

function bigrams(text) {
  const set = new Set();
  if (text.length <= 2) {
    if (text) set.add(text);
    return set;
  }
  for (let i = 0; i < text.length - 1; i++) set.add(text.slice(i, i + 2));
  return set;
}

// 字符二元组的 Jaccard 相似度：够快、对「同义改写一点点」敏感、对语序变化宽容。
export function repeatSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const left = bigrams(a);
  const right = bigrams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return shared / (left.size + right.size - shared);
}

// 返回命中的重复项（最多 maxHits 条）：[] 表示可以发。
// 同时比对「历史自己消息」和「同一批里排在前面的那几句」，后者防一次调用里自己重复自己。
export function findRepeatSend({ recentMessages = [], messages = [], now = Date.now(), options = {} } = {}) {
  const { windowMs, threshold, minChars, maxHits = DEFAULT_REPEAT_MAX_HITS } = {
    ...repeatGuardOptions(),
    ...options
  };
  const raws = (Array.isArray(messages) ? messages : []).map((m) => String(m ?? ''));
  if (!raws.length || !windowMs) return [];
  const windowStart = now - windowMs;
  const history = (Array.isArray(recentMessages) ? recentMessages : [])
    .filter((m) => m && m.isSelf)
    .map((m) => ({ text: String(m.text ?? ''), norm: normalizeRepeatText(m.text), time: Number(m.time) }))
    .filter((m) => m.norm.length >= minChars && Number.isFinite(m.time) && m.time >= windowStart);

  const batch = [];
  const hits = [];
  for (const raw of raws) {
    const norm = normalizeRepeatText(raw);
    if (norm.length >= minChars) {
      let best = null;
      for (const prev of [...history, ...batch]) {
        const similarity = repeatSimilarity(norm, prev.norm);
        if (similarity >= threshold && (!best || similarity > best.similarity)) best = { prev, similarity };
      }
      if (best) {
        hits.push({
          text: raw.slice(0, 80),
          previous: best.prev.text.slice(0, 80),
          minutesAgo: Math.max(0, Math.round((now - best.prev.time) / 60000)),
          similarity: Number(best.similarity.toFixed(2))
        });
        if (hits.length >= maxHits) return hits;
      }
    }
    batch.push({ text: raw, norm, time: now });
  }
  return hits;
}

// 把人话拼成模型看得懂、且知道下一步怎么做的一条拒绝响应。
export function buildRepeatBlock(hits = []) {
  const head = hits[0];
  if (!head) return null;
  const when = head.minutesAgo > 0 ? `${head.minutesAgo} 分钟前` : '刚才';
  return {
    ok: false,
    error: `重复发送被拦下：${when}你已经发过「${head.previous}」，这次是「${head.text}」。`,
    code: 'duplicate-message',
    hint: '如果你刚压缩或重读了上下文，把旧话题当成新消息了——那就不用再答一遍：换个内容，或者直接收尾。',
    repeats: hits
  };
}