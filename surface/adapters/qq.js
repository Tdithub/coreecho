// surface/adapters/qq.js · QQ 表面适配器 —— Phase 3 的第二个真实适配器
//
// QQ 与桌宠的形状不同，这个文件的多出来的每一条规矩都是为了那点不同：
//
//   1. **多会话**。桌宠是一对一（target 恒 `'pet'`），QQ 每条事件都有自己该去的会话，
//      而且目标由**事件本身**决定（`ref.conversationKey`，形如 `group:<群号>` /
//      `private:<QQ号>`，与 `src/bridge.js` 的 `sendToQQ(key, ...)` 同一套键）。
//      适配器不许自己编一个目标：拿不到就 `wait`——发错群比不说话坏得多。
//
//   2. **同一条脑线里有三类事件**。`dir==='in'` 是外面进来的；`dir==='out'` 是她自己说过的话
//      （再发一遍就是回声）；`dir==='seed'` 是从记忆卡导进来的种子（那是「被想起来的事」，
//      不是「有人在跟我说话」）。后两类一律不回复。
//
//   3. **群聊 ≠ 私聊**。`venue` 决定隐私口径，核心靠它判断「这话该不该说」。适配器把
//      事件里的 venue 原样传下去；事件没给时才按会话键推——**绝不默认成 private**，
//      那会把群聊当私聊，是能伤到人的错。
//
// 同样不 import `src/bridge.js`：那个文件 18835 行、是**直接运行的脚本**（没有任何顶层
// export，`sendToQQ` 是闭包），既不是库也不能被 import。真发送由宿主注入 `send(key, text)`。

import { QQ_ACTION_TYPES } from './constants.js';

export const QQ_ADAPTER_VERSION = 1;

/**
 * QQ 会话键。与 `src/bridge.js:10064` 的 `sendToQQ(key, msg)` 同一套：
 * 内部 `const [kind, id] = key.split(':')`，只认 `group` / `private` 两种，id 是纯数字。
 * 校验放在这里，是因为**猜错的代价是发到别人那里**。
 */
export const QQ_TARGET_RE = /^(group|private):[0-9]+$/;

export function isValidQqTarget(key) {
  return QQ_TARGET_RE.test(String(key ?? '').trim());
}

/** `group:123` → `semi-public`；`private:456` → `private`；推不出来就空串（交给核心兜底）。 */
function venueFromTarget(key) {
  const s = String(key ?? '').trim();
  if (s.startsWith('group:') && isValidQqTarget(s)) return 'semi-public';
  if (s.startsWith('private:') && isValidQqTarget(s)) return 'private';
  return '';
}

/**
 * @param {object}   opts
 * @param {Function} [opts.send]     (key, text) => Promise<{ok|sent, error?, suppressed?}>
 *                                    生产要接 `src/bridge.js` 的 `sendToQQ`；不传则 execute 报 `qq.send-unwired`
 * @param {Function} [opts.compose]  (verdict, event) => string|null，补「说什么」；纯函数
 * @param {Function} [opts.log]
 */
export function createQqAdapter({ send = null, compose = null, log = () => {} } = {}) {
  const sayOf = (verdict) => {
    const raw = verdict?.decision?.say ?? verdict?.decision?.text ?? '';
    return typeof raw === 'string' ? raw.trim() : '';
  };

  return {
    id: 'qq',
    version: QQ_ADAPTER_VERSION,

    /** 脑线事件 → Envelope 补丁。只搬字段 + 一条 venue 兜底规则，不做判断。 */
    envelope(event = {}) {
      const e = event && typeof event === 'object' ? event : {};
      const conversationKey = String(e.ref?.conversationKey ?? '');
      // 事件给了 venue 就用事件的（脑线已经收敛过）；没给才按会话键推。
      // 注意 core 的 normalizeEnvelope 对非法 venue 会**兜底成 private**——群里的事件
      // 一旦走到那条路就成了「私聊」，所以这里必须先把推得出来的补上。
      const venue = String(e.venue ?? '').trim() || venueFromTarget(conversationKey);
      return {
        text: String(e.text ?? ''),
        ...(venue ? { venue } : {}),
        kind: e.kind ?? 'message',
        who: String(e.who ?? ''),
        relation: Number.isInteger(e.relation) ? e.relation : null,
        ts: Number.isFinite(Number(e.ts)) ? Number(e.ts) : undefined,
        context: {
          conversationKey,
          brainlineId: String(e.id ?? ''),
          // 事件来路，plan 要用它挡回声与种子（见文件头第 2 条）。
          dir: String(e.dir ?? ''),
        },
      };
    },

    /**
     * 只读决策 → 动作。三条早退，每一条都能一眼看出为什么：
     *   - 不是「进来的话」（out/seed）→ wait
     *   - 没有可用的会话目标 → wait（发不出正确的地方，就不发）
     *   - 核心没给 `decision.say`，宿主也没注入 compose → wait
     * 有话说就发到那条事件原本的会话里。
     */
    plan(verdict, event = {}) {
      const e = event && typeof event === 'object' ? event : {};
      const conversationKey = String(e.ref?.conversationKey ?? '');
      const meta = {
        brainlineId: String(e.id ?? ''),
        conversationKey,
        venue: String(e.venue ?? ''),
      };
      const dir = String(e.dir ?? '');
      if (dir === 'out' || dir === 'seed') return [{ type: 'wait', meta }];
      if (!isValidQqTarget(conversationKey)) return [{ type: 'wait', meta }];

      let text = sayOf(verdict);
      if (!text && typeof compose === 'function') {
        try {
          const composed = compose(verdict, e);
          text = typeof composed === 'string' ? composed.trim() : '';
        } catch (error) {
          // compose 是宿主给的回调，它坏了不能把整轮打挂，但必须留痕
          log(`[surface:qq] compose 抛错：${error?.message ?? error}`);
          text = '';
        }
      }
      if (!text) return [{ type: 'wait', meta }];
      return [{ type: 'send_text', target: conversationKey, text, meta }];
    },

    /** 真执行。QQ 只有一种动作：把这句话发到那条会话。 */
    async execute(action = {}) {
      const type = String(action.type ?? '');
      if (!QQ_ACTION_TYPES.includes(type)) {
        return {
          ok: false,
          code: 'qq.action-unsupported',
          error: `QQ 表面不支持动作：${type || '(空)'}`,
          hint: `可用：${QQ_ACTION_TYPES.join(' / ')}`,
        };
      }
      const target = String(action.target ?? '').trim();
      if (!isValidQqTarget(target)) {
        return {
          ok: false,
          code: 'qq.target-invalid',
          error: `会话目标不合法：${target || '(空)'}`,
          hint: 'target 必须是 group:<纯数字群号> 或 private:<纯数字QQ号>（与 bridge 的 sendToQQ 同一套键）',
        };
      }
      const text = String(action.text ?? '').trim();
      if (!text) {
        return { ok: false, code: 'qq.text-empty', error: '要发的话是空的', hint: 'plan 里别造空动作' };
      }
      if (typeof send !== 'function') {
        return {
          ok: false,
          code: 'qq.send-unwired',
          error: '没有接入 QQ 发送通道',
          hint: '宿主注入 send(key,text)：src/bridge.js 的 sendToQQ 就是它（那个文件还没有顶层 export，见 case 文档）',
        };
      }
      const res = await send(target, text);
      if (!res || typeof res !== 'object') {
        return {
          ok: false,
          code: 'qq.send-failed',
          error: '发送通道没有返回结果',
          hint: 'send(key,text) 必须返回 {ok:true} 或 {ok:false,error}；什么都不返回等于没说发成功',
        };
      }
      // 主动抑制：bridge 的 sendToQQ 在语音问答期间会跳过 QQ 发送、返回 {ok:true,suppressed:true}。
      // 那不是「发出去了」——这一样要报出来（AGENTS：失败必须可见），只是 hint 说清它不是故障。
      if (res.suppressed === true) {
        return {
          ok: false,
          code: 'qq.send-suppressed',
          error: '这一轮被主动抑制（语音问答进行中）',
          hint: '不是故障：bridge 在语音问答期间不发 QQ，等问答结束再发就会正常',
        };
      }
      if (res.ok !== true && res.sent !== true) {
        return {
          ok: false,
          code: typeof res.code === 'string' && res.code ? res.code : 'qq.send-failed',
          error: String(res.error ?? '发送未成功'),
          hint: typeof res.hint === 'string' && res.hint ? res.hint : '检查发送通道状态；确认结果前不要盲目重试',
        };
      }
      return { ok: true, sent: true, target };
    },
  };
}
