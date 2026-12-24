// [localpatch:brainline] 永久记住层的宿主适配器（最小接线）。
//
// 分工（同 core-brainline-host.js 的规矩）：
//   · src/forever.js 是纯能力：不解析路径、不读配置，只认 {file,log,now}；
//   · 本模块是宿主适配器：解析当前角色的记忆目录、读配置、把 enabled 闸门挡在落盘之前。
//
// 接在哪：**不接任何热路径**。没有 onIngested、没有定时器、不自动把 gist 晋升成 forever。
//   写只有两个显式入口：remember() / forget()。默认 enabled:false 时整条不读不写：
//   不建文件、不读旧文件、stats 只报 enabled:false。
//
// 三条硬边界：
//   ① 零行为影响：永不参与「要不要醒 / 发什么」，也不注入提示词（本阶段刻意不做）；
//   ② 失败即静默：只 log 一次，然后本会话不再尝试（别把调用方带崩）；
//   ③ 隐私先行：写入前由 src/forever.js 内建的 assertSafeOutput + sanitizeText 把关，
//      PII / 严重私密内容命中即 PRIVACY_BLOCKED，原文绝不落盘。

import path from 'node:path';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { createForever, FOREVER_VERSION } from '../../../src/forever.js?rev=20261224-v51-correction-note-retry';

export const FOREVER_HOST_VERSION = 1;

/** 永久层默认值：enabled:false —— 未拍板前整条不读不写（同 §10 灰度纪律）。 */
export const DEFAULT_FOREVER_HOST_CONFIG = Object.freeze({
  enabled: false,
});

const EMPTY_LIST = Object.freeze([]);

/**
 * @param {object} opts
 * @param {Function} [opts.log]    宿主 pluginLog
 * @param {Function} [opts.config] () => memoryCard.forever（每次现读，改设置即时生效）
 * @param {Function} [opts.paths]  () => activeMemoryPaths()
 * @param {Function} [opts.now]
 */
export function createForeverHost({
  log = () => {},
  config = () => DEFAULT_FOREVER_HOST_CONFIG,
  paths = activeMemoryPaths,
  now = Date.now,
} = {}) {
  let instance = null;
  let currentFile = '';
  let currentEnabled = null;
  let failed = false;
  let lastAt = null;

  function readCfg() {
    let raw = null;
    try { raw = config(); } catch { raw = null; }
    const c = raw && typeof raw === 'object' ? raw : {};
    return { enabled: c.enabled === true };
  }

  /** 当前角色的永久层文件；没有角色系统时退回 STATE 目录。 */
  function resolveFile() {
    const p = paths();
    const dir = p?.dir ?? '';
    return dir ? path.join(dir, 'forever.jsonl') : '';
  }

  /**
   * 懒建 + 切角色/改设置重建：文件路径变了换实例（不同角色不共用一层）；
   * enabled 变了也重建——forever 实例在构造时就把 file 收下了，复用旧实例会出现
   * 「设置里打开了、闸门也过了，但实例仍指向空 file（纯内存）」的静默失效。
   */
  function ensure() {
    const file = resolveFile();
    if (!file) return null;
    const cfg = readCfg();
    if (!cfg.enabled) return null;
    if (instance && currentFile === file && currentEnabled === true) return instance;
    instance = createForever({ file, log, now });
    currentFile = file;
    currentEnabled = true;
    return instance;
  }

  /** 统一闸门：默认关 / 已停用 / 没有角色目录都返回可读原因，调用方不必自己判断。 */
  function blocked() {
    if (failed) return { ok: false, code: 'DISABLED', error: '永久层本会话已停用（先前写入失败）' };
    if (!readCfg().enabled) return { ok: false, code: 'DISABLED', error: '永久层未开启（memoryCard.forever.enabled 非 true）' };
    let inst = null;
    try { inst = ensure(); } catch (error) {
      failed = true;
      log('[forever] 初始化失败（本会话不再尝试）：', String(error?.message ?? error).slice(0, 160));
      return { ok: false, code: 'ERROR', error: String(error?.message ?? error).slice(0, 160) };
    }
    if (!inst) return { ok: false, code: 'NO_CHARACTER', error: '还没有角色目录，永久层无处落盘' };
    return { ok: true, inst };
  }

  return Object.freeze({
    version: FOREVER_HOST_VERSION,

    /**
     * 她决定永远记住一件事。**显式调用**，没有自动触发点。
     * @returns {{ok:true, entry:object, audit:object}|{ok:false, code:string, error:string}}
     */
    remember(payload = {}) {
      const gate = blocked();
      if (!gate.ok) return gate;
      try {
        const result = gate.inst.remember(payload);
        if (result?.ok) lastAt = new Date(now()).toISOString();
        return result;
      } catch (error) {
        failed = true;
        const message = String(error?.message ?? error).slice(0, 160);
        log('[forever] 写入失败（本会话不再尝试）：', message);
        return { ok: false, code: 'ERROR', error: message };
      }
    },

    /** 她选择忘掉某条（显式删 + 留审计）。 */
    forget(id, { by = 'she', why = '' } = {}) {
      const gate = blocked();
      if (!gate.ok) return gate;
      try {
        const result = gate.inst.forgetForever(id, { by, why });
        if (result?.ok) lastAt = new Date(now()).toISOString();
        return result;
      } catch (error) {
        failed = true;
        const message = String(error?.message ?? error).slice(0, 160);
        log('[forever] 删除失败（本会话不再尝试）：', message);
        return { ok: false, code: 'ERROR', error: message };
      }
    },

    /**
     * 只读列出全部条目（给将来注入用；本阶段无人调用）。
     * 关着时返回空数组，**不读盘**——默认关就该零 IO。
     */
    list() {
      if (failed || !readCfg().enabled) return EMPTY_LIST;
      try {
        const inst = ensure();
        return inst ? inst.listForever() : EMPTY_LIST;
      } catch (error) {
        log('[forever] 读取失败（已忽略）：', String(error?.message ?? error).slice(0, 160));
        return EMPTY_LIST;
      }
    },

    /**
     * 只读诊断（挂 GET /api/memory-card）：**不含正文**，只有计数与时间戳。
     * 关着时零 IO，直接报 enabled:false。
     */
    stats() {
      const enabled = !failed && readCfg().enabled;
      if (!enabled) {
        return Object.freeze({ version: FOREVER_HOST_VERSION, enabled: false, count: 0, file: '', lastAt: null });
      }
      try {
        const inst = ensure();
        if (!inst) {
          return Object.freeze({ version: FOREVER_HOST_VERSION, enabled: true, count: 0, file: '', lastAt: null, error: '还没有角色目录' });
        }
        const listed = inst.listForever();
        const newest = listed.reduce((acc, entry) => {
          const t = Date.parse(String(entry?.at ?? ''));
          return Number.isFinite(t) && t > acc ? t : acc;
        }, 0);
        return Object.freeze({
          version: FOREVER_HOST_VERSION,
          enabled: true,
          count: listed.length,
          file: currentFile,
          lastAt: newest ? new Date(newest).toISOString() : lastAt,
        });
      } catch (error) {
        return Object.freeze({
          version: FOREVER_HOST_VERSION, enabled: true, count: 0, file: '',
          lastAt: null, error: String(error?.message ?? error).slice(0, 160),
        });
      }
    },

    /** 当前永久层文件路径（诊断用，可能是空串=还没有角色）。 */
    file: () => resolveFile(),
  });
}

export { FOREVER_VERSION };
