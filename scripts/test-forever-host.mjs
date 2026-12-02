// 永久记住层宿主接线测试（[localpatch:brainline]）。
//
// 守的是「接线层」，不是能力层（能力层在 test-forever.mjs）：
//   · 默认关时**零 IO**：不建文件、不读旧文件、stats 只报 enabled:false；
//   · 打开后显式 remember → 落盘 → 重载可读；
//   · 隐私闸门照旧：PII 命中拒绝、原文不落盘；
//   · 切角色换文件（不同角色不共用一层）；
//   · 没有自动触发点：不接热路径，本模块只暴露 remember/forget/list/stats。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createForeverHost, FOREVER_HOST_VERSION } from '../plugins/coreecho/lib/core-forever-host.js';

let passed = 0;
const ok = (label, fn) => {
  try { fn(); passed += 1; } catch (error) { console.error(`FAIL: ${label}`); console.error(error?.stack ?? error); process.exitCode = 1; }
};

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-host-'));
const dirA = path.join(tmpRoot, 'char-a', 'memory');
const dirB = path.join(tmpRoot, 'char-b', 'memory');
fs.mkdirSync(dirA, { recursive: true });
fs.mkdirSync(dirB, { recursive: true });

const NOW = Date.parse('2026-11-22T02:00:00.000Z');
const fixedNow = () => NOW;

const fileA = path.join(dirA, 'forever.jsonl');
const fileB = path.join(dirB, 'forever.jsonl');
const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const closedLogs = [];
const mkHost = (opts = {}) => createForeverHost({
  log: (...a) => closedLogs.push(a.join(' ')),
  config: () => ({ enabled: true }),
  paths: () => ({ dir: dirA }),
  now: fixedNow,
  ...opts,
});

// ── ① 常量 + 默认关零 IO ──
ok('版本号是 1', () => assert.equal(FOREVER_HOST_VERSION, 1));

ok('默认关时 remember 被拒且不建文件', () => {
  const host = mkHost({ config: () => ({}) });
  const res = host.remember({ text: '主人说这件要一直记着' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'DISABLED');
  assert.equal(fs.existsSync(fileA), false, '没建文件');
});

ok('默认关时 stats 报 enabled:false 且零计数', () => {
  const host = mkHost({ config: () => ({}) });
  const st = host.stats();
  assert.equal(st.enabled, false);
  assert.equal(st.count, 0);
  assert.equal(st.file, '');
});

ok('默认关时 list 返回空且不读盘', () => {
  const host = mkHost({ config: () => ({}) });
  assert.deepEqual([...host.list()], []);
});

ok('关着时不读已有文件（零 IO）', () => {
  fs.writeFileSync(fileA, `${JSON.stringify({ v: 1, id: 'fv_seed0001', at: new Date(NOW).toISOString(), text: '旧条目' })}\n`, 'utf8');
  const host = mkHost({ config: () => ({}) });
  assert.equal(host.stats().count, 0, '关着不认旧文件');
  assert.deepEqual([...host.list()], []);
  fs.rmSync(fileA);
});

// ── ② 打开后显式 remember → 落盘 ──
ok('打开后 remember 落盘一条', () => {
  const host = mkHost();
  const res = host.remember({ text: '主人说要一直记得那场初雪', gist: '初雪那天', by: '她自己', why: '她主动说的' });
  assert.equal(res.ok, true);
  assert.ok(res.entry.id.startsWith('fv_'));
  assert.equal(res.audit.action, 'remember');
  assert.equal(res.audit.by, '她自己');
  const lines = linesOf(fileA);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, '主人说要一直记得那场初雪');
});

ok('stats 报计数 + 文件路径 + 时间戳，不含正文', () => {
  const host = mkHost();
  const st = host.stats();
  assert.equal(st.enabled, true);
  assert.equal(st.count, 1);
  assert.equal(st.file, fileA);
  assert.equal(st.lastAt, new Date(NOW).toISOString());
  assert.ok(!('text' in st) && !('entries' in st), '诊断里没有正文');
});

ok('重载后的新实例能读到盘上的条目', () => {
  const host = mkHost();
  const listed = host.list();
  assert.equal(listed.length, 1);
  assert.ok(listed[0].text.includes('初雪'));
  assert.ok(Object.isFrozen(listed) && Object.isFrozen(listed[0]), '快照冻结');
});

// ── ③ 隐私闸门：原文绝不落盘 ──
ok('PII 命中 → PRIVACY_BLOCKED 且不落盘', () => {
  const host = mkHost();
  const res = host.remember({ text: '密码是 hunter2，身份证 110101199003077777' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'PRIVACY_BLOCKED');
  const disk = fs.readFileSync(fileA, 'utf8');
  assert.ok(!disk.includes('hunter2') && !disk.includes('110101199003077777'), '盘上没有原文');
  assert.equal(linesOf(fileA).length, 1, '拒绝后没多出条目');
});

// ── ④ forget：显式删 + NOT_FOUND ──
ok('forget 删掉指定条目并留审计', () => {
  const host = mkHost();
  const id = linesOf(fileA)[0].id;
  const res = host.forget(id, { by: '她自己', why: '她选择放下' });
  assert.equal(res.ok, true);
  assert.equal(res.audit.action, 'forget');
  assert.equal(res.audit.why, '她选择放下');
  assert.equal(linesOf(fileA).length, 0);
});

ok('forget 不存在的 id → NOT_FOUND', () => {
  const host = mkHost();
  const res = host.forget('fv_notexist');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NOT_FOUND');
});

// ── ⑤ 切角色隔离 ──
ok('切角色换文件，两个角色不共用一层', () => {
  let dir = dirA;
  const host = mkHost({ paths: () => ({ dir }) });
  host.remember({ text: 'A 角色的事' });
  dir = dirB;
  const res = host.remember({ text: 'B 角色的事' });
  assert.equal(res.ok, true);
  assert.equal(linesOf(fileA).length, 1);
  assert.equal(linesOf(fileB).length, 1);
  assert.ok(linesOf(fileA)[0].text.includes('A 角色'));
  assert.ok(linesOf(fileB)[0].text.includes('B 角色'));
  assert.equal(host.stats().file, fileB, '诊断指向当前角色');
});

// ── ⑥ 没有角色目录 ──
ok('没有角色目录 → 拒写且不崩', () => {
  const host = mkHost({ paths: () => ({}) });
  const res = host.remember({ text: '无处落盘' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NO_CHARACTER');
  assert.equal(host.stats().count, 0);
});

// ── ⑦ 没有自动触发点 ──
ok('模块只暴露显式入口，不含 onIngested/定时器', () => {
  const host = mkHost();
  const keys = Object.keys(host).sort();
  assert.deepEqual(keys, ['file', 'forget', 'list', 'remember', 'stats', 'version']);
  assert.ok(!('observe' in host) && !('seed' in host) && !('run' in host), '不挂热路径');
});

console.log(`forever-host: ${passed} passed${process.exitCode ? '（有失败）' : ''}`);
