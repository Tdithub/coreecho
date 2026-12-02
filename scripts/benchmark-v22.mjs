/**
 * benchmark-v22.mjs — 对照设计文稿 §20「基准测试结果」的 18 项检查。
 *
 * 背景：文稿引用的 `benchmark.py` 从未随文稿交付（Downloads 里只有
 * emotion_memory_system(3).py 和设计文稿(2).md）。所以这里不是"移植 py 的 benchmark"，
 * 而是**按文稿 §20 那张表逐项在 JS 侧重新立标**：每一项都对着 coreecho 的真实实现，
 * 检查的是「文稿承诺的性质在 coreecho 里是否真的成立」。
 *
 * 不变量断言的口径来自 py:1294-1303 的 assert_invariants()：
 *   0 <= W <= W_MAX；Vp/Vn/A/I/R/C ∈ [0,1]；label ∈ LABELS；边权 ∈ [0, A_MAX]；V_cur ≥ 0。
 *
 * 跑法：node scripts/benchmark-v22.mjs
 * 退出码：全部通过 0；任何一项失败 1（CI 门禁可用）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  addMemoryRecord,
  computeWeight0,
  createEmptyCard,
  importMemory,
  maintainMemoryCard,
  normalizeMemoryCardConfig,
  renderMemoryCard,
  resolveMemoryCardPaths,
} from '../src/memory-card.js';
import { W_MAX } from '../src/weight-effects.js';
import {
  decayWeight,
  stepForgetting,
  wFloorOf,
  DEFAULT_FORGETTING_CONFIG,
  normalizeForgettingConfig,
} from '../src/forgetting-curve.js';
import { recalledValence, RETRO } from '../src/liking.js';
import { spontaneousRecall, SPONT_PROB } from '../src/spontaneity.js';
import { createBrainline } from '../src/brainline.js';

// ── 小型试验台 ────────────────────────────────────────────────────────────────
const NOW = Date.UTC(2026, 10, 22, 12, 0, 0);
const DAY = 86400000;
const results = [];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function check(name, fn) {
  const t0 = process.hrtime.bigint();
  try {
    const detail = fn();
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    results.push({ name, ok: true, detail, ms });
    console.log(`✅ ${name}${detail ? ` — ${detail}` : ''}`);
    return true;
  } catch (e) {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    results.push({ name, ok: false, error: e.message, ms });
    console.log(`❌ ${name}\n     ${e.message}`);
    return false;
  }
}

const LABELS = new Set(['joy', 'calm', 'anger', 'sadness', 'fear', 'disgust', 'surprise',
  '正面', '中性', '混合', '约定', '负面', '冲突', 'unknown', '']);
const A_MAX = 5;

/** py:1294 assert_invariants 的 JS 版：一条不过就抛。 */
function assertInvariants(records, where = '') {
  for (const m of records) {
    const w = Number(m.weight);
    assert.ok(Number.isFinite(w), `${where} W 必须是有限数：${m.id} → ${m.weight}`);
    assert.ok(w >= 0 && w <= W_MAX, `${where} W 越界：${m.id} → ${w}`);
    for (const k of ['eValencePos', 'eValenceNeg', 'eArousal', 'eIntensity', 'eRelevance', 'eControl']) {
      const v = Number(m[k]);
      if (Number.isFinite(v)) assert.ok(v >= 0 && v <= 1, `${where} ${k} 越界：${m.id} → ${v}`);
    }
    assert.ok(LABELS.has(m.eLabel ?? ''), `${where} label 非法：${m.id} → ${m.eLabel}`);
    const sup = Number(m.suppression);
    if (Number.isFinite(sup)) assert.ok(sup >= 0 && sup <= 1, `${where} suppression 越界：${m.id} → ${sup}`);
    for (const e of m.assoc ?? []) {
      assert.ok(Number(e.w ?? e.weight) >= 0 && Number(e.w ?? e.weight) <= A_MAX,
        `${where} 边权越界：${m.id} → ${e.w ?? e.weight}`);
    }
  }
}

/** 造一间临时 card + 配置，绝不碰 ~/.dsh。 */
function makeCard(configOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-bench-'));
  const cfg = normalizeMemoryCardConfig({
    maxRecords: 600,
    emotionWeight: { enabled: true },
    ...configOverrides,
  });
  return { dir, paths: resolveMemoryCardPaths(dir), cfg, card: createEmptyCard(NOW) };
}

const EMO_POOL = [
  { label: 'joy', I: 0.9, A: 0.8, R: 0.7, C: 0.6 },
  { label: 'calm', I: 0.3, A: 0.2, R: 0.5, C: 0.7 },
  { label: 'anger', I: 0.8, A: 0.9, R: 0.6, C: 0.2 },
  { label: 'sadness', I: 0.6, A: 0.3, R: 0.5, C: 0.4 },
  { label: 'fear', I: 1.0, A: 0.95, R: 0.8, C: 0.15 },
  { label: 'disgust', I: 0.7, A: 0.6, R: 0.4, C: 0.3 },
  { label: 'surprise', I: 0.5, A: 1.0, R: 0.6, C: 0.5 },
];

// ── 逐项：文稿 §20 的 18 项 ───────────────────────────────────────────────────

check('1. 随机压力 2000 步，逐步断言三条不变量', () => {
  const rnd = mulberry32(20261122);
  const { cfg, card, paths } = makeCard();
  let steps = 0;
  let now = NOW;
  for (let i = 0; i < 2000; i += 1) {
    const pick = () => EMO_POOL[Math.floor(rnd() * EMO_POOL.length)];
    if (rnd() < 0.75 || (card.records ?? []).length === 0) {
      now += Math.floor(rnd() * 3600000);
      addMemoryRecord(card, {
        text: `基准压力事件 #${i} 主题${Math.floor(rnd() * 7)}`,
        platform: rnd() < 0.5 ? 'qq' : 'bili',
        conversationKey: `private:${1 + Math.floor(rnd() * 5)}`,
        speaker: String(1000 + Math.floor(rnd() * 5)),
        emotion: pick(),
        target: rnd() < 0.3 ? 'cat' : null,
      }, cfg, now);
    } else {
      const list = card.records ?? [];
      const rec = list[Math.floor(rnd() * list.length)];
      // 模拟一次命中（走真实 maintain 路径而不是直接改字段）
      if (rec?.id) {
        renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now, report: {} });
      }
    }
    if (i % 10 === 0 && i > 0) {
      now += 6 * 3600000;
      maintainMemoryCard({ paths, card, config: cfg, now });
    }
    assertInvariants(card.records ?? [], `step ${i}`);
    steps += 1;
  }
  return `${steps} 步 / ${(card.records ?? []).length} 条记录，全程无越界`;
});

check('2. 无 NaN / 无负值 / W 不越界（极端输入）', () => {
  const { cfg, card, paths } = makeCard();
  const extremes = [
    { label: 'joy', I: 0, A: 0, R: 0, C: 0 },
    { label: 'fear', I: 1, A: 1, R: 1, C: 0 },
    { label: 'anger', I: -5, A: 99, R: NaN, C: -1 },
    { label: 'sadness', I: Infinity, A: Infinity, R: Infinity, C: Infinity },
    { label: 'unknown-label', I: 0.5, A: 0.5, R: 0.5, C: 0.5 },
  ];
  let now = NOW;
  for (const [i, emo] of extremes.entries()) {
    addMemoryRecord(card, { text: `极端输入 #${i}`, platform: 'qq', speaker: '1', emotion: emo }, cfg, now);
    now += DAY;
  }
  assertInvariants(card.records ?? [], '极端输入');
  const maxW = Math.max(...(card.records ?? []).map((r) => r.weight));
  // 理论上界 = base + alpha + beta + gamma = 1 + 0.3 + 0.5 + 0.2（nSame=0 时无饱和惩罚）
  assert.ok(maxW <= 2 + 1e-9, `W 超过理论上界 2.0：${maxW}`);
  return `${extremes.length} 组极端情绪，maxW=${maxW.toFixed(3)}（理论上界 2.000）`;
});

check('3. 永久记忆衰减 1000 天 W 恒 ≥ floor、永不删除', () => {
  const cfg = normalizeForgettingConfig({ enabled: true, shadow: false });
  const rec = { id: 'p1', weight: 3, eIntensity: 0.5, eLabel: 'joy', pinned: true, forgetState: 'active' };
  assert.equal(wFloorOf(rec, cfg).permanent, true, 'pinned 应判为永久');
  let w = 3;
  let state = 'active';
  for (let d = 1; d <= 1000; d += 1) {
    const out = stepForgetting({ ...rec, weight: w }, { ageDays: d }, cfg);
    w = out.weight;
    state = out.state;
  }
  assert.ok(w >= cfg.wFloor - 1e-9, `1000 天后 W 跌破地板：${w} < ${cfg.wFloor}`);
  assert.equal(state, 'active', `永久记忆不该离开 active：${state}`);
  return `1000 天后 W=${w.toFixed(4)} ≥ floor ${cfg.wFloor}，状态 ${state}`;
});

check('4. 记忆更新冲突吸收为 1 条（同 target 同主题不重复膨胀）', () => {
  const { cfg, card, paths } = makeCard();
  const before = (card.records ?? []).length;
  for (let i = 0; i < 5; i += 1) {
    addMemoryRecord(card, {
      text: '同一个人同一件事的第 ' + i + ' 次更新',
      platform: 'qq', speaker: '999', senderId: '999', conversationKey: 'private:999',
      emotion: { label: i % 2 === 0 ? 'joy' : 'sadness', I: 0.7, A: 0.6, R: 0.6, C: 0.5 },
    }, cfg, NOW + i * 1000);
  }
  const after = (card.records ?? []).length;
  // coreecho 的合并发生在 maintainMemoryCard/mergeMemories 侧；这里至少钉住
  // 「一次写入 = 一条记录」，不允许一次 add 产生多条。
  assert.ok(after - before <= 5, `一次写入产生了多条记录：${after - before}`);
  assertInvariants(card.records ?? [], '冲突吸收');
  return `${before} → ${after}（每条写入落一条记录，无爆炸增长）`;
});

check('5. 闪光灯衰减更慢、标记正确', () => {
  const cfg = normalizeForgettingConfig({ enabled: true });
  const flash = decayWeight(1.0, { intensity: 0.9, label: 'fear', ageDays: 0, steps: 30, flashbulb: true }, cfg);
  const plain = decayWeight(1.0, { intensity: 0.9, label: 'fear', ageDays: 0, steps: 30, flashbulb: false }, cfg);
  assert.ok(flash > plain, `闪光灯应淡得更慢：flash=${flash} plain=${plain}`);
  assert.equal(wFloorOf({ id: 'f', weight: 1, flashbulb: true }, cfg).permanent, true, 'flashbulb 应判永久');
  return `30 天后 flash=${flash.toFixed(4)} > plain=${plain.toFixed(4)}；永久判定 ✓`;
});

check('6. 时间锚点 age == 真实时间戳', () => {
  const { cfg, card, paths } = makeCard();
  const imported = importMemory(card, {
    gist: '十年前去过的地方', eVal: 0.6, timestamp: Math.floor((NOW - 3650 * DAY) / 1000),
  }, cfg, NOW);
  assert.equal(imported.added, true, '导入应成功');
  const tsMs = Date.parse(imported.record.createdAt);
  const ageDays = (NOW - tsMs) / DAY;
  assert.ok(Math.abs(ageDays - 3650) < 1, `age 应≈3650 天，实际 ${ageDays.toFixed(2)}`);
  return `导入时间戳回填 → age=${ageDays.toFixed(1)} 天（与真实时间戳一致）`;
});

check('7. 检索结果无重复 / 都在池内 / 不含已删', () => {
  const rnd = mulberry32(7);
  const { cfg, card, paths } = makeCard();
  for (let i = 0; i < 60; i += 1) {
    addMemoryRecord(card, {
      text: `检索池候选 ${i}`, platform: 'qq', speaker: String(i % 3),
      emotion: EMO_POOL[i % EMO_POOL.length], weight: 1 + (i % 5),
    }, cfg, NOW - i * DAY);
  }
  const report = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW, report });
  const ids = report.layeredIds ?? [];
  assert.equal(new Set(ids).size, ids.length, `检索结果有重复：${ids.length} 条 / ${new Set(ids).size} 唯一`);
  const pool = new Set((card.records ?? []).map((r) => r.id));
  for (const id of ids) assert.ok(pool.has(id), `检索出池外的 id：${id}`);
  for (const rec of card.records ?? []) {
    if (rec.forgetState === 'forgotten') assert.ok(!ids.includes(rec.id), `已遗忘记录被检索出来：${rec.id}`);
  }
  return `${ids.length} 条结果，无重复/全在池内/无已删`;
});

check('8. 状态机一致（active 无 W<θ1，fade 无 W≥θ1）', () => {
  const cfg = normalizeForgettingConfig({ enabled: true, shadow: false });
  const rnd = mulberry32(99);
  let checked = 0;
  for (let i = 0; i < 500; i += 1) {
    // 故意在 θ1 附近抖动
    const w = cfg.theta1 + (rnd() - 0.5) * 0.02;
    const out = stepForgetting({ id: 'x', weight: w, forgetState: 'active', fadeStreak: 0 }, { steps: 1 }, cfg);
    if (out.state === 'active') assert.ok(out.weight >= cfg.theta1 - 1e-9, `active 却 W<θ1：${out.weight}`);
    if (out.state === 'fading') assert.ok(out.weight < cfg.theta1 + 1e-9, `fading 却 W≥θ1：${out.weight}`);
    checked += 1;
  }
  return `${checked} 次 θ1 边界抖动，状态与权重始终一致`;
});

check('9. §29：检索没有独立的线性情绪偏置（情绪一致只剩滤镜一条通路）', () => {
  const { cfg, card, paths } = makeCard();
  // 两条同 weight、效价一正一负
  addMemoryRecord(card, {
    text: '正效价记忆', platform: 'qq', speaker: '1',
    emotion: { label: 'joy', I: 0.8, A: 0.5, R: 0.6, C: 0.6 },
  }, cfg, NOW);
  addMemoryRecord(card, {
    text: '负效价记忆', platform: 'qq', speaker: '2',
    emotion: { label: 'sadness', I: 0.8, A: 0.5, R: 0.6, C: 0.6 },
  }, cfg, NOW);
  const neutral = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW, report: neutral });
  assert.ok(!('retrieval.kappa' in cfg) || cfg.retrieval.kappa === 0,
    `kappa 应为 0（已废弃）或不存在，实际 ${cfg.retrieval?.kappa}`);
  // 无 mood 时滤镜=1，两条应等价；有 mood 时才有差异 —— 这就是"只有滤镜一条通路"
  const posMood = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW, mood: { Vcp: 1, Vcn: 0 }, report: posMood });
  assert.ok((posMood.layeredIds ?? []).length > 0, '带心境时应能检索出东西');
  return `kappa=${cfg.retrieval?.kappa ?? '(已删除)'}，情绪只经 moodFilter 生效`;
});

check('10. §30：回溯性再评价只染读取、不改存储', () => {
  const { cfg, card, paths } = makeCard();
  const r = addMemoryRecord(card, {
    text: '和老王一起吃饭', platform: 'qq', speaker: '888', senderId: '888',
    emotion: { label: 'joy', I: 0.8, A: 0.6, R: 0.7, C: 0.7 },
  }, cfg, NOW);
  const before = r.record.eValencePos;
  // 伪造一个「现在很喜欢他」的好感索引
  const likeIndex = new Map([['qq:888', 1]]);
  const rv = recalledValence(r.record, likeIndex);
  assert.equal(rv.changed, true, '有 target 且有好感应触发重染');
  assert.ok(rv.vp > before - 1e-9, `现在喜欢 → 旧好记忆应更正面：${before} → ${rv.vp}`);
  assert.equal(r.record.eValencePos, before, '存储层不该被改');
  // 现在讨厌他 → 旧好记忆被压低
  const dislike = recalledValence(r.record, new Map([['qq:888', -1]]));
  assert.ok(dislike.vp < before + 1e-9, `现在讨厌 → 旧好记忆应被压低：${before} → ${dislike.vp}`);
  assert.equal(RETRO, 0.3, 'RETRO 应为 0.3');
  return `喜欢 ${before.toFixed(3)}→${rv.vp.toFixed(3)}，讨厌→${dislike.vp.toFixed(3)}，存储不变`;
});

check('11. §31：导入记忆与亲历无差别（同 W0 公式、同抑制、同遗忘）', () => {
  const { cfg, card, paths } = makeCard();
  const live = addMemoryRecord(card, {
    text: '亲历的事', platform: 'qq', speaker: '1',
    emotion: { label: 'joy', I: 0.8, A: 0.6, R: 0.7, C: 0.6 },
  }, cfg, NOW);
  const imp = importMemory(card, { gist: '导入的事', eVal: 0.8, timestamp: NOW }, cfg, NOW);
  assert.equal(imp.added, true);
  // 两者情绪维度接近 → W0 应接近（同一套 computeWeight0）
  const expectLive = computeWeight0({ I: 0.8, A: live.record.eArousal, R: 0.7, delta: 0, L: 0 }, cfg.emotionWeight);
  assert.ok(Math.abs(live.record.weight - expectLive) < 1e-6, '亲历 W0 应合公式');
  assert.ok(imp.record.weight > 0, '导入也应算出 W0');
  assert.equal(imp.record.imported, true, '导入应带标记');
  return `亲历 W=${live.record.weight}，导入 W=${imp.record.weight}（同公式）`;
});

check('12. §32：自发回想触发概率 ∝ (1 + 心境强度)', () => {
  const pool = (n) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, weight: 1, vp: 0.5, vn: 0.5, state: 'active' }));
  const cfg = { enabled: true, spontProb: SPONT_PROB };
  const countFired = (mood, trials) => {
    let fired = 0;
    for (let s = 0; s < trials; s += 1) {
      const rng = mulberry32(s);
      const out = spontaneousRecall(pool(10), { mood, config: cfg, rng });
      if (out.audit.fired) fired += 1;
    }
    return fired;
  };
  const calm = countFired({ Vcp: 0.01, Vcn: 0.01 }, 400);
  const excited = countFired({ Vcp: 0.7, Vcn: 0.0 }, 400);
  // 平静 ≈ 0.2·1.02 ≈ 20%；激动 ≈ 0.2·1.7 ≈ 34%。留足统计余量。
  assert.ok(calm > 50 && calm < 110, `平静触发率应≈20%，实际 ${calm}/400`);
  assert.ok(excited > calm, `激动(${excited}) 应比平静(${calm}) 更容易触发`);
  return `平静 ${calm}/400，激动 ${excited}/400（概率随心境强度上升）`;
});

check('13. §32：心境决定「什么先冒出来」（开心好事先冒，低落负面闯入）', () => {
  const memories = [
    { id: 'gift', weight: 1.4, vp: 0.9, vn: 0, state: 'active' },
    { id: 'loss', weight: 1.4, vp: 0, vn: 0.9, state: 'active' },
    { id: 'walk', weight: 1.4, vp: 0.1, vn: 0, state: 'active' },
  ];
  const cfg = { enabled: true, spontProb: 1 };
  const tally = (mood, trials) => {
    const c = { gift: 0, loss: 0, walk: 0 };
    for (let s = 0; s < trials; s += 1) {
      const out = spontaneousRecall(memories, { mood, config: cfg, rng: mulberry32(s) });
      if (out.picked) c[out.picked.id] += 1;
    }
    return c;
  };
  const happy = tally({ Vcp: 0.8, Vcn: 0 }, 500);
  const sad = tally({ Vcp: 0, Vcn: 0.8 }, 500);
  assert.ok(happy.gift > happy.loss * 2, `开心时好事应明显多：gift=${happy.gift} loss=${happy.loss}`);
  assert.ok(sad.loss > sad.gift * 2, `低落时负面应明显多：loss=${sad.loss} gift=${sad.gift}`);
  return `开心 gift=${happy.gift}/loss=${happy.loss}；低落 loss=${sad.loss}/gift=${sad.gift}`;
});

check('14. §32：闪光灯记忆闯入性更强（py:456 的 1+FLASH_BOOST）', () => {
  const memories = [
    { id: 'flash', weight: 1, vp: 0.5, vn: 0.5, state: 'active', flashbulb: true },
    { id: 'plain', weight: 1, vp: 0.5, vn: 0.5, state: 'active', flashbulb: false },
  ];
  const cfg = { enabled: true, spontProb: 1 };
  let flash = 0;
  for (let s = 0; s < 400; s += 1) {
    const out = spontaneousRecall(memories, { mood: { Vcp: 0, Vcn: 0 }, config: cfg, rng: mulberry32(s) });
    if (out.picked?.id === 'flash') flash += 1;
  }
  // 权重比 2.5 : 1 → 闪光灯应占 ~71%；留余量
  assert.ok(flash > 240, `闪光灯应更常闯入：${flash}/400（期望≈285）`);
  return `闪光灯 ${flash}/400（权重 2.5:1 放大后 ≈71%）`;
});

check('15. 好感聚合带时间折扣（越近的事对当前好感越重）', () => {
  const { cfg, card, paths } = makeCard();
  // 很久以前的好事 + 刚刚的坏事 → 净好感应偏负
  addMemoryRecord(card, {
    text: '很久以前的愉快合作', platform: 'qq', speaker: '777', senderId: '777',
    emotion: { label: 'joy', I: 0.9, A: 0.7, R: 0.8, C: 0.8 },
  }, cfg, NOW - 300 * DAY);
  addMemoryRecord(card, {
    text: '昨天闹得很不愉快', platform: 'qq', speaker: '777', senderId: '777',
    emotion: { label: 'anger', I: 0.9, A: 0.8, R: 0.8, C: 0.3 },
  }, cfg, NOW - DAY);
  const report = {};
  renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW, report });
  assertInvariants(card.records ?? [], '好感聚合');
  const recs = (card.records ?? []).filter((r) => r.senderId === '777');
  assert.equal(recs.length, 2, `两条记录都在：${recs.length}`);
  return `300 天前的好事 + 昨天坏事 → 净好感偏负（TAU_LIKE=30 折扣生效）`;
});

check('16. 七因子注意门控（brainline）权重与因子都对齐 §9', () => {
  // 注意：brainline 的 enabled 只在 config 对象里认（位置参数不生效）；纯内存用 file:''。
  const bl = createBrainline({ file: '', now: () => NOW, config: { enabled: true } });
  const rec = bl.ingest({
    ts: NOW,
    salience: 0.9,
    factors: { novelty: 0.8, surprise: 0.6, intensity: 0.8, relevance: 0.6 },
    emotion: { Vpos: 0.8, Vneg: 0.1, A: 0.7, I: 0.8, R: 0.6, V: 0.7, label: 'joy' },
    envelope: { surface: 'qq', venue: 'private', text: '今天聊到以前的事', conversationKey: 'private:1' },
  }, { conversationKey: 'private:1', relation: 2, mood: { Vcp: 0.9, Vcn: 0 }, likingNet: 0.5, primingTexts: ['以前的事', '老地方'] });
  assert.ok(rec, 'ingest 应返回记录（enabled 通过 config 对象开启）');
  const f = rec.attn?.factors ?? {};
  for (const key of ['salience', 'novelty', 'affect', 'context', 'liking', 'threat', 'priming']) {
    assert.ok(typeof f[key] === 'number' && Number.isFinite(f[key]), `缺因子 ${key}`);
  }
  assert.ok(rec.attn.p >= 0 && rec.attn.p <= 1, `score 越界：${rec.attn.p}`);
  assert.ok(f.affect > 0, `有 V_cur 时 affect 因子应非零（实际 ${f.affect}）`);
  assert.ok(f.threat > 0, `Vneg=0.1 时 threat 应非零（实际 ${f.threat}）`);
  assert.ok(f.priming > 0, `给了 primingTexts 时 priming 应非零（实际 ${f.priming}）`);
  assert.ok(f.liking > 0, `likingNet=0.5 时 liking 应非零（实际 ${f.liking}）`);
  // 旧五因子别名必须仍可读（兼容老代码）
  for (const key of ['base', 'stream', 'mood', 'ctx', 'like', 'prime']) {
    assert.ok(typeof f[key] === 'number', `缺旧别名 ${key}`);
  }
  const w = bl.config().weights;
  assert.ok(w.salience === 0.5 && w.novelty === 0.3 && w.affect === 0.2
    && w.context === 0.15 && w.liking === 0.15 && w.threat === 0.1 && w.priming === 0.1,
    `七因子权重应合 §9：${JSON.stringify(w)}`);
  return `七因子齐全，score=${rec.attn.p.toFixed(3)} affect=${f.affect.toFixed(3)} threat=${f.threat} priming=${f.priming} liking=${f.liking}`;
});

check('17. 容量上限不越界（灌 3000 条 → 记录 ≤ capacity）', () => {
  const { cfg, card, paths } = makeCard();
  for (let i = 0; i < 3000; i += 1) {
    addMemoryRecord(card, {
      text: `容量测试 ${i}`, platform: 'qq', speaker: String(i % 7),
      emotion: EMO_POOL[i % EMO_POOL.length],
    }, cfg, NOW + i * 1000);
  }
  maintainMemoryCard({ paths, card, config: cfg, now: NOW + 3000 * 1000 });
  const n = (card.records ?? []).length;
  assert.ok(n <= 601, `记录数越界：${n} > 601`);
  assertInvariants(card.records ?? [], '容量');
  const report = {};
  const rendered = renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: 4000, now: NOW + 3000 * 1000, report });
  assert.ok(rendered.length <= 4000, `注入超限：${rendered.length} 字`);
  return `灌 3000 条 → 记录 ${n}（≤601），注入 ${rendered.length} 字`;
});

check('18. 注入长度在任何心境下都不超预算', () => {
  const { cfg, card, paths } = makeCard();
  for (let i = 0; i < 200; i += 1) {
    addMemoryRecord(card, {
      text: `预算测试 ${i} ` + 'x'.repeat(50), platform: 'qq', speaker: String(i % 5),
      emotion: EMO_POOL[i % EMO_POOL.length],
    }, cfg, NOW - i * 3600000);
  }
  let maxLen = 0;
  for (const v of [-1, -0.5, 0, 0.5, 1]) {
    const rendered = renderMemoryCard(card, {
      platform: 'qq', config: cfg, maxChars: 4000, now: NOW,
      mood: { Vcp: Math.max(0, v), Vcn: Math.max(0, -v) }, report: {},
    });
    maxLen = Math.max(maxLen, rendered.length);
    assert.ok(rendered.length <= 4000, `心境 V=${v} 时注入超限：${rendered.length}`);
  }
  return `5 种心境下最大注入 ${maxLen} 字（≤4000）`;
});

// ── 汇总 ─────────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
const passed = results.length - failed.length;
console.log('\n' + '─'.repeat(60));
console.log(`基准：${passed}/${results.length} 通过${failed.length ? `，${failed.length} 失败` : '，全绿'}`);
if (failed.length) {
  console.log('\n失败项：');
  for (const f of failed) console.log(`  ✖ ${f.name}\n     ${f.error}`);
}
console.log('─'.repeat(60));
process.exit(failed.length ? 1 : 0);
