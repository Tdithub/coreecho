/**
 * scripts/test-digest-wiring.mjs — T7/T9 的**接线**测试（判据本身不在这里测）。
 *
 * 分工：core 的 `restDigest` / `stageDigest` 由 test-attend-gate.mjs 与
 * test-memory-stage.mjs 守（它们的判据、宽限、采样都在那边）；这里只守
 * 「桥接与插件有没有把事实喂进去、有没有按 core 的结论决定打不打」。
 *
 * 为什么单独一条：T1 那次教训是「数据源没有出口，验收永远没数据」，而这次
 * 更细——core 把 digest 写好了、桥接只差一行调用，看起来「做完了」，
 * 实际日志里一个字都不会出现。这层接线没有任何东西会替它喊。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

async function withHarness(fn, config = {}) {
  const h = await bridgeHarness({ config, files: {} });
  try {
    h.setMode('reserved2');
    return await fn(h);
  } finally {
    await h.close();
  }
}

const NOW = 1_700_000_000_000;

/** 一条「对方已经明确收尾」的会话状态：判据会给出 canRest=true / observeMs=0。 */
function closedState({ closedAgoMs = 1000, rejected = 0 } = {}) {
  return {
    closure: { at: NOW - closedAgoMs, reason: 'natural' },
    rejectedStreak: rejected,
    recentMessages: [{ isSelf: false, tail: '回头见', at: NOW - closedAgoMs }],
  };
}

test('T7 接线：没有收尾记录就不编一行（缺时间点这条没法算）', async () => {
  await withHarness(async (h) => {
    assert.equal(h.restLineForV2({}, NOW), null);
    assert.equal(h.restLineForV2({ recentMessages: [{ isSelf: false, tail: '晚安' }] }, NOW), null);
  });
});

test('T7 接线：收尾后立刻安静 → verdict=immediate，不报违规', async () => {
  await withHarness(async (h) => {
    const out = h.restLineForV2(closedState({ closedAgoMs: 1000 }), NOW);
    assert.ok(out, '有收尾记录就必须给出这一行');
    assert.match(out.line, /^\[rest\] closed→rest=1000ms observeMs=0 rejected=0 verdict=immediate$/);
    assert.equal(out.over, false, '1 秒内安静不该被当成违规');
  });
});

test('T7 接线：收尾后干等了 200 秒 → 按 core 的判据报警（她抱怨的那件事）', async () => {
  await withHarness(async (h) => {
    const out = h.restLineForV2(closedState({ closedAgoMs: 200_000 }), NOW);
    assert.equal(out.over, true);
    assert.match(out.violations[0], /observeMs=0 却等了 200s/);
    assert.match(out.line, /verdict=waited/);
  });
});

test('T7 接线：同一个收尾只记一次（定时器续期/重挂不许重复刷行）', async () => {
  await withHarness(async (h) => {
    const st = closedState();
    const first = h.restLineForV2(st, NOW);
    assert.ok(first);
    // 桥接拿到这一行后会把 restLoggedAt 盖成这一条的 closedAt（setupSleepTimerV2 里那一行）。
    st.restLoggedAt = first.closedAt;
    assert.equal(h.restLineForV2(st, NOW + 60_000), null, '同一条收尾第二次必须返回 null');
    // 新的收尾 = 新的时间点 → 可以再记一次。
    st.closure = { at: NOW + 120_000, reason: 'natural' };
    assert.ok(h.restLineForV2(st, NOW + 121_000));
  });
});

test('T7 接线：没说过收尾时观察窗仍按配置算（不假装 0）', async () => {
  await withHarness(async (h) => {
    const st = {
      closure: { at: NOW - 1000, reason: 'natural' },
      rejectedStreak: 0,
      recentMessages: [{ isSelf: false, tail: '今天有点累' }],
    };
    const out = h.restLineForV2(st, NOW);
    assert.ok(out);
    assert.match(out.line, /observeMs=300000/);
    assert.equal(out.over, false, '刚收尾就安静，等多久都不算超窗');
  });
});

test('T7 接线：落点在两条定时器分支之前（远未来续期也要记一行）', () => {
  const src = read('src/bridge.js');
  const call = src.indexOf('const restLine = restLineForV2(st);');
  assert.ok(call > 0, 'restLineForV2 必须真的被调到');
  const farFuture = src.indexOf('const MAX_TIMEOUT_MS = 100009;');
  assert.ok(farFuture > 0);
  assert.ok(call < farFuture,
    '落点必须在 MAX_TIMEOUT 分支之前：真机收尾后冷却 20 分钟 > 100 秒步长，只走远未来续期分支，落在后面一行都不出（2026-12-10 实测踩过）');
  assert.match(src, /st\.restLoggedAt = restLine\.closedAt;/, '同一次收尾要去重，靠 restLoggedAt');
});

test('T9 接线：插件真的调了 core 的 stageDigest，且带 records 分母', async () => {
  const src = read('plugins/coreecho/lib/memory-card.js');
  assert.match(src, /import \{[^}]*stageDigest[^}]*\} from '\.\.\/\.\.\/\.\.\/core\/index\.js\?rev=/,
    'stageDigest 必须从 core/index.js 门面进（直连 core/memory-stage.js 会被 rev-sync 判跨层）');
  assert.match(
    src,
    /stageDigest\(\s*(?:\/\/[^\n]*\n\s*)*\{ \.\.\.\(result\.stage \|\| \{\}\), readyToRise: readyCount\.ready \},/,
    'stamp 用 result.stage（再叠 readyToRise）——和 core 里 promoted/records 同一个分母',
  );
  assert.match(src, /\{ records: (?:\(result\.card\?\.records \|\| \[\]\)\.length|cardRecords\.length)/,
    '分母用本轮落盘后的条数');
  // [localpatch:t9-ready-wire] 2026-12-11：开发侧把 countReadyToRise 写好也没人调用——
  //   ready 是「阈值要不要动」的唯一数字依据，接不上就等于这轮观测白做。
  assert.match(src, /countReadyToRise\(result\.card, \{ cfg: /,
    'ready 必须由插件每轮算（纯读），并且喂给 stageDigest 的 stamp');
  // [localpatch:t9-head] 2026-12-11：真机 promoted/demoted 全 0 读不出「安静」还是「推不动」，
  //   所以接线里必须把 staging 的最高 W 也喂进去；head 缺了等于又把结论藏回日志里。
  assert.match(src, /headW/, '必须把 staging 最高 W 传给 stageDigest（否则 promoted=0 没法判因）');
  assert.match(src, /digest\.over \|\| moved \|\| stageTicks === 1 \|\| stageTicks % 20 === 0/,
    '超阈值立刻打 / 有升降立刻打 / 启动第一轮给基线 / 其余每 20 轮采样，不许改成纯静默');
  assert.match(src, /const moved = result\.stage\?\.changed === true/,
    '「有升降」必须从 stage 结算结果里读，别自己按前后卡 diff 复算');
});

test('T9 接线：core 的 stage 返回值带 proposed（否则日志永远显示 proposed=0）', () => {
  const src = read('core/memory-card.js');
  assert.match(src, /proposed: stageStamp\.proposed,/);
  const facade = read('core/index.js');
  assert.match(facade, /stageDigest,/);
});

test('T9 接线：stage 关着时说「disabled」，不许假装 0', () => {
  const src = read('core/memory-stage.js');
  assert.match(src, /\[stage\] disabled（stage\.enabled 不是 true，分层没在跑）/);
});
