#!/usr/bin/env node
// 月分档守卫测试：full 归档写入按月分文件，读侧把旧单文件与月文件并成时间线。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  archiveDecayedToFull,
  createEmptyCard,
  listFullFiles,
  loadFullStats,
  normalizeMemoryCardConfig,
  readAllFullRecords,
  recallFullMemory,
  resolveMemoryCardPaths,
  statsFromJsonl,
  tailFullRecords,
} from '../src/memory-card.js';

const NOW = Date.parse('2026-11-22T12:00:00+08:00');
const CFG = normalizeMemoryCardConfig({});

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'full-monthly-'));
}

function makeCard(records) {
  const card = createEmptyCard(NOW);
  card.records.push(...records);
  return card;
}

function rec(id, overrides = {}) {
  return {
    id,
    text: `正文-${id}`,
    speaker: 'u1',
    platform: 'qq',
    conversationKey: 'group:1',
    createdAt: NOW - 86400_000,
    lastSeenAt: NOW - 3600_000,
    weight: 0.05,
    clarity: 'trace',
    ...overrides,
  };
}

let n = 0;
function check(name, fn) {
  n += 1;
  try {
    fn();
    console.log(`✔ ${name}`);
  } catch (err) {
    console.error(`✖ ${name}`);
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

// ① 归档写入走月文件；fullDir 里有 memory-card-full-YYYY-MM.jsonl；旧 fullJsonl 不再新建。
check('① 归档写入按月分文件', () => {
  const dir = tmpDir();
  const paths = resolveMemoryCardPaths(dir);
  const card = makeCard([rec('r1'), rec('r2')]);
  const added = archiveDecayedToFull(paths, card, CFG, NOW);
  assert.equal(added, 2);
  const monthFile = path.join(dir, 'memory-card-full', 'memory-card-full-2026-11.jsonl');
  assert.equal(fs.existsSync(monthFile), true, '月文件应存在');
  const lines = fs.readFileSync(monthFile, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  assert.equal(card.records[0].fullArchivedAt != null, true);
  assert.equal(fs.existsSync(paths.fullJsonl), false, '不应再新建旧单文件');
  // stats 的 bytes 是月文件的大小
  const stats = loadFullStats(paths);
  assert.equal(stats.records, 2);
  assert.equal(stats.bytes, fs.statSync(monthFile).size);
});

// ② 旧单文件 + 月文件并存时，读侧按时间线合并（旧文件在前）。
check('② 旧单文件与月文件时间线合并', () => {
  const dir = tmpDir();
  const paths = resolveMemoryCardPaths(dir);
  fs.mkdirSync(path.join(dir, 'memory-card-full'), { recursive: true });
  // 旧单文件：两条历史
  fs.writeFileSync(paths.fullJsonl, `${JSON.stringify(rec('old1'))}\n${JSON.stringify(rec('old2'))}\n`, 'utf8');
  // 月文件：一条新的
  const monthFile = path.join(dir, 'memory-card-full', 'memory-card-full-2026-12.jsonl');
  fs.writeFileSync(monthFile, `${JSON.stringify(rec('new1'))}\n`, 'utf8');
  const files = listFullFiles(paths);
  assert.deepEqual(files, [paths.fullJsonl, monthFile], '旧文件在前、月文件按名升序');
  const all = readAllFullRecords(paths);
  assert.equal(all.length, 3);
  assert.equal(all[0].id, 'old1');
  assert.equal(all[2].id, 'new1');
  // 尾读：最新月份的 new1 排最前
  const tail = tailFullRecords(paths, 2);
  assert.equal(tail[0].id, 'new1');
  assert.equal(tail[1].id, 'old2');
  // statsFromJsonl 聚合两文件
  const stats = statsFromJsonl(paths, NOW);
  assert.equal(stats.records, 3);
  assert.equal(stats.bytes, fs.statSync(paths.fullJsonl).size + fs.statSync(monthFile).size);
});

// ③ 跨月归档：11 月与 12 月各一个文件，读侧合并、tail 给出最新月。
check('③ 跨月归档分文件', () => {
  const dir = tmpDir();
  const paths = resolveMemoryCardPaths(dir);
  const nov = NOW - 30 * 86400_000; // 大约 10 月底/11 月初
  const card = makeCard([rec('a', { createdAt: nov }), rec('b', { createdAt: NOW + 40 * 86400_000 })]);
  // 直接用两个时间点分别归档（第二条会用 12 月的文件名）
  const card1 = makeCard([rec('a', { createdAt: nov })]);
  const card2 = makeCard([rec('b', { createdAt: NOW + 40 * 86400_000 })]);
  archiveDecayedToFull(paths, card1, CFG, Date.parse('2026-11-05T12:00:00+08:00'));
  archiveDecayedToFull(paths, card2, CFG, Date.parse('2026-12-05T12:00:00+08:00'));
  const dirFull = path.join(dir, 'memory-card-full');
  const files = fs.readdirSync(dirFull).sort();
  assert.deepEqual(files, ['memory-card-full-2026-11.jsonl', 'memory-card-full-2026-12.jsonl']);
  const all = readAllFullRecords(paths);
  assert.equal(all.length, 2);
  assert.equal(all[0].id, 'a');
  assert.equal(all[1].id, 'b');
  const tail = tailFullRecords(paths, 5);
  assert.equal(tail[0].id, 'b', 'tail 最新月在前');
  // recallFullMemory 关键词跨文件命中
  const hits = recallFullMemory(paths, '正文-b');
  assert.equal(hits.length >= 1, true);
  assert.equal(hits[0].id, 'b');
});

// ④ readAllFullRecords 总量超限返回 null（保留「太大就不整读」语义）。
check('④ 总量超限返回 null', () => {
  const dir = tmpDir();
  const paths = resolveMemoryCardPaths(dir);
  fs.mkdirSync(path.join(dir, 'memory-card-full'), { recursive: true });
  const big = rec('big', { text: 'x'.repeat(1000) });
  fs.writeFileSync(
    path.join(dir, 'memory-card-full', 'memory-card-full-2026-11.jsonl'),
    `${JSON.stringify(big)}\n`,
    'utf8'
  );
  const out = readAllFullRecords(paths, { maxBytes: 100 });
  assert.equal(out, null);
});

// ⑤ 迁移路径：旧 fullJson 存在且无档案 → 迁移进当月文件。
check('⑤ fullJson 旧版迁移进月文件', () => {
  const dir = tmpDir();
  const paths = resolveMemoryCardPaths(dir);
  fs.writeFileSync(paths.fullJson, JSON.stringify({ records: [rec('legacy1'), rec('legacy2')] }), 'utf8');
  archiveDecayedToFull(paths, makeCard([]), CFG, NOW);
  const monthFile = path.join(dir, 'memory-card-full', 'memory-card-full-2026-11.jsonl');
  assert.equal(fs.existsSync(monthFile), true);
  const all = readAllFullRecords(paths);
  assert.equal(all.length, 2);
  assert.equal(all[0].id, 'legacy1');
  // 迁移后旧 JSON 改名保留
  const legacy = fs.readdirSync(dir).filter((f) => f.startsWith('memory-card-full.json.legacy-'));
  assert.equal(legacy.length, 1);
});

console.log(`\n${n - (process.exitCode ? 1 : 0)}/${n} checks passed`);
