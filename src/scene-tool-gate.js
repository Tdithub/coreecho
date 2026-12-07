/**
 * scene-tool-gate.js — 场景 → 工具（A 影子版）的唯一判定逻辑。
 *
 * 设计来源：docs/handoffs/2026-12-04-full-package.md §4.5。DSH 的 tools service
 * 没有「按会话取一份工具清单」的入口（工具注册一次全局可见），真正可按步生效的钩子
 * 是 `register(def, { when })`（进 schema 前）与 `tools.guard`（执行期）。本模块只服务
 * 后者：调用守卫时拿工具名 + 会话 key → resolveInfoFlow 得场景 → sceneToolPolicy 判可不可用。
 *
 * 为什么先影子：场景判定依赖「sessionId ↔ QQ 会话 key」的映射，判错了会直接把该场景的
 * 工具面砍掉（例如群里不能再查资料）。所以默认 enabled=false；打开后 shadow 默认仍是 true，
 * 只记样本不拦——跑几天看真实分布，再决定要不要真拦、要不要上注册期 when。
 *
 * 纯函数、零 IO：读文件/查桥接都在插件层（plugins/coreecho/qq-scene-gate.mjs）。
 */

import { resolveInfoFlow, sceneToolPolicy } from './info-flow.js?rev=20261207-v15';
import { categoryOfTool } from './tool-registry.js?rev=20261207-v15';

export const SCENE_TOOL_GATE_VERSION = 1;

/** 缺省=关；打开后缺省仍是影子（`shadow` 只有显式 false 才拦）。 */
export const DEFAULT_SCENE_GATE_CONFIG = Object.freeze({ enabled: false, shadow: true });

export function normalizeSceneGateConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: src.enabled === true,
    shadow: src.shadow !== false,
  };
}

/** 会话 key → 平台口径。group:123 → group，private:456 → private。 */
export function platformOfKey(key) {
  return String(key ?? '').trim().startsWith('group:') ? 'group' : 'private';
}

/**
 * 判定一个工具调用在某会话里该不该放行。
 * @returns {{ enabled:boolean, shadow:boolean, allowed:boolean, venue:string, category:string, tool:string, key:string }}
 */
export function decideSceneTool({ key, name, isOwner = false, config = DEFAULT_SCENE_GATE_CONFIG } = {}) {
  const cfg = normalizeSceneGateConfig(config);
  const tool = String(name ?? '').trim();
  const category = categoryOfTool(tool);
  const sessionKey = String(key ?? '').trim();
  const base = { enabled: cfg.enabled, shadow: cfg.shadow, allowed: true, venue: '', category, tool, key: sessionKey };
  // 关着 = 全放行（零开销路径，日志里也不会出现）。
  if (cfg.enabled !== true || !sessionKey || !tool) return base;
  const flow = resolveInfoFlow({ key: sessionKey, platform: platformOfKey(sessionKey), message: '', isOwner });
  const venue = String(flow?.scene?.venue ?? '');
  const allowed = sceneToolPolicy(flow?.scene)({ name: tool, category });
  return { ...base, allowed: allowed === true, venue };
}

/** 影子样本（一行一条，给后面统计用；不含消息内容，只记「谁在什么场景想调什么」）。 */
export function shadowSample(result, { at = Date.now() } = {}) {
  if (!result || result.enabled !== true || result.allowed !== false) return null;
  return {
    at: new Date(Number(at) || Date.now()).toISOString(),
    key: result.key,
    venue: result.venue,
    tool: result.tool,
    category: result.category,
    shadow: result.shadow === true,
  };
}
