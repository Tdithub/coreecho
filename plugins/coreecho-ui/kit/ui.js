// 共享 UI 原语：所有标签页共用的无状态展示组件。
// 只依赖 runtime.js 的 h，不碰任何闭包 / 配置。
import { h } from "./runtime.js";

export function ProgressBar({ pct = 0, phase = "", err = "", indeterminate = false, style = {} }) {
  const v = Math.max(0, Math.min(100, Number(pct) || 0));
  return h("div", { style: { marginTop: "8px", ...style } },
    h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: "12px", opacity: 0.82, marginBottom: "4px" } },
      h("span", null, phase || "安装中"),
      h("span", null, indeterminate ? "…" : `${v}%`)),
    h("div", { className: "qbw-progress" + (indeterminate ? " indet" : "") }, h("i", { style: { width: `${Math.max(2, v)}%` } })),
    err ? h("div", { className: "qbw-err", style: { marginTop: "6px" } }, err) : null);
}

/**
 * 状态胶囊。给了 onClick 就渲染成 <button>（可点跳转），没给就是原来的 <span>。
 *
 * 2026-11-30（用户 m04859「这里加个功能吧，点击可以快速跳到对应页」）：面板头部的
 * 「● QQ / ● B站 / ● 生物钟」三枚胶囊此前只是读数，点它没有任何反应，而它们说的
 * 那一页就在两次点击之外。改成可点后语义是「跳到我说的那个东西」——
 * QQ / B站 跳各自渠道的独立面板，生物钟 跳 CoreEcho 的「扩展」板块（渠道卡在那一节）。
 *
 * 元素换成 button 而不是给 span 挂 onClick：键盘能 Tab 到、Enter 能触发，
 * 而且 test-ui-contrast 与 ui-settings-editable 那套「可点/可输入」的判据认的是真按钮。
 * title 是给鼠标用户的说明，同时也是验收脚本的稳定选择器（别改文案，改了要同步脚本）。
 */
export function StatusDot({ ok, warn, children, onClick, title }) {
  const cls = "qbw-dot " + (ok ? "ok" : warn ? "warn" : "bad");
  if (!onClick) return h("span", { className: cls }, h("i"), children);
  return h("button", {
    type: "button",
    className: `${cls} qbw-dot-link`,
    onClick,
    title,
    "aria-label": title ? `${title}（${String(children ?? "").trim()}）` : undefined,
  }, h("i"), children);
}

export function Btn({ children, onClick, disabled, kind = "", title, type = "button" }) {
  return h("button", { type, title, className: `qbw-btn ${kind}`.trim(), onClick, disabled }, children);
}
