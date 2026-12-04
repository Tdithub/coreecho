import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordsFromInboxLines, recordsFromBiliEntries, tierEntryFilter, normalizeVectorMemoryConfig } from '../core/vector-memory.js';

test('tier 收口：默认空串=不过滤；非法值回退空串', () => {
  assert.equal(normalizeVectorMemoryConfig({}).tier, '');
  assert.equal(normalizeVectorMemoryConfig({ tier: 'vector' }).tier, 'vector');
  assert.equal(normalizeVectorMemoryConfig({ tier: 'bogus' }).tier, '', '非法 tier 回退空串');
});

test('QQ 记录带 tier 透传', () => {
  const recs = recordsFromInboxLines([JSON.stringify({ text: 'hi', at: Date.now(), tier: 'vector' })]);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].tier, 'vector');
});

test('B站 记录带 tier 透传', () => {
  const recs = recordsFromBiliEntries([{ id: 'b1', type: 'video', title: 'x', at: Date.now(), tier: 'vector' }]);
  assert.equal(recs[0].tier, 'vector');
});

test('tierEntryFilter 只留指定层', () => {
  assert.equal(tierEntryFilter(''), null, '空串返回 null=不过滤');
  const f = tierEntryFilter('vector');
  assert.equal(f({ tier: 'vector' }), true);
  assert.equal(f({ tier: 'active' }), false);
  assert.equal(f({ tier: '' }), false);
});
