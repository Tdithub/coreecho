// test-slang-routes.mjs — /api/slang* 路由模块（核心提取 P7b）。纯假依赖，不写真 config、不起学习会话。
import assert from 'node:assert/strict';
import { matchesSlangRoute, handleSlangRoute } from '../lib/routes-slang.js';
import { SLANG_STATUS } from '../lib/slang-learner.js';

let pass = 0; let fail = 0;
async function test(name, fn) { try { await fn(); pass += 1; console.log('✅', name); } catch (e) { fail += 1; console.log('❌', name, e?.message ?? e); } }

function h({ method = 'GET', path = '/api/slang', query = '', body = {}, entries = [], enabled = true } = {}) {
  const box = { entries: entries.map((e) => ({ ...e })) };
  const sent = []; const logs = []; const queued = []; let saved = 0; let written = null; let invalidated = 0;
  const deps = {
    req: { method }, url: new URL('http://127.0.0.1' + path + (query ? '?' + query : '')),
    sendJson: (b, status = 200) => sent.push({ body: b, status }), readBody: async () => body,
    log: (m) => logs.push(m), cfg: { slang: { enabled, learnerPreset: 'p1' } }, ROOT: 'X:\\fake',
    getSlangEntries: () => box.entries, setSlangEntries: (v) => (box.entries = v),
    slangStoreWritable: true, saveSlangStore: () => { saved += 1; },
    slangWindows: new Map([['group:1', [{}]]]), slangExtractionCooldowns: new Map([['a', 1]]),
    slangSubmitTimes: new Map([['a', [1]]]), slangResearchingIds: new Set(['x']),
    queueSlangTask: (fn) => queued.push(fn), runSlangExtraction: () => {}, runSlangResearch: () => {},
    invalidateSlangLearnerSession: () => { invalidated += 1; },
    readConfigObject: () => ({ slang: { learnerPreset: 'p1' }, other: 1 }), atomicWriteJson: (f, o) => { written = { f, o }; },
  };
  return { deps, box, sent, logs, queued, get saved() { return saved; }, get written() { return written; }, get invalidated() { return invalidated; } };
}
const C = SLANG_STATUS.CANDIDATE, OK = SLANG_STATUS.CONFIRMED, NO = SLANG_STATUS.REJECTED;
const seed = [{ id: 'a', content: '绷', meaning: '忍不住', status: C }, { id: 'b', content: '典', meaning: '', status: C }, { id: 'c', content: '急', meaning: '着急', status: OK }];

await test('前缀判定', () => {
  assert.equal(matchesSlangRoute('/api/slang'), true); assert.equal(matchesSlangRoute('/api/slang/x/confirm'), true);
  assert.equal(matchesSlangRoute('/api/slangs'), false); assert.equal(matchesSlangRoute(null), false);
});
await test('GET 按 status 过滤', async () => {
  const x = h({ query: 'status=' + C, entries: seed }); assert.equal(await handleSlangRoute(x.deps), true);
  assert.equal(x.sent[0].body.entries.length, 2); assert.equal(x.sent[0].body.writable, true);
});
await test('POST 新增：空 400 / 重复 400 / 成功落盘', async () => {
  const a = h({ method: 'POST', body: { content: ' ' } }); await handleSlangRoute(a.deps); assert.equal(a.sent[0].status, 400);
  const b = h({ method: 'POST', body: { content: '绷' }, entries: seed }); await handleSlangRoute(b.deps); assert.equal(b.sent[0].status, 400);
  const c = h({ method: 'POST', body: { content: '新词', meaning: 'm' } }); await handleSlangRoute(c.deps);
  assert.equal(c.sent[0].body.ok, true); assert.equal(c.box.entries.length, 1); assert.equal(c.box.entries[0].status, OK); assert.equal(c.saved, 1);
});
await test('clear 全部：数组被替换且清掉窗口/冷却', async () => {
  const x = h({ method: 'POST', path: '/api/slang/clear', entries: seed }); await handleSlangRoute(x.deps);
  assert.equal(x.box.entries.length, 0); assert.equal(x.sent[0].body.removedCount, 3); assert.equal(x.deps.slangWindows.size, 0); assert.equal(x.deps.slangResearchingIds.size, 0);
});
await test('clear 按状态只删该状态；非法状态 400', async () => {
  const x = h({ method: 'POST', path: '/api/slang/clear', body: { status: C }, entries: seed }); await handleSlangRoute(x.deps);
  assert.deepEqual(x.box.entries.map((e) => e.id), ['c']); assert.equal(x.deps.slangWindows.size, 1);
  const y = h({ method: 'POST', path: '/api/slang/clear', body: { status: 'zzz' } }); await handleSlangRoute(y.deps); assert.equal(y.sent[0].status, 400);
});
await test('batch-delete 按 id；没匹配 404', async () => {
  const x = h({ method: 'POST', path: '/api/slang/batch-delete', body: { ids: ['a', 'c'] }, entries: seed }); await handleSlangRoute(x.deps);
  assert.deepEqual(x.box.entries.map((e) => e.id), ['b']);
  const y = h({ method: 'POST', path: '/api/slang/batch-delete', body: { ids: ['zz'] }, entries: seed }); await handleSlangRoute(y.deps); assert.equal(y.sent[0].status, 404);
});
await test('batch-confirm 跳过缺含义的候选', async () => {
  const x = h({ method: 'POST', path: '/api/slang/batch-confirm', body: { ids: ['a', 'b', 'c', 'q'] }, entries: seed }); await handleSlangRoute(x.deps);
  assert.equal(x.sent[0].body.confirmedCount, 1); assert.equal(x.sent[0].body.skippedCount, 3); assert.equal(x.box.entries[0].status, OK);
});
await test('PATCH 改字段；改成重名 400；不存在 404', async () => {
  const x = h({ method: 'PATCH', path: '/api/slang/a', body: { meaning: '新含义' }, entries: seed }); await handleSlangRoute(x.deps);
  assert.equal(x.box.entries[0].meaning, '新含义');
  const y = h({ method: 'PATCH', path: '/api/slang/a', body: { content: '急' }, entries: seed }); await handleSlangRoute(y.deps); assert.equal(y.sent[0].status, 400);
  const z = h({ method: 'PATCH', path: '/api/slang/nope', entries: seed }); await handleSlangRoute(z.deps); assert.equal(z.sent[0].status, 404);
});
await test('confirm 缺含义 400；reject / DELETE 生效', async () => {
  const a = h({ method: 'POST', path: '/api/slang/b/confirm', entries: seed }); await handleSlangRoute(a.deps); assert.equal(a.sent[0].status, 400);
  const b = h({ method: 'POST', path: '/api/slang/a/reject', entries: seed }); await handleSlangRoute(b.deps); assert.equal(b.box.entries[0].status, NO);
  const c = h({ method: 'DELETE', path: '/api/slang/c', entries: seed }); await handleSlangRoute(c.deps); assert.equal(c.box.entries.length, 2); assert.equal(c.sent[0].body.removed.id, 'c');
});
await test('extract / research：关闭时 400；开启时排队', async () => {
  const a = h({ method: 'POST', path: '/api/slang/extract', enabled: false }); await handleSlangRoute(a.deps); assert.equal(a.sent[0].status, 400);
  const b = h({ method: 'POST', path: '/api/slang/extract' }); await handleSlangRoute(b.deps); assert.equal(b.sent[0].body.key, 'group:1'); assert.equal(b.queued.length, 1);
  const c = h({ method: 'POST', path: '/api/slang/research', entries: seed }); await handleSlangRoute(c.deps); assert.equal(c.sent[0].body.count, 2);
});
await test('config：归一化、写 ROOT/config.json、换 preset 重置学习会话', async () => {
  const x = h({ method: 'POST', path: '/api/slang/config', body: { injectMax: 99, learnerPreset: 'p2', inferenceThresholds: '8,2,2' } });
  await handleSlangRoute(x.deps);
  assert.ok(x.written.f.endsWith('config.json')); assert.equal(x.written.o.other, 1);
  assert.equal(x.written.o.slang.injectMax, 30); assert.deepEqual(x.written.o.slang.inferenceThresholds, [2, 8]); assert.equal(x.invalidated, 1);
});
await test('未认领（方法不对）→ false 交回桥接', async () => {
  const x = h({ method: 'PUT', path: '/api/slang' }); assert.equal(await handleSlangRoute(x.deps), false); assert.equal(x.sent.length, 0);
});

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
