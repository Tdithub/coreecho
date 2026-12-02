// test-surface-pet.mjs · 桌宠表面适配器（Phase 3 第一个真适配器）的守卫
//
// 守四件事：
//   1. 能力是子集：桌宠只会 send_text，不许"支持"全集里它做不到的动作（假能力比没能力更坏）。
//   2. 映射是纯的：脑线事件 → 信封只搬字段；plan 只读决策，不自己判断该不该说。
//   3. 失败必须可见：不支持的动作 / 空文本 / 没接通道 / 发送失败，四种都要 ok:false + code + hint。
//   4. 端到端：异步 execute 真的被 await（发送慢就是慢，不许把"还没发出去"算成"已发出去"）。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { SURFACE_ACTION_TYPES } from '../surface/contract.js';
import { PET_ACTION_TYPES, SURFACE_ACTION_SUBSETS } from '../surface/adapters/constants.js';
import { createPetAdapter, PET_ADAPTER_VERSION } from '../surface/adapters/pet.js';
import { createSurfaceRuntime } from '../surface/index.js';
import { resolveRuntimePaths } from '../runtime/paths.js';
import { createBrainline } from '../src/brainline.js?rev=20261203-v12-memory';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** 一条脑线记录长什么样（字段名照 src/brainline.js 的 KEEP_KEYS 抄）。 */
/** plan 的静默动作带 meta（便于把「为什么没动手」对回那条事件）。 */
function waitAction() {
  return [{ type: 'wait', meta: { brainlineId: 'ev_test0001', conversationKey: 'pet:coo' } }];
}

function brainlineEvent(over = {}) {
  return {
    v: 1, id: 'ev_test0001', at: '2026-12-02T00:00:00.000Z', ts: 1_764_620_800_000, dir: 'in',
    surface: 'pet', kind: 'message', venue: 'private', who: 'coo', relation: 2,
    text: '提醒我八点吃药', gist: '', textDropped: false,
    e: { Vp: 0, Vn: 0, A: 0, label: 'calm' }, p: {}, attn: 0.5,
    ref: { conversationKey: 'pet:coo', cardId: '', originalAt: '' },
    ...over,
  };
}

test('能力子集：桌宠只会 send_text，且子集必须落在全集里', () => {
  assert.equal(PET_ADAPTER_VERSION, 1);
  assert.deepEqual([...PET_ACTION_TYPES], ['send_text']);
  for (const type of PET_ACTION_TYPES) {
    assert.ok(SURFACE_ACTION_TYPES.includes(type), `子集里的 ${type} 不在全集里 —— 那是空头支票`);
  }
  assert.equal(SURFACE_ACTION_SUBSETS.pet, PET_ACTION_TYPES);
});

test('envelope：脑线事件 → 信封补丁只搬字段，不改口径', () => {
  const adapter = createPetAdapter();
  const patch = adapter.envelope(brainlineEvent());
  assert.equal(patch.text, '提醒我八点吃药');
  assert.equal(patch.venue, 'private', '桌宠是私域：一对一，不涉及第三人');
  assert.equal(patch.kind, 'message');
  assert.equal(patch.who, 'coo');
  assert.equal(patch.relation, 2);
  assert.equal(patch.context.brainlineId, 'ev_test0001');
  assert.equal(patch.context.conversationKey, 'pet:coo');
  assert.equal(patch.context.dir, 'in');
  // 缺字段不炸：事件里没有 ts/relation 时给 undefined/null，不是 NaN
  const bare = adapter.envelope({ text: 'hi' });
  assert.equal(bare.ts, undefined);
  assert.equal(bare.relation, null);
});

test('plan：核心给了 decision.say 就发；没给就 wait（表面不替核心决定说什么）', () => {
  const adapter = createPetAdapter();
  const says = adapter.plan({ decision: { say: '  该吃药了  ' } }, brainlineEvent());
  assert.equal(says.length, 1);
  assert.equal(says[0].type, 'send_text');
  assert.equal(says[0].target, 'pet');
  assert.equal(says[0].text, '该吃药了', '首尾空白要去掉，但正文一个字不许改');
  assert.equal(says[0].meta.brainlineId, 'ev_test0001');

  // decision.text 是兼容别名（老写法）
  const viaText = adapter.plan({ decision: { text: '喝水' } }, brainlineEvent());
  assert.equal(viaText[0].text, '喝水');

  // 只有 lean（倾向）没有话 → wait：判断归核心，表面不造句
  const lean = adapter.plan({ decision: { lean: '趋近' } }, brainlineEvent());
  assert.deepEqual(lean, waitAction());

  // 完全没有决策 → wait，不抛
  assert.deepEqual(adapter.plan({}, brainlineEvent()), waitAction());
  assert.deepEqual(adapter.plan(null, brainlineEvent()), waitAction());
});

test('plan：出站事件不回发（不然自己跟自己说话）；compose 可补「说什么」', () => {
  const adapter = createPetAdapter();
  // dir=out 是她刚说完的话，再发一遍就是回声
  assert.deepEqual(adapter.plan({ decision: { say: '我自己说的话' } }, brainlineEvent({ dir: 'out' })), waitAction());

  const composed = createPetAdapter({ compose: (verdict, event) => `她说：${event.text}` });
  assert.equal(composed.plan({}, brainlineEvent())[0].text, '她说：提醒我八点吃药');

  // compose 抛错不许把整轮打挂，但必须留痕
  const lines = [];
  const broken = createPetAdapter({
    compose: () => { throw new Error('模型挂了'); },
    log: (m) => lines.push(String(m)),
  });
  assert.deepEqual(broken.plan({}, brainlineEvent()), waitAction());
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes('compose 抛错'), lines[0]);

  // compose 返回空串/非字符串 → wait
  assert.deepEqual(createPetAdapter({ compose: () => '' }).plan({}, brainlineEvent()), waitAction());
  assert.deepEqual(createPetAdapter({ compose: () => 42 }).plan({}, brainlineEvent()), waitAction());
});

test('execute 的四种失败都要 ok:false + code + hint（静默失败不算成功）', async () => {
  const adapter = createPetAdapter();

  const badType = await adapter.execute({ type: 'send_image', surface: 'pet', target: 'pet' });
  assert.equal(badType.ok, false);
  assert.equal(badType.code, 'pet.action-unsupported');
  assert.ok(badType.hint.includes('send_text'), badType.hint);

  const empty = await adapter.execute({ type: 'send_text', surface: 'pet', target: 'pet', text: '   ' });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'pet.text-empty');

  const unwired = await adapter.execute({ type: 'send_text', surface: 'pet', target: 'pet', text: '在吗' });
  assert.equal(unwired.ok, false);
  assert.equal(unwired.code, 'pet.send-unwired');
  assert.ok(unwired.hint.includes('coopanion-bridge.js'), 'hint 要指名去哪接通道');

  const failing = createPetAdapter({ send: async () => ({ sent: false, error: 'WS 没连上', timedOut: false }) });
  const failed = await failing.execute({ type: 'send_text', surface: 'pet', target: 'pet', text: '在吗' });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'pet.send-failed');
  assert.equal(failed.error, 'WS 没连上');
  assert.ok(failed.hint.includes('17788'), failed.hint);

  const timedOut = createPetAdapter({ send: async () => ({ sent: false, error: '超时', timedOut: true }) });
  const slow = await timedOut.execute({ type: 'send_text', surface: 'pet', target: 'pet', text: '在吗' });
  assert.ok(slow.hint.includes('35-80'), '超时要说清楚真机回得多慢，别让人以为坏了');
});

test('execute 成功路径：把 Coo 的回复带回来（宿主可以据此继续）', async () => {
  const seen = [];
  const adapter = createPetAdapter({
    name: 'core',
    timeoutMs: 4321,
    send: async (text, opts) => { seen.push({ text, opts }); return { sent: true, reply: '提醒已设好：八点吃药', timedOut: false }; },
  });
  const res = await adapter.execute({ type: 'send_text', surface: 'pet', target: 'pet', text: '提醒我八点吃药' });
  assert.equal(res.ok, true);
  assert.equal(res.sent, true);
  assert.equal(res.reply, '提醒已设好：八点吃药');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].text, '提醒我八点吃药');
  assert.equal(seen[0].opts.name, 'core');
  assert.equal(seen[0].opts.timeoutMs, 4321);
});

test('端到端：事件 → 信封 → 决策 → 动作 → 真发出去（异步真被 await）', async () => {
  const sent = [];
  const adapter = createPetAdapter({
    send: async (text) => { sent.push(text); return { sent: true, reply: '好', timedOut: false }; },
  });
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => [brainlineEvent(), brainlineEvent({ id: 'ev_test0002', dir: 'out', text: '她说的话' })],
    decide: (env) => (env.text === '提醒我八点吃药' ? { decision: { say: '提醒八点吃药' } } : {}),
  });

  const res = await rt.pump();
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.counts.events, 2);
  assert.equal(res.counts.acted, 1, '只发那条入站的');
  assert.equal(res.counts.skipped, 1, '出站那条落成 wait');
  assert.deepEqual(sent, ['提醒八点吃药']);
  assert.equal(res.actions[0].surface, 'pet');
  assert.equal(res.actions[0].result.ok, true);
  assert.equal(rt.status().surface, 'pet');
});

test('端到端：异步发送失败会被算成失败，不会因为"返回了 Promise"就记成功', async () => {
  const adapter = createPetAdapter({
    send: () => new Promise((resolve) => setTimeout(() => resolve({ sent: false, error: '对端拒收', timedOut: false }), 5)),
  });
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => [brainlineEvent()],
    decide: () => ({ decision: { say: '在吗' } }),
  });
  const res = await rt.pump();
  assert.equal(res.ok, false);
  assert.equal(res.counts.acted, 0);
  assert.equal(res.counts.failed, 1);
  assert.equal(res.code, 'surface.act-failed');
});

test('端到端：dryRun 时一个动作都不执行，但把"本来会发什么"交出来', async () => {
  let called = 0;
  const adapter = createPetAdapter({ send: async () => { called += 1; return { sent: true, reply: '', timedOut: false }; } });
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => [brainlineEvent()],
    decide: () => ({ decision: { say: '该睡了' } }),
    dryRun: true,
  });
  const res = await rt.pump();
  assert.equal(called, 0);
  assert.equal(res.counts.skipped, 1);
  assert.equal(res.actions[0].text, '该睡了');
  assert.equal(res.actions[0].result, undefined);
});
// ── 宿主入口：desktop/main.mjs --surface pet ─────────────────────────
// 适配器再好，宿主不认它也没用。这里真起进程，守三件事：
//   1. 空目录也能跑（脑线没文件不算错，只是没有事件）
//   2. 脑线里真有 pet 事件时，它能读出来并打印动作（dryRun）
//   3. 两个闸真的拦得住：--surface qq → 退 2；--live 没 COREECHO_PET_SEND → 退 2 且不发送

function runHost(args, dataDir, env = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, 'desktop', 'main.mjs'), '--data-dir', dataDir, ...args], {
    encoding: 'utf8', cwd: ROOT, timeout: 120_000, env: { ...process.env, ...env },
  });
}

test('desktop --surface pet：空数据目录也跑得通（events=0 不是错）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-pet-empty-'));
  try {
    const run = runHost(['--surface', 'pet'], dir);
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.surface, 'pet');
    assert.equal(out.dryRun, true);
    assert.equal(out.ok, true);
    assert.equal(out.counts.events, 0);
    assert.deepEqual(out.actions, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('desktop --surface pet：读得出脑线里的 pet 事件，核心没说「说什么」就打印 wait', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-pet-live-'));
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
      envelope: { surface: 'pet', venue: 'private', who: 'coo', kind: 'message', text: '提醒我八点吃药' },
      emotion: { Vp: 0.2, Vn: 0, A: 0.3, label: 'calm' },
      salience: 0.8,
      factors: { novelty: 0.5, surprise: 0.2, intensity: 0.3, relevance: 0.9 },
    });

    const run = runHost(['--surface', 'pet'], dir);
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.equal(out.counts.events, 1, '脑线里的 pet 事件应该被读到');
    assert.equal(out.actions.length, 1);
    assert.equal(out.actions[0].type, 'wait');
    assert.ok(out.actions[0].brainlineId, 'wait 也带事件 id，方便对回是哪条');
    assert.equal(out.counts.acted, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('desktop 的两个闸：不认识的表面退 2；--live 缺 COREECHO_PET_SEND 也退 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-pet-gate-'));
  try {
    // bili 还没做（Phase 3 只到 pet/qq），拿它当「不认识的表面」
    const wrong = runHost(['--surface', 'bili'], dir);
    assert.equal(wrong.status, 2);
    assert.ok(wrong.stderr.includes('暂只支持 --surface pet / qq'), wrong.stderr);

    const guarded = runHost(['--surface', 'pet', '--live'], dir, { COREECHO_PET_SEND: '' });
    assert.equal(guarded.status, 2);
    assert.ok(guarded.stderr.includes('COREECHO_PET_SEND=1'), guarded.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});