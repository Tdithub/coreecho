/**
 * diary.js — 她的日记本（自我叙述层）。
 *
 * 定位：只提供「本子」（存储）和「笔」（读写原语），**不决定她何时写、写什么**。
 * 写不写、写多少、写什么，全由她自己（agent 运行时）决定——系统不设定时任务。
 *
 * 与 user-model 的关系：user-model 是她对「主人」的长期模型；diary 是她对「自己」的
 * 长期叙述（我经历了什么、我怎么感觉）。两者都是「她自述的跨会话沉淀」，故同为 src/ 工程层。
 *
 * 存储：`<char>/memory/diary.jsonl`（一行一条，append-only，像 full 档案）。
 * 纯函数、零 IO、依赖注入（fs / now / dir）。
 */
import path from 'node:path';

export const DIARY_VERSION = 1;

const iso = (t) => {
  const d = new Date(Number(t) || Date.now());
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};

const dateLabel = (at) => {
  const d = new Date(String(at ?? ''));
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear(); const m = String(d.getMonth() + 1).padStart(2, '0'); const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0'); const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${dd} ${hh}:${mm}`;
};

/** 日记文件路径：dir 缺省时用 prompts 目录兜底（与 user-model 的 userModelPath 同口径）。 */
export function resolveDiaryPath(paths) {
  const dir = paths && typeof paths === 'object' ? (paths.dir || (paths.promptQq ? path.dirname(paths.promptQq) : '')) : String(paths ?? '');
  return path.join(dir || '.', 'diary.jsonl');
}

/** 校验/规范化一条日记。空文本返回 null（空日记不写）。 */
export function normalizeDiaryEntry(input, now = Date.now()) {
  const text = String(input?.text ?? '').trim();
  if (!text) return null;
  return {
    at: iso(input?.at ?? now),
    text: text.slice(0, 2000),
    mood: input?.mood ? String(input.mood).slice(0, 80) : '',
    tags: Array.isArray(input?.tags) ? input.tags.map(String).slice(0, 8) : [],
  };
}

/** 读日记（按时间倒序，最多 maxEntries 条，可 since 过滤）。文件不存在返回空。 */
export function readDiary(paths, fsMod, { maxEntries = 50, since = 0 } = {}) {
  if (!fsMod?.readFileSync) return { ok: false, error: '缺少 fs.readFileSync 注入' };
  const file = resolveDiaryPath(paths);
  let raw = '';
  try { raw = String(fsMod.readFileSync(file, 'utf8') ?? ''); } catch { return { ok: true, entries: [], path: file }; }
  const entries = raw.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const sinceMs = Number(since) || 0;
  const filtered = entries.filter((e) => !sinceMs || (Date.parse(e.at) || 0) >= sinceMs);
  return { ok: true, entries: filtered.slice(-Math.max(1, Math.round(maxEntries) || 50)), path: file };
}

/** 追加一条日记（append-only，原子）。 */
export function appendDiaryEntry(paths, input, fsMod, now = Date.now()) {
  const entry = normalizeDiaryEntry(input, now);
  if (!entry) return { ok: false, error: '空日记不写' };
  if (!fsMod?.appendFileSync && !fsMod?.writeFileSync) return { ok: false, error: '缺少 fs 注入' };
  const file = resolveDiaryPath(paths);
  const line = `${JSON.stringify(entry)}\n`;
  fsMod.mkdirSync?.(path.dirname(file), { recursive: true });
  if (fsMod.appendFileSync) {
    fsMod.appendFileSync(file, line, 'utf8');
  } else {
    let existing = '';
    try { existing = String(fsMod.readFileSync(file, 'utf8') ?? ''); } catch {}
    fsMod.writeFileSync(file, existing + line, 'utf8');
  }
  return { ok: true, entry, path: file };
}

/** 渲染日记（最近 limit 条，超 maxChars 截断）。 */
export function renderDiary(entries, { maxChars = 2000, limit = 10 } = {}) {
  const list = (Array.isArray(entries) ? entries : []).slice(-Math.max(1, Math.round(limit) || 10));
  let out = list.map((e) => `- ${dateLabel(e?.at)}${e?.mood ? `（${e.mood}）` : ''}：${String(e?.text ?? '')}`).join('\n');
  const cap = Math.max(0, Math.round(maxChars) || 0);
  if (cap && out.length > cap) out = `${out.slice(0, cap - 1)}…`;
  return out;
}

/**
 * 「笔」—— 她可调用的两个工具（与 agent-toolbox 同契约：{ ok, result?, error? }）。
 * 宿主把 { fs, dir, now } 注进来即可；何时调用由她自己决定。
 */
export async function writeDiaryTool(args = {}, deps = {}) {
  const out = appendDiaryEntry(deps.dir, args, deps.fs, deps.now);
  return out.ok ? { ok: true, result: out.entry, meta: { path: out.path } } : { ok: false, error: out.error };
}

export async function readDiaryTool(args = {}, deps = {}) {
  const out = readDiary(deps.dir, deps.fs, { maxEntries: args?.limit, since: args?.since });
  if (!out.ok) return { ok: false, error: out.error };
  return { ok: true, result: renderDiary(out.entries, { limit: args?.limit, maxChars: args?.maxChars ?? 2000 }), meta: { path: out.path, count: out.entries.length } };
}
