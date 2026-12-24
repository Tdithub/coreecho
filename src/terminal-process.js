// [localpatch:terminal-process] 终端唯一处理入口（P「信息处理在终端」第一步）。
//
// 落实「信息处理在终端，插件只传数据返回结果」：插件/桌面只调 processTerminal，
// 终端自己完成「场景解析 → 感知(queryCore) → 世界模型+工具(assistant，内部 cognize) →
// 场景闸工具 → 醒睡 → 回复 + trace」，插件拿 {reply, toolCalls} 去执行/回话。
//
// 纯组合、零 IO（queryCore / complete / execTool 都由宿主注入，便于单测与独立宿主复用）。
import { resolveInfoFlow, toolsForScene } from './info-flow.js?rev=20261224-v51-correction-note-retry';
import { composeDecisionTrace } from './decision-trace.js?rev=20261224-v51-correction-note-retry';
import { assistant } from './agent-loop.js?rev=20261224-v51-correction-note-retry';
import { TOOL_NAMES } from './agent-toolbox.js?rev=20261224-v51-correction-note-retry';
import { detectIntent, INTENT_TO_PURPOSE } from './intent-detect.js?rev=20261224-v51-correction-note-retry';
import { filterToolsByDevice, normalizeDeviceState } from './device-state.js?rev=20261224-v51-correction-note-retry';
import { normalizeSelfState, moodNetValence, isAsleep } from './self-state.js?rev=20261224-v51-correction-note-retry';

export const TERMINAL_PROCESS_VERSION = 1;

/**
 * @param {object} opts
 * @param {object} opts.info          统一信息信封 { text, key, platform, who, relation, ts, source, conversationKey, isOwner }
 * @param {Function} [opts.decide]    (info) => queryCore 只读结果（宿主注入 runtime.decide 或自定义）
 * @param {Function} [opts.complete]  LLM complete({system,request,messages,V_cur,tools})；不给就跳过醒睡+工具，只出感知
 * @param {Array} [opts.tools]        候选工具名数组（默认 TOOL_NAMES；按场景闸后给 assistant）
 * @param {Function} [opts.execTool]  工具执行（默认 assistant 内 runTool）
 * @param {object} [opts.deps]        工具 deps（fs/workspaceRoot/diaryDir/now）
 * @param {string} [opts.purpose]     目的（决定 cognize 按什么回想）；null = 按意图推导（命令→plan/询问→answer/倾诉→regulate）
 * @param {*} [opts.target]
 * @param {string} [opts.personaText]
 * @param {number} [opts.V_cur]
 * @param {number} [opts.maxSteps]
 * @param {Array} [opts.allowedLevels]
 * @param {string} [opts.system]
 * @param {Function|number} [opts.now]
 */
export async function processTerminal({
  info = {},
  decide = null,
  complete = null,
  tools = TOOL_NAMES,
  execTool = null,
  deps = {},
  purpose = null,
  target = null,
  personaText = '',
  V_cur = 0,
  maxSteps = 4,
  allowedLevels = ['read', 'write'],
  system = '',
  now = Date.now,
  // [localpatch:device-state] 载体在线状态：{ desktop:{online,lastSeenAt}, qq:{...}, bili:{...}, phone:{...} }。
  // 离线载体的工具会被闸掉（例：桌面离线，schedule/run_command 不可用）。
  deviceState = {},
  // [localpatch:self-state] 自身状态：{ mood:{Vcp,Vcn}, wake:'act'|'maybe'|'quiet', self:self-model, purpose:'想做' }。
  // 心境→V_cur、醒睡 quiet→不动作、self.purpose→目的覆盖、self.text→并进 system。
  selfState = {},
} = {}) {
  const at = () => (typeof now === 'function' ? Number(now()) || Date.now() : Number(now) || Date.now());

  // 1. 信息流 → 场景 + 安全 + 人格场景 + 意图（每条信息自带元信息，这里统一解析）
  const intent = detectIntent(String(info?.text ?? ''));
  const flow = {
    ...resolveInfoFlow({
      key: String(info?.key ?? ''),
      platform: String(info?.platform ?? ''),
      message: String(info?.text ?? ''),
      now: at(),
      isOwner: info?.isOwner === true,
      relationTier: Number(info?.relation) || 0,
      source: String(info?.source ?? ''),
      conversationKey: String(info?.conversationKey ?? ''),
    }),
    intent,
  };
  // 命令→plan（走工具）、询问→answer、倾诉→regulate、其余→answer；她的「想做」优先于消息意图，宿主可显式覆盖。
  const self = normalizeSelfState(selfState);
  flow.self = self;
  const effectivePurpose = purpose ?? (self.purpose || INTENT_TO_PURPOSE[intent?.intent] || 'answer');
  // 心境 → V_cur（显式 V_cur 优先，否则用心境净值 Vcp-Vcn）。
  const effectiveV = (Number.isFinite(Number(V_cur)) && Number(V_cur) !== 0) ? Number(V_cur) : moodNetValence(self);
  // 自我文本并进 system（「我是你的伙伴…」）。
  const effectiveSystem = self.self?.text ? `${system}\n${self.self.text}`.trim() : system;

  // 2. 感知（queryCore 只读结果）：宿主注入 decide；不给就留 null（仍可走 assistant）
  let verdict = null;
  if (typeof decide === 'function') {
    verdict = await decide({
      text: String(info?.text ?? ''),
      venue: flow.scene?.privacy ?? 'private',
      who: String(info?.who ?? ''),
      relation: Number(info?.relation) || 0,
      ts: info?.ts,
      context: {
        scene: flow.scene,
        security: flow.decision,
        personaScene: flow.personaScene,
        conversationKey: String(info?.conversationKey ?? ''),
      },
    });
  }

  // 3. 上下文按场景 + 载体智能注入工具：先场景闸，再按载体在线状态闸（离线载体的工具不可用）。
  flow.devices = normalizeDeviceState(deviceState);
  const offered = filterToolsByDevice(deviceState, toolsForScene(flow.scene, tools), { now: at() });

  // 4. 醒睡 + 工具（世界模型 cognize 在 assistant 内部）：quiet=睡着不动作；没有 complete 就只出感知。
  let out = null;
  if (!isAsleep(self) && typeof complete === 'function') {
    out = await assistant({
      request: String(info?.text ?? ''),
      purpose: effectivePurpose,
      memories: Array.isArray(verdict?.memories) ? verdict.memories : [],
      V_cur: effectiveV,
      target,
      personaText,
      complete,
      tools: offered,
      deps,
      maxSteps,
      allowedLevels,
      system: effectiveSystem,
      ...(execTool ? { execTool } : {}),
    });
  }

  // 5. trace：整条链的依据收成一份，可回放。
  const trace = composeDecisionTrace({
    scene: flow.scene,
    perceive: verdict,
    cognize: out?.cognition ?? null,
    wake: null, // decideWake 暂未并入此入口（下一步）
    act: out,
    at: at(),
  });

  return {
    flow,
    verdict,
    out,
    trace,
    reply: out?.status === 'done' ? String(out?.answer ?? '') : '',
    toolCalls: Array.isArray(out?.steps) ? out.steps : [],
  };
}
