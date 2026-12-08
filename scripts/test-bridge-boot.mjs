// 启动冒烟：真的把 src/bridge.js 跑起来，跑到 outbox 初始化就退出（不连 QQ、不连 DSH）。
//
// 背景（2026-12-08 事故）：接线 e98cd71 整理 import 时吞掉了 `import { createOutbox }`
// 和 `import { catalogChoices, findCatalogModel, pickCatalogFallback }`。单测全都直接
// import 子模块，没人 import 过桥接入口；`node --check` 只看语法，查不出未定义的标识符。
// 于是 commit 全绿、宿主重启后桥接一启动就 `ReferenceError: createOutbox is not defined`，
// 静默失联。本测试用 COREECHO_BRIDGE_BOOT_SMOKE=1 让 bridge.js 跑到 main 早期即退出，
// 专门钉住「模块导入 + main 早期初始化能过」这条线。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireImportable } from './lib/test-gate.mjs';
await requireImportable('test-bridge-boot', '@snowluma/sdk', '该包缺 dist 构建产物时会 ERR_MODULE_NOT_FOUND，先 npm rebuild');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_MS = 30_000;

let failed = 0;
function ok(name, cond, detail = '') {
  if (cond) { console.log(`  ✅ ${name}`); return; }
  failed += 1;
  console.error(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`);
}

function run() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'bridge.js')], {
      cwd: ROOT,
      env: { ...process.env, COREECHO_BRIDGE_BOOT_SMOKE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, TIMEOUT_MS);
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e) }); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

console.log('桥接启动冒烟（boot smoke）');
const { code, out, err } = await run();
ok('进程以 0 退出', code === 0, `exit=${code}`);
ok('跑到 outbox 初始化（boot-smoke-ok）', out.includes('boot-smoke-ok'), out.trim().split('\n').slice(-3).join(' | '));
ok('stderr 无 ReferenceError', !/ReferenceError/.test(err), err.trim().split('\n').slice(0, 3).join(' | '));

if (failed) {
  console.error(`\n❌ bridge boot smoke failed: ${failed}`);
  process.exit(1);
}
console.log('\n✅ bridge boot smoke passed');
