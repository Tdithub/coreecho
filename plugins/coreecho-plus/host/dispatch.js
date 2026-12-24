/**
 * plugins/coreecho-plus/host/dispatch.js（P7f 自核心宿主 lib/ 迁入） — coreecho 调度中枢（子 agent 循环）
 *
 * 让 QQ 会话的「脑」把「查资料 / 看视频」外包给一个只读子 agent：
 *   脑（qq-chat 会话）调 coreecho_dispatch 工具
 *     → 起一个带 coreecho-dispatch preset 的 spawn 子 agent
 *       （工具面 = 只读 web_search / web_fetch / bili_watch / bili_video）
 *     → 子 agent 多步查清调度目标，把结果写回
 *     → dispatch 工具把结果写进 memory-inbox（短期记忆）+ 返回文本给脑
 *
 * 接线（直接走 DSH 注入的 Cordis Service，不 import DSH 内部包）：
 *   ctx.get('subagents').startActivation({ provider:'spawn', agentPreset:'coreecho-dispatch', ... })
 *   ctx.get('tools').register(tool)  —— 工具 coreecho_dispatch
 */
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { appendMemoryInboxEvent } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
import { recordPromptScene, SCENES } from '../lib/prompt-scenes.js?rev=20261224-v51-correction-note-retry'; // [localpatch:notes-scene]

const TOOL_DESCRIPTION =
  '把「查资料 / 看视频」外包给一个只读子 agent。子 agent 只有 web_search / web_fetch / bili_watch / bili_video ' +
  '四个只读工具，会多步查清目标并把结果写回。当需要联网搜索、抓网页、看 B站视频、核实事实时，用这个工具，而不是自己一步步查。';

const PARAMETERS = {
  type: 'object',
  properties: {
    goal: { type: 'string', description: '要查清的目标（一句话说清查什么 / 看什么，子 agent 会据此多步检索）' },
  },
  required: ['goal'],
};

function renderResult(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }];
}

/** 默认记忆写入：把调度结果作为一条「小回音自己说的」事件写进 memory-inbox（短期记忆）。 */
function defaultWriteMemory(goal, text) {
  appendMemoryInboxEvent(activeMemoryPaths(), {
    at: Date.now(),
    platform: 'qq',
    sender: 'coreecho-dispatch',
    isSelf: true,
    direct: true,
    text: `【调度】${goal}\n${text}`,
  });
}

/**
 * 注册 coreecho 调度中枢工具。
 * @param {object} ctx    coreecho 插件 ctx（apply 传入）
 * @param {object} opts   { enabled: boolean, log: (msg)=>void, writeMemory?: (goal, text)=>void }
 * @returns {() => void} 同步 disposer
 */
export function registerDispatch(ctx, { enabled, log, writeMemory = defaultWriteMemory }) {
  if (enabled !== true) return () => {};

  const tool = {
    name: 'coreecho_dispatch',
    description: TOOL_DESCRIPTION,
    parameters: PARAMETERS,
    output: { schema: {}, render: renderResult },
    async execute(args, execution) {
      const goal = String(args?.goal ?? '').trim();
      if (!goal) throw Object.assign(new Error('调度目标 goal 不能为空'), { code: 'DISPATCH_NO_GOAL' });

      const parent = execution?.agent;
      if (!parent) {
        throw Object.assign(new Error('无法确定当前会话 Agent（execution.agent 缺失）'), { code: 'DISPATCH_NO_AGENT' });
      }

      const subagents = ctx.get('subagents');
      if (!subagents) {
        throw Object.assign(new Error('DSH 未提供 subagents 服务'), { code: 'SUBAGENTS_UNAVAILABLE' });
      }

      const activation = await subagents.startActivation({
        provider: 'spawn',
        label: 'coreecho-dispatch',
        name: 'dispatch',
        prompt: [{ type: 'text', text: goal }],
        parent,
        signal: execution?.signal,
        agentPreset: 'coreecho-dispatch',
        delivery: 'caller',
      });

      // [localpatch:notes-scene] 子 agent 是「工具人」，不该带日记/锚点：
      // 认场景认的是会话 id，所以这里把 childId 登记成 dispatch（notes.js 见到就整段不出）。
      try { recordPromptScene(activation?.childId, SCENES.DISPATCH, { key: goal.slice(0, 60) }); } catch { /* 登记失败=降级成本地场景，无害 */ }

      let result;
      try {
        result = await activation.result;
      } finally {
        try { await activation.dispose(); } catch { /* 忽略 dispose 错误 */ }
      }

      const text = (result?.output ?? [])
        .filter((b) => b?.type === 'text')
        .map((b) => b?.text ?? '')
        .join('')
        .trim();

      // 结果写短期记忆（memory-inbox），供 bridge 后续提炼进长期记忆。
      if (text) {
        try {
          writeMemory(goal, text);
        } catch (e) {
          log?.(`[dispatch] 写 memory-inbox 失败：${e?.message ?? e}`);
        }
      }

      return { goal, stopReason: result?.stopReason ?? 'completed', text };
    },
  };

  ctx.effect(function* () {
    const tools = ctx.get('tools');
    if (tools) {
      try {
        yield tools.register(tool);
      } catch (e) {
        log?.(`[dispatch] tools 注册失败：${e?.message}`);
      }
    } else {
      log?.('[dispatch] 未找到 tools 服务，coreecho_dispatch 工具未注册');
    }
  }, 'coreecho.dispatch');

  log?.('[dispatch] 已注册 coreecho_dispatch 工具（调度中枢）');
  return () => {};
}
