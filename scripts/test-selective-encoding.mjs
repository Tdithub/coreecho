import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMemoryRecord, createEmptyCard, normalizeMemoryCardConfig, normalizeSelectiveEncoding } from '../core/memory-card.js';

test('normalizeSelectiveEncoding 默认关、theta 兜底', () => {
  assert.deepEqual(normalizeSelectiveEncoding(), { enabled: false, theta: 20 });
  assert.deepEqual(normalizeSelectiveEncoding({ enabled: true, theta: 30 }), { enabled: true, theta: 30 });
  assert.deepEqual(normalizeSelectiveEncoding({ enabled: true, theta: 999 }), { enabled: true, theta: 100 });
});

test('默认关：低 importance 消息照常编码（零行为变化）', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({});
  const r = addMemoryRecord(card, { text: '嗯', source: 'qq-group', isOwner: false, direct: false }, cfg, Date.now());
  assert.equal(r.added, true, '默认关，低信息也记');
  assert.equal(card.records.length, 1);
});

test('开启且 importance < theta：跳过不编码', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 30 } });
  const r = addMemoryRecord(card, { text: '嗯', source: 'qq-group', isOwner: false, direct: false }, cfg, Date.now());
  assert.equal(r.added, false);
  assert.equal(r.skipped, 'low-salience');
  assert.equal(card.records.length, 0, '低显著性消息没有进卡');
});

test('开启但 importance >= theta：照常编码', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 30 } });
  const r = addMemoryRecord(card, { text: '我明天请你吃饭', source: 'qq-private', isOwner: true, direct: true }, cfg, Date.now());
  assert.equal(r.added, true, '主人消息（高 importance）照常记');
  assert.equal(card.records.length, 1);
});
