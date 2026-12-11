/**
 * T7 的接线钉子：`[rest]` 必须在「收尾那一刻」就能写出来。
 *
 * 2026-12-11 真机教训：第一版只把 emit 放在 setupSleepTimerV2 里，而收尾之后
 * wakeConfig 通常是无限期（`wc.infinite === true`），那个函数在第 14947 行就
 * `return` 了 —— 08:08:21 真机确实收了一次尾，`[rest]` 一行都没有。
 * 所以这里钉两件事：
 *   ① closeConversationV2 里必须直接调 logRestLineV2（不依赖定时器分支）
 *   ② setupSleepTimerV2 里必须在早退之前调（续期路径也能补上）
 * 纯静态断言：bridge.js 太大，跑一次真机收尾代价远高于读几行源码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const src = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8');

function functionBody(name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start > 0, `没找到 ${name}`);
  // 从函数头往后取到下一个顶层 "  function " 声明之前
  const rest = src.slice(start + 10);
  const next = rest.search(/\n  function [A-Za-z0-9_$]+\(/);
  return next > 0 ? rest.slice(0, next) : rest;
}

test('收尾当刻就发 [rest]（不依赖定时器分支）', () => {
  const body = functionBody('closeConversationV2');
  assert.match(body, /logRestLineV2\(key, st\)/, 'closeConversationV2 必须调 logRestLineV2');
  // 必须排在 ensureWakeableV2 之后：那时 wakeConfig 才定型
  assert.ok(
    body.indexOf('ensureWakeableV2(st, { key })') < body.indexOf('logRestLineV2(key, st)'),
    'logRestLineV2 应在 ensureWakeableV2 之后调用',
  );
});

test('setupSleepTimerV2 在早退之前发（无限期潜水也要有这一行）', () => {
  const body = functionBody('setupSleepTimerV2');
  const emit = body.indexOf('logRestLineV2(key, st)');
  const earlyReturn = body.indexOf('if (!wc || wc.infinite || !wc.sleepUntil) return;');
  assert.ok(emit > 0, 'setupSleepTimerV2 必须调 logRestLineV2');
  assert.ok(earlyReturn > 0, '早退分支应仍在（无线索时不该排定时器）');
  assert.ok(emit < earlyReturn, 'logRestLineV2 必须排在无限期早退之前');
});

test('同一段收尾只记一行（restLoggedAt 去重）', () => {
  const body = functionBody('logRestLineV2');
  assert.match(body, /restLoggedAt = restLine\.closedAt/);
  assert.match(functionBody('restLineForV2'), /restLoggedAt\) === closedAt/);
});

test('历史收尾不算（不然启动就补出「等了 9.5 小时」的假违规）', () => {
  // 2026-12-11 实测：进程重启后给昨天的 closure 补了一行 closed→rest=9.5h，
  // 量到的是桥接停机时间，不是她的行为。
  assert.match(src, /const PROCESS_STARTED_AT = Date\.now\(\);/);
  assert.match(functionBody('restLineForV2'), /closedAt < PROCESS_STARTED_AT/);
});
