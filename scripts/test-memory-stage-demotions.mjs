// 掉层提示的功能断言（不是「源码里有这行」）。
// 为什么单独一个文件：diffStageDemotions 的口径是「只收往下掉、没掉进长期层、≤8 条、每条 ≤40 字」，
// 而 counts 必须走完**全部**记录——用 break 提前结束会悄悄把计数截断（2026-12-07 自查抓到的）。
import assert from 'node:assert/strict';
import { diffStageDemotions, stageCountsOf } from '../plugins/coreecho/lib/memory-card.js';

const rec = (id, stage, gist = `记事 ${id}`, weight = 1) => ({ id, stage, gist, weight });
const card = (...records) => ({ records });

// 1) 晋升（→ long）不是提示对象，但要算进 counts
{
  const before = card(rec('a', 'staging'));
  const after = card(rec('a', 'long', '升上去了'));
  const { notices, counts } = diffStageDemotions(before, after);
  assert.equal(notices.length, 0, '晋升不该出现在掉层提示里');
  assert.equal(counts.long, 1);
  assert.equal(counts.staging, 0);
}

// 2) 掉层要提示，gist 按 maxChars 截断
{
  const longGist = '这是一条很长很长的记忆摘要用来测试截断行为到底行不行呢';
  const before = card(rec('b', 'long', longGist));
  const after = card({ ...rec('b', 'staging', longGist), weight: 0.4 });
  const { notices, counts } = diffStageDemotions(before, after, { maxChars: 10 });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].from, 'long');
  assert.equal(notices[0].to, 'staging');
  assert.equal(notices[0].gist.length, 10, 'gist 必须按 maxChars 截断');
  assert.equal(notices[0].weight, 0.4);
  assert.equal(counts.staging, 1);
}

// 3) 新记录（维护前不存在）不算掉层
{
  const before = card();
  const after = card(rec('c', 'staging'));
  assert.equal(diffStageDemotions(before, after).notices.length, 0);
}

// 4) maxItems 截断提示，但 counts 必须统计全部记录（这里钉住「别用 break」）
{
  const before = card(...Array.from({ length: 12 }, (_, i) => rec(`d${i}`, 'long')));
  const after = card(...Array.from({ length: 12 }, (_, i) => rec(`d${i}`, 'quantum')));
  const { notices, counts } = diffStageDemotions(before, after, { maxItems: 3 });
  assert.equal(notices.length, 3, '提示条数受 maxItems 限制');
  assert.equal(counts.quantum, 12, 'counts 不能被 maxItems 截断');
  assert.equal(counts.long, 0);
}

// 5) 没有变化 → 空提示
{
  const same = card(rec('e', 'archive'));
  assert.equal(diffStageDemotions(same, same).notices.length, 0);
}

// 6) stageCountsOf 与 diffStageDemotions 的 counts 同口径；空卡/脏数据不炸
{
  const mixed = card(rec('f', 'long'), rec('g', 'staging'), rec('h', 'quantum'), rec('i', 'archive'));
  assert.deepEqual(stageCountsOf(mixed), { staging: 1, long: 1, quantum: 1, archive: 1 });
  assert.deepEqual(stageCountsOf(undefined), { staging: 0, long: 0, quantum: 0, archive: 0 });
  assert.deepEqual(stageCountsOf({ records: [null, {}, { id: 'x' }] }).staging, 3, '缺 stage 且低权重一律按 staging 兜底（null/{} 也算一条）');
}

console.log('✅ test-memory-stage-demotions 全过（6 组）');
