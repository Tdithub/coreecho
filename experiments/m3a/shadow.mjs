import {isDeepStrictEqual} from 'node:util';
import {coordinate} from '../person-view/strict.mjs';
import {viewpoint} from '../person-view/viewpoint.mjs';
import {receiptOf} from './legacy.mjs';

const hints = {
  LEGACY_FAILED: '原工具失败；按原错误处理，不重复调用。',
  UNCONFIRMED_SAVE: '没有同次成功保存凭据；请检查模拟存储。',
  UNBOUND_PAGE: '缺少唯一匹配的页版本；请核对独立绑定。',
  INVALID_CONTEXT: '请核实身份、受众、场景、隐私及查询时点。',
  SHADOW_FAILED: '检查合成快照及授权记录，保留原工具结果。',
};

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function fallback(legacy, code) {
  return Object.defineProperty({legacy}, 'diagnostic', {
    value: Object.freeze({code, hint: hints[code]}), enumerable: false,
  });
}

const valid = s => typeof s === 'string' && s !== '' && s.trim() === s;
function contextOK(c) {
  if (c?.confirmed !== true || !valid(c.person) || !valid(c.audience) ||
      c.person === 'legacy:unassigned' || c.audience === 'legacy:unassigned' ||
      !Array.isArray(c.cutoff) || c.cutoff.length !== 3) return false;
  try { coordinate(...c.cutoff); } catch { return false; }
  return (c.scene === 'direct' && c.privacy === 'private' && c.person === c.audience) ||
    (c.scene === 'group' && c.privacy === 'public');
}

// The receipt is captured by the lab for this one completed store call.
// Neither tool arguments nor the text of an open result establish identity.
export function observe(operation, options = {}) {
  const legacy = operation.legacy;
  try {
    const enabled = options?.enabled;
    if (enabled !== true) return {legacy};
    if (legacy?.ok !== true) return fallback(legacy, 'LEGACY_FAILED');
    const receipt = receiptOf(operation);
    if (receipt?.committed !== true || !valid(receipt.id) || receipt.page?.id !== receipt.id ||
        !['review_write','review_open'].includes(receipt.name) ||
        (receipt.name === 'review_write' && legacy.result.id !== receipt.id)) {
      return fallback(legacy, 'UNCONFIRMED_SAVE');
    }
    const context = structuredClone(options.context);
    if (!contextOK(context)) return fallback(legacy, 'INVALID_CONTEXT');
    const {openCount, lastOpenedAt, ...version} = receipt.page;
    // M2's January clock uses UTC here. The last read is not a new version.
    const [day, ms] = context.cutoff;
    if (!Number.isSafeInteger(version.at) || version.at <= 0 || version.at > Date.UTC(2026, 0, day) + ms) {
      return fallback(legacy, 'UNBOUND_PAGE');
    }
    const matches = (options.bindings ?? []).filter(b => isDeepStrictEqual(b.page, version));
    if (matches.length !== 1) return fallback(legacy, 'UNBOUND_PAGE');
    const {scope, rows, authorEntries, releases} = matches[0];
    const model = viewpoint({scope, rows, authorEntries, releases});
    const {cutoff} = context;
    const review = model.review(...cutoff);
    const order = model.recallOrder(context.person, ...cutoff);
    const personView = freeze(model.express(context, ...cutoff));
    // Diagnostic state is local to this offline comparison, never part of the
    // expression. The unchanged legacy response can itself contain private text.
    return Object.defineProperty({legacy, personView}, 'audit', {
      value: freeze({order, review}), enumerable: false,
    });
  } catch {
    return fallback(legacy, 'SHADOW_FAILED');
  }
}
