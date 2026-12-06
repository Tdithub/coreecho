import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMemoryRecord, createEmptyCard, normalizeMemoryCardConfig, normalizeSelectiveEncoding, salienceOfInbox } from '../core/memory-card.js';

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

test('开启但没传 salience：核心自己算，低于 theta 照样挡（2026-12-07 改口径）', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 1 } });
  const r = addMemoryRecord(card, { text: '嗯', source: 'qq-group', isOwner: false, direct: false }, cfg, Date.now());
  assert.equal(r.added, false, '没传 salience 不再等于全放行');
  assert.equal(r.skipped, 'low-salience');
  assert.equal(card.stats.skippedLowSalience, 1, '挡掉要留痕');
});

test('核心自算 salience：无历史时 novelty 满分，重复文本显著度更低', () => {
  const card = createEmptyCard();
  const fresh = salienceOfInbox({ text: '我明天请你吃饭', tags: ['owner'], direct: true, conversationKey: 'private:1' }, card);
  assert.ok(fresh > 0.3 && fresh <= 1, `新消息显著度应在 0.3 以上，实际 ${fresh}`);
  const repeat = salienceOfInbox(
    { text: '我明天请你吃饭', conversationKey: 'private:1' },
    { records: [{ text: '我明天请你吃饭', conversationKey: 'private:1' }] },
  );
  assert.ok(repeat < fresh, '重复文本显著度必须更低');
  assert.equal(salienceOfInbox({ text: '' }, card), null, '空文本没有显著度');
});

test('salience 落盘：注入优先；不注入则记核心自算值', () => {
  const card = createEmptyCard();
  const cfg = normalizeMemoryCardConfig({ selectiveEncoding: { enabled: true, theta: 0 } });
  addMemoryRecord(card, { text: 'x', source: 'qq-group', isOwner: false, direct: false, salience: 0.6 }, cfg, Date.now());
  assert.equal(card.records[0].salience, 0.6, '注入的 salience 优先');
  addMemoryRecord(card, { text: 'y', source: 'qq-group', isOwner: false, direct: false }, cfg, Date.now());
  assert.ok(Number.isFinite(card.records[1].salience), '没注入也记自算值（便于观测）');
});

test('inbox 行要带 salience：桥接算出的显著度不落盘，选择性编码就等于没有输入', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { appendMemoryInboxEvent } = await import('../core/memory-card.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-salience-'));
  const paths = { dir, inbox: path.join(dir, 'memory-inbox.jsonl') };
  try {
    appendMemoryInboxEvent(paths, {
      at: Date.now(), kind: 'group', sender: 'a', text: '今天好热', salience: 0.42, relationTier: 'close',
    });
    appendMemoryInboxEvent(paths, { at: Date.now(), kind: 'group', sender: 'a', text: '没算的' });
    const lines = fs.readFileSync(paths.inbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].salience, 0.42, '传了 salience 就落盘');
    assert.equal(lines[0].relationTier, 'close', '关系档位一起落盘');
    assert.equal('salience' in lines[1], false, '没传就不写这个键（保持老行为）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
