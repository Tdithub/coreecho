import test from 'node:test';
import assert from 'node:assert/strict';
import { currentMemoryRecords } from '../core/correction-state.js';

function readIds(record) {
  let reads = 0;
  return new Proxy(record, { get(target, key) {
    if (key === 'id') reads += 1;
    if (key === 'reads') return reads;
    return target[key];
  } });
}

test('当前过滤与原语义逐项等价', () => {
  const cases = [
    [],
    [null, undefined, {}],
    [{ correctedAt: 1, corrections: [{ at: 1 }] }],
    [{ id: '', correctedAt: 1 }],
    [{ id: 'same', source: 'correction', corrects: 'same', text: 'self' }],
    [
      { id: 'later', source: 'correction', corrects: 'earlier', text: 'new' },
      { id: 'earlier', text: 'old' },
    ],
  ];
  for (const records of cases) {
    const expected = records.filter((record) => {
      const ids = new Set();
      for (const item of records) {
        if (String(item?.id ?? '').trim() && (Number(item?.correctedAt) > 0 || item?.corrections?.length)) ids.add(String(item.id).trim());
        if (item?.source === 'correction' && String(item?.corrects ?? '').trim()) ids.add(String(item.corrects).trim());
      }
      return !ids.has(String(record?.id ?? '').trim()) && !(Number(record?.correctedAt) > 0) && !record?.corrections?.length;
    });
    assert.deepEqual(currentMemoryRecords(records), expected);
  }
});

test('一次过滤只线性读取每条记录 ID', () => {
  const records = Array.from({ length: 20 }, (_, index) => readIds({ id: `r${index}`, text: 'x' }));
  records.push(readIds({ id: 'old', correctedAt: 1, corrections: [{ at: 1 }] }));
  records.push(readIds({ id: 'new', source: 'correction', corrects: 'old', text: 'fixed' }));
  assert.deepEqual(currentMemoryRecords(records).map((record) => record.id), [...Array.from({ length: 20 }, (_, i) => `r${i}`), 'new']);
  assert.ok(records.every((record) => record.reads <= 3));
});
