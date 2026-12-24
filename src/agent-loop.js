/**
 * agent-loop.js — 行动层 + 多步 agentic 循环（设计稿 v44–v47）。
 *
 * 想→做→看→再做：LLM 生成工具调用 → 执行 → 结果喂回 → 循环到最终回答或步数上限。
 * 与 core/ 的认知（cognize）咬合：assistant() 先 cognize 拿知识/意志/情感，再进工具循环。
 *
 * 全部依赖注入（complete / runTool 的 deps），纯逻辑、可单测、可复现。
 * 权限按工具 level 过滤（allowedLevels），敏感工具（terminal/network/llm/schedule）默认关，
 * 由调用方显式开。
 */
import { runTool, TOOL_NAMES, TOOL_LEVEL_BY_NAME, TOOL_LIST } from './agent-toolbox.js?rev=20261224-v51-correction-note-retry';
import { cognize } from '../core/mind-model.js?rev=20261224-v51-correction-note-retry';

export const AGENT_LOOP_VERSION = 1;

export const DEFAULT_MAX_STEPS = 8;
export const DEFAULT_ALLOWED_LEVELS = Object.freeze(['read', 'write', 'json']);

const clampInt = (v, fb, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fb;
};

/** 解析 LLM 返回：{final} 或 {tool,args}。支持 JSON 字符串、带围栏的文本、裸对象。 */
export function parseAgentResponse(response) {
  let raw = response;
  if (typeof raw === 'string') {
    let text = raw.trim();
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) text = fence[1].trim();
    try { raw = JSON.parse(text); } catch { return { final: raw }; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { final: String(raw ?? '') };
  if (typeof raw.final === 'string') return { final: raw.final };
  if (typeof raw.tool === 'string' && TOOL_NAMES.includes(raw.tool)) {
    return { tool: raw.tool, args: raw.args && typeof raw.args === 'object' ? raw.args : {} };
  }
  return { final: String(raw.final ?? raw.answer ?? raw.text ?? '') };
}

function toolBlock(messages, tools) {
  const lines = TOOL_LIST.filter((t) => tools.includes(t.name)).map((t) => `- ${t.name}(${t.params.join(', ')}): ${t.desc}`);
  return lines.join('\n');
}

/**
 * 多步 agentic 循环。
 * @returns { status:'done'|'max-steps'|'model-unavailable'|'invalid-response', answer, steps }
 */
export async function runAgentLoop({
  request = '',
  memories = [],
  V_cur = 0,
  tools = TOOL_NAMES,
  complete,
  maxSteps = DEFAULT_MAX_STEPS,
  system = '',
  deps = {},
  allowedLevels = DEFAULT_ALLOWED_LEVELS,
  execTool = runTool,
} = {}) {
  if (typeof complete !== 'function') return { status: 'model-unavailable', answer: '', steps: [] };
  const steps = [];
  const messages = [];
  const sys = system || '你是助手。要么给最终回答 {"final":"..."}，要么调用工具 {"tool":"名字","args":{...}}。工具结果会回传，继续直到能给最终回答。只输出 JSON。';
  const allowed = new Set(allowedLevels);
  const offered = TOOL_LIST.filter((t) => tools.includes(t.name));
  if (!offered.length) return { status: 'invalid-response', answer: '没有可用工具', steps: [] };

  for (let i = 0; i < clampInt(maxSteps, DEFAULT_MAX_STEPS, 1, 40); i += 1) {
    let response;
    try {
      response = await complete({
        system: sys,
        request,
        V_cur,
        tools: toolBlock(messages, tools),
        messages: messages.slice(-40),
      });
    } catch {
      return { status: 'model-error', answer: '', steps };
    }
    const parsed = parseAgentResponse(response);
    if (parsed.final !== undefined) {
      return { status: 'done', answer: parsed.final, steps };
    }
    if (parsed.tool) {
      const level = TOOL_LEVEL_BY_NAME[parsed.tool];
      if (!allowed.has(level)) {
        messages.push({ role: 'tool', content: JSON.stringify({ ok: false, error: `工具 ${parsed.tool} 需要 ${level} 权限，未授权` }) });
        steps.push({ step: i, tool: parsed.tool, args: parsed.args, denied: level });
        continue;
      }
      const result = await execTool(parsed.tool, parsed.args, deps);
      messages.push({ role: 'assistant', content: JSON.stringify({ tool: parsed.tool, args: parsed.args }) });
      messages.push({ role: 'tool', content: JSON.stringify(result) });
      steps.push({ step: i, tool: parsed.tool, args: parsed.args, result });
      continue;
    }
    return { status: 'invalid-response', answer: '', steps };
  }
  return { status: 'max-steps', answer: '', steps };
}

/**
 * 行动层 facade（v44）：cognize（知识+意志+情感）→ 多步工具循环。
 * 返回 { status, answer, cognition, steps }；认知结果是只读上下文，不写记忆。
 */
export async function assistant({
  request = '',
  purpose = 'answer',
  memories = [],
  V_cur = 0,
  target = null,
  personaText = '',
  complete,
  tools = TOOL_NAMES,
  deps = {},
  maxSteps = DEFAULT_MAX_STEPS,
  allowedLevels = DEFAULT_ALLOWED_LEVELS,
  system = '',
  execTool = null,
} = {}) {
  const cognition = cognize(request, purpose, memories, V_cur, target, { personaText });
  const loop = await runAgentLoop({
    request,
    memories: cognition.recalled ?? [],
    V_cur,
    tools,
    complete,
    maxSteps,
    system,
    deps,
    allowedLevels,
    ...(execTool ? { execTool } : {}),
  });
  return {
    ...loop,
    cognition,
    // [localpatch:basis] P2「做了依据」：显式带出「为什么做（purpose）+ 依据哪条记忆（recalled 文本）」，
    // 供 shadow/审计追「这次工具动作 ↔ 哪条意图/记忆」。只读、不写记忆。
    basis: {
      purpose: String(purpose ?? 'answer'),
      recalled: (cognition?.recalled ?? []).map((t) => String(t ?? '').slice(0, 60)).filter(Boolean),
    },
  };
}
