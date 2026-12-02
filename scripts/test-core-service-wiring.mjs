// [localpatch:core-contract] Phase 1 接线断言测试（纯离线，沙盒跑）。
// 守什么：
//   1) createHostCoreService 造出的 Service 形状正确、只读、无写通道（含宿主真实读卡路径）；
//   2) ExtensionHost 收窄后扩展 api 只拿只读门面，api.core 就是同一个 Service；
//   3) 宿主 index.js 的两处接线没被意外删掉（防回退金丝雀）。
// 运行：node scripts/test-core-service-wiring.mjs（npm run test:core-service-wiring）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

import {
  CORE_CONTRACT_VERSION,
  FORBIDDEN_SERVICE_KEYS,
  assertReadOnlyService,
} from '../src/core-contract.js';
import { CORE_TERMINAL_VERSION } from '../core/core-terminal.js?rev=20261203-v12-memory';
import { createHostCoreService } from '../plugins/coreecho/lib/core-service-host.js';
import { ExtensionHost } from '../plugins/coreecho/lib/extensions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AT = 1795191247000; // 钉死时钟，测试不依赖真实时间

// ── 1) 宿主 Service 本体 ────────────────────────────────────────────────
const logs = [];
const service = createHostCoreService({ log: (m) => logs.push(String(m)) });

assert.equal(service.version, CORE_CONTRACT_VERSION, 'service.version 应等于契约版本');
assert.equal(typeof service.terminal.decide, 'function', 'terminal.decide 应存在');
assert.equal(typeof service.terminal.status, 'function', 'terminal.status 应存在');
assert.equal(typeof service.describe, 'function', 'describe 应存在');

const described = service.describe();
assert.equal(described.contractVersion, CORE_CONTRACT_VERSION);
assert.ok(Array.isArray(described.surfaces) && described.surfaces.length === 3, 'surfaces 应为 qq/bili/pet');
assert.equal(described.readOnly, true, 'Service 必须自我声明只读');

// 只读机制：父层 + terminal 子树都冻结；13 个写通道名一个都不存在
assert.ok(Object.isFrozen(service), 'service 顶层应冻结');
assert.ok(Object.isFrozen(service.terminal), 'service.terminal 子树应冻结');
assertReadOnlyService(service); // 内部会扫父层与 terminal，发现写通道直接抛
for (const key of FORBIDDEN_SERVICE_KEYS) {
  assert.ok(!(key in service) && !(key in service.terminal), `写通道 ${key} 不应出现在 Service 上`);
}

// 真实读卡路径（沙盒里有 gitignored 的真实记忆卡）：decide 必须能跑通且结构完整
const verdict = service.terminal.decide(
  { surface: 'qq', venue: 'public', kind: 'message', ts: AT, text: '你好呀', who: '123456' },
);
assert.equal(verdict.contractVersion, CORE_CONTRACT_VERSION);
// 形状版本必须钉常量，不许写死数字：2026-12-01 接情绪再激活时 4→5，这条写死的 4
// 让「终端结果形状变了」这件事整整瞒了一轮（它不在 audit 名单里，sweep 才捞出来）。
assert.equal(verdict.terminalVersion, CORE_TERMINAL_VERSION);
assert.equal(verdict.envelope.surface, 'qq');
assert.equal(verdict.meta.venue, 'public');
assert.ok(Array.isArray(verdict.meta.decisionSource), 'decisionSource 应为数组');
assert.ok(typeof verdict.meta.recordCount === 'number' && verdict.meta.recordCount >= 0,
  'recordCount 应为数字（真实卡应为 800+，沙盒环境允许为 0）');
// 终端默认关着（Q1 拍板前 enabled=false 是预期）：此时 queryCore 短路，
// affect/decision 为 null 是**契约行为**，不是缺陷；开着时的完整结构
// 已由 scripts/test-core-contract.mjs（注入 enabled:true 的 config）覆盖。
assert.equal(verdict.meta.disabled, true, '默认配置下 meta.disabled 应为 true');
assert.equal(verdict.affect, null, '终端关着时 affect 应为 null（短路，不浪费计算）');
assert.equal(verdict.decision, null, '终端关着时 decision 应为 null');

// 关着的状态也要如实报告（Q1 拍板前 enabled=false 是预期）
const status = service.terminal.status();
assert.equal(status.enabled, false, 'Q1 拍板前终端默认关着');

// ── 2) ExtensionHost 集成：扩展拿到的 api.core 就是这个 Service ─────────
// 砍链一刀（2026-12-01）：原 memHandles + api.memory 只读门面随 QQ⇄B站 同步通道整删。
// 下面反向钉 assert.ok(!api.memory) 就是它的墓碑：门面回来时（不管带不带写通道）都红。
const bridgeHandles = {
  status: () => ({ running: false }),
  start: () => { throw new Error('写通道不应被扩展拿到'); },
  stop: () => { throw new Error('写通道不应被扩展拿到'); },
  restart: () => { throw new Error('写通道不应被扩展拿到'); },
  call: () => { throw new Error('写通道不应被扩展拿到'); },
};
const host = new ExtensionHost({
  platforms: { register: () => () => {} },
  core: service,
  bridge: bridgeHandles,
  log: () => {},
});
const api = host.createApi({ id: 'demo', name: 'demo', capabilities: [] }, [], []);

assert.ok(api.core, '注册了 core Service 时 api.core 应非 null');
assert.equal(api.core.version, CORE_CONTRACT_VERSION, 'api.core 应是同一个契约版本');
assert.ok(Object.isFrozen(api.core), 'api.core 应冻结');
// 同一性：门面必须包着宿主那个 Service，而不是再造一个
assert.equal(api.core.describe().version, service.describe().version);
const verdictViaExt = api.core.terminal.decide(
  { surface: 'pet', venue: 'private', kind: 'message', ts: AT, text: '在吗' },
);
assert.equal(verdictViaExt.envelope.surface, 'pet', '扩展路径的 decide 也要可用');

// 扩展 API 上的写通道必须**不存在**（不存在比抛错更硬）
const LEAK_PROBES = [
  ['bridge', ['start', 'stop', 'restart', 'call']],
  ['core', [...FORBIDDEN_SERVICE_KEYS]],
];
for (const [facet, names] of LEAK_PROBES) {
  assert.ok(api[facet], `api.${facet} 应存在`);
  for (const name of names) {
    assert.ok(!(name in api[facet]), `写通道 ${facet}.${name} 不应出现在扩展 API 上`);
  }
}
// 砍链墓碑：QQ⇄B站 同步通道删除后 api.memory 门面整体不存在（曾经它是「只读」门面，
// 但留着空壳会让新扩展以为有记忆可拿 —— 见 lib/extensions.js 同日期注释）。
assert.ok(!api.memory, 'api.memory 应已随 QQ⇄B站 同步通道删除，不应再出现在扩展 API 上');
assert.ok(Object.isFrozen(api.bridge), '只读门面应冻结');

// ── 3) 老宿主降级：没注册 core 时 api.core === null，不抛 ───────────────
const hostBare = new ExtensionHost({
  platforms: { register: () => () => {} },
  bridge: bridgeHandles, log: () => {},
});
const apiBare = hostBare.createApi({ id: 'demo2', name: 'demo2', capabilities: [] }, [], []);
assert.equal(apiBare.core, null, '未注册 core Service 时 api.core 应为 null（调用方兜底）');

// ── 4) 宿主接线金丝雀：index.js 里两处接线不能被意外删掉 ─────────────────
const hostSource = readFileSync(path.join(ROOT, 'plugins/coreecho/lib/index.js'), 'utf8');
assert.ok(hostSource.includes("ctx.provide('coreecho'"), 'index.js 应保留 ctx.provide(coreecho, ...) 接线');
assert.ok(hostSource.includes('core: coreService'), 'index.js 应把 coreService 传给 ExtensionHost');
// 单实例：createHostCoreService 在 apply 里只允许**调用**一次——两个入口
// （ctx.provide / ExtensionHost）必须共用同一个对象，构造两回就会有两份读快照、
// 两份状态，等于把「单一决策中枢」拆成两半。
// 数调用而不是数整个文件：import 行不匹配 `(` 调用形态，注释里也不会出现 `(`。
const createCalls = (hostSource.match(/createHostCoreService\(\{/g) ?? []).length;
assert.equal(createCalls, 1, `createHostCoreService 只应被调用一次，实际 ${createCalls}`);

console.log('core service wiring tests OK');
