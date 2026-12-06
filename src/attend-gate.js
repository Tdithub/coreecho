/**
 * [shim] 这个模块的实现已经搬到核心层：`core/wake-rhythm.js`。
 *
 * 2026-12-06 起 attend-gate 的判据属于核心（设计稿 §12），不再挂在桥接或 QQ 插件下。
 * 这里只做转出，保证既有 import（含 `./attend-gate.js?rev=…`）与测试不断；
 * 新代码请直接 import `core/wake-rhythm.js` 的 wake* 名字。
 */
export * from '../core/wake-rhythm.js';
