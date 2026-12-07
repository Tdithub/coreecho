/**
 * QQ 卡片段（`type:'json'`，小程序 / 分享卡 / 新闻卡）→ 一行可读摘要。
 *
 * 为什么需要它：桥接过去把 json 段一律渲染成 `[卡片消息]` 五个字，卡片里真实的
 * 标题、描述、链接**一个都没进提示词**。2026-12-07 08:31 UTC 群里就是这么翻的：
 * 她看到「[卡片消息]」→ 脑补内容 → 先发两条吐槽 → 才去调 qq_open_card（还因为
 * OneBot 令牌选错回了 401）→ 事后补救。
 *
 * 形状（SnowLuma / OneBot 11 实测）：
 *   segment.data = { data: '<JSON 字符串>' }
 *   内层 JSON: { prompt, meta: { detail_1: { title, desc, qqdocurl, url, preview } } }
 * 也可能是 `segment.data.data` 直接是对象、或根本没有内层 —— 全部兜住，兜不住返回 null
 * 让调用方退回原来的占位符（**宁可少信息，也不要编**）。
 */

const pick = (o, keys) => {
  for (const k of keys) {
    const v = o?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
};

/** 把 `{data:'...'}` 里那层字符串解析出来；已经是对象就原样用。 */
function innerOf(payload) {
  if (!payload) return null;
  let v = payload.data ?? payload;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (typeof v === 'string') {
    // 有的实现是「字符串里再套一层字符串」
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  return v && typeof v === 'object' ? v : null;
}

/**
 * @param {object|string} payload 消息段里的 `data`（或它里面的 `data`）
 * @param {{maxChars?: number}} [opts]
 * @returns {string|null} 形如 `[卡片消息：<描述>（<来源>）<链接>]`；取不到任何内容返回 null
 */
export function cardSummary(payload, opts = {}) {
  const maxChars = Math.max(20, Number(opts.maxChars) || 60);
  const inner = innerOf(payload);
  if (!inner) return null;

  const detail = inner.meta?.detail_1 || inner.meta?.news || inner.meta?.detail || {};
  const prompt = pick(inner, ['prompt']);
  // prompt 常常是 `[QQ小程序]标题` 这种前缀包装，剥掉更接近“一句话内容”
  const body = pick(detail, ['desc', 'title']) || prompt.replace(/^\[[^\]]{1,12}\]\s*/, '');
  const source = pick(detail, ['title']) && pick(detail, ['desc']) ? pick(detail, ['title']) : '';
  const link = pick(detail, ['qqdocurl', 'url', 'jumpUrl']);

  if (!body && !link) return null;

  let text = body || '（无文字，只有链接）';
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}…`;
  const src = source && source !== body ? `（${source}）` : '';
  const tail = link ? ` ${link}` : '';
  return `[卡片消息：${text}${src}${tail}]`;
}
