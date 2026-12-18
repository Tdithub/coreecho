// test-injection-observe.mjs — 注入可观测日志 + 待审隔离区（P2）。
//
// 守两件事：
//   1. memory-injection-log.jsonl 真的会写、写的是「哪条记忆进了哪个注入块」、
//      enabled=false 时零开销、超上限会裁尾；
//   2. 待审隔离区：矛盾/低置信的记忆默认不进注入（full 完整卡仍保留给管理员看）、
//      规则幂等、关掉时一个字段都不碰。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import {
  addMemoryRecord,
  appendInjectionLog,
  createEmptyCard,
  loadMemoryCard,
  maintainMemoryCard,
  normalizeInjectionLog,
  normalizeMemoryCardConfig,
  normalizeQuarantine,
  refreshQuarantine,
  renderMemoryCard,
  resolveMemoryCardPaths,
  saveMemoryCardOutputs,
  shouldQuarantine,
} from '../src/memory-card.js';

const temps = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'injection-observe-test-'));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响结论 */ }
  }
});

const NOW = Date.parse('2026-11-18T12:00:00+08:00');

function pathsFor(dir) {
  return resolveMemoryCardPaths(path.join(dir, 'memory'));
}

/** 造一张带一条记录的空卡。记录走 addMemoryRecord（字段和线上完全一致），再手动盖 overrides。 */
function cardWith(text, inputExtra = {}, overrides = {}) {
  const card = createEmptyCard(NOW);
  const res = addMemoryRecord(card, {
    source: 'qq-private',
    sourceId: `test:${text}`,
    text,
    speaker: '土豆',
    createdAt: NOW,
    lastSeenAt: NOW,
    ...inputExtra,
  }, {}, NOW);
  const record = res.record;
  for (const [k, v] of Object.entries(overrides)) record[k] = v;
  return { card, record };
}

const QUAR = { enabled: true, minImportance: 20, conflictReviewStage: 2 };

// ── 配置收口 ─────────────────────────────────────────────────────────────
test('injectionLog / quarantine 默认与归一化', () => {
  assert.deepEqual(normalizeInjectionLog({}), { enabled: true, maxBytes: 8 * 1024 * 1024 });
  assert.equal(normalizeInjectionLog({ enabled: false }).enabled, false);
  assert.equal(normalizeInjectionLog({ maxBytes: 100 }).maxBytes, 100);
  assert.equal(normalizeInjectionLog({ maxBytes: -5 }).maxBytes, 8 * 1024 * 1024); // 负数回落默认

  assert.deepEqual(normalizeQuarantine({}), { enabled: false, minImportance: 20, conflictReviewStage: 2 });
  assert.equal(normalizeQuarantine({ enabled: true }).enabled, true);
  assert.equal(normalizeQuarantine({ enabled: true, minImportance: 5 }).minImportance, 5);
  assert.equal(normalizeQuarantine({ enabled: true, conflictReviewStage: 99 }).conflictReviewStage, 5); // 夹到 5

  // 白名单：不写进 normalizeMemoryCardConfig 会被吞成默认
  const cfg = normalizeMemoryCardConfig({ injectionLog: { enabled: false }, quarantine: QUAR });
  assert.equal(cfg.injectionLog.enabled, false);
  assert.equal(cfg.quarantine.enabled, true);
  assert.equal(cfg.quarantine.minImportance, 20);
  const dflt = normalizeMemoryCardConfig({});
  assert.equal(dflt.injectionLog.enabled, true);
  assert.equal(dflt.quarantine.enabled, false);
});

// ── 待审规则（纯函数）───────────────────────────────────────────────────
test('shouldQuarantine：关掉一律放行；矛盾/低置信/豁免', () => {
  const conflict = { kind: 'conflict', reviewStage: 0, recallCount: 0, importance: 20, tags: [], pinned: false, clarity: 'clear' };
  const weak = { kind: 'event', reviewStage: 0, recallCount: 0, importance: 10, tags: [], pinned: false, clarity: 'clear' };

  // 关掉 = 零行为变化
  assert.deepEqual(shouldQuarantine(conflict, {}), { quarantine: false, reason: '' });
  assert.deepEqual(shouldQuarantine(weak, {}), { quarantine: false, reason: '' });

  // 矛盾待巩固
  assert.deepEqual(shouldQuarantine(conflict, { quarantine: QUAR }), { quarantine: true, reason: 'conflict-pending' });
  // 巩固到门槛就放回
  assert.deepEqual(shouldQuarantine({ ...conflict, reviewStage: 2 }, { quarantine: QUAR }), { quarantine: false, reason: '' });

  // 低置信：和主人无关 + 重要度低 + 没被召回 + 没巩固
  assert.deepEqual(shouldQuarantine(weak, { quarantine: QUAR }), { quarantine: true, reason: 'low-confidence' });
  // 主人相关 / 重要度够 / 被召回过 / 巩固过，都放行
  assert.deepEqual(shouldQuarantine({ ...weak, tags: ['owner'] }, { quarantine: QUAR }), { quarantine: false, reason: '' });
  assert.deepEqual(shouldQuarantine({ ...weak, importance: 21 }, { quarantine: QUAR }), { quarantine: false, reason: '' });
  assert.deepEqual(shouldQuarantine({ ...weak, recallCount: 1 }, { quarantine: QUAR }), { quarantine: false, reason: '' });
  // pinned / forgotten 永不隔离
  assert.deepEqual(shouldQuarantine({ ...weak, pinned: true }, { quarantine: QUAR }), { quarantine: false, reason: '' });
  assert.deepEqual(shouldQuarantine({ ...weak, clarity: 'forgotten' }, { quarantine: QUAR }), { quarantine: false, reason: '' });
});

// ── refreshQuarantine 幂等 + 关掉不碰 ─────────────────────────────────────
test('refreshQuarantine：盖戳、清除、幂等、关掉完全不碰', () => {
  const { card, record } = cardWith('一条待审矛盾记忆', {}, { kind: 'conflict', reviewStage: 0, importance: 50, recallCount: 0, tags: [] });

  // 关掉：一个字段都不碰
  const off = refreshQuarantine(card, {}, NOW);
  assert.deepEqual(off, { changed: 0, scanned: 0, quarantined: 0 });
  assert.equal(record.quarantined, false);
  assert.equal(record.quarantineReason, '');

  // 打开：第一次盖戳
  const first = refreshQuarantine(card, { quarantine: QUAR }, NOW);
  assert.equal(first.quarantined, 1);
  assert.equal(record.quarantined, true);
  assert.equal(record.quarantineReason, 'conflict-pending');
  assert.ok(record.quarantinedAt);

  // 幂等：第二次不变
  const second = refreshQuarantine(card, { quarantine: QUAR }, NOW);
  assert.equal(second.changed, 0);
  assert.equal(second.quarantined, 1);

  // 巩固后自动放回（清除隔离标记）
  record.reviewStage = 2;
  const third = refreshQuarantine(card, { quarantine: QUAR }, NOW);
  assert.equal(record.quarantined, false);
  assert.equal(record.quarantineReason, '');
  assert.equal(third.quarantined, 0);
});

// ── 隔离字段穿过 save/load 往返（白名单不丢）────────────────────────────
test('隔离字段穿过 save/load 往返（白名单不丢）', () => {
  const dir = tempDir();
  const paths = pathsFor(dir);
  const { card, record } = cardWith('一条待审记忆');
  record.quarantined = true;
  record.quarantineReason = 'conflict-pending';
  record.quarantinedAt = new Date(NOW).toISOString();
  saveMemoryCardOutputs(paths, card, {}, NOW);
  const loaded = loadMemoryCard(paths);
  const got = loaded.records.find((r) => r.id === record.id);
  assert.ok(got, '记录应该还在');
  assert.equal(got.quarantined, true);
  assert.equal(got.quarantineReason, 'conflict-pending');
  assert.equal(got.quarantinedAt, new Date(NOW).toISOString());
});

// ── 隔离记录不进注入、完整卡保留 ────────────────────────────────────────
test('quarantined 记录：注入版排除、完整卡保留', () => {
  const { card, record } = cardWith('正常的事');
  const { record: quarantined } = cardWith('一条待审的矛盾记忆', {}, { quarantined: true, quarantineReason: 'conflict-pending' });
  card.records.push(quarantined);

  const prompt = renderMemoryCard(card, { platform: 'qq', maxChars: 2000, now: NOW });
  assert.ok(prompt.includes('正常的事'), '正常记忆应进注入');
  assert.ok(!prompt.includes('一条待审的矛盾记忆'), '隔离记忆不得进注入');

  const full = renderMemoryCard(card, { full: true, now: NOW });
  assert.ok(full.includes('一条待审的矛盾记忆'), '完整卡保留给管理员看');
});

// ── renderMemoryCard 的 report 收集 ──────────────────────────────────────
test('renderMemoryCard report：surfacedIds / chars / held', () => {
  const { card, record } = cardWith('正常的事');
  const report = {};
  const out = renderMemoryCard(card, { platform: 'qq', maxChars: 2000, now: NOW, report });
  assert.equal(report.chars, out.length);
  assert.ok(report.surfacedIds.includes(record.id));
  assert.equal(report.held, 0);
  assert.ok(Array.isArray(report.layeredIds));
  assert.ok(Array.isArray(report.privateGroupIds));
  // [localpatch:private-group-why] 没填 privateGroupIds 时，0 必须带原因，不能只写个数。
  if (report.privateGroupIds.length === 0) assert.equal(report.privateGroupWhy, 'unconfigured');

  // 有隔离记录时 held 计数
  const { card: card2 } = cardWith('第二条');
  const { record: q } = cardWith('待审', {}, { quarantined: true, quarantineReason: 'low-confidence' });
  card2.records.push(q);
  const report2 = {};
  renderMemoryCard(card2, { platform: 'qq', maxChars: 2000, now: NOW, report: report2 });
  assert.equal(report2.held, 1);
});

// ── appendInjectionLog ───────────────────────────────────────────────────
test('appendInjectionLog：写 / 关掉不写 / 超上限裁尾', () => {
  const dir = tempDir();
  const paths = pathsFor(dir);

  // 关掉：不写、返回 false
  assert.equal(appendInjectionLog(paths, { at: 'x' }, { injectionLog: { enabled: false } }), false);
  assert.equal(fs.existsSync(paths.injectionLog), false);

  // 打开：写一行
  assert.equal(appendInjectionLog(paths, { at: 'a' }, {}), true);
  const first = fs.readFileSync(paths.injectionLog, 'utf8').trim().split('\n');
  assert.equal(first.length, 1);
  assert.equal(JSON.parse(first[0]).at, 'a');

  // 超上限裁尾（保留最近一半，但至少 100 行）
  for (let i = 0; i < 250; i += 1) appendInjectionLog(paths, { at: `b${i}` }, { injectionLog: { maxBytes: 1 } });
  const after = fs.readFileSync(paths.injectionLog, 'utf8').trim().split('\n');
  assert.ok(after.length < 251, '应该裁掉最旧的一部分');
  assert.ok(after.length >= 100, '至少保留 100 行');
  assert.equal(JSON.parse(after[after.length - 1]).at, 'b249', '最新的一行在最后');
  assert.ok(after.every((l) => JSON.parse(l).at !== 'a'), '最旧的一行被裁掉');
});

// ── saveMemoryCardOutputs 写注入日志 + maintainMemoryCard 接线 ────────────
test('saveMemoryCardOutputs 写注入日志（qq/bili/会话各一行）+ maintainMemoryCard 返回 quarantine', () => {
  const dir = tempDir();
  const paths = pathsFor(dir);
  const { card } = cardWith('一条带会话的记忆', { conversationKey: 'private:2021116102', senderId: '2021116102' });
  saveMemoryCardOutputs(paths, card, {}, NOW);

  assert.ok(fs.existsSync(paths.injectionLog), '注入日志应该生成');
  const lines = fs.readFileSync(paths.injectionLog, 'utf8').trim().split('\n');
  assert.ok(lines.length >= 3, '至少 qq/bili/private 三行');
  const parsed = lines.map((l) => JSON.parse(l));
  const keys = parsed.map((e) => e.key);
  assert.ok(keys.includes(''), '全局 qq 行');
  assert.ok(keys.includes('private:2021116102'), '会话行');
  const byPlat = parsed.map((e) => e.platform);
  assert.ok(byPlat.includes('qq') && byPlat.includes('bili'), 'qq 和 bili 都记');
  // 每行都有 ids 数组与计数
  for (const e of parsed) {
    assert.ok(Array.isArray(e.ids));
    assert.ok(e.ids.length >= e.surfaced, 'surfaced 是 ids 的子集');
    assert.ok(Number.isInteger(e.held) && Number.isInteger(e.chars));
  }

  // maintainMemoryCard：打开隔离后返回 quarantine 计数 + 低置信记录被隔离
  const dir2 = tempDir();
  const paths2 = pathsFor(dir2);
  const { card: card2 } = cardWith('一条低置信记忆', {}, { importance: 5, reviewStage: 0, recallCount: 0, tags: [] });
  saveMemoryCardOutputs(paths2, card2, {}, NOW);
  const out = maintainMemoryCard({ paths: paths2, config: { quarantine: QUAR }, inboxLines: [], biliEntries: [], now: NOW });
  assert.ok(out.quarantine >= 0, '返回 quarantine 计数');
  const reloaded = loadMemoryCard(paths2);
  assert.ok(reloaded.records.some((r) => r.quarantined === true && r.quarantineReason === 'low-confidence'), '低置信记录被隔离');
});
