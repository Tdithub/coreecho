/**
 * 记忆路径对齐（2026-11-25）：宿主侧 activeMemoryPaths() 必须覆盖内核
 * resolveMemoryCardPaths() 的每一个键，且同名键的值必须逐字相同。
 *
 * 为什么需要这条：2026-11-22 全量卡改月分档时，内核侧多了 fullDir / injectionLog
 * 两个键，宿主侧（src/character-persona.js）没跟上。后果不是崩溃，是静默的：
 *   · 写侧 monthlyFullFile 回落到内存目录根，读侧 listFullFiles 因 fullDir 为空
 *     永远列不到月文件 → fullStats.bytes 只算旧单文件、memory-card-full.md 只渲染旧快照；
 *   · appendInjectionLog 写 paths.injectionLog = undefined → 抛错被吞 → 注入日志停摆。
 * 只有「键集合 + 值都对齐」这一条断言能一次挡住这类漏键。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-paths-align-'));
process.env.DSH_HOME = tempRoot;
process.env.COREECHO_QQBOT_ROOT = path.join(tempRoot, 'qqbot');

const { activeMemoryPaths, legacyMemoryPaths } = await import('../src/character-persona.js');
const { resolveMemoryCardPaths, monthlyFullFile, listFullFiles } = await import('../core/memory-card.js');

const CORE_KEYS = Object.keys(resolveMemoryCardPaths('X'));

function assertAligned(label, paths) {
  for (const key of CORE_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(paths, key), `${label} 缺少 ${key}（内核有、宿主没有）`);
  }
  const expected = resolveMemoryCardPaths(paths.dir);
  for (const key of CORE_KEYS) {
    assert.equal(paths[key], expected[key], `${label}.${key} 与内核不一致`);
  }
}

// ② 旧布局回退（没有角色系统）
assertAligned('legacyMemoryPaths()', legacyMemoryPaths());

// ③ 有角色时（生产走的就是这条分支：~/.dsh/coreecho/characters/<id>/memory）
const charId = 'char-aligntest';
const charDir = path.join(tempRoot, 'coreecho', 'characters', charId);
fs.mkdirSync(charDir, { recursive: true });
fs.writeFileSync(
  path.join(tempRoot, 'coreecho', 'characters', 'current.json'),
  `${JSON.stringify({ version: 1, id: charId, name: '对齐测试', epoch: 1 }, null, 2)}\n`,
  'utf8',
);
const active = activeMemoryPaths();
assert.equal(active.dir, path.join(charDir, 'memory'), '有角色时必须走角色记忆目录');
assertAligned('activeMemoryPaths()（有角色）', active);

// ④ 月归档写位置：规范位置存在时用规范位置
const dir = active.dir;
fs.mkdirSync(dir, { recursive: true });
const paths = resolveMemoryCardPaths(dir);
assert.equal(monthlyFullFile(paths, Date.UTC(2026, 11, 3)), path.join(paths.fullDir, 'memory-card-full-2026-12.jsonl'));

// ⑤ 旧位置已有当月归档时继续写旧位置（同一个月不拆成两个文件）
fs.mkdirSync(paths.fullDir, { recursive: true });
const legacyMonth = path.join(dir, 'memory-card-full-2026-11.jsonl');
fs.writeFileSync(legacyMonth, '', 'utf8');
assert.equal(monthlyFullFile(paths, Date.UTC(2026, 10, 3)), legacyMonth, '旧位置已有当月文件时必须续写旧位置');

// ⑥ 读侧两处都扫：旧位置 + 规范位置的月文件都要出现在时间线里，且不重复
fs.writeFileSync(path.join(paths.fullDir, 'memory-card-full-2026-12.jsonl'), '', 'utf8');
const files = listFullFiles(paths);
assert.deepEqual(
  files.map((file) => path.basename(file)),
  ['memory-card-full-2026-11.jsonl', 'memory-card-full-2026-12.jsonl'],
  '月文件必须两处合并、按名升序',
);

// ⑦ 注入日志路径必须可写（appendInjectionLog 的静默失败就死在这里）
const { appendInjectionLog } = await import('../core/memory-card.js');
assert.equal(appendInjectionLog(paths, { at: 'x', platform: 'qq', key: '' }, {}), true, '注入日志必须写得进去');
assert.equal(fs.existsSync(paths.injectionLog), true, '注入日志文件必须真的落盘');

fs.rmSync(tempRoot, { recursive: true, force: true });
console.log('memory paths align: OK');
