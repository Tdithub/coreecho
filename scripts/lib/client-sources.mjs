// 客户端「真源」聚合：把三个 bundle 入口**可达**的源码拼起来，供 UI 断言读取。
//
// 为什么不再读 plugins/*/lib/client.js：
//   那是 esbuild 的构建产物。2026-11-27~11-30 的三次拆分（P1 拆 client-src、P2-2a 抽 kit、
//   P2-2c/P3-B 把 QQ/B站 详设搬进各自 bundle）之后，同一串文案会换包：上一版在宿主
//   client-src 里，下一版在 coreecho-ui/kit/ 或 coreecho-qq/client-src/tabs/ 里。
//   断言盯着产物，就会出现两种烂结果 —— 产物没重建时假红；产物里还留着拆分前的旧副本时
//   假绿（断言"设置页有 X"，而 X 其实在已无人引用的死文件里）。
//
// 这里按 import 图从入口走一遍，只收**会被打进产物**的文件。判据是可达性，不是目录名：
// 新拆一个包不用改测试，把文件从入口摘掉就会立刻红。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

// 三个真正被加载的客户端入口（宿主 / QQ 渠道包 / B站 渠道包）。
export const CLIENT_ENTRIES = [
  'plugins/coreecho/client-src/index.js',
  'plugins/coreecho-qq/client-src/index.js',
  'plugins/coreecho-bili/client-src/index.js',
];

// 只认相对 import/export：`from './x.js'`、`from "../../kit/y.js"`、`import('./z.js')`。
// 两边引号都认 —— client-src 里两种混着用，只认单引号会走成"零依赖"（本次调试的第一坑）。
const FROM_RE = /from\s*['"](\.[^'"]*)['"]/g;
const DYN_RE = /import\(\s*['"](\.[^'"]*)['"]\s*\)/g;

function stripQuery(spec) {
  return spec.replace(/\?.*$/, '');
}

function walk(entry, visited, missing) {
  const abs = path.resolve(ROOT, entry);
  if (visited.has(abs)) return;
  if (!fs.existsSync(abs)) {
    missing.push(entry);
    return;
  }
  visited.add(abs);
  const src = fs.readFileSync(abs, 'utf8');
  const dir = path.dirname(abs);
  for (const re of [FROM_RE, DYN_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) {
      const target = path.resolve(dir, stripQuery(m[1]));
      if (!fs.existsSync(target)) {
        // .js 省略写法（esbuild 会自动补），补一次再试
        if (fs.existsSync(`${target}.js`)) walk(`${target}.js`, visited, missing);
        else missing.push(path.relative(ROOT, target).replace(/\\/g, '/'));
        continue;
      }
      if (fs.statSync(target).isDirectory()) {
        const idx = path.join(target, 'index.js');
        if (fs.existsSync(idx)) walk(idx, visited, missing);
        continue;
      }
      walk(path.relative(ROOT, target), visited, missing);
    }
  }
}

let cache = null;

/**
 * 返回 { text, files, missing }：
 *   text    —— 所有可达文件按相对路径排序后拼接的全文（含 `// FILE:` 分隔行）
 *   files   —— 相对路径数组
 *   missing —— 入口里引用了但磁盘上没有的路径（据此能看出包是不是拆坏了）
 */
export function clientSources() {
  if (cache) return cache;
  const visited = new Set();
  const missing = [];
  for (const entry of CLIENT_ENTRIES) walk(entry, visited, missing);
  const files = [...visited].map((abs) => path.relative(ROOT, abs).replace(/\\/g, '/')).sort();
  const text = files.map((rel) => `// FILE: ${rel}\n${fs.readFileSync(path.resolve(ROOT, rel), 'utf8')}`).join('\n');
  cache = { text, files, missing: [...new Set(missing)].sort() };
  return cache;
}

/** 只取正文（测试里最常用）。 */
export function clientSourceText() {
  return clientSources().text;
}