// React 运行期注入。
// 为什么这样：客户端是「单文件 lazy factory」——React 来自浏览器模块表，
// 只能在 factory 里 require("react")，不能在 ES-module 顶层 import。
// 所以本模块持有 React 引用，factory 解构 React 之后调 setReact(React)，
// 组件文件从这里 import h / hooks（渲染发生在 setReact 之后，安全）。
let React = null;

export function setReact(r) {
  React = r;
}

export const h = (...args) => React.createElement(...args);
export const useCallback = (...args) => React.useCallback(...args);
export const useEffect = (...args) => React.useEffect(...args);
export const useMemo = (...args) => React.useMemo(...args);
export const useRef = (...args) => React.useRef(...args);
export const useState = (...args) => React.useState(...args);
export const createContext = (...args) => React.createContext(...args);
export const useContext = (...args) => React.useContext(...args);
