// 插件契约测试（[localpatch:single-loader]）：守住 docs/CORE-HUB-REFACTOR.md §2 的不变式。
//
// 2026-11-25 起插件只有一个加载器 = ExtensionHost，插件一律放
// plugins/coreecho/extensions/<id>/（manifest.json + index.js）。任何扩展都要过这几关，
// 否则「瘦身」只是把耦合换个地方藏起来：
//   ① 只经 api 拿能力 —— 不许 import 宿主 lib/ 或内核 src/；
//   ② 不写记忆 —— 不许碰 memory-card.json / brainline.jsonl / forever.jsonl / core-shadow.jsonl；
//   ③ 可独立禁用 + 拿不到宿主时降级 —— activate 不许抛；
//   ④ 注册的绝对路径路由不许和宿主已注册的族撞车；
//   ⑤ **api 里不许有写通道** —— config 只读、bili.run 要有 capabilities 声明才发放；
//   ⑥ 只有 firstParty 扩展可以 manifest 里 enabled:true（第三方一律默认关）。
//
// 跑法：node scripts/test-plugin-contract.mjs（npm run test:plugin-contract）

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

import { ExtensionHost, CAPABILITY_GATES, FORBIDDEN_API_PATHS } from '../plugins/coreecho/lib/extensions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = path.join(ROOT, 'plugins', 'coreecho');
// [core-extraction:P7c] 第一方扩展搬进了 coreecho-plus；宿主扫两处（plugins/coreecho/lib/paths.js EXTENSION_DIRS），
// 契约对两处的扩展一视同仁。
const EXTENSION_ROOTS = [path.join(PLUGIN, 'extensions'), path.join(ROOT, 'plugins', 'coreecho-plus', 'extensions')];
const extDir = (id) => EXTENSION_ROOTS.map((r) => path.join(r, id)).find((d) => fs.existsSync(path.join(d, 'manifest.json')));
const HOST_INDEX = path.join(PLUGIN, 'lib', 'index.js');
const HOST_LIB = path.join(PLUGIN, 'lib') + path.sep;
const CORE_SRC = path.join(ROOT, 'src') + path.sep;

let passed = 0;
const ok = async (label, fn) => {
  try { await fn(); passed += 1; } catch (error) { console.error(`FAIL: ${label}`); console.error(error?.stack ?? error); process.exitCode = 1; }
};

/** 宿主已注册的路由族（API_PREFIX 之后第一段），用来防前缀撞车。 */
function hostRouteFamilies() {
  const src = fs.readFileSync(HOST_INDEX, 'utf8');
  const re = /API_PREFIX\}\/([a-zA-Z0-9/_:-]*)/g;
  const out = new Set();
  let m;
  while ((m = re.exec(src))) out.add(m[1].split('/')[0]);
  return out;
}

/** 造一个「像宿主」的 ExtensionHost：只记录注册进来的绝对路径路由。 */
function makeHost() {
  const registered = [];
  const host = new ExtensionHost({
    platforms: { list: () => [], setStatus: () => {} },
    memory: {},
    bridge: {},
    registerHostRoute: (kind, pathname, handler) => {
      registered.push({ kind, path: pathname, handler });
      return () => {};
    },
    json: (res, code, body) => { res.statusCode = code; res.body = JSON.stringify(body); },
    currentCharacter: () => ({ id: 'char-test', name: '测试角色', epoch: 1 }),
    log: () => {},
  });
  return { host, registered };
}

const families = hostRouteFamilies();
const ids = [...new Set(EXTENSION_ROOTS.flatMap((root) => (fs.existsSync(root)
  ? fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => fs.existsSync(path.join(root, name, 'manifest.json')))
  : [])))].sort();

await ok('extensions/ 目录存在且至少有一个扩展', () => {
  assert.ok(ids.length > 0, '还没有任何扩展');
});

await ok('subplugins/ 已收掉（插件只有一个加载器，防回潮）', () => {
  assert.ok(!fs.existsSync(path.join(PLUGIN, 'subplugins')), 'subplugins/ 又回来了：请用 extensions/');
  const patch = fs.readFileSync(path.join(PLUGIN, 'cordis.patch.yml'), 'utf8');
  assert.ok(!/name:\s*\.?\/?subplugins\//.test(patch), 'cordis.patch.yml 里又挂了 subplugins/ 的东西');
});

await ok('lib/host-api.js 已删（第二个契约不留）', () => {
  assert.ok(!fs.existsSync(path.join(PLUGIN, 'lib', 'host-api.js')), 'host-api.js 又回来了');
});

await ok('api 面白名单本身没长歪', () => {
  assert.ok(Array.isArray(CAPABILITY_GATES) && CAPABILITY_GATES.includes('bili.run'));
  assert.ok(Object.isFrozen(CAPABILITY_GATES));
  const flat = FORBIDDEN_API_PATHS.map(([ns, member]) => `${ns}.${member}`);
  // 砍链一刀（2026-12-01）：原黑名单里的 memory.syncQqToBili 随同步通道删除（函数本体
  // 已不存在，黑名单条目是防御性的，不防御已经不存在的函数）；api.memory 面整体消失，
  // 由 scripts/test-core-service-wiring.mjs 的墓碑断言看着。
  for (const must of ['config.set', 'bridge.start', 'memory.writeMemory']) {
    assert.ok(flat.includes(must), `写通道黑名单缺 ${must}`);
  }
});

for (const id of ids) {
  const dir = extDir(id);
  const entry = path.join(dir, 'index.js');
  const manifestPath = path.join(dir, 'manifest.json');

  await ok(`${id}: manifest.json 合法（id 与目录名一致 + 入口存在）`, () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.match(String(manifest.id ?? ''), /^[a-z][a-z0-9_-]{1,31}$/, 'id 不合法');
    assert.equal(manifest.id, id, 'id 必须与目录名一致（否则设置页/路由对不上）');
    assert.ok(typeof manifest.name === 'string' && manifest.name.trim(), '缺 name');
    assert.ok(typeof manifest.version === 'string' && manifest.version.trim(), '缺 version');
    assert.ok(fs.existsSync(path.join(dir, manifest.entry ?? 'index.js')), '入口文件不存在');
  });

  await ok(`${id}: 只有 firstParty 能默认启用（不变式 ⑥）`, () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.enabled === true) {
      assert.equal(manifest.firstParty, true, '非 firstParty 扩展不许 manifest 里 enabled:true');
    }
  });

  await ok(`${id}: 入口导出 activate(api)`, () => {
    const src = fs.readFileSync(entry, 'utf8');
    assert.match(src, /export\s+(async\s+)?function\s+activate\s*\(/, '缺 export function activate');
  });

  await ok(`${id}: 不 import 宿主/内核内部模块（不变式 ①）`, () => {
    const src = fs.readFileSync(entry, 'utf8');
    const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of imports) {
      if (!spec.startsWith('.')) continue; // 只查相对引用；node: 内置不管
      const abs = path.resolve(dir, spec);
      assert.ok(!abs.startsWith(HOST_LIB), `不许 import 宿主内部模块：${spec}（改用 api）`);
      assert.ok(!abs.startsWith(CORE_SRC), `不许 import 内核引擎模块：${spec}（改用 api.core）`);
    }
  });

  await ok(`${id}: 不写记忆文件（不变式 ②）`, () => {
    const src = fs.readFileSync(entry, 'utf8');
    for (const bad of ['memory-card.json', 'brainline.jsonl', 'forever.jsonl', 'core-shadow.jsonl']) {
      assert.ok(!src.includes(bad), `不许碰 ${bad}（唯一写者是宿主）`);
    }
  });

  const mod = await import(pathToFileURL(entry).href);

  await ok(`${id}: 拿不到宿主时降级不抛（不变式 ③）`, async () => {
    // 什么都没有的 api：activate 必须自己判断能力是否在，不许抛。
    await assert.doesNotReject(async () => mod.activate({ log: () => {} }), '宿主缺席时 activate 不许抛');
  });

  await ok(`${id}: api 里没有写通道（不变式 ⑤）`, () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const { host } = makeHost();
    const api = host.createApi(manifest, [], []);
    for (const [ns, member] of FORBIDDEN_API_PATHS) {
      const target = api[ns];
      assert.ok(!target || typeof target[member] !== 'function', `api 暴露了写通道 ${ns}.${member}`);
    }
    // bili.run 是强能力：manifest 没声明 capabilities 就不许有。
    const declared = new Set(manifest.capabilities ?? []);
    if (!declared.has('bili.run')) {
      assert.ok(!api.bili || typeof api.bili.run !== 'function', '没声明 bili.run 却拿到了执行口子');
    }
  });

  await ok(`${id}: 契约在场时正常激活、不抢宿主路由（不变式 ④）`, async () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const { host, registered } = makeHost();
    const record = { manifest, disposers: [], routes: [], module: mod, api: null };
    record.api = host.createApi(manifest, record.disposers, record.routes);
    await assert.doesNotReject(async () => mod.activate(record.api), 'activate 不许抛');
    for (const item of registered) {
      assert.ok(String(item.path).startsWith('/'), `绝对路径路由必须以 / 开头：${item.path}`);
      const family = String(item.path).replace(/^\/dsh-coreecho\/api\//, '').split('/')[0];
      if (!String(item.path).startsWith('/dsh-coreecho/api/')) continue;
      assert.ok(!families.has(family), `路由前缀 ${family} 与宿主撞车`);
    }
  });

  await ok(`${id}: describe() 只读自述可用`, () => {
    if (typeof mod.describe !== 'function') return; // 可选
    const d = mod.describe();
    assert.ok(Object.isFrozen(d), '自述要冻结');
    assert.equal(d.id, id);
  });
}

console.log(`plugin-contract: ${passed} passed（${ids.length} 个扩展：${ids.join(', ')}）${process.exitCode ? '（有失败）' : ''}`);
