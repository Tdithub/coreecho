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
  evaluateSceneMatrix,
  hourBandOf,
  normalizeSceneGateConfig,
  platformOfKey,
  shadowSample,
  speakerRoleOf,
} from '../src/scene-tool-gate.js';
import { categoryOfTool } from '../src/tool-registry.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

// ── 1. 开关键 ──────────────────────────────────────────────────────────────
assert.equal(DEFAULT_SCENE_GATE_CONFIG.enabled, false, '缺省必须是关（场景闸会砍能力）');
assert.equal(DEFAULT_SCENE_GATE_CONFIG.shadow, true, '缺省是影子');
assert.deepEqual(normalizeSceneGateConfig(null), { enabled: false, shadow: true, matrix: null });
assert.deepEqual(normalizeSceneGateConfig({ enabled: true }), { enabled: true, shadow: true, matrix: null });
assert.deepEqual(normalizeSceneGateConfig({ enabled: true, shadow: false }), { enabled: true, shadow: false, matrix: null });
assert.deepEqual(normalizeSceneGateConfig({ enabled: 'yes' }), { enabled: false, shadow: true, matrix: null }, '字符串不是 true');
assert.deepEqual(normalizeSceneGateConfig({ matrix: [{ match: { channel: 'group' }, action: 'deny' }] }).matrix.length, 1, '矩阵必须透传');
assert.equal(normalizeSceneGateConfig({ matrix: 'bad' }).matrix, null, '非数组矩阵按没有处理');

// ── 1.1 场景变量：时间带 / 人物 ───────────────────────────────────────────
const at = (h) => new Date(2026, 11, 7, h, 30, 0).getTime();
assert.equal(hourBandOf(at(3)), 'lateNight');
assert.equal(hourBandOf(at(7)), 'morning');
assert.equal(hourBandOf(at(12)), 'day');
assert.equal(hourBandOf(at(20)), 'evening');
assert.equal(hourBandOf(at(23)), 'lateNight');
assert.equal(speakerRoleOf({ key: 'group:1', isOwner: true }), 'owner');
assert.equal(speakerRoleOf({ key: 'group:1', isOwner: false }), 'member');
assert.equal(speakerRoleOf({ key: 'private:1', isOwner: false }), 'guest');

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
assert.equal(sample.channel, 'group');
assert.equal(sample.allowed, false);
assert.equal(sample.decision, 'policy-deny');
assert.equal(typeof sample.reason, 'string');
assert.ok(Number.isFinite(new Date(sample.at).getTime()));

// 放行也要落样本：只看被拦的看不到放行侧分布，矩阵没法调
const allowSample = shadowSample(allowGroupQq);
assert.ok(allowSample, '放行必须也记样本');
assert.equal(allowSample.allowed, true);
assert.equal(allowSample.decision, 'policy-allow');
// 但样本不含消息正文（隐私）
assert.equal('message' in allowSample, false);
assert.equal('text' in allowSample, false);
assert.equal(shadowSample({ ...denyGroupBili, enabled: false }), null, '关着不记样本');

// ── 4.1 矩阵：命中即定，未命中回落旧策略 ────────────────────────────────────
const matrixCfg = {
  enabled: true,
  shadow: true,
  matrix: [
    { match: { channel: 'group', band: 'lateNight', category: 'bili' }, action: 'deny', reason: '深夜群里别刷 B 站' },
    { match: { channel: 'private', category: 'bili' }, action: 'allow', reason: '私聊放 B 站' },
  ],
};
const nightGroupBili = decideSceneTool({ key: group, name: 'mcp__snowluma__bili_video', now: at(3), config: matrixCfg });
assert.equal(nightGroupBili.allowed, false, '深夜群聊 B站 应被矩阵拦');
assert.equal(nightGroupBili.decision, 'matrix-deny');
assert.equal(nightGroupBili.reason, '深夜群里别刷 B 站');
const dayGroupBili = decideSceneTool({ key: group, name: 'mcp__snowluma__bili_video', now: at(12), config: matrixCfg });
assert.equal(dayGroupBili.decision, 'policy-deny', '白天没命中矩阵 → 回落旧策略');
const privateBili = decideSceneTool({ key: priv, name: 'mcp__snowluma__bili_like', now: at(3), config: matrixCfg });
assert.equal(privateBili.allowed, true, '私聊 B站 应被矩阵放行（覆盖旧策略的禁止）');
assert.equal(privateBili.decision, 'matrix-allow');

// 规则缺省维度 = 通配；动作非法 = 跳过
assert.equal(evaluateSceneMatrix([{ match: {}, action: 'deny' }], { category: 'bili', tool: 'x' }).hit, true);
assert.equal(evaluateSceneMatrix([{ match: { channel: 'group' }, action: 'maybe' }], { channel: 'group' }).hit, false, '非法 action 跳过');
assert.equal(evaluateSceneMatrix([{ match: { channel: 'group' }, action: 'deny' }], { channel: 'private' }).hit, false);
assert.equal(evaluateSceneMatrix(null, { channel: 'group' }).hit, false);

// ── 4b. 声明式场地（venue 覆盖）：没有会话 key 也要判、也要分类 ─────────────
// 只读调度子 agent 在桥接 /api/sessions 里查不到自己，旧实现因此一律放行。
const dispatchCfg = {
  enabled: true,
  shadow: false,
  matrix: [{ match: { venue: 'dispatch', category: 'bili' }, action: 'deny', reason: '只读子 agent 不许刷 B站' }],
};
const noKey = decideSceneTool({ key: '', name: 'mcp__snowluma__bili_watch', venue: 'dispatch', channel: 'dispatch', config: dispatchCfg });
assert.equal(noKey.allowed, false, '声明了场地就必须判');
assert.equal(noKey.venue, 'dispatch');
assert.equal(noKey.channel, 'dispatch');
assert.equal(noKey.decision, 'matrix-deny');
assert.equal(noKey.reason, '只读子 agent 不许刷 B站');
const noKeyGeneric = decideSceneTool({ key: '', name: 'web_fetch', venue: 'dispatch', channel: 'dispatch', config: dispatchCfg });
assert.equal(noKeyGeneric.allowed, true, '矩阵按 category 命中，generic 不该连带被拦');
assert.equal(noKeyGeneric.category, 'generic');
// 既不声明场地、也没有会话 key → 不判（开发会话 / 无会话上下文保持零影响）
const nothingDeclared = decideSceneTool({ key: '', name: 'mcp__snowluma__bili_watch', config: dispatchCfg });
assert.equal(nothingDeclared.allowed, true);
assert.equal(nothingDeclared.venue, '');
// 会话 key 仍然优先：给了 key 就用 key 推场地，不会被 venue 覆盖成别的通道
const byKey = decideSceneTool({ key: 'group:123', name: 'mcp__snowluma__bili_watch', venue: 'dispatch', now: at(3), config: dispatchCfg });
assert.equal(byKey.venue, 'dispatch', '显式 venue 优先（挂载方比反查更可信）');


// ── 5. 接线：两个 QQ preset 各挂一行 + 壳文件指回唯一实现 ───────────────────
// 注意 `\r?\n`：本机 core.autocrlf=true，新工作树 checkout 出来是 CRLF，
// 只写 `\n` 会让这条断言在「干净的第二个工作树」里假红（main 里恰好是 LF 才一直绿）。
for (const preset of ['qq-chat', 'qq-chat-v2']) {
  const yml = fs.readFileSync(path.join(ROOT, 'dsh', 'agent-presets', preset, 'agent.cordis.yml'), 'utf8');
  assert.match(yml, /- id: qq-scene-gate\r?\n\s+name: \.\/qq-scene-gate\.mjs/, `${preset} 没挂 qq-scene-gate`);
  const shell = fs.readFileSync(path.join(ROOT, 'dsh', 'agent-presets', preset, 'qq-scene-gate.mjs'), 'utf8');
  assert.match(shell, /plugins\/coreecho\/qq-scene-gate\.mjs/, `${preset} 的壳没指回唯一实现`);
  // 作用域必须挂在 preset 里（guard 只影响该 agent）——bundle 级挂载会把规则套到所有会话
  assert.ok(!fs.existsSync(path.join(ROOT, 'plugins', 'coreecho', 'cordis.patch.yml')) || !fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho', 'cordis.patch.yml'), 'utf8').includes('qq-scene-gate'), '不许在 bundle 级挂 qq-scene-gate');
}

// ── 5b. 只读调度子 agent 也挂了守卫（声明式场地 dispatch）────────────────────
// 它是 bili_watch / web_search 的主场地，没有会话 key；不挂这里，那两个类别的
// 采样永远只有 QQ 的样本，「样本没异常」就会被误读成「不需要拦」（2026-12-10 核对）。
{
  const yml = fs.readFileSync(path.join(ROOT, 'dsh', 'agent-presets', 'coreecho-dispatch', 'agent.cordis.yml'), 'utf8');
  assert.match(yml, /- id: dispatch-scene-gate\r?\n\s+name: \.\/scene-gate\.mjs/, 'coreecho-dispatch 没挂 dispatch-scene-gate');
  const shell = fs.readFileSync(path.join(ROOT, 'dsh', 'agent-presets', 'coreecho-dispatch', 'scene-gate.mjs'), 'utf8');
  assert.match(shell, /plugins\/coreecho\/dispatch-scene-gate\.mjs/, 'dispatch 的壳没指回唯一实现');
  const dispatchMod = await import('../plugins/coreecho/dispatch-scene-gate.mjs?case=identity');
  assert.equal(dispatchMod.name, 'dispatch-scene-gate', 'dispatch 守卫的名字必须与 QQ 的分开（日志/排障要能一眼分开）');
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'coreecho', 'package.json'), 'utf8'));
assert.equal(pkg.exports['./qq-scene-gate.mjs'], './qq-scene-gate.mjs', 'package.json 没导出 qq-scene-gate.mjs');
assert.ok(pkg.files.includes('qq-scene-gate.mjs'), 'package.json files 缺 qq-scene-gate.mjs');
// 通用守卫与 dispatch 挂载点也必须导出/随包分发，否则安装后 preset 里的 ./scene-gate.mjs 指向空气
for (const file of ['scene-gate-guard.mjs', 'dispatch-scene-gate.mjs']) {
  assert.equal(pkg.exports[`./${file}`], `./${file}`, `package.json 没导出 ${file}`);
  assert.ok(pkg.files.includes(file), `package.json files 缺 ${file}`);
}

// 统一配置的层级：socialV2.tools 必须认，老位置 tools 也要认（读错层级 = 闸门静默变关）
const pluginMod = await import('../plugins/coreecho/qq-scene-gate.mjs?case=configpath');
assert.deepEqual(
  pluginMod.pickSceneGateConfig({ socialV2: { tools: { sceneGate: { enabled: true, shadow: false } } } }),
  { enabled: true, shadow: false, matrix: null },
  '必须从 socialV2.tools.sceneGate 读（2026-12-07 真实 bug）',
);
assert.deepEqual(
  pluginMod.pickSceneGateConfig({ tools: { sceneGate: { enabled: true } } }),
  { enabled: true, shadow: true, matrix: null },
  '老位置 tools.sceneGate 仍要兼容',
);
assert.equal(pluginMod.pickSceneGateConfig({}).enabled, false, '没有配置必须是关');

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
