// 路线 C：obs 收编测试。验证 src/ops-log.js 的 tap/recent/summary 行为与原
// ~/.dsh/surfcore/scripts/ops/obs.mjs 逐行等价（被动记录、写失败全吞），
// 且落点改为 OBS_STATE_DIR（不再硬编码 C:/Users/Muxi/surfcore/state）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
let pass = 0;
const ok = (name) => { pass++; console.log(`  ✅ ${name}`); };

// 用一个隔离的临时目录当 OBS_STATE_DIR，import 前设好（模块级常量只读一次）。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-ops-log-'));
process.env.OBS_STATE_DIR = tmp;
const mod = await import(new URL('../src/ops-log.js', import.meta.url).href + `?t=${Date.now()}`);
const { tap, recent, summary } = mod;

// 1. 初始计数器形状
const s0 = summary();
for (const k of ['startedAt', 'media', 'wake', 'send', 'error', 'rollover', 'now', 'eventsFile']) {
  assert.ok(k in s0, `summary 缺字段 ${k}`);
}
assert.equal(s0.eventsFile, path.join(tmp, 'events.jsonl'), 'eventsFile 落点必须是 OBS_STATE_DIR');
ok('summary 形状 + eventsFile 落点走 env');

// 2. tap 每条 bridge 日志行分类并写 JSONL
const lines = [
  '12:00:01 [bridge] [media] 动图已拆帧',
  '12:00:02 [bridge] 唤醒 private:123',
  '12:00:03 [bridge] 工具统一发送：成功 1/1 条',
  '12:00:04 [bridge] [rollover] 换新会话',
  '12:00:06 [bridge] 处理出错：boom',
  '12:00:07 [bridge] 一句无关紧要的话', // 不命中任何分类
];
for (const line of lines) tap(line);
const s1 = summary();
assert.equal(s1.media, 1, 'media 计数');
assert.equal(s1.wake, 1, 'wake 计数');
assert.equal(s1.send, 1, 'send 计数');
assert.equal(s1.rollover, 1, 'rollover 计数');
assert.equal(s1.error, 1, 'error 计数');
ok('tap 五类日志分类 + 计数正确');

// 3. recent(n) 只回最近的记录，且上限 300
const r2 = recent(2);
assert.equal(r2.length, 2, 'recent(2) 返回 2 条');
assert.equal(r2[1].evt, 'error', '最近一条是 error（处理出错那条）');
assert.equal(recent(999).length, 5, 'recent 上限 = 实际记录数 5（无关句没记）');
ok('recent(n) 顺序 + 上限语义');

// 4. events.jsonl 真的落盘且每行是合法 JSON
const disk = fs.readFileSync(path.join(tmp, 'events.jsonl'), 'utf8').trim().split('\n');
assert.equal(disk.length, 5, '磁盘 5 行');
for (const line of disk) {
  const rec = JSON.parse(line);
  assert.ok(rec.t && rec.clock && rec.evt && 'msg' in rec, '每行四字段');
}
ok('events.jsonl 落盘 + 每行合法 JSON');

// 5. 写失败全吞：把 STATE_DIR 指向一个文件（mkdir 必失败），tap 不抛
const badDir = path.join(tmp, 'not-a-dir');
fs.writeFileSync(badDir, 'x');
process.env.OBS_STATE_DIR = badDir;
const bad = await import(new URL('../src/ops-log.js', import.meta.url).href + `?t=${Date.now() + 1}`);
assert.doesNotThrow(() => bad.tap('12:00:08 [bridge] 唤醒 again'), 'STATE_DIR 不可用时 tap 必须吞异常');
ok('写失败全吞（不把进程带走）');

// 6. 源码里无本机硬编码
const src = fs.readFileSync(path.join(root, 'src', 'ops-log.js'), 'utf8');
assert.ok(!src.includes('C:/Users/Muxi') && !src.includes('file:///'), 'ops-log.js 无本机硬编码');
ok('源码无本机硬编码');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`test-ops-log: ${pass} 项全过`);
