// [localpatch:venue-gate] 测试：隐私闸门（场地 + 好感两道维度，纯函数零 IO）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VENUE_GATE_VERSION,
  VENUES,
  VENUE_RANK,
  RELATION_TIERS,
  DEFAULT_VENUE_GATE_CONFIG,
  normalizeVenueGateConfig,
  SEMI_PUBLIC_STEPS_RECOMMENDED,
  RELATION_POINTS_THRESHOLDS,
  RELATION_TIER_LABELS,
  RELATION_TIER_HINTS,
  relationTierOfPoints,
  relationSlotOf,
  recordVenueCeiling,
  venueVisible,
  effectiveVenueRank,
  relationTier,
  relationVisible,
  venueFilter,
} from '../src/venue-gate.js';

test('版本号', () => {
  assert.equal(VENUE_GATE_VERSION, 2);
});

test('场地三档与 rank', () => {
  assert.deepEqual(VENUES, ['public', 'semi-public', 'private']);
  assert.deepEqual(VENUE_RANK, { public: 0, 'semi-public': 1, private: 2 });
});

test('好感五档表', () => {
  assert.deepEqual(RELATION_TIERS, { 陌生: 0, 眼熟: 1, 熟人: 2, 亲近: 3, 自己人: 4 });
});

test('normalizeVenueGateConfig 默认关', () => {
  // 只断言关键字段，不断言整个对象的字面形状（加配置项不该让这条红）。
  const shape = (v) => ({
    enabled: v.enabled,
    relation: v.relation,
    semiPublicSteps: { ...v.semiPublicSteps },
  });
  const d = shape(normalizeVenueGateConfig({}));
  assert.deepEqual(shape(normalizeVenueGateConfig(undefined)), d);
  assert.deepEqual(shape(normalizeVenueGateConfig(null)), d);
  assert.deepEqual(shape(normalizeVenueGateConfig('x')), d);
  assert.deepEqual(shape(normalizeVenueGateConfig([])), d);
  assert.deepEqual(shape(normalizeVenueGateConfig({ enabled: 'true' })), d);
  // 只断言开关 + 好感子块，不断言整个对象的字面形状（理由同下条 DEFAULT 测试）。
  const on = normalizeVenueGateConfig({ enabled: true });
  assert.equal(on.enabled, true);
  assert.deepEqual(on.relation, { enabled: false, minTierForPrivate: 3 });
});

test('normalizeVenueGateConfig 好感子块覆盖 + 钳制', () => {
  const rel = (input) => normalizeVenueGateConfig({ relation: input }).relation;
  assert.deepEqual(rel({ enabled: true, minTierForPrivate: 2 }), { enabled: true, minTierForPrivate: 2 });
  // minTierForPrivate 钳制 [0,4]
  assert.deepEqual(rel({ enabled: true, minTierForPrivate: 99 }), { enabled: true, minTierForPrivate: 4 });
  assert.deepEqual(rel({ enabled: true, minTierForPrivate: -3 }), { enabled: true, minTierForPrivate: 0 });
  // 非数字回退默认
  assert.deepEqual(rel({ enabled: true, minTierForPrivate: 'x' }), { enabled: true, minTierForPrivate: 3 });
});

test('DEFAULT_VENUE_GATE_CONFIG 默认关', () => {
  // 只断言「开关和门槛」这几个关键字段，不断言整个对象的字面形状——
  // 否则每加一个配置项这条就红，改形状比改逻辑还费劲。
  assert.equal(DEFAULT_VENUE_GATE_CONFIG.enabled, false);
  assert.equal(DEFAULT_VENUE_GATE_CONFIG.relation.enabled, false);
  assert.equal(DEFAULT_VENUE_GATE_CONFIG.relation.minTierForPrivate, 3);
  // [localpatch:venue-relation-tighten] 半公开收紧的默认值必须是「全 0 = 不收紧」，否则一上线就改行为。
  assert.deepEqual({ ...DEFAULT_VENUE_GATE_CONFIG.semiPublicSteps }, { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 });
});

test('recordVenueCeiling 默认私密（宁少漏不多漏）', () => {
  assert.equal(recordVenueCeiling({}), 2);
  assert.equal(recordVenueCeiling({ conversationKey: 'private:123', platform: 'qq' }), 2);
  assert.equal(recordVenueCeiling({ conversationKey: 'pet:xxx' }), 2);
  assert.equal(recordVenueCeiling(null), 2);
});

test('recordVenueCeiling 显式降级', () => {
  assert.equal(recordVenueCeiling({ conversationKey: 'group:456' }), 1);
  assert.equal(recordVenueCeiling({ platform: 'bili' }), 0);
});

test('recordVenueCeiling private/sensitive 强制私密', () => {
  assert.equal(recordVenueCeiling({ platform: 'bili', private: true }), 2);
  assert.equal(recordVenueCeiling({ conversationKey: 'group:1', sensitive: true }), 2);
});

test('venueVisible 场地门', () => {
  const pub = { platform: 'bili' };            // ceiling 0
  const semi = { conversationKey: 'group:1' }; // ceiling 1
  const priv = { conversationKey: 'private:1' }; // ceiling 2
  assert.equal(venueVisible(pub, 'public'), true);
  assert.equal(venueVisible(semi, 'public'), false);
  assert.equal(venueVisible(semi, 'semi-public'), true);
  assert.equal(venueVisible(priv, 'public'), false);
  assert.equal(venueVisible(priv, 'semi-public'), false);
  assert.equal(venueVisible(priv, 'private'), true);
});

test('venueVisible 未知场地不拦', () => {
  assert.equal(venueVisible({}, 'some-unknown-venue'), true);
});

test('relationTier 数字/档位名/未知', () => {
  assert.equal(relationTier(0), 0);
  assert.equal(relationTier(3), 3);
  assert.equal(relationTier(4), 4);
  assert.equal(relationTier(5), 4);   // 钳制
  assert.equal(relationTier(-1), 0);  // 钳制
  assert.equal(relationTier(2.6), 3); // 四舍五入
  assert.equal(relationTier('陌生'), 0);
  assert.equal(relationTier('亲近'), 3);
  assert.equal(relationTier('自己人'), 4);
  assert.equal(relationTier('不知道'), 0); // 未知档位 → 陌生（保守）
  assert.equal(relationTier(undefined), 0);
  assert.equal(relationTier(null), 0);
});

test('relationVisible 非私密记录不受好感限制', () => {
  const cfg = { relation: { enabled: true, minTierForPrivate: 3 } };
  assert.equal(relationVisible({ text: '普通' }, 0, cfg), true);
  assert.equal(relationVisible({ private: false }, 0, cfg), true);
});

test('relationVisible 私密记录按好感门槛', () => {
  const cfg = { relation: { enabled: true, minTierForPrivate: 3 } };
  assert.equal(relationVisible({ private: true }, 2, cfg), false);  // 熟人 → 不给
  assert.equal(relationVisible({ private: true }, 3, cfg), true);   // 亲近 → 给
  assert.equal(relationVisible({ sensitive: true }, 4, cfg), true); // 自己人 → 给
  assert.equal(relationVisible({ private: true }, '自己人', cfg), true);
  assert.equal(relationVisible({ private: true }, '熟人', cfg), false);
});

test('relationVisible 好感门槛没开 = 不拦', () => {
  const cfg = { relation: { enabled: false, minTierForPrivate: 3 } };
  assert.equal(relationVisible({ private: true }, 0, cfg), true);
  assert.equal(relationVisible({ private: true }, 0), true); // 缺 cfg 用默认（关）
});

test('venueFilter 场地 + 好感两道都过', () => {
  const records = [
    { id: 'a', platform: 'bili' },
    { id: 'b', conversationKey: 'private:1' },                     // 私密场地可见，非私密标记
    { id: 'c', conversationKey: 'private:2', private: true },      // 私密场地可见，但需亲近+
  ];
  const cfg = { enabled: true, relation: { enabled: true, minTierForPrivate: 3 } };
  // 私密场地 + 熟人(2)：a/b 可见，c 被好感门槛挡掉
  assert.deepEqual(venueFilter(records, 'private', 2, cfg).map((r) => r.id), ['a', 'b']);
  // 私密场地 + 自己人(4)：a/b/c 全可见
  assert.deepEqual(venueFilter(records, 'private', 4, cfg).map((r) => r.id), ['a', 'b', 'c']);
  // 半公开场地：c 场地就被挡（ceiling 2 > rank 1），好感无论多高都不露
  assert.deepEqual(venueFilter(records, 'semi-public', 4, cfg).map((r) => r.id), ['a']);
});

test('venueFilter 只场地维度（好感不传 = 默认关，行为同 V1）', () => {
  const records = [
    { id: 'a', platform: 'bili' },
    { id: 'b', conversationKey: 'group:1' },
    { id: 'c', conversationKey: 'private:1' },
  ];
  assert.deepEqual(venueFilter(records, 'public').map((r) => r.id), ['a']);
  assert.deepEqual(venueFilter(records, 'semi-public').map((r) => r.id), ['a', 'b']);
  assert.deepEqual(venueFilter(records, 'private').map((r) => r.id), ['a', 'b', 'c']);
});

test('venueFilter 非数组输入安全', () => {
  assert.deepEqual(venueFilter(null, 'public'), []);
  assert.deepEqual(venueFilter('x', 'public'), []);
  assert.deepEqual(venueFilter(undefined, 'private'), []);
});

// ────────────────────────────────────────────────────────────────
// [localpatch:venue-relation-tighten] 半公开场地按好感收紧
// 设计意图：基线（群聊只放行天花板<=1 的记录）永远正确；好感只做「额外收紧」，
// 没档案的人按基线放行，不惩罚。
// ────────────────────────────────────────────────────────────────

test('effectiveVenueRank：默认配置(全0)等于原 rank，不改变行为', () => {
  const cfg = normalizeVenueGateConfig({ enabled: true });
  for (const venue of ['public', 'semi-public', 'private']) {
    for (const rel of [null, undefined, 0, 1, 2, 3, 4]) {
      assert.equal(effectiveVenueRank(venue, rel, cfg), VENUE_RANK[venue], `${venue}/rel=${rel}`);
    }
  }
  assert.deepEqual(cfg.semiPublicSteps, { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 });
});

test('effectiveVenueRank：没档案(null/undefined) 按基线放行，不惩罚', () => {
  const cfg = normalizeVenueGateConfig({ semiPublicSteps: SEMI_PUBLIC_STEPS_RECOMMENDED });
  // 这条最关键：relationTier(undefined) 会回落 0（陌生），若靠 tier 判断就会把
  // 70 个没档案的群友当成陌生人压到底。必须看原始值是否为 null/undefined。
  assert.equal(effectiveVenueRank('semi-public', null, cfg), 1);
  assert.equal(effectiveVenueRank('semi-public', undefined, cfg), 1);
  assert.equal(effectiveVenueRank('semi-public', '', cfg), 1);
  // 对照：显式 0（陌生）就该收紧
  assert.equal(effectiveVenueRank('semi-public', 0, cfg), 0);
});

test('effectiveVenueRank：推荐档下陌生/眼熟收紧，熟人及以上是基线', () => {
  const cfg = normalizeVenueGateConfig({ semiPublicSteps: SEMI_PUBLIC_STEPS_RECOMMENDED });
  assert.equal(effectiveVenueRank('semi-public', 0, cfg), 0, '陌生 → 只剩公开记录');
  assert.equal(effectiveVenueRank('semi-public', 1, cfg), 0, '眼熟 → 只剩公开记录');
  assert.equal(effectiveVenueRank('semi-public', 2, cfg), 1, '熟人 → 基线');
  assert.equal(effectiveVenueRank('semi-public', 3, cfg), 1, '亲近 → 基线（不放宽场地）');
  assert.equal(effectiveVenueRank('semi-public', 4, cfg), 1, '自己人 → 基线（不放宽场地）');
});

test('effectiveVenueRank：好感只能收紧，永远不高于原 rank（不能放宽场地）', () => {
  // 就算有人把 steps 配成正数，normalize 也会夹到 0。
  const cfg = normalizeVenueGateConfig({ semiPublicSteps: { 0: 5, 1: 3, 2: 1, 3: 0, 4: 0 } });
  assert.deepEqual(cfg.semiPublicSteps, { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 }, '正数被夹成 0');
  // 负数也只允许到基线为止
  const cfg2 = normalizeVenueGateConfig({ semiPublicSteps: { 0: -99 } });
  assert.equal(cfg2.semiPublicSteps[0], -2, '下限 -2，且 effectiveVenueRank 会夹到 0');
  assert.equal(effectiveVenueRank('semi-public', 0, cfg2), 0);
});

test('effectiveVenueRank：非半公开场地完全不受好感影响', () => {
  const cfg = normalizeVenueGateConfig({ semiPublicSteps: SEMI_PUBLIC_STEPS_RECOMMENDED });
  for (const rel of [null, 0, 1, 2, 3, 4]) {
    assert.equal(effectiveVenueRank('private', rel, cfg), 2, `private/rel=${rel}`);
    assert.equal(effectiveVenueRank('public', rel, cfg), 0, `public/rel=${rel}`);
  }
});

test('venueFilter：半公开 + 推荐档，陌生人看不到群记录，熟人看得到', () => {
  const cfg = normalizeVenueGateConfig({ enabled: true, semiPublicSteps: SEMI_PUBLIC_STEPS_RECOMMENDED });
  const records = [
    { id: 'pub', platform: 'bili' },                          // ceiling 0
    { id: 'grp', conversationKey: 'group:1', platform: 'qq' }, // ceiling 1
    { id: 'prv', conversationKey: 'private:1', platform: 'qq' }, // ceiling 2
  ];
  assert.deepEqual(venueFilter(records, 'semi-public', 2, cfg).map((r) => r.id), ['pub', 'grp'], '熟人：基线');
  assert.deepEqual(venueFilter(records, 'semi-public', 1, cfg).map((r) => r.id), ['pub'], '眼熟：被收紧');
  assert.deepEqual(venueFilter(records, 'semi-public', null, cfg).map((r) => r.id), ['pub', 'grp'], '没档案：基线');
  // 私聊场地照旧全可见
  assert.deepEqual(venueFilter(records, 'private', 0, cfg).map((r) => r.id), ['pub', 'grp', 'prv']);
});

test('venueFilter：默认配置下等价于「逐条 venueVisible && relationVisible」', () => {
  const cfg = DEFAULT_VENUE_GATE_CONFIG;
  const records = [
    { id: 'a', platform: 'bili' },
    { id: 'b', conversationKey: 'group:1' },
    { id: 'c', conversationKey: 'private:1' },
    { id: 'd', private: true },
  ];
  for (const venue of ['public', 'semi-public', 'private', 'unknown']) {
    for (const rel of [null, 0, 1, 2, 3, 4]) {
      const viaFilter = venueFilter(records, venue, rel, cfg).map((r) => r.id);
      const viaLoop = records.filter((r) => venueVisible(r, venue) && relationVisible(r, rel, cfg)).map((r) => r.id);
      assert.deepEqual(viaFilter, viaLoop, `${venue}/rel=${rel}`);
    }
  }
});

// [localpatch:cognition-relation-slot] 关系栏：好感度 → 一行事实（认知块「关系：」的来源）。
// 这一组钉的是「好感怎么决定」的准确定义，而不是拼出来的字符串好不好看。

test('relationSlotOf：没档案 ≠ 陌生，known 必须为 false 且不报份数', () => {
  for (const empty of [null, undefined]) {
    const slot = relationSlotOf(empty);
    assert.equal(slot.known, false, '没档案 known 必须是 false');
    assert.equal(slot.points, 0);
    assert.equal(slot.label, '陌生');
    assert.match(slot.line, /没有打过交道的记录/);
    // 关键：不能说成「陌生 · 0 份」——那是把「没依据」误读成「确认生人」
    assert.doesNotMatch(slot.line, /0 份/, '没档案不该报 0 份');
    assert.doesNotMatch(slot.line, /陌生/, '没档案不该下定论说陌生');
  }
});

test('relationSlotOf：档位由份数推导，边界与 thresholds 对齐', () => {
  assert.deepEqual([...RELATION_POINTS_THRESHOLDS], [0, 12, 30, 55, 100]);
  const cases = [
    [0, 0, '陌生'], [11, 0, '陌生'],
    [12, 1, '眼熟'], [29, 1, '眼熟'],
    [30, 2, '熟人'], [54, 2, '熟人'],
    [55, 3, '亲近'], [99, 3, '亲近'],
    [100, 4, '自己人'],
  ];
  for (const [points, tier, label] of cases) {
    assert.equal(relationTierOfPoints(points), tier, `${points} 份该是 ${label}`);
    const slot = relationSlotOf({ name: 'X', points });
    assert.equal(slot.tier, tier);
    assert.equal(slot.label, label);
  }
});

test('relationSlotOf：points 优先于 tier 字段（tier 是推导结果，不是输入）', () => {
  // 档案里 tier 写 4 但只有 12 份 → 以份数为准（眼熟），避免手改 tier 伪造交情
  const slot = relationSlotOf({ name: 'X', tier: 4, points: RELATION_POINTS_THRESHOLDS[1] });
  assert.equal(slot.tier, 1);
  assert.equal(slot.label, '眼熟');
});

test('relationSlotOf：没有 points 时才退回 tier 字段', () => {
  const slot = relationSlotOf({ name: 'X', tier: 3 });
  assert.equal(slot.tier, 3);
  assert.equal(slot.label, '亲近');
});

test('relationSlotOf：主人恒为自己人，即使份数很低', () => {
  const slot = relationSlotOf({ name: '土豆', points: 0 }, { isOwner: true });
  assert.equal(slot.tier, 4);
  assert.equal(slot.label, '自己人');
});

test('relationSlotOf：主人那行不报份数（交情不是账本）', () => {
  const pts = RELATION_POINTS_THRESHOLDS[4];
  const slot = relationSlotOf({ name: '土豆', points: pts }, { isOwner: true });
  assert.match(slot.line, /自己人/);
  assert.doesNotMatch(slot.line, new RegExp(`${pts} 份`), '当着主人念份数像在记账');
});

test('relationSlotOf：提示语只取第一小句，一行不撑成一段', () => {
  for (const points of RELATION_POINTS_THRESHOLDS) {
    const slot = relationSlotOf({ name: 'X', points });
    assert.ok(!slot.hint.includes('；'), `第 ${slot.tier} 档提示语应只留第一小句：${slot.hint}`);
    assert.ok(slot.line.length <= 40, `一行不该超过 40 字：${slot.line}（${slot.line.length} 字）`);
  }
});

test('relationSlotOf：全档位输出稳定可读（真机三例的形状）', () => {
  // Daleth 档案里是 5 份：抬阈值后落到「陌生」，这行就是她真会看到的样子
  const daleth = relationSlotOf({ name: 'Daleth', points: 5 });
  assert.equal(daleth.line, 'Daleth：陌生 · 5 份 · 客气、不主动、只答不问');
  const owner = relationSlotOf({ name: '土豆', points: RELATION_POINTS_THRESHOLDS[4] }, { isOwner: true });
  assert.equal(owner.line, '土豆：自己人 · 会松懈、露出小女孩那一面');
  const stranger = relationSlotOf(null);
  assert.equal(stranger.line, '这个人：没有打过交道的记录');
});

test('档位标签/提示语/门槛只有 core 一份，src/relations.js 只转出不另抄', async () => {
  const rel = await import('../src/relations.js');
  // [localpatch:tier-single-source] 以前这里比的是「两份各自写的数组内容相等」——
  // 那种断言能过，却拦不住 2026-12-09 那次漏改（core-line.js 的第四份根本没进这条断言）。
  // 现在 relations.js 直接 re-export core 的常量，所以断言改成**同一对象**：
  // 一旦有人又在 relations.js 里写一份字面量，这里立刻红。
  assert.equal(rel.RELATION_TIER_LABELS, RELATION_TIER_LABELS, '标签必须是同一个数组对象（re-export，不是复制）');
  assert.equal(rel.RELATION_TIER_HINTS, RELATION_TIER_HINTS, '提示语必须是同一个数组对象');
  assert.equal(rel.RELATION_TIER_THRESHOLDS, RELATION_POINTS_THRESHOLDS, '门槛必须是同一个数组对象');
});
