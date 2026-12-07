/**
 * stance.js — Role-specific values as a decision coordinate system.
 * Stance changes retrieval emphasis and decision preference, never memory facts or stored weights.
 * Values are explicit configuration, not claims of objective correctness.
 */

const clamp01 = (v, fallback = 0) => {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
};

// [localpatch:mood-in-decision] 有符号 clamp（V_cur 心境 ∈ [-1,1]，可正可负）。
const clamp11 = (v, fallback = 0) => {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(-1, n)) : fallback;
};

export const DEFAULT_STANCE = Object.freeze({
  values: Object.freeze({
    safety: 0.5,
    loyalty: 0.5,     // 忠诚：关系承诺与长期站在谁这边
    care: 0.5,        // 关怀：他人福祉、情绪负担与照顾成本
    creativity: 0.5,  // 创造：探索新方案、容忍试错与生成性行动
    truth: 0.5,
    profit: 0.5,
    harmony: 0.5,
    fairness: 0.5,       // 公平：同等对待、分配与规则一致性
    autonomy: 0.5,       // 自主：尊重选择、同意与拒绝
    curiosity: 0.5,      // 好奇：主动探索与提问
    tradition: 0.5,     // 传统：重视惯例、传承与稳定做法
    longTermism: 0.5,    // 长期主义：偏好长期后果而非即时收益
  }),
  riskAversion: 0.5,
  favorOwner: 0,
});

export const STANCE_LABELS = Object.freeze({
  safety: ['安全', '谨慎', '稳健'],
  loyalty: ['忠诚', '义气', '重情', '守诺'],
  care: ['关怀', '体贴', '温柔', '共情'],
  creativity: ['创造', '创新', '好奇', '探索'],
  truth: ['求真', '诚实', '坦率', '讲事实'],
  profit: ['利益', '务实', '效率', '收益'],
  harmony: ['和气', '和谐', '和平', '避免冲突'],
  fairness: ['公平', '公正', '一视同仁', '规则一致'],
  autonomy: ['自主', '尊重选择', '尊重拒绝', '独立决定'],
  curiosity: ['好奇', '求知', '爱探索', '喜欢提问'],
  tradition: ['传统', '守旧', '沿袭惯例', '尊重传承'],
  longTermism: ['长期主义', '长远考虑', '着眼未来', '可持续'],
});

const CUE_WORDS = Object.freeze({
  safety: ['重视安全', '谨慎行事', '稳健', '避免风险', '不冒险'],
  loyalty: ['忠诚', '讲义气', '重情义', '守承诺', '不离不弃'],
  care: ['关怀', '体贴', '善解人意', '共情', '照顾他人', '在意他人感受'],
  creativity: ['创造力', '富有创意', '喜欢探索', '勇于创新', '打破常规', '好奇心强'],
  truth: ['追求真相', '实事求是', '诚实', '坦率', '重视事实'],
  profit: ['看重利益', '注重效率', '务实', '追求收益', '成本意识'],
  harmony: ['避免冲突', '重视和谐', '以和为贵', '不愿争吵', '善于调和'],
  fairness: ['重视公平', '公平对待', '公正', '一视同仁', '规则一致'],
  autonomy: ['自主', '尊重选择', '尊重拒绝', '独立决定'],
  curiosity: ['好奇', '求知', '爱探索', '喜欢提问'],
  tradition: ['传统', '守旧', '沿袭惯例', '尊重传承'],
  longTermism: ['长期主义', '长远考虑', '着眼未来', '可持续'],
});

const STANCE_SECTION_RE = /^#{1,4}[ \t]*(?:价值立场|价值观|立场)(?:[ \t]*[（(]可选[）)])?[ \t]*\r?$/im;
const NEXT_HEADING_RE = /^#{1,4}\s+/m;

/**
 * 从人格卡文本推导立场。确定性、无模型调用，返回 { stance, evidence, source }。
 * 优先读取显式「价值立场/价值观/立场」Markdown 小节中的数值（0..1）；
 * 未显式写数值时才用有限关键词表做轻量推断。反向表述不计分，未命中维度保持 0.5。
 * 这只是立场线索，不宣称完整理解人格；调用方可用 opts.stance 覆盖。
 */
export function deriveStanceFromPersona(personaText) {
  const text = String(personaText ?? '');
  const neutral = normalizeStance(null);
  if (!text.trim()) return Object.freeze({ stance: neutral, evidence: {}, source: 'neutral' });

  const heading = STANCE_SECTION_RE.exec(text);
  if (heading) {
    const rest = text.slice(heading.index + heading[0].length);
    const next = NEXT_HEADING_RE.exec(rest);
    const section = next ? rest.slice(0, next.index) : rest;
    const values = { ...neutral.values };
    const evidence = {};
    for (const [key, labels] of Object.entries(STANCE_LABELS)) {
      for (const label of [key, ...labels]) {
        const re = new RegExp(`(?:^|\\n)\\s*(?:[-*]\\s*)?${label}\\s*[:：=]\\s*(0(?:\\.\\d+)?|1(?:\\.0+)?)\\s*(?=$|\\n)`, 'i');
        const match = re.exec(section);
        if (match) { values[key] = clamp01(match[1], 0.5); evidence[key] = `显式:${label}=${match[1]}`; break; }
      }
    }
    const risk = /风险厌恶\s*[:：=]\s*(0(?:\.\d+)?|1(?:\.0+)?)/.exec(section);
    const owner = /偏袒主人\s*[:：=]\s*(0(?:\.\d+)?|1(?:\.0+)?)/.exec(section);
    if (risk) evidence.riskAversion = `显式:风险厌恶=${risk[1]}`;
    if (owner) evidence.favorOwner = `显式:偏袒主人=${owner[1]}`;
    if (Object.keys(evidence).length) {
      return Object.freeze({
        stance: normalizeStance({ values, riskAversion: risk?.[1], favorOwner: owner?.[1] }),
        evidence: Object.freeze(evidence), source: 'explicit',
      });
    }
  }

  const scores = {};
  const evidence = {};
  const negation = /(?:不|并不|不是|从不|拒绝|讨厌|反对)\s*$/;
  for (const [key, words] of Object.entries(CUE_WORDS)) {
    const hits = [];
    for (const cue of words) {
      let from = 0;
      while (true) {
        const at = text.indexOf(cue, from);
        if (at < 0) break;
        if (!negation.test(text.slice(Math.max(0, at - 5), at))) hits.push(cue);
        from = at + cue.length;
      }
    }
    const unique = [...new Set(hits)];
    scores[key] = Math.min(1, 0.5 + unique.length * 0.12);
    if (unique.length) evidence[key] = unique;
  }
  return Object.freeze({
    stance: normalizeStance({ values: scores, riskAversion: scores.safety }),
    evidence: Object.freeze(evidence),
    source: Object.keys(evidence).length ? 'keyword' : 'neutral',
  });
}

export function normalizeStance(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const values = raw.values && typeof raw.values === 'object' && !Array.isArray(raw.values)
    ? raw.values : {};
  return Object.freeze({
    values: Object.freeze(Object.fromEntries(
      Object.keys(DEFAULT_STANCE.values).map((key) => [key, clamp01(values[key], DEFAULT_STANCE.values[key])]),
    )),
    riskAversion: clamp01(raw.riskAversion, DEFAULT_STANCE.riskAversion),
    favorOwner: clamp01(raw.favorOwner, DEFAULT_STANCE.favorOwner),
  });
}

/** Scale retrieval dimensions around neutral 0.5; neutral stance preserves base weights. */
export function modulatePurposeConfig(config, stanceInput) {
  const stance = normalizeStance(stanceInput);
  const scale = (value) => 2 * value;
  const result = {};
  for (const [purpose, weights] of Object.entries(config || {})) {
    result[purpose] = Object.freeze({
      ...weights,
      importance: (Number(weights.importance) || 0) * scale(stance.values.profit),
      risk: (Number(weights.risk) || 0) * scale(stance.values.safety),
      positive: (Number(weights.positive) || 0) * scale(stance.values.loyalty)
        * (0.5 + stance.values.harmony),
      confidence: (Number(weights.confidence) || 0) * scale(stance.values.truth),
      care: (Number(weights.care) || 0) * scale(stance.values.care),
      creative: (Number(weights.creative) || 0) * scale(stance.values.creativity),
      fairness: (Number(weights.fairness) || 0) * scale(stance.values.fairness),
      autonomy: (Number(weights.autonomy) || 0) * scale(stance.values.autonomy),
      curiosity: (Number(weights.curiosity) || 0) * scale(stance.values.curiosity),
      tradition: (Number(weights.tradition) || 0) * scale(stance.values.tradition),
      longTermism: (Number(weights.longTermism) || 0) * scale(stance.values.longTermism),
    });
  }
  return Object.freeze(result);
}

/** Supported channel identifiers for dynamic stance evidence. */
export const STANCE_CHANNELS = Object.freeze(['qq-group', 'qq-private', 'pet', 'bili']);
const MAX_STANCE_EVENTS = 256;

/** Create an in-memory, per-character dynamic state. Persistence belongs to the host. */
export function createDynamicStanceState(characterId, now = Date.now()) {
  return { characterId: String(characterId ?? ''), updatedAt: Number(now), signals: {}, events: [] };
}

/** Half-life decay for globally shareable transient signals; does not mutate input. */
export function decayDynamicStance(state, now = Date.now(), halfLifeMs = 6 * 60 * 60 * 1000) {
  const source = state && typeof state === 'object' ? state : createDynamicStanceState('', now);
  const updatedAt = Number(source.updatedAt);
  const elapsed = Math.max(0, Number(now) - (Number.isFinite(updatedAt) ? updatedAt : Number(now)));
  const halfLife = Math.max(1, Number(halfLifeMs) || 1);
  const factor = Math.pow(0.5, elapsed / halfLife);
  const signals = {};
  for (const [key, value] of Object.entries(source.signals || {})) {
    signals[key] = clamp01(value) * factor;
  }
  const events = (Array.isArray(source.events) ? source.events : []).filter((event) => {
    const expiry = Number(event?.expiresAt);
    return event && (!Number.isFinite(expiry) || expiry > now);
  }).slice(-MAX_STANCE_EVENTS);
  return { characterId: String(source.characterId || ''), updatedAt: Number(now), signals, events };
}

/**
 * Append one transient signal. scope must be global or a known channel; private-channel
 * signals stay channel-local and are never promoted to global automatically.
 */
export function addStanceSignal(state, { dimension, value, scope, source, evidence = '', confidence = 0.5, at = Date.now(), ttlMs = 6 * 60 * 60 * 1000 } = {}) {
  const validDimensions = new Set(['care', 'loyalty', 'creative', 'creativity', 'safety', 'truth', 'profit', 'harmony', 'fairness', 'autonomy', 'curiosity', 'tradition', 'longTermism', 'responsibility', 'tired', 'unfinished']);
  const validScope = scope === 'global' || STANCE_CHANNELS.includes(scope);
  if (!validDimensions.has(dimension) || !validScope || !source) {
    return { state: state ?? createDynamicStanceState('', at), accepted: false, reason: 'invalid-signal' };
  }
  const base = decayDynamicStance(state, at);
  const signal = {
    dimension, value: clamp01(value), scope, source: String(source).slice(0, 80),
    evidence: String(evidence).slice(0, 500), confidence: clamp01(confidence),
    at: Number(at), expiresAt: Number(at) + Math.max(1, Number(ttlMs) || 1),
  };
  if (scope === 'global' && signal.confidence >= 0.8) {
    base.signals[dimension] = Object.hasOwn(base.signals, dimension)
      ? clamp01(base.signals[dimension] * 0.7 + signal.value * 0.3)
      : signal.value;
  }
  base.events.push(signal);
  base.events = base.events.slice(-MAX_STANCE_EVENTS);
  return { state: base, accepted: true, reason: scope === 'global' ? 'global-signal' : 'channel-local-signal' };
}

/**
 * Compose stable personality + decayed global state + current-channel evidence.
 * Channel-scoped events are visible only inside that channel; only explicitly global,
 * high-confidence signals affect the cross-channel dynamic aggregate.
 */
export function composeDynamicStance({ baseline = null, state = null, channel, context = {}, now = Date.now(), halfLifeMs } = {}) {
  const stable = normalizeStance(baseline);
  const decayed = decayDynamicStance(state, now, halfLifeMs);
  const visible = decayed.events.filter((event) => event.scope === 'global' || event.scope === channel);
  const signals = { ...decayed.signals, ...(context.signals || {}) };
  const eventOnly = new Set(['unfinished']);
  for (const dimension of eventOnly) delete signals[dimension];
  for (const event of visible) {
    if (eventOnly.has(event.dimension)) {
      signals[event.dimension] = Math.max(Number(signals[event.dimension]) || 0, event.value);
    } else if (event.scope !== 'global') {
      signals[event.dimension] = Math.max(Number(signals[event.dimension]) || 0, event.value);
    }
  }
  const frame = situationalStances({ baseline: stable, context: { ...context, signals }, signals, now });
  return Object.freeze({
    baseline: stable,
    globalSignals: Object.freeze({ ...decayed.signals }),
    channel,
    visibleEvidence: Object.freeze(visible.map((event) => Object.freeze({ ...event }))),
    candidates: frame.candidates,
    updatedAt: decayed.updatedAt,
  });
}

/**
 * Evaluate an action tendency from separate evidence dimensions, not a universal rule.
 * signals: {positive, negative, relationship, benefit, care, creative}, each in [0,1].
 * Higher safety weights negative evidence; loyalty values relationship; care values welfare;
 * profit values benefit; creativity values exploration/novelty. Returns a transparent score and
 * tendency, not a claim of factual correctness.
 */
/**
 * Build simultaneous, reviewable stance candidates for one situation.
 * baseline is stable personality; context temporarily raises/lower dimensions.
 * Each candidate keeps support/conflict/uncertainty instead of collapsing to one answer.
 */
export function situationalStances({ baseline = null, context = {}, signals = {}, now = null } = {}) {
  const stance = normalizeStance(baseline);
  const hour = Number.isFinite(Number(context.hour)) ? Number(context.hour) : null;
  const late = hour !== null && (hour >= 22 || hour < 6);
  const candidates = [];
  const add = (id, dimension, support, conflict, evidence, uncertainty = 0) => {
    const value = clamp01(stance.values[dimension]);
    candidates.push(Object.freeze({
      id, dimension, baseline: value,
      // Stable disposition is context; only present evidence activates a situational stance.
      activation: clamp01(Number(support) || 0),
      support: [...(evidence || [])],
      conflict: Array.isArray(conflict) ? [...conflict] : [],
      conflictStrength: Array.isArray(conflict) ? 0 : clamp01(conflict),
      uncertainty: clamp01(uncertainty), status: 'candidate',
    }));
  };
  const careEvidence = clamp01(signals.care);
  const tiredEvidence = clamp01(signals.tired);
  const relationshipEvidence = clamp01(signals.loyalty ?? signals.relationship);
  if (late || tiredEvidence >= 0.5 || careEvidence >= 0.2) {
    const support = Math.max(careEvidence, late ? 0.65 : 0, tiredEvidence * 0.9);
    add('care', 'care', support, 0, context.evidence?.care ?? ['深夜/疲惫/照顾需求情境'],
      context.tiredUnknown ? 0.35 : 0.15);
  }
  if (relationshipEvidence >= 0.2) {
    add('loyalty', 'loyalty', Math.max(relationshipEvidence, late ? 0.55 : 0), 0,
      context.evidence?.loyalty ?? ['关系陪伴或承诺情境'], 0.25);
  }
  const unfinished = clamp01(signals.unfinished);
  if (unfinished >= 0.2) {
    add('responsibility', 'truth', unfinished, signals.unfinishedConflict ?? 0,
      context.evidence?.unfinished ?? ['有尚未完成事项的情境信号'], context.taskOwnerUnknown ? 0.4 : 0.2);
  }
  const scenarioDimensions = [
    ['fairness', 'fairness', '分配、待遇或规则一致性证据', 'fairnessUnknown'],
    ['autonomy', 'autonomy', '选择、同意、拒绝或边界证据', 'autonomyUnknown'],
    ['curiosity', 'curiosity', '未知信息、提问或探索证据', 'curiosityUnknown'],
    ['tradition', 'tradition', '惯例、传承或稳定做法证据', 'traditionUnknown'],
    ['longTermism', 'longTermism', '长期后果、延迟收益或可持续性证据', 'longTermismUnknown'],
  ];
  for (const [id, dimension, description, unknownKey] of scenarioDimensions) {
    const value = clamp01(signals[dimension]);
    if (value >= 0.2) {
      const evidence = Array.isArray(context.evidence?.[dimension]) ? context.evidence[dimension] : [description];
      add(id, dimension, value, signals[`${dimension}Conflict`] ?? 0, evidence,
        context[unknownKey] ? 0.5 : clamp01(signals[`${dimension}Uncertainty`] ?? 0.15));
    }
  }
  const creative = clamp01(signals.creative ?? signals.creativity);
  if (creative >= 0.2) {
    const evidence = Array.isArray(context.evidence?.creativity) ? context.evidence.creativity : ['探索/新方案证据'];
    add('creativity', 'creativity', creative, signals.creativityConflict ?? 0, evidence, clamp01(signals.creativityUncertainty ?? 0.15));
  }
  const safety = clamp01(signals.negative ?? signals.safety);
  if (safety >= 0.2) {
    const evidence = Array.isArray(context.evidence?.safety) ? context.evidence.safety : ['风险/负面证据'];
    add('safety', 'safety', safety, signals.safetyConflict ?? 0, evidence, clamp01(signals.safetyUncertainty ?? 0.15));
  }
  return Object.freeze({ now: now ?? null, context: { ...context }, candidates: Object.freeze(candidates) });
}

/** Slowly update a baseline only after explicit, high-confidence evidence. */
export function updateStanceBaseline(baseline, { dimension, value, confidence = 0, explicit = false } = {}) {
  const current = normalizeStance(baseline);
  if (!explicit || !Object.hasOwn(current.values, dimension) || clamp01(confidence) < 0.85) {
    return Object.freeze({ stance: current, applied: false, reason: 'explicit-high-confidence-required' });
  }
  const values = { ...current.values, [dimension]: clamp01(value, current.values[dimension]) };
  return Object.freeze({ stance: normalizeStance({ ...current, values }), applied: true, reason: 'explicit-high-confidence' });
}

// [localpatch:mood-in-decision] 心境 nudge 强度：V_cur ∈ [-1,1] 直接加到综合倾向分。
//   0.3 = 心情好最多 +0.3（更容易趋近）、心情差最多 −0.3（更容易回避），不盖过情绪/立场主项。
const MOOD_WEIGHT = 0.3;

export function leanWithStance(signals = {}, stanceInput) {
  const stance = normalizeStance(stanceInput);
  const s = stance.values;
  const positive = clamp01(signals.positive);
  let negative = clamp01(signals.negative);
  const relationship = clamp01(signals.relationship);
  const benefit = clamp01(signals.benefit);
  const care = clamp01(signals.care);
  const creative = clamp01(signals.creative);
  const fairness = clamp01(signals.fairness);
  const autonomy = clamp01(signals.autonomy);
  const curiosity = clamp01(signals.curiosity);
  const tradition = clamp01(signals.tradition);
  const longTermism = clamp01(signals.longTermism);
  // [localpatch:mood-in-decision] 当下心境 V_cur（-1 心情差 ~ +1 心情好）：直接 nudge 综合倾向分。
  //   同样的记忆，心情好更容易趋近、心情差更容易回避——心境是决策的一个独立输入，不经过立场权重。
  const mood = clamp11(signals.mood);
  if (signals.isOwner === true) negative *= (1 - stance.favorOwner);
  const score = (1 - stance.riskAversion) * positive
    - stance.riskAversion * negative
    + (s.loyalty - 0.5) * 2 * relationship
    + (s.care - 0.5) * 2 * care
    + (s.profit - 0.5) * 2 * benefit
    + (s.creativity - 0.5) * 2 * creative
    + (s.fairness - 0.5) * 2 * fairness
    + (s.autonomy - 0.5) * 2 * autonomy
    + (s.curiosity - 0.5) * 2 * curiosity
    + (s.tradition - 0.5) * 2 * tradition
    + (s.longTermism - 0.5) * 2 * longTermism
    + (s.harmony - 0.5) * (positive - negative)
    + MOOD_WEIGHT * mood;
  return Object.freeze({ score, tendency: score < 0 ? '回避' : '趋近', stance, signals: { positive, negative, relationship, benefit, care, creative, fairness, autonomy, curiosity, tradition, longTermism, mood } });
}

/**
 * 取人格卡里「价值立场 / 价值观 / 立场」这一小节的原文（含标题行）。
 * 存在的理由：角色卡是私人设定，把它整份发去模型之前，得先有一个「默认外发范围」。
 * 这个函数就是那个范围：有就用它，没有返回 ''（调用方必须据此拒绝，不许退化成「那就发全文吧」）。
 * 与 deriveStanceFromPersona 共用同一个定位正则，避免「解析」和「取文」两处规则漂移。
 */
export function personaStanceSection(personaText) {
  const text = String(personaText ?? '');
  if (!text.trim()) return '';
  const heading = STANCE_SECTION_RE.exec(text);
  if (!heading) return '';
  const rest = text.slice(heading.index + heading[0].length);
  const next = NEXT_HEADING_RE.exec(rest);
  const body = (next ? rest.slice(0, next.index) : rest).trim();
  return (heading[0].trim() + (body ? '\n' + body : '')).trim();
}
