/**
 * plugins/coreecho-plus/host/coopanion.js（P7f 自核心宿主 lib/ 迁入） — coreecho → Coopanion 指令桥（决策喂两个壳）
 *
 * 让 QQ 会话的「脑」把「要 Coopanion 干的活」（如设提醒/定时任务）转达给 Coopanion
 * 的 Coo（桌宠小回音）执行：
 *   脑（qq-chat 会话）调 coopanion_send 工具
 *     → sendToCoo 连 Coopanion console 世界 WebSocket，发 hello + msg
 *     → Coo 收到 console.message 事件，自己调 alarm_set 等工具执行
 *     → 工具返回 { sent, reply, timedOut, error } 给脑（转发成/败确定，不靠猜）
 *
 * 执行回执（到点提醒确实触发了）：
 *   coopanion_send 转发「设提醒」后，diff Coopanion 的 alarms.json 记下新设的 alarm id
 *   （pending），后台轮询 alarms.json —— pending id 消失 = 已触发 → onReceipt 写回执。
 *   这是「手碰钉子知道痛」的边界：coreecho 不只「发出去」，还知道「到点真的执行了」。
 *
 * 接线（直接走 DSH 注入的 Cordis Service，不 import DSH 内部包）：
 *   ctx.get('tools').register(tool)  —— 工具 coopanion_send
 */
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { appendMemoryInboxEvent } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
import { sendToCoo } from '../lib/coopanion-bridge.js?rev=20261224-v51-correction-note-retry';
import { diffNewAlarmIds, loadPending, readAlarms, savePending, splitFired } from '../lib/coopanion-alarms.js?rev=20261224-v51-correction-note-retry';

const TOOL_DESCRIPTION =
  '把一条指令转达给 Coopanion 桌宠（小回音/echo）执行，比如设提醒、定闹钟、记待办。' +
  'Coopanion 是独立的桌面宠物应用，有自己的唤醒器（alarm）能力；当用户想让「桌宠那边」做某件事时，' +
  '用这个工具把指令原文发过去，Coopanion 的 AI 会理解并执行，然后回一句确认。' +
  '返回里 sent 表示是否转达成功、reply 是 Coopanion 的确认回复、timedOut 表示已发出但没等到回复。';

const PARAMETERS = {
  type: 'object',
  properties: {
    message: {
      type: 'string',
      description: '要转达给 Coopanion 的指令原文（自然语言，如「帮我设一个提醒：明天早上 8 点提醒我起床」）',
    },
  },
  required: ['message'],
};

/** 等 Coo 回复的时长：Coo 跑 LLM + 调工具约 35-80 秒，这里折中 45 秒，超时算「已转达但未等到回复」。 */
const REPLY_TIMEOUT_MS = 45_000;

/** 轮询 alarms.json 的间隔（30 秒），检查 pending alarm 是否已触发。 */
const DEFAULT_POLL_INTERVAL_MS = 30_000;

function renderResult(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }];
}

/** 默认回执动作：把「某条提醒已触发」写进 memory-inbox（短期记忆），供 bridge 后续提炼。 */
function defaultOnReceipt(alarm) {
  appendMemoryInboxEvent(activeMemoryPaths(), {
    at: Date.now(),
    platform: 'qq',
    sender: 'coreecho-coopanion',
    isSelf: true,
    direct: true,
    text: `【回执】Coopanion 到点提醒了：${alarm.note || alarm.alarmId}`,
  });
}

/**
 * 注册 coreecho → Coopanion 指令桥工具 + 执行回执追踪。
 * @param {object} ctx    coreecho 插件 ctx（apply 传入）
 * @param {object} opts
 *   enabled: boolean
 *   log: (msg)=>void
 *   send?: (text, opts)=>Promise          — 注入（测试 mock 用），默认 sendToCoo
 *   alarmsFile?: string                   — Coopanion 的 alarms.json 绝对路径
 *   pendingFile?: string                  — coreecho 自己的 pending 状态文件路径
 *   pollIntervalMs?: number               — 轮询间隔，默认 30 秒
 *   onReceipt?: (alarm)=>void             — 回执动作（测试 mock 用），默认写 memory-inbox
 * @returns {() => void} 同步 disposer
 */
export function registerCoopanion(ctx, {
  enabled, log, send = sendToCoo,
  alarmsFile, pendingFile,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  onReceipt = defaultOnReceipt,
}) {
  if (enabled !== true) return () => {};

  // 待回执的 alarm（内存 + 持久化，重启后继续追踪）。
  let pending = loadPending(pendingFile);

  const tool = {
    name: 'coopanion_send',
    description: TOOL_DESCRIPTION,
    parameters: PARAMETERS,
    output: { schema: {}, render: renderResult },
    async execute(args) {
      const message = String(args?.message ?? '').trim();
      if (!message) {
        throw Object.assign(new Error('指令 message 不能为空'), { code: 'COOPANION_NO_MESSAGE' });
      }

      // 转发前读 alarms.json 的 id 集合，转发后 diff 出新设的 alarm（用于追踪回执）。
      const before = readAlarms(alarmsFile);
      const result = await send(message, { timeoutMs: REPLY_TIMEOUT_MS });

      // 没连上 / 连上就断：明确报错，让脑知道没转达成功。
      if (result?.sent !== true) {
        throw Object.assign(new Error(`转达 Coopanion 失败：${result?.error ?? '未知错误'}`), {
          code: 'COOPANION_SEND_FAILED',
        });
      }

      // 转发后 diff：Coo 若设了提醒，alarms.json 里会新出现 alarm id，记进 pending。
      const after = readAlarms(alarmsFile);
      const newIds = diffNewAlarmIds(before, after);
      if (newIds.length) {
        const byId = new Map((after?.alarms ?? []).map((a) => [a?.id, a]));
        for (const id of newIds) {
          const alarm = byId.get(id);
          pending.push({ alarmId: id, at: alarm?.at ?? null, note: alarm?.note ?? '', setAt: Date.now() });
        }
        savePending(pendingFile, pending);
      }

      return {
        sent: true,
        reply: result?.reply ?? null,
        timedOut: result?.timedOut === true,
        trackedAlarms: newIds,
      };
    },
  };

  ctx.effect(function* () {
    const tools = ctx.get('tools');
    if (tools) {
      try {
        yield tools.register(tool);
      } catch (e) {
        log?.(`[coopanion] tools 注册失败：${e?.message}`);
      }
    } else {
      log?.('[coopanion] 未找到 tools 服务，coopanion_send 工具未注册');
    }

    // 后台轮询：pending alarm 从 alarms.json 消失 = 已触发 → 写回执。
    const timer = setInterval(() => {
      try {
        const now = readAlarms(alarmsFile);
        const currentIds = new Set((now?.alarms ?? []).map((a) => a?.id).filter(Boolean));
        const { fired, remaining } = splitFired(pending, currentIds);
        if (fired.length) {
          pending = remaining;
          savePending(pendingFile, pending);
          for (const alarm of fired) {
            try {
              onReceipt(alarm);
            } catch (e) {
              log?.(`[coopanion] 回执处理失败：${e?.message ?? e}`);
            }
          }
        }
      } catch (e) {
        log?.(`[coopanion] 轮询 alarms 失败：${e?.message ?? e}`);
      }
    }, pollIntervalMs);
    timer.unref?.();

    yield () => { clearInterval(timer); };
  }, 'coreecho.coopanion');

  log?.('[coopanion] 已注册 coopanion_send 工具（指令桥 + 执行回执追踪）');
  return () => {};
}
