import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modulateEmotionByRelation } from '../src/encode-modulation.js';

test('亲近且好感高 → R 增强（记得牢）', () => {
  const out = modulateEmotionByRelation({ emotion: { A: 0.2, I: 0.3, R: 0.2 }, relationTier: 4, likingNet: 0.8 });
  assert.ok(out.R > out.original.R);
  assert.equal(out.A, 0.2, '正好感不加唤醒');
});

test('讨厌/威胁 → A 增强（抓注意）', () => {
  const out = modulateEmotionByRelation({ emotion: { A: 0.1, I: 0.3, R: 0.2 }, relationTier: 0, likingNet: -0.9 });
  assert.ok(out.A > out.original.A);
  assert.equal(out.R, out.original.R, '负好感不加关联');
});

test('陌生人 → 三维基本不变', () => {
  const out = modulateEmotionByRelation({ emotion: { A: 0.2, I: 0.3, R: 0.2 }, relationTier: 0, likingNet: 0 });
  assert.deepEqual([out.A, out.I, out.R], [0.2, 0.3, 0.2]);
});

test('clamp 到 [0,1]', () => {
  const out = modulateEmotionByRelation({ emotion: { A: 0.9, I: 1, R: 0.9 }, relationTier: 4, likingNet: 1 });
  assert.ok(out.R <= 1 && out.A <= 1);
});
