// test-qq-route-modules.mjs — QQ 网关 HTTP 路由搬家后的结构契约（核心提取 P7b-2）。
// 行为由 test-audit-bridge / test-audit-regressions / test-token-economy / test-reply-wait 在 VM 里跑真桥接验证；
// 这里只钉住「搬干净 + 契约一致 + 桥接/harness 接线齐全」。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const LIB = path.join(ROOT, 'plugins', 'coreecho-plus', 'lib');
const MODS = {
  'routes-social.js': 'SocialRoutes',
  'routes-socialv2-session.js': 'SocialV2SessionRoutes',
  'routes-socialv2-send.js': 'SocialV2SendRoutes',
  'routes-socialv2-media.js': 'SocialV2MediaRoutes',
  'routes-socialv2-wait.js': 'SocialV2WaitRoutes',
  'routes-socialv2-query.js': 'SocialV2QueryRoutes',
  'routes-send.js': 'SendRoutes',
};
const bridge = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');
const harness = fs.readFileSync(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs'), 'utf8');
let pass = 0; let fail = 0;
async function test(name, fn) { try { await fn(); pass += 1; console.log('✅', name); } catch (e) { fail += 1; console.log('❌', name, e?.message ?? e); } }

for (const [file, base] of Object.entries(MODS)) {
  await test(`${file}：导出 handle${base} 与路由表`, async () => {
    const mod = await import(new URL('file:///' + path.join(LIB, file).replace(/\\/g, '/')).href);
    assert.equal(typeof mod['handle' + base], 'function');
    const routes = mod[base.toUpperCase() + '_ROUTES'];
    assert.ok(Array.isArray(routes) && routes.length > 0);
    assert.ok(routes.every((r) => r.startsWith('/api/')));
  });
  await test(`${file}：不 import 任何东西（依赖全部按调用注入）`, () => {
    const src = fs.readFileSync(path.join(LIB, file), 'utf8');
    assert.ok(!/^import\s/m.test(src));
    assert.ok(/return false;\n\}\n$/.test(src), '没命中必须交回桥接');
  });
  await test(`${file}：桥接 import + 调用、harness 注入`, () => {
    assert.ok(bridge.includes(`import { handle${base} } from '../plugins/coreecho-plus/lib/${file}`));
    assert.ok(bridge.includes(`if (await handle${base}({`));
    assert.ok(harness.includes(`/plugins/coreecho-plus/lib/${file}'`));
  });
}
await test('桥接里不再有 socialV2 / social / send 的路由分支（语音发送留核心）', () => {
  // /api/send/voice 是操作者语音通道，按 m01984「语音功能可以留在核心」留在桥接。
  // 只看路由分支的开头（if (req.method === ... && url.pathname ...）；前置鉴权闸门/白名单里的路径字面量留在桥接是对的。
  const left = [...bridge.matchAll(/if \(req\.method === '[A-Z]+' && \(?url\.pathname === '(\/api\/(?:socialV2|social|send)\b[^']*)'/g)].map((m) => m[1]).filter((p) => p !== '/api/send/voice');
  assert.deepEqual(left, []);
});
await test('桥接里被整体重新赋值的 let 走 bridgeVars 存取器（不按值注入）', () => {
  for (const n of ['currentMode', 'state', 'sessionEpoch', 'stickerEntries', 'slangEntries']) {
    assert.ok(new RegExp(`get ${n}\\(\\) \\{ return ${n}; \\}, set ${n}\\(v\\) \\{ ${n} = v; \\}`).test(bridge), n);
  }
});
console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
