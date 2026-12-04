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

test('窗口外的高危不算、关掉机制退回旧行为', () => {
  const events = [{ kind: 'oom', at: now - 2 * 3600 * 1000 }]; // 2 小时前，窗口 1 小时
  assert.equal(emergencyState({ config: {}, events, now }).off, false);
  assert.equal(emergencyState({ config: { enabled: false }, events, now }).reason, 'disabled');
});
