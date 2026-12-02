// surface/adapters/pet.js · 桌宠（Coopanion）表面适配器 —— Phase 3 的第一个真实适配器
//
// 桌宠这条表面在架构里只有一个动作：**把核心已经决定要说的话交给 Coo 去执行**
// （设提醒 / 定闹钟 / 记待办）。通道早就有了：`src/coopanion-bridge.js` 的 `sendToCoo()`
// ——纯 Node、零 DSH 依赖、可独立测试（2026-11-20 真机验过）。
//
// 这一层刻意只做三件事，一件多的都不做：
//   1. envelope(event)  脑线事件 → Envelope 补丁（纯映射，不做判断）
//   2. plan(verdict)    只读决策 → 动作数组（**不自己判断该不该说**：核心给了 `decision.say`
//                       就发，没给就 wait；宿主还可以注入 compose 去补「说什么」这一步）
//   3. execute(action)  真发；发不出去必须返回 ok:false + code + hint（不许静默失败）
//
// 为什么「说什么」不在这里：那是**判断**，属于核心/模型。表面只负责「用哪把钥匙执行」。
// 所以 `compose` 是注入的（生产里可用模型，测试里给假函数），没有它就只有 `decision.say`
// 这一条路 —— 也就是说：接口留好了，但今天真正会发出去的话必须由核心显式给出。

import { PET_ACTION_TYPES } from './constants.js';

export const PET_ADAPTER_VERSION = 1;

/** 桌宠表面的通道默认值（与 src/coopanion-bridge.js 对齐，但不 import 它）。 */
export const PET_DEFAULT_NAME = 'core';
export const PET_DEFAULT_TIMEOUT_MS = 90_000;

/**
 * @param {object}   opts
 * @param {Function} [opts.send]       (text, {name,timeoutMs}) => Promise<{sent,reply,timedOut,error}>
 *                                     生产传 `sendToCoo`；不传则 execute 会明确报 `pet.send-unwired`
 * @param {Function} [opts.compose]    (verdict, event) => string|null，补「说什么」；纯函数
 * @param {string}   [opts.name]       报给 Coopanion 的名字
 * @param {number}   [opts.timeoutMs]  等 Coo 回复的超时
 * @param {Function} [opts.log]
 */
export function createPetAdapter({
  send = null,
  compose = null,
  name = PET_DEFAULT_NAME,
  timeoutMs = PET_DEFAULT_TIMEOUT_MS,
  log = () => {},
} = {}) {
  const sayOf = (verdict) => {
    const raw = verdict?.decision?.say ?? verdict?.decision?.text ?? '';
    return typeof raw === 'string' ? raw.trim() : '';
  };

  return {
    id: 'pet',
    version: PET_ADAPTER_VERSION,

    /** 脑线事件 → Envelope 补丁。只搬字段，不解释。 */
    envelope(event = {}) {
      const e = event && typeof event === 'object' ? event : {};
      return {
        text: String(e.text ?? ''),
        // 桌宠是私域：一对一，不涉及第三人隐私
        venue: 'private',
        kind: e.kind ?? 'message',
        who: String(e.who ?? ''),
        relation: Number.isInteger(e.relation) ? e.relation : null,
        ts: Number.isFinite(Number(e.ts)) ? Number(e.ts) : undefined,
        context: {
          conversationKey: String(e.ref?.conversationKey ?? ''),
          brainlineId: String(e.id ?? ''),
          // 事件来路：脑线里 dir=in 的是「外面进来的」，dir=out 的是她自己说过的话。
          // 表面要它，是为了不把「她刚说完的那句」当成新指令再发一遍。
          dir: String(e.dir ?? ''),
        },
      };
    },

    /**
     * 只读决策 → 动作。路由规则只有两条，都在这里能一眼看完：
     *   - 核心给了 `decision.say` → 发这句
     *   - 没给但宿主注入了 compose → 用 compose 补出来的那句
     *   - 都没有 → wait（把决定权交回主人，也算一种答复）
     * 另外：出站事件（dir==='out'）不再往回发，避免自己跟自己说话（回声）。
     */
    plan(verdict, event = {}) {
      const e = event && typeof event === 'object' ? event : {};
      const meta = { brainlineId: String(e.id ?? ''), conversationKey: String(e.ref?.conversationKey ?? '') };
      if (String(e.dir ?? '') === 'out') {
        return [{ type: 'wait', meta }];
      }
      let text = sayOf(verdict);
      if (!text && typeof compose === 'function') {
        try {
          const composed = compose(verdict, e);
          text = typeof composed === 'string' ? composed.trim() : '';
        } catch (error) {
          // compose 是宿主给的回调，它坏了不能把整轮打挂，但必须留痕
          log(`[surface:pet] compose 抛错：${error?.message ?? error}`);
          text = '';
        }
      }
      if (!text) return [{ type: 'wait', meta }];
      return [{
        type: 'send_text',
        target: 'pet',
        text,
        meta,
      }];
    },

    /** 真执行。桌宠只有一种动作：把指令发给 Coo。 */
    async execute(action = {}) {
      const type = String(action.type ?? '');
      if (!PET_ACTION_TYPES.includes(type)) {
        return {
          ok: false,
          code: 'pet.action-unsupported',
          error: `桌宠表面不支持动作：${type || '(空)'}`,
          hint: `可用：${PET_ACTION_TYPES.join(' / ')}`,
        };
      }
      const text = String(action.text ?? '').trim();
      if (!text) {
        return { ok: false, code: 'pet.text-empty', error: '要发的话是空的', hint: 'plan 里别造空动作' };
      }
      if (typeof send !== 'function') {
        return {
          ok: false,
          code: 'pet.send-unwired',
          error: '没有接入 Coopanion 通道',
          hint: 'createPetAdapter({ send }) 传 src/coopanion-bridge.js 的 sendToCoo',
        };
      }
      const res = await send(text, { name, timeoutMs });
      if (!res || res.sent !== true) {
        return {
          ok: false,
          code: 'pet.send-failed',
          error: String(res?.error ?? '发送未成功'),
          hint: res?.timedOut
            ? 'Coo 收到了但没在超时内回复（真机约 35-80 秒，可加大 timeoutMs）'
            : '看 Coopanion 是否在跑（console 世界 WS 127.0.0.1:17788）',
        };
      }
      return { ok: true, sent: true, reply: String(res.reply ?? ''), timedOut: res.timedOut === true };
    },
  };
}