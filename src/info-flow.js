/**
 * info-flow.js — 终端处理的「一条信息流」：场景 + 时间 + 来源 + 人格场景 + 工具策略。
 *
 * 用户 2026-12-04：终端处理的不只是「一条消息」，而是一条带场景/时间的完整信息流
 * （QQ 私聊 / 群聊、B站，各自不同）。resolveInfoFlow 把散在 scene/persona/security 的场景判定
 * 收成一个统一对象，下游（decideWake / assistant）按它切换回答与工具。
 *
 * 纯函数、零 IO。sceneToolPolicy 是「场景 → 可用工具」的粗闸（更细的 QQ 工具面由 bridge 守卫管）。
 */
import { resolveScene } from './scene.js?rev=20261224-v51-correction-note-retry';
import { securityDecision } from './security-gate.js?rev=20261224-v51-correction-note-retry';
import { categorizeTools } from './tool-registry.js?rev=20261224-v51-correction-note-retry';

export const INFO_FLOW_VERSION = 1;

/**
 * 解析一条信息流。
 * @param {object} opts { key, platform, message, now, isOwner, relationTier, source, conversationKey }
 * @returns { scene, personaScene, decision, time, source, message }
 */
export function resolveInfoFlow({ key = '', platform = '', message = '', now = Date.now(), isOwner = false, relationTier = 0, source = '', conversationKey = '' } = {}) {
  const k = String(key ?? '');
  const scene = resolveScene({
    key: k,
    platform,
    isPrivate: k.startsWith('private:') || String(source).startsWith('pet') || platform === 'pet',
    isPet: platform === 'pet' || String(source).startsWith('pet'),
    isDesktop: platform === 'desktop',
  });
  // personaScene 与 persona-layers 的 PERSONA_SCENES 对齐（qq-group/qq-private/bili/pet）
  const personaScene = (scene.venue === 'desktop') ? 'pet' : scene.venue;
  const decision = securityDecision({ scene, isOwner, relationTier });
  return {
    scene,
    personaScene,
    decision,
    time: Number(now) || Date.now(),
    source: String(source ?? platform ?? ''),
    message: String(message ?? ''),
    // 会话标识：供 trace / 下游按会话归集（文档承诺过，之前签名漏接）。
    conversationKey: String(conversationKey ?? k ?? ''),
  };
}

/**
 * 场景 → 工具策略（粗闸）。返回一个 filter(tool) 判定该工具在此场景是否可用。
 * tool.category 约定：'generic'（通用 15）/ 'qq' / 'bili' / 'search' / 'cua'；缺省按 generic 对待。
 */
export function sceneToolPolicy(scene) {
  const venue = String(scene?.venue ?? 'qq-private');
  const allow = (category = 'generic') => {
    if (venue === 'pet' || venue === 'desktop') return true;                 // 桌宠全局端：全开
    if (venue === 'qq-private') return category !== 'bili';                 // 私聊：除 B站 外都行
    if (venue === 'qq-group') return category === 'qq' || category === 'generic'; // 群聊：只 qq + 通用
    if (venue === 'bili') return category === 'bili' || category === 'generic';   // B站：只 bili + 通用
    return true;
  };
  return (tool) => allow(String(tool?.category ?? 'generic'));
}

/**
 * 按场景过滤工具列表（含 QQ/B站 工具面 + 通用工具）。返回 { allowed, denied, policy } 供诊断。
 * tool.category 约定：'generic'（通用）/ 'qq' / 'bili' / 'search' / 'cua'；缺省按 generic。
 */
export function filterToolsByScene(scene, tools) {
  const policy = sceneToolPolicy(scene);
  // 先按名字归类（QQ/B站 工具没有 category 字段，靠 tool-registry 推断），再按场景过滤。
  const list = categorizeTools(tools);
  return {
    allowed: list.filter(policy),
    denied: list.filter((t) => !policy(t)),
    policy,
  };
}

/** 场景→工具一键入口：返回该场景允许的工具名数组。
 *  接线点：桥接在 DSH tools service 按会话暴露工具（通用 + QQ/B站 + 搜索 + cua）时，
 *  用 resolveInfoFlow 解析出 scene，再调 toolsForScene(scene, allTools) 得到该场景该有的工具面。 */
export function toolsForScene(scene, tools) {
  return filterToolsByScene(scene, tools).allowed.map((t) => (t && typeof t === 'object' ? t.name : t));
}
