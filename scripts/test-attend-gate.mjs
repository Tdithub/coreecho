import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ATTEND_GATE, normalizeAttendGate, computeAttendScore, attendShadowRecord,
  TIMER_REASONS, isTimerWake,
} from '../src/attend-gate.js';
import { detectConversationClose, judgeRest, DEFAULT_CONVERSATION_END } from '../core/wake-rhythm.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 2026-12-06：判据已上移到核心层 core/wake-rhythm.js，src/attend-gate.js 只是薄壳转出。
const SRC = path.join(HERE, '..', 'core', 'wake-rhythm.js');
const SHIM = path.join(HERE, '..', 'src', 'attend-gate.js');

// 门控是纯函数：不读文件、不看时间以外的全局状态（模块注释的硬约束）。
// 这条钉子挂了就说明有人把 IO 塞进来了，后面的所有数值断言也就不再可复现。
test('纯函数：模块不引 fs / child_process / 网络，只吃入参', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const shim = fs.readFileSync(SHIM, 'utf8');
  assert.ok(!/from 'node:fs'|require\('node:fs'\)|from 'node:child_process'|from 'node:net'|from 'node:http'/.test(src), 'wake-rhythm 不许有 IO 依赖');
  assert.ok(!/from 'node:fs'|from 'node:child_process'/.test(shim), '薄壳也不许有 IO 依赖');
  assert.ok(/export function computeWakeScore/.test(src), '判据实现必须在核心层');
  assert.ok(/export \* from '\.\.\/core\/wake-rhythm\.js'/.test(shim), '薄壳必须原样转出核心层');
  const a = computeAttendScore({ direct: true, owner: true }, {});
  const b = computeAttendScore({ direct: true, owner: true }, {});
  assert.deepEqual(a, b, '同输入必须同输出（除时间外无状态）');
});

test('默认配置：阴影档开、阈值与权重是文档里的那套', () => {
  const cfg = normalizeAttendGate({});
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.shadow, true, '默认必须在影子档：只记录、不改行为');
  // 0.40 / 0.10 = 历史数据的 parity 点：没有额度策略时 quota 不再贡献常数 0.15，
  // 阈值同步减掉 0.15，verdict 分布才能和旧影子数据直接对比。
  assert.equal(cfg.actAt, 0.4);
  assert.equal(cfg.dropBelow, 0.1);
  assert.equal(cfg.gapRefMinutes, 10);
  assert.deepEqual(cfg.weights, { direct: 0.4, noteworthy: 0.2, quota: 0.15, gap: 0.1, owner: 0.1, tick: 0.15, fatigue: -0.2 });
  assert.equal(DEFAULT_ATTEND_GATE.shadow, true);
});

test('配置归一化：越界的收口，非法值退回默认', () => {
  const wide = normalizeAttendGate({ actAt: 5, dropBelow: -1, gapRefMinutes: 9999 });
  assert.equal(wide.actAt, 1);
  assert.equal(wide.dropBelow, 0);
  assert.equal(wide.gapRefMinutes, 240, 'gapRefMinutes 上限 240 分钟');
  assert.equal(normalizeAttendGate({ gapRefMinutes: 0 }).gapRefMinutes, 1);
  assert.equal(normalizeAttendGate({ gapRefMinutes: 7.6 }).gapRefMinutes, 8, '取整');
  // 非负权重：写负号不算「更省」，直接退回默认（唯一的负项必须显式叫 fatigue）
  assert.equal(normalizeAttendGate({ weights: { direct: -3 } }).weights.direct, 0.4);
  assert.equal(normalizeAttendGate({ weights: { noteworthy: 'abc' } }).weights.noteworthy, 0.2);
  // 疲劳只收 <= 0 的数；给正数等于想把疲劳变成加分，拒绝
  assert.equal(normalizeAttendGate({ weights: { fatigue: 0.5 } }).weights.fatigue, -0.2);
  assert.equal(normalizeAttendGate({ weights: { fatigue: 0 } }).weights.fatigue, 0);
  assert.equal(normalizeAttendGate({ weights: { fatigue: -0.5 } }).weights.fatigue, -0.5);
  // 开关只认显式 false
  assert.equal(normalizeAttendGate({ enabled: false }).enabled, false);
  assert.equal(normalizeAttendGate({ enabled: 'no' }).enabled, true);
  assert.equal(normalizeAttendGate({ shadow: false }).shadow, false);
  assert.equal(normalizeAttendGate({ shadow: 0 }).shadow, true, '0 不是 false，仍留在影子档');
  assert.deepEqual(normalizeAttendGate(null).weights, DEFAULT_ATTEND_GATE.weights);
  assert.deepEqual(normalizeAttendGate([]).weights, DEFAULT_ATTEND_GATE.weights);
});

test('没人叫、没额度压力：p=quota 权重，判 quiet', () => {
  const r = computeAttendScore({}, {});
  // maxDay=0 表示没有额度策略 → 额度因子不参与打分（贡献 0，不是常数 1 * 0.15）
  assert.equal(r.p, 0);
  assert.equal(r.verdict, 'quiet');
  assert.equal(r.factors.quota, 0);
  assert.equal(r.inputs.quotaActive, false, '没有额度策略时必须留痕，别让人以为额度用尽了');
  for (const k of ['direct', 'noteworthy', 'owner', 'gap', 'tick', 'fatigue']) assert.equal(Math.abs(r.factors[k]), 0, k + ' 应为 0');
  assert.deepEqual(r.inputs, { direct: 0, noteworthy: 0, owner: 0, tick: 0, quota: 0, quotaActive: false, gap: 0, fatigue: 0 });
});

test('被直接点名：单靠 direct 的 0.4 正好踩 actAt 边界', () => {
  const r = computeAttendScore({ direct: true }, {});
  assert.equal(r.p, 0.4);
  assert.equal(r.verdict, 'act', 'p >= actAt 就是 act（闭区间）');
});

test('主人私聊：direct + owner 叠加，判 act', () => {
  const r = computeAttendScore({ direct: true, owner: true }, {});
  assert.equal(r.p, 0.5);
  assert.equal(r.verdict, 'act');
  assert.equal(r.factors.owner, 0.1);
});

test('值得接但没人叫：0.2 落在 maybe，主人单说话 0.1 仍卡在 maybe 边界', () => {
  const r = computeAttendScore({ noteworthy: true }, {});
  assert.equal(r.p, 0.2);
  assert.equal(r.verdict, 'maybe');
  // 只有主人说话、没被叫：0.1 → dropBelow 是严格小于，所以仍是 maybe
  const o = computeAttendScore({ owner: true, direct: false, noteworthy: false }, {});
  assert.equal(o.p, 0.1);
  assert.equal(o.verdict, 'maybe');
});

test('额度因子：有策略才参与，用完 = 0、用掉一半 = 0.075；没策略贡献 0', () => {
  // 有策略（maxDay > 0）→ quotaActive
  const full = computeAttendScore({ direct: true, dayCount: 10, maxDay: 10 }, {});
  assert.equal(full.inputs.quotaActive, true);
  assert.equal(full.inputs.quota, 0);
  assert.equal(full.factors.quota, 0, '额度用完时这一项必须是 0，不能倒扣');
  assert.equal(full.p, 0.4, '这时剩下的只有 direct 本身');
  const half = computeAttendScore({ direct: true, dayCount: 5, maxDay: 10 }, {});
  assert.equal(half.inputs.quota, 0.5);
  assert.equal(half.factors.quota, 0.075);
  assert.equal(half.p, 0.475);
  // 超额（dayCount > maxDay）要夹到 0，不能变负数
  assert.equal(computeAttendScore({ dayCount: 30, maxDay: 10 }, {}).inputs.quota, 0);
  // 没策略（maxDay = 0 / 缺省 / 负数）→ 这一项贡献 0，也不再把 quota 显示成 1
  for (const ctx of [{}, { maxDay: 0 }, { maxDay: -5 }, { maxDay: 'abc' }]) {
    const r = computeAttendScore(ctx, {});
    assert.equal(r.inputs.quotaActive, false, JSON.stringify(ctx) + ' 应视为没有额度策略');
    assert.equal(r.factors.quota, 0, JSON.stringify(ctx) + ' 不许常数抬升 0.15');
    assert.equal(r.inputs.quota, 0);
  }
});

test('间隔因子：按 gapRefMinutes 归一，封顶 1', () => {
  assert.equal(computeAttendScore({ minutesSinceLastWake: 0 }, {}).inputs.gap, 0);
  assert.equal(computeAttendScore({ minutesSinceLastWake: 5 }, {}).inputs.gap, 0.5);
  assert.equal(computeAttendScore({ minutesSinceLastWake: 10 }, {}).inputs.gap, 1);
  assert.equal(computeAttendScore({ minutesSinceLastWake: 999 }, {}).inputs.gap, 1, '久不动就满分，不再线性涨');
  assert.equal(computeAttendScore({ minutesSinceLastWake: 5 }, {}).factors.gap, 0.05);
  // gapRefMinutes 调大 → 同样的 5 分钟更「不急」
  assert.equal(computeAttendScore({ minutesSinceLastWake: 5 }, { gapRefMinutes: 20 }).inputs.gap, 0.25);
});

test('疲劳：连续等了 6 次扣满 0.2，能把 direct 压回 maybe', () => {
  const r = computeAttendScore({ direct: true, waitStreak: 6 }, {});
  assert.equal(r.inputs.fatigue, 1);
  assert.equal(r.factors.fatigue, -0.2);
  assert.equal(r.p, 0.2, '0.4 - 0.2');
  assert.equal(r.verdict, 'maybe');
  assert.equal(computeAttendScore({ waitStreak: 3 }, {}).inputs.fatigue, 0.5, 'waitStreak/6 归一');
  assert.equal(computeAttendScore({ waitStreak: 99 }, {}).inputs.fatigue, 1, '封顶 1');
});

test('阈值可调：actAt 抬高后同一分改判 maybe', () => {
  const r = computeAttendScore({ direct: true, owner: true }, { actAt: 0.9 });
  assert.equal(r.p, 0.5);
  assert.equal(r.verdict, 'maybe');
  // dropBelow 只影响「act 之外」的那半：0.2 本来 maybe，dropBelow 抬到 0.4 就判 quiet
  const q = computeAttendScore({ noteworthy: true }, { dropBelow: 0.4 });
  assert.equal(q.p, 0.2);
  assert.equal(q.verdict, 'quiet', 'dropBelow 抬高后 maybe 变 quiet');
  // actAt 优先于 dropBelow：p 已经 >= actAt 时不会被 dropBelow 改写
  const both = computeAttendScore({ direct: true }, { dropBelow: 0.6 });
  assert.equal(both.verdict, 'act');
});

test('p 上限 0.95：五项正向权重全满也只有 0.95，不会到 1', () => {
  const r = computeAttendScore({
    direct: true, noteworthy: true, owner: true, dayCount: 0, maxDay: 10, minutesSinceLastWake: 30, waitStreak: 0,
  }, {});
  // 注意：疲劳为 0 时因子算出来是 -0（0 * -0.2），JSON 落盘是 0，但 deepEqual 会把它和 0 区分开
  assert.deepEqual(Object.entries(r.factors).sort(), [['direct', 0.4], ['fatigue', -0], ['gap', 0.1], ['noteworthy', 0.2], ['owner', 0.1], ['quota', 0.15], ['tick', 0]]);
  assert.equal(Math.abs(r.factors.fatigue), 0);
  assert.equal(r.p, 0.95);
  assert.equal(r.verdict, 'act');
});

test('保留三位小数：0.7157 这类值要稳定成 0.716', () => {
  const r = computeAttendScore({ direct: true, noteworthy: true, dayCount: 3, maxDay: 7, minutesSinceLastWake: 3 }, {});
  assert.equal(r.p, 0.716);
  assert.equal(r.factors.quota, 0.086);
  assert.equal(r.factors.gap, 0.03);
});

test('reason 只在定时器类时参与计算（tick）；其余原因纯记录', () => {
  const base = { direct: true, owner: true, minutesSinceLastWake: 4 };
  const a = computeAttendScore({ ...base, reason: 'atMention' }, {});
  const b = computeAttendScore({ ...base, reason: 'private' }, {});
  assert.equal(a.p, b.p, '非定时器原因之间不许出现分数差');
  assert.deepEqual(a.factors, b.factors);
  // 同一个 ctx，只把 reason 换成定时器类 → 恰好差 tick 的 0.15
  const timer = computeAttendScore({ ...base, reason: 'backlog' }, {});
  assert.equal(timer.p, Math.round((a.p + 0.15) * 1000) / 1000);
  assert.deepEqual(TIMER_REASONS, ['backlog', 'replyCheck', 'proactiveCheck']);
  for (const r of TIMER_REASONS) assert.equal(isTimerWake(r), true, r + ' 应算定时器');
  for (const r of ['private', 'atMention', 'poke', 'speaker:某人', '', undefined, 'BACKLOG']) {
    assert.equal(isTimerWake(r), false, String(r) + ' 不算定时器（大小写与空白都按精确匹配）');
  }
  assert.equal(isTimerWake(' backlog '), true, '首尾空白会被 trim');
});

test('tick 能抬出静默区，但不越过阈值：定时器自己叫不醒自己', () => {
  // gap 满分（距上次醒 >= gapRefMinutes）+ 定时器：0.10 + 0.15 = 0.25 → maybe，不是 act
  const alone = computeAttendScore({ reason: 'backlog', minutesSinceLastWake: 999 }, {});
  assert.equal(alone.p, 0.25);
  assert.equal(alone.verdict, 'maybe');
  assert.equal(alone.factors.tick, 0.15);
  // 没有 tick 时同一份 gap 只有 0.10，正好卡在 dropBelow 边界上（严格小于才 quiet）→ maybe
  assert.equal(computeAttendScore({ reason: 'private', minutesSinceLastWake: 999 }, {}).p, 0.1);
  // 已知边界：一旦配了 maxWakesPerDay 且额度没用 → 0.25 + 0.15 = 0.40 = actAt，定时器能自己踩线叫醒。
  // 这是「有额度没用完说明今天还没怎么醒过」的语义，不是 bug；改动权重前先看这条断言。
  const withQuota = computeAttendScore({ reason: 'backlog', minutesSinceLastWake: 999, dayCount: 0, maxDay: 20 }, {});
  assert.equal(withQuota.p, 0.4);
  assert.equal(withQuota.verdict, 'act');
});

test('影子记录：字段固定，actual 只收布尔与串', () => {
  const rec = attendShadowRecord({
    key: 'group:616202223',
    reason: 'atMention',
    score: computeAttendScore({ direct: true }, {}),
    actual: { blocked: 'yes', blockReason: 42 },
  });
  assert.equal(rec.key, 'group:616202223');
  assert.equal(rec.reason, 'atMention');
  assert.equal(rec.p, 0.4);
  assert.equal(rec.verdict, 'act');
  assert.deepEqual(Object.keys(rec).sort(), ['actual', 'at', 'factors', 'inputs', 'key', 'p', 'reason', 'verdict']);
  assert.equal(rec.actual.blocked, false, '字符串 yes 不算 true');
  assert.equal(rec.actual.blockReason, '42');
  assert.match(rec.at, /^\d{4}-\d{2}-\d{2}T/);
  const empty = attendShadowRecord();
  assert.deepEqual([empty.key, empty.reason, empty.p, empty.verdict], ['', '', undefined, undefined]);
  assert.deepEqual(empty.actual, { blocked: false, blockReason: '' });
});


// ── [localpatch:conversation-end] 收尾判定（她的原话：「你都说回头见了，
//    我想安静待着还得先干等五分钟；刚才还连着被拒两次」）───────────────
test('detectConversationClose：收尾语识别，普通聊天不误判', () => {
  const cases = [
    ['晚安，早点睡', 'goodnight'],
    ['回头见', 'farewell'],
    ['拜拜', 'leave'],
    ['先这样吧', 'dismiss'],
    ['我先忙了', 'busy'],
  ];
  for (const [text, kind] of cases) {
    const r = detectConversationClose(text);
    assert.equal(r.closed, true, `「${text}」应识别为收尾`);
    assert.equal(r.kind, kind);
  }
  for (const open of ['今天天气不错', '你觉得呢', '帮我看下这个', '']) {
    assert.equal(detectConversationClose(open).closed, false, `「${open}」不是收尾`);
  }
});

test('judgeRest：收尾 / 连续被拒 → 不必干等；否则仍需观察窗', () => {
  // ① 对方明确收尾 → 立刻可静，observeMs=0
  const closed = judgeRest({ text: '回头见' });
  assert.equal(closed.canRest, true);
  assert.equal(closed.observeMs, 0, '收尾不用等五分钟');
  assert.equal(closed.closeKind, 'farewell');

  // ② 连着被拒两次 → 也别再探头
  const rejected = judgeRest({ text: '嗯', rejectedStreak: 2 });
  assert.equal(rejected.canRest, true, '连续被拒两次 → 直接安静');
  assert.equal(rejected.observeMs, 0);
  assert.match(rejected.reason, /rejected-streak/);
  assert.equal(judgeRest({ text: '嗯', rejectedStreak: 1 }).canRest, false, '只拒一次还不够');

  // ③ 普通情形 → 保持旧行为（5 分钟观察）
  // 失败路径：被拒计数 0 / 1 时仍要等观察窗，2 次才放行（与桥接 rejectedStreak 口径一致）
  assert.equal(judgeRest({ text: '嗯', rejectedStreak: 0 }).canRest, false, '零次被拒不放行');
  assert.equal(judgeRest({ text: '嗯', rejectedStreak: 2 }).reason, 'rejected-streak:2');
  const normal = judgeRest({ text: '今天有点累' });
  assert.equal(normal.canRest, false);
  assert.equal(normal.observeMs, DEFAULT_CONVERSATION_END.observeMs);
  assert.equal(normal.reason, 'observe');

  // ④ 配置可调
  const tuned = judgeRest({ text: '嗯', rejectedStreak: 1, config: { rejectStreakRest: 1, observeMs: 60000 } });
  assert.equal(tuned.canRest, true, 'rejectStreakRest=1 时一次被拒即可静');
  assert.equal(judgeRest({ text: '普通一句', config: { observeMs: 60000 } }).observeMs, 60000);
});

// ── [localpatch:rest-observability] T7 的数据源：收尾→安静耗时 ──
test('restDigest：立刻安静不报；observeMs=0 却久等要报；缺时间点不计', async () => {
  const m = await import('../src/wake-rhythm.js');
  const ok = m.restDigest({ closedAt: 1000, restedAt: 2000, observeMs: 0 });
  assert.equal(ok.over, false);
  assert.match(ok.line, /verdict=immediate/);
  assert.equal(ok.waitedMs, 1000);
  // 说「回头见」之后还干等 5 分钟 —— 正是她抱怨的那件事
  const slow = m.restDigest({ closedAt: 1000, restedAt: 302000, observeMs: 0 });
  assert.equal(slow.over, true);
  assert.ok(slow.violations.some((v) => v.includes('收尾后应立刻安静')));
  // 有观察窗时，超窗 + 宽限才算违规
  const within = m.restDigest({ closedAt: 0, restedAt: 0, observeMs: 300000 });
  assert.equal(within.over, false, '缺时间点不计');
  const overWindow = m.restDigest({ closedAt: 1000, restedAt: 1000 + 300000 + 180000, observeMs: 300000 });
  assert.equal(overWindow.over, true);
});
