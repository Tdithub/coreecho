// 场景守卫 · 声明式场地（venue='dispatch'）
//
// 钉住 2026-12-10 那次核对暴露的缺口：B站/搜索的主场地是只读调度子 agent，它没有 QQ
// 会话 key，旧实现（只认 `/api/sessions` 反查）在那里永远放行、永远不采样。
//
// 四条断言对应四件事：
//   ① 没有会话 key 也能采样（venue 由挂载方声明）
//   ② 矩阵规则能命中声明式场地（判据仍是同一份 core 实现，不是另一套）
//   ③ 真拦时返回结构化 denial（code 给机器读、reason 给人读）
//   ④ 闸门关着时一行样本都不写（零开销 + 不污染样本）

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const GATE = path.join(ROOT, 'plugins', 'coreecho', 'dispatch-scene-gate.mjs');

function makeHome(gate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-gate-'));
  const state = path.join(dir, 'coreecho');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ tools: { sceneGate: gate } }, null, 2), 'utf8');
  return { dir, sampleFile: path.join(state, 'scene-gate-shadow.jsonl'), configFile: path.join(state, 'config.json') };
}

async function withHome(gate, fn) {
  const home = makeHome(gate);
  const saved = process.env.DSH_HOME;
  process.env.DSH_HOME = home.dir;
  try {
    await fn(home);
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = saved;
    fs.rmSync(home.dir, { recursive: true, force: true });
  }
}

async function loadGate() {
  // 模块级有 60s 配置缓存，用例之间必须换实例，否则第二个用例读到上一个的开关。
  return import(`${pathToFileURL(GATE).href}?case=${Math.random().toString(36).slice(2)}`);
}

function readSamples(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

// ── ① 没有会话 key 也采样 ────────────────────────────────────────────────────
await withHome({ enabled: true, shadow: true }, async (home) => {
  const mod = await loadGate();
  assert.equal(mod.name, 'dispatch-scene-gate');
  assert.deepEqual(mod.inject, ['tools']);

  let guard = null;
  mod.apply({ tools: { guard(fn) { guard = fn; } }, effect() {} });
  assert.equal(typeof guard, 'function', 'apply 没装守卫');

  // 故意不给 agent（dispatch 子 agent 在 /api/sessions 里查不到自己）
  const verdict = guard({ name: 'mcp__snowluma__bili_watch' });
  assert.equal(verdict instanceof Promise, false, '守卫返回了 Promise —— DSH 会当成永久拒绝');
  assert.equal(verdict, undefined, '影子档 + dispatch 场地：不该拦');

  const rows = readSamples(home.sampleFile);
  assert.equal(rows.length, 1, `声明式场地必须落一条样本（实际 ${rows.length} 条）`);
  assert.equal(rows[0].venue, 'dispatch', '样本场地必须是 dispatch');
  assert.equal(rows[0].channel, 'dispatch', '样本渠道必须是 dispatch');
  assert.equal(rows[0].category, 'bili', 'B站工具必须归到 bili 类');
  assert.equal(rows[0].key, '', '没有会话 key 时 key 留空，不要伪造 group:/private:');
  assert.equal(rows[0].shadow, true);
});

// ── ②③ 矩阵能命中声明式场地；真拦给结构化 denial ───────────────────────────
await withHome({
  enabled: true,
  shadow: false,
  matrix: [{ match: { venue: 'dispatch', category: 'bili' }, action: 'deny', reason: '这块场地不许看 B 站' }],
}, async (home) => {
  const mod = await loadGate();
  let guard = null;
  mod.apply({ tools: { guard(fn) { guard = fn; } }, effect() {} });
  // 规则不带 band：判定与当前钟点无关，用例才不会在某个时段变红。
  const biliVerdict = guard({ name: 'mcp__snowluma__bili_watch' });
  assert.ok(biliVerdict && typeof biliVerdict === 'object', '命中矩阵必须拦下');
  assert.equal(biliVerdict.info?.code, 'SCENE_TOOL_DENIED', 'denial 必须带机器可读 code');
  assert.match(String(biliVerdict.reason), /dispatch/, 'denial 原因要点明场地');
  assert.match(String(biliVerdict.reason), /不许看 B 站/, 'denial 原因要带规则里写的话');
  assert.equal(guard({ name: 'web_fetch' }), undefined, 'generic 工具不受这条规则影响（矩阵按 category 命中）');
  const rows = readSamples(home.sampleFile);
  assert.ok(rows.length >= 2, '放行与拦下都要落样本');
  assert.ok(rows.every((r) => r.venue === 'dispatch'), '样本场地恒为 dispatch');
  assert.ok(rows.some((r) => r.allowed === false), '拦下那条也要进样本（否则没法复盘）');
});

// ── ④ 关着 = 零样本 ─────────────────────────────────────────────────────────
await withHome({ enabled: false }, async (home) => {
  const mod = await loadGate();
  let guard = null;
  mod.apply({ tools: { guard(fn) { guard = fn; } }, effect() {} });
  assert.equal(guard({ name: 'mcp__snowluma__bili_watch' }), undefined);
  assert.equal(readSamples(home.sampleFile).length, 0, '闸门关着不许写样本');
});

console.log('dispatch-scene-gate: OK（4/4）');
