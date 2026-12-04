import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactMemoryCard, createEmptyCard, addMemoryRecord, normalizeMemoryCardConfig } from '../core/memory-card.js';

const NOW = 1700000000000;

test('容量淘汰政策：保护 pinned，先挤低价值旧记录（不拒新）', () => {
  const card = createEmptyCard(NOW);
  const cfg = normalizeMemoryCardConfig({ maxChars: 900 });
  // 保护：置顶
  addMemoryRecord(card, { text: '置顶的重要事', pinned: true, importance: 100 }, cfg, NOW);
  // 一批低价值杂事
  for (let i = 0; i < 25; i += 1) {
    addMemoryRecord(card, { text: `群里杂事${i}`, source: 'qq-group', isOwner: false, direct: false }, cfg, NOW - i * 1000);
  }
  const total = card.records.length;
  assert.equal(total, 26);
  const pinnedId = card.records.find((r) => r.pinned).id;
  const steps = compactMemoryCard(card, cfg, { targetRatio: 0.5, now: NOW });
  assert.ok(steps > 0, '发生了压缩');
  assert.ok(card.records.length < total, '低价值记录被挤掉（挤旧）');
  assert.ok(card.records.some((r) => r.id === pinnedId), '置顶记录存活（保护）');
});

test('容量淘汰：trace 记录被物理移除（其余只降档）', () => {
  const card = createEmptyCard(NOW);
  const cfg = normalizeMemoryCardConfig({ maxChars: 900 });
  for (let i = 0; i < 25; i += 1) {
    addMemoryRecord(card, { text: `杂事${i}`, source: 'qq-group', isOwner: false, direct: false }, cfg, NOW - i * 1000);
  }
  // 把最老（最低优先级）那条标成 trace，压缩时应被物理移除
  const victim = card.records.reduce((a, b) => ((a.createdAt ?? 0) < (b.createdAt ?? 0) ? a : b));
  victim.clarity = 'trace';
  victim.importance = 1;
  const victimText = victim.text;
  compactMemoryCard(card, cfg, { targetRatio: 0.5, now: NOW });
  assert.ok(!card.records.some((r) => r.text === victimText), 'trace 记录被物理移除');
});
