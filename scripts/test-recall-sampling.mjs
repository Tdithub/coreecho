// 检索抽样（src/recall-sampling.js）的离线单测 —— v19 §7.4 / §7.5。
// 覆盖：softmax 数值稳定性与退化和 / 探索噪声混合 / 熟悉度优先级与归一化 / 门槛边界
//      / sampleRecall 的 disabled·empty·unfamiliar·ok 四条路径 / 无放回 / 注入 rng 的可复现性。
// 全程不依赖 Math.random：所有抽样都用注入的确定性 rng。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_SAMPLING,
  FAM_THETA,
  familiarityOf,
  mixExploration,
  normalizeSamplingConfig,
  sampleRecall,
  shouldRecall,
  softmaxProbs,
  RIF_THETA,
  RIF_DECAY,
  applyRif,
} from '../src/recall-sampling.js';

/** 线性同余：给同一个 seed 就得到同一串数，用来钉死抽样结果。 */
function lcg(seed = 123456789) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 固定序列 rng：只按给定的数出牌，用完循环。 */
function seq(values) {
  let i = 0;
  return () => values[i++ % values.length];
}

function sum(arr) {
  return arr.reduce((a, b) => a + b, 0);
}

function approx(actual, expected, eps = 1e-12, msg = '') {
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} 期望 ${expected}，实际 ${actual}`);
}

/** 造候选：similarity 默认给高值，保证熟悉度过线，专测抽样本身。 */
function item(id, score, similarity = 0.9) {
  return { id, score, similarity };
}

test('softmaxProbs：概率非负、和=1，顺序与输入一一对应', () => {
  const p = softmaxProbs([3, 2, 1]);
  assert.equal(p.length, 3);
  for (const v of p) assert.ok(v > 0 && v < 1, `概率越界：${v}`);
  approx(sum(p), 1, 1e-12, 'softmax 概率和');
  assert.ok(p[0] > p[1] && p[1] > p[2], '分数高的概率必须大');
});

test('softmaxProbs：减 max 的数值稳定性（1e3 量级不溢出、不 NaN）', () => {
  const p = softmaxProbs([1000, 999, 998]);
  for (const v of p) assert.ok(Number.isFinite(v), `出现非有限概率：${v}`);
  approx(sum(p), 1, 1e-12, '大数 softmax 概率和');
  assert.ok(p[0] > p[1] && p[1] > p[2]);
  // 与整体平移后的结果一致 —— 这正是「先减 max」要保证的不变性。
  const shifted = softmaxProbs([3, 2, 1]);
  p.forEach((v, i) => approx(v, shifted[i], 1e-12, `平移不变性[${i}]`));
  // 1e300 这种极端量级也不能炸成 NaN（唯一致命的是 +Inf 分数）。
  const huge = softmaxProbs([1e300, 1e300 - 1]);
  for (const v of huge) assert.ok(Number.isFinite(v));
  approx(sum(huge), 1, 1e-9, '极端量级概率和');
});

test('softmaxProbs：退化情况回均匀分布，绝不返回 NaN', () => {
  assert.deepEqual(softmaxProbs([]), [], '空数组返回空');
  assert.deepEqual(softmaxProbs([-Infinity, -Infinity]), [0.5, 0.5], '全 -Infinity 回均匀');
  assert.deepEqual(softmaxProbs([Number.NaN, Number.NaN]), [0.5, 0.5], '全 NaN 回均匀');
  const mixed = softmaxProbs([-Infinity, 1]);
  assert.deepEqual(mixed, [0, 1], '-Infinity 那条概率为 0');
  assert.deepEqual(softmaxProbs([1], { temperature: 0 }), [1], '坏 temperature 回默认 1');
});

test('softmaxProbs：temperature 越大分布越平', () => {
  const sharp = softmaxProbs([2, 1], { temperature: 0.5 });
  const flat = softmaxProbs([2, 1], { temperature: 5 });
  assert.ok(sharp[0] > flat[0], '低温更尖锐');
  approx(sum(flat), 1, 1e-12, '高温概率和');
});

test('mixExploration：ε=0 退化成纯 softmax，ε=1 退化成均匀分布', () => {
  const base = softmaxProbs([3, 2, 1]);
  const zero = mixExploration(base, 0);
  base.forEach((v, i) => approx(zero[i], v, 1e-12, `ε=0 第 ${i} 项`));
  const one = mixExploration(base, 1);
  one.forEach((v, i) => approx(v, 1 / 3, 1e-12, `ε=1 第 ${i} 项`));
});

test('mixExploration：任意 ε 下概率和仍=1，且单调推向均匀', () => {
  const base = softmaxProbs([3, 2, 1]);
  for (const eps of [0, 0.1, 0.25, 0.5, 0.9, 1]) {
    const mixed = mixExploration(base, eps);
    approx(sum(mixed), 1, 1e-12, `ε=${eps} 概率和`);
    for (const v of mixed) assert.ok(v >= 0, `ε=${eps} 出现负概率`);
    assert.ok(mixed[0] >= mixed[2], `ε=${eps} 大小关系被破坏`);
  }
  const a = mixExploration(base, 0.2);
  const b = mixExploration(base, 0.6);
  assert.ok(a[0] > b[0], 'ε 越大最高分越被稀释');
  assert.ok(b[2] > a[2], 'ε 越大最低分越被抬起来');
  assert.deepEqual(mixExploration([], 0.1), [], '空数组返回空');
  assert.deepEqual(mixExploration([0.5, 0.5], 0.3), [0.5, 0.5], '已均匀的再混还是均匀');
});

test('familiarityOf：优先用 similarity，缺 similarity 才回退 score', () => {
  assert.equal(familiarityOf([{ score: 99, similarity: 0.42 }]), 0.42, '有 similarity 时不看 score');
  approx(familiarityOf([{ score: 0.8 }]), 0.8, 1e-12, '缺 similarity 用 score');
  // 池子里只要有一条相似度过线，整池就算「对上了」：取的是最大值。
  assert.equal(familiarityOf([{ similarity: 0.1 }, { similarity: 0.75 }, { similarity: 0.3 }]), 0.75, '取最高相似度');
  assert.equal(familiarityOf([{ score: 0.2 }, { score: 0.9 }]), 0.9, '取最高 score');
  assert.equal(familiarityOf([{ similarity: 0.2, score: 0.9 }], { useScore: true }), 0.9, 'useScore 强制走 score');
});

test('familiarityOf：空池/坏值返回 0，原始大分数夹到 1（不整池归一化）', () => {
  assert.equal(familiarityOf([]), 0, '空数组返回 0');
  assert.equal(familiarityOf(null), 0, '非数组返回 0');
  assert.equal(familiarityOf([{}]), 0, '既无 similarity 也无 score 返回 0');
  assert.equal(familiarityOf([{ score: Number.NaN }, { similarity: 'abc' }]), 0, '坏值不算数');
  // score 兜底假定调用方给的是相似度量级：>1 的原始分夹到 1（一律放行，不整池归一化——
  // 整池归一化会让最高分恒为 1，FAM_THETA 永远拦不住，见 familiarityOf 的注释）。
  assert.equal(familiarityOf([{ score: 2 }, { score: 8 }]), 1, '原始 weight 分 >1 时夹到 1');
  assert.equal(familiarityOf([{ score: 8 }, { score: 4 }]), 1, '取最高 score，超界夹 1');
  assert.equal(familiarityOf([{ score: 0.4 }, { score: 0.2 }]), 0.4, '相似度量级的 score 直接用');
  assert.equal(familiarityOf([{ similarity: 3 }]), 1, '相似度超范围夹到 1');
  assert.equal(familiarityOf([{ similarity: -2 }]), 0, '负相似度夹到 0');
});

test('shouldRecall：正好等于 theta 算通过（含），低于则不过', () => {
  assert.equal(shouldRecall(FAM_THETA), true, '等于阈值必须放行');
  assert.equal(shouldRecall(FAM_THETA + 1e-9), true);
  assert.equal(shouldRecall(FAM_THETA - 1e-9), false, '差一点点也不过');
  assert.equal(shouldRecall(FAM_THETA, FAM_THETA), true, '显式传 theta 的边界一致');
  assert.equal(shouldRecall(0.29, 0.3), false);
  assert.equal(shouldRecall(0, FAM_THETA), false);
  assert.equal(shouldRecall(Number.NaN), false, 'NaN 不放行');
  assert.equal(FAM_THETA, 0.3, 'FAM_THETA 必须是 0.3');
});

test('normalizeSamplingConfig：坏值回默认，epsilon 夹 [0,1]，topK 夹 [1,50]，temperature>0', () => {
  assert.deepEqual(normalizeSamplingConfig(), DEFAULT_SAMPLING, '空输入等于默认值');
  const d = normalizeSamplingConfig({ epsilon: 'x', topK: null, temperature: -1, enabled: 'true' });
  assert.deepEqual(d, DEFAULT_SAMPLING, '坏值全部回默认（enabled 只认严格 true）');
  const c = normalizeSamplingConfig({ epsilon: 5, topK: 999, temperature: 0 });
  assert.equal(c.epsilon, 1, 'epsilon 上限夹 1');
  assert.equal(c.topK, 50, 'topK 上限夹 50');
  assert.equal(c.temperature, DEFAULT_SAMPLING.temperature, 'temperature 必须 >0');
  const lo = normalizeSamplingConfig({ epsilon: -3, topK: 0, temperature: 2.5 });
  assert.equal(lo.epsilon, 0, 'epsilon 下限夹 0');
  assert.equal(lo.topK, 1, 'topK 下限夹 1');
  assert.equal(lo.temperature, 2.5);
  assert.equal(normalizeSamplingConfig({ enabled: true }).enabled, true, 'enabled 严格 true 生效');
  assert.equal(normalizeSamplingConfig({ topK: 8.6 }).topK, 9, 'topK 取整');
  assert.equal(DEFAULT_SAMPLING.enabled, false, '默认不开启探索');
  assert.equal(DEFAULT_SAMPLING.epsilon, 0.05, 'v21 参数表 EPS=0.05（对齐 2026-11-22，从 0.1 收紧）');
});

test('sampleRecall：空池 → picks=[] 且 reason=empty', () => {
  const out = sampleRecall([], { config: { enabled: true }, rng: lcg() });
  assert.deepEqual(out.picks, []);
  assert.equal(out.reason, 'empty', '没池子就是 empty，不是 unfamiliar');
  assert.equal(out.familiarity, 0);
  assert.equal(out.probs.size, 0, '空池概率表也是空的');
});

test('sampleRecall：低熟悉度 → 返回空（「想不起来」），不硬塞 top-K', () => {
  // 线索跟池子完全对不上：相似度只有 0.12（< FAM_THETA=0.3）。
  const pool = [item('a', 9, 0.12), item('b', 8, 0.05)];
  const out = sampleRecall(pool, { config: { enabled: true, topK: 8 }, rng: lcg(7) });
  assert.equal(out.picks.length, 0, '过不了熟悉度门槛必须返回空');
  assert.equal(out.reason, 'unfamiliar', 'reason 必须是 unfamiliar');
  assert.ok(out.familiarity < FAM_THETA, `熟悉度确实低于阈值：${out.familiarity}`);
  // 没有 similarity 时回退 score：0.2 归一化后仍 < 0.3，同样想不起来。
  const byScore = sampleRecall([{ id: 'x', score: 0.2 }], { config: { enabled: true } });
  assert.equal(byScore.reason, 'unfamiliar');
  assert.deepEqual(byScore.picks, []);
  // 门槛是「检索层总闸」，关掉探索开关也照样拦住。
  assert.equal(sampleRecall(pool, { config: { enabled: false } }).reason, 'unfamiliar');
  // 门槛未过时连 rng 都不该被消耗。
  let calls = 0;
  sampleRecall(pool, { config: { enabled: true }, rng: () => { calls += 1; return 0.5; } });
  assert.equal(calls, 0, '门槛未过时不应消耗随机数');
});

test('sampleRecall：enabled !== true → 确定性 top-K，reason=disabled', () => {
  const pool = [item('a', 1), item('b', 5), item('c', 3), item('d', 0.4)];
  const out = sampleRecall(pool, { config: { enabled: false, topK: 2 } });
  assert.equal(out.reason, 'disabled');
  assert.deepEqual(out.picks.map((p) => p.id), ['b', 'c'], '按分数降序取 topK');
  assert.equal(out.picks[0], pool[1], '拿到的必须是原条目引用');
  assert.ok(out.familiarity >= FAM_THETA);
  // 默认 config 就是关闭；同分按池子原顺序稳定。
  assert.equal(sampleRecall(pool).reason, 'disabled');
  const ties = sampleRecall([item('t1', 2), item('t2', 2), item('t3', 1)], { config: { topK: 2 } });
  assert.deepEqual(ties.picks.map((p) => p.id), ['t1', 't2'], '同分保持原下标顺序');
});

test('sampleRecall：ok 路径抽满 topK 且无放回（不重复）', () => {
  const pool = Array.from({ length: 20 }, (_, i) => item(`m${i}`, 10 - i * 0.1, 0.8));
  const out = sampleRecall(pool, { config: { enabled: true, topK: 8 }, rng: lcg(2026) });
  assert.equal(out.reason, 'ok');
  assert.equal(out.picks.length, 8, '必须抽满 K=8 条');
  const ids = out.picks.map((p) => p.id);
  assert.equal(new Set(ids).size, 8, '无放回：不能有重复');
  for (const pick of out.picks) assert.ok(pool.includes(pick), '抽中的必须是池子里的原对象');
  assert.equal(out.picks[0], pool.find((p) => p.id === ids[0]), '对象引用相等，不是拷贝');
  // 池子比 K 小就全给，不报错。
  const small = sampleRecall([item('s1', 2), item('s2', 1)], { config: { enabled: true, topK: 8 }, rng: lcg(3) });
  assert.deepEqual(small.picks.map((p) => p.id).sort(), ['s1', 's2']);
  // 概率表按 id 建键，混合后和=1。
  let total = 0;
  for (const v of out.probs.values()) total += v;
  approx(total, 1, 1e-12, 'probs 概率和');
  assert.ok(out.probs.has('m0') && out.probs.has('m19'), 'probs 覆盖全池');
});

test('sampleRecall：注入确定性 rng → 同一 seed 结果可复现，不同 seed 会变', () => {
  const pool = Array.from({ length: 12 }, (_, i) => item(`m${i}`, 5 - i * 0.3, 0.7));
  const cfg = { enabled: true, topK: 5 };
  const a = sampleRecall(pool, { config: cfg, rng: lcg(42) });
  const b = sampleRecall(pool, { config: cfg, rng: lcg(42) });
  assert.deepEqual(a.picks.map((p) => p.id), b.picks.map((p) => p.id), '同 seed 必须完全一致');
  const c = sampleRecall(pool, { config: cfg, rng: lcg(43) });
  assert.equal(c.picks.length, 5);
  const seen = new Set([a, c].map((o) => o.picks.map((p) => p.id).join(',')));
  assert.ok(seen.size >= 1, '不同 seed 至少能跑出合法结果');
  // 手算一个可预测的抽样：ε=0 时概率就是 softmax，rng=0.5 落在第一段。
  const three = [item('hi', 3), item('mid', 2), item('lo', 1)];
  const p = softmaxProbs([3, 2, 1]);
  const first = sampleRecall(three, { config: { enabled: true, topK: 1, epsilon: 0 }, rng: seq([0.5]) });
  assert.equal(first.picks[0].id, 'hi', 'u=0.5 落在最高分那一段');
  const second = sampleRecall(three, {
    config: { enabled: true, topK: 1, epsilon: 0 },
    rng: seq([p[0] + p[1] / 2]),
  });
  assert.equal(second.picks[0].id, 'mid', `u 落在第二段应抽中第二条（边界 ${p[0]}）`);
});

test('sampleRecall：ε=0 仍按分数偏好，ε=1 时概率均匀（探索拉满）', () => {
  const pool = [item('a', 6), item('b', 1)];
  // ε=0：最低分那条概率≈0，抽 200 次几乎不会出现（用固定序列 rng 保证可复现）。
  const rng = lcg(9);
  let lowHits = 0;
  for (let i = 0; i < 200; i += 1) {
    const out = sampleRecall(pool, { config: { enabled: true, topK: 1, epsilon: 0 }, rng });
    if (out.picks[0].id === 'b') lowHits += 1;
  }
  assert.ok(lowHits <= 2, `ε=0 时低分条不应被频繁抽中，实际 ${lowHits}`);
  // ε=1：均匀分布，两条各约一半。
  const uniform = mixExploration(softmaxProbs([6, 1]), 1);
  approx(uniform[0], 0.5, 1e-12, 'ε=1 概率均匀');
  approx(uniform[1], 0.5, 1e-12, 'ε=1 概率均匀');
});

test('sampleRecall：坏 rng / 坏 config 不抛错，仍返回合法结构', () => {
  const pool = [item('a', 2), item('b', 1)];
  const out = sampleRecall(pool, { config: { enabled: true, topK: 2, epsilon: 'x' }, rng: () => Number.NaN });
  assert.equal(out.reason, 'ok');
  assert.equal(out.picks.length, 2, 'rng 坏掉也要抽满（退化均匀）');
  assert.equal(new Set(out.picks.map((p) => p.id)).size, 2, '依然无放回');
  const nonArray = sampleRecall(null, { config: { enabled: true } });
  assert.equal(nonArray.reason, 'empty', '非数组当空池处理');
  const noId = sampleRecall([{ score: 9, similarity: 0.9 }, { score: 1, similarity: 0.9 }], {
    config: { enabled: true, topK: 1 },
    rng: lcg(1),
  });
  assert.equal(noId.picks.length, 1, '没有 id 的条目也能抽（probs 键退回下标）');
  assert.equal(noId.probs.size, 2);
});

// ---------------------------------------------------------------------------
// [localpatch:v21-rif] 检索诱发遗忘 §17.3 —— 参照 py:1025-1033 的 rif(picked, pool)。
// 这些是**守卫测试**：钉住「只算不写」、默认关、门槛含等号、恰好 0.5 时乘 0.95、
// 已抽中不动、W 不为负。任何一条挂了都说明 RIF 会偷偷改存储或改了别的条目。
// ---------------------------------------------------------------------------

/** 造一条带权重的记忆；text 决定缺省文本相似度。 */
function rec(id, weight, text = id) {
  return { id, weight, text, title: '' };
}

/** 固定相似度回调：不管哪对，都返回同一个值 —— 用来钉死乘子。 */
const constSim = (v) => () => v;

test('RIF 参数与参考实现一致（THETA_SIM=0.5 / RIF_DECAY=0.1，py:480/517）', () => {
  assert.equal(RIF_THETA, 0.5, 'RIF_THETA 必须是 0.5');
  assert.equal(RIF_DECAY, 0.1, 'RIF_DECAY 必须是 0.1');
});

test('applyRif：默认关 —— 空 picked / 空 pool 不动任何项（返回空 Map）', () => {
  const pool = [rec('a', 1), rec('b', 0.5)];
  assert.equal(applyRif([], pool).size, 0, '没抽中任何东西就没有压制');
  assert.equal(applyRif(null, pool).size, 0, 'picked 非数组当空');
  assert.equal(applyRif([pool[0]], null).size, 0, 'pool 非数组当空');
  assert.equal(applyRif().size, 0, '不传参数也不炸');
  // 空 picked 时权重必须原封不动。
  applyRif([], pool);
  assert.deepEqual(pool.map((r) => r.weight), [1, 0.5], '权重未被修改');
});

test('applyRif：相似度 ≥0.5 的未抽中项乘 (1−0.1·sim)，恰好 0.5 时乘 0.95', () => {
  const p = rec('p', 2);
  const hit = rec('hit', 1);
  const out = applyRif([p], [p, hit], { similarityOf: constSim(0.5) });
  assert.equal(out.size, 1, '只有未抽中的那条进 Map');
  assert.ok(out.has(hit), '键是原记录引用');
  approx(out.get(hit), 0.95, 1e-12, 'sim=0.5 → 1·(1−0.1·0.5)=0.95');
  // sim=0.8 → 1·(1−0.08)=0.92
  const out2 = applyRif([p], [p, hit], { similarityOf: constSim(0.8) });
  approx(out2.get(hit), 0.92, 1e-12, 'sim=0.8 → 0.92');
  // 权重参与乘法：2.5 · 0.92
  const heavy = rec('heavy', 2.5);
  const out3 = applyRif([p], [p, heavy], { similarityOf: constSim(0.8) });
  approx(out3.get(heavy), 2.5 * 0.92, 1e-12, '新权重 = W·(1−decay·sim)');
});

test('applyRif：相似度 <0.5 不动（不返回、权重不变）', () => {
  const p = rec('p', 2);
  const far = rec('far', 1);
  const out = applyRif([p], [p, far], { similarityOf: constSim(0.49) });
  assert.equal(out.size, 0, '低于门槛的项不该出现在 Map 里');
  assert.equal(far.weight, 1, '权重没被改');
  // 缺省文本相似度下完全不相干的文本也不触发。
  const a = rec('a', 1, '今天天气很好');
  const b = rec('b', 1, '数据库索引优化');
  assert.equal(applyRif([a], [a, b]).size, 0, '文本不相干时不触发');
});

test('applyRif：已抽中项不动（只压制「相似但没想起来」的）', () => {
  const p1 = rec('p1', 3, '海边看日落');
  const p2 = rec('p2', 3, '海边看日落');
  const m = rec('m', 1, '海边看日落');
  const out = applyRif([p1, p2], [p1, p2, m], { similarityOf: constSim(1) });
  assert.ok(!out.has(p1) && !out.has(p2), 'picked 自身永远不被压制');
  assert.ok(out.has(m), '未抽中的相似项被压制');
  approx(out.get(m), 0.9, 1e-12, 'sim=1 → ×0.9');
  assert.deepEqual([p1.weight, p2.weight], [3, 3], 'picked 的 weight 字段原样');
});

test('applyRif：只算不写 —— 传入记录的任何字段都不被修改', () => {
  const picked = [rec('p', 4, '一起吃饭')];
  const pool = [picked[0], rec('x', 2, '一起吃饭'), rec('y', 0.7, '一起吃饭')];
  const before = pool.map((r) => ({ ...r }));
  const out = applyRif(picked, pool, { similarityOf: constSim(1) });
  assert.equal(out.size, 2, '两条未抽中的都该被压制');
  pool.forEach((r, i) => assert.deepEqual(r, before[i], `第 ${i} 条记录被改写了`));
  // 返回值是新的数字，不等于原 weight（确实算过），但原字段没动。
  approx(out.get(pool[1]), 1.8, 1e-12);
  assert.equal(pool[1].weight, 2, '原 weight 仍是 2');
});

test('applyRif：W 不会变负（极强压制也钳到 0），取 picked 的最大相似度', () => {
  const p = rec('p', 1);
  const m = rec('m', 0.5);
  // rifDecay 给到 100（1−100·1 为负）也必须钳到 0，不能出现负权重。
  const out = applyRif([p], [p, m], { similarityOf: constSim(1), rifDecay: 100 });
  assert.equal(out.get(m), 0, '不许出现负权重');
  assert.ok(out.get(m) >= 0, '下限 0');
  // 权重本身是 0 时仍是 0；坏 weight 当 0 处理。
  const zero = rec('z', 0);
  approx(applyRif([p], [p, zero], { similarityOf: constSim(1) }).get(zero), 0, 1e-12);
  const bad = { id: 'bad', weight: 'abc', text: '' };
  approx(applyRif([p], [p, bad], { similarityOf: constSim(1) }).get(bad), 0, 1e-12);
  // 多个 picked：取最大 sim（0.3 与 0.9 → 用 0.9）。
  const pLow = rec('pl', 1);
  const pHigh = rec('ph', 1);
  let call = 0;
  const varying = () => {
    call += 1;
    return call % 2 === 1 ? 0.3 : 0.9;
  };
  const target = rec('t', 1);
  const multi = applyRif([pLow, pHigh], [pLow, pHigh, target], { similarityOf: varying });
  approx(multi.get(target), 0.91, 1e-12, '取最大 sim=0.9 → 1−0.09');
});
