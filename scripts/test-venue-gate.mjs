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
  recordVenueCeiling,
  venueVisible,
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
  const d = { enabled: false, relation: { enabled: false, minTierForPrivate: 3 } };
  assert.deepEqual(normalizeVenueGateConfig({}), d);
  assert.deepEqual(normalizeVenueGateConfig(undefined), d);
  assert.deepEqual(normalizeVenueGateConfig(null), d);
  assert.deepEqual(normalizeVenueGateConfig('x'), d);
  assert.deepEqual(normalizeVenueGateConfig([]), d);
  assert.deepEqual(normalizeVenueGateConfig({ enabled: 'true' }), d);
  assert.deepEqual(normalizeVenueGateConfig({ enabled: true }), { enabled: true, relation: { enabled: false, minTierForPrivate: 3 } });
});

test('normalizeVenueGateConfig 好感子块覆盖 + 钳制', () => {
  assert.deepEqual(
    normalizeVenueGateConfig({ relation: { enabled: true, minTierForPrivate: 2 } }),
    { enabled: false, relation: { enabled: true, minTierForPrivate: 2 } }
  );
  // minTierForPrivate 钳制 [0,4]
  assert.deepEqual(
    normalizeVenueGateConfig({ relation: { enabled: true, minTierForPrivate: 99 } }),
    { enabled: false, relation: { enabled: true, minTierForPrivate: 4 } }
  );
  assert.deepEqual(
    normalizeVenueGateConfig({ relation: { enabled: true, minTierForPrivate: -3 } }),
    { enabled: false, relation: { enabled: true, minTierForPrivate: 0 } }
  );
  // 非数字回退默认
  assert.deepEqual(
    normalizeVenueGateConfig({ relation: { enabled: true, minTierForPrivate: 'x' } }),
    { enabled: false, relation: { enabled: true, minTierForPrivate: 3 } }
  );
});

test('DEFAULT_VENUE_GATE_CONFIG 默认关', () => {
  assert.deepEqual(DEFAULT_VENUE_GATE_CONFIG, { enabled: false, relation: { enabled: false, minTierForPrivate: 3 } });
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
