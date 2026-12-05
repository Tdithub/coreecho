import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMemoryRecord, createEmptyCard, normalizeMemoryCardConfig, normalizeSelectiveEncoding } from '../core/memory-card.js';

test('normalizeSelectiveEncoding 默认关、theta 兜底（salience 0~1）', () => {
  assert.deepEqual(normalizeSelectiveEncoding(), { enabled: false, theta: 0.3 });
  assert.deepEqual(normalizeSelectiveEncoding({ enabled: true, theta: 0.5 }), { enabled: true, theta: 0.5 });
  assert.deepEqual(normalizeSelectiveEncoding({ enabled: true, theta: 999 }), { enabled: true, theta: 1 });
});

test('默认关：低 salience 消息照常编码（零行为变化）', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({});
  const r = addMemoryRecord(card, { text: '嗯', source: 'qq-group', isOwner: false, direct: false, salience: 0.1 }, cfg, Date.now());
  assert.equal(r.added, true, '默认关，低显著度也记');
  assert.equal(card.records.length, 1);
});

test('开启且 salience < theta：跳过不编码', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 0.5 } });
  const r = addMemoryRecord(card, { text: '嗯', source: 'qq-group', isOwner: false, direct: false, salience: 0.2 }, cfg, Date.now());
  assert.equal(r.added, false);
  assert.equal(r.skipped, 'low-salience');
  assert.equal(card.records.length, 0, '低显著度消息没有进卡');
});

test('开启且 salience >= theta：照常编码', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 0.5 } });
  const r = addMemoryRecord(card, { text: '我明天请你吃饭', source: 'qq-private', isOwner: true, direct: true, salience: 0.8 }, cfg, Date.now());
  assert.equal(r.added, true, '高显著度照常记');
  assert.equal(card.records.length, 1);
});

test('开启但没传 salience：不筛（宁可多记，不拿错量）', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 0.5 } });
  const r = addMemoryRecord(card, { text: '嗯', source: 'qq-group', isOwner: false, direct: false }, cfg, Date.now());
  assert.equal(r.added, true, '没 salience 时 fail-open');
});

test('salience 落盘：传入存值，不传存 null（便于观测）', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({});
  addMemoryRecord(card, { text: 'x', source: 'qq-group', isOwner: false, direct: false, salience: 0.6 }, cfg, Date.now());
  assert.equal(card.records[0].salience, 0.6, '注入的 salience 存到记录');
  addMemoryRecord(card, { text: 'y', source: 'qq-group', isOwner: false, direct: false }, cfg, Date.now());
  assert.equal(card.records[1].salience, null, '没注入存 null');
});
