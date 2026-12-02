// surface/index.js · 表面流水线（Phase 3：从脑线读事件 → 调终端 → 执行动作）
//
// 这一层只做**一件事且只做一遍**：把「一条表面事件」走成「一个动作」。
//   事件 → adapter.envelope(e) → makeEnvelope → decide（只读契约）→ adapter.plan(verdict, e) → execute
//
// 三条刚性（写在这里是为了下一个人不用猜）：
//   1. 零 IO：读事件、决策、执行全部依赖注入。本文件不 import fs / http / ws，也不 import
//      `src/bridge.js`、`plugins/**`、`runtime/**` —— 由 `scripts/test-surface-contract.mjs` 静态守。
//   2. 失败必须可见：每一步抛错都收敛成 `{ok:false, code:'surface.<step>-failed', error, hint}`，
//      计数里有 failed，绝不让一次执行失败沉到日志里没人看见（AGENTS 刚性）。
//   3. 表面不写核心：动作只从 adapter.plan 出，核心状态一概不碰（契约见 ./contract.js）。

import { makeEnvelope, isValidSurface } from '../src/core-contract.js?rev=20261203-v12-memory';
import {
  assertSurfaceAdapter,
  normalizeAction,
  SURFACE_CONTRACT_VERSION,
  SURFACE_MAX_EVENTS,
} from './contract.js';

// 形状版本。2：`pump()` 从同步改成 async（真表面的执行是异步的——发一条 Coopanion 指令要等
// WS 回包 35~80 秒。同步 API 只能把「还没发出去」当成「已发出去」，那是最坏的一种假绿）。
// 按 core-terminal 的老规矩：形状变了就 +1，别让宿主的形状断言悄悄失效。
export const SURFACE_RUNTIME_VERSION = 2;

function errText(e) {
  return e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e);
}

/**
 * 建一个表面运行时。
 *
 * @param {object}   opts
 * @param {object}   opts.adapter   表面适配器（见 assertSurfaceAdapter）
 * @param {Function} opts.readEvents ()=>事件数组 | {events}（来自脑线/宿主）
 * @param {Function} opts.decide    (envelope)=>verdict（宿主的只读决策入口）
 * @param {Function} [opts.log]
 * @param {number}   [opts.limit]   一轮最多几个事件，默认 SURFACE_MAX_EVENTS
 * @param {boolean}  [opts.dryRun]  true = 走完 plan 但不 execute（点火前先看动作长什么样）
 * @returns {Readonly<object>}
 */
export function createSurfaceRuntime({
  adapter,
  readEvents,
  decide,
  log = () => {},
  limit = SURFACE_MAX_EVENTS,
  dryRun = false,
} = {}) {
  const bound = assertSurfaceAdapter(adapter);
  if (!isValidSurface(bound.id)) {
    throw new Error(`表面 id 不合法：${bound.id}`);
  }
  if (typeof readEvents !== 'function') throw new Error('createSurfaceRuntime: 需要 readEvents()');
  if (typeof decide !== 'function') throw new Error('createSurfaceRuntime: 需要 decide(envelope)');

  const counts = { rounds: 0, events: 0, acted: 0, skipped: 0, failed: 0 };
  let lastActions = [];

  /**
   * 跑一轮。永不抛异常：所有内部错误都落成 ok:false（外层宿主只想看一个 ok）。
   * async：信封/决策/计划/执行四步都允许是异步的（真表面要 await WS 回包）。
   */
  async function pump() {
    counts.rounds += 1;
    const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : SURFACE_MAX_EVENTS;

    let raw;
    try {
      raw = readEvents();
    } catch (e) {
      counts.failed += 1;
      return {
        ok: false,
        code: 'surface.read-failed',
        error: errText(e),
        hint: 'readEvents 抛了：脑线文件不可读？宿主没准备好？',
        counts: { ...counts },
        actions: [],
      };
    }
    // 允许 readEvents 返回 {events} 包裹（宿主层常见的形状）
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.events) ? raw.events : []);
    if (!list.length) {
      return { ok: true, counts: { ...counts }, actions: [] };
    }

    const actions = [];
    for (const event of list.slice(0, cap)) {
      counts.events += 1;

      let envelope;
      try {
        envelope = makeEnvelope({ surface: bound.id, ...(await bound.envelope(event)) });
      } catch (e) {
        counts.failed += 1;
        log(`[surface:${bound.id}] envelope 失败：${errText(e)}`);
        continue;
      }

      let verdict;
      try {
        verdict = await decide(envelope);
      } catch (e) {
        counts.failed += 1;
        log(`[surface:${bound.id}] decide 失败：${errText(e)}`);
        continue;
      }

      let planned;
      try {
        planned = await bound.plan(verdict, event);
      } catch (e) {
        counts.failed += 1;
        log(`[surface:${bound.id}] plan 失败：${errText(e)}`);
        continue;
      }
      const wanted = Array.isArray(planned) ? planned : (planned ? [planned] : []);

      for (const item of wanted) {
        let action;
        try {
          action = normalizeAction({ surface: bound.id, ...item });
        } catch (e) {
          counts.failed += 1;
          log(`[surface:${bound.id}] 动作不合法：${errText(e)}`);
          continue;
        }
        if (action.type === 'wait' || action.type === 'ask_owner') {
          counts.skipped += 1;
          actions.push(action);
          continue;
        }
        if (dryRun) {
          counts.skipped += 1;
          actions.push(action);
          continue;
        }
        try {
          const result = await bound.execute(action);
          // 执行器自己可以返回 {ok:false, code, error, hint}：那也算失败，必须计数
          if (result && typeof result === 'object' && result.ok === false) {
            counts.failed += 1;
            log(`[surface:${bound.id}] execute 拒绝：${result.code ?? '?'} ${result.error ?? ''}`);
          } else {
            counts.acted += 1;
          }
          actions.push(result ? Object.freeze({ ...action, result }) : action);
        } catch (e) {
          counts.failed += 1;
          log(`[surface:${bound.id}] execute 抛错：${errText(e)}`);
        }
      }
    }

    lastActions = actions;
    const ok = counts.failed === 0;
    return { ok, counts: { ...counts }, actions, ...(ok ? {} : { code: 'surface.act-failed', error: '有动作没执行成功', hint: '看 counts.failed 与上面的 log 行' }) };
  }

  return Object.freeze({
    version: SURFACE_RUNTIME_VERSION,
    contractVersion: SURFACE_CONTRACT_VERSION,
    surface: bound.id,
    dryRun: dryRun === true,
    pump,
    status: () => Object.freeze({
      surface: bound.id,
      contractVersion: SURFACE_CONTRACT_VERSION,
      dryRun: dryRun === true,
      counts: { ...counts },
      lastActions: lastActions.length,
    }),
  });
}

export { SURFACE_CONTRACT_VERSION };
export {
  SURFACE_ACTION_TYPES,
  SURFACE_FORBIDDEN_KEYS,
  SURFACE_MAX_EVENTS,
  assertSurfaceAdapter,
  normalizeAction,
  SurfaceContractError,
} from './contract.js';