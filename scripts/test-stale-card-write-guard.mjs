/**
 * 记忆卡「旧快照不许覆盖新卡」的回归测试（PITFALLS #187）。
 *
 * 背景（2026-12-11 两次事故）：一个几小时前启动的进程把内存里的旧卡写回盘上，
 * 盘上 1518 条变成 746 条——别人这期间采的 772 条整批消失，日志里一句都没有。
 * 判据：盘上 updatedAt 比内存新 **且** 内存条目更少 → 拦，且一个文件都不写；
 *       其他情况照旧写（同一进程自己改的路径永远走这条，不会被误拦）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-stale-guard-'));
const dir = path.join(tempRoot, 'memory');
fs.mkdirSync(dir, { recursive: true });

const { saveMemoryCardOutputs, loadMemoryCard } = await import('../core/memory-card.js');

const paths = {
  dir,
  json: path.join(dir, 'memory-card.json'),
  markdown: path.join(dir, 'memory-card.md'),
  promptQq: path.join(dir, 'memory-card-prompt-qq.md'),
  promptBili: path.join(dir, 'memory-card-prompt-bili.md'),
  injectionLog: path.join(dir, 'memory-injection-log.jsonl'),
};
const config = { injectionLog: { enabled: false } };
const guardFile = path.join(dir, 'memory-card-guard.jsonl');

const mkRecord = (i, at) => ({
  id: `mem_${i}`,
  kind: 'fact',
  text: `第 ${i} 条测试记忆`,
  gist: `第 ${i} 条`,
  speaker: '土豆',
  createdAt: at,
  updatedAt: at,
  weight: 1,
  stage: 'staging',
  tags: [],
  platform: 'qq',
  scope: 'private',
});

const A = (n, from, at) => Array.from({ length: n }, (_, k) => mkRecord(from + k, at));
const diskCard = (records, updatedAt) => ({ version: 1, updatedAt, records });

const guardRows = () => (fs.existsSync(guardFile)
  ? fs.readFileSync(guardFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : []);

let passed = 0;
const ok = (name) => { passed += 1; console.log(`PASS ${name}`); };

// ── 1. 盘上更新且内存更少：拦，且 json 一个字节都不动 ──
fs.writeFileSync(paths.json, `${JSON.stringify(diskCard(A(20, 1, '2026-12-11T20:00:00.000Z'), '2026-12-11T22:48:58.000Z'))}\n`);
const beforeBytes = fs.readFileSync(paths.json);
const staleCard = diskCard(A(8, 1, '2026-12-11T20:00:00.000Z'), '2026-12-11T16:35:00.000Z');
const blocked = saveMemoryCardOutputs(paths, staleCard, config, Date.parse('2026-12-11T23:00:00.000Z'));
assert.equal(blocked.staleGuard.blocked, true, '旧快照必须被拦');
assert.equal(blocked.staleGuard.reason, 'disk-newer');
assert.equal(blocked.staleGuard.diskRecords, 20);
assert.equal(blocked.staleGuard.mineRecords, 8);
assert.equal(fs.readFileSync(paths.json, 'utf8'), beforeBytes.toString('utf8'), '拦下时 json 不许被改');
assert.equal(fs.existsSync(paths.markdown), false, '拦下时 md / prompt 也不许写');
assert.equal(fs.existsSync(paths.promptQq), false, '拦下时 prompt 也不许写');
const rows = guardRows();
assert.equal(rows.length, 1, '被拦一次要留一行证据');
assert.equal(rows[0].reason, 'disk-newer');
assert.equal(rows[0].diskRecords, 20);
ok('旧快照（盘更新 + 内存更少）→ 拦，不动任何文件，留一行证据');

// ── 2. 盘更新但内存条目更多：可能是自己删过东西，照旧写 ──
fs.writeFileSync(paths.json, `${JSON.stringify(diskCard(A(5, 1, '2026-12-11T20:00:00.000Z'), '2026-12-11T22:48:58.000Z'))}\n`);
const grown = diskCard(A(12, 1, '2026-12-11T20:00:00.000Z'), '2026-12-11T16:35:00.000Z');
const allowed = saveMemoryCardOutputs(paths, grown, config, Date.parse('2026-12-11T23:10:00.000Z'));
assert.equal(allowed.staleGuard.blocked, false);
assert.equal(allowed.staleGuard.reason, 'newer-but-not-smaller');
assert.equal(loadMemoryCard(paths).records.length, 12, '内存条目更多时必须照写（否则删不掉了）');
ok('盘更新但内存更多 → 照写（不误拦删除路径）');

// ── 3. 同一进程自己改的（内存 updatedAt 不早于盘）→ 永远照写 ──
const mine = diskCard(A(3, 30, '2026-12-11T23:20:00.000Z'), '2026-12-11T23:20:00.000Z');
const same = saveMemoryCardOutputs(paths, mine, config, Date.parse('2026-12-11T23:21:00.000Z'));
assert.equal(same.staleGuard.blocked, false);
assert.equal(same.staleGuard.reason, 'not-older');
assert.equal(loadMemoryCard(paths).records.length, 3);
ok('内存不早于盘（自己改的）→ 照写');

// ── 4. 盘上没有卡：第一次落盘不该被拦 ──
fs.rmSync(paths.json, { force: true });
const fresh = saveMemoryCardOutputs(paths, diskCard(A(2, 40, '2026-12-11T23:30:00.000Z'), '2026-12-11T23:30:00.000Z'), config, Date.parse('2026-12-11T23:31:00.000Z'));
assert.equal(fresh.staleGuard.blocked, false);
assert.equal(fresh.staleGuard.reason, 'no-disk');
assert.equal(loadMemoryCard(paths).records.length, 2);
ok('盘上没有卡 → 首写（不被拦）');

// ── 5. 拦住之后不粘：等新进程把盘读回来再写，必须照常写 ──
fs.writeFileSync(paths.json, `${JSON.stringify(diskCard(A(20, 1, '2026-12-11T20:00:00.000Z'), '2026-12-11T22:48:58.000Z'))}\n`);
const reloaded = loadMemoryCard(paths);
reloaded.updatedAt = '2026-12-11T23:40:00.000Z';
reloaded.records.push(mkRecord(99, '2026-12-11T23:39:00.000Z'));
const recovered = saveMemoryCardOutputs(paths, reloaded, config, Date.parse('2026-12-11T23:41:00.000Z'));
assert.equal(recovered.staleGuard.blocked, false);
assert.equal(loadMemoryCard(paths).records.length, 21, '重新读盘后必须能正常写回');
ok('拦过一次后重新读盘 → 恢复正常写入（不是永久罢工）');

console.log(`\n${passed} passed`);
