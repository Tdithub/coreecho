// test-segment-curve.mjs — 段级记忆曲线（P0-b 搬进仓库的 src/segment-curve.js）。
//
// 守的是「曲线怎么算、档位怎么乘进去、落地时备份/归档/写回谁先谁后」：
// 冷记忆对数插值、命中锚点、从最外围剥、immutable 豁免、一年过期、容量保护、
// 以及 writeClarity 默认关（保持仓库外那份"只算不写"的历史行为）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import {
  DAY_MS,
  MIN_MS,
  SEGMENT_CURVE_BACKUP_TAG,
  SEGMENT_CURVE_VERSION,
  SEG_SOFT_WINDOW_MS,
  SEG_WINDOW_MS,
  YEAR_MS,
  applyClarityPlan,
  buildSegments,
  clarityOf,
  coldRetention,
  formatSegmentCurveReport,
  planClarity,
  reviewedRetention,
  runSegmentCurve,
  tsOf,
} from '../src/segment-curve.js';
import { DEFAULT_CURVE, normalizeCurve } from '../src/memory-card.js';

const temps = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seg-curve-test-'));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 不管 */ }
  }
});

const NOW = Date.parse('2026-11-18T12:00:00+08:00');
const CURVE = normalizeCurve(DEFAULT_CURVE);

/** 造一条记忆；默认 30 天前、importance 60、没人档案。 */
function rec(extra = {}) {
  return {
    id: 'mem_x',
    source: 'qq',
    platform: 'qq',
    scope: 'qq',
    text: '一条测试记忆',
    importance: 60,
    recallCount: 0,
    reviewStage: 0,
    clarity: 'clear',
    createdAt: new Date(NOW - 30 * DAY_MS).toISOString(),
    lastSeenAt: new Date(NOW - 30 * DAY_MS).toISOString(),
    conversationKey: 'private:2021116102',
    senderId: '2021116102',
    ...extra,
  };
}

/** 在临时字符目录里搭好 memory/memory-card.json 与 relations.json，返回 {dir, memoryDir, cardPath}。 */
function makeCharDir({ records, relations = null, capacityMax = 600 } = {}) {
  const charDir = tempDir();
  const memoryDir = path.join(charDir, 'memory');
  fs.mkdirSync(memoryDir, { recursive: true });
  if (relations) {
    fs.writeFileSync(path.join(charDir, 'relations.json'), JSON.stringify(relations, null, 2), 'utf8');
  }
  const card = {
    version: 3,
    meta: { inboxSeen: [] },
    stats: { ingested: 0, forgotten: 0, decayed: 0, compacted: 0, lastDecayAt: null, lastCompactionAt: null },
    alerts: { level: 0, at: null, acknowledgedLevel: 0 },
    records,
    lastMaintenanceAt: new Date(NOW - DAY_MS).toISOString(),
    updatedAt: new Date(NOW - DAY_MS).toISOString(),
  };
  const cardPath = path.join(memoryDir, 'memory-card.json');
  fs.writeFileSync(cardPath, JSON.stringify(card, null, 2), 'utf8');
  return { charDir, memoryDir, cardPath };
}

const RELATIONS = {
  version: 1,
  people: {
    2021116102: { uin: '2021116102', name: '土豆', tier: 4, points: 40 },
    999: { uin: '999', name: '路人', tier: 0, points: 0 },
  },
  groups: {},
};

test('模块契约：版本、窗口常量、曲线默认值', () => {
  assert.equal(SEGMENT_CURVE_VERSION, 1);
  assert.equal(SEG_WINDOW_MS, 6 * 60 * 1000);
  assert.equal(SEG_SOFT_WINDOW_MS, 30 * 60 * 1000);
  assert.equal(DAY_MS, 24 * 60 * 60 * 1000);
  assert.equal(YEAR_MS, 365 * DAY_MS);
  assert.equal(SEGMENT_CURVE_BACKUP_TAG, '.bak-segcurve-');
  assert.equal(CURVE.clarityVivid, 0.75);
  assert.equal(CURVE.fadeArchiveBelow, 0.05);
});

test('tsOf：createdAt 当出生时间；at 字段兜底；坏值返回 0', () => {
  const t = new Date(NOW).toISOString();
  assert.equal(tsOf({ createdAt: t }), NOW);
  assert.equal(tsOf({ at: t }), NOW);
  assert.equal(tsOf({ createdAt: '不是时间' }), 0);
  assert.equal(tsOf(null), 0);
});

test('coldRetention：锚点精确命中 + 对数插值 + 越界沿用最后值', () => {
  assert.equal(coldRetention(0, CURVE), 1);
  assert.equal(coldRetention(10 * MIN_MS, CURVE), 0.98);
  assert.equal(coldRetention(1440 * MIN_MS, CURVE), 0.8);
  assert.equal(coldRetention(10080 * MIN_MS, CURVE), 0.5);
  assert.equal(coldRetention(43200 * MIN_MS, CURVE), 0.25);
  assert.equal(coldRetention(259200 * MIN_MS, CURVE), 0.2);
  assert.equal(coldRetention(525600 * MIN_MS, CURVE), 0.15, '1 年锚点');
  assert.equal(coldRetention(10 * 525600 * MIN_MS, CURVE), 0.15, '超过最后一档沿用 0.15');
  // 5 分钟在 0 与 10 分钟之间：log 插值，必须严格在 (0.98, 1) 之间且单调
  const mid = coldRetention(5 * MIN_MS, CURVE);
  assert.ok(mid > 0.98 && mid < 1, `5 分钟维持率 ${mid} 应在 0.98~1 之间`);
  const later = coldRetention(8 * MIN_MS, CURVE);
  assert.ok(later < mid, '时间越长维持率越低');
  assert.ok(coldRetention(-100, CURVE) === 1, '负时间夹成 0');
});

test('reviewedRetention：10 分钟内线性 + 锚点线性插值 + 每年 ×yearDecay + 封底', () => {
  assert.equal(reviewedRetention(0, CURVE), 1);
  assert.ok(Math.abs(reviewedRetention(5 * MIN_MS, CURVE) - 0.99) < 1e-9, '5 分钟 = 1 - 0.02×0.5');
  assert.ok(Math.abs(reviewedRetention(10 * MIN_MS, CURVE) - 0.98) < 1e-9);
  assert.equal(reviewedRetention(1440 * MIN_MS, CURVE), 0.784, '1 天锚点');
  assert.equal(reviewedRetention(259200 * MIN_MS, CURVE), 0.3352, '6 个月锚点');
  const oneYear = reviewedRetention(YEAR_MS, CURVE);
  assert.ok(Math.abs(oneYear - 0.3352 * 0.6) < 1e-9, `1 年 = 6 个月锚点 ×0.6，实际 ${oneYear}`);
  const twentyYears = reviewedRetention(20 * YEAR_MS, CURVE);
  assert.ok(Math.abs(twentyYears - 0.3352 * 0.6 ** 20) < 1e-9, '20 年 = 0.3352×0.6^20（锚点用 of 恰好压住）');
  // 单调不增
  let prev = Infinity;
  for (const t of [0, 5 * MIN_MS, 10 * MIN_MS, DAY_MS, 7 * DAY_MS, 30 * DAY_MS, 180 * DAY_MS, YEAR_MS, 5 * YEAR_MS, 20 * YEAR_MS]) {
    const v = reviewedRetention(t, CURVE);
    assert.ok(v <= prev + 1e-12, `t=${t} 时维持率 ${v} 不应比上一跳更高`);
    prev = v;
  }
});

test('clarityOf：四个阈值分界', () => {
  assert.equal(clarityOf(0.9, CURVE), 'vivid');
  assert.equal(clarityOf(0.75, CURVE), 'vivid', '等于阈值也算 vivid');
  assert.equal(clarityOf(0.6, CURVE), 'clear');
  assert.equal(clarityOf(0.3, CURVE), 'fuzzy');
  assert.equal(clarityOf(0.05, CURVE), 'trace');
  assert.equal(clarityOf(0.01, CURVE), 'trace');
});

test('buildSegments：6 分钟窗口、同说话人 30 分钟软窗口、跨会话必拆、乱序输入有序化', () => {
  const t = (offsetMin) => new Date(NOW + offsetMin * MIN_MS).toISOString();
  const base = { platform: 'qq', conversationKey: 'group:1', speaker: 'A' };
  const one = buildSegments([
    rec({ ...base, id: 'r1', createdAt: t(0) }),
    rec({ ...base, id: 'r2', createdAt: t(3) }),         // 3 分钟 → 同一段
    rec({ ...base, id: 'r3', createdAt: t(40) }),        // 40 分钟 → 新段
  ]);
  assert.equal(one.length, 2, '40 分钟间隔拆成 2 段');
  assert.deepEqual(one[0].members.map((r) => r.id), ['r1', 'r2']);
  assert.deepEqual(one[1].members.map((r) => r.id), ['r3']);

  const soft = buildSegments([
    rec({ platform: 'qq', conversationKey: 'group:1', speaker: 'A', id: 's1', createdAt: t(0) }),
    rec({ platform: 'qq', conversationKey: 'group:1', speaker: 'A', id: 's2', createdAt: t(20) }),  // 20 分钟同人 → 软窗口并段
    rec({ platform: 'qq', conversationKey: 'group:1', speaker: 'B', id: 's3', createdAt: t(40) }),  // 换人 → 拆
  ]);
  assert.equal(soft.length, 2, '同人 20 分钟并段、换人拆段');
  assert.deepEqual(soft[0].members.map((r) => r.id), ['s1', 's2']);

  const cross = buildSegments([
    rec({ platform: 'qq', conversationKey: 'group:1', id: 'c1', createdAt: t(0) }),
    rec({ platform: 'bili', conversationKey: '', id: 'c2', createdAt: t(2) }),   // 平台不同
  ]);
  assert.equal(cross.length, 2, '平台不同必拆');

  const unsorted = buildSegments([
    rec({ id: 'u2', createdAt: t(10) }),
    rec({ id: 'u1', createdAt: t(0) }),
  ]);
  assert.deepEqual(unsorted[0].members.map((r) => r.id), ['u1', 'u2'], '乱序输入按时间排序');
});

test('planClarity：按人分档系数乘进维持率（陌生更快忘、自己人更慢）', () => {
  const d0 = rec({ id: 'tier0', personTier: 0, createdAt: new Date(NOW - 30 * DAY_MS).toISOString() });
  const d4 = rec({ id: 'tier4', personTier: 4, createdAt: new Date(NOW - 30 * DAY_MS).toISOString() });
  const unknown = rec({ id: 'unk', personTier: null, createdAt: new Date(NOW - 30 * DAY_MS).toISOString() });
  const plan = planClarity({ records: [d0, d4, unknown], curve: CURVE, personDecay: {}, now: NOW });
  const byId = Object.fromEntries(plan.changes.map((c) => [c.id, c]));
  assert.ok(byId.tier0, '陌生 30 天没巩固应该降档');
  assert.equal(byId.tier0.coef, 0.7);
  assert.equal(byId.tier4.coef, 1.5);
  assert.equal(byId.unk.coef, 1);
  const rank = { forgotten: 0, trace: 1, fuzzy: 2, clear: 3, vivid: 4 };
  assert.ok(rank[byId.tier0.to] <= rank[byId.unk.to], '陌生最多与查不到平级，不可能更慢');
  assert.ok(rank[byId.tier4.to] >= rank[byId.unk.to], '自己人不比查不到更快忘');
  assert.equal(plan.tierCounts[0], 1);
  assert.equal(plan.tierCounts[4], 1);
  assert.equal(plan.tierCounts.unknown, 1);
  assert.ok(plan.coefCounts['0.70'] >= 1 && plan.coefCounts['1.50'] >= 1, '系数分布要能看见 0.70 与 1.50');
});

test('planClarity：immutable（pinned / importance≥85）任何档位都不降；关掉分档 = 系数全 1', () => {
  const pinned = rec({ id: 'p', pinned: true, personTier: 0, importance: 10, createdAt: new Date(NOW - 400 * DAY_MS).toISOString() });
  const high = rec({ id: 'h', personTier: 0, importance: 90, createdAt: new Date(NOW - 400 * DAY_MS).toISOString() });
  const plan = planClarity({ records: [pinned, high], curve: CURVE, personDecay: {}, now: NOW });
  const pinChange = plan.changes.find((c) => c.id === 'p');
  const highChange = plan.changes.find((c) => c.id === 'h');
  assert.equal(plan.forgotten.length, 0, 'immutable 永远不能因年龄/容量被清掉');
  const rank = { forgotten: 0, trace: 1, fuzzy: 2, clear: 3, vivid: 4 };
  for (const c of [pinChange, highChange]) {
    assert.equal(c.coef, 1, 'immutable 不吃分档系数');
    assert.equal(c.reason, 'curve');
    assert.ok(rank[c.to] >= rank[c.from], `immutable 只能往上顶，不能降：${c.from}→${c.to}`);
    assert.equal(c.to, 'vivid', 'rate=1 → clarityOf(1)=vivid');
  }
  const off = planClarity({ records: [rec({ id: 'x', personTier: 0 })], curve: CURVE, personDecay: { enabled: false }, now: NOW });
  assert.equal(off.changes[0]?.coef, 1, '关掉分档时陌生也只按 1 算');
});

test('planClarity：今天/昨天的段不削边；一年没命中过直接过期；低于 fadeArchiveBelow 归档', () => {
  const fresh = rec({ id: 'fresh', personTier: 0, importance: 20, createdAt: new Date(NOW - 2 * 3600 * 1000).toISOString() });
  const expired = rec({ id: 'old', personTier: 0, importance: 30, createdAt: new Date(NOW - 366 * DAY_MS).toISOString() });
  const faded = rec({ id: 'faded', personTier: 0, importance: 20, createdAt: new Date(NOW - 400 * DAY_MS).toISOString() });
  const plan = planClarity({ records: [fresh, expired, faded], curve: CURVE, personDecay: {}, now: NOW });
  const byId = Object.fromEntries(plan.changes.map((c) => [c.id, c]));
  assert.ok(!byId.fresh, '今天聊的（fresh-no-peel）不该降，哪怕 tier0');
  assert.equal(byId.old?.to, 'forgotten');
  assert.equal(byId.old?.reason, 'expired');
  assert.equal(byId.faded?.to, 'forgotten');
  // expired 先判：400 天且从没命中 → 记 expired 而不是 faded（faithful 到仓库外那份）
  assert.equal(byId.faded?.reason, 'expired');
  assert.equal(plan.forgotten.length, 2);
});

test('planClarity：命中过的老记录不按年龄误杀（hitAt 存在就只走曲线）', () => {
  const reviewed = rec({
    id: 'reviewed', personTier: 0, importance: 30,
    createdAt: new Date(NOW - 400 * DAY_MS).toISOString(),
    reviewStage: 2, lastReviewedAt: new Date(NOW - 10 * DAY_MS).toISOString(),
  });
  const plan = planClarity({ records: [reviewed], curve: CURVE, personDecay: {}, now: NOW });
  assert.ok(!plan.changes.some((c) => c.id === 'reviewed' && c.to === 'forgotten'), '命中过的老记录不能因年龄被淘汰');
});

test('curve.peelFloor 软化段内剥边（默认 0.5，抬高后最外层不掉那么狠）', () => {
  // 20 条同一段（同 platform/conversationKey、间隔 1 分钟），让最外层剥到硬底线。
  const records = Array.from({ length: 20 }, (_, i) => rec({
    id: `m${i}`,
    importance: 30,
    personTier: null,
    createdAt: new Date(NOW - 30 * DAY_MS + i * MIN_MS).toISOString(),
  }));
  const minPeel = (plan) => Math.min(...plan.changes.map((c) => c.peel));
  const floor028 = planClarity({ records, curve: normalizeCurve({ ...DEFAULT_CURVE, peelFloor: 0.28 }), personDecay: {}, now: NOW });
  const floor07 = planClarity({ records, curve: normalizeCurve({ ...DEFAULT_CURVE, peelFloor: 0.7 }), personDecay: {}, now: NOW });
  assert.equal(minPeel(floor028), 0.28, '显式 0.28 = 历史 1 - 0.72，行为不变');
  assert.equal(minPeel(floor07), 0.7, 'peelFloor=0.7 时最外层也只剥到 0.7');
  // 底线抬高后，最外层的维持率更高 → 掉得更浅。
  const outer028 = floor028.changes.find((c) => c.id === 'm19');
  const outer07 = floor07.changes.find((c) => c.id === 'm19');
  assert.ok(outer07.rate > outer028.rate, 'peelFloor 抬高 → 维持率变高');
  // 越界/坏值回落默认（与 normalizeCurve 其它参数同一口径；默认已定 0.5）。
  assert.equal(normalizeCurve({ peelFloor: 5 }).peelFloor, 0.5, 'peelFloor>1 回落默认 0.5');
  assert.equal(normalizeCurve({ peelFloor: -1 }).peelFloor, 0.5, 'peelFloor<0 回落默认 0.5');
  assert.equal(normalizeCurve({ peelFloor: 0.6 }).peelFloor, 0.6, '合法值原样保留');
  assert.equal(normalizeCurve({}).peelFloor, 0.5, '不传时用新默认 0.5');
});

test('planClarity：时间戳坏掉/缺失的记录不许被当成年迈清掉', () => {
  const noTime = rec({ id: 'notime', personTier: 0, importance: 30 });
  delete noTime.createdAt;
  const badTime = rec({ id: 'badtime', personTier: 0, importance: 30, createdAt: '不是时间' });
  const plan = planClarity({ records: [noTime, badTime], curve: CURVE, personDecay: {}, now: NOW });
  assert.ok(!plan.forgotten.some((f) => f.id === 'notime'), '缺 createdAt 不能判成过期');
  assert.ok(!plan.forgotten.some((f) => f.id === 'badtime'), '坏 createdAt 不能判成过期');
  const byId = Object.fromEntries(plan.changes.map((c) => [c.id, c]));
  assert.notEqual(byId.notime?.reason, 'expired');
  assert.notEqual(byId.badtime?.reason, 'expired');
});

test('applyClarityPlan：writeClarity=false 只做容量淘汰，清晰度一行不动；备份总会建', () => {
  const records = [];
  for (let i = 0; i < 12; i += 1) {
    records.push(rec({ id: `r${i}`, personTier: 0, importance: 10 + i, clarity: 'trace', createdAt: new Date(NOW - 100 * DAY_MS).toISOString() }));
  }
  const { memoryDir, cardPath } = makeCharDir({ records });
  const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
  const plan = planClarity({ records: card.records, curve: CURVE, personDecay: {}, now: NOW });
  const out = applyClarityPlan({ card, cardPath, plan, now: NOW, writeClarity: false, fullPath: path.join(memoryDir, 'memory-card-full.jsonl') });
  assert.equal(out.writeClarity, false);
  assert.ok(out.backup.includes(SEGMENT_CURVE_BACKUP_TAG), `备份文件要带 tag：${out.backup}`);
  assert.ok(fs.existsSync(out.backup));
  assert.equal(out.written, 0, '写回关着就一行清晰度都不改');
  assert.equal(fs.readFileSync(cardPath, 'utf8').includes('curveWritten'), true, '统计字段总是落盘（可观测）');
  assert.equal(JSON.parse(fs.readFileSync(cardPath, 'utf8')).stats.curveWritten, 0);
});

test('applyClarityPlan：writeClarity=true 真写回、forgotten 先进全量卡再从卡里移除、容量保护豁免 pinned', () => {
  const records = [];
  for (let i = 0; i < 10; i += 1) {
    records.push(rec({ id: `r${i}`, personTier: 0, importance: 5 + i, clarity: 'fuzzy', createdAt: new Date(NOW - 400 * DAY_MS).toISOString() }));
  }
  records.push(rec({ id: 'big', personTier: 0, importance: 90, clarity: 'vivid', createdAt: new Date(NOW - 300 * DAY_MS).toISOString() }));
  records.push(rec({ id: 'pin', pinned: true, importance: 1, clarity: 'vivid', createdAt: new Date(NOW - 300 * DAY_MS).toISOString() }));
  const { memoryDir, cardPath } = makeCharDir({ records, capacityMax: 5 });
  const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
  const plan = planClarity({ records: card.records, curve: CURVE, personDecay: {}, now: NOW });
  const out = applyClarityPlan({ card, cardPath, plan, now: NOW, writeClarity: true, fullPath: path.join(memoryDir, 'memory-card-full.jsonl') });
  assert.ok(out.written > 0, '写回开启时应该有记录降档');
  const saved = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
  assert.equal(saved.stats.curveWritten, out.written);
  // 全量卡里能读到归档行，且都带 archiveReason=curve-forgotten
  const fullPath = path.join(memoryDir, 'memory-card-full.jsonl');
  assert.ok(fs.existsSync(fullPath));
  const lines = fs.readFileSync(fullPath, 'utf8').trim().split('\n').filter(Boolean);
  for (const line of lines) {
    const row = JSON.parse(line);
    assert.equal(row.archiveReason, 'curve-forgotten');
    assert.ok(row.archivedAt, '归档要盖时间戳');
    assert.equal(row.clarity, 'forgotten');
  }
  assert.equal(out.archived, lines.length, '归档条数与记录数对应');
  // 卡里不再有 forgotten，且 pinned / >=85 都还在
  assert.ok(!saved.records.some((r) => r.clarity === 'forgotten'));
  assert.ok(saved.records.some((r) => r.id === 'pin'), 'pinned 不能因容量保护被淘汰');
  assert.ok(saved.records.some((r) => r.id === 'big'), 'importance>=85 不能因容量保护被淘汰');
  assert.ok(out.backup && fs.existsSync(out.backup));
});

test('applyClarityPlan：打开写回时容量淘汰不被写回覆盖（淘汰在前会把刚标 forgotten 的那条又刷回去）', () => {
  // 现场症状：报告写「容量淘汰 1 条 · 归档 0 条」，条数一条没少。
  // 根因：仓库外那份历史代码是「先淘汰、后写回」，写回按 plan 把 clarity 又刷成计划档位。
  // 101 条压 1 条：其中 weak(3) 会被曲线**上抬**，other(9) 保持 fuzzy。
  // 旧顺序（先淘汰后写回）里受害者是最弱的 weak → 写回又把它刷成 clear → 归档 0、条数不变；
  // 新顺序先写回，weak 变成 clear 后不再算「最弱」，受害者落到 other 身上，淘汰才真的发生。
  const records = [
    rec({ id: 'weak', personTier: 0, importance: 3, clarity: 'fuzzy', createdAt: new Date(NOW - 30 * DAY_MS).toISOString() }),
    rec({ id: 'other', personTier: 0, importance: 9, clarity: 'fuzzy', createdAt: new Date(NOW - 30 * DAY_MS).toISOString() }),
  ];
  for (let i = 0; i < 99; i += 1) {
    records.push(rec({ id: `keep${i}`, personTier: 4, importance: 50, clarity: 'vivid', createdAt: new Date(NOW - 2 * DAY_MS).toISOString() }));
  }
  const { memoryDir, cardPath } = makeCharDir({ records });
  const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
  // capacityMax 归一化下限是 100，所以用 101 条压 1 条
  const small = normalizeCurve({ ...CURVE, capacityMax: 100 });
  assert.equal(small.capacityMax, 100);
  // 手动给一份「把 weak 往上抬」的计划：这正是以前会覆盖掉淘汰的那类改动
  const plan = { curve: small, changes: [{ id: 'weak', from: 'fuzzy', to: 'clear', reason: 'curve' }] };
  const fullPath = path.join(memoryDir, 'memory-card-full.jsonl');
  const out = applyClarityPlan({ card, cardPath, plan, now: NOW, writeClarity: true, fullPath });

  assert.equal(out.capacityEvicted, 1, '超过容量上限要淘汰 1 条');
  assert.equal(out.archived, 1, '淘汰的那条必须真进全量卡（归档数与淘汰数对得上）');
  const saved = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
  assert.equal(saved.records.length, 100, '淘汰后条数要真的少一条');
  assert.ok(!saved.records.some((r) => r.id === 'other'), '被淘汰的记录不能还留在卡里');
  assert.ok(saved.records.some((r) => r.id === 'weak' && r.clarity === 'clear'), '被上抬的那条按计划写回为 clear');
  assert.equal(out.written, 1, '写回照常发生，与淘汰不是二选一');
  const archived = fs.readFileSync(fullPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(archived.length, 1);
  assert.equal(archived[0].id, 'other', '受害者是写回后仍然模糊的那条');
  assert.equal(archived[0].clarity, 'forgotten');
  assert.equal(archived[0].archiveReason, 'curve-forgotten');
  assert.equal(saved.stats.curveWritten, out.written);
  assert.equal(saved.stats.curveCapacityEvicted, 1);
});

test('runSegmentCurve：dry-run 不落盘、apply 落盘、角色目录从 current.json 语义解析', () => {
  const records = [rec({ id: 'a', personTier: 4, createdAt: new Date(NOW - 1 * DAY_MS).toISOString() })];
  const { charDir, memoryDir, cardPath } = makeCharDir({ records, relations: RELATIONS });

  // dry-run：卡文件完全不动（只读）
  const before = fs.readFileSync(cardPath, 'utf8');
  const dry = runSegmentCurve({ dir: memoryDir, config: {}, now: NOW, apply: false });
  assert.equal(dry.ok, true);
  assert.equal(dry.apply, false);
  assert.equal(dry.writeClarity, false, '默认 writeClarity 必须是关');
  assert.equal(dry.relationsFound, true);
  assert.equal(dry.tierIndexSize, 4, '两个人 + 各自的 name: 兜底键（groups 空的）');
  assert.equal(fs.readFileSync(cardPath, 'utf8'), before, 'dry-run 不能改卡');
  assert.ok(dry.plan.samples.length >= 1);
  assert.ok(dry.applied === null);

  // apply（writeClarity 仍默认关）：只建备份与统计，不降档
  const out = runSegmentCurve({ dir: memoryDir, config: {}, now: NOW, apply: true });
  assert.equal(out.applied.writeClarity, false);
  const saved = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
  assert.equal(saved.stats.curveWritten, 0);
  assert.ok(fs.existsSync(out.applied.backup));

  // 显式打开 writeClarity 会真写回；用 400 天前、没被命中过的 tier0 记录 → 过期 → 归档进 full.jsonl
  const records2 = [rec({ id: 'a2', personTier: 0, importance: 20, createdAt: new Date(NOW - 400 * DAY_MS).toISOString() })];
  const { memoryDir: md2, cardPath: cp2 } = makeCharDir({ records: records2, relations: RELATIONS });
  const before2 = JSON.parse(fs.readFileSync(cp2, 'utf8')).records[0].clarity;
  runSegmentCurve({ dir: md2, config: { memoryCard: { curve: { writeClarity: true } } }, now: NOW, apply: true });
  const saved2 = JSON.parse(fs.readFileSync(cp2, 'utf8'));
  assert.ok(!saved2.records.some((r) => r.id === 'a2'), '400 天没命中的 tier0 记录应被归档移出卡');
  assert.equal(saved2.stats.curveWritten, before2 === 'forgotten' ? 0 : 1, '到期记录算一条写回');
  const fullLines = fs.readFileSync(path.join(md2, 'memory-card-full.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
  assert.ok(fullLines.some((l) => JSON.parse(l).id === 'a2'), '归档行要能按 id 找到');
});

test('runSegmentCurve：坏输入要抛可行动的错，不许硬写', () => {
  const { memoryDir } = makeCharDir({ records: [] });
  assert.throws(() => runSegmentCurve({ dir: path.join(memoryDir, '不存在'), config: {}, now: NOW }), /读不到记忆卡/);
  const badCard = path.join(memoryDir, 'memory-card.json');
  fs.writeFileSync(badCard, '{ 坏掉', 'utf8');
  assert.throws(() => runSegmentCurve({ dir: memoryDir, config: {}, now: NOW }), /不是合法 JSON/);
  fs.writeFileSync(badCard, JSON.stringify({ version: 3, records: '不是数组' }), 'utf8');
  assert.throws(() => runSegmentCurve({ dir: memoryDir, config: {}, now: NOW }), /records 数组/);
});

test('formatSegmentCurveReport：dry-run 与 apply 的关键行都在', () => {
  const { memoryDir } = makeCharDir({ records: [rec({ id: 'a', personTier: 0 })], relations: RELATIONS });
  const dry = runSegmentCurve({ dir: memoryDir, config: {}, now: NOW });
  const text = formatSegmentCurveReport(dry);
  assert.ok(text.includes('按人分档'), '分档行要在');
  assert.ok(text.includes('未写回'), 'dry-run 要明说没落盘');
  assert.ok(text.includes('writeClarity 现在是 false') || text.includes('只做容量淘汰'), '写回没开要提醒');
  const done = runSegmentCurve({ dir: memoryDir, config: {}, now: NOW, apply: true });
  const doneText = formatSegmentCurveReport(done);
  assert.ok(doneText.includes('已写回'));
});