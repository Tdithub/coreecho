// [localpatch:working-memory] 工作台（2026-12-10 用户提的第 ② 条）
//
// ⚠️ [2026-12-10 接线] 本模块**已接线**（用户确认后的 B 落地）。
//   `src/bridge.js` 的 `formatMemoryV2` 不再自己 `slice(-10)` 直出「没说出口的」，
//   而是把 socialV2 的 `pendingThoughts` 映射成 `{kind:'unsaid', text, at, expiresAt}`
//   交给 `selectWorkingForInjection`（开关见 bridge.js 的 `workingConfigV2()`：默认开，
//   只有 `config.working.enabled === false` 才关——多一道默认关的闸等于功能静默消失）。
//
//   状态来源仍然**只有一处**：`state/social-v2.json` 的 `pendingThoughts`
//   （每条自带 expiresAt，20 条上限）。本模块不另养状态文件。
//   接线后桥接那一段的「条数上限 / 字数封顶 / 过期即弃 / 同类覆盖」全部收回这里，
//   不再有两份口径（原来 bridge 侧是 max 10 条、无字数上限）。
//
//   收窄结论（2026-12-10 用户定）：pendingThoughts 全部映射为 unsaid，
//   经同类覆盖后**只留最新一条**——「没说出口的就一句」。
//   这也让 `pending`（待接的话头）暂时没有生产者；它留着是为了将来真有
//   「答应过 / 想接着说的话头」这类可并存的事，别急着删。

// 她原话：「临时状态别往长期库里塞。今天在聊什么、哪句没说出口，过两天就没用了，留着只会脏。」
//
// 与记忆的分界（这是本模块存在的唯一理由）：
//   记忆 card     W / 分层 / 衰减 / 可检索 / 可归档 —— 长期，值得回头翻
//   工作台        **无 W、不分层、不衰减、过期即弃** —— 只服务于「此刻在干嘛」
//
// 所以工作台里的东西**绝不写进 memory-card**：
//   哪句没说出口 → 是当下的犹豫，不是长期事实
//   待接的话头   → 过了这阵就没意义
// （「在聊什么」与「临时情绪」不在此列：前者由【刚才这一会儿】的原话覆盖，
//   后者由【此刻的心气】覆盖——2026-12-10 收窄）
// 把它们塞进卡里只会稀释真记忆，还会被检索当成「发生过的事」。
//
// 纯函数零 IO：条目存哪（内存 / state 文件）由宿主决定。

export const WORKING_MEMORY_VERSION = 1;

/**
 * 工作台条目种类——只留两类（2026-12-10 收窄）。
 *
 * 为什么砍掉 topic / mood（曾经设计过，被否）：
 *   · topic「在聊什么」 已被桥接的【刚才这一会儿】覆盖——原话比标签准，
 *     再贴一个话题标签就是两份「刚才在聊什么」。
 *   · mood「临时情绪」  已被【此刻的心气】覆盖——它自带强度与时限，
 *     再做一份只会出现两个情绪值打架。
 *
 * 留下的两类是**没有别处承接**的：
 *   unsaid   她当时没说出口的那句（过了这阵就没意义，所以过期即弃）
 *   pending  答应过 / 想接着说的话头
 * 来源唯一：桥接 socialV2 状态里的 pendingThoughts（自带 expiresAt，直接透传）。
 */
export const WORKING_KINDS = Object.freeze({
  unsaid: '没说出口的',
  pending: '待接的话头',
});

export const DEFAULT_WORKING_CONFIG = Object.freeze({
  enabled: false,          // 灰度纪律：默认关
  ttlHours: 36,            // 默认过期时间（超过就丢，不进归档）
  maxItems: 30,            // 条数上限（超了丢最旧的）
  maxChars: 600,           // 注入预算
  maxItemsInjected: 8,     // 一次最多注入几条
  budgetBlock: 'working',  // 归 prompt-budget 的哪一档
});

const clampInt = (v, fb, lo, hi) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};

export function normalizeWorkingConfig(input) {
  const d = DEFAULT_WORKING_CONFIG;
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  return {
    enabled: raw.enabled === true,
    ttlHours: Math.max(1, Number(raw.ttlHours) || d.ttlHours),
    maxItems: clampInt(raw.maxItems, d.maxItems, 1, 200),
    maxChars: clampInt(raw.maxChars, d.maxChars, 100, 4000),
    maxItemsInjected: clampInt(raw.maxItemsInjected, d.maxItemsInjected, 1, 40),
    budgetBlock: typeof raw.budgetBlock === 'string' ? raw.budgetBlock.slice(0, 24) : d.budgetBlock,
  };
}

/**
 * 规整一条工作台条目。
 * @returns {{ ok, item, reason }}
 */
export function normalizeWorkingItem(input, { now = Date.now(), config = {} } = {}) {
  const cfg = normalizeWorkingConfig(config);
  const src = input && typeof input === 'object' ? input : {};
  const text = String(src.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!text) return { ok: false, item: null, reason: 'empty' };
  const kind = Object.prototype.hasOwnProperty.call(WORKING_KINDS, src.kind) ? src.kind : 'unsaid';
  const at = Number(src.at) > 0 ? Number(src.at) : now;
  const ttl = Number(src.ttlHours) > 0 ? Number(src.ttlHours) : cfg.ttlHours;
  return {
    ok: true,
    reason: '',
    item: {
      id: String(src.id ?? `wk_${at}_${Math.random().toString(36).slice(2, 8)}`).slice(0, 48),
      kind,
      text,
      at,
      expiresAt: at + ttl * 3_600_000,
      meta: (src.meta && typeof src.meta === 'object') ? src.meta : {},
    },
  };
}

/**
 * [localpatch:working-from-thoughts] 适配层：把桥接的 `pendingThoughts`
 * 直接映射成工作台条目（2026-12-10，配合 PC 端「不另养 state」的裁决）。
 *
 * 为什么需要它：裁决是「方向让 bridge 改调 selectWorkingForInjection，而不是另建
 * working.json」。那 bridge 就得把手上已有的 pendingThoughts 转成条目——
 * 逐字段手拼最容易漏 expiresAt（两套过期规则迟早漂），所以在这里给一个固定映射。
 *
 * 语义：pendingThoughts 天然就是「想说还没说」→ 默认 kind='unsaid'。
 * 真要区分「答应过要问」的那种，调用方显式传 kind='pending'。
 *
 * @param {Array<{text, at?, expiresAt?, kind?}>} thoughts
 * @returns {Array} 已规整的条目（空文本丢弃；缺 at 用 now；缺 expiresAt 用 ttlHours）
 */
export function fromPendingThoughts(thoughts = [], { now = Date.now(), config = {}, defaultKind = 'unsaid' } = {}) {
  const cfg = normalizeWorkingConfig(config);
  const out = [];
  for (const t of Array.isArray(thoughts) ? thoughts : []) {
    if (!t) continue;
    const text = String(t.text ?? '').trim();
    if (!text) continue;
    const at = Number(t.at) > 0 ? Number(t.at) : now;
    const expiresAt = Number(t.expiresAt) > 0 ? Number(t.expiresAt) : at + cfg.ttlHours * 3_600_000;
    const r = normalizeWorkingItem({ id: t.id, kind: t.kind ?? defaultKind, text, at, expiresAt }, { now, config: cfg });
    if (!r.ok) continue;
    // normalizeWorkingItem 按 ttlHours 重算 expiresAt；这里要保留桥接给的原值
    out.push({ ...r.item, expiresAt });
  }
  return out;
}

/**
 * 清一遍工作台：过期即弃（不归档、不留底），超量丢最旧。
 * @returns {{ kept: Array, dropped: Array<{id, reason}> }}
 */
export function pruneWorkingItems(items = [], { now = Date.now(), config = {} } = {}) {
  const cfg = normalizeWorkingConfig(config);
  const list = (Array.isArray(items) ? items : []).filter((x) => x && typeof x === 'object');
  const kept = [];
  const dropped = [];
  for (const item of list) {
    const exp = Number(item.expiresAt) || 0;
    if (exp > 0 && exp <= now) { dropped.push({ id: String(item.id ?? ''), reason: 'expired' }); continue; }
    kept.push(item);
  }
  kept.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0)); // 新的在前
  while (kept.length > cfg.maxItems) {
    const gone = kept.pop();
    dropped.push({ id: String(gone?.id ?? ''), reason: 'over-cap' });
  }
  return { kept, dropped };
}

/**
 * 同类覆盖：同一个 kind 只保留最新一条（「在聊什么」本来就只有一件事）。
 * 为什么：不这么做会攒出一串过期话题，正是她说的「留着只会脏」。
 */
export function collapseWorkingByKind(items = []) {
  const latest = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue;
    const k = String(it.kind ?? 'topic');
    const prev = latest.get(k);
    if (!prev || (Number(it.at) || 0) >= (Number(prev.at) || 0)) latest.set(k, it);
  }
  return [...latest.values()].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
}

/**
 * 选本轮注入的工作台条目（受预算）。
 * 优先级：在聊什么 > 没说出口的 > 待接的话头 > 临时情绪
 * @returns {{ text, items, chars, dropped, block }}
 */
export function selectWorkingForInjection(items = [], { now = Date.now(), config = {} } = {}) {
  const cfg = normalizeWorkingConfig(config);
  if (!cfg.enabled) return { text: '', items: [], chars: 0, dropped: [], block: cfg.budgetBlock };
  const { kept } = pruneWorkingItems(items, { now, config: cfg });
  const collapsed = collapseWorkingByKind(kept);
  const order = { unsaid: 0, pending: 1 };
  collapsed.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  const picked = [];
  let used = 0;
  for (const it of collapsed) {
    if (picked.length >= cfg.maxItemsInjected) break;
    const line = `· ${WORKING_KINDS[it.kind] ?? '此刻'}：${it.text}`;
    if (used + line.length + 1 > cfg.maxChars) break;
    picked.push({ ...it, line });
    used += line.length + 1;
  }
  if (!picked.length) return { text: '', items: [], chars: 0, dropped: [], block: cfg.budgetBlock };
  return {
    text: picked.map((p) => p.line).join('\n'),
    items: picked,
    chars: used,
    dropped: collapsed.slice(picked.length).map((x) => ({ id: String(x.id ?? ''), reason: 'budget' })),
    block: cfg.budgetBlock,
  };
}
