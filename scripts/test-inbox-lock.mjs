/**
 * [localpatch:inbox-lock] inbox 交接加固的守卫测试：
 *   ① 单次轮转不丢行（两代都在，新事件续写当前文件）
 *   ② 两次轮转之间没被消费，内容仍在 .2（旧实现会 rm .1 把上一代丢掉）
 *   ③ 锁被占用时轮转跳过、append 仍成功（不阻塞桥接）
 *   ④ 陈旧锁（持锁进程崩了）30s 后可接管
 *   ⑤ 读取端按「老→新」顺序消费三代
 *   ⑥ withLock 拿不到锁时不执行 fn
 *
 * 注意：inbox 写入会对超长/重复文本做折叠（落盘成 [长串已隐藏]），
 * 所以断言只认「行数」和「事件 id 顺序」，不认正文内容。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendMemoryInboxEvent, resolveMemoryCardPaths } from '../src/memory-card.js';
import {
  acquireLock, inboxGenerations, inboxLockPath, rotateInboxGenerations, withLock,
} from '../src/inbox-lock.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-lock-'));
const paths = resolveMemoryCardPaths(tmp);
fs.mkdirSync(paths.dir, { recursive: true });

let seq = 0;
function appendEvent(p, tag) {
  seq += 1;
  return appendMemoryInboxEvent(p, {
    text: `${tag}#${seq}`,
    sender: '测试', senderId: '1', kind: 'private', conversationKey: 'private:1',
  });
}

function linesOf(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { return []; }
}

// 一行 JSON 约 200 字节，3 条就超过 maxBytes=100；不需要填充文本。
const MAX = 100;

// ① 单次轮转：两代共存，一条不丢
{
  for (let i = 0; i < 5; i += 1) appendEvent(paths, 'g0');
  const rotated = rotateInboxGenerations(paths.inbox, { maxBytes: MAX });
  assert.equal(rotated, true, '超过阈值应轮转');
  assert.equal(linesOf(`${paths.inbox}.1`).length, 5, '.1 应含轮转前的 5 行');
  assert.equal(linesOf(paths.inbox).length, 0, '当前文件应清空（rename 走）');
  appendEvent(paths, 'after');
  assert.equal(linesOf(paths.inbox).length, 1, '轮转后新事件进当前文件');
  console.log('  ✔ ① 单次轮转：.1 保留 5 行、当前文件续写');
}

// ② 两次轮转：旧实现会 rm .1 丢掉上一代；新实现把上一代挪到 .2
{
  for (const f of [`${paths.inbox}.2`, `${paths.inbox}.1`, paths.inbox]) fs.rmSync(f, { force: true });
  for (let i = 0; i < 3; i += 1) appendEvent(paths, 'gen0');
  rotateInboxGenerations(paths.inbox, { maxBytes: MAX });            // gen0 → .1
  for (let i = 0; i < 4; i += 1) appendEvent(paths, 'gen1');
  rotateInboxGenerations(paths.inbox, { maxBytes: MAX });            // gen1 → .1, gen0 → .2
  for (let i = 0; i < 2; i += 1) appendEvent(paths, 'gen2');
  assert.equal(linesOf(`${paths.inbox}.2`).length, 3, '两代前的 gen0（3 行）必须还在 .2——旧实现在这里丢了');
  assert.equal(linesOf(`${paths.inbox}.1`).length, 4, '上一代 gen1（4 行）在 .1');
  assert.equal(linesOf(paths.inbox).length, 2, '最新一代 gen2（2 行）在当前文件');
  // 三代拼起来必须一条不缺
  const all = inboxGenerations(paths.inbox).flatMap((f) => linesOf(f));
  assert.equal(all.length, 9, '三代合计 9 行，零丢失');
  console.log('  ✔ ② 两次轮转：gen0 在 .2、gen1 在 .1、gen2 在当前，合计 9 行零丢失');
}

// ③ 锁被占用：轮转跳过、append 照常成功
{
  for (const f of [`${paths.inbox}.2`, `${paths.inbox}.1`, paths.inbox]) fs.rmSync(f, { force: true });
  const lock = inboxLockPath(paths.inbox);
  const release = acquireLock(lock);
  assert.ok(release, '应能拿到锁');
  for (let i = 0; i < 3; i += 1) appendEvent(paths, 'locked');
  assert.equal(linesOf(paths.inbox).length, 3, '锁被占时 append 仍成功（只跳过轮转）');
  assert.equal(linesOf(`${paths.inbox}.1`).length, 0, '锁被占时不做轮转');
  assert.ok(fs.existsSync(lock), '锁文件仍在（别人持有）');
  release();
  assert.ok(!fs.existsSync(lock), '释放后锁文件消失');
  console.log('  ✔ ③ 锁被占：append 成功、轮转跳过、释放后锁清除');
}

// ④ 陈旧锁可接管
{
  const lock = inboxLockPath(paths.inbox);
  fs.writeFileSync(lock, '99999 2020-01-01T00:00:00.000Z\n');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  const release = acquireLock(lock, { retries: 0, staleMs: 30_000 });
  assert.ok(release, '陈旧锁（超过 staleMs）应被接管');
  release();
  console.log('  ✔ ④ 陈旧锁 30s 后可接管');
}

// ⑤ 读取顺序：老 → 新
{
  for (const f of [`${paths.inbox}.2`, `${paths.inbox}.1`, paths.inbox]) fs.rmSync(f, { force: true });
  fs.writeFileSync(`${paths.inbox}.2`, '{"n":0}\n');
  fs.writeFileSync(`${paths.inbox}.1`, '{"n":1}\n');
  fs.writeFileSync(paths.inbox, '{"n":2}\n');
  const gens = inboxGenerations(paths.inbox);
  assert.deepEqual(gens.map((f) => path.basename(f)), ['memory-inbox.jsonl.2', 'memory-inbox.jsonl.1', 'memory-inbox.jsonl']);
  const order = gens.map((f) => JSON.parse(linesOf(f)[0]).n);
  assert.deepEqual(order, [0, 1, 2], '必须按 老→新 顺序');
  console.log('  ✔ ⑤ 读取顺序：.2 → .1 → 当前');
}

// ⑥ withLock 拿不到锁时不执行 fn
{
  const lock = inboxLockPath(paths.inbox);
  const release = acquireLock(lock);
  let ran = false;
  const out = withLock(lock, () => { ran = true; return 'ran'; }, { opts: { retries: 0 }, fallback: 'skip' });
  assert.equal(out, 'skip');
  assert.equal(ran, false, '拿不到锁不能执行 fn');
  release();
  console.log('  ✔ ⑥ withLock 拿不到锁：返回 fallback、不执行 fn');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('inbox-lock tests OK');
