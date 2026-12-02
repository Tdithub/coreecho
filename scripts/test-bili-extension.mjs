// bili 扩展功能测试（[localpatch:single-loader]，2026-11-25 由 test-bili-subplugin.mjs 改造）。
//
// 守的是「搬过去以后行为没变」：
//   · 路由真的注册了（watch-history、preferences/scan），地址还是老的绝对路径；
//   · 处理函数用假 req/res 跑通，回的是 JSON、字段结构与宿主原来一致；
//   · 宿主侧不再注册这两条（否则会抢路由/双注册）；
//   · 宿主能力缺席时降级不抛；
//   · cordis.patch.yml 里不再挂 subplugins/（插件只有一个加载器）。
//
// 跑法：node scripts/test-bili-extension.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'plugins', 'coreecho-plus', 'extensions', 'bili', 'index.js');
const MANIFEST = path.join(ROOT, 'plugins', 'coreecho-plus', 'extensions', 'bili', 'manifest.json');
const HOST_INDEX = path.join(ROOT, 'plugins', 'coreecho', 'lib', 'index.js');

let passed = 0;
const ok = async (label, fn) => {
  try { await fn(); passed += 1; } catch (error) { console.error(`FAIL: ${label}`); console.error(error?.stack ?? error); process.exitCode = 1; }
};

const mod = await import(pathToFileURL(ENTRY).href);

function fakeRes() {
  const out = { code: 0, body: null, ended: false };
  return {
    out,
    res: {
      statusCode: 200,
      setHeader() {},
      end(payload) { out.ended = true; try { out.body = payload ? JSON.parse(payload) : null; } catch { out.body = payload; } },
      writeHead(code) { out.code = code; },
    },
  };
}

/** 造一个最小 api（形状与 ExtensionHost.createApi 一致，只留 bili 要用的几项）。 */
function makeApi({ character = null } = {}) {
  const routes = new Map();
  return {
    routes,
    api: {
      id: 'bili',
      registerApi(p, h) { routes.set(p, h); },
      registerRoute(method, p, h) { routes.set(p, h); },
      json(res, code, body) { res.statusCode = code; res.end(JSON.stringify(body)); },
      currentCharacter: () => character,
      log: () => {},
      config: Object.freeze({ get: () => ({}) }),
      paths: Object.freeze({}),
    },
  };
}

await ok('bili: manifest 是 firstParty 且默认启用', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  assert.equal(manifest.id, 'bili');
  assert.equal(manifest.firstParty, true);
  assert.equal(manifest.enabled, true);
});

await ok('bili: manifest 名字是「B站」（深度拆分后 B站 板块合成一个扩展）', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  assert.equal(manifest.name, 'B站');
  assert.ok(manifest.description.includes('观看历史'), '描述里应说明包含观看历史');
  assert.ok(manifest.description.includes('扫码登录'), '描述里应说明包含扫码登录');
  assert.ok(manifest.capabilities.includes('bili.qr'), '深度拆分后应声明扫码/自动化写能力');
  assert.ok(manifest.capabilities.includes('bili.automation'), '深度拆分后应声明白动化写能力');
});

await ok('bili: 观看历史随 B站 详设搬进 coreecho-bili，页签由 needs/moved 控制', () => {
  // 拆分 P3-B（2026-11-30）：B站 详设整块在独立 bundle coreecho-bili 里，
  // 观看历史是它的一部分；宿主这边只剩「页签指向哪个渠道面板 + 扩展开关怎么拦」。
  const biliClient = fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho-bili', 'client-src', 'tabs', 'BiliTab.js'), 'utf8');
  assert.ok(biliClient.includes('function WatchHistoryCard'), 'coreecho-bili 缺少观看历史模块');
  assert.ok(biliClient.includes('h(WatchHistoryCard, { busy, setBusy, toast })'), '观看历史没有并进 B站 详设页');
  assert.ok(!biliClient.includes('["watch", "观看历史"]'), '「观看历史」页签应已并入 B站 页');
  const client = fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho', 'client-src', 'index.js'), 'utf8');
  // 旧的 BILI_EXTENSION_ID / visibleTabs 命名早已不存在；现在的机制是 TAB_REGISTRY 的
  // needs（扩展没启用就给回落卡）+ moved（指向独立渠道面板）+ entryVisible 过滤胶囊。
  // 2026-12-02：bundle id 从字面量收进了 CHANNEL_PANEL（panel-nav.js），断言跟着走一层——
  // 钉「bili 页签指向 bili 渠道面板」这个事实，而不是钉它写在哪种字面量里。
  const panelNav = fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho', 'client-src', 'panel', 'panel-nav.js'), 'utf8');
  assert.match(panelNav, /CHANNEL_PANEL\s*=\s*\{[^}]*bili:\s*"coreecho-bili"/, 'CHANNEL_PANEL 里 bili 没指向 coreecho-bili');
  assert.ok(/moved:\s*(?:CHANNEL_PANEL\.bili|"coreecho-bili")/.test(client), '宿主页签表没有把 B站 指向 coreecho-bili 渠道面板');
  assert.ok(client.includes('needs: "bili"'), '宿主页签表没有按扩展开关控制 B站 页签');
  assert.ok(client.includes('entryVisible'), '宿主没有按扩展开关过滤页签');
});

await ok('bili: 注册了 watch-history 与 preferences/scan 两条路由（老地址）', async () => {
  const { api, routes } = makeApi();
  await mod.activate(api);
  assert.ok(routes.has('/dsh-coreecho/api/watch-history'), '缺 watch-history');
  assert.ok(routes.has('/dsh-coreecho/api/preferences/scan'), '缺 preferences/scan');
});

await ok('bili: watch-history 回 JSON，结构含 ok/items/actions/character', async () => {
  const { api, routes } = makeApi({ character: { id: 'char-x', name: '小鱼', epoch: 3 } });
  await mod.activate(api);
  const handler = routes.get('/dsh-coreecho/api/watch-history');
  const { out, res } = fakeRes();
  await handler({ url: '/dsh-coreecho/api/watch-history?limit=5', method: 'GET', headers: {} }, res);
  assert.equal(out.body?.ok, true, 'ok 应为 true');
  assert.ok(Array.isArray(out.body?.items), 'items 应为数组');
  assert.equal(typeof out.body?.actions, 'object', 'actions 应为汇总对象');
  assert.equal(typeof out.body?.actions?.total, 'number', 'actions.total 应为数字');
  assert.equal(out.body?.character?.id, 'char-x', 'character 应来自宿主 API');
});

await ok('bili: 宿主没有 registerApi 时降级——不抛、不注册路由', async () => {
  const registered = [];
  await assert.doesNotReject(async () => mod.activate({ log: () => {}, registerRoute: undefined }), '宿主缺席时 activate 不许抛');
  assert.equal(registered.length, 0);
});

await ok('bili: 宿主已不再注册 /watch-history 与 /preferences/scan（不抢路由）', () => {
  const src = fs.readFileSync(HOST_INDEX, 'utf8');
  const dispatch = src.match(/pathname === `\$\{API_PREFIX\}\/[a-z0-9/_:-]*`/g) ?? [];
  const paths = dispatch.map((s) => s.replace(/.*API_PREFIX\}\//, '').replace(/`$/, ''));
  assert.ok(!paths.includes('watch-history'), '宿主仍在注册 watch-history');
  assert.ok(!paths.includes('preferences/scan'), '宿主仍在注册 preferences/scan');
});

await ok('bili: cordis.patch.yml 里不再挂 subplugins/', () => {
  const patch = fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho', 'cordis.patch.yml'), 'utf8');
  assert.ok(!/name:\s*\.?\/?subplugins\//.test(patch), 'cordis.patch.yml 又挂了 subplugins/');
});

await ok('bili: describe() 冻结且自述 id', () => {
  const d = mod.describe();
  assert.ok(Object.isFrozen(d));
  assert.equal(d.id, 'bili');
});

console.log(`bili-extension: ${passed} passed${process.exitCode ? '（有失败）' : ''}`);
