// test-surface-qq.mjs · QQ 表面适配器（Phase 3 第二个真适配器）的守卫
//
// 守五件事（比桌宠多一条，多的那条是 QQ 特有的）：
//   1. 能力是子集：QQ 今天只会 send_text，不许「支持」引用回复/图片（假能力比没能力更坏）。
//   2. **目标只能来自事件**：`ref.conversationKey` 必须是 `group:<数字>` / `private:<数字>`；
//      拿不到就 wait。发错群的代价不是重试能补的。
//   3. 三类事件分得清：in 才回，out（她自己的话）与 seed（记忆种子）都不回。
//   4. 群聊不许被当成私聊：venue 透传；事件没给时按会话键推，绝不默认 private。
//   5. 失败必须可见：不支持的动作 / 目标不合法 / 空文本 / 没接通道 / 被抑制 / 发送失败，
//      六种都要 ok:false + code + hint。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { SURFACE_ACTION_TYPES } from '../surface/contract.js';
import { QQ_ACTION_TYPES, SURFACE_ACTION_SUBSETS } from '../surface/adapters/constants.js';
import { createQqAdapter, isValidQqTarget, QQ_ADAPTER_VERSION, QQ_TARGET_RE } from '../surface/adapters/qq.js';
import { createSurfaceRuntime } from '../surface/index.js';
import { resolveRuntimePaths } from '../runtime/paths.js';
import { createBrainline } from '../src/brainline.js?rev=20261203-v12-memory';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 一条 QQ 脑线记录长什么样（字段名照 src/brainline.js 的 KEEP_KEYS 抄）。 */
function brainlineEvent(over = {}) {
  return {
    v: 1, id: 'ev_qq000001', at: '2026-12-02T00:00:00.000Z', ts: 1_764_620_800_000, dir: 'in',
    surface: 'qq', kind: 'message', venue: 'semi-public', who: 'group:12345', relation: 1,
    text: '谁在？', gist: '', textDropped: false,
    e: { Vp: 0, Vn: 0, A: 0, label: 'calm' }, p: {}, attn: 0.5,
    ref: { conversationKey: 'group:12345', cardId: '', originalAt: '' },
    ...over,
  };
}

function waitFor(id = 'ev_qq000001', conversationKey = 'group:12345', venue = 'semi-public') {
  return [{ type: 'wait', meta: { brainlineId: id, conversationKey, venue } }];
}

// ── 1. 能力子集 ────────────────────────────────────────────────
test('能力子集：QQ 只会 send_text，且子集必须落在全集里', () => {
  assert.equal(QQ_ADAPTER_VERSION, 1);
  assert.deepEqual([...QQ_ACTION_TYPES], ['send_text']);
  for (const type of QQ_ACTION_TYPES) {
    assert.ok(SURFACE_ACTION_TYPES.includes(type), `子集里的 ${type} 不在全集里 —— 那是空头支票`);
  }
  assert.equal(SURFACE_ACTION_SUBSETS.qq, QQ_ACTION_TYPES);
  // 没登记的动作不许悄悄支持：reply 需要 message_id，脑线的 KEEP_KEYS 里没有
  assert.ok(!QQ_ACTION_TYPES.includes('reply'), 'reply 要引用目标，脑线给不出，别假装会');
});

test('会话键校验：只认 group:<数字> / private:<数字>', () => {
  assert.ok(isValidQqTarget('group:12345'));
  assert.ok(isValidQqTarget('private:10001'));
  assert.ok(isValidQqTarget('  group:7  '), '首尾空白应被容忍（trim 后再判）');
  for (const bad of ['', 'pet:coo', 'group:', 'group:abc', 'group:12a', 'group', 'private:-1', 'group:1:2', '12345']) {
    assert.ok(!isValidQqTarget(bad), `${JSON.stringify(bad)} 不该被认为是合法会话键`);
  }
  assert.equal(QQ_TARGET_RE.source, '^(group|private):[0-9]+$');
});

// ── 2. envelope：只搬字段 + venue 兜底规则 ──────────────────────
test('envelope：字段原样搬运，venue 透传', () => {
  const adapter = createQqAdapter();
  const patch = adapter.envelope(brainlineEvent());
  assert.equal(patch.text, '谁在？');
  assert.equal(patch.venue, 'semi-public', '群聊就是 semi-public，不许被抹成 private');
  assert.equal(patch.kind, 'message');
  assert.equal(patch.who, 'group:12345');
  assert.equal(patch.relation, 1);
  assert.equal(patch.context.brainlineId, 'ev_qq000001');
  assert.equal(patch.context.conversationKey, 'group:12345');
  assert.equal(patch.context.dir, 'in');
  // 私聊事件
  assert.equal(adapter.envelope(brainlineEvent({ venue: 'private' })).venue, 'private');
  // 缺字段不炸
  const bare = adapter.envelope({ text: 'hi' });
  assert.equal(bare.ts, undefined);
  assert.equal(bare.relation, null);
});

test('envelope：事件没给 venue 时按会话键推，绝不默认成 private', () => {
  const adapter = createQqAdapter();
  assert.equal(adapter.envelope(brainlineEvent({ venue: '', ref: { conversationKey: 'group:9' } })).venue, 'semi-public');
  assert.equal(adapter.envelope(brainlineEvent({ venue: '', ref: { conversationKey: 'private:9' } })).venue, 'private');
  // 推不出来就别写这个键，交给 core 的 normalizeEnvelope 兜底（而不是我们自己写个 private）
  const unknown = adapter.envelope(brainlineEvent({ venue: '', ref: { conversationKey: 'x:1' } }));
  assert.ok(!('venue' in unknown), '推不出 venue 时不该硬塞一个，尤其不该塞 private');
});

// ── 3. plan：三条早退 + 一个正常路径 ────────────────────────────
test('plan：入站 + 合法目标 + 核心给了话 → 发到那条会话', () => {
  const adapter = createQqAdapter();
  const out = adapter.plan({ decision: { say: '  在的  ' } }, brainlineEvent());
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'send_text');
  assert.equal(out[0].target, 'group:12345', 'target 必须是那条事件原本的会话，不是随便一个');
  assert.equal(out[0].text, '在的', '首尾空白去掉，正文一个字不改');
  assert.equal(out[0].meta.brainlineId, 'ev_qq000001');
  assert.equal(out[0].meta.venue, 'semi-public');

  // 私聊事件发到私聊
  const priv = adapter.plan({ decision: { say: '好' } }, brainlineEvent({ venue: 'private', ref: { conversationKey: 'private:10001' } }));
  assert.equal(priv[0].target, 'private:10001');
});

test('plan：out（她自己的话）与 seed（记忆种子）都不回，避免回声与自说自话', () => {
  const adapter = createQqAdapter();
  assert.deepEqual(adapter.plan({ decision: { say: '我自己刚说的' } }, brainlineEvent({ dir: 'out' })), waitFor());
  assert.deepEqual(adapter.plan({ decision: { say: '被想起来的旧事' } }, brainlineEvent({ dir: 'seed' })), waitFor());
});

test('plan：拿不到合法会话目标就 wait（发不到对的地方就不发）', () => {
  const adapter = createQqAdapter();
  const verdict = { decision: { say: '在的' } };
  for (const key of ['', 'group:abc', 'pet:coo', 'topic:1']) {
    assert.deepEqual(
      adapter.plan(verdict, brainlineEvent({ ref: { conversationKey: key } })),
      waitFor('ev_qq000001', key),
      `会话键 ${JSON.stringify(key)} 不合法时应该 wait`,
    );
  }
});

test('plan：核心没给话就 wait；compose 可以补「说什么」，抛错只留痕不挂', () => {
  const adapter = createQqAdapter();
  assert.deepEqual(adapter.plan({ decision: { lean: '趋近' } }, brainlineEvent()), waitFor());
  assert.deepEqual(adapter.plan({}, brainlineEvent()), waitFor());
  assert.deepEqual(adapter.plan(null, brainlineEvent()), waitFor());

  const composed = createQqAdapter({ compose: (verdict, event) => `回应：${event.text}` });
  assert.equal(composed.plan({}, brainlineEvent())[0].text, '回应：谁在？');

  const lines = [];
  const broken = createQqAdapter({
    compose: () => { throw new Error('模型挂了'); },
    log: (m) => lines.push(String(m)),
  });
  assert.deepEqual(broken.plan({}, brainlineEvent()), waitFor());
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes('compose 抛错'), lines[0]);

  assert.deepEqual(createQqAdapter({ compose: () => '' }).plan({}, brainlineEvent()), waitFor());
  assert.deepEqual(createQqAdapter({ compose: () => 42 }).plan({}, brainlineEvent()), waitFor());
});

// ── 4. execute：六种失败都必须可见 ──────────────────────────────
test('execute 六种失败都要 ok:false + code + hint（静默失败不算成功）', async () => {
  const adapter = createQqAdapter();

  const badType = await adapter.execute({ type: 'reply', surface: 'qq', target: 'group:1', text: '在' });
  assert.equal(badType.ok, false);
  assert.equal(badType.code, 'qq.action-unsupported');
  assert.ok(badType.hint.includes('send_text'), badType.hint);

  for (const bad of ['', 'pet:coo', 'group:abc']) {
    const res = await adapter.execute({ type: 'send_text', surface: 'qq', target: bad, text: '在' });
    assert.equal(res.ok, false, `target=${JSON.stringify(bad)} 应该被拒`);
    assert.equal(res.code, 'qq.target-invalid');
    assert.ok(res.hint.includes('group:<纯数字群号>'), res.hint);
  }

  const empty = await adapter.execute({ type: 'send_text', surface: 'qq', target: 'group:1', text: '   ' });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'qq.text-empty');

  const unwired = await adapter.execute({ type: 'send_text', surface: 'qq', target: 'group:1', text: '在' });
  assert.equal(unwired.ok, false);
  assert.equal(unwired.code, 'qq.send-unwired');
  assert.ok(unwired.hint.includes('sendToQQ'), 'hint 要指名去哪接通道');

  const suppressed = createQqAdapter({ send: async () => ({ ok: true, suppressed: true }) });
  const sup = await suppressed.execute({ type: 'send_text', surface: 'qq', target: 'group:1', text: '在' });
  assert.equal(sup.ok, false, '被抑制 ≠ 发出去了');
  assert.equal(sup.code, 'qq.send-suppressed');
  assert.ok(sup.hint.includes('不是故障'), sup.hint);

  const failing = createQqAdapter({ send: async () => ({ ok: false, error: '连接被关闭' }) });
  const failed = await failing.execute({ type: 'send_text', surface: 'qq', target: 'group:1', text: '在' });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'qq.send-failed');
  assert.equal(failed.error, '连接被关闭');

  // 什么都不返回 = 没说发成功（bridge 的 sendToQQ 就是 resolve undefined）
  const silent = createQqAdapter({ send: async () => undefined });
  const quiet = await silent.execute({ type: 'send_text', surface: 'qq', target: 'group:1', text: '在' });
  assert.equal(quiet.ok, false);
  assert.equal(quiet.code, 'qq.send-failed');
});

test('execute 成功路径：把 key 与正文原样交给通道', async () => {
  const seen = [];
  const adapter = createQqAdapter({
    send: async (key, text) => { seen.push({ key, text }); return { ok: true }; },
  });
  const res = await adapter.execute({ type: 'send_text', surface: 'qq', target: 'group:12345', text: '在的' });
  assert.equal(res.ok, true);
  assert.equal(res.sent, true);
  assert.equal(res.target, 'group:12345');
  assert.deepEqual(seen, [{ key: 'group:12345', text: '在的' }]);

  // 兼容 sendToCoo 风格的 {sent:true}
  const alt = createQqAdapter({ send: async () => ({ sent: true }) });
  assert.equal((await alt.execute({ type: 'send_text', surface: 'qq', target: 'group:1', text: '在' })).ok, true);
});

// ── 5. 端到端：三类事件混在一条脑线里 ───────────────────────────
test('端到端：一条入站发出去，out/seed 落成 wait（异步真被 await）', async () => {
  const sent = [];
  const adapter = createQqAdapter({
    send: async (key, text) => { sent.push([key, text]); return { ok: true }; },
  });
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => [
      brainlineEvent(),
      brainlineEvent({ id: 'ev_qq000002', dir: 'out', text: '她说的话', ref: { conversationKey: 'group:12345' } }),
      brainlineEvent({ id: 'ev_qq000003', dir: 'seed', text: '很久以前的事', ref: { conversationKey: 'group:12345' } }),
    ],
    decide: (env) => (env.text === '谁在？' ? { decision: { say: '在的' } } : {}),
  });

  const res = await rt.pump();
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.counts.events, 3);
  assert.equal(res.counts.acted, 1, '只发那条入站的');
  assert.equal(res.counts.skipped, 2, 'out 与 seed 各落一个 wait');
  assert.deepEqual(sent, [['group:12345', '在的']]);
  assert.equal(res.actions[0].surface, 'qq');
  assert.equal(res.actions[0].target, 'group:12345');
  assert.equal(res.actions[0].result.ok, true);
  assert.equal(rt.status().surface, 'qq');
});

test('端到端：异步发送失败会被算成失败，不会因为「返回了 Promise」就记成功', async () => {
  const adapter = createQqAdapter({
    send: () => new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: '被拒收' }), 5)),
  });
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => [brainlineEvent()],
    decide: () => ({ decision: { say: '在的' } }),
  });
  const res = await rt.pump();
  assert.equal(res.ok, false);
  assert.equal(res.counts.acted, 0);
  assert.equal(res.counts.failed, 1);
  assert.equal(res.code, 'surface.act-failed');
});

test('端到端：dryRun 一个动作都不执行，但把「本来会发什么」交出来', async () => {
  let called = 0;
  const adapter = createQqAdapter({ send: async () => { called += 1; return { ok: true }; } });
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => [brainlineEvent()],
    decide: () => ({ decision: { say: '在的' } }),
    dryRun: true,
  });
  const res = await rt.pump();
  assert.equal(called, 0);
  assert.equal(res.counts.skipped, 1);
  assert.equal(res.actions[0].target, 'group:12345');
  assert.equal(res.actions[0].text, '在的');
  assert.equal(res.actions[0].result, undefined);
});

// ── 6. 宿主入口：desktop/main.mjs --surface qq ──────────────────
// 适配器再好，宿主不认它也没用。真起进程，守三件事：
//   1. 空目录也跑得通（脑线没文件不算错，只是没有事件）
//   2. 脑线里真有 qq 事件时能读出来，且 out 那条不会被当成新消息
//   3. 闸真的拦得住：--live 缺 COREECHO_QQ_SEND → 退 2

function runHost(args, dataDir, env = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, 'desktop', 'main.mjs'), '--data-dir', dataDir, ...args], {
    encoding: 'utf8', cwd: ROOT, timeout: 120_000, env: { ...process.env, ...env },
  });
}

test('desktop --surface qq：空数据目录也跑得通（events=0 不是错）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-qq-empty-'));
  try {
    const run = runHost(['--surface', 'qq'], dir);
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.surface, 'qq');
    assert.equal(out.dryRun, true);
    assert.equal(out.ok, true);
    assert.equal(out.counts.events, 0);
    assert.deepEqual(out.actions, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('desktop --surface qq：读得出脑线里的 qq 事件，核心没说「说什么」就打印 wait', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-qq-live-'));
  try {
    const paths = resolveRuntimePaths(dir);
    fs.mkdirSync(paths.stateDir, { recursive: true });
    fs.writeFileSync(paths.configFile, JSON.stringify({
      core: { enabled: true, predict: { enabled: true } },
      memoryCard: { enabled: true },
    }), 'utf8');
    const brainline = createBrainline({ file: paths.state.brainline, config: { enabled: true }, now: () => Date.now() });
    brainline.ingest({
      ts: Date.now(),
      envelope: {
        surface: 'qq', venue: 'semi-public', who: 'group:12345', kind: 'message', text: '谁在？',
        context: { conversationKey: 'group:12345' },
      },
      emotion: { Vp: 0.1, Vn: 0, A: 0.2, label: 'calm' },
      salience: 0.7,
      factors: { novelty: 0.5, surprise: 0.1, intensity: 0.2, relevance: 0.8 },
    });

    const run = runHost(['--surface', 'qq'], dir);
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.counts.events, 1, '脑线里的 qq 事件应该被读到');
    assert.equal(out.actions.length, 1);
    assert.equal(out.actions[0].type, 'wait');
    assert.ok(out.actions[0].brainlineId, 'wait 也带事件 id，方便对回是哪条');
    assert.equal(out.counts.acted, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('desktop 的闸：--surface qq --live 缺 COREECHO_QQ_SEND → 退 2，一个字节都不发', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-qq-gate-'));
  try {
    const noGate = runHost(['--surface', 'qq', '--live'], dir, { COREECHO_QQ_SEND: '' });
    assert.equal(noGate.status, 2);
    assert.ok(noGate.stderr.includes('COREECHO_QQ_SEND=1'), noGate.stderr);

    // 双闸开了也不能绕过缺失的会话授权。
    const unwired = runHost(['--surface', 'qq', '--live'], dir, { COREECHO_QQ_SEND: '1' });
    assert.equal(unwired.status, 2);
    assert.ok(unwired.stderr.includes('会话授权'), unwired.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('desktop --surface qq：out 那条事件不会被当成新消息去回', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-qq-dirs-'));
  try {
    const paths = resolveRuntimePaths(dir);
    fs.mkdirSync(paths.stateDir, { recursive: true });
    fs.writeFileSync(paths.configFile, JSON.stringify({
      core: { enabled: true, predict: { enabled: true } },
      memoryCard: { enabled: true },
    }), 'utf8');
    const brainline = createBrainline({ file: paths.state.brainline, config: { enabled: true }, now: () => Date.now() });
    // 入站一条 + 出站一条（她刚说过的话），两者都进同一条脑线
    brainline.ingest({
      ts: Date.now(),
      envelope: {
        surface: 'qq', venue: 'semi-public', who: 'group:12345', kind: 'message', text: '谁在？',
        context: { conversationKey: 'group:12345' },
      },
      emotion: { Vp: 0.1, Vn: 0, A: 0.2, label: 'calm' }, salience: 0.7,
      factors: { novelty: 0.5, surprise: 0.1, intensity: 0.2, relevance: 0.8 },
    });
    brainline.ingestOutbound({
      surface: 'qq', venue: 'semi-public', who: 'group:12345', text: '我在的',
      decision: { say: '我在的' }, ts: Date.now(),
    });

    const run = runHost(['--surface', 'qq'], dir);
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.counts.events, 2, '两条都该被读到（过滤是适配器的活，不是脑线的）');
    assert.equal(out.counts.acted, 0);
    assert.equal(out.actions.length, 2);
    assert.ok(out.actions.every((a) => a.type === 'wait'), '现在 core 不给 say，两条都是 wait');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
