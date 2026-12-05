import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMemoryRecord, createEmptyCard, normalizeMemoryCardConfig, normalizeEncodeModulation } from '../core/memory-card.js';

const NOW = 1700000000000;
// 内部 emo 用短名：Vpos/Vneg/label/I/A/R
const emo = { Vpos: 0.2, Vneg: 0, I: 0.3, A: 0.2, R: 0.2, label: '平静' };

test('normalizeEncodeModulation 默认关', () => {
  assert.deepEqual(normalizeEncodeModulation(), { enabled: false, rRelation: 0.2, rLiking: 0.2, aThreat: 0.3 });
});

test('默认关：编码不调制（零行为变化）', () => {
  const card = createEmptyCard(NOW);
  const cfg = normalizeMemoryCardConfig({});
  addMemoryRecord(card, { text: 'x', emotion: emo, relationTier: 4, likingNet: 1 }, cfg, NOW);
  assert.equal(card.records[0].eRelevance, 0.2, '默认关不加关联');
});

test('开启 + 亲近且好感高 → R 增强（记得牢）', () => {
  const card = createEmptyCard(NOW);
  const cfg = normalizeMemoryCardConfig({ encodeModulation: { enabled: true } });
  addMemoryRecord(card, { text: 'x', emotion: emo, relationTier: 4, likingNet: 1 }, cfg, NOW);
  assert.ok(card.records[0].eRelevance > 0.2, '亲近+好感高 → R 增强');
});

test('开启 + 好感负 → A 增强（抓注意）', () => {
  const card = createEmptyCard(NOW);
  const cfg = normalizeMemoryCardConfig({ encodeModulation: { enabled: true } });
  addMemoryRecord(card, { text: 'x', emotion: emo, relationTier: 0, likingNet: -0.9 }, cfg, NOW);
  assert.ok(card.records[0].eArousal > 0.2, '好感负 → A 增强');
  assert.equal(card.records[0].eRelevance, 0.2, '负好感不加关联');
});

test('边④注入落盘：relationTier/likingNet 存到记录，没注入存 null', () => {
  const card = createEmptyCard(NOW);
  const cfg = normalizeMemoryCardConfig({});
  addMemoryRecord(card, { text: 'x', emotion: emo, relationTier: 3, likingNet: 0.5 }, cfg, NOW);
  assert.equal(card.records[0].relationTier, 3);
  assert.equal(card.records[0].likingNet, 0.5);
  addMemoryRecord(card, { text: 'y', emotion: emo }, cfg, NOW);
  assert.equal(card.records[1].relationTier, null);
  assert.equal(card.records[1].likingNet, null);
});
