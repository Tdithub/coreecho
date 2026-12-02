// [localpatch:coopanion-bridge]
// Coopanion 桥：通过 Coopanion console 世界的 WebSocket 聊天协议，把 core 的指令
//   转达给 Coopanion 的 Coo（echo）执行——「决策喂两个壳」的通道。
//
// 定位：QQ 那边的小回音（core）在脑里判断「这是要 Coopanion 干的活」（如设提醒 /
//   定时任务），通过这条桥把指令发给 Coopanion 的 Coo。Coopanion console 世界无鉴权
//   （PIN 只是模型侧标记，由服务端自动加进消息正文 [console|PIN:******]），所以 core
//   连上 WS 直接发 hello + msg 即可；Coo 收到 console.message 事件后自己调 alarm_set
//   等工具执行。
//
// 协议（见 Coopanion build/cortico/src/worlds/console/world.ts）：
//   WS URL: ws://127.0.0.1:17788/ws/providers/world%3Aconsole/panels/chat
//   客户端 →: {type:'hello', name}（报名字，必须先于 msg）→ {type:'msg', text}
//   服务端 →: {type:'sys', text}（问候/确认）
//             {type:'msg', from, text, ts, history?}（回显 / 历史回放 / Coo 回复）
//   收 Coo 回复 = 第一个 from !== name 且无 history 标记的 msg 帧（Coo 经 console_send 广播）。
//
// 纯 Node、零 DSH 依赖、可独立测试。真机验证（2026-11-20）：发「帮我设一个提醒」，
//   Coo 约 35-80 秒后调 alarm_set 落盘 alarms.json（id a3, at 次日 08:00）。

export const COOPANION_CONSOLE_URL =
  'ws://127.0.0.1:17788/ws/providers/world%3Aconsole/panels/chat';

/** 报给 Coopanion 的名字。要和 botName（displayName「小回音」）不同，才能靠 from 区分回显与 Coo 回复。 */
export const COOPANION_DEFAULT_NAME = 'core';

/** 等 Coo 回复的超时。Coo 跑 LLM + 调工具约 35-80 秒，留足余量。 */
export const COOPANION_DEFAULT_TIMEOUT_MS = 90_000;

/**
 * 把一条指令发给 Coopanion 的 Coo，等它回复（或超时）。
 *
 * @param {string} text 指令正文（如「帮我设一个提醒：明天早上 8 点提醒我起床」）
 * @param {object} opts
 * @param {string} [opts.url] WS 地址，默认 console 世界 chat 面板
 * @param {string} [opts.name] 报给 Coopanion 的名字，默认 'core'
 * @param {number} [opts.timeoutMs] 等 Coo 回复的超时，默认 90 秒
 * @param {(line: string) => void} [opts.onFrame] 可选：每收一帧回调（调试/测试用）
 * @returns {Promise<{sent:boolean, reply:string|null, timedOut:boolean, error:string|null}>}
 */
export function sendToCoo(text, opts = {}) {
  const url = opts.url ?? COOPANION_CONSOLE_URL;
  const name = String(opts.name ?? COOPANION_DEFAULT_NAME) || COOPANION_DEFAULT_NAME;
  const timeoutMs = opts.timeoutMs ?? COOPANION_DEFAULT_TIMEOUT_MS;

  const msgText = String(text ?? '').trim();
  if (!msgText) {
    return Promise.resolve({ sent: false, reply: null, timedOut: false, error: 'empty message' });
  }

  return new Promise((resolve) => {
    let settled = false;
    let ws;
    let timer;

    try {
      ws = new WebSocket(url);
    } catch (err) {
      resolve({ sent: false, reply: null, timedOut: false, error: String(err?.message ?? err) });
      return;
    }

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { ws.close(); } catch { /* 连接可能已关 */ }
      resolve(result);
    };

    timer = setTimeout(() => {
      finish({ sent: true, reply: null, timedOut: true, error: null });
    }, timeoutMs);

    ws.addEventListener('open', () => {
      try {
        ws.send(JSON.stringify({ type: 'hello', name }));
        ws.send(JSON.stringify({ type: 'msg', text: msgText }));
      } catch (err) {
        finish({ sent: false, reply: null, timedOut: false, error: String(err?.message ?? err) });
      }
    });

    ws.addEventListener('message', (ev) => {
      let frame;
      try {
        frame = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (!frame || typeof frame !== 'object') return;
      opts.onFrame?.(frame);
      // Coo 的回复：msg 帧、from 不是自己、且不是历史回放（hello 会触发 replayHistory）。
      if (
        frame.type === 'msg' &&
        frame.history !== true &&
        frame.from !== name &&
        typeof frame.text === 'string' &&
        frame.text
      ) {
        finish({ sent: true, reply: frame.text, timedOut: false, error: null });
      }
    });

    ws.addEventListener('error', () => {
      finish({ sent: false, reply: null, timedOut: false, error: 'websocket error' });
    });

    ws.addEventListener('close', (ev) => {
      if (!settled) {
        finish({ sent: false, reply: null, timedOut: false, error: `closed before reply (code ${ev?.code ?? '?'})` });
      }
    });
  });
}
