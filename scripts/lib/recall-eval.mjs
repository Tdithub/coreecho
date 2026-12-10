// [core-pending] 判据未定：这是离线评测工具（文稿 §20 基准测试的落地物），不是运行时机制；
// 定案（Q5）后要么升为机制（去掉本行），要么移进 core/support/ 或 scripts/。
/**
 * 本地召回评测集（P1）。
 *
 * 「召回」在这里指三件具体的事——也就是**记忆进入提示词之前的三道门**：
 *   1. surface='vector'：向量召回（`rankVectorMemories`）= 余弦 + 字面重合 + 重要度 + 新近度，
 *      过阈值取 topK，跳过 sensitive，按平台过滤，重复文本去重。
 *   2. surface='full'：全量档案关键词召回（`recallFullMemory`）= 中文二字词命中打分 + 时间兜底。
 *   3. surface='card'：叙事记忆卡的**取舍**（`renderMemoryCard`）= 什么浮上来、什么被压住
 *      （敏感、别人的私聊、被压抑的旧事、分节上限）。
 *
 * 评测集是一行一个 case（JSONL），每条 case 自带素材（docs / card），所以**离线、确定性、不花钱**：
 * 不需要 embedding 服务，也不碰真实数据。向量那一路用 `stubEmbed()` 这个确定性桩向量，
 * 它量的**不是模型好不好**，而是**打分与过滤口径对不对**（谁该压过谁、谁必须被挡在外面）。
 *
 * 只读：本模块不写仓库里的任何文件（full 那一路只在临时目录里造档案，跑完删掉）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rankVectorMemories } from '../../core/vector-memory.js?rev=20261211-v14';
import { normalizeCard, recallFullMemory, renderMemoryCard, resolveMemoryCardPaths } from '../../core/memory-card.js?rev=20261211-v14';

export const RECALL_EVAL_VERSION = 1;
/** 默认 k：和向量记忆的 topK 一致，够看「浮上来的前几条」。 */
export const DEFAULT_RECALL_K = 4;
/** 桩向量维度：够区分、又小到能一眼看懂。 */
export const STUB_EMBED_DIM = 64;
export const RECALL_SURFACES = Object.freeze(['vector', 'full', 'card']);

const CJK = /[\u4e00-\u9fa5]/;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function short(value, max = 60) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

function iso(value) {
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
}

/** 切词口径与 `vector-memory.js` 的 `tokenize()` 保持一致（中文二字词 + 英文/数字整词）。 */
export function recallTokens(text) {
  const out = new Set();
  for (const segment of String(text ?? '').toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5]+/)) {
    if (!segment) continue;
    if (CJK.test(segment)) {
      for (let i = 0; i + 2 <= segment.length; i += 1) out.add(segment.slice(i, i + 2));
      if (segment.length === 1) out.add(segment);
    } else if (segment.length >= 2) {
      out.add(segment);
    }
  }
  return [...out];
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 确定性桩向量：把切出来的词哈希进 dim 个桶（带符号），再过 L2 归一化。
 * 同样的文本永远得到同样的向量；重合词多的两段文本余弦更高——用来量排序，不用来量语义。
 */
export function stubEmbed(text, { dim = STUB_EMBED_DIM } = {}) {
  const size = Math.max(8, Number(dim) || STUB_EMBED_DIM);
  const vec = new Array(size).fill(0);
  for (const token of recallTokens(text)) {
    const hash = fnv1a(token);
    const bucket = hash % size;
    const sign = ((hash >>> 31) & 1) ? -1 : 1;
    vec[bucket] += sign * (1 + Math.min(3, token.length) / 4);
  }
  let norm = 0;
  for (const value of vec) norm += value * value;
  norm = Math.sqrt(norm);
  if (!norm) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((value) => value / norm);
}

/**
 * 用 docs 造一份内存索引，形状与 `readVectorIndex()` 一致：
 * `manifest.entries[i].offset === i`，`vectors` 是 Float32Array（`rankVectorMemories` 用 subarray 取）。
 * 文档向量在这里归一化——`cosine()` 只是点积，不自己归一化。
 */
export function buildIndexFromDocs(docs, { dim = STUB_EMBED_DIM, model = 'stub-bigram-64', now = Date.now() } = {}) {
  const size = Math.max(8, Number(dim) || STUB_EMBED_DIM);
  const list = asArray(docs);
  const vectors = new Float32Array(list.length * size);
  const entries = list.map((doc, index) => {
    const vec = stubEmbed(String(doc.text ?? ''), { dim: size });
    for (let d = 0; d < size; d += 1) vectors[index * size + d] = vec[d];
    return {
      id: String(doc.id),
      offset: index,
      textHash: '',
      text: String(doc.text ?? '').slice(0, 1200),
      title: String(doc.title ?? ''),
      speaker: String(doc.speaker ?? ''),
      source: String(doc.source ?? 'test'),
      scope: String(doc.scope ?? 'qq'),
      importance: Number.isFinite(Number(doc.importance)) ? Number(doc.importance) : 50,
      createdAt: iso(doc.createdAt ?? now),
      sensitive: doc.sensitive === true,
    };
  });
  return {
    manifest: {
      version: 1,
      model: String(model),
      modelSpace: String(model),
      dimension: size,
      count: entries.length,
      updatedAt: iso(now),
      entries,
    },
    vectors,
  };
}

function caseError(id, line, message) {
  return { id: String(id ?? `line-${line}`), line, message: `第 ${line} 行 case "${id}"：${message}` };
}

/**
 * 校验并归一化一条 case。校验**故意严格**（拼错的 id、缺的字段立刻报错）：
 * 评测集自己出错时必须一眼能看出错在哪一行，而不是"悄悄少跑一条、指标还很好看"。
 */
export function validateRecallCase(raw, { line = 0 } = {}) {
  const value = asObject(raw);
  if (!Object.keys(value).length) return { error: caseError('', line, '不是一个 JSON 对象') };
  const id = String(value.id ?? '').trim();
  if (!id) return { error: caseError('', line, '缺 id（评测集里每条 case 都要有唯一 id）') };
  const surface = String(value.surface ?? '').trim();
  if (!RECALL_SURFACES.includes(surface)) {
    return { error: caseError(id, line, `surface 只能是 ${RECALL_SURFACES.join(' / ')}，收到 "${surface || '(空)'}"`) };
  }
  const k = Number.isFinite(Number(value.k)) && Number(value.k) > 0 ? Math.floor(Number(value.k)) : DEFAULT_RECALL_K;
  const expect = asArray(value.expect).map(String);
  const forbid = asArray(value.forbid).map(String);

  const now = Number.isFinite(Date.parse(value.now)) ? Date.parse(value.now) : 0;
  if (surface === 'card') {
    const card = asObject(value.card);
    if (!asArray(card.records).length) return { error: caseError(id, line, 'card case 需要 card.records 里至少一条记录') };
    if (expect.some((item) => !item.trim())) return { error: caseError(id, line, 'expect 里有空字符串') };
    const platform = ['qq', 'bili', 'all'].includes(value.platform) ? value.platform : 'qq';
    return {
      case: {
        id,
        surface,
        k,
        expect,
        forbid,
        platform,
        conversationKey: String(value.conversationKey ?? ''),
        runtimeSharing: asObject(value.runtimeSharing),
        maxChars: Number.isFinite(Number(value.maxChars)) ? Number(value.maxChars) : 2200,
        config: asObject(value.config),
        card,
        now,
        note: String(value.note ?? ''),
        line,
      },
    };
  }

  const docs = asArray(value.docs);
  if (!docs.length) return { error: caseError(id, line, `${surface} case 需要 docs 里至少一条素材`) };
  if (docs.some((doc) => !String(asObject(doc).id ?? '').trim())) {
    return { error: caseError(id, line, 'docs 里有条目缺 id') };
  }
  if (docs.some((doc) => !String(asObject(doc).text ?? '').trim())) {
    return { error: caseError(id, line, 'docs 里有条目缺 text（没有正文就没法比字面重合）') };
  }
  if (surface === 'vector' && !String(value.query ?? '').trim()) {
    return { error: caseError(id, line, 'vector case 需要非空 query（向量召回是 query 驱动的）') };
  }
  const ids = new Set(docs.map((doc) => String(asObject(doc).id)));
  for (const want of expect) {
    if (!ids.has(want)) return { error: caseError(id, line, `expect 里的 "${want}" 不在 docs 的 id 里（期望按 id 写）`) };
  }
  // 排序类表面（vector/full）的禁项也按 id 写：按正文子串写，会把「同一段文本的另一条」一起判进来。
  for (const banned of forbid) {
    if (!ids.has(banned)) return { error: caseError(id, line, `forbid 里的 "${banned}" 不在 docs 的 id 里（排序类表面的禁项按 id 写）`) };
  }
  if (expect.length && expect.length > k) {
    return { error: caseError(id, line, `expect 有 ${expect.length} 条，超过 k=${k}：这条 case 不可能通过`) };
  }
  return {
    case: {
      id,
      surface,
      k,
      expect,
      forbid,
      query: String(value.query ?? ''),
      docs: docs.map((doc) => ({ ...asObject(doc), id: String(asObject(doc).id) })),
      platform: value.platform === 'bili' ? 'bili' : (value.platform === 'pet' ? 'pet' : 'qq'),
      config: asObject(value.config),
      now,
      note: String(value.note ?? ''),
      line,
    },
  };
}

/** 解析 JSONL 评测集：空行与 `//` 注释跳过；每行独立报错，不因为一行坏掉就整份作废。 */
export function parseRecallCases(text) {
  const cases = [];
  const errors = [];
  const lines = String(text ?? '').split('\n');
  lines.forEach((rawLine, index) => {
    const line = index + 1;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//')) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      errors.push(caseError('', line, `不是合法 JSON（${error.message}）`));
      return;
    }
    const { case: item, error } = validateRecallCase(parsed, { line });
    if (error) errors.push(error);
    else cases.push(item);
  });
  return { cases, errors };
}

function rankOf(list, expectations, idOf) {
  for (let i = 0; i < list.length; i += 1) {
    if (expectations.includes(String(idOf(list[i])))) return i + 1;
  }
  return 0;
}

function forbiddenIds(list, forbid) {
  if (!forbid.length) return [];
  return [...new Set(list.filter((hit) => forbid.includes(String(hit.id))).map((hit) => String(hit.id)))];
}

/** 向量召回：桩向量 + 真 `rankVectorMemories`（阈值/去重/平台/敏感全走真代码）。 */
export function runVectorCase(item, { now = Date.now(), dim = STUB_EMBED_DIM } = {}) {
  const index = buildIndexFromDocs(item.docs, { dim, now });
  const config = { ...item.config, topK: Math.max(item.k, Number(item.config.topK) || item.k) };
  const hits = rankVectorMemories({
    query: item.query,
    queryVector: stubEmbed(item.query, { dim }),
    index,
    config,
    platform: item.platform,
    now,
  });
  const list = hits.slice(0, item.k);
  const rank = rankOf(list, item.expect, (hit) => hit.id);
  const forbidden = forbiddenIds(list, item.forbid);
  const emptyCase = item.expect.length === 0;
  const pass = (emptyCase ? list.length === 0 : rank > 0) && forbidden.length === 0;
  const details = [];
  if (!emptyCase && !rank) details.push(`期望的 ${item.expect.join('/')} 没进前 ${item.k}：实际 ${list.map((hit) => hit.id).join(',') || '(空)'}`);
  if (emptyCase && list.length) details.push(`期望一条都不召回（都被阈值挡掉），实际浮上来 ${list.map((hit) => hit.id).join(',')}`);
  if (forbidden.length) details.push(`禁项出现：${forbidden.join('、')}`);
  return {
    id: item.id,
    surface: item.surface,
    k: item.k,
    expect: item.expect,
    pass,
    rank,
    mrr: rank ? 1 / rank : 0,
    scored: !emptyCase,
    forbidden,
    top: list.map((hit) => ({ id: hit.id, score: Number(hit.score.toFixed(4)), text: short(hit.text) })),
    detail: details.join('；'),
    note: item.note,
  };
}

/** 全量档案召回：在临时目录里造一份 `memory-card-full.jsonl`，跑真 `recallFullMemory`。 */
export function runFullCase(item, { tmpRoot = os.tmpdir(), now = Date.now() } = {}) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'recall-full-'));
  let hits = [];
  try {
    const paths = resolveMemoryCardPaths(dir);
    fs.mkdirSync(path.dirname(paths.fullJsonl), { recursive: true });
    const lines = item.docs.map((doc) => JSON.stringify({
      id: doc.id,
      text: doc.text,
      title: doc.title ?? '',
      speaker: doc.speaker ?? '',
      tags: asArray(doc.tags),
      scope: doc.scope ?? 'qq',
      importance: doc.importance ?? 50,
      createdAt: iso(doc.createdAt ?? now),
    }));
    fs.writeFileSync(paths.fullJsonl, `${lines.join('\n')}\n`, 'utf8');
    hits = recallFullMemory(paths, item.query, { limit: Math.max(item.k, 20) });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const list = hits.slice(0, item.k);
  const rank = rankOf(list, item.expect, (hit) => hit.id);
  const forbidden = forbiddenIds(list, item.forbid);
  const emptyCase = item.expect.length === 0;
  const pass = (emptyCase ? list.length === 0 : rank > 0) && forbidden.length === 0;
  const details = [];
  if (!emptyCase && !rank) details.push(`期望的 ${item.expect.join('/')} 没进前 ${item.k}：实际 ${list.map((hit) => hit.id).join(',') || '(空)'}`);
  if (emptyCase && list.length) details.push(`期望一条都不召回，实际 ${list.map((hit) => hit.id).join(',')}`);
  if (forbidden.length) details.push(`禁项出现：${forbidden.join('、')}`);
  return {
    id: item.id,
    surface: item.surface,
    k: item.k,
    expect: item.expect,
    pass,
    rank,
    mrr: rank ? 1 / rank : 0,
    scored: !emptyCase,
    forbidden,
    top: list.map((hit) => ({ id: hit.id, score: Number((hit.matchScore ?? 0).toFixed(4)), text: short(hit.text) })),
    detail: details.join('；'),
    note: item.note,
  };
}

/**
 * 记忆卡取舍：跑真 `renderMemoryCard`，rank = **第几条记忆行**（以 `- ` 开头的行）。
 * 表头与分节标题不算数——否则「卡前面固定几行表头」会把 hit@1 永远压成 0，指标就废了。
 * 禁项仍然按整块文本的子串查（标题写错东西也算泄漏）。
 */
export function runCardCase(item, { now = Date.now() } = {}) {
  // 素材过一遍 normalizeCard：评测卡的字段口径必须和真卡一致（tags 一定是数组、clarity 有默认值…），
  // 否则测的是「我手写的对象」而不是「线上读盘后的卡」。
  const card = normalizeCard(item.card);
  const text = renderMemoryCard(card, {
    platform: item.platform,
    conversationKey: item.conversationKey,
    runtimeSharing: item.runtimeSharing ?? {},
    maxChars: item.maxChars,
    config: item.config,
    now,
  });
  const lines = text ? text.split('\n') : [];
  const memoryLines = lines.filter((line) => line.trim().startsWith('- '));
  let rank = 0;
  for (let i = 0; i < memoryLines.length; i += 1) {
    if (item.expect.some((want) => memoryLines[i].includes(want))) { rank = i + 1; break; }
  }
  const forbidden = item.forbid.filter((want) => text.includes(want));
  const emptyCase = item.expect.length === 0;
  const hitAtK = rank > 0 && rank <= item.k;
  const pass = (emptyCase ? true : hitAtK) && forbidden.length === 0;
  const details = [];
  if (!emptyCase && !rank) details.push(`期望的「${item.expect.join('／')}」没出现在卡里（${memoryLines.length} 条记忆行）`);
  else if (!emptyCase && !hitAtK) details.push(`期望的内容是第 ${rank} 条记忆行，超过 k=${item.k}`);
  if (forbidden.length) details.push(`禁项出现：${forbidden.join('、')}（这些不该进这块卡）`);
  return {
    id: item.id,
    surface: item.surface,
    k: item.k,
    expect: item.expect,
    pass,
    rank,
    mrr: rank ? 1 / rank : 0,
    scored: !emptyCase,
    forbidden,
    chars: text.length,
    top: memoryLines.slice(0, 8).map((line) => ({ id: '', score: 0, text: short(line, 48) })),
    detail: details.join('；'),
    note: item.note,
  };
}

export function runRecallCase(item, options = {}) {
  // case 自带 now（ISO）时用它：评测结果就不会随「今天是哪天」漂移。
  const opts = Number.isFinite(item.now) && item.now > 0 ? { ...options, now: item.now } : options;
  if (item.surface === 'vector') return runVectorCase(item, opts);
  if (item.surface === 'full') return runFullCase(item, opts);
  return runCardCase(item, opts);
}

/** 指标：hit@1 / hit@3 / hit@k / MRR 只统计「有期望」的 case；护栏 case（禁项/一条都不该召回）单列。 */
export function summarizeRecall(results) {
  const bySurface = new Map();
  for (const result of results) {
    if (!bySurface.has(result.surface)) {
      bySurface.set(result.surface, { surface: result.surface, cases: 0, passed: 0, scored: 0, hitAt1: 0, hitAt3: 0, hitAtK: 0, mrrSum: 0, guards: 0, guardPassed: 0, misses: [] });
    }
    const bucket = bySurface.get(result.surface);
    bucket.cases += 1;
    if (result.pass) bucket.passed += 1;
    if (result.scored) {
      bucket.scored += 1;
      if (result.rank === 1) bucket.hitAt1 += 1;
      if (result.rank > 0 && result.rank <= 3) bucket.hitAt3 += 1;
      if (result.rank > 0 && result.rank <= result.k) bucket.hitAtK += 1;
      bucket.mrrSum += result.mrr;
      if (!result.rank) bucket.misses.push(result.id);
    } else {
      bucket.guards += 1;
      if (result.pass) bucket.guardPassed += 1;
    }
  }
  return [...bySurface.values()].map((bucket) => ({
    surface: bucket.surface,
    cases: bucket.cases,
    passed: bucket.passed,
    scored: bucket.scored,
    guards: bucket.guards,
    guardPassed: bucket.guardPassed,
    hitAt1: bucket.scored ? bucket.hitAt1 / bucket.scored : 0,
    hitAt3: bucket.scored ? bucket.hitAt3 / bucket.scored : 0,
    hitAtK: bucket.scored ? bucket.hitAtK / bucket.scored : 0,
    mrr: bucket.scored ? bucket.mrrSum / bucket.scored : 0,
    misses: bucket.misses,
  }));
}

export function formatRecallReport({ results = [], metrics = [] } = {}) {
  const percent = (value) => `${(value * 100).toFixed(1)}%`;
  const lines = [];
  lines.push('召回评测（本地、离线、确定性；vector 用桩向量量排序口径，不是量模型质量）');
  lines.push('');
  lines.push('| 表面 | case | 通过 | 有期望 | hit@1 | hit@3 | hit@k | MRR | 护栏 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of metrics) {
    lines.push(`| ${row.surface} | ${row.cases} | ${row.passed} | ${row.scored} | ${percent(row.hitAt1)} | ${percent(row.hitAt3)} | ${percent(row.hitAtK)} | ${row.mrr.toFixed(3)} | ${row.guardPassed}/${row.guards} |`);
  }
  const failed = results.filter((result) => !result.pass);
  lines.push('');
  lines.push(`合计：${results.length - failed.length}/${results.length} 条 case 通过${failed.length ? `，失败 ${failed.length} 条` : ''}`);
  for (const result of failed) {
    lines.push('');
    lines.push(`✗ ${result.id}（${result.surface}${result.note ? ` · ${result.note}` : ''}）`);
    if (result.detail) lines.push(`  ${result.detail}`);
    for (const hit of result.top) lines.push(`  实际：${hit.id ? `${hit.id} ` : ''}${hit.text}${hit.score ? `（${hit.score}）` : ''}`);
  }
  return lines.join('\n');
}

export function runRecallEval({ text = '', cases = null, k = DEFAULT_RECALL_K, now = Date.now(), tmpRoot } = {}) {
  const parsed = cases ? { cases, errors: [] } : parseRecallCases(text);
  if (parsed.errors.length) {
    const message = ['评测集本身有问题：', ...parsed.errors.map((error) => `  · ${error.message}`)].join('\n');
    throw new Error(message);
  }
  const list = cases ? cases.map((item) => item) : parsed.cases;
  const results = list.map((item) => runRecallCase({ k, ...item }, { now, tmpRoot }));
  return { results, metrics: summarizeRecall(results), errors: [] };
}
