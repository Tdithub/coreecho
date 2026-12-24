// [localpatch:self-model] 伙伴的「自我」：把 图式(世界观) + 立场(价值观) + 人格(身份) + 状态 聚成
// 一个显式自我对象，供注入块 / 决策引用 —— 补「屏幕里是谁」。
//
// 纯函数、零 IO；不 import memory-card / DSH。身份定位（2026-12-05 用户定）：
// 她是「伙伴」，不是 SurfCore 那种「管家监管鲸鱼娘」的主仆，也不是被监管的助手/宠物。
// 所以 identity.role 恒为「伙伴」。
//
// 默认关：本模块只提供 buildSelfModel，不自己接线；宿主要在注入块/决策里用，需显式接（shadow 先观测）。
import { DEFAULT_STANCE, STANCE_LABELS } from '../core/stance.js?rev=20261224-v51-correction-note-retry';

export const SELF_MODEL_VERSION = 1;

/** 立场里「显著」的价值观：偏离中性 0.5 达到 threshold 的维度（她「信什么」/「回避什么」）。 */
export function pickSalientValues(stance = null, { threshold = 0.2 } = {}) {
  const s = stance && typeof stance === 'object' ? stance : DEFAULT_STANCE;
  const values = s.values && typeof s.values === 'object' ? s.values : {};
  const t = Number.isFinite(Number(threshold)) ? Math.max(0, Math.min(0.5, Number(threshold))) : 0.2;
  const out = [];
  for (const [key, labels] of Object.entries(STANCE_LABELS)) {
    const v = Number(values[key]);
    if (!Number.isFinite(v)) continue;
    const dev = Math.abs(v - 0.5);
    if (dev >= t) {
      out.push({
        key,
        label: String((Array.isArray(labels) ? labels : [])[0] ?? key),
        value: Math.round(v * 100) / 100,
        direction: v > 0.5 ? '重视' : '回避',
      });
    }
  }
  return out.sort((a, b) => Math.abs(b.value - 0.5) - Math.abs(a.value - 0.5));
}

/** 人格卡摘要：取第一行（通常是「她是谁」的开场），截断到 maxChars。 */
export function summarizePersona(personaText = '', maxChars = 80) {
  const t = String(personaText ?? '').trim();
  if (!t) return '';
  const first = t.split(/\n+/)[0] ?? '';
  return first.slice(0, Math.max(0, Number(maxChars) || 80));
}

/**
 * 聚合自我。
 * @param {object} input
 * @param {Array}  [input.schemas]     图式列表（core/schema.js buildSchemas 输出，取 centroid/memberCount）
 * @param {object} [input.stance]      立场（core/stance.js DEFAULT_STANCE / deriveStanceFromPersona）
 * @param {string} [input.personaText] 人格卡文本
 * @param {object} [input.mood]        当前心境 { Vcp, Vcn }（可空）
 * @param {Array}  [input.purposes]    最近的「想做」（purpose-engine / 意图，可空）
 * @returns {{worldview, values, identity, state, text}}
 */
export function buildSelfModel({
  schemas = [],
  stance = null,
  personaText = '',
  mood = null,
  purposes = [],
} = {}) {
  const worldview = (Array.isArray(schemas) ? schemas : [])
    .filter((s) => s && typeof s === 'object')
    .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
    .map((s) => ({ text: String(s.centroid ?? '').trim(), memberCount: Number(s.memberCount) || 0 }))
    .filter((s) => s.text);

  const values = pickSalientValues(stance);

  const identity = { role: '伙伴', persona: summarizePersona(personaText) };

  const state = {
    mood: mood && typeof mood === 'object' && Number.isFinite(Number(mood.Vcp))
      ? { Vcp: Math.round((Number(mood.Vcp) || 0) * 100) / 100, Vcn: Math.round((Number(mood.Vcn) || 0) * 100) / 100 }
      : null,
    purposes: (Array.isArray(purposes) ? purposes : []).slice(0, 3).map((p) => String(p ?? '').trim()).filter(Boolean),
  };

  const model = { worldview, values, identity, state };
  return { ...model, text: renderSelfText(model) };
}

/** 渲染成一段可注入文本：我是谁 / 我信什么 / 我看世界 / 我现在怎样。 */
/**
 * [localpatch:self-model-dedup] 数据附注：给认知块用的一小句，**不单独成块**。
 * 为什么：self-model 和认知卡都讲「我」，各占一段会读成两个人在说话；
 * 附注形式（括注）保持「她的话为主、算的为辅」。
 * @returns {string} 如「（最近的我：偏向诚实、关心；心境偏正）」；没数据给空串
 */
export function renderSelfAside(model, { maxValues = 3 } = {}) {
  const m = model && typeof model === 'object' ? model : {};
  const vals = Array.isArray(m.values) ? m.values : [];
  const st = m.state && typeof m.state === 'object' ? m.state : {};
  const bits = [];
  const valLine = vals.slice(0, Math.max(0, Math.floor(Number(maxValues) || 3))).map((v) => v.label).filter(Boolean).join('、');
  if (valLine) bits.push(`偏向${valLine}`);
  const mood = st.mood || null;
  if (mood) {
    const vcp = Number(mood.Vcp) || 0;
    const vcn = Number(mood.Vcn) || 0;
    if (vcp - vcn > 0.15) bits.push('心境偏正');
    else if (vcn - vcp > 0.15) bits.push('心境偏负');
  }
  if (!bits.length) return '';
  return `（最近的我：${bits.join('；')}）`;
}

export function renderSelfText(model) {
  const m = model && typeof model === 'object' ? model : {};
  const vals = Array.isArray(m.values) ? m.values : [];
  const wv = Array.isArray(m.worldview) ? m.worldview : [];
  const st = m.state && typeof m.state === 'object' ? m.state : {};

  // [localpatch:self-model-dedup] 2026-12-09：删掉原来的首句「我是你的伙伴（不是被监管的助手或宠物）」。
  //   它是**身份宣言**，属于人格卡（persona）——一旦本模块接线，注入里会和人格卡/认知卡
  //   出现两个「我不是助手」，既费字又可能措辞打架。
  //   本模块只出「算得出来的东西」：我信什么 / 我看世界 / 我现在怎样。
  //   原则：写的归写（人格卡、认知卡），算的归算（本模块、认知块），互不冒充。
  const parts = [];
  const valLine = vals.slice(0, 4).map((v) => v.label).filter(Boolean).join('、');
  if (valLine) parts.push(`我信：${valLine}。`);
  const wvLine = wv.slice(0, 3).map((w) => w.text).filter(Boolean).join('；');
  if (wvLine) parts.push(`我看世界：${wvLine}。`);
  const moodLine = st.mood ? `现在心境：正 ${st.mood.Vcp} / 负 ${st.mood.Vcn}` : '';
  const purpLine = (Array.isArray(st.purposes) && st.purposes.length) ? `最近想：${st.purposes.join('；')}` : '';
  const stateLine = [moodLine, purpLine].filter(Boolean).join('；');
  if (stateLine) parts.push(`${stateLine}。`);
  return parts.join('\n');
}
