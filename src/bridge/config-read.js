// [localpatch:config-bom] 统一配置的读取入口：**必须容忍 BOM**。
//
// 2026-12-07 事故：用 PowerShell `ConvertTo-Json | Set-Content -Encoding UTF8` 改
// `~/.dsh/coreecho/config.json`，PowerShell 5.1 的 `-Encoding UTF8` 会写 BOM。
// `JSON.parse('\uFEFF{...}')` 直接抛 `Unexpected token '﻿'`，而 `readUnifiedMemorySettings()`
// 的 catch 会**静默返回全默认值** → cognition 变回 shadow:true（认知块永远为空）、
// selectiveEncoding 变回关闭、forgetting.visibility 变回 off …… 表现是「代码改了没反应」。
//
// 所以：解析放在这里，剥 BOM；抛错由调用方决定怎么报（不允许静默吞）。

/**
 * @param {string} text 配置文件原文
 * @param {{file?: string}} [opt]
 * @returns {any} 解析后的对象
 */
export function parseConfigText(text, { file = '' } = {}) {
  const s = String(text ?? '');
  const body = s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
  try {
    return JSON.parse(body);
  } catch (error) {
    const where = file ? `${file} ` : '';
    throw new Error(`${where}配置不是合法 JSON：${String(error?.message || error)}`);
  }
}

export default { parseConfigText };
