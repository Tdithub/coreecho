// [localpatch:self-memory] 她自己写的记忆层（2026-12-09 用户确认「我们好像有」→ 正式登记）。
//
// 背景：我们其实早就有几层「她亲自动笔」的记忆，但散在 bridge 的各处读文件里，
// 没有登记成概念——于是注入预算不认识它、检索不认识它、设计稿里也查不到。
// 对照 dsh-world 的 room/note.md + 日记 + 认识页 + 我.md，我们的差异清楚了：
//
//   ✅ 已有：日记（write_diary/read_diary）、自述（self.md）、房间笔记（room/ 下的文件）
//   ⚠️ 半有：自述只能靠通用 write_file 改（没有专用工具，容易写坏结构）
//            房间笔记没有条数上限、没有时间戳格式（dsh-world 是 80 条 + 插件加时间）
//   ❌ 缺：认识页（对人和事的理解，一主题一页、[[双链]]）—— 这是 dsh-world 最独特的一层
//   ⚠️ 不是她写的：leaves.json（系统按使用次数算）、日签摘要（生成）、认知块（计算）
//
// 本模块只做「登记 + 规整」：谁是自写层、注入归哪个预算档、能不能被检索、
// 写入时的格式规整与上限。文件 IO 归宿主（P7）。

export const SELF_MEMORY_VERSION = 1;

/** 「谁写的」——这个字段决定一个层能不能被算出来的东西覆盖。 */
export const SELF_MEMORY_AUTHORS = Object.freeze({
  her: '她自己动笔',        // 只能她写，系统不替她写（也不改写）
  system: '系统计算',        // 系统算出来给她看，她不签收
  generated: '生成/摘要',    // 模型或流程总结出来的
});

/**
 * 自写层登记表。
 *   inject    : 是否进提示词
 *   budget    : 归 core/prompt-budget.js 的哪个块（决定它占多少）
 *   findable  : 她主动检索时是否可达（memoryFind）
 *   maxNotes  : 条数上限（null = 不限）
 *   maxChars  : 单条字符上限
 */
export const SELF_MEMORY_LAYERS = Object.freeze({
  diary: Object.freeze({
    id: 'diary', label: '日记', author: 'her',
    inject: true, budget: 'misc', findable: true,
    maxNotes: null, maxChars: 4000,
    note: '一天一篇，长期记忆。工具：write_diary / read_diary',
  }),
  self: Object.freeze({
    id: 'self', label: '自述「我」', author: 'her',
    // 2026-12-09 用户判定（m04821）：「以日记为准，我们还有认知模型，这个功能有点重复了」
    //   → 撤出注入（inject:false）、也不再有专用写入口的需要：日记记经历、认知模型给身份，
    //   self.md 不再是「她自写的必经一层」。文件与登记保留，只为将来检索/考古时认得出它是什么。
    inject: false, retired: true, budget: 'misc', findable: true,
    maxNotes: null, maxChars: 5000,
    note: '已撤：与日记+认知模型（self-model）重复，注入读盘已删（bridge selfPromptLine 一并删）',
  }),
  room: Object.freeze({
    id: 'room', label: '房间笔记', author: 'her',
    // [localpatch:room-not-injected] 2026-12-09：正文**不进注入**，只注入目录（文件名列表）。
    //   原因：她的房间册子里放着必须藏起来的东西（暗号答案、只对自己说的话）。
    //   一旦有人把 room 正文接进提示词，暗号就公开了 —— 这是硬边界，不是省字。
    //   她要看正文：自己去读（read_file / 册子），或由 memory_find 检索命中后按需打开。
    inject: false, budget: 'misc', findable: true,
    maxNotes: 80, maxChars: 200,
    note: '随手记（好奇心笔记、答应过的事、暗号册子）。正文只读不注入；dsh-world 是插件加时间戳 + 80 条上限',
  }),
  // ── 以下不是她写的，登记是为了让「谁写的」这件事一眼可查 ──
  leaves: Object.freeze({
    id: 'leaves', label: '最近常干的', author: 'system',
    inject: true, budget: 'misc', findable: false,
    maxNotes: null, maxChars: 300,
    note: '系统按使用次数算出来的，不是她的记忆',
  }),
  digest: Object.freeze({
    id: 'digest', label: '日签摘要', author: 'generated',
    inject: true, budget: 'misc', findable: true,
    maxNotes: null, maxChars: 200,
    note: '【昨天】/【这周】——生成物，不经过记忆修复会带重复（见 text-repair）',
  }),
});

export const SELF_MEMORY_LAYER_IDS = Object.freeze(Object.keys(SELF_MEMORY_LAYERS));

/** 只返回「她自己写的」那些层。 */
export function herWrittenLayers() {
  return SELF_MEMORY_LAYER_IDS.filter((id) => SELF_MEMORY_LAYERS[id].author === 'her');
}

export function layerOf(id) {
  const key = String(id ?? '').trim();
  return SELF_MEMORY_LAYERS[key] ?? null;
}

const clampInt = (v, fb, lo, hi) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};

// ══════════════════════════════════════════════════════════════════════════
// [localpatch:diary-positioning] 日记的定位（2026-12-09 用户修正）
//
// 用户原话：「日记应该是每天的总结，是她精确的记忆，是她能自己翻的记忆档案」
//
// 所以三条口径：
//   ① 一天一篇：以**日期**为主键（不是 append 的碎片流）——她要能翻到「12-07 那天」
//   ② 精确优先：记事实（谁说了什么、做了什么、结果如何），不是心情随笔；
//      心情可以带一句，但不能替代事实
//   ③ 可翻的档案：按日期区间读得到（read_diary 支持 since/until）、能被检索命中
//
// 与其他两层分工（别互相抢）：
//   日记   = 当天完整、精确     （她写，一天一篇，事实层）
//   整理稿 = 跨几天的提炼       （她写，锚点只给标题，理解层）
//   digest = 系统生成的摘要     （author: generated）——与日记重复，应降级为线索或退役
// ══════════════════════════════════════════════════════════════════════════

/** 本地日历日期键（YYYY-MM-DD）；与 memory-card 的 todayKey 同口径。 */
export function dayKeyOf(ts = Date.now()) {
  const d = new Date(Number(ts) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const DIARY_CUE = Object.freeze({
  minGapHours: 6,   // 同一天最多提醒一次（跨天后的第一次才提）
  lookbackDays: 1,  // 只补「昨天」那一篇，不翻旧账
});

/** 提示里最多摆几段她自己写过的小标题当回忆线索（多了就成了布置作业）。 */
const DiaryCueHints = 3;

/**
 * [localpatch:diary-cue] 跨天 → 该不该提示她补写昨天那篇日记。
 *
 * 为什么要有：日记定位是「每天一篇的档案」，但没有任何机制提醒她——
 * 真机跑了一个多月只有 2 篇，说明「没人叫她写」就等于「不会写」。
 *
 * 与会话整理的区别（别混）：
 *   日记      按**天**：昨天有没有一篇（事实层，补漏）
 *   会话整理  按**会话结束**：这段聊完有没有写（理解层，即时）
 * @param {{now, entries, lastCueAt, config}} t
 * @returns {{cue:boolean, reason:string, day:string, line:string}}
 */
export function dayRolloverDiaryCue({ now = Date.now(), entries = [], pages = [], lastCueAt = 0, config = {} } = {}) {
  const cfg = { ...DIARY_CUE, ...(config && typeof config === 'object' ? config : {}) };
  const at = Number(now) || Date.now();
  const days = groupDiaryByDay(entries);
  const written = new Set(days.map((d) => d.day));
  const lookback = Math.max(1, Math.floor(Number(cfg.lookbackDays) || 1));
  for (let i = 1; i <= lookback; i += 1) {
    const day = dayKeyOf(at - i * 86_400_000);
    if (written.has(day)) continue;
    // 同一天内只提醒一次（按 lastCueAt 所在日历日判）
    if (dayKeyOf(Number(lastCueAt) || 0) === dayKeyOf(at) && Number(lastCueAt) > 0) {
      return { cue: false, reason: 'already-cued-today', day, line: '' };
    }
    // [2026-12-11 用户追加] 日记也别变成任务；并且**让她看自己写过的锚点来写**——
    //   用那天自己的整理稿标题当回忆线索，比空手想更自然。
    const hints = (Array.isArray(pages) ? pages : [])
      .filter((pg) => pg && String(pg.title ?? '').trim())
      .filter((pg) => {
        const at = Date.parse(pg.createdAt ?? '') || Number(pg.at) || 0;
        return !at || dayKeyOf(at) === day;   // 优先那天的；没有就退回最近几篇
      })
      .slice(0, DiaryCueHints)
      .map((pg) => String(pg.title).trim().slice(0, 24));
    const fallback = hints.length ? hints : (Array.isArray(pages) ? pages : [])
      .filter((pg) => pg && String(pg.title ?? '').trim())
      .slice(-DiaryCueHints)
      .map((pg) => String(pg.title).trim().slice(0, 24));
    const line = fallback.length
      ? `【${day} 那天还空着】不用急着补。翻到这几段你自己写过的：`
        + `${fallback.map((t) => `「${t}」`).join('')}——想起什么就随手记两句。`
        + '不想写就放着，哪天想起来了再说。'
      : `【${day} 那天还空着】不用急着补。想起什么就随手记两句，`
        + '以后翻回来能认出那天就够了；不想写就放着。';
    return {
      cue: true,
      reason: 'missing-day',
      day,
      hints: fallback,
      line,
    };
  }
  return { cue: false, reason: 'all-written', day: '', line: '' };
}

/**
 * 把日记条目按「天」归拢成档案：一天一篇。
 * @param {Array<{at,text,mood?,tags?}>} entries
 * @returns {Array<{day, entries, text, chars, mood, tags}>} 按日期升序（旧→新）
 */
export function groupDiaryByDay(entries = []) {
  const map = new Map();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e) continue;
    const text = String(e.text ?? '').trim();
    if (!text) continue;
    const at = Date.parse(e.at ?? '') || Number(e.at) || 0;
    const day = dayKeyOf(at || Date.now());
    if (!map.has(day)) map.set(day, { day, entries: [], mood: '', tags: new Set() });
    const bucket = map.get(day);
    bucket.entries.push({ at, text });
    if (!bucket.mood && e.mood) bucket.mood = String(e.mood).slice(0, 80);
    for (const t of Array.isArray(e.tags) ? e.tags : []) bucket.tags.add(String(t).slice(0, 24));
  }
  return [...map.values()]
    .sort((a, b) => (a.day < b.day ? -1 : 1))
    .map((b) => {
      const text = b.entries.map((x) => x.text).join('\n');
      return { day: b.day, entries: b.entries, text, chars: text.length, mood: b.mood, tags: [...b.tags] };
    });
}

/**
 * 选注入用的日记：最近 N 天，按天给出，受字符预算。
 * 为什么只给最近几天：日记是「档案」，全文按需翻（read_diary / memory_find），
 * 每轮塞整本会挤掉最近上下文——这正是注入体积的老问题。
 * @returns {{ text: string, days: string[], chars: number, omitted: number }}
 */
export function renderDiaryDigest(entries = [], { days = 2, maxChars = 800, now = Date.now() } = {}) {
  const want = Math.max(1, Math.floor(Number(days) || 2));
  const limit = Math.max(80, Math.floor(Number(maxChars) || 800));
  const all = groupDiaryByDay(entries);
  const picked = all.slice(-want);
  if (!picked.length) return { text: '', days: [], chars: 0, omitted: 0 };
  const blocks = [];
  let used = 0;
  for (const d of [...picked].reverse()) { // 新的在前
    const head = `${d.day}`;
    const body = d.text.length > 240 ? `${d.text.slice(0, 239)}…` : d.text;
    const line = `【${head}】${body}`;
    if (used + line.length + 1 > limit) break;
    blocks.push(line);
    used += line.length + 1;
  }
  return {
    text: blocks.join('\n'),
    days: picked.map((d) => d.day),
    chars: used,
    omitted: Math.max(0, all.length - picked.length),
  };
}

// ⚠️ [2026-12-10 裁决] 下面两个函数（normalizeSelfWrite / planSelfNoteRetention）
//   是「房间笔记写入规整 + 80 条上限」的**参考实现，未被采用**。
//   实机上这件事由 `plugins/coreecho/lib/room-tidy.js` 做（超 80 条搬进 _归档/，只搬不删），
//   已在跑且有测试。**不要把它们接线回去**——否则同一件事两份口径，
//   上限值和搬运策略会漂（这正是 PITFALLS 里「双份口径」那一类）。
//   保留原因：单测口径 + 万一将来要挪进 core 时有参照。
/**
 * 规整一条自写层的写入内容（类比 dsh-world 的 note_add）。
 * @param {string} layerId 层 id
 * @param {string} text 她要写的内容
 * @param {object} [opts]
 * @param {number} [opts.now]
 * @param {(ms:number)=>string} [opts.formatTime] 时间格式化（默认本地 YYYY-MM-DD HH:mm）
 * @param {boolean} [opts.stamp] 是否加时间前缀（room 层默认加；diary/self 不加，它们自带结构）
 * @returns {{ ok: boolean, line: string, reason: string, layer: object|null }}
 */
export function normalizeSelfWrite(layerId, text, opts = {}) {
  const layer = layerOf(layerId);
  if (!layer) return { ok: false, line: '', reason: 'unknown-layer', layer: null };
  if (layer.author !== 'her') return { ok: false, line: '', reason: 'not-her-layer', layer };
  const raw = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return { ok: false, line: '', reason: 'empty', layer };
  if (raw.length > layer.maxChars) {
    // 不静默截断：告诉她哪一条超了（dsh-world 也是整次不记 + 说明）
    return { ok: false, line: '', reason: `too-long:${raw.length}>${layer.maxChars}`, layer };
  }
  let line = raw;
  const wantStamp = opts.stamp !== undefined ? opts.stamp === true : layerId === 'room';
  if (wantStamp) {
    const now = Number(opts.now) || Date.now();
    const fmt = typeof opts.formatTime === 'function' ? opts.formatTime : defaultStamp;
    line = `${fmt(now)} ${line}`;
  }
  return { ok: true, line, reason: '', layer };
}

function defaultStamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 房间笔记超出上限时，返回该移入归档的最早几条（宿主负责搬）。
 * @param {string[]} lines 现有笔记行（新→旧或旧→新由调用方保证：这里假定**旧在前**）
 * @returns {{ keep: string[], retire: string[], overflow: number }}
 */
export function planSelfNoteRetention(lines, { layerId = 'room' } = {}) {
  const layer = layerOf(layerId);
  const cap = layer && layer.maxNotes ? layer.maxNotes : Infinity;
  const list = Array.isArray(lines) ? lines.map((l) => String(l ?? '')).filter(Boolean) : [];
  if (!Number.isFinite(cap) || list.length <= cap) {
    return { keep: list, retire: [], overflow: 0 };
  }
  const overflow = list.length - cap;
  return { keep: list.slice(overflow), retire: list.slice(0, overflow), overflow };
}

// ⚠️ [2026-12-10 裁决] selectSelfMemoryLayers 同样是**参考实现，未接线**。
//   桥接不按「层」取，而是直接读具体文件（persona.md / self.md / 日记 / 房间），
//   因为每一层都有自己的读数与场景门（self_write 只在有授权时、日记只在睡前，
//   见 notes.js 的 scene 分流）。用「层的清单」去选，等于把场景门摊平成一张表。
//   保留原因：单测口径 + 将来若真要做「按层统一注入」时的参照。**别接线回去**。
/**
 * 选择本轮要注入的自写层（按 budget 归口 + 开关）。
 * @returns {{ layers: Array<{id,label,budget,chars}>, totalChars: number }}
 */
export function selectSelfMemoryLayers({ contents = {}, exclude = [], author = 'her' } = {}) {
  const layers = [];
  let totalChars = 0;
  const skip = new Set((Array.isArray(exclude) ? exclude : []).map(String));
  for (const id of SELF_MEMORY_LAYER_IDS) {
    const layer = SELF_MEMORY_LAYERS[id];
    if (!layer.inject) continue;
    if (skip.has(id)) continue;
    if (author && layer.author !== author && layer.author !== 'her') {
      // 作者过滤：默认只给「她自己写的」；传 author:'*' 拿全部
      if (author !== '*') continue;
    }
    const text = String(contents[id] ?? '');
    if (!text) continue;
    layers.push({ id, label: layer.label, budget: layer.budget, chars: text.length });
    totalChars += text.length;
  }
  return { layers, totalChars };
}
