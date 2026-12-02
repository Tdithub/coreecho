// scripts/lib/bridge-source.mjs — 「桥接源码」的统一读法（核心提取 P7b-2）。
//
// 一批接线测试用正则检查 src/bridge.js 的源码文本（某条路由接了某个闸门、某个返回带某字段）。
// P7b 把 QQ 网关的 HTTP 路由体原样搬进了 plugins/coreecho-plus/lib/routes-*.js，
// 桥接里只剩一行注入调用；这些断言要查的代码还在，只是换了文件。
// 这里把桥接本体和搬出去的路由模块拼成一份文本交给测试，断言本身一字不改。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROUTES_DIR = path.join(ROOT, 'plugins', 'coreecho-plus', 'lib');

export function bridgeRouteModuleFiles() {
  return fs.readdirSync(ROUTES_DIR).filter((f) => /^routes-.*\.js$/.test(f)).sort().map((f) => path.join(ROUTES_DIR, f));
}

export function readBridgeSource() {
  const parts = [fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8')];
  for (const file of bridgeRouteModuleFiles()) parts.push(`\n// ==== ${path.relative(ROOT, file).replace(/\\\\/g, '/')} ====\n` + fs.readFileSync(file, 'utf8'));
  return parts.join('\n');
}
