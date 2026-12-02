// [localpatch:metacognition] 元认知：知识来源 source + 置信度 confidence（大纲 §10）。
// 纯函数零 IO，可离线单测；memory-card.js 只负责接线（存字段 / 检索乘权 / 命中回冲）。
//
// 沿用设计文档三条不变式：
//   ① 权重只看强度不看方向 —— confidence 也是「多可信」的强度，不是好坏。
//   ② 符号只调通路 —— 这里没有效价符号，只有「来源 → 初始置信度」的映射。
//   ③ 存储与检索分离 —— confidence 是存储侧字段，检索侧只乘进去，不改它本身。
//
// 来源语义（v19 设计文稿 §15：亲历0.9 > 图式0.8 > 推断0.6 > 转述0.4）：
//   来源决定「初始置信度」，输出端按 W×confidence 加权——低置信记忆对决策影响更小。
//   owner      主人亲口说 / 主人相关（0.95，CoreEcho 扩展，v19 四档里没有 owner；
//              保留项目原值，仍为最高——她记忆的主体 790/803 是主人对她说的话）
//   experience 直接经历（0.9，亲历，四档最高）
//   schema     图式抽象（0.8，反复确认过）—— 留给 P4 图式层，入库时暂不产生
//   inference  推断 / 脑补（0.6，自己猜的，低于图式）
//   social     别人转述 / 二手信息（0.4，最低——听说不如亲历/图式有分量）
//
// 分类优先级（从强到弱）：kind=owner（主人语录）→ kind=event（事件日志=亲历）→ 文本「主人/他说」
// → 转述词 → 推断词 → 兜底 experience。宁漏勿错、亲历优先、主人最重。
// 「跟我说/告诉我/他说」在 CoreEcho 里通常是主人直接对她说=亲历，已从转述词里去掉、并进 owner。

export const METACOGNITION_VERSION = 3;

export const KNOWLEDGE_SOURCES = Object.freeze(['experience', 'inference', 'social', 'schema', 'owner']);

/** 来源 → 初始置信度（v19 §15：亲历0.9 > 图式0.8 > 推断0.6 > 转述0.4）。
 *  [localpatch:metacognition-v19] owner 是 CoreEcho 扩展（主人语录），v19 四档无此源，保留原值 0.95。 */
export const DEFAULT_SOURCE_CONF = Object.freeze({
  owner: 0.95,
  experience: 0.9,
  schema: 0.8,
  inference: 0.6,
  social: 0.4,
});

// 二手转述标记：记录内容是「别人告诉我的」，不是我亲历的。
// 收窄后只留「明确第三方/传闻」词：听说/据说/传闻/八卦/转述/透露/他们讲/他们说/有人讲。
// 已去掉「跟我说/跟我讲/告诉我/他说/她说」——在 CoreEcho 里这些通常是主人直接对她说=亲历，
// 不是转述（真数据 dry-run 803 条里 8 条 social 有 7 条是这类误判）。
const REPORTING_RE = /听说|据说|传闻|八卦|转述|透露|他们讲|他们说|有人讲/;

// 主人 / 「他」标记：主人（土豆）在她的记录里常写作「他」。
// 「主人说 / 他说 / 他跟我说」= 主人直接对她说 = 最高价值的亲历（不是转述、也不是泛泛经历）。
const OWNER_RE = /主人|他说|他跟我说|他跟我讲|他告诉我/;

// 推断 / 猜测标记：记录是我脑补的，没亲历、没坐实。
// 只认强推断词（我猜/我估计/我推断…），不含「可能/应该/好像」这种口语弱化词，压低误判。
const INFERENCE_RE = /我猜|我寻思|我估计|我推测|我推断|我怀疑|八成是|搞不好|多半是|十有八九/;

/**
 * 判定一条记忆的知识来源。
 * 优先级：kind=owner（主人语录）→ kind=event（事件日志=亲历）→ 文本「主人/他说」→ 转述 → 推断 → 兜底。
 * schema 留给 P4 图式层，入库分类器暂不产出。
 * @param {{text?: string, title?: string, source?: string, kind?: string}} rec
 * @returns {'owner'|'experience'|'inference'|'social'}
 */
export function classifyKnowledgeSource({ text = '', title = '', source = '', kind = '' } = {}) {
  // 主人语录（kind=owner）：她记忆的主体（803 条里 790 条）就是主人对她说的话，最高价值。
  if (kind === 'owner') return 'owner';
  // 事件日志（kind=event）：她亲历过的事，一律算亲历，不做转述/推断判定。
  if (kind === 'event') return 'experience';
  const body = `${title ?? ''} ${text ?? ''}`;
  // 文本提到「主人 / 他说」：哪怕记录 kind 不是 owner，内容关于主人 = 主人直接对她说 = 亲历（最高）。
  if (OWNER_RE.test(body)) return 'owner';
  // 转述优先于推断：连来源都不是亲历，更谈不上「推断」。
  if (REPORTING_RE.test(body)) return 'social';
  if (INFERENCE_RE.test(body)) return 'inference';
  return 'experience';
}

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/**
 * 来源 → 置信度。confMap 可覆盖默认（主人 0.95 / 亲历 0.9 / 图式 0.8 / 推断 0.6 / 转述 0.4）。
 * 未知来源一律按「直接经历」的默认置信度（最保守：不降权）。
 */
export function sourceConfidence(source, confMap = {}) {
  const s = String(source ?? '');
  const map = { ...DEFAULT_SOURCE_CONF, ...(confMap && typeof confMap === 'object' ? confMap : {}) };
  const v = map[s];
  if (v !== undefined) return clamp01(v);
  return clamp01(map.experience ?? DEFAULT_SOURCE_CONF.experience);
}

/**
 * 成功检索回冲：confidence += boost，封顶 max（大纲 §10 的 CONF_BOOST / CONF_MAX）。
 */
export function applyConfidenceBoost(confidence, boost = 0.05, max = 1.0) {
  const base = Number.isFinite(Number(confidence)) ? Number(confidence) : 0;
  const add = Number.isFinite(Number(boost)) ? Number(boost) : 0;
  const cap = Number.isFinite(Number(max)) ? Math.max(0, Number(max)) : 1.0;
  const v = Math.min(cap, Math.max(0, base + add));
  return Math.round(v * 10000) / 10000; // 去浮点噪声，避免 JSON 里出现 0.9500000000000001
}
