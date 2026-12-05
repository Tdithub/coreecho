/**
 * attend-gate「真门」（enforce）的判定测试。
 *
 * 真门是 2026-12-05 才接上的：影子只记录，enforce 才拦。
 * 这里钉的是「什么情况下允许拦」，不是数值分布——分布用 scripts/attend-replay.mjs 验。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAttendGate, decideAttendEnforcement, inQuietHours, computeAttendScore,
} from '../src/attend-gate.js';

const QUIET = { direct: 0, noteworthy: 0, owner: 0, tick: 1, quota: 0, quotaActive: false, gap: 1, fatigue: 0 };
const DAY = new Date('2026-12-05T14:00:00+08:00').getTime();
const NIGHT = new Date('2026-12-05T02:00:00+08:00').getTime();

const decide = (over = {}) => decideAttendEnforcement({
  verdict: 'quiet',
  reason: 'backlog',
  inputs: QUIET,
  config: { enforce: true },
  now: DAY,
  lastWakeAt: 0,
  history: [],
  ...over,
});

test('默认不接管：enforce 缺省为 false，行为与今天一致', () => {
  assert.equal(normalizeAttendGate({}).enforce, false);
  const d = decide({ config: {} });
  assert.deepEqual(d, { block: false, why: 'enforce-off' });
});

test('默认只拦 backlog：replyCheck / proactiveCheck 白天仍放行', () => {
  assert.deepEqual(normalizeAttendGate({ enforce: true }).enforceReasons, ['backlog']);
  assert.equal(decide().block, true);
  assert.equal(decide().why, 'backlog:quiet');
  assert.deepEqual(decide({ reason: 'replyCheck' }), { block: false, why: 'reason-not-enforced' });
  assert.deepEqual(decide({ reason: 'proactiveCheck' }), { block: false, why: 'reason-not-enforced' });
});

test('有人点名 / 主人说话：结构上永远放行', () => {
  for (const inputs of [{ ...QUIET, direct: 1 }, { ...QUIET, direct: true }, { ...QUIET, owner: 1 }]) {
    assert.deepEqual(decide({ inputs }), { block: false, why: 'direct-or-owner' });
  }
});

test('只有低价值才拦：act / maybe 且未配 enforceBelow 时一律放行', () => {
  assert.deepEqual(decide({ verdict: 'act' }), { block: false, why: 'not-low-value' });
  assert.deepEqual(decide({ verdict: 'maybe' }), { block: false, why: 'not-low-value' });
  // enforceBelow 打开后，maybe 但 p 低于门槛也算低价值（tick 把定时器抬进 maybe 区，只认 quiet 会空转）
  const cfg = { enforce: true, enforceBelow: 0.25 };
  assert.equal(decide({ verdict: 'maybe', p: 0.2, config: cfg }).block, true);
  assert.equal(decide({ verdict: 'maybe', p: 0.25, config: cfg }).block, false, '等于门槛不放行拦截');
  assert.equal(decide({ verdict: 'quiet', config: cfg }).block, true, 'quiet 不看 p');
});

test('刚醒过不拦：距上次唤醒不足 minGapMinutesForEnforce', () => {
  assert.equal(decide({ lastWakeAt: DAY - 5 * 60 * 1000 }).why, 'just-woke');
  assert.equal(decide({ lastWakeAt: DAY - 11 * 60 * 1000 }).block, true);
  // lastWakeAt=0（从没醒过）不触发这条，否则新会话永远不拦。
  assert.equal(decide({ lastWakeAt: 0 }).block, true);
});

test('节流：每小时 / 每天上限到了就放行', () => {
  const hourHit = [DAY - 1, DAY - 2, DAY - 3].map(Number);
  assert.equal(decide({ history: hourHit }).why, 'hour-cap');
  assert.equal(decide({ history: hourHit.slice(0, 2) }).block, true, '两次还没到 3 次上限');
  const dayHit = Array.from({ length: 20 }, (_, i) => DAY - (i + 1) * 60 * 60 * 1000);
  assert.equal(decide({ history: dayHit }).why, 'day-cap');
  // 0 = 不限
  assert.equal(decide({ history: dayHit, config: { enforce: true, enforceMaxPerDay: 0, enforceMaxPerHour: 0 } }).block, true);
});

test('静音时段：支持跨零点，also 里的原因在该时段同样被拦', () => {
  const cfg = { enforce: true, quietHours: { from: 23, to: 7, also: ['proactiveCheck'] } };
  assert.equal(inQuietHours(normalizeAttendGate(cfg).quietHours, NIGHT), true);
  assert.equal(inQuietHours(normalizeAttendGate(cfg).quietHours, DAY), false);
  assert.equal(decide({ reason: 'proactiveCheck', config: cfg, now: NIGHT }).why, 'proactiveCheck@quiet-hours');
  assert.equal(decide({ reason: 'proactiveCheck', config: cfg, now: DAY }).block, false);
  // from == to 视为未启用，避免「配错成 0-0 就全天静音」
  assert.equal(inQuietHours({ from: 0, to: 0, also: [] }, DAY), false);
  assert.equal(normalizeAttendGate({}).quietHours, null, '不给 quietHours 就不该静音');
});

test('配置收口：非法值回落，越界收敛', () => {
  const cfg = normalizeAttendGate({ enforce: 'yes', enforceReasons: 'backlog', minGapMinutesForEnforce: 999, enforceMaxPerHour: -1 });
  assert.equal(cfg.enforce, false, '只有严格的 true 才算开');
  assert.deepEqual(cfg.enforceReasons, ['backlog']);
  assert.equal(cfg.minGapMinutesForEnforce, 240);
  assert.equal(cfg.enforceMaxPerHour, 0);
  assert.equal(normalizeAttendGate({ enforce: true, minGapMinutesForEnforce: 0 }).minGapMinutesForEnforce, 0, '0 合法：不设最小间隔');
});

test('判定是纯函数：不改 inputs，也不受调用次数影响', () => {
  const inputs = { ...QUIET };
  const snapshot = JSON.parse(JSON.stringify(inputs));
  decide({ inputs });
  decide({ inputs });
  assert.deepEqual(inputs, snapshot);
});

test('端到端：实时分数落 quiet 才会被拦，maybe 不会', () => {
  // 只有 tick 0.15（无内容、无点名）→ p=0.15 → maybe，不该拦
  const maybe = computeAttendScore({ reason: 'backlog', minutesSinceLastWake: 999 }, {});
  assert.equal(maybe.verdict, 'maybe');
  assert.equal(decide({ verdict: maybe.verdict, p: maybe.p, inputs: maybe.inputs }).block, false);
  // 连续等待把疲劳拉满（waitStreak 6 → −0.20）→ p=0.15-0.20 → 落 quiet（夹到 0），该拦
  const quiet = computeAttendScore({ reason: 'backlog', minutesSinceLastWake: 0, waitStreak: 6 }, {});
  assert.equal(quiet.verdict, 'quiet');
  assert.equal(decide({ verdict: quiet.verdict, p: quiet.p, inputs: quiet.inputs }).block, true);
});
