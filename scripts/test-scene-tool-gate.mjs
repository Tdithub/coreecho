// qq-scene-gate 的单元 + 接线测试：判定表、开关键、样本形状、两个 QQ preset 的挂载。
//
// 为什么必须有接线断言：场景闸判错会直接砍掉真实能力（群里查不了资料、私聊调不了 B站），
// 而它**缺省是关的**——所以「关着零开销」和「打开后判定正确」必须同时钉住，
// 另外 preset 里少一行就等于这个功能根本没挂上（静默失效，仓库踩过多次）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_SCENE_GATE_CONFIG,
  decideSceneTool,
  normalizeSceneGateConfig,
  platformOfKey,
  shadowSample,
} from '../src/scene-tool-gate.js';
import { categoryOfTool } from '../src/tool-registry.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

// ── 1. 开关键 ──────────────────────────────────────────────────────────────
assert.equal(DEFAULT_SCENE_GATE_CONFIG.enabled, false, '缺省必须是关（场景闸会砍能力）');
assert.equal(DEFAULT_SCENE_GATE_CONFIG.shadow, true, '缺省是影子');
assert.deepEqual(normalizeSceneGateConfig(null), { enabled: false, shadow: true });
assert.deepEqual(normalizeSceneGateConfig({ enabled: true }), { enabled: true, shadow: true });
assert.deepEqual(normalizeSceneGateConfig({ enabled: true, shadow: false }), { enabled: true, shadow: false });
assert.deepEqual(normalizeSceneGateConfig({ enabled: 'yes' }), { enabled: false, shadow: true }, '字符串不是 true');

// ── 2. MCP 名字归类（场景闸的前提） ─────────────────────────────────────────
assert.equal(categoryOfTool('mcp__snowluma__qq_send_message'), 'qq');
assert.equal(categoryOfTool('mcp__snowluma__bili_video'), 'bili');
assert.equal(categoryOfTool('mcp__snowluma-host__snowluma_status'), 'generic');
assert.equal(categoryOfTool('mcp__web-search-safe__web_search'), 'search');
assert.equal(categoryOfTool('mcp__cua__click'), 'cua');
assert.equal(categoryOfTool('ask_user_question'), 'generic');
assert.equal(categoryOfTool('qq_send_sticker'), 'qq');

// ── 3. 判定表：关 / 开 + 影子 / 开 + 真拦 ──────────────────────────────────
const group = 'group:616202223';
const priv = 'private:2021116102';
assert.equal(platformOfKey(group), 'group');
assert.equal(platformOfKey(priv), 'private');
assert.equal(platformOfKey(''), 'private');

const off = { enabled: false, shadow: true };
assert.equal(decideSceneTool({ key: group, name: 'mcp__snowluma__bili_video', config: off }).allowed, true);

const on = { enabled: true, shadow: true };
const denyGroupBili = decideSceneTool({ key: group, name: 'mcp__snowluma__bili_video', config: on });
assert.equal(denyGroupBili.allowed, false, '群聊不该有 B站 工具');
assert.equal(denyGroupBili.venue, 'qq-group');
assert.equal(denyGroupBili.category, 'bili');

const denyGroupSearch = decideSceneTool({ key: group, name: 'mcp__web-search-safe__web_search', config: on });
assert.equal(denyGroupSearch.allowed, false, '群聊只放行 qq + 通用（这是行为变更，文档里已提醒）');

const allowGroupQq = decideSceneTool({ key: group, name: 'mcp__snowluma__qq_send_message', config: on });
assert.equal(allowGroupQq.allowed, true, '群聊必须还能发 QQ 消息');

const denyPrivateBili = decideSceneTool({ key: priv, name: 'mcp__snowluma__bili_like', config: on });
assert.equal(denyPrivateBili.allowed, false, '私聊不放 B站');
const allowPrivateSearch = decideSceneTool({ key: priv, name: 'mcp__web-search-safe__web_search', config: on });
assert.equal(allowPrivateSearch.allowed, true, '私聊除 B站 外全开');

// 查不到会话 key（桥接没起来 / 新会话未登记）→ 必须放行，不能误拦
assert.equal(decideSceneTool({ key: '', name: 'mcp__snowluma__bili_video', config: on }).allowed, true);

// ── 4. 影子样本 ────────────────────────────────────────────────────────────
const sample = shadowSample(denyGroupBili, { at: Date.UTC(2026, 11, 4, 12, 0, 0) });
assert.equal(sample.venue, 'qq-group');
assert.equal(sample.tool, 'mcp__snowluma__bili_video');
assert.equal(sample.category, 'bili');
assert.equal(sample.shadow, true);
assert.equal(sample.key, group);
assert.equal(typeof sample.at, 'string');
assert.equal(shadowSample(allowGroupQq), null, '放行不记样本');
assert.equal(shadowSample({ ...denyGroupBili, enabled: false }), null, '关着不记样本');

// ── 5. 接线：两个 QQ preset 各挂一行 + 壳文件指回唯一实现 ───────────────────
for (const preset of ['qq-chat', 'qq-chat-v2']) {
  const yml = fs.readFileSync(path.join(ROOT, 'dsh', 'agent-presets', preset, 'agent.cordis.yml'), 'utf8');
  assert.match(yml, /- id: qq-scene-gate\n\s+name: \.\/qq-scene-gate\.mjs/, `${preset} 没挂 qq-scene-gate`);
  const shell = fs.readFileSync(path.join(ROOT, 'dsh', 'agent-presets', preset, 'qq-scene-gate.mjs'), 'utf8');
  assert.match(shell, /plugins\/coreecho\/qq-scene-gate\.mjs/, `${preset} 的壳没指回唯一实现`);
  // 作用域必须挂在 preset 里（guard 只影响该 agent）——bundle 级挂载会把规则套到所有会话
  assert.ok(!fs.existsSync(path.join(ROOT, 'plugins', 'coreecho', 'cordis.patch.yml')) || !fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho', 'cordis.patch.yml'), 'utf8').includes('qq-scene-gate'), '不许在 bundle 级挂 qq-scene-gate');
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho', 'package.json'), 'utf8'));
assert.equal(pkg.exports['./qq-scene-gate.mjs'], './qq-scene-gate.mjs', 'package.json 没导出 qq-scene-gate.mjs');
assert.ok(pkg.files.includes('qq-scene-gate.mjs'), 'package.json files 缺 qq-scene-gate.mjs');

// ── 6. 插件层：守卫必须是同步的（ToolGuard 签名同步；返回 Promise 会被当「永远拒绝」）
const plugin = await import('../plugins/coreecho/qq-scene-gate.mjs?case=test');
assert.equal(plugin.name, 'qq-scene-gate');
assert.deepEqual(plugin.inject, ['tools']);
let captured = null;
const fakeCtx = {
  tools: { guard: (fn) => { captured = fn; } },
  effect: (fn) => { fn(); },
};
plugin.apply(fakeCtx);
assert.equal(typeof captured, 'function', 'apply 没装守卫');
const verdict = captured({ name: 'mcp__snowluma__bili_video', agent: { id: 'session-unknown' } });
assert.equal(verdict instanceof Promise, false, '守卫返回了 Promise —— 会被 DSH 当成永久拒绝');
assert.equal(verdict, undefined, '查不到会话必须放行');

console.log('scene-tool-gate: OK');
