/**
 * scene-tool-gate.js — 场景 → 工具（影子 + 矩阵）的唯一判定逻辑。
 *
 * 设计来源：docs/handoffs/2026-12-04-full-package.md §4.5。DSH 的 tools service
 * 没有「按会话取一份工具清单」的入口（工具注册一次全局可见），真正可按步生效的钩子
 * 是 `register(def, { when })`（进 schema 前）与 `tools.guard`（执行期）。本模块只服务
 * 后者：调用守卫时拿工具名 + 会话 key → resolveInfoFlow 得场景 → 场景矩阵判可不可用。
 *
 * 判定发生在**工具执行之前**：guard 返回拒绝 → 工具不跑，拒绝原因回给模型。
 * `shadow: true` 时照常判定、只落样本不拦（跑几天看分布，再决定开不开）。
 *
 * 场景变量（2026-12-07 用户要求补全）：
 *   · 渠道：venue = qq-group / qq-private（群/私）
 *   · 时间：band = lateNight 0–5 / morning 6–8 / day 9–17 / evening 18–22 / night 23
 *   · 人物：speakerRole = owner / member（群里非主人）/ guest（私聊非主人）
 * 缺省（没有矩阵规则命中）仍走 info-flow 的基础策略，行为与旧版一致。
 *
 * 纯函数、零 IO：读文件/查桥接都在插件层（plugins/coreecho/scene-gate-guard.mjs）。
 */

import { resolveInfoFlow, sceneToolPolicy } from './info-flow.js?rev=20261224-v51-correction-note-retry';
import { categoryOfTool } from './tool-registry.js?rev=20261224-v51-correction-note-retry';

export const SCENE_TOOL_GATE_VERSION = 1;

/** 缺省=关；打开后缺省仍是影子（`shadow` 只有显式 false 才拦）。 */
export const DEFAULT_SCENE_GATE_CONFIG = Object.freeze({ enabled: false, shadow: true });

/** 时间带边界（小时，本地时区）：[0,6) 深夜 → [6,9) 早 → [9,18) 白天 → [18,23) 晚 → [23,24) 深夜。 */
export const HOUR_BANDS = Object.freeze([
  { from: 0, to: 6, band: 'lateNight' },
  { from: 6, to: 9, band: 'morning' },
  { from: 9, to: 18, band: 'day' },
  { from: 18, to: 23, band: 'evening' },
  { from: 23, to: 24, band: 'lateNight' },
]);

export function hourBandOf(ms = Date.now()) {
  const d = new Date(Number.isFinite(Number(ms)) ? Number(ms) : Date.now());
  const h = d.getHours();
  for (const row of HOUR_BANDS) {
    if (h >= row.from && h < row.to) return row.band;
  }
  return 'day';
}

/** 会话 key → 平台口径。group:123 → group，private:456 → private。 */
export function platformOfKey(key) {
  return String(key ?? '').trim().startsWith('group:') ? 'group' : 'private';
}

/** 人物角色：主人 / 群友 / 私聊外来者。 */
export function speakerRoleOf({ key, isOwner = false } = {}) {
  if (isOwner === true) return 'owner';
  return platformOfKey(key) === 'group' ? 'member' : 'guest';
}

export function normalizeSceneGateConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const matrix = Array.isArray(src.matrix) ? src.matrix.filter((r) => r && typeof r === 'object') : null;
  return {
    enabled: src.enabled === true,
    shadow: src.shadow !== false,
    matrix,
  };
}

const asList = (v) => {
  if (v == null) return null;
  if (Array.isArray(v)) return v.map((x) => String(x)).filter(Boolean);
  const one = String(v).trim();
  return one ? [one] : null;
};

/** 规则匹配：规则里出现的维度全部命中才算命中；缺省维度 = 通配。 */
function ruleMatches(rule, scene) {
  const m = rule?.match && typeof rule.match === 'object' ? rule.match : null;
  if (!m) return false;
  const eq = (want, got) => (want == null ? true : String(want) === String(got));
  const inList = (want, got) => {
    const list = asList(want);
    return list == null ? true : list.includes(String(got));
  };
  return eq(m.venue, scene.venue)
    && inList(m.channel, scene.channel)
    && inList(m.band, scene.band)
    && inList(m.speakerRole, scene.speakerRole)
    && inList(m.category, scene.category)
    && inList(m.tool, scene.tool);
}

/**
 * 用原子化的矩阵规则判一个场景。第一条命中的规则说了算。
 * @returns {{hit:boolean, allowed:boolean, reason:string, rule:object|null}}
 */
export function evaluateSceneMatrix(matrix, scene) {
  if (!Array.isArray(matrix) || !matrix.length) return { hit: false, allowed: false, reason: '', rule: null };
  for (const rule of matrix) {
    if (!ruleMatches(rule, scene)) continue;
    const action = String(rule?.action ?? '').trim();
    if (action !== 'allow' && action !== 'deny') continue;
    return {
      hit: true,
      allowed: action === 'allow',
      reason: String(rule?.reason ?? '') || (action === 'allow' ? 'matrix-allow' : 'matrix-deny'),
      rule,
    };
  }
  return { hit: false, allowed: false, reason: '', rule: null };
}

/**
 * 判定一个工具调用在某会话里该不该放行。
 *
 * `venue` / `channel` 是**声明式覆盖**：没有 QQ 会话 key 的通道（只读调度子 agent、
 * 以后的桌宠/B站独立会话）没法靠 `/api/sessions` 反查归属，若不给声明就只能整条通道
 * 不采样——那正是 2026-12-10 那次「样本只覆盖 QQ」的根因。声明场地后仍走同一份
 * `sceneToolPolicy`，只是场景四维里的 venue 由调用方说了算（矩阵规则照样能命中）。
 *
 * @param {{key?:string, name?:string, isOwner?:boolean, now?:number, config?:object,
 *          venue?:string, channel?:string}} input
 * @returns {{enabled:boolean, shadow:boolean, allowed:boolean, venue:string, channel:string,
 *            band:string, speakerRole:string, category:string, tool:string, key:string,
 *            decision:string, reason:string}}
 */
export function decideSceneTool({
  key,
  name,
  isOwner = false,
  now = Date.now(),
  config = DEFAULT_SCENE_GATE_CONFIG,
  venue: venueOverride = '',
  channel: channelOverride = '',
} = {}) {
  const cfg = normalizeSceneGateConfig(config);
  const tool = String(name ?? '').trim();
  const category = categoryOfTool(tool);
  const sessionKey = String(key ?? '').trim();
  const declaredVenue = String(venueOverride ?? '').trim();
  const channel = String(channelOverride ?? '').trim() || platformOfKey(sessionKey);
  const band = hourBandOf(now);
  const speakerRole = speakerRoleOf({ key: sessionKey, isOwner });
  const base = {
    enabled: cfg.enabled,
    shadow: cfg.shadow,
    allowed: true,
    venue: declaredVenue,
    channel,
    band,
    speakerRole,
    category,
    tool,
    key: sessionKey,
    decision: 'disabled',
    reason: '',
  };
  // 关着 = 全放行（零开销路径，日志里也不会出现）。
  // 声明了 venue 的通道没有会话 key，此时仍然要判定。
  if (cfg.enabled !== true || (!sessionKey && !declaredVenue) || !tool) return base;

  const flow = sessionKey ? resolveInfoFlow({ key: sessionKey, platform: channel, message: '', isOwner }) : null;
  const venue = declaredVenue || String(flow?.scene?.venue ?? '');
  const policyScene = declaredVenue ? { ...(flow?.scene ?? {}), venue: declaredVenue } : flow?.scene;
  const scene = { venue, channel, band, speakerRole, category, tool };
  const policyAllowed = sceneToolPolicy(policyScene)({ name: tool, category }) === true;

  // 矩阵优先级高于基础策略：命中即定，不命中才回落到 info-flow 的旧策略。
  const matrixVerdict = evaluateSceneMatrix(cfg.matrix, scene);
  if (matrixVerdict.hit) {
    return {
      ...base,
      allowed: matrixVerdict.allowed,
      venue,
      decision: matrixVerdict.allowed ? 'matrix-allow' : 'matrix-deny',
      reason: matrixVerdict.reason,
    };
  }
  return {
    ...base,
    allowed: policyAllowed,
    venue,
    decision: policyAllowed ? 'policy-allow' : 'policy-deny',
    reason: policyAllowed ? '' : `场景「${venue || '未知'}」不允许 ${category} 类工具`,
  };
}

/**
 * 影子样本（一行一条，给后面统计用）。
 * 记录**每一次判定**（放行与拦下都记），字段含场景四维 + 决定 + 原因，不含消息正文。
 */
export function shadowSample(result, { at = Date.now() } = {}) {
  if (!result || result.enabled !== true) return null;
  return {
    at: new Date(Number(at) || Date.now()).toISOString(),
    key: result.key,
    venue: result.venue,
    channel: result.channel,
    band: result.band,
    speakerRole: result.speakerRole,
    tool: result.tool,
    category: result.category,
    allowed: result.allowed === true,
    decision: result.decision,
    reason: result.reason || '',
    shadow: result.shadow === true,
  };
}
