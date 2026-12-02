// 设置页状态总线：根组件把散落的 draft / actions 装进一个 Context，
// 页签和深层控件用 useSettings() 取，替代 props 层层下钻和 window.__coreechoToast 全局。
import { createContext, useContext } from "./runtime.js";

// 粗粒度单 Context：根组件本来每次全量重渲染（无 React.memo），
// 拆 draft/actions 两个 Context 没有收益，反而多一层样板。
//
// 为什么懒创建：createContext 依赖 React，而 React 只在 factory 里
// require("react") 后经 setReact 注入；本模块被 index/tabs/fields/components
// 在 ES-module 顶层 import，早于 factory 执行，此时 React 仍为 null。
// 所以 Context 不能在此顶层创建，由 factory 在 setReact 之后调 initSettingsCtx()。
let SettingsCtx = null;

export function initSettingsCtx() {
  if (!SettingsCtx) SettingsCtx = createContext(null);
  return SettingsCtx;
}

export const useSettings = () => useContext(SettingsCtx);
