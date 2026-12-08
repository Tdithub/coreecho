// [localpatch:memory-intent-wire] 3d：自然语言表态的桥接侧接线（2026-12-08）。
//
// 定位：core/memory-intent.js 已经会「听话 → keep / letGo / inventory」，缺的是对话里的调用方。
// 本模块只做三件事：判意图 → 拉候选池 → 调插件动作。规则本身不在这里，改话术请改 core。
//
// 为什么单成一个模块：与 stage-pending.js 同一范式——零 import、fs/fetch/动作全部构造时注入，
// 可直接离线单测；bridge.js 只负责把真实依赖接进来（2 万行的文件里少一行逻辑就少一个坑）。
//
// 几条克制（都是踩过的）：
//   · 匹配不到目标就**什么都不做**：宁可没听出来，也绝不猜着删一条；
//   · 「你还记得什么」只在私聊答：长期层里可能有主人的私事，群里盘点等于公开念日记；
//   · 动作失败要回一句「没弄成」，不静默吞掉主人的表态（1.7 失败必须可见）；
//   · 消息过短/过长不判（「嗯」「哈哈哈哈哈…」这类不可能是表态）。

export const MEMORY_INTENT_WIRE_VERSION = 1;

/** 一句回复最多念几条盘点（私聊）。 */
export const INVENTORY_REPLY_MAX = 5;

const clip = (v, max) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) : s;
};

/**
 * @param {object} deps
 * @param {(text:string, candidates:Array)=>object} deps.detect  core 的 detectMemoryIntent
 * @param {()=>Promise<Array<{id,text}>>} deps.fetchCandidates            目标候选池
 * @param {(action:string,payload:object)=>Promise<object>} deps.applyAction  keep / let-go / inventory
 * @param {()=>boolean} [deps.allowInventory]  允许「盘点」回答吗（默认 true；群里传 false）
 * @param {Function} [deps.log]
 * @param {Function} [deps.appendBridgeLog]
 * @param {number} [deps.maxText]  超过这个长度不判（默认 200）
 */
export function createMemoryIntentWire(deps = {}) {
  const {
    detect, fetchCandidates, applyAction,
    allowInventory = () => true,
    log, appendBridgeLog,
    maxText = 200,
  } = deps;

  async function handle(text, { allowInventory: allowOverride } = {}) {
    const raw = String(text ?? '').trim();
    if (!raw || raw.length > maxText) return { handled: false, op: 'none', reason: 'empty-or-long' };

    // 第一遍只判「有没有表态句式」：候选池要拉整张快照（MB 级），不能每条消息都拉。
    let intent;
    try { intent = detect(raw, []); } catch (error) { return { handled: false, op: 'none', reason: `detect:${error?.message ?? error}` }; }
    if (!intent || intent.op === 'none') return { handled: false, op: 'none', reason: 'no-keyword' };

    if (intent.op === 'inventory') {
      const allowed = allowOverride !== undefined ? allowOverride === true : allowInventory() === true;
      if (!allowed) {
        return { handled: false, op: 'inventory', reason: 'inventory-not-allowed' };
      }
      const r = await safeApply('inventory', { stage: 'long', maxItems: INVENTORY_REPLY_MAX, maxChars: 20 });
      if (!r || r.ok === false) {
        return { handled: true, op: 'inventory', failed: true, reply: `这会儿翻不出记忆卡：${r?.error ?? '插件没响应'}` };
      }
      const items = Array.isArray(r.items) ? r.items.slice(0, INVENTORY_REPLY_MAX) : [];
      const lines = items.map((it) => clip(it?.gist ?? it?.text, 20)).filter(Boolean);
      const reply = lines.length
        ? `记得这些：\n${lines.map((g, i) => `${i + 1}. ${g}`).join('\n')}`
        : '这会儿长期层里没什么能说出口的事。';
      try { appendBridgeLog?.(`[memory-intent] 盘点：${lines.length} 条`); } catch {}
      return { handled: true, op: 'inventory', count: lines.length, reply };
    }

    // 第二遍带候选池：匹配不上就放行消息（照常聊天，不删不猜）。
    let candidates = [];
    try { candidates = (await fetchCandidates?.()) ?? []; } catch (error) {
      try { appendBridgeLog?.(`[memory-intent] 候选池拉取失败（本次不表态）：${error?.message ?? error}`); } catch {}
      return { handled: false, op: intent.op, reason: 'candidates-unavailable' };
    }
    let picked;
    try { picked = detect(raw, candidates); } catch (error) { return { handled: false, op: intent.op, reason: `detect2:${error?.message ?? error}` }; }
    if (!picked?.targetId) return { handled: false, op: intent.op, reason: 'no-target' };

    const action = picked.op === 'keep' ? 'keep' : 'let-go';
    const r = await safeApply(action, action === 'let-go' ? { id: picked.targetId, mode: 'down' } : { id: picked.targetId });
    const gist = clip(picked.targetText, 20);
    if (!r || r.ok === false) {
      try { appendBridgeLog?.(`[memory-intent] ${action} 失败：${r?.code ?? ''} ${r?.error ?? ''}`); } catch {}
      return { handled: true, op: picked.op, id: picked.targetId, failed: true, reply: `没弄成：${r?.error ?? '插件没响应'}（${r?.hint ?? '过会儿再说一次'}）` };
    }
    try { appendBridgeLog?.(`[memory-intent] ${action} 落地：${picked.targetId}${gist ? `（${gist}）` : ''}`); } catch {}
    return {
      handled: true,
      op: picked.op,
      id: picked.targetId,
      reply: picked.op === 'keep' ? `留住了${gist ? `：${gist}` : '。'}` : `放下了${gist ? `：${gist}` : '。'}`,
    };
  }

  async function safeApply(action, payload) {
    if (typeof applyAction !== 'function') return { ok: false, error: '动作通路没接' };
    try { return await applyAction(action, payload); }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  }

  return Object.freeze({ handle, _version: MEMORY_INTENT_WIRE_VERSION });
}
