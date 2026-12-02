// test-surface-contract.mjs · 表面契约与流水线的守卫
//
// 守三件事：
//   1. 静态边界：`surface/` 只许 import 自己与 `src/core-contract.js`。一旦有人从表面
//      里 import `src/bridge.js` / `plugins/**` / `runtime/**` / `core/memory-card.js`，
//      Phase 3 那句「表面不再长判断逻辑」就当场作废——所以这条断言是硬门。
//   2. 契约归一：动作必须封闭枚举 + 必带 surface；核心写通道塞进适配器要当场被拒。
//   3. 流水线端到端：事件 → 信封 → 决策 → 动作 → 执行，含 dryRun、失败可见、cap。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  SURFACE_ACTION_TYPES,
  SURFACE_FORBIDDEN_KEYS,
  SURFACE_MAX_EVENTS,
  assertSurfaceAdapter,
  normalizeAction,
  SurfaceContractError,
} from '../surface/contract.js';
import { createSurfaceRuntime, SURFACE_RUNTIME_VERSION } from '../surface/index.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SURFACE_DIR = path.join(ROOT, 'surface');

function surfaceFiles() {
  // 递归：adapters/ 也是表面层，规则一模一样（第一版只扫顶层，加了 pet 适配器后等于没守）。
  const out = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (name.endsWith('.js')) out.push(full);
    }
  };
  walk(SURFACE_DIR);
  return out.sort();
}

/**
 * 剥注释再扫字样：注释里写「这里不 import bridge.js」是**说明**，不是越界。
 * 顺序很重要——先剥整行 // 再剥块注释，否则块注释正则会被头注释里的路径吃掉
 * （PITFALLS：2026-12-01 在 runtime 边界测试上栽过一次）。
 */
function stripComments(text) {
  return text
    .split('\n')
    .map((line) => (/^\s*\/\//.test(line) ? '' : line))
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

// ── 1. 静态边界 ────────────────────────────────────────────────
test('surface/ 不存在时立刻红（目录被删 = 这一层没了）', () => {
  assert.ok(fs.existsSync(SURFACE_DIR), 'surface/ 目录不存在');
  assert.ok(surfaceFiles().length >= 2, 'surface/ 至少要有 contract.js 和 index.js');
});

test('surface/ 只 import 自己与 src/core-contract.js（不许碰 bridge/plugins/runtime/记忆卡）', () => {
  const ALLOWED = [
    /^\.\/contract\.js$/,
    /^\.\/constants\.js$/,
    /^\.\.\/contract\.js$/,
    /^\.\.\/src\/core-contract\.js(\?rev=[^']*)?$/,
  ];
  const offenders = [];
  for (const file of surfaceFiles()) {
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    for (const m of code.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue; // node: 之类内置模块另有出口检查
      if (!ALLOWED.some((re) => re.test(spec))) offenders.push(`${path.basename(file)} → ${spec}`);
    }
    // 反方向的债：表面层里出现这些字样，说明有人把宿主的活搬进来了。
    // 两处已登记的例外，都是**通道名字本身**（表面在 hint 里指名去哪接通道是对的）：
    //   - `coopanion-bridge.js` 是桌宠的通道（纯 Node 的 WS 客户端，零 DSH 依赖）；
    //   - `src/bridge.js` 是 QQ 的通道（1MB 的插件壳，正是**不该被 import** 的那个）。
    // 例外只去掉「带路径的全名」：bare `bridge.js` 仍然被禁——真正的越界 import 还有上面那份
    // ALLOWED 白名单兜着（扫描字样是第二道网，不是第一道）。
    const scanned = code
      .split('coopanion-bridge.js').join('')
      .split('src/bridge.js').join('');
    for (const bad of ['bridge.js', 'plugins/', 'runtime/', 'memory-card', 'fetch(', 'WebSocket']) {
      assert.ok(!scanned.includes(bad), `${path.basename(file)} 里出现「${bad}」——表面层不该碰这些`);
    }
  }
  assert.deepEqual(offenders, [], `surface/ 出现了越界 import：${offenders.join(' | ')}`);
});

// ── 2. 契约归一 ────────────────────────────────────────────────
test('动作类型是封闭枚举，且每条动作必须标 surface', () => {
  assert.ok(SURFACE_ACTION_TYPES.includes('send_text'));
  assert.throws(() => normalizeAction({ type: 'nuke', surface: 'qq' }), (e) => {
    assert.equal(e.code, 'action.type-invalid');
    return true;
  });
  assert.throws(() => normalizeAction({ type: 'send_text', target: 'g1' }), (e) => {
    assert.equal(e.code, 'action.surface-missing');
    return true;
  });
  assert.throws(() => normalizeAction({ type: 'send_text', surface: 'qq' }), (e) => {
    assert.equal(e.code, 'action.target-missing');
    return true;
  });
  // 不需要 target 的四种
  for (const type of ['wait', 'ask_owner', 'like', 'follow']) {
    assert.equal(normalizeAction({ type, surface: 'bili' }).type, type);
  }
  const frozen = normalizeAction({ type: 'comment', surface: 'bili', target: 'BV1', text: '好' });
  assert.ok(Object.isFrozen(frozen) && Object.isFrozen(frozen.meta));
});

test('适配器持有核心写通道 → 当场拒绝（这是边界，不是风格）', () => {
  const base = { id: 'qq', envelope: () => ({}), plan: () => [], execute: () => ({ ok: true }) };
  assert.equal(assertSurfaceAdapter(base).id, 'qq');
  for (const key of SURFACE_FORBIDDEN_KEYS.slice(0, 3)) {
    assert.throws(() => assertSurfaceAdapter({ ...base, [key]: () => {} }), (e) => {
      assert.equal(e.code, 'adapter.forbidden-keys');
      assert.ok(e.error.includes(key));
      return true;
    });
  }
  assert.throws(() => assertSurfaceAdapter({ ...base, id: 'qq', execute: undefined }), (e) => {
    assert.equal(e.code, 'adapter.execute-missing');
    return true;
  });
  assert.throws(() => assertSurfaceAdapter(null), SurfaceContractError);
});

// ── 3. 流水线端到端 ────────────────────────────────────────────
function makeAdapter(over = {}) {
  const calls = [];
  return {
    calls,
    adapter: {
      id: 'qq',
      envelope: (e) => ({ text: e.text, venue: 'semi-public', who: e.from ?? '', context: { group: e.group } }),
      plan: (verdict) => (verdict.decision ? [{ type: 'send_text', target: 'g1', text: String(verdict.decision.lean ?? '嗯') }] : []),
      execute: (action) => { calls.push(action); return { ok: true }; },
      ...over,
    },
  };
}

test('一条事件走完全程：信封 → 决策 → 动作 → 执行', async () => {
  const { adapter, calls } = makeAdapter();
  const seen = [];
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => [{ text: '在吗', from: 'u1', group: 'g1' }],
    decide: (env) => { seen.push(env); return { decision: { lean: '在' } }; },
  });
  assert.equal(rt.version, SURFACE_RUNTIME_VERSION);
  assert.equal(rt.surface, 'qq');
  const res = await rt.pump();
  assert.equal(res.ok, true);
  assert.equal(res.counts.events, 1);
  assert.equal(res.counts.acted, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'send_text');
  // 信封被宿主决策层真正拿到，且 surface 由适配器 id 补上
  assert.equal(seen.length, 1);
  assert.equal(seen[0].surface, 'qq');
  assert.equal(seen[0].venue, 'semi-public');
});

test('dryRun 走 plan 不动手；wait/ask_owner 也算「没动手」', async () => {
  const { adapter, calls } = makeAdapter();
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => [{ text: 'x' }],
    decide: () => ({ decision: { lean: 'y' } }),
    dryRun: true,
  });
  const res = await rt.pump();
  assert.equal(calls.length, 0, 'dryRun 不许真的执行');
  assert.equal(res.counts.acted, 0);
  assert.equal(res.counts.skipped, 1);
  assert.equal(res.actions.length, 1, 'dryRun 也要把「本来会发什么」交出来');

  const quiet = createSurfaceRuntime({
    adapter: makeAdapter({ plan: () => [{ type: 'wait', surface: 'qq' }] }).adapter,
    readEvents: () => [{ text: 'x' }],
    decide: () => ({}),
  });
  const res2 = await quiet.pump();
  assert.equal(res2.ok, true);
  assert.equal(res2.counts.acted, 0);
  assert.equal(res2.counts.skipped, 1);
});

test('失败必须可见：read/decide/plan/execute 抛错都要落进 counts.failed', async () => {
  const boom = () => { throw new Error('坏了'); };
  const base = makeAdapter();

  const readFail = createSurfaceRuntime({ adapter: base.adapter, readEvents: boom, decide: () => ({}) });
  const r1 = await readFail.pump();
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'surface.read-failed');
  assert.ok(r1.hint.includes('readEvents'));

  const decideFail = createSurfaceRuntime({ adapter: base.adapter, readEvents: () => [{ text: 'x' }], decide: boom });
  const r2 = await decideFail.pump();
  assert.equal(r2.ok, false);
  assert.equal(r2.counts.failed, 1);

  const planFail = createSurfaceRuntime({
    adapter: makeAdapter({ plan: boom }).adapter,
    readEvents: () => [{ text: 'x' }],
    decide: () => ({}),
  });
  assert.equal((await planFail.pump()).counts.failed, 1);

  // execute 自己返回 ok:false 也算失败（静默失败不算成功）
  const refuse = createSurfaceRuntime({
    adapter: makeAdapter({ execute: () => ({ ok: false, code: 'qq.send-denied', error: '不在白名单' }) }).adapter,
    readEvents: () => [{ text: 'x' }],
    decide: () => ({ decision: { lean: 'y' } }),
  });
  const r4 = await refuse.pump();
  assert.equal(r4.ok, false);
  assert.equal(r4.counts.failed, 1);
  assert.equal(r4.counts.acted, 0);
});

test('一轮最多处理 limit 个事件（脑线积压不许把表面打爆）', async () => {
  const { adapter, calls } = makeAdapter();
  const events = Array.from({ length: SURFACE_MAX_EVENTS + 7 }, (_, i) => ({ text: `m${i}` }));
  const rt = createSurfaceRuntime({
    adapter,
    readEvents: () => events,
    decide: () => ({ decision: { lean: 'y' } }),
    limit: 3,
  });
  const res = await rt.pump();
  assert.equal(res.counts.events, 3);
  assert.equal(calls.length, 3);
});

test('readEvents 返回 {events} 包裹也认；空事件不执行任何动作', async () => {
  const { adapter, calls } = makeAdapter();
  const wrapped = createSurfaceRuntime({
    adapter,
    readEvents: () => ({ events: [{ text: 'x' }] }),
    decide: () => ({ decision: { lean: 'y' } }),
  });
  assert.equal((await wrapped.pump()).counts.acted, 1);

  const empty = createSurfaceRuntime({ adapter, readEvents: () => ({ events: [] }), decide: () => ({}) });
  const res = await empty.pump();
  assert.equal(res.ok, true);
  assert.equal(res.counts.events, 0);
  assert.equal(calls.length, 1, '只有第一个 runtime 执行过一次');
  assert.ok(Object.isFrozen(empty.status()));
});