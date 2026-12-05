/**
 * tool-registry.js — 统一工具注册表：把 QQ/B站/搜索/CUA 工具和通用工具归到同一张表，
 * 按名字推断 category，供 sceneToolPolicy 按场景过滤（D11）。
 *
 * 现在通用 15 工具在 agent-toolbox，QQ/B站 是各自 MCP 工具，都没有 category 字段，
 * 场景过滤按 tool.category 兜底成 generic → 全放行，等于没过滤。这里按名字前缀推断：
 *   qq_* → qq    bili_* → bili    web_search / search_* → search    cua_* / computer_use → cua
 *   其余 → generic
 *
 * 纯函数、零 IO。categoryOfTool 是「名字 → 类别」的唯一来源，别处不要再手写一份。
 */

export const TOOL_REGISTRY_VERSION = 2;

/** MCP 工具名形如 `mcp__<server>__<tool>`：分类先看 server（cua / web-search-safe），再看内层名字（qq_ / bili_）。 */
const MCP_NAME = /^mcp__(.+?)__(.+)$/;

export function bareToolName(name) {
  const n = String(name ?? '').trim();
  const m = n.match(MCP_NAME);
  return m ? m[2] : n;
}

/** MCP server 名（非 MCP 工具返回空串）。 */
export function mcpServerOf(name) {
  const m = String(name ?? '').trim().match(MCP_NAME);
  return m ? String(m[1]) : '';
}

/** 名字前缀 → 类别（顺序敏感，先精确后前缀）。 */
export const TOOL_CATEGORY_RULES = Object.freeze([
  { test: (n) => /^qq_/.test(n), category: 'qq' },
  { test: (n) => /^bili_/.test(n), category: 'bili' },
  { test: (n) => /^(web_?search|search_|search$)/.test(n), category: 'search' },
  { test: (n) => /^(cua_|computer_?use)/.test(n), category: 'cua' },
]);

export function categoryOfTool(name) {
  const server = mcpServerOf(name);
  // MCP server 本身就是能力边界：cua 服务器只供 cua 类，web-search-safe 只供 search 类。
  if (server === 'cua') return 'cua';
  if (/^web-?search/.test(server)) return 'search';
  const n = bareToolName(name);
  if (!n) return 'generic';
  for (const rule of TOOL_CATEGORY_RULES) {
    if (rule.test(n)) return rule.category;
  }
  return 'generic';
}

/** 给工具列表补 category（已有 category 用已有的，否则按名字推断）。 */
export function categorizeTools(tools) {
  return (Array.isArray(tools) ? tools : []).map((t) => {
    const c = t && typeof t === 'object' && t.category ? String(t.category) : categoryOfTool(t?.name ?? t);
    return { ...(t && typeof t === 'object' ? t : { name: String(t) }), category: c };
  });
}

/** 便捷：按名字把工具集归类成 { qq, bili, search, cua, generic }。 */
export function toolsByCategory(tools) {
  const out = { qq: [], bili: [], search: [], cua: [], generic: [] };
  for (const t of categorizeTools(tools)) out[t.category]?.push(t);
  return out;
}
