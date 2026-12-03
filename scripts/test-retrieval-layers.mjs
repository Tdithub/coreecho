import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeRetrievalLayers } from '../src/retrieval-layers.js';

test('稳定锚恒定：先占预算，不因近期被挤掉', () => {
  const out = composeRetrievalLayers({
    stable: ['人格', '场景', '人物', '图式'],
    recent: ['最近1', '最近2'],
    budget: { stableMaxChars: 100, recentMaxChars: 100, totalMaxChars: 200 },
  });
  assert.equal(out.stableBlock, '人格\n\n场景\n\n人物\n\n图式');
  assert.ok(out.recentChars > 0);
  assert.match(out.combined, /^人格/);
});

test('近期超预算被截断，稳定层不受影响', () => {
  const long = 'x'.repeat(500);
  const out = composeRetrievalLayers({
    stable: ['稳定锚'],
    recent: [long, '第二条'],
    budget: { stableMaxChars: 100, recentMaxChars: 60, totalMaxChars: 200 },
  });
  assert.equal(out.stableBlock, '稳定锚');
  assert.ok(out.recentChars <= 60 + 2);
});

test('预算为 0 时近期为空', () => {
  const out = composeRetrievalLayers({ stable: ['稳定'], recent: ['近期'], budget: { stableMaxChars: 10, recentMaxChars: 0 } });
  assert.equal(out.recentBlock, '');
});
