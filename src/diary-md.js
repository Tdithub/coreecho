// [localpatch:diary-one-archive] 2026-12-10 日记定位接线（docs/cases/2026-12-09-diary-positioning.md §四）
//
// 要守的规矩（用户的话）：日记是**她一天一篇的精确档案**，以日期为主键，她自己能翻。
//
// 改之前的实况（查过，别信猜的）：
//   · 真正在用的是 `<角色包>/bili/whale-diary.md` —— `## YYYY-MM-DD` 分节 markdown，
//     11-12 一直写到 12-09，由 bili_diary 那支笔写；bridge 的 diaryPromptLine 也只读它。
//   · coreecho 自己的 write_diary / read_diary 走 `<memory>/diary.jsonl`，
//     那个文件全盘都不存在——这支笔从注册起就没人用过，等于第二套空转的存储。
// 于是「两套存储」不是要合并两份数据，而是**两支笔指向同一本**：这里给出 markdown 那本的
// 纯函数读写（解析 / 追加到当天 / 按日期区间取），jsonl 老路径留给老测试，不再进注入。
//
// 为什么不直接把 markdown 改成 jsonl：那本里有她 158 行的真话，且 bili_diary 工具在写它；
// 谁动格式谁就得同时改隔壁插件，风险比收益大。markdown 一天一节，本来就是「一天一篇」。

/** 日期节标题：`## 2026-12-09`。只认 H2，`### 表格` 之类的小节属于当天正文的一部分。 */
const DAY_HEAD = /^##[ \t]+(\d{4}-\d{2}-\d{2})[ \t]*$/gm;

/** 她日记里那些「记账用」的占位行，不是她的话，注入时不该占字数。 */
const NOISE_LINE = /^\s*[（(][^）)]*(打卡表|已归档)[^）)]*[）)]\s*$/;

function squash(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => !NOISE_LINE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 解析整本 markdown 日记。
 * @param {string} raw 文件原文
 * @returns {Array<{day:string, at:string, text:string}>} 按文件顺序（旧的在前）
 *   `at` 取当天正午（本地时区），给 groupDiaryByDay / renderDiaryDigest 这类按 `at` 分天的函数用；
 *   取正午而不是 0 点，是为了避免任何时区换算把 23:30 的日记挪到次日。
 */
export function parseDiaryMarkdown(raw) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n');
  const heads = [...text.matchAll(DAY_HEAD)];
  const out = [];
  for (let i = 0; i < heads.length; i += 1) {
    const day = heads[i][1];
    const start = heads[i].index + heads[i][0].length;
    const end = i + 1 < heads.length ? heads[i + 1].index : text.length;
    const body = squash(text.slice(start, end));
    if (!body) continue; // 空的日期节不算一篇（占位不算「记过」）
    out.push({ day, at: `${day}T12:00:00`, text: body });
  }
  return out;
}

/** 一天一篇：把多段正文合成同一篇（同一节里她写了几段也还在一篇里）。 */
export function diaryDayOf(entries = []) {
  const map = new Map();
  for (const e of Array.isArray(entries) ? entries : []) {
    const day = String(e?.day ?? '').slice(0, 10);
    const body = squash(e?.text);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !body) continue;
    const prev = map.get(day);
    map.set(day, {
      day,
      at: `${day}T12:00:00`,
      text: prev ? `${prev.text}\n${body}` : body,
    });
  }
  return [...map.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

/**
 * 把一段正文追加到「当天那一篇」。
 * 当天已有节 → 追加到该节末尾（不新开节，一天只有一篇）；没有 → 在文件末尾新开一节。
 * @param {string} raw 原文
 * @param {{day:string, text:string, heading?:string}} input
 * @returns {{ text:string, created:boolean }}
 */
export function appendDiaryMarkdown(raw, { day, text, heading } = {}) {
  const body = squash(text);
  const d = String(day ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !body) return { text: String(raw ?? ''), created: false };
  let src = String(raw ?? '').replace(/\r\n/g, '\n');
  // 隔离行：她自己的每一段之间留一个空行，读起来才是「一篇」而不是一堆行。
  const block = `${body}\n`;
  const heads = [...src.matchAll(DAY_HEAD)];
  const hit = heads.find((m) => m[1] === d);
  if (!hit) {
    const tail = src.endsWith('\n') || !src ? src : `${src}\n`;
    return { text: `${tail}${tail.endsWith('\n\n') || !tail.trim() ? '' : '\n'}## ${d}\n\n${block}`, created: true };
  }
  const idx = heads.indexOf(hit);
  const sectionStart = hit.index + hit[0].length;
  const sectionEnd = idx + 1 < heads.length ? heads[idx + 1].index : src.length;
  const section = src.slice(sectionStart, sectionEnd);
  const trimmed = section.replace(/\s+$/, '');
  const merged = `${trimmed}${trimmed.trim() ? '\n\n' : '\n'}${block}\n`;
  return { text: src.slice(0, sectionStart) + merged + src.slice(sectionEnd), created: false };
}

/** 读文件 → 条目（文件不存在返回空，不抛）。 */
export function readDiaryMarkdown(file, fsMod) {
  try {
    return parseDiaryMarkdown(fsMod.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

/**
 * 按日期区间取日记（「可翻的档案」那条）。
 * @param {Array<{day,at,text}>} entries
 * @param {{since?:string|number, until?:string|number, maxEntries?:number}} opt
 *   since / until 接受 `YYYY-MM-DD` 或毫秒；`until` 含当天整天。
 * @returns {Array<{day,at,text}>} 新的在前
 */
export function sliceDiaryEntries(entries = [], { since = '', until = '', maxEntries = 50 } = {}) {
  const dayOf = (v, fallback) => {
    const s = String(v ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const ms = Number(s);
    if (Number.isFinite(ms) && ms > 0) {
      const dt = new Date(ms);
      const p = (n) => String(n).padStart(2, '0');
      return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
    }
    return fallback;
  };
  const from = dayOf(since, '');
  const to = dayOf(until, '');
  const list = diaryDayOf(entries).filter((e) => (!from || e.day >= from) && (!to || e.day <= to));
  const cap = Math.max(1, Math.floor(Number(maxEntries) || 50));
  return list.slice(-cap).reverse(); // 新的在前：翻档案时先看到最近的
}

/** 把一条日记写进 markdown（读-拼-写；先写临时文件再改名，崩了不留半本）。 */
export function appendDiaryMarkdownFile(file, { text, day, now = Date.now() } = {}, fsMod, pathMod) {
  const d = String(day ?? '').slice(0, 10) || dayKeyLocal(now);
  let raw = '';
  try { raw = fsMod.readFileSync(file, 'utf8'); } catch { raw = ''; }
  const { text: next, created } = appendDiaryMarkdown(raw, { day: d, text });
  const header = raw.trim() ? '' : '# 鲸鱼日记 · 公开那本\n';
  const body = header ? `${header}\n${next.trim()}\n` : next;
  fsMod.mkdirSync(pathMod.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${now}`;
  fsMod.writeFileSync(tmp, body, 'utf8');
  fsMod.renameSync(tmp, file);
  return { file, day: d, createdSection: created, chars: squash(text).length };
}

/** 本地日历日（YYYY-MM-DD）。与 core/self-memory.js 的 dayKeyOf 同口径，这里不 import core 免得绕一圈。 */
export function dayKeyLocal(ts = Date.now()) {
  const d = new Date(Number(ts) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
