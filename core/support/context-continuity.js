// [core-support] 非设计稿机制：设计文稿里「连续性 / 压缩 / 上下文」无对应章节，
// 属对话工程（小上下文模型的可还原压缩），不是记忆机制——进 core/support/，机制层不许 import。
// 归位理由（2026-12-02 W3）：原 src/context-continuity.js 是 3788 B 实体实现，违反 R1 的 shim 约定。
// 语义红线（照抄设计稿「摘要不是事实」的精神，也是本模块存在的理由）：
//   压缩自述 ≠ 客观事实，任务假设 ≠ 真意图，摘要不得自动变成立场或记忆权重。
//   原文只要还在，expandContext 永远优先还原原文，摘要不做替代。

const MAX_TURNS = 2000;
const MAX_TEXT = 30000;

export function createContextArchive({ sessionKey = '', now = Date.now() } = {}) {
  return { version: 1, sessionKey: String(sessionKey), createdAt: Number(now), updatedAt: Number(now), turns: [], journal: null, intent: null, tools: [] };
}

export function appendContextTurn(archive, turn, now = Date.now()) {
  const base = archive && typeof archive === 'object' ? archive : createContextArchive({ now });
  const item = { id: String(turn?.id ?? `${now}-${base.turns.length}`), role: String(turn?.role ?? 'unknown'), text: String(turn?.text ?? '').slice(0, MAX_TEXT), at: Number(turn?.at ?? now), channel: String(turn?.channel ?? ''), scope: String(turn?.scope ?? 'shared') };
  return { ...base, turns: [...(Array.isArray(base.turns) ? base.turns : []), item].slice(-MAX_TURNS), updatedAt: Number(now) };
}

/** Validate model-produced compression. Quotes must be exact source text. */
export function validateCompression(archive, proposal) {
  const turns = Array.isArray(archive?.turns) ? archive.turns : [];
  const source = turns.map((turn) => turn.text).join('\n');
  const journal = typeof proposal?.journal === 'string' ? proposal.journal.slice(0, 4000) : '';
  const intent = typeof proposal?.intent === 'string' ? proposal.intent.slice(0, 1000) : '';
  const quotes = Array.isArray(proposal?.quotes) ? proposal.quotes : [];
  const validQuotes = quotes.filter((quote) => typeof quote === 'string' && quote && source.includes(quote)).slice(0, 30);
  return { status: journal || intent || validQuotes.length ? 'ok' : 'empty', journal: journal ? { text: journal, kind: 'compressed-self-report', status: 'unreviewed' } : null, intent: intent ? { text: intent, kind: 'task-hypothesis', status: 'unreviewed' } : null, quotes: validQuotes.map((text) => ({ text, kind: 'source-excerpt', verified: true })), droppedQuotes: quotes.length - validQuotes.length, sourceTurnCount: turns.length };
}

export function compressContext(archive, { summarize } = {}) {
  if (typeof summarize !== 'function') return { status: 'model-unavailable', archive };
  const payload = { system: '生成可还原上下文压缩 JSON。journal 是第一人称压缩自述，不是客观事实；intent 是任务假设；quotes 必须逐字引用输入。不要新增事实。', turns: Array.isArray(archive?.turns) ? archive.turns.slice(-MAX_TURNS) : [] };
  let proposal;
  try { proposal = summarize(payload); } catch { return { status: 'model-error', archive }; }
  const checked = validateCompression(archive, proposal);
  return { status: checked.status, archive: { ...archive, journal: checked.journal, intent: checked.intent, updatedAt: Date.now() }, checked };
}

/**
 * 异步版：模型调用天然是 Promise（src/bridge/llm-line.js 的 complete 就是 async）。
 * 为什么不合并进 compressContext：那个槽位是被同步 try/catch 调用的（见上），把 async 塞进去
 * 只会得到一句 "[object Promise]" 悄悄通过校验——宁可两个入口，也不做一个会静默错的入口。
 * 语义与同步版完全一致：不新增事实、引文必须逐字、摘要不改立场与记忆权重。
 */
export async function compressContextAsync(archive, { summarize } = {}) {
  if (typeof summarize !== 'function') return { status: 'model-unavailable', archive };
  const payload = { system: '生成可还原上下文压缩 JSON。journal 是第一人称压缩自述，不是客观事实；intent 是任务假设；quotes 必须逐字引用输入。不要新增事实。', turns: Array.isArray(archive?.turns) ? archive.turns.slice(-MAX_TURNS) : [] };
  let proposal;
  try { proposal = await summarize(payload); } catch { return { status: 'model-error', archive }; }
  const checked = validateCompression(archive, proposal);
  return { status: checked.status, archive: { ...archive, journal: checked.journal, intent: checked.intent, updatedAt: Date.now() }, checked };
}

/** Expand original turns; summaries are never a substitute when source exists. */
export function expandContext(archive, { from = 0, to = Infinity } = {}) {
  const turns = Array.isArray(archive?.turns) ? archive.turns.slice(Math.max(0, from), Math.min(archive.turns.length, to)) : [];
  return { text: turns.map((turn) => `${turn.role}: ${turn.text}`).join('\n'), turns };
}

export function appendToolLedger(archive, entry, now = Date.now()) {
  const item = { id: String(entry?.id ?? `${now}-${(archive?.tools || []).length}`), tool: String(entry?.tool ?? ''), args: entry?.args ?? {}, result: String(entry?.result ?? '').slice(0, MAX_TEXT), ok: entry?.ok !== false, at: Number(entry?.at ?? now) };
  return { ...archive, tools: [...(Array.isArray(archive?.tools) ? archive.tools : []), item].slice(-200), updatedAt: Number(now) };
}

export function promptContext(archive, { maxChars = 8000, includeJournal = true, includeIntent = true } = {}) {
  const parts = [];
  if (includeJournal && archive?.journal?.text) parts.push(`【压缩自述·未审阅】\n${archive.journal.text}`);
  if (includeIntent && archive?.intent?.text) parts.push(`【任务假设·未审阅】\n${archive.intent.text}`);
  const expanded = expandContext(archive).text;
  if (expanded) parts.push(`【最近原文】\n${expanded}`);
  return parts.join('\n\n').slice(-Math.max(100, Number(maxChars) || 8000));
}
