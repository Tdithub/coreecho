import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert';
import {
  archiveDecayedToFull, recallFullMemory, resolveMemoryCardPaths, createEmptyCard,
  addMemoryRecord, refreshForgetting, normalizeMemoryCardConfig, maintainMemoryCard,
  saveMemoryCardOutputs, loadMemoryCard,
} from '../src/memory-card.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forget-v2-'));
const paths = resolveMemoryCardPaths(tmp);
const NOW = Date.now();
const DAY = 86400000;
const cfg = normalizeMemoryCardConfig({
  maxRecords: 2000,
  forgetting: { enabled: true, lambda0: 0.02, shadow: false, maxSteps: 365 },
});

// ── 1. 首跑 catch-up：沉睡 162 天的旧记忆一启用就落位（不是从今天才开始衰）
let card = createEmptyCard(NOW);
addMemoryRecord(card, { text: '六月聊过的旧事', createdAt: NOW - 162 * DAY, lastSeenAt: NOW - 162 * DAY, source: 'qq-group', groupId: '643229328', importance: 40 }, cfg, NOW - 162 * DAY);
addMemoryRecord(card, { text: '昨天刚聊的事', createdAt: NOW - 1 * DAY, lastSeenAt: NOW - 1 * DAY, source: 'qq-group', groupId: '643229328', importance: 40 }, cfg, NOW - 1 * DAY);
addMemoryRecord(card, { text: '小回音是她的名字', createdAt: NOW - 162 * DAY, lastSeenAt: NOW - 162 * DAY, importance: 100, pinned: true }, cfg, NOW - 162 * DAY);
const r1 = refreshForgetting(card, cfg, NOW);
const old = card.records.find((x) => x.text.includes('六月'));
const fresh = card.records.find((x) => x.text.includes('昨天'));
const pin = card.records.find((x) => x.pinned);
assert.ok(old.weight < 0.1, `162 天旧记忆应大幅衰减，实得 ${old.weight}`);
assert.strictEqual(old.forgetState, 'forgotten', `162 天旧记忆应判 forgotten，实得 ${old.forgetState}`);
assert.ok(fresh.weight > 0.9, `昨天的事不该大幅衰减，实得 ${fresh.weight}`);
assert.notStrictEqual(fresh.forgetState, 'forgotten', '昨天的事不能判 forgotten');
assert.strictEqual(pin.forgetState, 'active', 'pinned 恒 active');
assert.ok(pin.weight >= 0.2, `pinned 有地板，实得 ${pin.weight}`);
console.log(`1. 首跑 catch-up: 旧=${old.weight}(${old.forgetState}) 新=${fresh.weight}(${fresh.forgetState}) pinned=${pin.weight}(${pin.forgetState}) ✓  [decayed=${r1.decayed} fading=${r1.fading} forgotten=${r1.forgotten}]`);

// ── 2. 同日重跑幂等（lastForgetDate 短路）
const again = refreshForgetting(card, cfg, NOW + 60000);
assert.strictEqual(again.changed, 0, '同日重跑不应有变化');
console.log('2. 同日重跑幂等 ✓');

// ── 3. 停机 10 天后补 10 步（不是 1 步）
const before = fresh.weight;
const t10 = NOW + 10 * DAY;
refreshForgetting(card, cfg, t10);
const fresh10 = card.records.find((x) => x.text.includes('昨天'));
const expected = Math.round(before * Math.pow(1 - 0.02, 10) * 1000) / 1000;
assert.ok(Math.abs(fresh10.weight - expected) < 0.002, `停 10 天应补 10 步：期望≈${expected} 实得 ${fresh10.weight}`);
console.log(`3. 停机 10 天补 10 步: ${before} → ${fresh10.weight}（期望≈${expected}）✓`);

// ── 4. 归档 + recallFullMemory（bridge 归档兜底走的就是它）
const moved = archiveDecayedToFull(paths, card, {}, t10);
assert.ok(moved >= 3, `archiveDecayedToFull 应归档 ≥3 条，实得 ${moved}`);
const hits = recallFullMemory(paths, '六月聊过的旧事', { limit: 5 });
assert.ok(hits.length >= 1, `recallFullMemory 应捞回旧记忆，实得 ${hits.length}`);
assert.ok(String(hits[0].text).includes('六月'), '首条应命中关键词');
const monthFile = path.join(paths.fullDir, `memory-card-full-${new Date(t10).getFullYear()}-${String(new Date(t10).getMonth() + 1).padStart(2, '0')}.jsonl`);
assert.ok(fs.existsSync(monthFile), `月分档文件应存在: ${monthFile}`);
console.log(`4. 归档 ${moved} 条 → 月分档 ${path.basename(monthFile)} → recallFullMemory 命中 ${hits.length} 条 ✓`);

// ── 5. maintainMemoryCard 全链不炸（含 catch-up + 归档 + 容量）
// 注意：maintainMemoryCard 会从 paths 重新 loadMemoryCard，传入的 card 只是「磁盘副本」——
// 所以必须先把卡写盘（saveMemoryCardOutputs），再维护，再从磁盘读回来断言。
let card2 = createEmptyCard(NOW);
for (let i = 0; i < 30; i += 1) {
  addMemoryRecord(card2, {
    text: `第 ${i} 条群聊记忆，聊的是测试话题${i}`,
    createdAt: NOW - i * DAY,
    lastSeenAt: NOW - i * DAY,
    source: 'qq-group',
    groupId: '643229328',
    importance: 45,
  }, cfg, NOW - i * DAY);
}
saveMemoryCardOutputs(paths, card2, cfg, NOW);
const out = maintainMemoryCard({ paths, card: card2, config: cfg, now: NOW + 20 * DAY });
assert.ok(out, 'maintainMemoryCard 应返回结果对象');
const reloaded = loadMemoryCard(paths);
const w = (reloaded.records || []).map((r) => Number(r.weight) || 0);
assert.ok(w.length === 30, `应读回 30 条，实得 ${w.length}`);
assert.ok(w.every((x) => Number.isFinite(x) && x >= 0), '权重必须有限且非负');
assert.ok(w.every((x) => x <= 10), '权重不得超过 W_MAX');
assert.ok(out.forgetting.decayed > 0, `首跑 catch-up 应有衰减，实得 ${out.forgetting.decayed}`);
console.log(`5. maintainMemoryCard 全链 ✓  记录=${reloaded.records.length} W=[${Math.min(...w).toFixed(3)}, ${Math.max(...w).toFixed(3)}] forgetting=${JSON.stringify(out.forgetting)}`);

// ── 6. 可观测性：这一轮的数字必须落到 card.stats（控制台 memoryCardStatus 会透出 stats）
const lastRun = reloaded.stats?.lastForgetting;
assert.ok(lastRun && typeof lastRun === 'object', 'card.stats.lastForgetting 必须被写入');
assert.equal(lastRun.enabled, true, 'lastForgetting.enabled 应为 true');
assert.equal(typeof lastRun.decayed, 'number', 'decayed 应是数字');
assert.equal(lastRun.decayed, out.forgetting.decayed, 'stats 里的 decayed 应与返回值一致');
assert.ok(lastRun.date, 'lastForgetting 应带运行日期');
assert.equal(lastRun.warn, '', '正常衰减不该有 warn');
// 同日重跑：带 skipped 标记 + 回显上一轮数字（界面据此区分「跑过没东西衰」与「今天没跑」）
const rerunSameDay = refreshForgetting(reloaded, cfg, NOW + 20 * DAY + 60_000);
assert.equal(rerunSameDay.skipped, true, '同日重跑应带 skipped 标记');
assert.ok(rerunSameDay.last && rerunSameDay.last.decayed === out.forgetting.decayed, 'skipped 时应回显上一轮数字');
// 异常自检：全卡都很新（沉寂<1 天）时 steps 全为 0 且 changed=0 → warn 必须非空（AGENTS §1.7 失败可见）
const stale = createEmptyCard(NOW);
for (let i = 0; i < 60; i += 1) {
  addMemoryRecord(stale, { text: `刚说的第 ${i} 条`, createdAt: NOW, lastSeenAt: NOW, importance: 45 }, cfg, NOW);
}
const quiet = refreshForgetting(stale, cfg, NOW + 1000);
assert.equal(quiet.changed, 0, '刚入库记录不该被衰减');
assert.ok(quiet.warn && quiet.warn.length > 0, 'steps 全 0 且 changed=0 时 warn 必须非空');
assert.ok(String(stale.stats.lastForgetting.warn).length > 0, 'warn 必须同时落进 stats');
console.log(`6. 可观测性 ✓  stats.lastForgetting=${JSON.stringify({ decayed: lastRun.decayed, runGap: lastRun.runGap, stepsMax: lastRun.stepsMax })}, 异常自检 warn=「${quiet.warn.slice(0, 16)}…」`);

console.log('\nforget-v2 wiring tests OK');
