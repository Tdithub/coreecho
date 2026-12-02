// [localpatch:desktop-host] 桌面宿主的守门测试。
//
// 守的是「第二条腿」：核心不靠 DSH 插件壳也能被一个普通 node 进程带起来。
// 这里全部用 spawnSync 真跑桌面入口（不 import 它的内部函数）——因为要验的正是
// 「独立进程能不能活」，绕开进程边界就等于没测。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'desktop', 'main.mjs');
const { resolveRuntimePaths } = await import(new URL('../runtime/paths.js', import.meta.url).href);
const { createCoreRuntime } = await import(new URL('../runtime/index.js', import.meta.url).href);

let passed = 0;
const fails = [];
function check(name, fn) {
  try { fn(); passed += 1; } catch (error) { fails.push(`${name}: ${error?.message ?? error}`); }
}
function assert(cond, message) { if (!cond) throw new Error(message); }
function eq(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`);
}

function run(args, opts = {}) {
  const result = spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', cwd: root, timeout: 120000, ...opts });
  return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', signal: result.signal };
}

function scratch(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `coreecho-desktop-${name}-`));
  return dir;
}

// ── 1. 用法与参数 ────────────────────────────────────────────────────────────
check('--help 打印用法并退出 0', () => {
  const out = run(['--help']);
  eq(out.code, 0, '--help 应该退 0');
  assert(out.stdout.includes('桌面宿主'), '帮助里要有自我介绍');
  assert(out.stdout.includes('--once'), '帮助里要有 --once');
  assert(out.stdout.includes('COREECHO_DATA_DIR'), '帮助里要写清数据目录优先级');
});

check('未知参数退 2 并说清是哪个参数', () => {
  const out = run(['--nope']);
  eq(out.code, 2, '未知参数应该退 2（和「跑失败退 1」区分开）');
  assert(out.stderr.includes('--nope'), '错误信息要指名参数');
});

// ── 2. --status 只读：不建卡、不写卡 ──────────────────────────────────────────
check('--status 输出可解析的 JSON，且路径与 runtime 一致', () => {
  const dir = scratch('status');
  const out = run(['--data-dir', dir, '--status']);
  eq(out.code, 0, '--status 应该退 0');
  const parsed = JSON.parse(out.stdout);
  eq(parsed.dataDir, path.resolve(dir), 'dataDir 要回显解析后的绝对路径');
  eq(parsed.memoryDir, resolveRuntimePaths(dir).memoryDir, 'memoryDir 必须与 runtime 的路径表一致（不许宿主自己拼）');
  assert(parsed.contract && typeof parsed.contract === 'object', 'status 要带契约版本');
  assert(!fs.existsSync(resolveRuntimePaths(dir).memory.json), '--status 是只读的，不该创建记忆卡');
});

// ── 3. --once 真跑一轮 ───────────────────────────────────────────────────────
check('--once 在空目录跑通：退 0、写日志、建出记忆目录', () => {
  const dir = scratch('once');
  const out = run(['--data-dir', dir, '--once']);
  eq(out.code, 0, `--once 应该退 0（stderr: ${out.stderr.trim()}）`);
  assert(fs.existsSync(resolveRuntimePaths(dir).memory.dir), '--once 之后记忆目录应该存在');
  const logFile = path.join(dir, 'state', 'core-desktop.log');
  assert(fs.existsSync(logFile), '日志文件应该落在 state/core-desktop.log');
  const log = fs.readFileSync(logFile, 'utf8');
  assert(log.includes('一轮完成'), '日志里要有一轮完成的记录');
  assert(log.includes('mode=once'), '启动行要记下本次模式');
});

check('--once 把收件箱内容真的写进记忆卡（独立进程也能吃事件）', () => {
  const dir = scratch('ingest');
  // 先由「另一个宿主」投递一条事件，再让桌面入口跑一轮——模拟 QQ/桌宠插件喂数据。
  const runtime = createCoreRuntime({ dataDir: dir, config: {} });
  runtime.ingest({ platform: 'qq', kind: 'private', sender: '阿澜', text: '医保卡放在书房第二个抽屉' });
  runtime.close();
  const out = run(['--data-dir', dir, '--once']);
  eq(out.code, 0, `--once 应该退 0（stderr: ${out.stderr.trim()}）`);
  const card = JSON.parse(fs.readFileSync(resolveRuntimePaths(dir).memory.json, 'utf8'));
  const all = JSON.stringify(card);
  assert(all.includes('医保卡'), '桌面宿主维护出来的卡里要有那条事件');
});

// ── 4. 失败可见：坏配置不吞、坏卡退 1 并给 code ───────────────────────────────
check('config.json 坏了要报出来，但别把助手打死', () => {
  const dir = scratch('badcfg');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), '{ "memoryCard": { broken ', 'utf8');
  const out = run(['--data-dir', dir, '--once']);
  eq(out.code, 0, '坏配置应该降级继续，不该退非 0');
  assert(out.stderr.includes('config.json 解析失败'), '坏配置必须在 stderr 里说出来');
});

check('记忆卡损坏时 --once 退 1 并带 code（前端不许吞）', () => {
  const dir = scratch('badcard');
  const paths = resolveRuntimePaths(dir);
  fs.mkdirSync(paths.memory.json, { recursive: true }); // 用目录冒充文件：loadMemoryCard 必炸
  const out = run(['--data-dir', dir, '--once']);
  eq(out.code, 1, '维护失败应该退 1');
  assert(out.stderr.includes('tick.maintain-failed'), `stderr 要带 code，实际：${out.stderr.trim()}`);
  const log = fs.readFileSync(path.join(dir, 'state', 'core-desktop.log'), 'utf8');
  assert(log.includes('[fail]'), '失败也要落日志');
});

// ── 5. 写者互斥：同一数据目录只许一个写者（记忆卡铁律落在进程层）─────────────────
check('别的活进程持有锁时 --once 退 1 并报 lock.busy', () => {
  const dir = scratch('locked');
  const lockFile = path.join(dir, 'state', 'core.lock');
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  // 拿测试进程自己的 pid 冒充「另一个活着的宿主」——它当然活着。
  fs.writeFileSync(lockFile, `${JSON.stringify({ version: 1, pid: process.pid, host: 'desktop', startedAt: new Date().toISOString() })}\n`, 'utf8');
  const out = run(['--data-dir', dir, '--once']);
  eq(out.code, 1, '锁被占时 --once 必须退 1，不许硬写');
  assert(out.stderr.includes('lock.busy'), `stderr 要带 lock.busy，实际：${out.stderr.trim()}`);
  assert(out.stderr.includes(String(process.pid)), '错误信息要说明持有者是谁');
  eq(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, process.pid, '失败路径不许篡改别人的锁');
});

check('--status 是只读的：不拿锁、不建锁文件', () => {
  const dir = scratch('statuslock');
  const out = run(['--data-dir', dir, '--status']);
  eq(out.code, 0, '--status 应该退 0');
  assert(!fs.existsSync(path.join(dir, 'state', 'core.lock')), '--status 不该创建锁（只读不该抢写权）');
  eq(JSON.parse(out.stdout).locked, false, 'status 要如实告诉人「现在没人在写」');
});

check('正常跑完之后锁要释放（否则下一次定时任务永远撞锁）', () => {
  const dir = scratch('unlock');
  const lockFile = path.join(dir, 'state', 'core.lock');
  const first = run(['--data-dir', dir, '--once']);
  eq(first.code, 0, `第一轮应该成功（stderr: ${first.stderr.trim()}）`);
  assert(!fs.existsSync(lockFile), '--once 退出后锁文件必须清掉');
  const second = run(['--data-dir', dir, '--once']);
  eq(second.code, 0, '第二轮不该因为上一轮的锁失败');
});

// ── 汇总 ────────────────────────────────────────────────────────────────────
if (fails.length) {
  process.stderr.write(`core-desktop-host FAILED（${passed} 通过 / ${fails.length} 失败）\n`);
  for (const line of fails) process.stderr.write(`  - ${line}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`core-desktop-host OK（${passed} 项）\n`);
}