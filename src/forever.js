// [localpatch:brainline] 永久记住层：她决定「这条我要一直记着」。
// 设计见 docs/BRAINLINE-SKELETON.md §3（用户 m01730 定）。
//
// 三条硬约束：
//   · 不受短期影响：不进脑线 3 天窗口，不参与 prune；
//   · 不受长期影响：不进记忆卡维护器，不参与 clarity 衰减；
//   · 她可主动忘：forgetForever 是显式操作，记审计（谁/何时/为什么），不自动忘。
//
// 单一写者：只写自己的 forever.jsonl（路径由宿主层传）。写入前过 assertSafeOutput。
// 默认不接线任何表面；本阶段只落模块 + 测试。

import fs from 'node:fs';
import { assertSafeOutput, sanitizeText } from '../core/support/privacy.js';

export const FOREVER_VERSION = 1;

function dirnameOf(file) {
  const i = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  return i > 0 ? file.slice(0, i) : '.';
}

/**
 * @param {object} opts
 * @param {string} [opts.file]  落盘路径（宿主从 activeMemoryPaths 传）。不传 = 纯内存。
 * @param {function} [opts.log]
 * @param {function} [opts.now]
 */
export function createForever({ file = '', log = () => {}, now = Date.now } = {}) {
  let entries = load(file, log);
  let seq = entries.length;

  function persist(next) {
    if (!file) return;
    try {
      fs.mkdirSync(dirnameOf(file), { recursive: true });
      const body = next.map((e) => JSON.stringify(e)).join('\n');
      fs.writeFileSync(file, body ? `${body}\n` : '', { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      log('[forever] 落盘失败（内存态继续）：', err?.message ?? err);
    }
  }

  function audit(action, entry, by, why) {
    return Object.freeze({
      at: new Date(now()).toISOString(),
      action, // remember | forget
      id: entry.id,
      by: typeof by === 'string' && by ? by.slice(0, 80) : 'she',
      why: typeof why === 'string' && why ? why.slice(0, 200) : '',
      text: (entry.text ?? '').slice(0, 60),
    });
  }

  return {
    /** 她决定永远记住一件事。写一条 + 一条 remember 审计。 */
    remember({ text, e, who, ref, gist, by = 'she', why = '' } = {}) {
      let safe = '';
      try {
        assertSafeOutput(String(text ?? ''), 'forever');
        const cleaned = sanitizeText(String(text ?? ''), { dropUnsafeLines: true, maxChars: 1200 });
        if (!cleaned.ok) return { ok: false, error: `隐私闸门拒绝：${cleaned.reason}`, code: 'PRIVACY_BLOCKED' };
        safe = cleaned.text;
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err), code: err?.code ?? 'PRIVACY_BLOCKED' };
      }
      const serial = seq++;
      const id = `fv_${now().toString(36)}${serial.toString(36).padStart(4, '0')}`;
      const entry = Object.freeze({
        v: FOREVER_VERSION, id, at: new Date(now()).toISOString(),
        text: safe,
        gist: typeof gist === 'string' && gist ? gist.slice(0, 1200) : '',
        who: typeof who === 'string' ? who.slice(0, 120) : '',
        ref: ref && typeof ref === 'object' ? Object.freeze({ ...ref }) : Object.freeze({}),
        e: e && typeof e === 'object' ? Object.freeze({ ...e }) : Object.freeze({}),
      });
      entries.push(entry);
      persist(entries);
      return { ok: true, entry, audit: audit('remember', entry, by, why) };
    },

    /** 她选择忘掉（显式删 + 留审计）。不传 why 也允许，但审计里标空。 */
    forgetForever(id, { by = 'she', why = '' } = {}) {
      const idx = entries.findIndex((x) => x.id === String(id));
      if (idx < 0) return { ok: false, error: `没找到 ${id}`, code: 'NOT_FOUND' };
      const [gone] = entries.splice(idx, 1);
      persist(entries);
      return { ok: true, entry: gone, audit: audit('forget', gone, by, why) };
    },

    /** 只读列出（注入提示词用）。整条 freeze。 */
    listForever() {
      return Object.freeze(entries.map((e) => Object.freeze({ ...e })));
    },

    stats() {
      return Object.freeze({ version: FOREVER_VERSION, file, count: entries.length,
        at: new Date(now()).toISOString() });
    },
  };
}

function load(file, log) {
  if (!file || !fs.existsSync(file)) return [];
  try {
    const out = [];
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row && typeof row === 'object' && row.id && typeof row.text === 'string') out.push(Object.freeze(row));
      } catch { /* 坏行跳过 */ }
    }
    return out;
  } catch (err) {
    log('[forever] 读盘失败（当作空层）：', err?.message ?? err);
    return [];
  }
}
