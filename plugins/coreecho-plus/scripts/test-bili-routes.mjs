// test-bili-routes.mjs — /api/bili/* 路由模块（核心提取 P7b）。纯假依赖，不连网、不发消息。
import assert from 'node:assert/strict';
import { matchesBiliRoute, handleBiliRoute } from '../lib/routes-bili.js';

let pass = 0; let fail = 0;
async function test(name, fn) { try { await fn(); pass += 1; console.log('✅', name); } catch (e) { fail += 1; console.log('❌', name, e?.message ?? e); } }

function harness({ method = 'GET', path = '/api/bili/status', query = '', dyn = true, share = true } = {}) {
  const sent = [];
  const calls = [];
  const deps = {
    req: { method },
    url: new URL('http://127.0.0.1' + path + (query ? '?' + query : '')),
    sendJson: (body, status = 200) => sent.push({ body, status }),
    cfg: { biliBridge: { enabled: true, dynamics: { groups: [1] }, share: { groups: [2] } }, allow: { groups: [1, 2] } },
    biliMemory: {
      status: () => ({ m: 1 }),
      briefBlock: () => 'abc',
      recallBlock: (t) => 'R:' + t,
      refresh: async (o) => { calls.push(['refresh', o]); return { ok: true, n: 3 }; },
    },
    biliDynamics: dyn ? { status: () => ({ d: 1 }), pollOnce: async () => { calls.push(['poll']); return { ok: true }; } } : null,
    biliShare: share ? { status: () => ({ s: 1 }), fireNow: async () => { calls.push(['fire']); return { ok: false, why: 'x' }; } } : null,
    currentRoleHint: () => 'hint',
  };
  return { deps, sent, calls };
}

await test('前缀判定', () => {
  assert.equal(matchesBiliRoute('/api/bili/status'), true);
  assert.equal(matchesBiliRoute('/api/bili'), false);
  assert.equal(matchesBiliRoute('/api/bilix/status'), false);
  assert.equal(matchesBiliRoute(undefined), false);
});
await test('GET status 汇总三路状态与群', async () => {
  const h = harness();
  assert.equal(await handleBiliRoute(h.deps), true);
  assert.deepEqual(h.sent[0].body, { enabled: true, memory: { m: 1 }, dynamics: { d: 1 }, share: { s: 1 }, groups: { allow: [1, 2], dynamics: [1], share: [2] } });
});
await test('status：动态/分享未启用时回 enabled:false', async () => {
  const h = harness({ dyn: false, share: false });
  await handleBiliRoute(h.deps);
  assert.deepEqual(h.sent[0].body.dynamics, { enabled: false });
  assert.deepEqual(h.sent[0].body.share, { enabled: false });
});
await test('prompt-preview 截 500 字并带 roleHint', async () => {
  const h = harness({ path: '/api/bili/prompt-preview', query: 'text=' + 'a'.repeat(600) });
  await handleBiliRoute(h.deps);
  const b = h.sent[0].body;
  assert.equal(b.text.length, 500); assert.equal(b.briefChars, 3); assert.equal(b.roleHint, 'hint'); assert.equal(b.recall, 'R:' + 'a'.repeat(500));
});
await test('memory/refresh 强制刷新', async () => {
  const h = harness({ method: 'POST', path: '/api/bili/memory/refresh' });
  await handleBiliRoute(h.deps);
  assert.deepEqual(h.calls, [['refresh', { force: true }]]);
  assert.deepEqual(h.sent[0].body, { ok: true, stats: { ok: true, n: 3 } });
});
await test('share-now 结果 ok:false 原样透出', async () => {
  const h = harness({ method: 'POST', path: '/api/bili/share-now' });
  await handleBiliRoute(h.deps);
  assert.equal(h.sent[0].body.ok, false); assert.equal(h.sent[0].status, 200);
});
await test('share-now 未启用 → 400 且不调用', async () => {
  const h = harness({ method: 'POST', path: '/api/bili/share-now', share: false });
  await handleBiliRoute(h.deps);
  assert.equal(h.sent[0].status, 400); assert.equal(h.calls.length, 0);
});
await test('dynamics/poll 未启用 → 400；启用 → 调 pollOnce', async () => {
  const a = harness({ method: 'POST', path: '/api/bili/dynamics/poll', dyn: false });
  await handleBiliRoute(a.deps); assert.equal(a.sent[0].status, 400);
  const b = harness({ method: 'POST', path: '/api/bili/dynamics/poll' });
  await handleBiliRoute(b.deps); assert.deepEqual(b.calls, [['poll']]); assert.equal(b.sent[0].body.ok, true);
});
await test('未知子路径 / 方法不对 → 不回应，交回桥接', async () => {
  for (const [method, path] of [['GET', '/api/bili/nope'], ['POST', '/api/bili/status'], ['GET', '/api/bili/share-now']]) {
    const h = harness({ method, path });
    assert.equal(await handleBiliRoute(h.deps), false); assert.equal(h.sent.length, 0);
  }
});

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
