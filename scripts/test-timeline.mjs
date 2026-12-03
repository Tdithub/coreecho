import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkTimeChain, linkCausal, walkChain, predict, primacyBoost, recencyBoost } from '../core/timeline.js';

const recs = [
  { id: 'a', createdAt: 3, text: '开始' },
  { id: 'b', createdAt: 1, text: '最早' },
  { id: 'c', createdAt: 2, text: '中间' },
];

test('时间链：按 createdAt 排序并挂 prevId/nextId', () => {
  const linked = linkTimeChain(recs);
  assert.deepEqual(linked.map((r) => r.id), ['b', 'c', 'a'], '按时间升序');
  assert.equal(linked[0].prevId, null);
  assert.equal(linked[0].nextId, 'c');
  assert.equal(linked[2].nextId, null);
  assert.deepEqual(recs, recs, '不改入参');
});

test('因果链：按因果对挂 causedByIds / causalNextIds', () => {
  const linked = linkCausal(recs, [{ causeId: 'a', effectId: 'b' }, { causeId: 'b', effectId: 'c' }]);
  const byId = Object.fromEntries(linked.map((r) => [r.id, r]));
  assert.deepEqual(byId.a.causalNextIds, ['b']);
  assert.deepEqual(byId.b.causedByIds, ['a']);
  assert.deepEqual(byId.b.causalNextIds, ['c']);
  assert.deepEqual(byId.c.causedByIds, ['b']);
});

test('走链：因果优先，否则走时间链', () => {
  const base = linkTimeChain(recs); // b->c->a
  const linked = linkCausal(base, [{ causeId: 'b', effectId: 'a' }]);
  const byId = Object.fromEntries(linked.map((r) => [r.id, r]));
  assert.deepEqual(walkChain(linked, 'b', { steps: 2 }).map((r) => r.id), ['a'], '因果优先跳过 c');
  assert.deepEqual(walkChain(base, 'b', { steps: 2 }).map((r) => r.id), ['c', 'a'], '无因果走时间链');
});

test('预测：找最相关锚点，沿链推演', () => {
  const sim = (cue, text) => (cue === text ? 1 : 0);
  const linked = linkTimeChain(recs);
  const out = predict('最早', linked, { similarity: sim, steps: 2 });
  assert.equal(out.status, 'ok');
  assert.equal(out.anchor.id, 'b');
  assert.deepEqual(out.expected.map((r) => r.id), ['c', 'a']);
});

test('首因/近因', () => {
  const boosted = primacyBoost(recs, { k: 1, boost: 0.5 });
  assert.equal(boosted[0].id, 'b');
  assert.equal(boosted[0].weight, 0.5);
  assert.equal(recencyBoost(0), 0.15);
  assert.ok(recencyBoost(7 * 24 * 3600 * 1000) < 0.06, '7 天后近因偏置显著下降');
});
