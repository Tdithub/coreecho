// 合体配置 → 桥接配置的「保守覆盖」（2026-12-04）。
//
// 为什么需要它：设置页写的是 ~/.dsh/coreecho/config.json（合体配置），桥接读的是仓库根目录
// 的 config.json（旧配置）。两份不是同一套 schema，但 *有交集*（socialV2.voice / turnGuard /
// media / sticker 等）。交集里的键，用户在设置页改完只落到合体配置，桥接却在读旧的那份 ——
// 「改了没反应」。
//
// 策略：只覆盖 base（旧配置）里**已经存在**的叶子路径，未知键、类型不同的键一律不动。
// 这样既让设置页的修改生效，又不会把合体配置里那些桥接根本不认识的结构（persona / platforms /
// memoryCard.* 之类）灌进桥接，避免「配置里多出一堆没人读的键」。
const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {object} base     旧配置（会被读，不会被改）
 * @param {object} overlay  合体配置（只取它里面「base 也有的」叶子）
 * @returns {{ value: any, overridden: string[], skipped: string[] }}
 *   overridden: 真正被覆盖且值确实变了的路径；skipped: overlay 里有、base 里没有（或类型对不上）的路径
 */
export function mergeExistingLeaves(base, overlay) {
  const overridden = [];
  const skipped = [];
  const walk = (b, o, prefix) => {
    const result = isPlain(b) ? { ...b } : Array.isArray(b) ? b.slice() : b;
    for (const [key, value] of Object.entries(isPlain(o) ? o : {})) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (!isPlain(b) || !Object.prototype.hasOwnProperty.call(b, key)) {
        skipped.push(path);
        continue;
      }
      const baseValue = b[key];
      if (isPlain(value) && isPlain(baseValue)) {
        result[key] = walk(baseValue, value, path);
        continue;
      }
      if (Array.isArray(value) && Array.isArray(baseValue)) {
        if (JSON.stringify(value) !== JSON.stringify(baseValue)) overridden.push(path);
        result[key] = value.slice();
        continue;
      }
      // 对象 vs 标量、数组 vs 对象：结构不同，不猜。
      if (isPlain(value) !== isPlain(baseValue) || Array.isArray(value) !== Array.isArray(baseValue)) {
        skipped.push(path);
        continue;
      }
      if (JSON.stringify(value) !== JSON.stringify(baseValue)) overridden.push(path);
      result[key] = value;
    }
    return result;
  };
  return { value: walk(base, overlay, ''), overridden, skipped };
}
