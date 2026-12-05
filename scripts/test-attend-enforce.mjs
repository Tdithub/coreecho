/**
 * attend-gate「真门」（enforce）的判定测试。
 *
 * 契约来源：设计稿 §12（docs/CORE-CENTRIC-ARCHITECTURE.md）三条规则：
 *   1. 定时器不算信号 —— 低价值 = 没有 direct/owner/noteworthy，且判决不是 act；
 *   2. 静音优先于配额 —— 落在静音时段直接拦，不看配额；
 *   3. 配额是「放出上限」 —— 数已放行的低价值唤醒，数满继续拦。
 * 数值分布用 scripts/attend-replay.mjs 验；这里只钉语义。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAttendGate, decideAttendEnforcement, inQuietHours, computeAttendScore,
} from '../src/attend-gate.js';

const LOW = { direct: 0, noteworthy: 0, owner: 0, tick: 1, quota: 0, quotaActive: false, gap: 1, fatigue: 0 };
const DAY = new Date('2026-12-05T14:00:00+08:00').getTime();
const NIGHT = new Date('2026-12-05T02:00:00+08:00').getTime();

const decide = (over = {}) => decideAttendEnforcement({
  verdict: 'maybe',
  reason: 'backlog',
  inputs: LOW,
  config: { enforce: true },
  now: DAY,
  lastWakeAt: 0,
  history: [],
  allowHistory: [],
  ...over,
});

test('默认不接管：enforce 缺省 false，行为与今天一致', () => {
  assert.equal(normalizeAttendGate({}).enforce, false);
  assert.deepEqual(decide({ config: {} }), { block: false, why: 'enforce-off', release: false });
});

test('规则 1：定时器不算信号——maybe 也算低价值，act 才算理由', () => {
  // 只有 tick 0.15 + gap 满分 0.10 = 0.25 → maybe，但没有任何「该醒」的理由 → 低价值
  assert.equal(decide({ verdict: 'maybe' }).why, 'backlog:released', '未到放出上限时先放行并计数');
  assert.equal(decide({ verdict: 'maybe' }).release, true);
  // act = 内容值得接，不是低价值
  assert.deepEqual(decide({ verdict: 'act' }), { block: false, why: 'verdict-act', release: false });
});

test('硬触发豁免：direct / owner / noteworthy 结构上永远放行', () => {
  for (const inputs of [{ ...LOW, direct: 1 }, { ...LOW, direct: true }, { ...LOW, owner: 1 }, { ...LOW, noteworthy: 1 }]) {
    assert.deepEqual(decide({ inputs }), { block: false, why: 'direct-or-owner', release: false });
  }
});

test('默认只接管 backlog：replyCheck / proactiveCheck 不进真门', () => {
  assert.deepEqual(normalizeAttendGate({ enforce: true }).enforceReasons, ['backlog']);
  assert.deepEqual(decide({ reason: 'replyCheck' }), { block: false, why: 'reason-not-enforced', release: false });
  assert.deepEqual(decide({ reason: 'proactiveCheck' }), { block: false, why: 'reason-not-enforced', release: false });
});

test('规则 3：配额是放出上限——数已放行的低价值，数满继续拦', () => {
  const cfg = { enforce: true, enforceMaxAllowPerHour: 3, enforceMaxAllowPerDay: 12 };
  const two = [DAY - 60_000, DAY - 120_000];
  assert.equal(decide({ config: cfg, allowHistory: two }).release, true, '放个 2 次还没到上限');
  const three = [DAY - 60_000, DAY - 120_000, DAY - 180_000];
  assert.equal(decide({ config: cfg, allowHistory: three }).why, 'allow-cap-hour');
  assert.equal(decide({ config: cfg, allowHistory: three }).block, true);
  // 一天放满 12 次后，哪怕隔了很久也拦
  const dayFull = Array.from({ length: 12 }, (_, i) => DAY - (i + 1) * 90 * 60 * 1000);
  assert.equal(decide({ config: cfg, allowHistory: dayFull }).why, 'allow-cap-day');
  // 0 = 不限
  assert.equal(decide({ config: { enforce: true, enforceMaxAllowPerHour: 0, enforceMaxAllowPerDay: 0 }, allowHistory: dayFull }).release, true);
});

test('规则 2：静音优先于配额——配额已放满，夜里照样拦', () => {
  const cfg = { enforce: true, quietHours: { from: 23, to: 7, also: ['proactiveCheck'] } };
  const dayFull = Array.from({ length: 100 }, (_, i) => DAY - (i + 1) * 60 * 1000);
  // 配额早爆了，但静音判定排在配额之前：夜间正确落在静音分支
  assert.equal(decide({ config: cfg, now: NIGHT, allowHistory: dayFull }).why, 'backlog@quiet-hours');
  // 同一份配额，白天走配额分支
  assert.equal(decide({ config: cfg, now: DAY, allowHistory: dayFull }).why, 'allow-cap-hour');
  // 静音时段对定时器类一律生效，不必把每个 reason 写进 also
  assert.equal(decide({ config: cfg, now: NIGHT, reason: 'replyCheck' }).why, 'replyCheck@quiet-hours');
  // 非定时器原因、且不在 also 里 → 不受静音影响
  assert.equal(decide({ config: cfg, now: NIGHT, reason: 'history' }).why, 'reason-not-enforced');
});

test('静音时段的边界：跨零点、from==to 视为未启用', () => {
  const cfg = { enforce: true, quietHours: { from: 23, to: 7, also: ['proactiveCheck'] } };
  assert.equal(inQuietHours(normalizeAttendGate(cfg).quietHours, NIGHT), true);
  assert.equal(inQuietHours(normalizeAttendGate(cfg).quietHours, DAY), false);
  assert.equal(inQuietHours({ from: 0, to: 0, also: [] }, DAY), false);
  assert.equal(normalizeAttendGate({}).quietHours, null, '不给 quietHours 就不该静音');
});

test('刚醒过不拦：距上次唤醒不足 minGapMinutesForEnforce（防连锁静默）', () => {
  assert.equal(decide({ lastWakeAt: DAY - 5 * 60 * 1000 }).why, 'just-woke');
  assert.equal(decide({ lastWakeAt: DAY - 5 * 60 * 1000 }).release, true, '放行了就要计数');
  assert.equal(decide({ lastWakeAt: DAY - 11 * 60 * 1000 }).why, 'backlog:released');
  // lastWakeAt=0（从没醒过）不触发这条
  assert.equal(decide({ lastWakeAt: 0 }).why, 'backlog:released');
});

test('配置收口：只有严格 true 才算开，越界收敛，旧字段名兼容映射', () => {
  const cfg = normalizeAttendGate({ enforce: 'yes', enforceReasons: 'backlog', minGapMinutesForEnforce: 999, enforceMaxAllowPerHour: -1 });
  assert.equal(cfg.enforce, false, '只有严格的 true 才算开');
  assert.deepEqual(cfg.enforceReasons, ['backlog']);
  assert.equal(cfg.minGapMinutesForEnforce, 240);
  assert.equal(cfg.enforceMaxAllowPerHour, 0);
  assert.equal(normalizeAttendGate({ enforce: true, minGapMinutesForEnforce: 0 }).minGapMinutesForEnforce, 0, '0 合法：不设最小间隔');
  // 旧名字（拦的次数）映射成新名字（放的次数），不让配置变成无人读取的死键
  const legacy = normalizeAttendGate({ enforce: true, enforceMaxPerHour: 5, enforceMaxPerDay: 40 });
  assert.equal(legacy.enforceMaxAllowPerHour, 5);
  assert.equal(legacy.enforceMaxAllowPerDay, 40);
  // 默认每小时放行 5 次（面板默认值；3 次/时在真实流量下太静）
  assert.equal(normalizeAttendGate({}).enforceMaxAllowPerHour, 5);
});

test('配置面板入口：夜间静音开关 + 逗号分隔的原因都能直接落', () => {
  // 面板开关关掉时写 {enabled:false}，归一成 null（不静音），而不是「静音 0-0 点」
  assert.equal(normalizeAttendGate({ quietHours: { enabled: false, from: 23, to: 8 } }).quietHours, null);
  const on = normalizeAttendGate({ quietHours: { enabled: true, from: 23, to: 8 } }).quietHours;
  assert.deepEqual(on, { from: 23, to: 8, also: ['proactiveCheck'] });
  assert.equal(inQuietHours(on, new Date('2026-12-05T03:00:00+08:00').getTime()), true);
  // 面板「list」字段回传的是逗号串，也要能收
  assert.deepEqual(normalizeAttendGate({ enforce: true, enforceReasons: 'backlog, proactiveCheck' }).enforceReasons,
    ['backlog', 'proactiveCheck']);
});

test('判定是纯函数：不改 inputs、不改历史数组，也不受调用次数影响', () => {
  const inputs = { ...LOW };
  const history = [DAY - 1000];
  const snapshot = JSON.stringify([inputs, history]);
  decide({ inputs, history, allowHistory: history });
  decide({ inputs, history, allowHistory: history });
  assert.equal(JSON.stringify([inputs, history]), snapshot);
});

test('端到端：实时分数落 maybe/quiet 都算低价值，落 act 才不被拦', () => {
  // 只有 tick 0.15（无内容、无点名）→ p=0.25 → maybe；契约上仍是「没理由」，进真门
  const maybe = computeAttendScore({ reason: 'backlog', minutesSinceLastWake: 999 }, {});
  assert.equal(maybe.verdict, 'maybe');
  assert.equal(decide({ verdict: maybe.verdict, p: maybe.p, inputs: maybe.inputs }).why, 'backlog:released');
  // 有内容 → noteworthy → act，不进真门
  const act = computeAttendScore({ reason: 'backlog', noteworthy: true, minutesSinceLastWake: 999 }, {});
  assert.equal(act.verdict, 'act');
  assert.equal(decide({ verdict: act.verdict, p: act.p, inputs: act.inputs }).block, false);
  assert.equal(decide({ verdict: act.verdict, p: act.p, inputs: act.inputs }).why, 'verdict-act');
});
