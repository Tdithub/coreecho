/**
 * wake-decision.js — 实时「醒/睡」门控的 LLM 决策（接线入口）。
 *
 * 定位（用户 2026-12-04）：把「要不要醒」这道门从规则打分（attend-gate）升级成
 * 「queryCore 感知 + cognize 世界模型 + LLM 决策」。消息实时进来时跑一次：
 *   queryCore（语气/场地/图式/记忆召回/情绪 → 倾向）
 *   + cognize（三支柱：知识 KG + 意志 recallFor + 情感 liking）
 *   + complete（本地 27B 或云模型）→ 判断「醒 / 不醒」
 *
 * 纯逻辑、零 IO；complete 注入（本地/云都可）。默认关 + shadow：算但不改变行为，
 * 观察一阵再开。本地小模型做「醒不醒」快判断，醒之后再走 assistant 的深度决策。
 */
import { queryCore } from '../core/core-terminal.js?rev=20261224-v51-correction-note-retry';
import { cognize } from '../core/mind-model.js?rev=20261224-v51-correction-note-retry';
import { resolveInfoFlow } from './info-flow.js?rev=20261224-v51-correction-note-retry';

export const WAKE_DECISION_VERSION = 1;

export const DEFAULT_WAKE_DECISION_CONFIG = Object.freeze({
  enabled: false,    // 关 = 退回规则 attend-gate
  shadow: true,      // 算但不改变行为（观察档）
  system: '你是 CoreEcho 的唤醒门控。根据下面信息判断要不要「醒」过来接这条消息。只回答一个字：醒 或 不醒。',
});

export function normalizeWakeDecisionConfig(input = {}) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    enabled: raw.enabled === true,
    shadow: raw.shadow !== false,
    system: String(raw.system ?? DEFAULT_WAKE_DECISION_CONFIG.system),
  };
}

/** 把感知 + 世界模型拼成给 LLM 的短 prompt（不含敏感正文，只给结构化信号）。 */
export function buildWakePrompt({ message = '', scene = null, personaScene = null, time = null, tone = null, memories = [], cognition = null } = {}) {
  const lines = [];
  lines.push(`消息：${String(message ?? '').slice(0, 200)}`);
  if (scene) lines.push(`场景：${scene.venue ?? ''}（${scene.privacy ?? ''}）`);
  if (personaScene && personaScene !== scene?.venue) lines.push(`人格场景：${personaScene}`);
  if (time) {
    const d = new Date(Number(time));
    if (!Number.isNaN(d.getTime())) lines.push(`时间：${d.toISOString()}`);
  }
  if (tone) lines.push(`语气：${tone.tone ?? tone.label ?? ''}`);
  const brief = (Array.isArray(memories) ? memories : []).slice(0, 3).map((m) => String(m.title ?? m.text ?? '').slice(0, 60));
  if (brief.length) lines.push(`相关记忆：${brief.join(' / ')}`);
  if (cognition) {
    const kg = Array.isArray(cognition.kg) ? cognition.kg.slice(0, 3).map((k) => String(k).slice(0, 60)).join(' / ') : '';
    const will = cognition.will ?? cognition.purpose ?? '';
    const feel = cognition.feel ?? cognition.liking ?? '';
    if (kg) lines.push(`我知道：${kg}`);
    if (will) lines.push(`我想弄明白：${String(will).slice(0, 60)}`);
    if (feel) lines.push(`我对说话人：${String(feel).slice(0, 60)}`);
  }
  return lines.join('\n');
}

/** 解析 LLM 回答 → { wake: true/false/null }。 */
export function parseWakeAnswer(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (/不醒|别醒|不接|沉默|静默/.test(s)) return false;
  if (/醒|接|回/.test(s)) return true;
  return null;
}

/**
 * 一站式：queryCore 感知 → cognize 世界模型 → LLM 决策。
 * @param {object} opts { message, context, card, personaText, purpose, V_cur, target, complete, config, now }
 * @returns { wake:boolean|null, reason, shadow, prompt, signals, cognition, answer }
 */
export async function decideWake(opts = {}) {
  const cfg = normalizeWakeDecisionConfig(opts.config);
  if (!cfg.enabled) return { wake: null, reason: 'disabled', shadow: true };
  if (typeof opts.complete !== 'function') return { wake: null, reason: 'no-model', shadow: true };

  // 感知：queryCore（只读规则信号）
  let signals = null;
  try { signals = queryCore({ message: opts.message, context: opts.context ?? {}, card: opts.card ?? null, config: opts.coreConfig ?? {} }); } catch {}
  // 世界模型：cognize（三支柱）
  let cognition = null;
  try { cognition = cognize(opts.message, opts.purpose ?? 'decide', opts.memories ?? [], opts.V_cur ?? 0, opts.target ?? null, { personaText: opts.personaText ?? '' }); } catch {}

  // 统一信息流：场景 + 时间 + 来源（QQ 私聊/群聊、B站、桌宠），供 prompt 与工具策略共用。
  const flow = resolveInfoFlow({
    key: opts.key,
    platform: opts.platform,
    message: opts.message,
    now: opts.now,
    isOwner: opts.isOwner,
    relationTier: opts.relationTier,
    source: opts.source,
  });

  const prompt = buildWakePrompt({
    message: opts.message,
    scene: flow.scene,
    personaScene: flow.personaScene,
    time: flow.time,
    tone: signals?.tone,
    memories: signals?.memories ?? opts.memories ?? [],
    cognition,
  });

  let answer = '';
  try { answer = String(await opts.complete({ system: cfg.system, text: prompt }) ?? ''); } catch (e) { return { wake: null, reason: `model-error:${String(e?.message ?? e)}`, shadow: true, prompt, signals, cognition }; }

  const wake = parseWakeAnswer(answer);
  return {
    wake,
    reason: wake === null ? 'unparseable' : 'llm',
    shadow: cfg.shadow,
    prompt,
    signals,
    cognition,
    answer,
    flow,
  };
}
