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
