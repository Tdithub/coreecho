import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignMemoryTier, partitionByTier } from '../src/memory-tier.js';

test('W 驱动归层：活跃 / 向量 / 归档', () => {
  assert.equal(assignMemoryTier({ weight: 3, ageDays: 2 }).tier, 'active');
  assert.equal(assignMemoryTier({ weight: 3, ageDays: 30 }).tier, 'vector', '过了活跃期降向量');
  assert.equal(assignMemoryTier({ weight: 0.1, ageDays: 30 }).tier, 'archive', '低权重归档');
  assert.equal(assignMemoryTier({ weight: 0.1, ageDays: 2 }).tier, 'archive', '低权重即便在窗口内也归档');
});

test('反弹回活跃', () => {
  assert.equal(assignMemoryTier({ weight: 0.1, ageDays: 30, rebound: true }).tier, 'active');
});

test('分区', () => {
  const parts = partitionByTier([
    { weight: 3, ageDays: 1 },
    { weight: 3, ageDays: 40 },
    { weight: 0.1, ageDays: 40 },
  ]);
  assert.equal(parts.active.length, 1);
  assert.equal(parts.vector.length, 1);
  assert.equal(parts.archive.length, 1);
});
