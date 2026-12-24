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
import { readDiaryMarkdown, appendDiaryMarkdownFile, sliceDiaryEntries } from './diary-md.js?rev=20261224-v51-correction-note-retry';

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
 *
 * [localpatch:diary-md] deps.file 有值 → 写 `bili/whale-diary.md`（一天一篇的 markdown 本子）；
 *   没有则走旧的 `diary.jsonl`。分叉的理由是定位文档 §四：两套存储并存时，
 *   她写的进 jsonl、注入读的是 md —— 写了她自己也看不见，等于白写。
 */
export async function writeDiaryTool(args = {}, deps = {}) {
  if (deps.file) {
    const text = String(args?.text ?? '').trim();
    if (!text) return { ok: false, error: '日记正文是空的，写点什么再记' };
    try {
      const out = appendDiaryMarkdownFile(deps.file, { text, day: args?.day, now: deps.now }, deps.fs, path);
      return {
        ok: true,
        result: { day: out.day, chars: out.chars, text: text.slice(0, 2000) },
        meta: { path: deps.file, format: 'markdown', createdSection: out.createdSection },
      };
    } catch (e) {
      return { ok: false, error: `写日记失败：${e?.message || e}` };
    }
  }
  const out = appendDiaryEntry(deps.dir, args, deps.fs, deps.now);
  return out.ok ? { ok: true, result: out.entry, meta: { path: out.path } } : { ok: false, error: out.error };
}

export async function readDiaryTool(args = {}, deps = {}) {
  // md 本子：一天一篇，按日期区间翻（since/until 都可选，新的在前）。
  if (deps.file) {
    const entries = readDiaryMarkdown(deps.file, deps.fs);
    const picked = sliceDiaryEntries(entries, { since: args?.since, until: args?.until, maxEntries: args?.limit });
    const maxChars = Math.max(120, Number(args?.maxChars) || 2000);
    const blocks = [];
    let used = 0;
    for (const e of picked) {
      const body = e.text.length > 600 ? `${e.text.slice(0, 600)}…` : e.text;
      const block = `【${e.day}】${body}`;
      if (blocks.length && used + block.length > maxChars) break;
      blocks.push(block);
      used += block.length;
    }
    return {
      ok: true,
      result: blocks.length ? blocks.join('\n') : '（这几天还没写过日记）',
      meta: { path: deps.file, format: 'markdown', count: blocks.length, days: entries.length },
    };
  }
  const out = readDiary(deps.dir, deps.fs, { maxEntries: args?.limit, since: args?.since });
  if (!out.ok) return { ok: false, error: out.error };
  return { ok: true, result: renderDiary(out.entries, { limit: args?.limit, maxChars: args?.maxChars ?? 2000 }), meta: { path: out.path, count: out.entries.length } };
}


/**
 * 日记冲动（软信号）：算「现在值不值得写一笔」，只做提示、不替她写。
 * 写不写仍是她的决定——这个函数只把「有值得记的事」这个念头递到她面前。
 */
export const DEFAULT_DIARY_IMPULSE = Object.freeze({
  strongEmotionThreshold: 0.6,        // 心境/情绪强度超过此值 → 冲动
  importantEventThreshold: 60,        // 今天有 importance ≥ 此值的记忆 → 值得记
  minIntervalMs: 6 * 3600 * 1000,     // 距上次写日记至少这么久才再提醒
  eveningHour: 21,                    // 晚 21 点后算「睡前/夜深」
  worthThreshold: 0.5,                // score ≥ 此值 → worthWriting
});

export function diaryImpulse({ mood = 0, recentRecords = [], lastDiaryAt = 0, now = Date.now(), config = DEFAULT_DIARY_IMPULSE } = {}) {
  const c = { ...DEFAULT_DIARY_IMPULSE, ...(config && typeof config === 'object' ? config : {}) };
  const reasons = [];
  let score = 0;
  const moodAbs = Math.abs(Number(mood) || 0);
  if (moodAbs >= c.strongEmotionThreshold) { score += 0.4; reasons.push('强情绪'); }

  const dayStart = new Date(now).setHours(0, 0, 0, 0);
  const list = Array.isArray(recentRecords) ? recentRecords : [];
  const today = list.filter((r) => (Date.parse(r?.createdAt) || 0) >= dayStart);
  const important = today.filter((r) => (Number(r?.importance) || 0) >= c.importantEventThreshold);
  const emotional = today.filter((r) => (Number(r?.eIntensity) || 0) >= c.strongEmotionThreshold);
  if (important.length) { score += 0.4; reasons.push(`重要事件 ${important.length} 件`); }
  else if (emotional.length) { score += 0.2; reasons.push(`情绪波动 ${emotional.length} 次`); }

  const sinceLast = Math.max(0, (Number(now) || Date.now()) - (Number(lastDiaryAt) || 0));
  if (sinceLast >= c.minIntervalMs) { score += 0.1; reasons.push('距上次已有一段'); }
  const hour = new Date(now).getHours();
  if (hour >= c.eveningHour || hour < 5) { score += 0.1; reasons.push('睡前/夜深'); }

  score = Math.min(1, Math.round(score * 100) / 100);
  const worthWriting = score >= c.worthThreshold;
  return { worthWriting, score, reasons, sinceLastMs: sinceLast, todayImportant: important.length, todayEmotional: emotional.length };
}

/** 把冲动渲染成一句提示，递到她面前（不命令、只提示）。 */
export function diaryPromptHint(impulse) {
  if (!impulse || impulse.worthWriting !== true) return '';
  const why = Array.isArray(impulse.reasons) && impulse.reasons.length ? `（${impulse.reasons.join(' + ')}）` : '';
  return `你现在有写日记的冲动吗${why}？如果想，就用 write_diary 记一笔；不想写也可以不写。`;
}
