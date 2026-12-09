// 测试 src/liking.js（好感维度：面向对象的效价聚合）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIKING_VERSION,
  DEFAULT_LIKING_CONFIG,
  normalizeLikingConfig,
  targetOf,
  aggregateValence,
  liking,
  likingAll,
  likingIndex,
  netOf,
  retrievalFactor,
  haloAdjust,
  suppressionScale,
  weightDelta,
  approachWithLiking,
  applyLikingFeedback,
} from '../src/liking.js';

// 造记录的小工具：默认一条「关于主人、正面、权重1、置信度0.9」的记录。
const rec = (over = {}) => ({
  id: 'mem_test',
  text: '测试',
  tags: ['owner'],
  isSelf: false,
  senderId: '',
  weight: 1,
  confidence: 0.9,
  eValencePos: 1,
  eValenceNeg: 0,
  ...over,
});

test('版本号与默认配置', () => {
  assert.equal(LIKING_VERSION, 2);
  assert.equal(DEFAULT_LIKING_CONFIG.enabled, false);
  assert.equal(DEFAULT_LIKING_CONFIG.negBias, 1.0);
  assert.equal(DEFAULT_LIKING_CONFIG.kappaLike, 0.3);
  assert.equal(DEFAULT_LIKING_CONFIG.halo, 0.3);
  assert.equal(DEFAULT_LIKING_CONFIG.rLike, 0.3);
});

test('normalizeLikingConfig({}) 默认关，数值用默认', () => {
  const c = normalizeLikingConfig({});
  assert.equal(c.enabled, false);
  assert.equal(c.negBias, 1.0);
  assert.equal(c.kappaLike, 0.3);
});

test('normalizeLikingConfig 显式 true 才开，单键覆盖', () => {
  const c = normalizeLikingConfig({ enabled: true, negBias: 2, kappaLike: 0.5 });
  assert.equal(c.enabled, true);
  assert.equal(c.negBias, 2);
  assert.equal(c.kappaLike, 0.5);
});

test('normalizeLikingConfig 非对象输入回退默认', () => {
  for (const bad of [null, 1, 'x', []]) {
    const c = normalizeLikingConfig(bad);
    assert.equal(c.enabled, false);
    assert.equal(c.negBias, 1.0);
  }
});

test('normalizeLikingConfig 数值越界钳制', () => {
  const c = normalizeLikingConfig({ negBias: 99, kappaLike: -1 });
  assert.equal(c.negBias, 5);
  assert.equal(c.kappaLike, 0);
});

test('targetOf：她自己的话 → self', () => {
  assert.equal(targetOf(rec({ isSelf: true, tags: [] })), 'self');
});

test('targetOf：主人的话（tags 含 owner）→ owner', () => {
  assert.equal(targetOf(rec({ tags: ['owner'] })), 'owner');
});

test('targetOf：群友的话（senderId）→ qq:<号>', () => {
  assert.equal(targetOf(rec({ tags: [], senderId: '12345' })), 'qq:12345');
});

test('targetOf：无主（B站/空）→ null', () => {
  assert.equal(targetOf(rec({ tags: [], senderId: '' })), null);
  assert.equal(targetOf(null), null);
});

test('targetOf 优先级：isSelf 优先于 owner 标签', () => {
  assert.equal(targetOf(rec({ isSelf: true, tags: ['owner'] })), 'self');
});

test('aggregateValence 全正面 → net>0，Ln=0', () => {
  const r = aggregateValence([rec(), rec({ id: 'b' })], { negBias: 1 });
  assert.equal(r.Ln, 0);
  assert.ok(r.Lp > 0);
  assert.ok(r.net > 0);
  assert.equal(r.count, 2);
});

test('aggregateValence 全负面 → net<0，Lp=0', () => {
  const r = aggregateValence([rec({ eValencePos: 0, eValenceNeg: 1 })], { negBias: 1 });
  assert.equal(r.Lp, 0);
  assert.ok(r.Ln > 0);
  assert.ok(r.net < 0);
});

test('aggregateValence 又爱又恨 → Lp、Ln 都保留', () => {
  const r = aggregateValence([rec({ eValencePos: 1, eValenceNeg: 1 })], { negBias: 1 });
  assert.ok(r.Lp > 0);
  assert.ok(r.Ln > 0);
  // negBias=1 且 Lp==Ln → net≈0
  assert.ok(Math.abs(r.net) < 1e-6);
});

test('aggregateValence 空/无权重 → 全零', () => {
  const r = aggregateValence([], { negBias: 1 });
  assert.deepEqual(r, { Lp: 0, Ln: 0, net: 0, count: 0, skipped: 0, evidence: [], wp: 0, wn: 0, sum: 0 });
  const r2 = aggregateValence([rec({ weight: 0 })], { negBias: 1 });
  assert.equal(r2.count, 0);
});

// [localpatch:liking-denominator-guard] 分母防御：弱信号不投票（真数据上 761 条 |效价|≈0.06 的
// 弱信号把 net 放大成「对主人好感 −0.68」，见 docs/cases/2026-11-19-core-e2e-test.md 发现一）。
test('分母防御：全是弱信号 → 没看法（net=0），不再被小分母放大', () => {
  const weak = Array.from({ length: 20 }, (_, i) => rec({
    id: `weak${i}`, eValencePos: 0.01, eValenceNeg: 0.06,
  }));
  const guarded = aggregateValence(weak, { negBias: 1 });
  assert.equal(guarded.count, 0);
  assert.equal(guarded.net, 0);
  assert.equal(guarded.skipped, 20);
  // 关掉防御（minStrength=0）就是修之前的行为：少量弱负面被归一化放大成极端读数。
  // [localpatch:liking-confidence-shrink] 同时关掉收缩，否则看不到"未设防"的原貌。
  const raw = aggregateValence(weak, { negBias: 1, minStrength: 0, confidenceShrink: false });
  assert.equal(raw.count, 20);
  assert.ok(raw.net < -0.7, `未设防时弱负面被放大（实际 ${raw.net}）`);
  // 只关防御、不关收缩：同样那 20 条证据（-0.714），收缩因子 20/23≈0.87 → -0.621
  const shrunkOnly = aggregateValence(weak, { negBias: 1, minStrength: 0 });
  assert.equal(shrunkOnly.count, 20);
  assert.ok(shrunkOnly.net > raw.net, `收缩应把极端读数往 0 拉（${shrunkOnly.net} vs ${raw.net}）`);
  assert.ok(Math.abs(shrunkOnly.shrink - 20 / 23) < 1e-12, `20 条的收缩因子应为 20/23（实际 ${shrunkOnly.shrink}）`);
  assert.ok(shrunkOnly.net < -0.5, '20 条仍算"证据不少"，只该被收一点点，不该收成没看法');
});

test('分母防御：一条强信号 + 一堆弱信号 → 强信号说了算，弱信号只被跳过', () => {
  const strong = rec({ id: 'strong', text: '主人好', eValencePos: 0.9, eValenceNeg: 0 });
  const weak = Array.from({ length: 10 }, (_, i) => rec({
    id: `w${i}`, eValencePos: 0, eValenceNeg: 0.06,
  }));
  const r = aggregateValence([strong, ...weak], { negBias: 1 });
  assert.equal(r.count, 1);
  assert.equal(r.skipped, 10);
  assert.deepEqual(r.evidence.map((e) => e.id), ['strong']);
  // [localpatch:liking-confidence-shrink] 只有一条证据投票 → net 被 ×1/4 收着（0.94 → 0.235）。
  // 这里的语义是「方向对，但只凭一条别太笃定」，不是「弱信号又赢了」——所以验的是
  // ①方向仍是正的、②净读数小于未收缩时的净读数、③收缩只来自证据量。
  assert.ok(r.netRaw > 0.9, `未收缩的净读数应接近 +1（实际 ${r.netRaw}）`);
  assert.equal(r.shrink, 0.25);
  assert.ok(r.net > 0, '方向仍是正的');
  assert.ok(r.net < r.netRaw, '证据只有一条，读数应被往 0 收');
  // 关掉收缩 → 回到旧口径
  const old = aggregateValence([strong, ...weak], { negBias: 1, confidenceShrink: false });
  assert.ok(old.net > 0.9, `关掉收缩应回到旧口径（实际 ${old.net}）`);
});

test('分母防御：minStrength 可配、默认 0.15、越界钳制', () => {
  assert.equal(DEFAULT_LIKING_CONFIG.minStrength, 0.15);
  assert.equal(normalizeLikingConfig({}).minStrength, 0.15);
  assert.equal(normalizeLikingConfig({ minStrength: 0.4 }).minStrength, 0.4);
  assert.equal(normalizeLikingConfig({ minStrength: 0 }).minStrength, 0);
  assert.equal(normalizeLikingConfig({ minStrength: 5 }).minStrength, 1);
  assert.equal(normalizeLikingConfig({ minStrength: 'x' }).minStrength, 0.15);
  // 门槛以下（含边界）：0.14 跳过、0.15 留下
  const low = aggregateValence([rec({ eValencePos: 0.14, eValenceNeg: 0 })], {});
  assert.equal(low.count, 0);
  const edge = aggregateValence([rec({ eValencePos: 0.15, eValenceNeg: 0 })], {});
  assert.equal(edge.count, 1);
});

test('aggregateValence 置信度加权：低置信负面影响更小', () => {
  const pos = rec({ confidence: 1, eValencePos: 1, eValenceNeg: 0 });
  const negLow = rec({ id: 'neg', confidence: 0.5, eValencePos: 0, eValenceNeg: 1 });
  const r = aggregateValence([pos, negLow], { negBias: 1 });
  // Lp = 1/(1+0.5)=0.667，Ln = 0.5/(1+0.5)=0.333 → net>0（负面被低置信压住）
  assert.ok(r.Lp > r.Ln);
  assert.ok(r.net > 0);
});

test('aggregateValence negBias>1：负面更伤好感', () => {
  const mixed = rec({ eValencePos: 0.5, eValenceNeg: 0.5 });
  const r1 = aggregateValence([mixed], { negBias: 1 });
  const r2 = aggregateValence([mixed], { negBias: 2 });
  assert.ok(r2.net < r1.net);
});

test('liking(target) 只聚合该对象', () => {
  const ownerRec = rec({ text: '主人好' });
  const friendRec = rec({ tags: [], senderId: '999', text: '朋友好' });
  const r = liking('owner', [ownerRec, friendRec], { negBias: 1 });
  assert.equal(r.target, 'owner');
  assert.equal(r.count, 1);
  assert.deepEqual(r.evidence.map((e) => e.text), ['主人好']);
});

test('likingAll 分组 + 按 |net| 降序', () => {
  const ownerPos = rec({ text: '主人好', confidence: 1 });
  const ownerNeg = rec({ id: 'n', text: '主人生气', confidence: 1, eValencePos: 0, eValenceNeg: 1 });
  const friendPos = rec({ tags: [], senderId: '999', text: '朋友好' });
  const all = likingAll([ownerPos, ownerNeg, friendPos], { negBias: 1 });
  const targets = all.map((r) => r.target);
  // owner 两条（一正一负，|net|≈0），friend 一条（全正，|net|>0）→ friend 排最前
  assert.ok(targets.includes('owner'));
  assert.ok(targets.includes('qq:999'));
  assert.equal(all[0].target, 'qq:999');
});

// ── 反哺通路（大纲 §16 v6）─────────────────────────────────────────────

test('normalizeLikingConfig 反哺参数默认值', () => {
  const c = normalizeLikingConfig({});
  assert.equal(c.halo, 0.3);
  assert.equal(c.rLike, 0.3);
  assert.equal(c.gamma, 0.2);
});

test('normalizeLikingConfig 反哺参数越界钳制', () => {
  const c = normalizeLikingConfig({ halo: 9, rLike: -1, gamma: 5 });
  assert.equal(c.halo, 1);
  assert.equal(c.rLike, 0);
  assert.equal(c.gamma, 1);
});

test('likingIndex / netOf：批量查每个对象的好感', () => {
  const ownerPos = rec({ text: '主人好', confidence: 1 });
  const friendNeg = rec({ id: 'f', tags: [], senderId: '999', text: '朋友坑我', confidence: 1, eValencePos: 0, eValenceNeg: 1 });
  const idx = likingIndex([ownerPos, friendNeg], { negBias: 1 });
  assert.ok(idx.get('owner') > 0);
  assert.ok(idx.get('qq:999') < 0);
  assert.equal(netOf(idx, ownerPos) > 0, true);
  // 无 target 的记录 → 0（不偏置）
  assert.equal(netOf(idx, rec({ tags: [], senderId: '' })), 0);
  assert.equal(netOf(null, ownerPos), 0);
});

test('通路① retrievalFactor：高好感放大、低好感缩小、net=0 恒等', () => {
  assert.ok(retrievalFactor(1, 0.3) > 1);
  assert.ok(retrievalFactor(-1, 0.3) < 1);
  assert.equal(retrievalFactor(0, 0.3), 1);
  assert.equal(retrievalFactor(1, 0), 1); // 强度 0 = 不偏置
  // 对称：e^{+k} × e^{−k} = 1
  assert.ok(Math.abs(retrievalFactor(1, 0.3) * retrievalFactor(-1, 0.3) - 1) < 1e-9);
});

test('通路③ haloAdjust：喜欢的人坏事记轻，讨厌的人好事记轻', () => {
  // net>0（喜欢）：Vp 上调、Vn 下调
  const liked = haloAdjust(0.8, 0.8, 0.5, 0.3);
  assert.ok(liked.vp > 0.8);
  assert.ok(liked.vn < 0.8);
  // net<0（讨厌）：反过来
  const disliked = haloAdjust(0.8, 0.8, -0.5, 0.3);
  assert.ok(disliked.vp < 0.8);
  assert.ok(disliked.vn > 0.8);
  // net=0 / halo=0 → 恒等
  assert.deepEqual(haloAdjust(0.8, 0.4, 0, 0.3), { vp: 0.8, vn: 0.4 });
  assert.deepEqual(haloAdjust(0.8, 0.4, 0.5, 0), { vp: 0.8, vn: 0.4 });
  // 边界钳制在 [0,1]
  const clamped = haloAdjust(1, 1, 1, 1);
  assert.equal(clamped.vp, 1);
  assert.equal(clamped.vn, 0);
});

test('通路④ suppressionScale：只有正好感才削弱抑制（配重，防回音壁）', () => {
  assert.ok(suppressionScale(0.5) < 1);       // 喜欢 → 抑制变弱 → 负面记忆没那么难想起
  assert.equal(suppressionScale(-0.5), 1);    // 讨厌 → 不放大抑制
  assert.equal(suppressionScale(0), 1);
});

test('通路⑤ weightDelta：只有正好感加 W，且幅度 = gamma·rLike·net', () => {
  assert.ok(weightDelta(1, { rLike: 0.3, gamma: 0.2 }) > 0);
  assert.equal(weightDelta(-1, { rLike: 0.3, gamma: 0.2 }), 0); // 低好感不额外加权
  assert.equal(weightDelta(0, { rLike: 0.3, gamma: 0.2 }), 0);
  assert.ok(Math.abs(weightDelta(1, { rLike: 0.3, gamma: 0.2 }) - 0.06) < 1e-9);
});

test('通路② approachWithLiking：好感推近/推远，钳制 [0,1]', () => {
  assert.ok(approachWithLiking(0.5, 1, 0.3) > 0.5);
  assert.ok(approachWithLiking(0.5, -1, 0.3) < 0.5);
  assert.equal(approachWithLiking(0.5, 0, 0.3), 0.5);
  assert.equal(approachWithLiking(0.95, 1, 0.5), 1);  // 封顶
  assert.equal(approachWithLiking(0.05, -1, 0.5), 0); // 触底
});

// ── A21/v19 时间衰减：负向项 exp(−ageDays/tauLike)，旧怨和解 ────────────
test('A21：ageDays=0（显式/缺省）与旧公式逐项一致', () => {
  const a = rec({ id: 'a', confidence: 1, eValencePos: 0.8, eValenceNeg: 0 });
  const b = rec({ id: 'b', confidence: 0.5, eValencePos: 0, eValenceNeg: 0.6 });
  // [localpatch:liking-confidence-shrink] 本条验的是「衰减」与「旧公式逐项一致」，
  // 关掉收缩才是纯对照——收缩是另一条通路，混进来就验不清衰减对不对。
  const cfg = { negBias: 2, confidenceShrink: false };
  const r = aggregateValence([a, b], cfg);                       // 缺省 ageDays
  const r0 = aggregateValence([{ ...a, ageDays: 0 }, { ...b, ageDays: 0 }], cfg); // 显式 0
  // 手算旧公式：sum=1+0.5=1.5；wp=1·0.8=0.8；wn=0.5·0.6=0.3
  const Lp = 0.8 / 1.5;
  const Ln = 0.3 / 1.5;
  const expectedNet = (Lp - 2 * Ln) / (Lp + Ln + 1e-6);
  assert.ok(Math.abs(r.Lp - Lp) < 1e-12, `Lp=${r.Lp}`);
  assert.ok(Math.abs(r.Ln - Ln) < 1e-12, `Ln=${r.Ln}`);
  assert.ok(Math.abs(r.net - expectedNet) < 1e-12, `net=${r.net}`);
  assert.deepEqual([r0.Lp, r0.Ln, r0.net], [r.Lp, r.Ln, r.net]);
  // 收缩默认开着：同样两条证据，净读数被 ×2/5
  const shrunk = aggregateValence([a, b], { negBias: 2 });
  assert.equal(shrunk.count, 2);
  assert.equal(shrunk.shrink, 2 / 5);
  assert.ok(Math.abs(shrunk.net - expectedNet * 0.4) < 1e-12, `收缩后 net=${shrunk.net}`);
});

test('A21：ageDays=30 负向贡献明显变小、net 更接近正向（旧怨和解），正向不衰减', () => {
  const pos = rec({ id: 'pos', confidence: 1, eValencePos: 0.8, eValenceNeg: 0 });
  const negFresh = rec({ id: 'neg', confidence: 1, eValencePos: 0, eValenceNeg: 0.8, ageDays: 0 });
  const negOld = { ...negFresh, ageDays: 30 };
  const fresh = aggregateValence([pos, negFresh], { negBias: 1 });
  const aged = aggregateValence([pos, negOld], { negBias: 1 });
  // exp(-30/30)=exp(-1)≈0.368 → 负贡献只剩约 36.8%，net 向正移动
  assert.ok(Math.abs(aged.Ln - fresh.Ln * Math.exp(-1)) < 1e-12,
    `Ln 应按 exp(-1) 衰减：fresh=${fresh.Ln} aged=${aged.Ln}`);
  assert.ok(aged.Ln < fresh.Ln * 0.4, `ageDays=30 负向贡献应明显更小：${aged.Ln} vs ${fresh.Ln}`);
  assert.ok(aged.net > fresh.net, `旧怨和解后 net 应更接近正向：${aged.net} vs ${fresh.net}`);
  assert.ok(Math.abs(aged.Lp - fresh.Lp) < 1e-12, '正向效价 V⁺ 不衰减');
  // tauLike 可配：时间常数更小 → 衰减更快
  const fast = aggregateValence([pos, negOld], { negBias: 1, tauLike: 15 });
  assert.ok(fast.Ln < aged.Ln, `tauLike=15 应比 30 衰减更快：${fast.Ln} vs ${aged.Ln}`);
});

test('A21：net 恒在 [-1,1]（跨 ageDays / negBias / decayPositive）', () => {
  for (const ageDays of [0, 1, 30, 365, 1e6]) {
    for (const negBias of [0, 1, 3, 5]) {
      for (const decayPositive of [false, true]) {
        const r = aggregateValence([
          rec({ id: 'p', confidence: 1, eValencePos: 0.9, eValenceNeg: 0.1, ageDays }),
          rec({ id: 'n', confidence: 0.7, eValencePos: 0.1, eValenceNeg: 0.9, ageDays }),
        ], { negBias, decayPositive });
        assert.ok(Number.isFinite(r.net), `net 应有限：ageDays=${ageDays}`);
        assert.ok(r.net >= -1 && r.net <= 1,
          `net 越界：ageDays=${ageDays} negBias=${negBias} decayPositive=${decayPositive} net=${r.net}`);
      }
    }
  }
});

test('A21：tauLike/decayPositive 默认值与收口', () => {
  assert.equal(DEFAULT_LIKING_CONFIG.tauLike, 30);
  assert.equal(DEFAULT_LIKING_CONFIG.decayPositive, false);
  assert.equal(normalizeLikingConfig({}).tauLike, 30);
  assert.equal(normalizeLikingConfig({}).decayPositive, false);
  assert.equal(normalizeLikingConfig({ tauLike: 15 }).tauLike, 15);
  assert.equal(normalizeLikingConfig({ tauLike: 0 }).tauLike, 0.001);      // 除数必须为正
  assert.equal(normalizeLikingConfig({ tauLike: -5 }).tauLike, 0.001);
  assert.equal(normalizeLikingConfig({ decayPositive: true }).decayPositive, true);
  assert.equal(normalizeLikingConfig({ decayPositive: 'true' }).decayPositive, false); // 只有显式 true 才开
});

test('A21：likingIndex/netOf 经记录 ageDays 传导衰减（不二次衰减）', () => {
  const pos = rec({ text: '主人好', confidence: 1, eValencePos: 0.8, eValenceNeg: 0 });
  const oldNeg = rec({ id: 'n', text: '主人旧怨', confidence: 1, eValencePos: 0, eValenceNeg: 0.8, ageDays: 30 });
  const agedIndex = likingIndex([pos, oldNeg], { negBias: 1 });
  const freshIndex = likingIndex([pos, { ...oldNeg, ageDays: 0 }], { negBias: 1 });
  assert.ok(agedIndex.get('owner') > freshIndex.get('owner'), '索引里的 net 已含衰减');
  // netOf 只查表、不二次衰减：返回值与索引值一致
  assert.equal(netOf(agedIndex, oldNeg), agedIndex.get('owner'));
});

test('applyLikingFeedback：反馈 → 好感 delta 记账（可审计为什么变）', () => {
  // [localpatch:liking-confidence-shrink] delta 的符号与「增量记账 = 全量重算」是这条要验的事，
  // 收缩是另一条通路——先关掉它拿到纯对照，最后再单独验收缩也进得了增量记账。
  const cfg = { confidenceShrink: false };
  // 初始：一条正面记忆 → net 偏正
  const before = aggregateValence([
    rec({ weight: 10, confidence: 1, eValencePos: 0.9, eValenceNeg: 0, eLabel: 'joy' }),
  ], cfg);
  assert.ok(before.net > 0.8, `初始应接近 +1，实际 ${before.net}`);
  // 反馈：一条负面记忆 → net 被拉低，delta < 0
  const r = applyLikingFeedback(before, rec({ weight: 10, confidence: 1, eValencePos: 0, eValenceNeg: 0.9, eLabel: 'fear' }), cfg);
  assert.ok(r.after < before.net, '负面反馈应拉低好感');
  assert.ok(r.delta < 0, `delta 应为负，实际 ${r.delta}`);
  assert.equal(r.contribution.voted, true);
  // 增量结果应等于「一次性 aggregateValence 全部记忆」的结果
  const all = aggregateValence([
    rec({ weight: 10, confidence: 1, eValencePos: 0.9, eValenceNeg: 0, eLabel: 'joy' }),
    rec({ weight: 10, confidence: 1, eValencePos: 0, eValenceNeg: 0.9, eLabel: 'fear' }),
  ], cfg);
  assert.ok(Math.abs(r.after - all.net) < 1e-9, `增量记账应与全量重算一致（${r.after} vs ${all.net}）`);
  // 收缩开着时：增量与全量同样一致（before.count 传进来才是精确的）
  const cfg2 = {};
  const before2 = aggregateValence([rec({ weight: 10, confidence: 1, eValencePos: 0.9, eValenceNeg: 0, eLabel: 'joy' })], cfg2);
  assert.equal(before2.count, 1);
  const r2 = applyLikingFeedback(before2, rec({ weight: 10, confidence: 1, eValencePos: 0, eValenceNeg: 0.9, eLabel: 'fear' }), cfg2);
  const all2 = aggregateValence([
    rec({ weight: 10, confidence: 1, eValencePos: 0.9, eValenceNeg: 0, eLabel: 'joy' }),
    rec({ weight: 10, confidence: 1, eValencePos: 0, eValenceNeg: 0.9, eLabel: 'fear' }),
  ], cfg2);
  assert.equal(r2.count, 2);
  assert.ok(Math.abs(r2.after - all2.net) < 1e-9, `带收缩时增量也应与全量一致（${r2.after} vs ${all2.net}）`);
});

test('applyLikingFeedback：中性/弱信号反馈不投票，delta=0', () => {
  const before = aggregateValence([rec({ weight: 10, confidence: 1, eValencePos: 0.9, eValenceNeg: 0, eLabel: 'joy' })], {});
  const neutral = applyLikingFeedback(before, rec({ weight: 10, confidence: 1, eValencePos: 0.9, eValenceNeg: 0.9, eLabel: '中性' }), {});
  assert.equal(neutral.contribution.voted, false, '中性不投票');
  assert.equal(neutral.delta, 0, '中性反馈好感不变');
  const weak = applyLikingFeedback(before, rec({ weight: 10, confidence: 1, eValencePos: 0.05, eValenceNeg: 0.05, eLabel: 'joy' }), {});
  assert.equal(weak.contribution.skipped, 'weak', '弱信号被跳过');
  assert.equal(weak.delta, 0);
});
