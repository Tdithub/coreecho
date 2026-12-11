// 图式层（大纲 §7）单测：纯函数，node:test。
// 跑法：node scripts/test-schema.mjs 或随 test:audit。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA_VERSION,
  W_FLOOR,
  W_MAX,
  SCHEMA_W_FLOOR,
  DEFAULT_SCHEMA_CONFIG,
  normalizeSchemaConfig,
  normalizeSchemaList,
  buildSchemas,
  refreshSchemas,
  renderSchemaBlock,
  filterSchemasByVisible,
} from '../src/schema.js';

test('schema: 版本号是数字', () => {
  assert.equal(typeof SCHEMA_VERSION, 'number');
  assert.ok(SCHEMA_VERSION >= 2);
});

test('schema: 默认关（enabled=false，零行为变化）', () => {
  assert.equal(DEFAULT_SCHEMA_CONFIG.enabled, false);
  assert.equal(normalizeSchemaConfig({}).enabled, false);
  assert.equal(normalizeSchemaConfig({ enabled: false }).enabled, false);
  assert.equal(normalizeSchemaConfig(null).enabled, false);
});

test('schema: 显式 true 才开', () => {
  assert.equal(normalizeSchemaConfig({ enabled: true }).enabled, true);
});

test('schema: 参数钳制 + 非法输入回退默认', () => {
  const c = normalizeSchemaConfig({ schemaSim: -5, schemaNMin: 999, schemaTopN: -1, centroidMaxChars: 99999 });
  assert.equal(c.schemaSim, 0);
  assert.equal(c.schemaNMin, 100);
  assert.equal(c.schemaTopN, 1);
  assert.equal(c.centroidMaxChars, 200);
  assert.equal(normalizeSchemaConfig({ schemaNMin: 2 }).schemaNMin, 3, 'schemaNMin 下限钳到 3（与 buildSchemas 统一）');
  const d = normalizeSchemaConfig({ schemaSim: 'bad', schemaNMin: 'x', schemaBonus: 'y' });
  assert.equal(d.schemaSim, DEFAULT_SCHEMA_CONFIG.schemaSim);
  assert.equal(d.schemaNMin, DEFAULT_SCHEMA_CONFIG.schemaNMin);
  assert.equal(d.schemaBonus, DEFAULT_SCHEMA_CONFIG.schemaBonus);
});

test('schema: normalizeSchemaList 非数组返回空', () => {
  assert.deepEqual(normalizeSchemaList(null), []);
  assert.deepEqual(normalizeSchemaList({}), []);
});

test('schema: normalizeSchemaList 跳过 memberIds<3 的节点（与 buildSchemas 统一）', () => {
  const out = normalizeSchemaList([
    { id: 's1', centroid: 'x', memberIds: ['a', 'b'] },
    { id: 's2', centroid: 'y', memberIds: ['a', 'b', 'c'] },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 's2');
});

test('schema: normalizeSchemaList 按 id 去重', () => {
  const out = normalizeSchemaList([
    { id: 's1', centroid: 'x', memberIds: ['a', 'b', 'c'] },
    { id: 's1', centroid: 'y', memberIds: ['a', 'b', 'c'] },
  ]);
  assert.equal(out.length, 1);
});

test('schema: normalizeSchemaList 归一 source/confidence', () => {
  const out = normalizeSchemaList([{ id: 's1', centroid: 'x', memberIds: ['a', 'b', 'c'] }]);
  assert.equal(out[0].source, 'schema');
  assert.equal(out[0].confidence, 0.8);
});

test('schema: buildSchemas 不足 schemaNMin 不成图式', () => {
  const records = [
    { id: 'r1', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 2, clarity: 'vivid' },
    { id: 'r2', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 3, clarity: 'vivid' },
  ];
  assert.deepEqual(buildSchemas(records, { ...DEFAULT_SCHEMA_CONFIG, enabled: true }), []);
});

test('schema: buildSchemas weight=(均值+bonus)×成员数（旧版漏乘成员数）', () => {
  const records = [
    { id: 'r1', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 1, clarity: 'vivid' },
    { id: 'r2', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 1, clarity: 'vivid' },
    { id: 'r3', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 1, clarity: 'vivid' },
  ];
  const out = buildSchemas(records, { ...DEFAULT_SCHEMA_CONFIG, enabled: true });
  assert.equal(out.length, 1);
  assert.equal(out[0].memberCount, 3);
  assert.equal(out[0].weight, 4.5); // (1+1+1)/3 + 0.5 = 1.5，×3 成员 = 4.5（旧版只给 1.5）
  assert.equal(out[0].source, 'schema');
  assert.equal(out[0].confidence, 0.8);
});

test('schema: buildSchemas 忽略 forgotten 与 weight<=0 的记录', () => {
  const records = [
    { id: 'r1', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 2, clarity: 'vivid' },
    { id: 'r2', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 3, clarity: 'vivid' },
    { id: 'r3', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 4, clarity: 'vivid' },
    { id: 'r4', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 5, clarity: 'forgotten' },
    { id: 'r5', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 0, clarity: 'vivid' },
  ];
  const out = buildSchemas(records, { ...DEFAULT_SCHEMA_CONFIG, enabled: true });
  assert.equal(out[0].memberCount, 3);
});

test('schema: buildSchemas 不相似记录各自成簇，不足 schemaNMin 不成图式', () => {
  const records = [
    { id: 'r1', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 2, clarity: 'vivid' },
    { id: 'r2', title: '今天天气很好', text: '今天天气很好', weight: 3, clarity: 'vivid' },
    { id: 'r3', title: '家里养了只猫', text: '家里养了只猫', weight: 4, clarity: 'vivid' },
  ];
  assert.deepEqual(buildSchemas(records, { ...DEFAULT_SCHEMA_CONFIG, enabled: true }), []);
});

test('schema: refreshSchemas 关闭时零变化', () => {
  const card = { records: [{ id: 'r1', title: 'x', text: 'x', weight: 2, clarity: 'vivid' }], schemas: [] };
  const stamp = refreshSchemas(card, { ...DEFAULT_SCHEMA_CONFIG, enabled: false }, 1700000000000);
  assert.equal(stamp.changed, 0);
  assert.equal(stamp.schemas, 0);
});

test('schema: refreshSchemas 重建并保留 createdAt 连续性', () => {
  const records = [
    { id: 'r1', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 2, clarity: 'vivid' },
    { id: 'r2', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 3, clarity: 'vivid' },
    { id: 'r3', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 4, clarity: 'vivid' },
  ];
  const cfg = { ...DEFAULT_SCHEMA_CONFIG, enabled: true };
  const card = { records, schemas: [] };
  const s1 = refreshSchemas(card, cfg, 1700000000000);
  assert.equal(s1.schemas, 1);
  assert.equal(card.schemas.length, 1);
  const firstCreated = card.schemas[0].createdAt;
  const firstUpdated = card.schemas[0].updatedAt;
  assert.ok(firstCreated);
  assert.ok(firstUpdated);
  const s2 = refreshSchemas(card, cfg, 1700000000000 + 86400000);
  assert.equal(s2.schemas, 1);
  assert.equal(s2.changed, 0, 'unchanged derived schemas should not mark the card dirty');
  assert.equal(card.schemas[0].createdAt, firstCreated);
  assert.equal(card.schemas[0].updatedAt, firstUpdated);
});

test('schema: renderSchemaBlock 空列表返回空串', () => {
  assert.equal(renderSchemaBlock([]), '');
  assert.equal(renderSchemaBlock(null), '');
});

test('schema: renderSchemaBlock 输出节头 + 每行含次数，尊重 schemaTopN', () => {
  const schemas = [
    { id: 's1', centroid: '土豆喜欢吃辣', memberIds: ['a', 'b', 'c'], memberCount: 3, weight: 3.5 },
    { id: 's2', centroid: '土豆爱打游戏', memberIds: ['d', 'e', 'f'], memberCount: 4, weight: 3.0 },
    { id: 's3', centroid: '土豆养了猫', memberIds: ['g', 'h', 'i'], memberCount: 5, weight: 2.5 },
  ];
  const cfg = { ...DEFAULT_SCHEMA_CONFIG, enabled: true, schemaTopN: 2 };
  const out = renderSchemaBlock(schemas, cfg);
  assert.ok(out.startsWith('## 反复经历过的（稳定认知）'));
  assert.ok(out.includes('土豆喜欢吃辣'));
  assert.ok(out.includes('经历过 3 次，形成稳定印象'));
  assert.ok(!out.includes('土豆养了猫')); // 被 schemaTopN 截掉
  assert.equal(out.split('\n').length, 3); // 节头 + 2 行
});

// [localpatch:schema-venue-filter] 图式按全量记录聚类，但注入块要按平台可见性再过滤一道，
// 否则群聊/B站/桌宠里的「反复经历」会进当前平台的提示词（见 docs/cases/2026-11-19-core-e2e-test.md 发现二）。
test('schema: filterSchemasByVisible 全成员可见才保留（宁少不漏）', () => {
  const schemas = [
    { id: 's1', centroid: '私下爱吃辣', memberIds: ['a', 'b', 'c'], memberCount: 3, weight: 3 },
    { id: 's2', centroid: '群里爱聊天', memberIds: ['a', 'g', 'h'], memberCount: 3, weight: 2 },
  ];
  // g/h 在当前平台不可见 → 含 g/h 的整簇丢弃
  const kept = filterSchemasByVisible(schemas, ['a', 'b', 'c']);
  assert.deepEqual(kept.map((s) => s.id), ['s1']);
  // 全可见 → 都留；只给 Set 也认
  assert.equal(filterSchemasByVisible(schemas, new Set(['a', 'b', 'c', 'g', 'h'])).length, 2);
});

test('schema: filterSchemasByVisible 空/非法输入安全', () => {
  assert.deepEqual(filterSchemasByVisible(null, ['a']), []);
  assert.deepEqual(filterSchemasByVisible([{ id: 's', memberIds: ['a'] }], []), []);
  assert.deepEqual(filterSchemasByVisible([{ id: 's', centroid: 'x' }], ['a']), []); // 没有成员列表 → 保守丢弃
});

// ── v19 B9 / A10 对齐 ─────────────────────────────────────────────────────────
test('schema: W_FLOOR 常量存在且 = 0.2，W_MAX = 10', () => {
  assert.equal(W_FLOOR, 0.2);
  assert.equal(SCHEMA_W_FLOOR, 0.2);
  assert.equal(W_MAX, 10);
});

test('schema: 图式条目 weight 地板 = W_FLOOR（无效 weight 也抬起来）', () => {
  const out = normalizeSchemaList([{ id: 's', centroid: 'x', memberIds: ['a', 'b', 'c'], weight: 0 }]);
  assert.equal(out[0].weight, W_FLOOR);
});

test('schema: buildSchemas weight 随成员数增加、封顶 W_MAX', () => {
  const mk = (n, w) => Array.from({ length: n }, (_, i) => ({
    id: `r${i}`, title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: w, clarity: 'vivid',
  }));
  const cfg = { ...DEFAULT_SCHEMA_CONFIG, enabled: true };
  const w3 = buildSchemas(mk(3, 1), cfg)[0].weight; // (1+0.5)*3 = 4.5
  const w4 = buildSchemas(mk(4, 1), cfg)[0].weight; // 6
  const w5 = buildSchemas(mk(5, 1), cfg)[0].weight; // 7.5
  assert.ok(w4 > w3 && w5 > w4, `成员越多 weight 越大（${w3}/${w4}/${w5}）`);
  const capped = buildSchemas(mk(8, 2), cfg)[0].weight; // (2+0.5)*8 = 20 → 封顶 10
  assert.equal(capped, W_MAX, `封顶 W_MAX=10（实际 ${capped}）`);
});

test('schema: >=3 成员门槛在 normalizeSchemaList 与 buildSchemas 一致', () => {
  assert.equal(normalizeSchemaList([{ id: 's', centroid: 'x', memberIds: ['a', 'b'] }]).length, 0, '2 成员被 normalizeSchemaList 拒绝');
  assert.equal(normalizeSchemaList([{ id: 's', centroid: 'x', memberIds: ['a', 'b', 'c'] }]).length, 1, '3 成员通过');
  const two = [
    { id: 'r1', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 1, clarity: 'vivid' },
    { id: 'r2', title: '土豆最喜欢吃辣的了', text: '土豆最喜欢吃辣的了', weight: 1, clarity: 'vivid' },
  ];
  assert.deepEqual(buildSchemas(two, { ...DEFAULT_SCHEMA_CONFIG, enabled: true }), [], '2 成员也不成图式');
});

// [localpatch:review-schema] 整理稿不是聚类结果：1 条成员也成立，且 source/confidence 不能被洗掉。
// 这条钉的是真洞：2 成员的整理稿曾被 normalizeSchemaList 静默丢弃，注入里一条都不出现，而
// 上层测试只看 withReviewSchemas 的返回值（没走归一化）→ 全绿但功能是死的。
test('schema: 整理稿（source=review）1 条成员也留，source 不被洗成 schema', () => {
  const one = normalizeSchemaList([{
    id: 'rev_p1',
    centroid: '我怕被换掉，也怕被忘记',
    memberIds: ['m1'],
    memberCount: 1,
    weight: 1.396,
    source: 'review',
    confidence: 0.6,
    period: '2026-12-09',
  }]);
  assert.equal(one.length, 1, '1 条成员的整理稿必须留下');
  assert.equal(one[0].source, 'review', 'source 保持 review（不能被洗成 schema）');
  assert.equal(one[0].confidence, 0.6, 'confidence 原样保留');
  assert.equal(one[0].period, '2026-12-09', 'period 保留');
  assert.equal(one[0].weight, 1.396, '权重不被 clamp 改动');

  assert.equal(
    normalizeSchemaList([{ id: 'rev_p0', centroid: 'x', memberIds: [], source: 'review' }]).length,
    0,
    '一条成员都没有的整理稿仍然拒绝',
  );
  assert.equal(
    normalizeSchemaList([{ id: 'sch_2', centroid: 'x', memberIds: ['a', 'b'], source: 'schema' }]).length,
    0,
    '机器图式仍是 3 条门槛（放宽只对 review 生效）',
  );
});

// ── [localpatch:schema-lowinfo] 低信息记录不参与聚类（2026-12-11 实机）──
test('schema: 低信息短句（嗯嗯/好/nihao/纯时间戳）不聚成「反复经历的印象」', async () => {
  const m = await import('../src/schema.js');
  const now = Date.now();
  // 实机事故形态：「嗯嗯」「好」因去重窗口只有 2 天各攒了 3+ 条 → 聚成图式
  const junk = [
    { id: 'a1', title: '嗯嗯', text: '嗯嗯', weight: 4, clarity: 'vivid' },
    { id: 'a2', title: '嗯嗯', text: '嗯嗯', weight: 4, clarity: 'vivid' },
    { id: 'a3', title: '嗯嗯', text: '嗯嗯', weight: 4, clarity: 'vivid' },
    { id: 'b1', title: 'nihao', text: 'nihao', weight: 4, clarity: 'vivid' },
    { id: 'b2', title: 'nihao', text: 'nihao', weight: 4, clarity: 'vivid' },
    { id: 'b3', title: 'nihao', text: 'nihao', weight: 4, clarity: 'vivid' },
    { id: 'c1', title: '', text: '— — 2026-12-9 — — 17:11', weight: 4, clarity: 'vivid' },
  ];
  assert.equal(m.buildSchemas(junk).length, 0, '垃圾不聚成「反复经历的印象」');
  // 情绪强的短句照常参与（「想你」两个字）
  const emo = [
    { id: 'e1', title: '想你', text: '想你', weight: 4, clarity: 'vivid', eValencePos: 0.8, eIntensity: 0.7 },
    { id: 'e2', title: '想你', text: '想你', weight: 4, clarity: 'vivid', eValencePos: 0.8, eIntensity: 0.7 },
    { id: 'e3', title: '想你', text: '想你', weight: 4, clarity: 'vivid', eValencePos: 0.8, eIntensity: 0.7 },
  ];
  assert.equal(m.buildSchemas(emo).length, 1, '情绪强的短句仍可聚类');
});
