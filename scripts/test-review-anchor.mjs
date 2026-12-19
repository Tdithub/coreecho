// [localpatch:review-anchor] 会话整理 + 锚点：只注入标题、正文按需展开、超量给合并建议。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REVIEW_CONFIG, normalizeReviewConfig, normalizeReviewPage,
  selectReviewAnchors, expandReviewAnchor, planReviewRetention,
  formatReviewTranscript, sessionCloseReviewCue,
} from '../src/review-anchor.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T23:00:00+08:00');
const page = (id, title, at, body = '整理后的上下文正文'.repeat(10)) => ({ id, title, at, body, period: '2026-12-0' });

test('默认关：关着不注入任何锚点（灰度纪律）', () => {
  assert.equal(DEFAULT_REVIEW_CONFIG.enabled, false);
  const r = selectReviewAnchors({ pages: [page('p1', '关于边界', T0)] });
  assert.deepEqual(r.lines, []);
  assert.equal(r.chars, 0);
});

test('锚点只给标题：100 篇也只占一行行，不挤记忆卡', () => {
  const pages = Array.from({ length: 100 }, (_, i) => page(`p${i}`, `第${i}篇整理`, T0 + i * DAY));
  const r = selectReviewAnchors({ pages, config: { enabled: true } });
  assert.equal(r.used.length, 12, '默认一次最多 12 个锚点');
  assert.equal(r.omitted.length, 88);
  assert.ok(r.chars < 300, `100 篇整理只占 ${r.chars} 字（正文一个字都没进注入）`);
  // 新的在前
  assert.match(r.lines[0], /第99篇整理/);
});

test('标题超长截断；缺标题/缺正文/缺 id 直接拒', () => {
  const long = normalizeReviewPage({ id: 'x', title: '一'.repeat(40), body: '正文' });
  assert.equal(long.ok, true);
  assert.ok(long.page.title.length <= 24);
  assert.ok(long.page.title.endsWith('…'));
  assert.equal(normalizeReviewPage({ id: 'x', body: '正文' }).reason, 'missing-title');
  assert.equal(normalizeReviewPage({ id: 'x', title: 't', body: '  ' }).reason, 'empty-body');
  assert.equal(normalizeReviewPage({ title: 't', body: 'b' }).reason, 'missing-id');
});

test('打开锚点：按需返回正文，支持分段，找不到报错', () => {
  const body = 'A'.repeat(100) + 'B'.repeat(100);
  const pages = [{ id: 'p1', title: '关于边界', at: T0, body }];
  const all = expandReviewAnchor({ pages, id: 'p1', config: { enabled: true } });
  assert.equal(all.ok, true);
  assert.equal(all.text.length, 200, '默认一次给够（没超 expandLimit）');
  assert.equal(all.totalChars, 200);
  assert.equal(all.nextOffset, 0, '一次读完没有下一页');
  const part = expandReviewAnchor({ pages, id: 'p1', offset: 150, limit: 100, config: { enabled: true } });
  assert.equal(part.text, 'B'.repeat(50), '从 150 开始只剩 50');
  assert.equal(expandReviewAnchor({ pages, id: '不存在', config: { enabled: true } }).reason, 'not-found');
  assert.equal(expandReviewAnchor({ pages, id: 'p1' }).ok, true, '展开不受 enabled 开关限制（她主动看）');
});

test('展开有硬上限：不会一次倒出整本', () => {
  const body = 'x'.repeat(50000);
  const r = expandReviewAnchor({ pages: [{ id: 'big', title: '巨篇', body }], id: 'big', limit: 99999, config: { enabled: true } });
  assert.equal(r.text.length, DEFAULT_REVIEW_CONFIG.expandHardLimit, '钳到 expandHardLimit');
  assert.ok(r.nextOffset > 0, '还有下一页');
});

test('超量保留策略：不是删，而是给出可合并候选', () => {
  const pages = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, at: T0 + i * DAY, title: `t${i}` }));
  const r = planReviewRetention(pages, { config: { enabled: true, maxPages: 6 } });
  assert.equal(r.keep.length, 6);
  assert.equal(r.mergeCandidates.length, 4);
  assert.deepEqual(r.mergeCandidates, ['p3', 'p2', 'p1', 'p0'], '最旧的 4 篇建议下次合并');
  assert.equal(r.overflow, 4);
  // 不限条数时全部保留
  assert.equal(planReviewRetention(pages, { config: { enabled: true } }).mergeCandidates.length, 0);
});

test('端到端：整理稿 → 锚点 → 打开，正文全程没进注入', () => {
  const body = '那天他说边界这件事，我后来想明白了：不是他设的墙，是我们之间的约定。'.repeat(5);
  const pages = [{ id: 'r1', title: '关于边界', period: '2026-12-08', at: T0, body }];
  const inj = selectReviewAnchors({ pages, config: { enabled: true } });
  assert.equal(inj.lines.length, 1);
  assert.ok(!inj.lines[0].includes('约定'), '注入里没有正文');
  const open = expandReviewAnchor({ pages, id: 'r1', config: { enabled: true } });
  assert.ok(open.text.includes('约定'), '打开才有正文');
  assert.equal(open.totalChars, body.length);
});

// ── [localpatch:anchor-affect] 锚点的冷/暖 + 酸甜苦辣 ──
test('滋味五档：甜 / 苦 / 辣 / 平 + 冷暖判定', async () => {
  const m = await import('../src/review-anchor.js');
  const rec = (over = {}) => ({ id: 'm1', weight: 1, confidence: 1, eIntensity: 1, eArousal: 0.3, ...over });
  // 甜：正面
  assert.equal(m.flavorOf(0.8, 0.8), '甜');
  // 苦：负面低唤醒（难过/遗憾）
  assert.equal(m.flavorOf(-0.7, 0.2), '苦');
  // 辣：负面高唤醒（气/急）
  assert.equal(m.flavorOf(-0.7, 0.9), '辣');
  // 平：几乎没有方向
  assert.equal(m.flavorOf(0.05, 0.9), '平');
  // 汇总：暖·甜
  const sweet = m.summarizeReviewAffect(
    { id: 'p1', memberIds: ['m1'] },
    [rec({ eValencePos: 0.9, eValenceNeg: 0.05, eArousal: 0.6, at: Date.now() })],
  );
  assert.equal(sweet.flavor, '甜');
  assert.equal(sweet.label, '暖·甜');
  assert.ok(sweet.warmth > 0.5);
  // 冷·苦
  const bitter = m.summarizeReviewAffect(
    { id: 'p1', memberIds: ['m1'] },
    [rec({ eValencePos: 0, eValenceNeg: 0.8, eArousal: 0.2, at: Date.now() })],
  );
  assert.equal(bitter.flavor, '苦');
  assert.equal(bitter.label, '冷·苦');
});

test('冷暖随时间变凉：同一段记忆，久远的更冷', async () => {
  const m = await import('../src/review-anchor.js');
  const now = Date.parse('2026-12-09T12:00:00+08:00');
  const DAY = 86_400_000;
  const rec = (at) => ({ id: 'm1', weight: 1, confidence: 1, eIntensity: 1, eArousal: 0.3, eValencePos: 0.8, eValenceNeg: 0, at });
  const fresh = m.summarizeReviewAffect({ id: 'p', memberIds: ['m1'] }, [rec(now)], { now });
  const old = m.summarizeReviewAffect({ id: 'p', memberIds: ['m1'] }, [rec(now - 200 * DAY)], { now });
  assert.ok(fresh.warmth > old.warmth, `新的更暖（${fresh.warmth} > ${old.warmth}）`);
  assert.ok(old.warmth > 0, '凉了但没变成冷（方向没反转）');
});

test('没有成员数据不编造滋味；关掉 showAffect 只给标题', async () => {
  const m = await import('../src/review-anchor.js');
  const pages = [{ id: 'p1', title: '关于边界', period: '2026-12-08', at: T0, body: '正文' }];
  // 无 records → 无标注
  const noData = m.selectReviewAnchors({ pages, config: { enabled: true } });
  assert.equal(noData.lines[0], '· 2026-12-08 关于边界', '没数据就不带滋味（不假装）');
  assert.equal(noData.used[0].affect, null);
  // 有 records → 带滋味
  const withData = m.selectReviewAnchors({
    pages: [{ ...pages[0], memberIds: ['m1'] }],
    records: [{ id: 'm1', weight: 1, confidence: 1, eIntensity: 1, eArousal: 0.3, eValencePos: 0.9, eValenceNeg: 0, at: T0 }],
    config: { enabled: true },
    now: T0,
  });
  assert.match(withData.lines[0], /（暖·甜）$/, '带滋味标注');
  // 关掉标注
  const off = m.selectReviewAnchors({ pages, records: [], config: { enabled: true, showAffect: false } });
  assert.equal(off.lines[0].includes('（'), false, 'showAffect:false 只给标题');
});

test('带滋味后 100 篇锚点仍很小（不会挤记忆卡）', async () => {
  const m = await import('../src/review-anchor.js');
  const pages = Array.from({ length: 100 }, (_, i) => ({
    id: `p${i}`, title: `第${i}篇整理`, period: '2026-12-08', at: T0 + i * DAY, body: '正文'.repeat(500),
    memberIds: [`m${i}`],
  }));
  const records = Array.from({ length: 100 }, (_, i) => ({
    id: `m${i}`, weight: 1, confidence: 1, eIntensity: 1, eArousal: 0.5, eValencePos: 0.8, eValenceNeg: 0.1, at: T0 + i * DAY,
  }));
  const r = m.selectReviewAnchors({ pages, records, config: { enabled: true }, now: T0 + 100 * DAY });
  assert.equal(r.used.length, 12);
  assert.ok(r.chars < 500, `12 条带滋味锚点共 ${r.chars} 字`);
  assert.match(r.lines[0], /（.+·.+）$/, '每条都带滋味');
});

// ── [localpatch:anchor-meta] 注入朦胧、索引具体 ──
test('元数据默认不进注入：只她写了、且 showMeta 开才显示', async () => {
  const m = await import('../src/review-anchor.js');
  const pages = [{
    id: 'p1', title: '关于边界', period: '2026-12-08', at: T0, body: '正文',
    scene: '私聊', persons: ['主人'], relation: '伙伴',
  }];
  // 默认 showMeta=false → 朦胧
  const murky = m.selectReviewAnchors({ pages, config: { enabled: true } });
  assert.equal(murky.lines[0], '· 2026-12-08 关于边界', '默认不带场景/人物/关系');
  assert.equal(murky.lines[0].includes('私聊'), false);
  // 开 showMeta → 显示她自己写的
  const explicit = m.selectReviewAnchors({ pages, config: { enabled: true, showMeta: true } });
  assert.match(explicit.lines[0], /^· 2026-12-08 \[私聊·主人·伙伴\] 关于边界$/);
  // 她没写的字段不补
  const partial = m.selectReviewAnchors({
    pages: [{ id: 'p2', title: '随手记', period: '12-07', at: T0, body: 'b', persons: ['阿哲'] }],
    config: { enabled: true, showMeta: true },
  });
  assert.equal(partial.lines[0], '· 12-07 [阿哲] 随手记', '没写场景/关系就不显示，系统不推断');
});

test('metaLabelOf：三件套任意组合，人物最多 3 个', async () => {
  const m = await import('../src/review-anchor.js');
  assert.equal(m.metaLabelOf({ scene: '群聊', persons: ['a', 'b', 'c', 'd'], relation: '熟人' }), '群聊·a、b、c·熟人');
  assert.equal(m.metaLabelOf({}), '');
  assert.equal(m.metaLabelOf({ persons: ['阿哲'] }), '阿哲');
});

// ── [localpatch:anchor-meta] 适配层：整理稿 → 可检索文档 ──
test('reviewPagesToDocs：字段对齐 memory-find，at/scene/persons 不丢', async () => {
  const m = await import('../src/review-anchor.js');
  const find = await import('../src/memory-find.js');
  const pages = [
    { id: 'r1', title: '关于边界', period: '2026-12-08', at: T0, body: '那天他说边界是约定', scene: '私聊', persons: ['主人'] },
    { id: 'r2', title: '群里的争论', period: '12-07', at: T0 + DAY, body: '群里聊到边界有人急了', scene: '群聊', persons: ['阿哲'] },
  ];
  const docs = m.reviewPagesToDocs(pages);
  assert.equal(docs.length, 2);
  assert.deepEqual(Object.keys(docs[0]).sort(), ['at', 'id', 'kind', 'period', 'persons', 'scene', 'text', 'title'].sort());
  assert.equal(docs[0].kind, 'review', '默认 kind=review');
  assert.equal(docs[0].text, '那天他说边界是约定', 'body → text');
  assert.equal(docs[0].at, T0, 'at 不丢（时间窗过滤靠它）');
  assert.equal(docs[0].scene, '私聊', 'scene 不丢（场景过滤靠它）');
  // 端到端：通过适配层后能按场景筛
  const onlyPrivate = find.findDocuments({ query: '边界', docs, scenes: ['私聊'] });
  assert.deepEqual(onlyPrivate.hits.map((h) => h.id), ['r1']);
  assert.equal(find.findDocuments({ query: '边界', docs, persons: ['阿哲'] }).hits[0].id, 'r2');
  // 脏数据不炸
  assert.deepEqual(m.reviewPagesToDocs([null, {}, { id: 'x' }]), []);
});

// ── [localpatch:review-as-schema] 整理稿 → 图式（补认知断链） ──
test('reviewPagesToSchemas：她的整理变成图式，且标明是主观层', async () => {
  const m = await import('../src/review-anchor.js');
  const pages = [
    { id: 'r1', title: '边界不是墙，是约定', period: '2026-12-08', at: T0, body: '正文',
      memberIds: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'] },
    { id: 'r2', title: '他只是怕孤单', period: '12-07', at: T0, body: '正文', memberIds: ['m8'] },
    { id: 'bad', title: '', body: '没标题' },
  ];
  const schemas = m.reviewPagesToSchemas(pages, { now: T0 });
  assert.equal(schemas.length, 2, '坏条目被过滤');
  assert.equal(schemas[0].centroid, '边界不是墙，是约定', '她的标题作为质心');
  assert.equal(schemas[0].source, 'review', '必须标明来源是她的整理');
  assert.equal(schemas[0].confidence, 0.6, '比机器图式 0.8 低——主观层');
  assert.deepEqual(schemas[0].memberIds.length, 7);
  assert.ok(schemas[0].weight > schemas[1].weight, '整理过的事更多 → 分量稍重（对数温和）');
  assert.equal(schemas[0].id, 'rev_r1', 'id 加 rev_ 前缀，不与机器图式撞');
});

test('mergeReviewSchemas：两组都保留，按权重合并，受 maxTotal 截断', async () => {
  const m = await import('../src/review-anchor.js');
  const sch = await import('../src/schema.js');
  const machine = [
    { id: 'sch_a', centroid: '机灵', weight: 6, source: 'schema' },
    { id: 'sch_b', centroid: '嘴硬', weight: 3, source: 'schema' },
  ];
  const hers = m.reviewPagesToSchemas([
    { id: 'r1', title: '其实是怕孤单', body: 'x', memberIds: ['m1', 'm2'] }, // weight 2
    { id: 'r2', title: '想明白的一件事', body: 'x', memberIds: ['m1'] },     // weight 1.5
  ]);
  const merged = sch.mergeReviewSchemas(machine, hers);
  assert.equal(merged.length, 4, '两组并存（不去重同主题：立场可能不同）');
  assert.deepEqual(merged.map((x) => x.source).sort(), ['review', 'review', 'schema', 'schema']);
  assert.equal(merged[0].id, 'sch_a', '权重高的在前');
  // 截断
  assert.equal(sch.mergeReviewSchemas(machine, hers, { maxTotal: 2 }).length, 2);
  // 重复 id 去重
  const dup = sch.mergeReviewSchemas(machine, [{ ...machine[0], centroid: '重复' }]);
  assert.equal(dup.length, 2, '同 id 只留一个');
  // 空输入
  assert.deepEqual(sch.mergeReviewSchemas(), []);
});

// ── [localpatch:cognition-inertia] 认知惯性：整理稿只推动、不翻盘 ──
test('整理稿权重有封顶：概括再多也压不过机器图式', async () => {
  const m = await import('../src/review-anchor.js');
  const many = m.reviewPagesToSchemas([
    { id: 'p1', title: '想通了一件大事', body: 'x', memberIds: Array.from({ length: 30 }, (_, i) => `m${i}`) },
  ])[0];
  assert.ok(many.weight <= 2.5, `封顶 2.5（实际 ${many.weight}）`);
  // 机器图式的典型量级（(mean+bonus)×成员数，7 个成员就 4+）
  assert.ok(many.weight < 4, '永远低于机器图式典型权重——推动而非翻盘');
  // 对数温和：1 条 → 30 条，权重涨幅有限（不是线性膨胀）
  const one = m.reviewPagesToSchemas([{ id: 'p2', title: 't', body: 'x', memberIds: ['m0'] }])[0];
  assert.ok(many.weight - one.weight < 1.5, `涨幅温和（${one.weight} → ${many.weight}）`);
});

test('整理稿不参与情绪取向：source=review 且不写效价字段', async () => {
  const m = await import('../src/review-anchor.js');
  const s = m.reviewPagesToSchemas([{ id: 'p1', title: 't', body: 'x', memberIds: ['m1'] }])[0];
  assert.equal(s.source, 'review');
  assert.equal('eValencePos' in s, false, '整理稿不带效价——情绪另有自己的倾向');
  assert.equal('eValenceNeg' in s, false);
});

// ── [localpatch:anchor-lifecycle] 冷热：打开 → 变热；久不打开 → 退后；打开即复活 ──
test('冷热计算：打开变热、时间变冷，两者相乘', async () => {
  const m = await import('../src/review-anchor.js');
  const DAY = 86_400_000;
  const now = T0 + 200 * DAY;
  const base = { id: 'p', title: 't', at: now - 10 * DAY, body: 'x' };
  const cold = m.reviewAnchorScore({ ...base }, { now });
  const opened = m.reviewAnchorScore({ ...base, openCount: 20, lastOpenedAt: now - DAY }, { now });
  assert.ok(opened > cold, `打开过更热（${opened} > ${cold}）`);
  // 加成有上限
  const many = m.reviewAnchorScore({ ...base, openCount: 10000, lastOpenedAt: now }, { now });
  const some = m.reviewAnchorScore({ ...base, openCount: 50, lastOpenedAt: now }, { now });
  assert.ok(many / some < 1.5, '打开加成封顶，不会无限放大');
  // 时间变冷：同样打开过，去年打开的不如昨天打开的
  const stale = m.reviewAnchorScore({ ...base, openCount: 10, lastOpenedAt: now - 180 * DAY }, { now });
  const fresh = m.reviewAnchorScore({ ...base, openCount: 10, lastOpenedAt: now - DAY }, { now });
  assert.ok(fresh > stale, `越久没打开越冷（${fresh} > ${stale}）`);
});

test('退后：久不打开的进 archived，不再占常驻名额，但仍在 pages 里（可检索）', async () => {
  const m = await import('../src/review-anchor.js');
  const DAY = 86_400_000;
  const pages = [
    { id: 'hot', title: '天天打开的老整理', period: '08-01', at: T0 - 130 * DAY, body: 'x', openCount: 40, lastOpenedAt: T0 - DAY },
    { id: 'new', title: '昨天写的没人看', period: '12-08', at: T0 - DAY, body: 'x' },
    { id: 'dead', title: '半年前那次', period: '06-01', at: T0 - 180 * DAY, body: 'x' },
  ];
  const r = m.selectReviewAnchors({ pages, config: { enabled: true }, now: T0 });
  assert.equal(r.archived, 1, '一篇退后');
  assert.equal(r.used.length, 2, '退后的不占注入名额');
  assert.equal(r.used[0].title, '天天打开的老整理', '热的排前面（压过更新的没人看的那篇）');
  assert.equal(r.lines.some((l) => l.includes('半年前那次')), false, '退后的不注入');
  // 但退后的页仍在数组里——检索/打开依然可达（只降不删）
  const opened = m.expandReviewAnchor({ pages, id: 'dead', config: { enabled: true } });
  assert.equal(opened.ok, true, '退后仍能打开（不删）');
});

test('复活：打开一次退后页 → 冷热回来、重新进注入', async () => {
  const m = await import('../src/review-anchor.js');
  const DAY = 86_400_000;
  const dead = { id: 'dead', title: '半年前那次', period: '06-01', at: T0 - 180 * DAY, body: 'x' };
  assert.equal(m.resolveReviewStage(dead, { now: T0 }).stage, 'archived');
  const rec = m.recordReviewOpen(dead, { now: T0 });
  assert.equal(rec.revived, true, '标记复活');
  assert.equal(rec.page.openCount, 1);
  assert.equal(rec.page.lastOpenedAt, T0);
  assert.equal(m.resolveReviewStage(rec.page, { now: T0 }).stage, 'active', '回到常驻');
  assert.ok(m.reviewAnchorScore(rec.page, { now: T0 }) > m.reviewAnchorScore(dead, { now: T0 }));
});

test('退后原因可观测：从没打开过 vs 打开过但冷了', async () => {
  const m = await import('../src/review-anchor.js');
  const DAY = 86_400_000;
  const never = { id: 'a', title: 't', at: T0 - 200 * DAY, body: 'x' };
  const wasHot = { id: 'b', title: 't', at: T0 - 200 * DAY, body: 'x', openCount: 30, lastOpenedAt: T0 - 150 * DAY };
  assert.equal(m.resolveReviewStage(never, { now: T0 }).reason, 'never-opened-cold');
  assert.equal(m.resolveReviewStage(wasHot, { now: T0 }).reason, 'cold-after-opens', '曾经热过又冷了，原因要能分开');
});

// ── [localpatch:review-pick] 会话整理的候选清单：她挑，不是全写 ──
test('候选清单：只摆今天的事，按 W 降序，归档/旧事不出现', async () => {
  const m = await import('../src/review-anchor.js');
  const H = 3_600_000;
  const DAY = 86_400_000;
  const now = T0 + 10 * DAY;
  const card = { records: [
    { id: 'a', text: '他今天加班到很晚，我有点心疼', weight: 1.8, stage: 'long', lastSeenAt: now - 2 * H },
    { id: 'b', text: '聊到边界那次', weight: 1.5, stage: 'staging', lastSeenAt: now - 5 * H },
    { id: 'c', text: '中午吃了麻辣烫', weight: 0.4, stage: 'staging', lastSeenAt: now - 8 * H },
    { id: 'd', text: '几个月前的旧事', weight: 2.0, stage: 'staging', lastSeenAt: now - 100 * DAY },
    { id: 'e', text: '已归档的', weight: 0.2, stage: 'archive', lastSeenAt: now - H },
    { id: 'f', text: '', weight: 1, stage: 'staging', lastSeenAt: now - H },
  ] };
  const list = m.reviewCandidates(card, { since: now - DAY, now });
  assert.deepEqual(list.map((x) => x.id), ['a', 'b', 'c'], 'W 降序；旧事/归档/空文本都不摆');
  assert.equal(list[0].gist.startsWith('他今天加班'), true);
  assert.ok(list[0].weight >= list[1].weight);
  // 限量
  assert.equal(m.reviewCandidates(card, { since: now - DAY, maxItems: 2 }).length, 2);
});

test('候选渲染：编号 + 日期；空清单给 empty 而不是空块', async () => {
  const m = await import('../src/review-anchor.js');
  const DAY = 86_400_000;
  const now = T0 + 10 * DAY;
  const items = [
    { id: 'a', gist: '他加班到很晚', at: now - 3600_000, weight: 1.8 },
    { id: 'b', gist: '聊到边界', at: now - 7200_000, weight: 1.5 },
  ];
  const r = m.renderReviewCandidates(items);
  assert.match(r.text, /^1\. 他加班到很晚（\d\d-\d\d）$/m);
  assert.match(r.text, /^2\. 聊到边界（\d\d-\d\d）$/m);
  assert.equal(r.empty, false);
  assert.equal(r.items.length, 2);
  const empty = m.renderReviewCandidates([]);
  assert.equal(empty.empty, true);
  assert.equal(empty.text, '', '空清单不产出空块，由调用方给「今天没什么要留的」');
});

// ── [localpatch:anchor-affect-snapshot] 滋味快照：写入时算好，之后不依赖 records ──
test('滋味快照：写入时算好存进整理稿，注入时不再需要 records', async () => {
  const m = await import('../src/review-anchor.js');
  const DAY = 86_400_000;
  const records = [{ id: 'm1', weight: 1, confidence: 1, eIntensity: 1, eArousal: 0.5, eValencePos: 0.9, eValenceNeg: 0, at: T0 }];
  // 1) 写入时打快照
  const stamped = m.stampReviewAffect({ id: 'r1', title: '关于边界', body: '正文', memberIds: ['m1'] }, records, { now: T0 });
  assert.ok(stamped.affect, '打上快照');
  assert.equal(stamped.affect.flavor, '甜');
  assert.equal(stamped.affect.at, T0, '记下是什么时候的味道');
  // 2) 归一化保留快照
  const norm = m.normalizeReviewPage(stamped);
  assert.ok(norm.page.affect, '归一化不丢快照');
  assert.equal(norm.page.affect.warmth, stamped.affect.warmth);
  // 3) 注入时 records 为空，依然带滋味（这正是 PC 端 anchors({records:[]}) 的场景）
  const inj = m.selectReviewAnchors({ pages: [norm.page], records: [], config: { enabled: true }, now: T0 + 200 * DAY });
  assert.match(inj.lines[0], /（暖·甜）$/, '没有 records 也有滋味——而且还是当时的味道，不随时间变凉');
  // 4) 已有快照不覆盖（改写时保留原味）
  const again = m.stampReviewAffect(stamped, [{ id: 'x', weight: 9, eValenceNeg: 1, eIntensity: 1, at: T0 }], { now: T0 });
  assert.equal(again.affect.flavor, '甜', '不覆盖已有快照');
  // 5) 没成员记录不编造
  assert.equal(m.stampReviewAffect({ id: 'r2', title: 't', body: 'b', memberIds: [] }, records).affect, undefined);
  // 6) 坏快照被丢
  assert.equal(m.normalizeReviewPage({ id: 'r3', title: 't', body: 'b', affect: { warmth: 99 } }).page.affect, null);
});

// ── [localpatch:review-venue] 跨场地整理：让「会被丢掉」可见 ──
test('跨场地判据：同场地不算、跨场地要判出来、查不到的成员不参与', async () => {
  const m = await import('../src/review-anchor.js');
  const recs = [
    { id: 'a', platform: 'qq', conversationKey: 'private:1' },
    { id: 'b', platform: 'qq', conversationKey: 'group:99' },
    { id: 'c', platform: 'qq', conversationKey: 'group:99' },
    { id: 'd', platform: 'bili', scope: 'bili' },
  ];
  // 同场地
  const same = m.reviewVenueMismatch(['b', 'c'], recs);
  assert.equal(same.mixed, false, '同一个群的两条不算跨场地');
  assert.equal(same.venueCount, 1);
  // 私聊 + 群 → 跨（群里看不见私聊）
  const cross = m.reviewVenueMismatch(['a', 'b', 'c'], recs);
  assert.equal(cross.mixed, true);
  assert.equal(cross.venueCount, 2);
  assert.deepEqual(cross.venues.map((v) => v.venue), ['group:99', 'private:1'], '多的排前');
  // QQ + B站 → 跨（B站对外开放，最严重）
  assert.equal(m.reviewVenueMismatch(['a', 'd'], recs).mixed, true);
  // 查不到的成员不参与判断，但要报数
  const ghost = m.reviewVenueMismatch(['a', 'zzz'], recs);
  assert.equal(ghost.mixed, false, '只剩一个已知场地，不算跨');
  assert.equal(ghost.missing, 1, 'missing 要如实报');
  // 空输入
  assert.equal(m.reviewVenueMismatch([], recs).mixed, false);
  assert.equal(m.reviewVenueMismatch(['a'], []).missing, 1);
});

test('场地标签与提示：人话，且不跨场地时为空', async () => {
  const m = await import('../src/review-anchor.js');
  assert.equal(m.venueLabel('private:1'), '私聊 1');
  assert.equal(m.venueLabel('group:99'), '群 99');
  assert.equal(m.venueLabel('bili'), 'B站');
  assert.equal(m.venueLabel(''), '未知场地');
  assert.equal(m.reviewVenueHint({ mixed: false }), '', '不跨就不提示');
  assert.equal(m.reviewVenueHint(null), '');
  const hint = m.reviewVenueHint(m.reviewVenueMismatch(
    ['a', 'b'],
    [{ id: 'a', conversationKey: 'private:1' }, { id: 'b', conversationKey: 'group:99' }],
  ));
  assert.match(hint, /2 个不同场地/);
  assert.match(hint, /会被丢掉/, '说清后果');
  assert.match(hint, /拆成两页|只引用同一个场地/, '给出两条出路');
});

// ──────────────────────────────────────────────────────────────────────────
// [localpatch:pre-sleep-moment] 候选清单的「什么时候摆」判据住 core（2026-12-10 改口径）。
//   用户纠正：「睡前」= 每次休眠（这一轮聊完要收尾/潜水），不是固定时段。
//   所以判据只剩一个事实——宿主说「此刻是睡前那一刻」，时钟不参与。
// ──────────────────────────────────────────────────────────────────────────
test('候选清单时机：只认「此刻是不是睡前那一秒」，与钟点无关', async () => {
  const m = await import('../core/review-anchor.js');
  // 睡前那一刻 → 摆；同一个钟点如果不是睡前 → 不摆（这正是旧窗口判据做不到的）
  assert.deepEqual(m.reviewCandidateMoment({ preSleep: true }), { open: true, reason: 'ok' });
  assert.deepEqual(m.reviewCandidateMoment({ preSleep: false }), { open: false, reason: 'not-pre-sleep' });
  assert.deepEqual(m.reviewCandidateMoment({}), { open: false, reason: 'not-pre-sleep' }, '不传 = 不当睡前');
  // 手动常驻：candidateOnPreSleep=false 时任何时刻都摆（排查用）
  assert.deepEqual(
    m.reviewCandidateMoment({ preSleep: false, config: { candidateOnPreSleep: false } }),
    { open: true, reason: 'always' },
  );
  // 旧键 candidateFromHour/ToHour 已废弃：传了也不该改变判断（只为旧 config.json 不炸）
  assert.equal(m.reviewCandidateMoment({ preSleep: false, config: { candidateFromHour: 0, candidateToHour: 0 } }).open, false);
});

test('候选配置：越界的值被夹住，不会摆出一百条', async () => {
  const m = await import('../core/review-anchor.js');
  const cfg = m.normalizeReviewConfig({
    candidateMaxItems: 999, candidateGistChars: 1, candidateFromHour: 99, candidateToHour: -3,
  });
  assert.equal(cfg.candidateMaxItems, 12, '上限 12 条');
  assert.equal(cfg.candidateGistChars, 8, '每条至少 8 字');
  assert.equal(cfg.candidateOnPreSleep, true, '默认按睡前那一刻摆');
  assert.equal('candidateFromHour' in cfg, false, '钟点键已废弃，不再出现');
  assert.equal(m.normalizeReviewConfig({ candidateOnPreSleep: false }).candidateOnPreSleep, false, '显式关掉要认');
  const def = m.normalizeReviewConfig({});
  assert.equal(def.candidateMaxItems, 5, '默认 5 条');
  assert.equal(def.enabled, false, '灰度纪律不变：默认关');
});

// ── [localpatch:review-cue] 会话整理 = 会话结束后（不是潜水前、不是钟点）──
test('会话结束提示：每次收尾都提示；写过/没收尾才不提示', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  // 刚收尾、这次会话还没整理 → 提示
  const cue = m.sessionCloseReviewCue({ closedAt: now - 60_000, now });
  assert.equal(cue.cue, true);
  assert.equal(cue.reason, 'session-closed');
  // [2026-12-11] 提示语不列条目：她要写感受，不是填清单
  assert.match(cue.line, /写两句/);
  assert.doesNotMatch(cue.line, /聊了什么|明白了什么|没说出口/, '不许列成任务清单');
  // 收尾之后已经整理过 → 不提示（避免同一段反复唠叨）
  assert.equal(m.sessionCloseReviewCue({ closedAt: now - 60_000, lastReviewAt: now - 30_000, now }).reason, 'already-reviewed');
  // [2026-12-19 用户纠正] 不再限频：刚提示过、今天已提示很多次，照样提示下一次收尾
  assert.equal(m.sessionCloseReviewCue({ closedAt: now - 60_000, lastCueAt: now - 60_000, cuesToday: 99, now }).reason, 'session-closed');
  // 没有收尾事件 → 不提示（这是与旧逻辑最大的区别：不再看「潜水前」）
  assert.equal(m.sessionCloseReviewCue({ closedAt: 0, now }).reason, 'no-close');
});

test('整段会话原文：按上一回收尾切、两个人都带上、不挑条目', () => {
  const p = (n) => String(n).padStart(2, '0');
  const at = new Date(2026, 11, 19, 10, 5, 30).getTime();
  const rows = [
    { time: at - 10_000, isSelf: false, ownerLabel: '土豆（ownerQQ 1）', sender: '私聊', text: '上一段的话' },
    { time: at - 5_000, isSelf: false, ownerLabel: '土豆（ownerQQ 1）', sender: '私聊', text: '土豆今天说的话' },
    { time: at - 4_000, isSelf: true, ownerLabel: '我', sender: '我', text: '我回的话' },
    { time: at - 3_000, isSelf: false, ownerLabel: '群友', sender: '阿甲', text: '群里也说话了' },
    { time: at - 2_000, isSelf: false, ownerLabel: '', sender: '阿乙', text: '   ' },
    { isSelf: false, ownerLabel: '', sender: '私聊', text: '没时间的不要' },
  ];
  const text = formatReviewTranscript(rows, { since: at - 6_000 });
  assert.ok(!text.includes('上一段的话'), '上一回收尾之前的不算这一段');
  assert.ok(!text.includes('没时间的不要'), '没有时间戳的消息分不清是哪一段');
  assert.ok(!text.includes('阿乙'), '空文本不占一行');
  assert.match(text, new RegExp(`\\[12-19 10:${p(5)}\\] 土豆：土豆今天说的话`), '主人名字去掉括号里的号');
  assert.match(text, /\[12-19 10:05\] 我：我回的话/, '她自己说的话也在');
  assert.match(text, /\[12-19 10:05\] 群友：群里也说话了/, '别人的话也原样在，不按候选挑');
  assert.equal(text.split('\n').length, 3, '这一段的 3 句全在');
});

test('整段会话原文：乱序来源合并后必须按时间排，不能一段新话后面又接昨天', () => {
  const at = new Date(2026, 11, 19, 10, 5, 30).getTime();
  const rows = [
    { time: at, isSelf: true, ownerLabel: '我', sender: '我', text: '这一段最新的话' },
    { time: at - 60_000, isSelf: false, ownerLabel: '', sender: '阿甲', text: '中间的话' },
    { time: at - 2 * 60 * 60_000, isSelf: false, ownerLabel: '', sender: '阿乙', text: '再早一点的话' },
    { time: at - 24 * 60 * 60_000, isSelf: false, ownerLabel: '', sender: '阿乙', text: '昨天的话' },
  ];
  const lines = formatReviewTranscript(rows).split('\n');
  assert.deepEqual(
    lines.map((line) => line.split('：')[1]),
    ['昨天的话', '再早一点的话', '中间的话', '这一段最新的话'],
    '输出必须从旧到新，不能按两个来源的拼接顺序',
  );
});

// ── [localpatch:memory-hooks] 记忆钩子：原文截取 + 场景层 + 滋味，密度提升 ──
test('场景标签：私聊/群/B站/桌宠/共用 各自认得', async () => {
  const m = await import('../src/review-anchor.js');
  assert.equal(m.sceneLabelOf({ platform: 'qq', conversationKey: 'private:10001' }), 'QQ私聊');
  assert.equal(m.sceneLabelOf({ platform: 'qq', conversationKey: 'group:456' }), 'QQ群');
  assert.equal(m.sceneLabelOf({ platform: 'bili' }), 'B站');
  assert.equal(m.sceneLabelOf({ platform: 'pet' }), '桌宠');
  assert.equal(m.sceneLabelOf({ platform: 'shared' }), '共用');
});

test('记忆钩子：按 W 过滤、截原文、带滋味与场景；钩子是原文不是标题', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  const records = [
    { id: 'm1', text: '他半夜还在弄我的桥接，我说别弄了他还弄', weight: 6, stage: 'long', platform: 'qq', conversationKey: 'private:10001', eValencePos: 0.9, eIntensity: 0.8, eArousal: 0.5, createdAt: new Date(now - 3600_000).toISOString() },
    { id: 'm2', text: '太轻', weight: 0.2, stage: 'staging' },
    { id: 'm3', text: '已经归档的不摆', weight: 9, stage: 'archive' },
  ];
  const hooks = m.memoryHooks(records, { now });
  assert.equal(hooks.length, 1, '太轻的、归档的都不进索引');
  assert.equal(hooks[0].source, 'record', '来源是原文，不是她写的');
  assert.ok(hooks[0].hook.length <= 32, '钩子截到 32 字内');
  assert.equal(hooks[0].scene, 'QQ私聊');
  assert.equal(hooks[0].affect.flavor, '甜');
});

test('合成行：两类来源**分两段各自抬头**，短句不进索引，受预算截断', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  const pages = [{ id: 'p1', title: '修电脑那晚', createdAt: new Date(now - 7200_000).toISOString(), memberIds: ['m1'], openCount: 2, affect: { label: '暖·甜' } }];
  const records = [
    { id: 'm1', text: '他半夜还在弄我的桥接', weight: 6, stage: 'long', platform: 'qq', conversationKey: 'private:10001', eValencePos: 0.9, eIntensity: 0.8, createdAt: new Date(now - 7200_000).toISOString() },
    { id: 'short', text: '好', weight: 5, stage: 'long', platform: 'qq' },   // 短到认不出是哪件事
  ];
  const r = m.composeAnchorLines({ pages, records, now });
  assert.equal(r.used.pages, 1);
  assert.equal(r.used.records, 1, '「好」被 minChars 挡住');
  // 两个抬头各自出现（防「以后读以为是重复两轮」——用户 2026-12-11 拍板）
  assert.ok(r.lines.includes('【我写下的印象】'), '整理稿有自己的抬头');
  assert.ok(r.lines.includes('【这几件还记得】'), '原文钩子有自己的抬头');
  const pageIdx = r.lines.indexOf('【我写下的印象】');
  const recIdx = r.lines.indexOf('【这几件还记得】');
  assert.ok(pageIdx !== recIdx && pageIdx >= 0 && recIdx >= 0);
  // [2026-12-12 用户「加」] 抬头下一行就是把 review_open 递到她手上的那句
  assert.ok(/打开/.test(r.lines[pageIdx + 1] ?? ''), '整理稿抬头下给一句用法');
  assert.equal(r.hinted, true);
  // 只有整理稿时才出；纯原文组里不该冒出这句
  const onlyRecords = m.composeAnchorLines({ pages: [], records, now });
  assert.equal(onlyRecords.hinted, false);
  assert.ok(!onlyRecords.lines.some((l) => /打开/.test(l)), '没有整理稿就不提');
  // 抬头下的行各自带来源标记
  assert.ok(r.lines.some((l) => l.includes('我写的')), '整理稿标「我写的」');
  assert.ok(!r.lines.some((l) => l.includes('原文')), '不再贴「原文」标签（用户 2026-12-12）');
  assert.ok(r.lines.some((l) => l.includes('QQ私聊')), '带场景层');
  // 预算收紧：只放得下一条
  const tight = m.composeAnchorLines({ pages, records, now, maxChars: 120 });
  assert.ok(tight.chars <= 120);
  assert.ok(tight.lines.length >= 1);
});

test('钩子上限 16：原文最多 16 行，整理稿不占上限', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  const mk = (n) => Array.from({ length: n }, (_, i) => ({
    id: `m${i}`, text: `第${i}件事那天他半夜还在弄桥接没停手`, weight: 3, stage: 'long',
    platform: 'qq', conversationKey: 'private:1', createdAt: new Date(now - (i + 1) * 3600_000).toISOString(),
  }));
  const r = m.composeAnchorLines({ pages: [], records: mk(40), now, maxChars: 4000 });
  assert.equal(r.used.records, 16, '原文钩子封顶 16');
  // 密度观测：16 条不报太多
  const d = m.anchorDensityDigest(r);
  assert.equal(d.over, false);
  assert.match(d.line, /records=16/);
});

test('滋味口径一致：负面高唤醒=辣，负面低唤醒=苦', async () => {
  const m = await import('../src/review-anchor.js');
  const base = { weight: 3, stage: 'long', eValenceNeg: 0.8, eIntensity: 0.9, platform: 'qq' };
  const spicy = m.recordAffect({ ...base, eArousal: 0.9, createdAt: new Date(T0).toISOString() }, { now: T0 });
  const bitter = m.recordAffect({ ...base, eArousal: 0.2, createdAt: new Date(T0).toISOString() }, { now: T0 });
  assert.equal(spicy.flavor, '辣');
  assert.equal(bitter.flavor, '苦');
  assert.match(spicy.label, /冷·辣/);
});

// ── [2026-12-12 真机] 16 条原文挤不掉 1 篇整理稿 ──
test('整理稿留一格：满 16 条原文时【我写下的印象】仍在，且抬头下带用法那句', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  const records = Array.from({ length: 24 }, (_, i) => ({
    id: `m${i}`, text: `第${i}件事那天他半夜还在弄桥接没停手`, weight: 6, stage: 'long',
    platform: 'qq', conversationKey: 'private:1', createdAt: new Date(now - i * 3600_000).toISOString(),
  }));
  const pages = [{ id: 'p1', title: '修电脑那晚', at: now - 86_400_000, body: '那天我没睡', openCount: 0 }];
  const r = m.composeAnchorLines({ pages, records, now, maxChars: 4000 });
  assert.equal(r.used.pages, 1, '整理稿必须留一格（不再被 16 条原文挤掉）');
  assert.ok(r.lines.includes('【我写下的印象】'));
  assert.ok(/打开/.test(r.lines[r.lines.indexOf('【我写下的印象】') + 1] ?? ''), '抬头下一行就是用法');
  assert.equal(r.used.records, 15, '给整理稿让出的那一格从原文里扣（16→15）');
});


// ── [localpatch:anchor-density] 密度观测：回答「40 条是不是太多」──
test('密度观测：正常量级不报；太少/太多/超字数各自触发', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  const mk = (n) => Array.from({ length: n }, (_, i) => ({
    id: `m${i}`, text: `第${i}件事那天他半夜还在弄桥接没停手`, weight: 3, stage: 'long',
    platform: 'qq', conversationKey: 'private:1', createdAt: new Date(now - i * 3600_000).toISOString(),
  }));
  // 2026-12-11 校准后：原文钩子封顶 16（≥8 字的才有资格）
  const ok = m.composeAnchorLines({ pages: [], records: mk(31), now, maxChars: 4000 });
  const d = m.anchorDensityDigest(ok);
  assert.equal(d.over, false, '16 条不该报太多');
  assert.match(d.line, /records=16/);
  assert.equal(ok.used.records, 16, '超过 16 的被 maxHooks 截断');
  // 太少：密度不足
  const few = m.composeAnchorLines({ pages: [], records: mk(1), now });
  assert.ok(m.anchorDensityDigest(few).violations.some((v) => v.includes('密度不足')));
  // 超上限：太多（只判 records；整理稿不占上限）
  const many = { lines: Array(60).fill('· x'), chars: 300, used: { pages: 4, records: 60 }, omitted: 0 };
  assert.ok(m.anchorDensityDigest(many).violations.some((v) => v.includes('一墙标题')));
  // 预算挤掉的条数可观测
  const tight = m.composeAnchorLines({ pages: [], records: mk(60), now, maxChars: 400 });
  const dt = m.anchorDensityDigest(tight);
  assert.match(dt.line, /omitted=\d+/);
  assert.ok(tight.omitted > 0, '被挤掉的要计数');
});


// ── [localpatch:full-time] 钩子时间统一为完整本地时间（2026-12-11 用户拍板）──
test('stampOf：完整时间 2026-12-01 18:00（本地时区，不是 UTC 月日）', async () => {
  const m = await import('../src/review-anchor.js');
  // 本地 18:00 的事，UTC 是 10:00——旧 slice(5,10) 会把凌晨的事标成前一天
  const ts = Date.parse('2026-12-01T18:00:00');   // 按本机时区解析
  const stamped = m.stampOf(ts);
  assert.match(stamped, /^2026-12-01 18:00$/, '完整日期+时刻');
  assert.equal(m.stampOf(0), '', '没有时间就空串');
  // 钩子行里的时间也应是完整格式
  const now = Date.now();
  const r = m.composeAnchorLines({
    pages: [], records: [{ id: 'm1', text: '他半夜还在弄我的桥接没停手', weight: 6, stage: 'long', platform: 'qq', conversationKey: 'private:1', createdAt: new Date(now).toISOString() }],
    now,
  });
  assert.match(r.lines[1] ?? r.lines[0], /\d{4}-\d{2}-\d{2} \d{2}:\d{2} /, '行内时间是完整格式');
});

// ── [localpatch:person-key] 认人是最重要的钥匙：TA 的事先浮现 ──
test('认人钥匙：与眼前这个人相关的记忆第一梯队；不传 person 照旧按 W', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  const mk = (i, w, sender, key) => ({
    id: `m${i}`, text: `第${i}件事他半夜还在弄桥接没停手啊`, weight: w, stage: 'long',
    platform: 'qq', conversationKey: key, senderId: sender,
    createdAt: new Date(now - i * 3600_000).toISOString(),
  });
  const person = { senderId: '10001', conversationKey: 'private:10001' };
  const records = [
    mk(1, 2, '10001', 'private:10001'),   // 他的事，W 低
    mk(2, 9, '20002', 'group:456'),        // 别人的事，W 高
    mk(3, 9, '20003', 'group:456'),
  ];
  assert.equal(m.involvesPerson(records[0], person), true, 'TA 说的/当前会话的都算');
  assert.equal(m.involvesPerson(records[1], person), false);
  // 认人：他的事排第一（第一梯队）
  const hooked = m.memoryHooks(records, { now, person });
  assert.equal(hooked[0].id, 'm1');
  assert.equal(hooked[0].personHit, true);
  // 合并层不被冲掉（实测教训：这里漏过一次）
  const lines = m.composeAnchorLines({ pages: [], records, now, maxChars: 600, person });
  assert.match(lines.lines[1], /第1件事/, 'TA 的事在合成行里也排最前');
  // 不传 person：照旧全按 W（群聊/未知对象不受影响）
  const plain = m.composeAnchorLines({ pages: [], records, now, maxChars: 600 });
  assert.doesNotMatch(plain.lines[1], /第1件事/, '不认人时按 W 排，他的低 W 事沉底');
});

// ── [localpatch:hooks-privacy] 私密筛选 + 主人例外（2026-12-11 用户拍板）──
test('私密不是硬筛：群聊里她知道全部，私事单独一组 + 不主动提；他要问可以说', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  const mk = (i, key, sender) => ({
    id: `m${i}`, text: `第${i}件事他半夜还在弄桥接没停手啊`, weight: 6, stage: 'long',
    platform: 'qq', conversationKey: key, senderId: sender,
    createdAt: new Date(now - i * 3600_000).toISOString(),
  });
  const records = [
    mk(1, 'group:456', '20002'),        // 群里的事
    mk(2, 'private:10001', '10001'),    // 与主人的私聊（例外：主人身份全局公开）
    mk(3, 'private:30003', '30003'),    // 与别人的私聊
  ];
  // 公开场合：三条**都在**（不是筛掉）——她要「知道但不说」
  const pub = m.composeAnchorLines({ pages: [], records, now, maxChars: 900, privacy: 'public', ownerId: '10001' });
  assert.equal(pub.used.records, 3, '不用 filter 模式时全部可见（硬筛会让她在群里「真忘」）');
  assert.equal(pub.privateCount, 1, '与他人的私聊被标记为私底下的事');
  // 私密项单独成组 + 规则句
  assert.ok(pub.lines.includes('【这些是私底下的事】（我都记得。群聊里不主动提，别人问起来也不说；他要问，可以说。）'), '有规则句');
  const privIdx = pub.lines.findIndex((l) => l.startsWith('【这些是私底下的事】'));
  assert.ok(privIdx > 0, '私密组在正常内容之后');
  assert.ok(pub.lines.slice(privIdx).some((l) => l.includes('第3件事')), '私事在私密组里');
  // 主人要求时例外：并入正常组、不加规则句
  const allowed = m.composeAnchorLines({ pages: [], records, now, maxChars: 900, privacy: 'public', ownerId: '10001', allowPrivateMention: true });
  assert.equal(allowed.privateCount, 0, '例外：不标记');
  assert.ok(!allowed.lines.some((l) => l.startsWith('【这些是私底下的事】')), '例外时不加规则句');
  // filter 模式（真敏感时显式开）：硬筛
  const filtered = m.memoryHooks(records, { now, privacy: 'public', ownerId: '10001', privacyMode: 'filter' });
  assert.ok(!filtered.some((h) => h.id === 'm3'), 'filter 模式下与他人的私聊不出现');
  // 私聊：不标记
  const priv = m.composeAnchorLines({ pages: [], records, now, maxChars: 900 });
  assert.equal(priv.privateCount, 0, '私聊里什么都不用标');
});

// ── [localpatch:anchor-reply] 锚点里是「原记忆 + 她当时接的那句」（2026-12-12 用户拍板）──
test('锚点行：带她说的话（→ 我：…）；没有就不带；不再贴「原文」标签', async () => {
  const m = await import('../src/review-anchor.js');
  const now = T0;
  const at = new Date(now - 3600_000).toISOString();
  const records = [
    { id: 'a', text: '土豆说他今天不想上班，想在家躺着', botReply: '那就躺着，我陪你', weight: 6, stage: 'long', platform: 'qq', conversationKey: 'private:10001', createdAt: at },
    { id: 'b', text: '他把桥接切成自己的事了，谁也别管', weight: 6, stage: 'long', platform: 'qq', conversationKey: 'private:10001', createdAt: at },
  ];
  const hooks = m.memoryHooks(records, { now });
  const withReply = hooks.find((h) => h.id === 'a');
  const noReply = hooks.find((h) => h.id === 'b');
  assert.equal(withReply.reply, '那就躺着，我陪你', '钩子带出她当时说的话');
  assert.equal(noReply.reply, '', '没有她那句时是空串');
  const r = m.composeAnchorLines({ pages: [], records, now });
  const lineA = r.lines.find((l) => l.includes('不想上班'));
  const lineB = r.lines.find((l) => l.includes('桥接切成'));
  assert.ok(lineA.includes('→ 我：那就躺着，我陪你'), '同一行里接着写她那句');
  assert.ok(!lineB.includes('→ 我：'), '她那句缺席时不硬造');
  assert.ok(!r.lines.some((l) => l.includes('原文')), '不贴「原文」标签');
  assert.ok(lineA.length <= 32 + 16 + 24, `一行不会长到读不下去（${lineA.length}）`);
  // 预算：她那句算进 chars（否则会悄悄超 1200）
  assert.ok(r.chars >= lineA.length + lineB.length, '两行都计进字数');
});

test('原文参考：保留在页下；打开时正文在前、原文在后，一起分页', () => {
  const sourceText = '[12-19 09:41] 土豆：等下班了，现在这边没啥吃的了';
  const norm = normalizeReviewPage({ id: 'p-src', title: '扯平那晚', body: '写完心里轻一点。', sourceText });
  assert.equal(norm.ok, true);
  assert.equal(norm.page.sourceText, sourceText);
  const pages = [norm.page];
  const all = expandReviewAnchor({ pages, id: 'p-src', config: { enabled: true } });
  assert.equal(all.ok, true);
  assert.equal(all.hasSource, true);
  assert.equal(all.sourceChars, sourceText.length);
  assert.ok(all.text.startsWith('写完心里轻一点。'), '正文在前');
  assert.ok(all.text.endsWith(`【原文参考】\n${sourceText}`), '原文跟在正文下面');
  assert.equal(all.totalChars, all.text.length);
  // 分页跨过正文和原文的拼接处：一段段续读能读回完整内容
  const p1 = expandReviewAnchor({ pages, id: 'p-src', limit: 20, config: { enabled: true } });
  assert.equal(p1.text.length, 20);
  let cursor = p1.nextOffset;
  let acc = p1.text;
  while (cursor > 0) {
    const nx = expandReviewAnchor({ pages, id: 'p-src', offset: cursor, limit: 20, config: { enabled: true } });
    acc += nx.text;
    cursor = nx.nextOffset;
  }
  assert.equal(acc, all.text);
  // 没有原文参考的旧页：行为不变
  const old = expandReviewAnchor({ pages: [{ id: 'p-old', title: '旧页', body: '只有正文' }], id: 'p-old', config: { enabled: true } });
  assert.equal(old.text, '只有正文');
  assert.equal(old.hasSource, false);
  assert.equal(old.sourceChars, 0);
});
