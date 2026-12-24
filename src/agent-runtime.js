/**
 * agent-runtime.js — 助手服务装配层：把纯逻辑（agent-loop / agent-toolbox）接上真实依赖。
 *
 * 定位（与 runtime/ 同层思路）：纯模块不管「LLM 是谁、文件在哪、终端怎么开」，
 * 本层提供 createAgent(config, deps)，宿主注入真实 complete/fs/exec/fetchFn/scheduler 即可用。
 * 三种宿主都能调：DSH 插件、桌面主程序、测试/CLI（注入假 deps）。
 *
 * 安全默认：
 *   · enabled: false —— 不开就完全不可用（run/tool 返回 disabled，零副作用）；
 *   · allowedLevels 默认只读+写+JSON，terminal/network/llm/schedule 必须显式开；
 *   · workspaceRoot 空则 fallback deps.workspaceRoot（宿主必须给，否则文件工具越界全拒）。
 */
import { assistant } from './agent-loop.js?rev=20261224-v51-correction-note-retry';
import { runTool, TOOL_NAMES, TOOL_LIST } from './agent-toolbox.js?rev=20261224-v51-correction-note-retry';

export const AGENT_RUNTIME_VERSION = 1;

const clampInt = (v, fb, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fb;
};

const ALL_LEVELS = ['read', 'write', 'terminal', 'network', 'json', 'llm', 'schedule'];

export const DEFAULT_AGENT_CONFIG = Object.freeze({
  enabled: false,
  maxSteps: 8,
  workspaceRoot: '',
  allowedLevels: Object.freeze(['read', 'write', 'json']),
  tools: TOOL_NAMES,
});

export function normalizeAgentConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const levels = Array.isArray(src.allowedLevels) ? src.allowedLevels.filter((l) => ALL_LEVELS.includes(l)) : DEFAULT_AGENT_CONFIG.allowedLevels;
  const tools = Array.isArray(src.tools) ? src.tools.filter((t) => TOOL_NAMES.includes(t)) : DEFAULT_AGENT_CONFIG.tools;
  return {
    enabled: src.enabled === true,
    maxSteps: clampInt(src.maxSteps, DEFAULT_AGENT_CONFIG.maxSteps, 1, 40),
    workspaceRoot: String(src.workspaceRoot ?? ''),
    allowedLevels: levels.length ? levels : ['read'],
    tools: tools.length ? tools : DEFAULT_AGENT_CONFIG.tools,
  };
}

/**
 * 创建助手服务。deps 全部注入：{ complete, fs, exec, fetchFn, scheduler, workspaceRoot }。
 * 返回 { config, available, run, tool }。
 */
export function createAgent(config = {}, deps = {}) {
  const cfg = normalizeAgentConfig(config);
  const available = cfg.enabled === true;
  const root = cfg.workspaceRoot || String(deps.workspaceRoot || '');

  async function run(request, opts = {}) {
    if (!available) return { status: 'disabled', answer: '', steps: [], reason: 'agent.enabled !== true' };
    if (typeof deps.complete !== 'function') return { status: 'model-unavailable', answer: '', steps: [] };
    return assistant({
      request,
      purpose: opts.purpose ?? 'answer',
      memories: opts.memories ?? [],
      V_cur: opts.V_cur ?? 0,
      target: opts.target ?? null,
      personaText: opts.personaText ?? '',
      complete: deps.complete,
      tools: cfg.tools,
      deps: { ...deps, workspaceRoot: root },
      maxSteps: opts.maxSteps ?? cfg.maxSteps,
      allowedLevels: opts.allowedLevels ?? cfg.allowedLevels,
      system: opts.system ?? '',
      execTool: typeof deps.execTool === 'function' ? deps.execTool : null,
    });
  }

  async function tool(name, args) {
    if (!available) return { ok: false, error: 'agent 未启用（enabled !== true）' };
    return runTool(name, args, { ...deps, workspaceRoot: root });
  }

  const toolsInfo = TOOL_LIST.filter((t) => cfg.tools.includes(t.name)).map((t) => ({ name: t.name, level: t.level, desc: t.desc }));

  return { config: cfg, available, run, tool, tools: toolsInfo };
}
