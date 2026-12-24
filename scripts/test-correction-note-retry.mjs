import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyCard, addMemoryRecord, correctMemoryRecord } from '../core/memory-card.js';

const JIA = '第一次说明足够长，用来建立带文本的替代记录';
const BING = '第二次纯说明足够长，用来验证首次衰减与重复不变';
const DING = '第三条全新说明足够长，用来验证历史继续增加';
const X = '带文本的正确说法';

test('纯说明首次衰减，重复不再变化，新说明继续记录', () => {
  const card = createEmptyCard(1);
  const added = addMemoryRecord(card, { text: '旧说法', target: 'owner', source: 'synthetic', sourceId: 't0' }, {}, 1);
  const first = correctMemoryRecord(card, added.record.id, { note: JIA, correctedText: X, now: 2 });
  const bing = correctMemoryRecord(card, added.record.id, { note: BING, correctedText: '', now: 3 });
  assert.equal(bing.afterConfidence, 0.225);
  assert.equal(card.records[0].corrections.length, 2);
  const afterBing = JSON.parse(JSON.stringify(card));
  const repeat = correctMemoryRecord(card, added.record.id, { note: BING, correctedText: '', now: 4 });
  assert.equal(repeat.revisionId, '');
  assert.equal(repeat.reason, 'already-corrected');
  assert.deepEqual(card, afterBing);
  const ding = correctMemoryRecord(card, added.record.id, { note: DING, correctedText: '', now: 5 });
  assert.equal(card.records[0].corrections.length, 3);
  const repeatJia = correctMemoryRecord(card, added.record.id, { note: JIA, correctedText: X, now: 6 });
  assert.equal(repeatJia.revisionId, first.revisionId);
  assert.equal(card.records.length, 2);
});
