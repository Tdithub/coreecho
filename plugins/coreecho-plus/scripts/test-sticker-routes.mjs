// test-sticker-routes.mjs — 管理端表情库路由（核心提取 P7b）。纯假依赖，不连 SnowLuma。
import assert from 'node:assert/strict';
import { matchesStickerAdminRoute, handleStickerAdminRoute } from '../lib/routes-stickers.js';

let pass = 0; let fail = 0;
async function test(name, fn) { try { await fn(); pass += 1; console.log('✅', name); } catch (e) { fail += 1; console.log('❌', name, e?.message ?? e); } }

function h({ method = 'GET', path = '/api/stickers', query = '', body = {}, syncThrows = false, synced } = {}) {
  const sent = []; const syncCalls = []; const notes = [];
  const entries = [{ id: 's1' }, { id: 's2' }];
  const deps = {
    req: { method }, url: new URL('http://127.0.0.1' + path + (query ? '?' + query : '')),
    sendJson: (b, status = 200) => sent.push({ body: b, status }), readBody: async () => body,
    cfg: { socialV2: { sticker: { maxListCount: 60 } } },
    getStickerEntries: () => entries, getStickerSyncedAt: () => 111, stickerStoreWritable: true,
    syncStickerLibrary: async (force) => { syncCalls.push(force); if (syncThrows) throw new Error('boom'); return synced; },
    formatStickerList: (list, q, count) => ({ total: list.length, q, count }),
    applyStickerNoteV2: (id, patch) => { notes.push([id, patch]); return id === 's1' ? { id, ...patch } : null; },
    setStickerRemarkV2: async (id, remark) => ({ id, remark }),
  };
  return { deps, sent, syncCalls, notes };
}

await test('路由判定按 方法+路径 精确匹配', () => {
  assert.equal(matchesStickerAdminRoute('GET', '/api/stickers'), true);
  assert.equal(matchesStickerAdminRoute('POST', '/api/stickers'), false);
  assert.equal(matchesStickerAdminRoute('POST', '/api/stickers/note'), true);
  assert.equal(matchesStickerAdminRoute('GET', '/api/stickers/sync'), false);
});
await test('GET 不强制同步，count 受 maxListCount 封顶', async () => {
  const x = h({ query: 'count=999&query=%E7%8C%AB' });
  assert.equal(await handleStickerAdminRoute(x.deps), true);
  assert.deepEqual(x.syncCalls, [false]);
  const b = x.sent[0].body;
  assert.equal(b.count, 60); assert.equal(b.q, '猫'); assert.equal(b.total, 2); assert.equal(b.syncedAt, 111); assert.equal(b.fromCache, false); assert.equal(b.writable, true);
});
await test('GET 同步失败 → 500', async () => {
  const x = h({ syncThrows: true }); await handleStickerAdminRoute(x.deps);
  assert.equal(x.sent[0].status, 500); assert.match(x.sent[0].body.error, /获取表情失败：boom/);
});
await test('POST sync 强制同步并回总数', async () => {
  const x = h({ method: 'POST', path: '/api/stickers/sync', synced: { entries: [1, 2, 3], syncedAt: 5 } }); await handleStickerAdminRoute(x.deps);
  assert.deepEqual(x.syncCalls, [true]); assert.deepEqual(x.sent[0].body, { ok: true, total: 3, syncedAt: 5 });
});
await test('POST note：截断与拆分；缺 id 400；找不到 404', async () => {
  const x = h({ method: 'POST', path: '/api/stickers/note', body: { stickerId: 's1', note: 'n'.repeat(300), keywords: 'a，b c', emotionAlt: ['x', 'y', 'z'] } });
  await handleStickerAdminRoute(x.deps);
  const p = x.notes[0][1]; assert.equal(p.note.length, 200); assert.deepEqual(p.keywords, ['a', 'b', 'c']); assert.deepEqual(p.emotionAlt, ['x', 'y']); assert.equal(p.tags, undefined);
  const y = h({ method: 'POST', path: '/api/stickers/note', body: {} }); await handleStickerAdminRoute(y.deps); assert.equal(y.sent[0].status, 400);
  const z = h({ method: 'POST', path: '/api/stickers/note', body: { stickerId: 'nope' } }); await handleStickerAdminRoute(z.deps); assert.equal(z.sent[0].status, 404);
});
await test('POST remark', async () => {
  const x = h({ method: 'POST', path: '/api/stickers/remark', body: { stickerId: 's2', remark: 'hi' } }); await handleStickerAdminRoute(x.deps);
  assert.deepEqual(x.sent[0].body, { ok: true, sticker: { id: 's2', remark: 'hi' } });
  const y = h({ method: 'POST', path: '/api/stickers/remark', body: {} }); await handleStickerAdminRoute(y.deps); assert.equal(y.sent[0].status, 400);
});

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
