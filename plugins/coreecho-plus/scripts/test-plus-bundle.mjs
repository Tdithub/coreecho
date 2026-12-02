// coreecho-plus 统合插件的结构钉子（核心提取 P5 起，每搬一块就往 MOVED 里加一项）。
//
// 钉三件事：
//   ① 搬走的模块在 src/ 里不许再出现（不留转发壳，防止两份实现）；
//   ② 本包 lib/ 不许反向依赖插件包以外的「非核心」东西——只许 import 核心（src/ 通用工具、core/）或本包自己；
//   ③ 名字三处一致 + BUNDLE_NAMES 登记（漏登记 = setup-dsh 不把本包装进 profile）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(PKG, '..', '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };

// 已迁入本包的模块（阶段 → 文件）
const MOVED = {
  P5: ['sticker-lib', 'sticker-semantics', 'slang-learner'],
  P6: ['bili-api', 'bili-card', 'bili-dynamics', 'bili-memory', 'bili-share-scheduler'],
  P7: ['mcp-snowluma-safe', 'mcp-host-server', 'snowluma-conn', 'forward', 'qq-model-view', 'qq-at', 'fish-guard'],
  P8: ['web-search', 'mcp-web-search-safe', 'mcp-cua', 'cua/index', 'cua/win32', 'cua/helper', 'coopanion-bridge', 'coopanion-alarms', 'billing-report'],
};
// 进程入口（MCP server / helper）：import 就会占住 stdio 启动服务，只做存在性检查，不 import。
const ENTRY = new Set(['mcp-web-search-safe', 'mcp-cua', 'cua/helper', 'mcp-snowluma-safe', 'mcp-host-server']);
const _unused = {
};
// 核心里允许被本包依赖的通用模块（本包 → 核心 方向是合法的）
// model-prices / token-ledger 是会话上下文计量（rollover、峰谷调度、context-telemetry 都依赖），留核心。
const CORE_OK = ['md-to-plain', 'share-mode', 'character-persona', 'safe-fetch', 'model-prices', 'sensitive'];

for (const [phase, mods] of Object.entries(MOVED)) {
  for (const m of mods) {
    const lib = path.join(PKG, 'lib', m + '.js');
    ok(fs.existsSync(lib), `[${phase}] lib/${m}.js 存在`);
    ok(!fs.existsSync(path.join(ROOT, 'src', m + '.js')), `[${phase}] src/${m}.js 已不存在（不留转发壳）`);
    if (ENTRY.has(m)) continue;
    const mod = await import(pathToFileURL(lib).href);
    ok(Object.keys(mod).length > 0, `[${phase}] lib/${m}.js 有导出（${Object.keys(mod).length}）`);
  }
}

// ② 依赖方向
const libFiles = fs.readdirSync(path.join(PKG, 'lib'), { recursive: true }).map((x) => String(x).replace(/\\/g, '/')).filter((x) => x.endsWith('.js'));
for (const f of libFiles) {
  const src = fs.readFileSync(path.join(PKG, 'lib', f), 'utf8');
  for (const m of src.matchAll(/from\s*'(\.[^']*)'/g)) {
    const spec = m[1].replace(/\?.*$/, '');
    const abs = path.resolve(path.dirname(path.join(PKG, 'lib', f)), spec);
    const inPkg = abs.startsWith(PKG + path.sep);
    const rel = path.relative(ROOT, abs).replace(/\\/g, '/');
    const isCore = rel.startsWith('core/') || CORE_OK.some((c) => rel === `src/${c}.js`);
    ok(inPkg || isCore, `lib/${f} → ${rel}（只许本包或核心通用模块）`);
  }
}

// ③ 名字一致 + 登记
const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'));
const yml = fs.readFileSync(path.join(PKG, 'cordis.patch.yml'), 'utf8');
ok(pkg.name === 'coreecho-plus', 'package.json name = coreecho-plus');
ok(/id:\s*coreecho-plus\b/.test(yml) && /name:\s*coreecho-plus\b/.test(yml), 'cordis.patch.yml 的 id/name = coreecho-plus');
ok(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch 指向 cordis.patch.yml');
const entry = await import(pathToFileURL(path.join(PKG, 'index.js')).href);
ok(typeof entry.apply === 'function', 'index.js 导出 apply');
const setup = fs.readFileSync(path.join(ROOT, 'scripts', 'setup-dsh.mjs'), 'utf8');
ok(/const BUNDLE_NAMES = \[[^\]]*'coreecho-plus'/.test(setup), 'setup-dsh BUNDLE_NAMES 登记了 coreecho-plus');

// 调用点：桥接与 MCP 只许从本包拿这些模块
const bridge = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');
for (const m of Object.values(MOVED).flat()) {
  ok(!new RegExp(`from '\\./${m}\\.js`).test(bridge), `bridge.js 不再从 ./${m}.js 导入`);
}

// ④ P7c：第一方渠道扩展（QQ / B站 / 直播 / sts2）住在本包，核心宿主扫两处
for (const id of ['qq', 'bili', 'bili-live', 'sts2']) {
  ok(fs.existsSync(path.join(PKG, 'extensions', id, 'manifest.json')), `extensions/${id} 在 coreecho-plus`);
  ok(!fs.existsSync(path.join(ROOT, 'plugins', 'coreecho', 'extensions', id)), `核心 plugins/coreecho/extensions/${id} 已移走`);
}
const hostPaths = fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho', 'lib', 'paths.js'), 'utf8');
ok(/PLUS_EXTENSIONS_DIR = path\.join\(PLUGIN_ROOT, '\.\.', 'coreecho-plus', 'extensions'\)/.test(hostPaths), '宿主 paths.js 指向 coreecho-plus/extensions');
const { ExtensionHost } = await import(pathToFileURL(path.join(ROOT, 'plugins', 'coreecho', 'lib', 'extensions.js')).href);
const ids = new ExtensionHost({ platforms: { register() {} } }).discover().map((m) => m.id);
for (const id of ['qq', 'bili']) ok(ids.includes(id), `宿主 discover() 能发现 ${id}`);

// ⑤ P7d：B站 CLI 工具链（bili.mjs + commands/lib）住在本包，核心宿主只按路径调用
ok(fs.existsSync(path.join(PKG, 'tools', 'bili.mjs')), 'tools/bili.mjs 在 coreecho-plus');
ok(!fs.existsSync(path.join(ROOT, 'plugins', 'coreecho', 'tools')), '核心 plugins/coreecho/tools 已移走');
ok(/BILI_TOOLS_DIR = path\.join\(PLUGIN_ROOT, '\.\.', 'coreecho-plus', 'tools'\)/.test(hostPaths), '宿主 BILI_TOOLS_DIR 指向 coreecho-plus/tools');
ok(pkg.files.includes('tools') && pkg.files.includes('extensions'), 'package.json files 含 tools / extensions');

// ⑥ P7e：B站 生物钟（调度器）、自动化快照、扫码登录、工作区 → 本包 host/（宿主侧接线，宿主 index.js 调用）
// P7f：桌宠 / CUA / 调度子 agent / 账单服务 / SnowLuma 安装探测同样迁入 host/
for (const f of ['scheduler.js', 'automation.js', 'bili-qr-login.mjs', 'bili-workspace.js', 'coopanion.js', 'cua.js', 'dispatch.js', 'billing.js', 'snowluma-install.js', 'qq-fish-guard.js']) {
  ok(fs.existsSync(path.join(PKG, 'host', f)), `host/${f} 在 coreecho-plus`);
  ok(!fs.existsSync(path.join(ROOT, 'plugins', 'coreecho', 'lib', f)), `核心 plugins/coreecho/lib/${f} 已移走`);
}
ok(pkg.files.includes('host'), 'package.json files 含 host');

console.log(`plus-bundle: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
