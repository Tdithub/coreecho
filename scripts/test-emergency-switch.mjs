import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmergencyConfig, countHighRisk, emergencyState } from '../src/emergency-switch.js';

const now = 1700000000000;

test('手动一键全断', () => {
  assert.equal(emergencyState({ config: { manualOff: true }, now }).off, true);
  assert.equal(emergencyState({ config: { manualOff: true }, now }).reason, 'manual');
});

test('高危事件窗口内达阈值 → 自动熔断', () => {
  const events = [
    { kind: 'oom', at: now - 1000 },
    { kind: 'sensitive-leak', at: now - 2000 },
    { kind: 'regex-loop', at: now - 3000 },
  ];
  assert.equal(countHighRisk(events, { windowMs: 3600 * 1000, now }), 3);
  assert.equal(emergencyState({ config: { autoTrip: true, highRiskThreshold: 3 }, events, now }).off, true);
  assert.equal(emergencyState({ config: {}, events, now }).reason, 'auto-trip');
});

test('普通错误不算高危，不熔断', () => {
  const events = [{ kind: 'network-error', at: now - 1000 }];
  assert.equal(countHighRisk(events, { windowMs: 3600 * 1000, now }), 0);
  assert.equal(emergencyState({ config: {}, events, now }).off, false);
});

test('ISO 字符串时间戳也要算进窗口（真实账本来自降级日志）', () => {
  // 回归点：countHighRisk 曾用 Number(e.at) 取时间，而 degradation-log 落盘写的是
  // '2026-12-04T02:00:00.000Z' 这种 ISO 字符串 → Number() 得 NaN → 判成 0
  // → 读回真实日志后 autoTrip 永远不触发，而单测全用数字 at 所以一直是绿的。
  const at = (offsetMs) => new Date(now - offsetMs).toISOString();
  const events = [
    { kind: 'oom', at: at(1000) },
    { kind: 'sensitive-leak', at: at(2000) },
    { kind: 'crash-loop', at: at(3000) },
  ];
  assert.equal(countHighRisk(events, { windowMs: 3600 * 1000, now }), 3);
  assert.equal(emergencyState({ config: {}, events, now }).reason, 'auto-trip');
  // 窗口外的 ISO 事件仍不算
  assert.equal(countHighRisk([{ kind: 'oom', at: at(2 * 3600 * 1000) }], { windowMs: 3600 * 1000, now }), 0);
  // 坏时间戳当作不在窗口内，不能抛
  assert.equal(countHighRisk([{ kind: 'oom', at: 'not-a-date' }], { windowMs: 3600 * 1000, now }), 0);
});

test('窗口外的高危不算、关掉机制退回旧行为', () => {
  const events = [{ kind: 'oom', at: now - 2 * 3600 * 1000 }]; // 2 小时前，窗口 1 小时
  assert.equal(emergencyState({ config: {}, events, now }).off, false);
  assert.equal(emergencyState({ config: { enabled: false }, events, now }).reason, 'disabled');
});
