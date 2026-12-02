// [localpatch:single-writer] 写者互斥锁的守门测试。
//
// 这把锁守的是「记忆卡唯一写者」在**进程**这一层不破：两个宿主跑同一个数据目录，
// 后写的会把先写的记忆整段抹掉，而且不报错。这里不 mock fs，全在临时目录里真建真删。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { acquireLock, LOCK_VERSION } = await import(new URL('../runtime/lock.js', import.meta.url).href);

let passed = 0;
const fails = [];
function check(name, fn) {
  try { fn(); passed += 1; } catch (error) { fails.push(`${name}: ${error?.message ?? error}`); }
}
function assert(cond, message) { if (!cond) throw new Error(message); }
function eq(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`);
}
function scratch(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `coreecho-lock-${name}-`));
}

check('空目录：拿锁成功，锁里写明 pid / 宿主 / 起始时间', () => {
  const dir = scratch('fresh');
  const file = path.join(dir, 'state', 'core.lock');
  const lock = acquireLock(file, { host: 'test', pid: 4242, now: () => Date.parse('2026-12-01T12:00:00Z') });
  eq(lock.ok, true, '首次拿锁应该成功');
  eq(lock.replaced, false, '首次拿锁不是接管');
  assert(fs.existsSync(file), '锁文件要真的落地（state/ 不存在时也要建出来）');
  const holder = JSON.parse(fs.readFileSync(file, 'utf8'));
  eq(holder.version, LOCK_VERSION, '锁里要写版本号（以后换形态时好判老锁）');
  eq(holder.pid, 4242, '锁里要写 pid');
  eq(holder.host, 'test', '锁里要写宿主名（排查时一眼看出是谁）');
  eq(holder.startedAt, '2026-12-01T12:00:00.000Z', '锁里要写起始时间');
  lock.release();
  assert(!fs.existsSync(file), 'release 之后锁文件要消失');
});

check('第二个写者撞上活着的持有者：lock.busy，并报清是谁', () => {
  const dir = scratch('busy');
  const file = path.join(dir, 'state', 'core.lock');
  const first = acquireLock(file, { host: 'desktop', pid: 1111 });
  eq(first.ok, true, '第一把锁应该拿到');
  const second = acquireLock(file, { host: 'plugin', pid: 2222, isAlive: (pid) => pid === 1111 });
  eq(second.ok, false, '活着的持有者会让第二个写者失败');
  eq(second.code, 'lock.busy', '失败码必须是 lock.busy（宿主据此提示「先停掉另一个」）');
  assert(second.error.includes('1111'), `错误信息要带持有者 pid，实际：${second.error}`);
  assert(second.error.includes('desktop'), '错误信息要带宿主名');
  assert(second.hint.includes('state/core.lock'), '提示要给出可操作的位置');
  eq(second.holder?.pid, 1111, 'holder 要回传出来，别让人自己再读文件');
  first.release();
});

check('陈旧锁：持有者已死就接管，并写日志（不静默）', () => {
  const dir = scratch('stale');
  const file = path.join(dir, 'state', 'core.lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ version: LOCK_VERSION, pid: 999999, host: 'desktop', startedAt: '2026-12-01T00:00:00.000Z' })}\n`, 'utf8');
  const logs = [];
  const lock = acquireLock(file, { host: 'desktop', pid: 3333, isAlive: () => false, log: (m) => logs.push(m) });
  eq(lock.ok, true, '死进程的锁要能被接管');
  eq(lock.replaced, true, '接管要标记出来');
  assert(logs.some((m) => m.includes('接管陈旧锁')), `接管必须写日志，实际：${JSON.stringify(logs)}`);
  eq(JSON.parse(fs.readFileSync(file, 'utf8')).pid, 3333, '接管后锁里要换成新持有者');
  lock.release();
});

check('锁被写坏了（内容不是 JSON）：同样按接管处理，别让人手工删文件', () => {
  const dir = scratch('corrupt');
  const file = path.join(dir, 'state', 'core.lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"pid": 1', 'utf8');
  const logs = [];
  const lock = acquireLock(file, { host: 'cli', pid: 4444, log: (m) => logs.push(m) });
  eq(lock.ok, true, '坏锁内容不该把宿主永久锁死');
  assert(logs.some((m) => m.includes('不可读')), `坏锁要说明原因，实际：${JSON.stringify(logs)}`);
  lock.release();
});

check('只删自己的锁：被接管之后原来的持有者不许删别人的锁', () => {
  const dir = scratch('release');
  const file = path.join(dir, 'state', 'core.lock');
  const mine = acquireLock(file, { host: 'desktop', pid: 5555 });
  eq(mine.ok, true, '先拿到锁');
  // 模拟「我的锁被别人接管」（比如我卡死了十分钟，用户手动跑了一次 --once）
  acquireLock(file, { host: 'cli', pid: 6666, isAlive: () => false });
  eq(JSON.parse(fs.readFileSync(file, 'utf8')).pid, 6666, '接管后锁归别人');
  mine.release();
  assert(fs.existsSync(file), '原来的持有者不许删掉别人的锁');
  eq(JSON.parse(fs.readFileSync(file, 'utf8')).pid, 6666, '锁的主人应该还是 6666');
});

check('同一个 pid 再来一次算接管，不算 busy（重入不锁死自己）', () => {
  const dir = scratch('self');
  const file = path.join(dir, 'state', 'core.lock');
  const first = acquireLock(file, { host: 'desktop', pid: 7777 });
  eq(first.ok, true, '同一 pid 拿一次');
  const again = acquireLock(file, { host: 'desktop', pid: 7777, isAlive: () => true });
  eq(again.ok, true, '同一 pid 再次进入不该被自己挡住');
  eq(again.replaced, true, '按接管处理');
  again.release();
});

check('目录不可写时报 lock.unwritable，而不是假装拿到了锁', () => {
  const dir = scratch('unwritable');
  // 用「锁路径的父目录被一个文件占住」来制造不可写，比改权限更跨平台
  const blocker = path.join(dir, 'blocked');
  fs.writeFileSync(blocker, 'not a dir', 'utf8');
  const lock = acquireLock(path.join(blocker, 'core.lock'), { host: 'test', pid: 8888 });
  eq(lock.ok, false, '不可写就是拿不到');
  eq(lock.code, 'lock.unwritable', '失败码要区分「忙」和「写不了」');
  assert(lock.hint.includes('可写'), '提示要指向可写性');
});

if (fails.length) {
  process.stderr.write(`core-lock FAILED（${passed} 通过 / ${fails.length} 失败）\n`);
  for (const line of fails) process.stderr.write(`  - ${line}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`core-lock OK（${passed} 项）\n`);
}