/**
 * 前置感知（§13 Option A）——applyInboxSalience 的单元测试。
 *
 * 为什么要测：selectiveEncoding 的闸门在 core 里读 `input.salience`（0~1），而这个字段
 * 只能由本进程在 ingest **之前**补进 inbox 行。补错了会出两种事故：
 *   ① 该补的没补 → 闸门永远 fail-open（等于没接线，静默）；
 *   ② 不该动的动了 → 行内容被改（丢字段/改正文），摄取静默变少。
 * 所以这里钉的是「补字段时不许动别的」+「算不出来就原样」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { applyInboxSalience, applyInboxPerson } from '../lib/memory-card.js';
import { createBrainlineHost } from '../lib/core-brainline-host.js';

const row = (extra = {}) => JSON.stringify({
  at: '2026-12-05T00:31:58.000Z',
  platform: 'qq',
  kind: 'private',
  sender: '土豆',
  senderId: '2021116102',
  isOwner: true,
  conversationKey: 'private:2021116102',
  private: true,
  text: '不过修你前先吃早餐',
  messageId: '-1532463910',
  ...extra,
});

test('补 salience：只加字段，其它字段一个不动', () => {
  const line = row();
  const out = applyInboxSalience([line], () => 0.42, new Map());
  const before = JSON.parse(line);
  const after = JSON.parse(out[0]);
  assert.equal(after.salience, 0.42);
  for (const k of Object.keys(before)) assert.deepEqual(after[k], before[k], `字段 ${k} 被改了`);
  assert.equal(Object.keys(after).length, Object.keys(before).length + 1);
});

test('算不出来（null）就原样返回：逐字相同，不重排字段', () => {
  const line = row();
  const out = applyInboxSalience([line], () => null, new Map());
  assert.equal(out[0], line);
});

test('provider 抛错也只影响这一条：原样返回，不连累其它行', () => {
  const bad = row({ messageId: 'bad' });
  const good = row({ messageId: 'good' });
  const out = applyInboxSalience([bad, good], (item) => {
    if (item.messageId === 'bad') throw new Error('boom');
    return 0.6;
  }, new Map());
  assert.equal(out[0], bad);
  assert.equal(JSON.parse(out[1]).salience, 0.6);
});

test('已经有 salience 的行不重算（provider 一次都不该被调）', () => {
  const line = row({ salience: 0.9 });
  let calls = 0;
  const out = applyInboxSalience([line], () => { calls += 1; return 0.1; }, new Map());
  assert.equal(calls, 0);
  assert.equal(out[0], line);
});

test('缓存：同一行第二次不再算（省掉每分钟 4000 行的重复感知）', () => {
  const cache = new Map();
  let calls = 0;
  const line = row();
  applyInboxSalience([line], () => { calls += 1; return 0.3; }, cache);
  applyInboxSalience([line], () => { calls += 1; return 0.3; }, cache);
  assert.equal(calls, 1);
});

test('坏 JSON / 空行 / 非字符串：原样透传', () => {
  const lines = ['{不是 json', '', '   ', null, 42];
  const out = applyInboxSalience(lines, () => 0.5, new Map());
  assert.deepEqual(out, lines);
});

test('没注入 provider：整批原样返回（脑线关着 = 零开销）', () => {
  const lines = [row()];
  const out = applyInboxSalience(lines, null, new Map());
  assert.deepEqual(out, lines);
});

test('provider 返回 0 也要落盘（0 是合法信号，不能当假值丢掉）', () => {
  const out = applyInboxSalience([row()], () => 0, new Map());
  assert.equal(JSON.parse(out[0]).salience, 0);
});

test('补 relationTier/likingNet：只加字段，其它不动', () => {
  const line = row();
  const out = applyInboxPerson([line], () => ({ relationTier: 3, likingNet: 0.5 }));
  const before = JSON.parse(line);
  const after = JSON.parse(out[0]);
  assert.equal(after.relationTier, 3);
  assert.equal(after.likingNet, 0.5);
  for (const k of Object.keys(before)) assert.deepEqual(after[k], before[k], `字段 ${k} 被改了`);
});

test('算不出（null）或越界就原样返回', () => {
  const line = row();
  assert.deepEqual(applyInboxPerson([line], () => null), [line]);
  assert.deepEqual(applyInboxPerson([line], () => ({ relationTier: 9, likingNet: 2 })), [line], '越界值丢弃');
});

test('relationTier=0 也要落盘（0=陌生人是合法信号）', () => {
  const out = applyInboxPerson([row()], () => ({ relationTier: 0, likingNet: 0 }));
  const after = JSON.parse(out[0]);
  assert.equal(after.relationTier, 0);
  assert.equal(after.likingNet, 0);
});

test('personOf：主人 isOwner → relationTier 恒 4（不查落盘 points）', () => {
  const host = createBrainlineHost({
    config: () => ({ enabled: true }),
    relationContext: () => 1,   // 非主人 mock 返回 1（落盘 points 分档）
    likingContext: () => 0.3,
    paths: () => ({ brainline: '', }), // 防 personOf 之外不用的文件路径
  });
  const owner = { platform: 'qq', sender: '土豆', senderId: '2021116102', isOwner: true, conversationKey: 'private:2021116102', private: true, text: '早上好' };
  const other = { ...owner, isOwner: false, sender: '别人', senderId: '99999' };
  assert.deepEqual(host.personOf(owner), { relationTier: 4, likingNet: 0.3 }, '主人恒 4');
  assert.deepEqual(host.personOf(other), { relationTier: 1, likingNet: 0.3 }, '非主人走落盘分档');
});
