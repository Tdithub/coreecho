// 向量检索短 TTL 缓存 + revision 失效（P3）单测：不依赖 DSH、插件或真实 Embedding 服务。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createVectorRecallCache, finalizeVectorHits, normalizeVectorMemoryConfig, rankVectorMemories,
  scoreVectorHits, vectorIndexRevision,
} from '../src/vector-memory.js';

function fakeIndex(entries, vectors, manifest = {}) {
  return {
    manifest: {
      modelSpace: 'bge-m3@1024-f16-v1', dimension: 4, count: entries.length,
      updatedAt: '2026-11-18T00:00:00.000Z', entries: entries.map((entry, offset) => ({ ...entry, offset })),
      ...manifest,
    },
    vectors,
  };
}

test('配置归一化：recallCache 默认与夹取', () => {
  const d = normalizeVectorMemoryConfig({});
  assert.equal(d.recallCache.enabled, true);
  assert.equal(d.recallCache.ttlMs, 60000);
  assert.equal(d.recallCache.maxEntries, 8);
  const off = normalizeVectorMemoryConfig({ recallCache: { enabled: false } });
  assert.equal(off.recallCache.enabled, false);
  const clamped = normalizeVectorMemoryConfig({ recallCache: { ttlMs: 1, maxEntries: 999 } });
  assert.equal(clamped.recallCache.ttlMs, 1000); // 下限 1000
  assert.equal(clamped.recallCache.maxEntries, 64); // 上限 64
});

test('vectorIndexRevision：坏输入空串，索引字段一变修订号就变', () => {
  assert.equal(vectorIndexRevision(null), '');
  assert.equal(vectorIndexRevision({}), '');
  const index = fakeIndex([], new Float32Array(0));
  const rev1 = vectorIndexRevision(index);
  assert.ok(rev1.length > 0);
  assert.equal(rev1, vectorIndexRevision(index)); // 相同索引稳定
  const rev2 = vectorIndexRevision(fakeIndex([], new Float32Array(0), { updatedAt: '2026-11-19T00:00:00.000Z' }));
  assert.notEqual(rev1, rev2); // updatedAt 变了
  const rev3 = vectorIndexRevision(fakeIndex([], new Float32Array(0), { count: 1 }));
  assert.notEqual(rev1, rev3); // count 变了
});

test('scoreVectorHits：打分排序但不做可见性/去重/topK（可缓存部分）', () => {
  const entries = [
    { id: 'a', text: '同一条消息的内容', title: '', platform: 'qq', scope: 'qq', createdAt: '2026-11-01T10:00:00+08:00', importance: 50 },
    { id: 'b', text: '同一条消息的内容', title: '', platform: 'qq', scope: 'qq', createdAt: '2026-11-01T10:00:00+08:00', importance: 90 },
    { id: 'c', text: '敏感内容不该进检索', title: '', platform: 'qq', scope: 'qq', createdAt: '2026-11-01T10:00:00+08:00', importance: 90, sensitive: true },
  ];
  const index = fakeIndex(entries, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]));
  const hits = scoreVectorHits({ query: '同一条消息', queryVector: [1, 0, 0, 0], index, config: { minScore: 0.1 }, platform: 'qq' });
  assert.equal(hits.length, 2); // 不含 sensitive，含两条同文本（不去重）
  assert.equal(hits[0].id, 'b'); // importance 90 排第一
  assert.ok(hits.every((h) => h.id !== 'c'));
  assert.ok(hits[0].score >= hits[1].score);
});

test('finalizeVectorHits：去重必须在可见性过滤之后（同文本不同可见性不互相顶掉）', () => {
  const entries = [
    { id: 'a', text: '同一条消息的内容', title: '', platform: 'qq', scope: 'qq', createdAt: '2026-11-01T10:00:00+08:00', importance: 50, conversationKey: 'private:1' },
    { id: 'b', text: '同一条消息的内容', title: '', platform: 'qq', scope: 'qq', createdAt: '2026-11-01T10:00:00+08:00', importance: 90, conversationKey: 'private:2' },
  ];
  const index = fakeIndex(entries, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0]));
  const scored = scoreVectorHits({ query: '同一条消息', queryVector: [1, 0, 0, 0], index, config: { minScore: 0.1 }, platform: 'qq' });
  assert.equal(scored[0].id, 'b'); // 可见性之前，高分那条排最前
  // 只对 private:1 可见 → 结果必须是 a，而不是「b 被去重留下又被过滤掉」导致的空
  const finalized = finalizeVectorHits(scored, { entryFilter: (e) => e.conversationKey === 'private:1', topK: 4 });
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].id, 'a');
});

test('finalizeVectorHits：topK 截断 + 去重保留最高分', () => {
  const entries = [
    { id: 'a', text: '第一条内容', importance: 30 },
    { id: 'b', text: '第二条内容', importance: 80 },
    { id: 'c', text: '第三条内容', importance: 70 },
    { id: 'd', text: '第二条内容', importance: 10 }, // 与 b 同文本、更低分
  ];
  const index = fakeIndex(entries, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0.9, 0, 0, 0]));
  const scored = scoreVectorHits({ query: '检索一下', queryVector: [1, 0, 0, 0], index, config: { minScore: 0.1 }, platform: 'qq' });
  const finalized = finalizeVectorHits(scored, { topK: 2 });
  assert.equal(finalized.length, 2);
  assert.ok(finalized.some((h) => h.id === 'b')); // 去重保留 b 而非 d
  assert.ok(!finalized.some((h) => h.id === 'd'));
});

test('rankVectorMemories：等于 scoreVectorHits + finalizeVectorHits 组合（行为不变）', () => {
  const entries = [
    { id: 'a', text: '主人今天加班很累', title: '和主人', platform: 'qq', scope: 'qq', createdAt: '2026-11-01T10:00:00+08:00', importance: 80 },
    { id: 'c', text: '敏感记忆', platform: 'qq', scope: 'qq', createdAt: '2026-11-01T10:00:00+08:00', importance: 90, sensitive: true },
  ];
  const index = fakeIndex(entries, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0]));
  const hits = rankVectorMemories({ query: '今天加班', queryVector: [0.9, 0, 0, 0.1], index, config: { topK: 5, minScore: 0.1 }, platform: 'qq' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'a');
});

test('createVectorRecallCache：命中/修订号失效/超量淘汰/清空', () => {
  const cache = createVectorRecallCache({ ttlMs: 60000, maxEntries: 2 });
  const hitsA = [{ id: 'a' }];
  cache.set('space\u0000你好', 'rev:1', hitsA);
  assert.deepEqual(cache.get('space\u0000你好', 'rev:1'), hitsA); // 命中
  assert.equal(cache.get('space\u0000你好', 'rev:2'), null); // 修订号变了 → 失效
  assert.equal(cache.get('space\u0000别的', 'rev:1'), null); // key 不同 → 未命中
  // 超量淘汰最旧
  cache.set('k1', 'r', [{ id: 1 }]);
  cache.set('k2', 'r', [{ id: 2 }]);
  cache.set('k3', 'r', [{ id: 3 }]);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('k1', 'r'), null); // 最旧的 k1 被淘汰
  assert.deepEqual(cache.get('k3', 'r'), [{ id: 3 }]);
  cache.clear();
  assert.equal(cache.size, 0);
});

test('createVectorRecallCache：ttl 过期即失效', async () => {
  const cache = createVectorRecallCache({ ttlMs: 15, maxEntries: 8 });
  cache.set('k', 'r', [{ id: 1 }]);
  assert.deepEqual(cache.get('k', 'r'), [{ id: 1 }]);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(cache.get('k', 'r'), null); // 已过期
});
