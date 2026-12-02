/**
 * 客户端渲染冒烟（不启浏览器）：
 *   把 client-src/tabs/*.js 导出的每个页面组件、以及主组件 QQBIliWhaleSection，
 *   用桩 React 真跑一遍渲染，抓「漏 import 的标识符」这类只在浏览器里才炸的问题。
 *
 * 为什么需要它：契约测试只检查字段/字符串，不渲染组件；拆分过程中最容易犯的错
 *   就是某个组件引用还留在 index.js 里、却没 import 进新模块 —— 那种错只有渲染时才暴露。
 *
 * 运行：node plugins/coreecho/scripts/test-client-render.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.join(here, '..', 'client-src');
const tabsDir = path.join(srcRoot, 'tabs');
// 拆分 P1（2026-11-30）：runtime.js 等 6 个公共模块搬进了 plugins/coreecho-ui/kit/，
// 这里按新路径引。kit 用相对源码引用，Node 能原生解析，不需要 esbuild alias。
const kitRoot = path.join(here, '..', '..', 'coreecho-ui', 'kit');

const idle = () => {};
const React = {
  createElement: () => null,
  createContext: () => ({ _currentValue: null }),
  useContext: () => any,
  useCallback: (fn) => fn,
  useEffect: idle,
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  useState: (value) => [typeof value === 'function' ? value() : value, idle],
};

// 万能 props：任何属性都返回自身，可调用、可当对象、可迭代（空）
const any = new Proxy(function () {}, {
  get(_t, k) {
    if (k === Symbol.toPrimitive) return (hint) => (hint === 'default' ? '2000-01-01T00:00:00.000Z' : '');
    if (k === Symbol.iterator) return undefined;
    if (k === 'then') return undefined;
    if (k === 'length') return 0;
    return any;
  },
  apply: () => any,
  has: () => true,
});

const doc = {
  documentElement: { lang: 'zh' },
  querySelector: () => null,
  addEventListener: idle,
  removeEventListener: idle,
  createElement: () => ({ style: {}, setAttribute: idle, appendChild: idle, remove: idle }),
  head: { appendChild: idle },
  body: { appendChild: idle },
};
globalThis.document = doc;
globalThis.window = globalThis;
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' });
globalThis.confirm = () => false;

const { setReact } = await import(pathToFileURL(path.join(kitRoot, 'runtime.js')).href);
setReact(React);

const failures = [];
let checked = 0;

function render(label, Comp) {
  if (typeof Comp !== 'function') return;
  checked++;
  try {
    Comp(any);
  } catch (err) {
    failures.push(`${label}: ${err.message}`);
  }
}

// 1) 每个抽出来的页面组件
const tabFiles = fs.existsSync(tabsDir)
  ? fs.readdirSync(tabsDir).filter((f) => f.endsWith('.js')).sort()
  : [];
for (const file of tabFiles) {
  const mod = await import(pathToFileURL(path.join(tabsDir, file)).href);
  for (const [name, value] of Object.entries(mod)) {
    if (/^[A-Z]/.test(name)) render(`tabs/${file}#${name}`, value);
  }
}

// 2) 主组件（顺带验证 index.js 自己的引用完整性）
let client = null;
globalThis.window = {
  __ModuleLoader__: {
    load({ factory }) {
      const module = { exports: {} };
      client = factory((name) => (name === 'react' ? React : {}));
      return module.exports;
    },
  },
};
await import(pathToFileURL(path.join(here, '..', 'lib', 'client.js')).href);
if (!client) {
  failures.push('lib/client.js: factory 未被 ModuleLoader 调用');
} else {
  render('lib/client.js#QQBIliWhaleSection', client.QQBIliWhaleSection);
}

if (failures.length) {
  console.error(`渲染冒烟失败 ${failures.length} 处（共 ${checked} 个组件）：`);
  for (const line of failures) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`client render smoke OK（${checked} 个组件，${tabFiles.length} 个页面模块）`);
