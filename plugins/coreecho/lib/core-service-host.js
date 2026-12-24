// [localpatch:core-contract]
// CORE 只读契约的**宿主适配层**（Phase 1）：把宿主（plugins/coreecho/lib/*）里
// 「怎么读一份只读快照」接到 src/core-contract.js 的纯 Service 工厂上。
//
// 为什么单独一层：
//   · src/core-contract.js 必须保持**纯函数零 IO**（它是契约本身，要能被任何进程、
//     任何测试直接调用）——所以「读盘」这件事只能由宿主注入；
//   · 读盘实现会变（角色系统、路径迁移、脱敏规则），契约不该跟着变。
//
// 三条刚性：
//   1. 只读 —— 这里只调用「读」函数（readUnified / loadMemoryCard），
//      绝不调用 save* / maintain* / set*；写统一走 memory-card 宿主（唯一写者）；
//   2. 脱敏 —— 配置走 readAll().unified（已过 redactForUi，密钥变 ********），
//      记忆走 loadMemoryCard + normalizeCard（只取结构，不整份外抛）；
//   3. 失败可见 —— 读快照失败由 src/core-contract.js 降级成「关着的终端」并留日志，
//      这里不吞也不炸（AGENTS §1.7）。

import { createCoreService } from '../../../src/core-contract.js?rev=20261224-v51-correction-note-retry';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { loadMemoryCard, createEmptyCard, normalizeCard } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
import { readAll, readUnified } from './store.js';

/** 终端（记忆引擎）配置住在合体层 config.json 的哪个键下面。 */
export const TERMINAL_CONFIG_KEY = 'core';

/**
 * 读记忆卡只读快照。
 *
 * 每次调用都重新解析路径（`activeMemoryPaths()`），因为用户可能在设置里切换角色；
 * 缓存会读到上一个人的记忆——这是隐私事故，宁可每次多一次 readFileSync。
 *
 * @returns {{records: Array, schemas: Array}} queryCore 认得的形状
 */
export function readCardSnapshot() {
  const paths = activeMemoryPaths();
  const card = loadMemoryCard(paths) || createEmptyCard();
  const normalized = normalizeCard(card);
  return { records: normalized.records, schemas: normalized.schemas ?? [] };
}

/**
 * 读终端配置（只读）。
 *
 * 注意取的是 `readUnified().config` 而不是 `readAll().unified`：
 *   · 前者是**未脱敏**的原始配置，终端要靠真值判断 enabled；
 *   · 但终端只读它自己那一小块（`config.core`），不把整份配置外抛，
 *     所以密钥不会顺着这里漏出去。
 */
export function readTerminalConfig() {
  const unified = readUnified();
  return unified?.config?.[TERMINAL_CONFIG_KEY]
    ?? unified?.config?.coreTerminal
    ?? {};
}

/** 只读的脱敏配置：给扩展 / 设置页看用（密钥已变 ********）。 */
export function readSafeConfig() {
  const all = readAll();
  return {
    qq: all.qq,
    bili: all.bili,
    unified: all.unified,
    hasUserFile: all.hasUserFile,
  };
}

/**
 * 造一个绑定到宿主依赖的只读 Service。
 *
 * @param {object} [options]
 * @param {(msg: string) => void} [options.log]  宿主日志（一般是 pluginLog）
 */
export function createHostCoreService({ log = () => {} } = {}) {
  return createCoreService({
    readCard: readCardSnapshot,
    readConfig: readTerminalConfig,
    log,
  });
}

/**
 * shadow 观测（[localpatch:core-shadow]，Q1「先 shadow 跑一段」的落地点）。
 *
 * 这是**唯一**允许在真实事件里调用终端的地方，而且它只做两件事：
 *   算一遍 → 记一行。结果不外传、不影响任何行为（见 core-shadow-observer.js 的边界说明）。
 *
 * 触发点选在「一条消息被判定为值得记住」之后（bridge 的 recordMemoryInboxEvent）——
 * 那是「有内容进来」的天然节拍，频率跟她的真实交互一致，
 * 不会比实际说话更密，也不会漏掉真正发生过的对话。
 *
 * @param {object} args
 * @param {object} args.service       createHostCoreService 的产物
 * @param {object} args.observer      createShadowObserver 的产物
 * @param {object} args.envelope      事件信封 { surface, venue, kind, ts, text, who }
 * @returns {boolean} 是否真的算并记了一行
 */
export function observeShadow({ service, observer, envelope } = {}) {
  if (!service || !observer || !envelope) return false;
  try {
    const verdict = service.terminal.decide(envelope);
    // 终端关着且没开 shadow 时 decide 会短路（meta.disabled），observer 自己会跳过；
    // 这里不提前判断，让观测口径只有一个地方（observer.record）。
    return observer.record({ ...envelope, verdict });
  } catch (error) {
    // shadow 绝不许把真实链路搞挂：吞掉但留日志（AGENTS §1.7 可见性）
    try { console.warn?.('[core-shadow] 观测失败：', String(error?.message ?? error).slice(0, 160)); } catch {}
    return false;
  }
}
