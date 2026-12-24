/**
 * user-model-miner.js — 从记忆里「挖」出关于主人的候选条目（纯规则、零 LLM）。
 *
 * 为什么要有它：`user-model-maintain.js` 会定期重算用户认知卡，但它只重算
 * `prev.entries` —— 条目本身从来没有生产者（只有模型提案 API，而宿主从没调用）。
 * 结果是 user-model.json 永远不存在，`buildAgentSystem` 的「知识」位只能靠
 * 三元组模板兜底，而模板要的是「X是一种Y」这种句式，真实聊天几乎不出现。
 *
 * 精度优先，宁可少挖也不乱挖（第一版用「句中包含喜欢」跑真卡，挖出 40 条里 39 条是
 * 「要不要对个暗号」这种噪音——所以现在的规则要求句子以「我」开头、按句子边界截断、
 * 长度有上限、问句一律不挖）。每条都保留逐字引文，出错了能回到原话。
 *
 * 不变量：
 *   · 每个条目的 quote 必须是某条记忆原文的子串（可审计、可回看）；
 *   · 不读文件、不联网；不写记忆卡；
 *   · 私密（sensitive）与已遗忘的记录不参与（collectSubjectSignals 已过滤）。
 */
import { assessStability, collectSubjectSignals } from './user-model.js?rev=20261224-v51-correction-note-retry';

export const USER_MODEL_MINER_VERSION = 2;

/** 单句最长的「自述」：再长就不是陈述自己，是在讲事。 */
export const MAX_SENTENCE_CHARS = 48;

/**
 * 句式表：锚在句首（^我…），对象取到标点/句尾，长度受限。
 * kind 决定条目的语义桶；boundary 只认显式禁止（不要/不许/不准），不认单字「别」——
 * 中文里「别人/别的/别是」太常见，单字别几乎全是噪音。
 */
const PATTERNS = Object.freeze([
  { kind: 'dislike', re: /^我(?:最近|平时|平常|一般|现在|其实|也|还|是|真|特别|非常|一直|最|挺|超|很|有点|不太|不){0,4}(?:不喜欢|讨厌|受不了|吃不惯|看不了)(.{1,14})/ },
  { kind: 'preference', re: /^我(?:最近|平时|平常|一般|现在|其实|也|还|是|真|特别|非常|一直|最|挺|超|很){0,4}(?:喜欢|偏爱|爱吃|爱听|爱看|爱玩)(.{1,14})/ },
  { kind: 'boundary', re: /^(?:不要|不许|不准|别给我)(.{1,12})/ },
  { kind: 'fact', re: /^我(?:住在|家住在|在.{1,10}(?:上班|工作)|养了|的生日是|今年\d{1,2}岁|老家在)(.{0,14})/ },
  { kind: 'trait', re: /^我(?:总是|每次|习惯|从来不)(.{1,12})/ },
]);

const KIND_LABEL = Object.freeze({
  preference: (obj) => `喜欢${obj}`,
  dislike: (obj) => `不喜欢${obj}`,
  boundary: (obj) => `不要${obj}`,
  fact: (obj) => `事实：我${obj}`,
  trait: (obj) => `习惯：${obj}`,
});

/** 句尾噪声：挖出来的对象里常带这些尾巴，统一砍掉。 */
const TRAILING = /[，,。.！!？?、；;：:\s「」“”"'（）()…~～]+$/;

function shortHash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function objectKey(obj) {
  return clean(obj)
    .split(/[，,。.！!？?、；;：:（(“”"「」]/)[0]
    .trim()
    .replace(TRAILING, '')
    .replace(/^[了去要]/, '')
    .replace(/^[听看玩吃喝做用]/, '')
    .replace(/[呀啊呢吧哦嘛哈]+$/, '')
    .slice(0, 14);
}

/** 一句人话值不值得当自述：太长的、问句、系统消息、含「你」的都不是。 */
function sentenceOk(sentence) {
  const s = clean(sentence);
  if (!s || s.length > MAX_SENTENCE_CHARS) return false;
  if (/[？?]\s*$/.test(s)) return false;
  if (/^(?:\[|【)/.test(s)) return false;
  if (/唤醒|token|报错|日志/i.test(s)) return false;
  // 「我想把你…」「你喜不喜欢…」这类是对话里的动作，不是对自己的陈述。
  if (/你|您/.test(s.replace(/^我/, ''))) return false;
  return true;
}

/**
 * @param {{ records?: object[], subjectId?: string, config?: object, now?: number }} opts
 * @returns {{ entries: object[], stats: object }}
 */
export function mineUserEntries({ records = [], subjectId = 'owner', config = {}, now = Date.now() } = {}) {
  const signals = collectSubjectSignals(records, subjectId);
  const groups = new Map();
  let scanned = 0;
  let sentences = 0;

  for (const signal of signals) {
    scanned += 1;
    const sentencesHere = clean(signal.text).split(/[。！!？?\n]+/).map((s) => s.trim()).filter(Boolean);
    if (!sentencesHere.length && signal.title) sentencesHere.push(clean(signal.title));
    for (const sentence of sentencesHere) {
      if (!sentenceOk(sentence)) continue;
      sentences += 1;
      let hit = null;
      for (const { kind, re } of PATTERNS) {
        const m = re.exec(sentence);
        if (m) { hit = { kind, obj: objectKey(m[1]) }; break; }
      }
      if (!hit) continue;
      // 对象太短就没信息量（「事实：我」这种宁可不记）。
      if (hit.obj.length < 2) continue;
      const key = `${hit.kind}|${hit.obj}`;
      const group = groups.get(key) ?? { kind: hit.kind, obj: hit.obj, ids: [], scopes: [], confidence: 0, quote: '', quoteLen: Number.POSITIVE_INFINITY };
      if (!group.ids.includes(signal.id)) group.ids.push(signal.id);
      group.scopes.push(signal.scope);
      group.confidence = Math.max(group.confidence, Number(signal.confidence) || 0);
      if (sentence.length < group.quoteLen) { group.quoteLen = sentence.length; group.quote = sentence.slice(0, 120); }
      groups.set(key, group);
    }
  }

  const entries = [];
  for (const [key, group] of groups) {
    const [kind, obj] = key.split('|');
    const scopeCount = group.scopes.reduce((acc, s) => { acc[s] = (acc[s] || 0) + 1; return acc; }, {});
    const topScope = Object.entries(scopeCount).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'shared';
    const label = (KIND_LABEL[kind] ?? ((o) => String(o)))(obj);
    const base = {
      id: `um-${kind}-${shortHash(key)}`,
      kind,
      label: label.slice(0, 60),
      statement: `${label}（${group.ids.length} 条证据）`.slice(0, 400),
      status: 'hypothesis',
      confidence: group.confidence,
      evidenceIds: group.ids.slice(0, 12),
      scope: Object.keys(scopeCount).length > 1 ? 'shared' : topScope,
      source: 'mined',
      quote: group.quote,
      firstSeenAt: '', lastSeenAt: '', occurrences: 0, spanDays: 0,
    };
    entries.push(assessStability(base, signals, now, config));
  }

  // 稳定的在前，其次证据多的、最近的。
  const rank = { stable: 0, recent: 1, hypothesis: 2 };
  entries.sort((a, b) => (rank[a.status] - rank[b.status])
    || (b.occurrences - a.occurrences)
    || (Date.parse(b.lastSeenAt || 0) - Date.parse(a.lastSeenAt || 0)));
  const maxEntries = Math.max(1, Math.round(Number(config?.maxEntries) || 40));
  const kept = entries.slice(0, maxEntries);
  return {
    entries: kept,
    stats: {
      signals: scanned,
      sentences,
      candidates: entries.length,
      kept: kept.length,
      stable: kept.filter((e) => e.status === 'stable').length,
      recent: kept.filter((e) => e.status === 'recent').length,
    },
  };
}
