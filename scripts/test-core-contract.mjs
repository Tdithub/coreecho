// [localpatch:core-contract] Phase 0 契约回归：
//   1. 信封收敛（surface 必需且合法 / relation 不猜 / 冻结 / 不动入参）；
//   2. 决策入口 decide（关着也有完整答复 / 开着出倾向 / 纯函数 / 不动记忆卡）；
//   3. 只读服务 createCoreService（冻结、无写通道、读快照失败可降级）。
// 纯离线：不连 QQ / DSH，不读盘。
// 运行：node scripts/test-core-contract.mjs
import assert from 'node:assert/strict';
import {
  CORE_CONTRACT_VERSION,
  CORE_SURFACES,
  CORE_VENUES,
  CORE_KINDS,
  CoreContractError,
  normalizeEnvelope,
  makeEnvelope,
  isValidSurface,
  decide,
  createCoreService,
  assertReadOnlyService,
  FORBIDDEN_SERVICE_KEYS,
} from '../src/core-contract.js';

// ── 0. 版本与枚举 ─────────────────────────────────────────────────────────
assert.equal(CORE_CONTRACT_VERSION, '1.0.0', '契约主版本');
assert.deepEqual([...CORE_SURFACES], ['qq', 'bili', 'pet']);
assert.ok(CORE_VENUES.includes('private') && CORE_KINDS.includes('message'));

// ── 1. 信封收敛 ───────────────────────────────────────────────────────────
assert.ok(isValidSurface('qq') && isValidSurface('ext:steam-launcher'), '内置与扩展表面都合法');
assert.ok(!isValidSurface('weibo') && !isValidSurface('ext:') && !isValidSurface(''), '未知/空表面非法');

const env = normalizeEnvelope({ surface: 'qq', venue: 'public', who: '10001', text: '在吗', relation: 3 });
assert.equal(env.surface, 'qq');
assert.equal(env.venue, 'public');
assert.equal(env.kind, 'message', 'kind 缺省为 message');
assert.equal(env.who, '10001');
assert.equal(env.relation, 3);
assert.equal(env.text, '在吗');
assert.ok(env.ts > 0 && Object.isFrozen(env), '信封必须冻结');
assert.ok(Object.isFrozen(env.context), 'context 也要冻结');

// 非法值不猜：venue / kind 落到安全默认
const rough = normalizeEnvelope({ surface: 'bili', venue: '公开?', kind: '???' });
assert.equal(rough.venue, 'private', 'venue 非法 → 最保守的 private（不会误当公开）');
assert.equal(rough.kind, 'message');

// relation 给不出就留 null —— 绝不默认 0（0=陌生会静默改变隐私口径）
assert.equal(makeEnvelope({ surface: 'qq', relation: 9 }).relation, null, '越界档位 → null');
assert.equal(makeEnvelope({ surface: 'qq', relation: 'x' }).relation, null, '非数字 → null');
assert.equal(makeEnvelope({ surface: 'qq', relation: 0 }).relation, 0, '显式 0 保留');

// 不动入参
const input = { surface: 'pet', text: '原话', context: { topic: '雨' } };
const inputSnapshot = JSON.stringify(input);
normalizeEnvelope(input);
assert.equal(JSON.stringify(input), inputSnapshot, 'normalizeEnvelope 不得改动入参');

// 失败可见且可行动：带 code + hint
for (const [label, bad] of [['缺 surface', {}], ['未知表面', { surface: 'weibo' }]]) {
  let caught = null;
  try { normalizeEnvelope(bad); } catch (error) { caught = error; }
  assert.ok(caught instanceof CoreContractError, `${label} 应抛 CoreContractError`);
  assert.ok(caught.code && caught.hint, `${label} 必须带 code 与 hint（AGENTS §1.7）`);
}

// ── 2. 决策入口 ───────────────────────────────────────────────────────────
// 关着 → 仍然给出结构完整的答复（不抛异常）：这是「常开」的含义
const off = decide({ surface: 'qq', text: '你好' }, { config: {} });
assert.equal(off.meta.enabled, false);
assert.equal(off.meta.disabled, true);
assert.equal(off.decision, null);
assert.equal(off.envelope.surface, 'qq', '答复里要回显信封，便于审计');
assert.ok(Array.isArray(off.memories) && Array.isArray(off.schemas) && Array.isArray(off.liking));

// 开着（最小决策：只用零成本语气判定）
const on = decide({ surface: 'qq', text: '我今天好累，什么都不想干' }, {
  card: { records: [] },
  config: { enabled: true, affect: true },
});
assert.equal(on.meta.enabled, true);
assert.ok(on.affect && typeof on.affect.tone === 'string', '最小决策必须产出语气判定');
assert.ok(on.meta.decisionSource.includes('affect'), 'decisionSource 要写明谁参与了判断');

// 完整决策：给一条高相似记忆，应当召回并给出倾向
const card = {
  records: [
    { text: '今天下雨了，一起听雨声很安静', weight: 5, valence: 0.7, clarity: 'clear', recallCount: 2, ts: Date.now() - 86400000 },
  ],
};
const AT = 1795191247000; // 钉住时钟：信封 ts 缺省会取 Date.now()，纯函数断言必须先固定它
const full = decide({ surface: 'qq', venue: 'private', who: '10001', text: '今天下雨了', ts: AT }, {
  card,
  config: { enabled: true, affect: true, predict: { enabled: true, topK: 3, minSimilarity: 0 } },
});
assert.ok(full.prediction, 'predict 打开时要有预测');
assert.ok(typeof full.decision === 'string' && full.decision.length > 0, '要有倾向（趋近/观望/回避）');
assert.ok(full.meta.decisionSource.includes('predict-affect'));

// 纯函数：同输入同输出；且不动记忆卡
const cardSnapshot = JSON.stringify(card);
const again = decide({ surface: 'qq', venue: 'private', who: '10001', text: '今天下雨了', ts: AT }, {
  card,
  config: { enabled: true, affect: true, predict: { enabled: true, topK: 3, minSimilarity: 0 } },
});
assert.equal(JSON.stringify(again), JSON.stringify(full), 'decide 必须是纯函数');
assert.equal(JSON.stringify(card), cardSnapshot, 'decide 不得改动记忆卡（只读）');

// 接线不得把 undefined 拼进结果
assert.ok(!JSON.stringify(full).includes('undefined'), '结果里不得出现 undefined');

// ── 3. 只读服务 ───────────────────────────────────────────────────────────
const service = createCoreService({
  readCard: () => card,
  readConfig: () => ({ enabled: true, affect: true }),
});
assert.ok(Object.isFrozen(service), '服务必须冻结');
assert.ok(Object.isFrozen(service.terminal), '终端子树也要冻结');

const ro = assertReadOnlyService(service);
assert.equal(ro.ok, true, `服务不得有写通道，越界：${ro.offenders.join(',')}`);
for (const key of FORBIDDEN_SERVICE_KEYS) {
  assert.ok(!(key in service), `契约不得暴露 ${key}`);
}

const st = service.terminal.status();
assert.equal(st.enabled, true);
assert.equal(st.contractVersion, CORE_CONTRACT_VERSION);

const viaService = service.terminal.decide({ surface: 'qq', text: '在吗' });
assert.ok(viaService.affect, '经服务调用应能拿到判断');
const desc = service.describe();
assert.equal(desc.readOnly, true);
assert.ok(desc.surfaces.includes('qq') && desc.kinds.includes('command'));

// 读快照失败 → 降级成「关着的终端」答复，不炸调用方，但必须留日志
const logs = [];
const broken = createCoreService({
  readCard: () => { throw new Error('模拟读盘失败'); },
  readConfig: () => ({}),
  log: (m) => logs.push(m),
});
const degraded = broken.terminal.decide({ surface: 'qq', text: '在吗' });
assert.equal(degraded.meta.disabled, true, '读失败要降级而不是抛');
assert.equal(logs.length, 1, '降级必须留一条日志（失败可见）');
assert.ok(String(logs[0]).includes('模拟读盘失败'), '日志要带原因');

// 参数校验
let badDeps = null;
try { createCoreService({ readCard: null }); } catch (error) { badDeps = error; }
assert.ok(badDeps instanceof CoreContractError && badDeps.code, '非法依赖要抛结构化错误');

assert.equal(assertReadOnlyService(null).ok, false, '非对象必须判为不合格');

console.log('core contract tests OK');
