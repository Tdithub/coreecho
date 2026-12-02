// [localpatch:associative-network] 联想网络 A_ij + 传播激活检索（大纲 §5）测试。
// 纯函数、零 IO、零 embedding 依赖：测版本/枚举、默认关、相似度/建边/强化/衰减/传播。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSOC_VERSION,
  DEFAULT_ASSOC_CONFIG,
  normalizeAssocConfig,
  normalizeAssocList,
  textSimilarity,
  edgeWeight,
  linkCandidates,
  buildAssoc,
  reinforceAssoc,
  decayAssoc,
  spreadActivation,
} from '../src/associative-network.js';

test('版本号', () => {
  assert.equal(ASSOC_VERSION, 1);
});

test('normalizeAssocConfig 默认关（只有显式 true 才开）', () => {
  assert.equal(normalizeAssocConfig({}).enabled, false);
  assert.equal(normalizeAssocConfig({ enabled: false }).enabled, false);
  assert.equal(normalizeAssocConfig({ enabled: true }).enabled, true);
  // 非对象输入也走默认
  assert.equal(normalizeAssocConfig(null).enabled, false);
  assert.equal(normalizeAssocConfig('x').enabled, false);
});

test('normalizeAssocConfig 单键覆盖 + 越界钳制', () => {
  const cfg = normalizeAssocConfig({ enabled: true, thetaSim: 0.7, hops: 99, decayAct: -1 });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.thetaSim, 0.7);
  assert.equal(cfg.hops, 6); // 钳到 0..6
  assert.equal(cfg.decayAct, 0); // 钳到 0..1
  assert.equal(cfg.maxEdgesPerRecord, DEFAULT_ASSOC_CONFIG.maxEdgesPerRecord); // 未覆盖保留默认
});

test('textSimilarity：相同=1、无关=0、部分重叠', () => {
  assert.equal(textSimilarity('你好', '你好'), 1);
  assert.equal(textSimilarity('', ''), 0);
  assert.equal(textSimilarity('abc', 'xyz'), 0);
  // 你好 vs 你好吗：A={你好} B={你好,好吗} → Dice 2*1/3
  assert.ok(Math.abs(textSimilarity('你好', '你好吗') - 2 / 3) < 1e-9);
});

test('edgeWeight：alphaEdge*sim 封顶 aMax', () => {
  assert.equal(edgeWeight(0.5, { alphaEdge: 0.5, aMax: 5 }), 0.25);
  assert.equal(edgeWeight(1, { alphaEdge: 0.5, aMax: 5 }), 0.5);
  assert.equal(edgeWeight(1, { alphaEdge: 10, aMax: 5 }), 5); // 封顶
});

test('normalizeAssocList：去非法项 + 去重 + 钳制', () => {
  const out = normalizeAssocList([
    { id: 'a', w: 0.5 },
    { id: 'a', w: 0.7 },   // 重复 id → 保留第一条
    { id: '', w: 0.5 },    // 空 id → 丢
    { id: 'b', w: 0 },     // w<=0 → 丢
    { id: 'c', w: -1 },    // 负 → 丢
    'junk',                // 非对象 → 丢
    { id: 'd', w: 1.5 },   // 正常
  ]);
  assert.deepEqual(out, [{ id: 'a', w: 0.5 }, { id: 'd', w: 1.5 }]);
  assert.deepEqual(normalizeAssocList(null), []);
  assert.deepEqual(normalizeAssocList('x'), []);
});

test('linkCandidates：相似度门槛 + 跳过自己/forgotten + 封顶条数', () => {
  const existing = [
    { id: 'x', title: '完全不同的', text: 'abcdefgh', clarity: 'vivid' },
    { id: 'y', title: '你好世界', text: '你好世界内容', clarity: 'vivid' },
    { id: 'z', title: '你好世界', text: '你好世界内容', clarity: 'forgotten' }, // forgotten 跳过
  ];
  const cands = linkCandidates(
    { id: 'n', title: '你好世界', text: '你好世界内容' },
    existing,
    { thetaSim: 0.5, maxEdgesPerRecord: 8 },
  );
  assert.equal(cands.length, 1);
  assert.equal(cands[0].id, 'y');
  assert.ok(cands[0].sim >= 0.5);
});

test('buildAssoc：建边结果为 {id, w}', () => {
  const existing = [
    { id: 'y', title: '你好世界', text: '你好世界内容', clarity: 'vivid' },
  ];
  const out = buildAssoc(
    { id: 'n', title: '你好世界', text: '你好世界内容' },
    existing,
    { thetaSim: 0.5, alphaEdge: 0.5, aMax: 5, maxEdgesPerRecord: 8 },
  );
  assert.deepEqual(out, [{ id: 'y', w: 0.5 }]); // sim=1 → min(5, 0.5*1)=0.5
});

test('reinforceAssoc：共检索强化，封顶 aMax，不动的边不变', () => {
  const rec = { assoc: [{ id: 'b', w: 0.4 }, { id: 'c', w: 0.3 }] };
  const out = reinforceAssoc(rec, ['b'], { reinforce: 0.1, aMax: 5 });
  assert.deepEqual(out, [{ id: 'b', w: 0.5 }, { id: 'c', w: 0.3 }]);
});

test('decayAssoc：乘性衰减 A_ij·(1−λ) + 低于 pruneBelow 断边', () => {
  // v19 §5.3：decayEdge 现为乘性速率 λ，不再是每日减法量。
  const rec = { assoc: [{ id: 'b', w: 0.03 }, { id: 'c', w: 0.5 }] };
  const out = decayAssoc(rec, { decayEdge: 0.01, pruneBelow: 0.01 });
  // b: 0.03*0.99=0.0297 保留；c: 0.5*0.99=0.495 保留
  assert.deepEqual(out, [{ id: 'b', w: 0.0297 }, { id: 'c', w: 0.495 }]);
  // 衰减后低于阈值断边（用大 λ 让结果确定低于 pruneBelow）
  const pruned = decayAssoc({ assoc: [{ id: 'b', w: 0.015 }] }, { decayEdge: 0.5, pruneBelow: 0.01 });
  assert.deepEqual(pruned, []); // 0.015*0.5=0.0075 < 0.01
});

// ---- v19 对齐追加断言 ----

test('decayAssoc 乘性特征：大权边衰减量 > 小权边，且恒 >= 0', () => {
  const out = decayAssoc(
    { assoc: [{ id: 'big', w: 5 }, { id: 'small', w: 0.5 }] },
    { decayEdge: 0.1, pruneBelow: 0.01 },
  );
  const byId = Object.fromEntries(out.map((e) => [e.id, e.w]));
  const bigLoss = 5 - byId.big;   // 5 -> 4.5，损失 0.5
  const smallLoss = 0.5 - byId.small; // 0.5 -> 0.45，损失 0.05
  assert.ok(Math.abs(byId.big - 4.5) < 1e-9);
  assert.ok(Math.abs(byId.small - 0.45) < 1e-9);
  assert.ok(bigLoss > smallLoss, '乘性：大权边绝对衰减量更大'); // 减法时两者相等
  assert.ok(out.every((e) => e.w >= 0), '权重恒非负');
});

test('decayAssoc 边界：保留 w >= pruneBelow', () => {
  // 0.5*0.99 = 0.495，pruneBelow=0.495 → 恰好等于阈值，应保留
  const kept = decayAssoc({ assoc: [{ id: 'x', w: 0.5 }] }, { decayEdge: 0.01, pruneBelow: 0.495 });
  assert.deepEqual(kept, [{ id: 'x', w: 0.495 }]);
  // 略低于阈值则断边
  const cut = decayAssoc({ assoc: [{ id: 'x', w: 0.5 }] }, { decayEdge: 0.01, pruneBelow: 0.4951 });
  assert.deepEqual(cut, []);
});

test('buildAssoc 累加：同一对记忆建两次边权增加且封顶 aMax', () => {
  const existing = [{ id: 'y', title: '你好世界', text: '你好世界内容', clarity: 'vivid' }];
  const fresh = { id: 'n', title: '你好世界', text: '你好世界内容' };
  const cfg = { thetaSim: 0.5, alphaEdge: 0.5, aMax: 5, maxEdgesPerRecord: 8 };
  const first = buildAssoc(fresh, existing, cfg);              // 0 + 0.5 = 0.5
  assert.deepEqual(first, [{ id: 'y', w: 0.5 }]);
  const second = buildAssoc({ ...fresh, assoc: first }, existing, cfg); // 0.5 + 0.5 = 1.0
  assert.deepEqual(second, [{ id: 'y', w: 1 }]);
  // 封顶：aMax=0.6 → min(0.6, 0.5+0.5)=0.6
  const capped = buildAssoc({ ...fresh, assoc: first }, existing, { ...cfg, aMax: 0.6 });
  assert.deepEqual(capped, [{ id: 'y', w: 0.6 }]);
});

test('buildAssoc/linkCandidates：外部 similarity 回调优先于 bigram Dice', () => {
  // 两段文本 bigram 无重叠（Dice=0），但外部回调判定完全相似 → 应据此建边
  const fresh = { id: 'n', title: 'abcdef', text: '' };
  const existing = [{ id: 'm', title: 'ghijkl', text: '', clarity: 'vivid' }];
  assert.equal(textSimilarity('abcdef', 'ghijkl'), 0, 'bigram 口径下本不该建边');
  const cfg = { thetaSim: 0.5, alphaEdge: 0.5, aMax: 5, maxEdgesPerRecord: 8 };
  // 回调返回 1 → 建边 w=0.5
  const withCb = buildAssoc(fresh, existing, cfg, () => 1);
  assert.deepEqual(withCb, [{ id: 'm', w: 0.5 }], '外部相似度命中则优先');
  // 回调返回 0 → 不建边（证明不是靠 bigram 建出来的）
  const withZero = buildAssoc(fresh, existing, cfg, () => 0);
  assert.deepEqual(withZero, [], '外部相似度否决则无边');
  // linkCandidates 直接吃回调
  const cands = linkCandidates(fresh, existing, cfg, () => 0.8);
  assert.deepEqual(cands, [{ id: 'm', sim: 0.8 }]);
});

test('reinforceAssoc：已导出 + 增加边权 + 封顶 aMax', () => {
  assert.equal(typeof reinforceAssoc, 'function', 'reinforceAssoc 必须导出');
  const rec = { assoc: [{ id: 'b', w: 0.4 }] };
  // +0.1
  const bumped = reinforceAssoc(rec, ['b'], { reinforce: 0.1, aMax: 5 });
  assert.deepEqual(bumped, [{ id: 'b', w: 0.5 }]);
  // 封顶 aMax
  const capped = reinforceAssoc({ assoc: [{ id: 'b', w: 4.95 }] }, ['b'], { reinforce: 0.1, aMax: 5 });
  assert.deepEqual(capped, [{ id: 'b', w: 5 }]);
});

test('spreadActivation：2 跳传播 + 不回灌种子 + 每跳乘 decayAct', () => {
  const recA = { id: 'a', assoc: [{ id: 'b', w: 0.5 }] };
  const recB = { id: 'b', assoc: [{ id: 'c', w: 0.5 }] };
  const recC = { id: 'c', assoc: [] };
  const delta = spreadActivation(
    [{ id: 'a', act: 2 }],
    [recA, recB, recC],
    { hops: 2, decayAct: 0.5 },
  );
  // hop1: a→b = 2*0.5*0.5 = 0.5；hop2: b→c = 0.5*0.5*0.5 = 0.125
  assert.equal(delta.get('b'), 0.5);
  assert.equal(delta.get('c'), 0.125);
  assert.equal(delta.has('a'), false); // 种子不在结果里
});

test('spreadActivation：hops=1 只扩散一跳；decayAct=0 不扩散', () => {
  const recA = { id: 'a', assoc: [{ id: 'b', w: 0.5 }] };
  const recB = { id: 'b', assoc: [{ id: 'c', w: 0.5 }] };
  const recC = { id: 'c', assoc: [] };
  const one = spreadActivation([{ id: 'a', act: 2 }], [recA, recB, recC], { hops: 1, decayAct: 0.5 });
  assert.equal(one.get('b'), 0.5);
  assert.equal(one.has('c'), false);
  const none = spreadActivation([{ id: 'a', act: 2 }], [recA, recB, recC], { hops: 2, decayAct: 0 });
  assert.equal(none.size, 0);
});

test('spreadActivation：无向图（反向边自动补上，可从 b 回到 a 之外传播）', () => {
  // 只有 A.assoc 存了 A→B，但传播应从 B 也能触达 A（无向）。这里验证反向边被补上：
  // 种子是 b，应能经反向边扩散到 a（a 非种子时）。
  const recA = { id: 'a', assoc: [{ id: 'b', w: 0.5 }] };
  const recB = { id: 'b', assoc: [] };
  const delta = spreadActivation([{ id: 'b', act: 1 }], [recA, recB], { hops: 1, decayAct: 1 });
  assert.equal(delta.get('a'), 0.5); // 反向边 b→a = 1*0.5*1 = 0.5
});
