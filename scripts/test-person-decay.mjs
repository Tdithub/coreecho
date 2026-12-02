// test-person-decay.mjs — 按人分档的衰减（P0-b）。
//
// 守的是「低分量的人忘得更快、自己人更慢」这条规则的**每一个转折点**：
// 档位怎么解析（谁算这个人）、系数怎么夹取、null 与 0 的区别、档位戳怎么落盘、
// 以及两条消费者（targetClarity 的留存分 / 曲线的维持率）用的是不是同一条系数。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import {
  DEFAULT_PERSON_DECAY,
  createEmptyCard,
  loadMemoryCard,
  loadPersonTierIndex,
  maintainMemoryCard,
  normalizeMemoryCardConfig,
  normalizePersonDecay,
  personRetentionCoef,
  personTierKeysOf,
  personTierOf,
  refreshPersonTiers,
  resolveMemoryCardPaths,
  saveMemoryCardOutputs,
  targetClarity,
} from '../src/memory-card.js';

const temps = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'person-decay-test-'));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响结论 */ }
  }
});

const NOW = Date.parse('2026-11-18T12:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;

function writeRelations(charDir, db) {
  fs.mkdirSync(charDir, { recursive: true });
  const file = path.join(charDir, 'relations.json');
  fs.writeFileSync(file, JSON.stringify(db, null, 2), 'utf8');
  return file;
}

/** 造一条「10 天前、importance 60」的记录：保留分 58.95，正好落在 clear 与 fuzzy 的分界附近。 */
function agedRecord(extra = {}) {
  return {
    id: 'mem_tier',
    text: '十天前说过的一件事',
    importance: 60,
    tags: [],
    recallCount: 0,
    clarity: 'clear',
    createdAt: new Date(NOW - 10 * DAY).toISOString(),
    lastSeenAt: new Date(NOW - 10 * DAY).toISOString(),
    conversationKey: 'private:2021116102',
    senderId: '2021116102',
    ...extra,
  };
}

test('默认分档系数：五档、查不到=1、越界夹回、可整体关掉', () => {
  assert.deepEqual([...DEFAULT_PERSON_DECAY.tiers], [0.7, 0.85, 1, 1.2, 1.5]);
  assert.equal(DEFAULT_PERSON_DECAY.unknown, 1);
  const d = normalizePersonDecay({});
  assert.equal(d.enabled, true);
  assert.deepEqual(d.tiers, [0.7, 0.85, 1, 1.2, 1.5]);
  assert.equal(d.unknown, 1);
  // 只给两档：其余回落默认（不是 0、也不是 undefined）
  const partial = normalizePersonDecay({ tiers: [0.3, 0.4] });
  assert.deepEqual(partial.tiers, [0.3, 0.4, 1, 1.2, 1.5]);
  // 越界与坏值：夹到 [0.2, 2]，坏值回落默认；没给到的档位（第 5 档）也回落默认
  const wild = normalizePersonDecay({ tiers: [9, 'x', -5, 1.9], unknown: 0, enabled: 'yes' });
  assert.deepEqual(wild.tiers, [2, 0.85, 0.2, 1.9, 1.5]);
  assert.equal(wild.unknown, 0.2, 'unknown=0 夹到下限 0.2（回落 1 等于忽略用户设置，更糟）');
  assert.equal(wild.enabled, true, '只有显式 false 才算关掉');
  assert.equal(normalizePersonDecay({ enabled: false }).enabled, false);
  // 数组以外的 tiers 一律回落默认，不会炸
  assert.deepEqual(normalizePersonDecay({ tiers: 'nope' }).tiers, [0.7, 0.85, 1, 1.2, 1.5]);
});

test('档位 → 系数：映射、字符串数字、越界夹到 4、关掉时恒为 1', () => {
  const pd = normalizePersonDecay({});
  assert.equal(personRetentionCoef(0, pd), 0.7);
  assert.equal(personRetentionCoef(1, pd), 0.85);
  assert.equal(personRetentionCoef(2, pd), 1);
  assert.equal(personRetentionCoef(3, pd), 1.2);
  assert.equal(personRetentionCoef(4, pd), 1.5);
  assert.equal(personRetentionCoef('3', pd), 1.2, '字符串数字也要认（档案里 tier 可能是 "3"）');
  assert.equal(personRetentionCoef(9, pd), 1.5, '越界按最高档夹取');
  assert.equal(personRetentionCoef(-3, pd), 0.7);
  assert.equal(personRetentionCoef(2.4, pd), 1, '小数四舍五入到最近档');
  assert.equal(personRetentionCoef(2, normalizePersonDecay({ enabled: false })), 1);
  assert.equal(personRetentionCoef(0, { enabled: false, tiers: [0.1, 0.1, 0.1, 0.1, 0.1] }), 1, '关掉时连自定义档位也不生效');
});

test('null ≠ 0：查不到这个人不能用「陌生」档偷偷加速遗忘', () => {
  const pd = normalizePersonDecay({ tiers: [0.5, 0.85, 1, 1.2, 1.5], unknown: 1 });
  assert.equal(personRetentionCoef(null, pd), 1, 'null = 没这个人 → unknown');
  assert.equal(personRetentionCoef(undefined, pd), 1, 'undefined 同上');
  assert.equal(personRetentionCoef('', pd), 1, '空字符串同上');
  assert.equal(personRetentionCoef('abc', pd), 1);
  assert.equal(personRetentionCoef(0, pd), 0.5, '0 是「陌生」这一档，不是"查不到"');
  // 配置里把 unknown 改成别的值，也必须走 unknown 而不是第 0 档
  const pd2 = normalizePersonDecay({ tiers: pd.tiers, unknown: 1.4 });
  assert.equal(personRetentionCoef(null, pd2), 1.4);
  assert.equal(personRetentionCoef(0, pd2), 0.5);
});

test('档位索引：QQ 号 / name:昵称 / group:<群号>、坏 JSON 与缺文件都返回空表', () => {
  const charDir = tempDir();
  const file = writeRelations(charDir, {
    version: 1,
    people: {
      2021116102: { uin: '2021116102', name: '土豆', tier: 4, points: 40 },
      1574517932: { uin: '1574517932', name: 'Daleth', tier: 1, points: 5 },
    },
    groups: { 'group:698629870': { name: '新城中小学及道路台账群', tier: 2, points: 12 } },
  });
  const index = loadPersonTierIndex(file);
  assert.equal(index.get('2021116102').tier, 4);
  assert.equal(index.get('name:土豆').tier, 4, '桌宠没有 senderId，只能按名字认');
  assert.equal(index.get('1574517932').tier, 1);
  assert.equal(index.get('group:698629870').tier, 2, '群 key 原样入表');
  assert.equal(index.get('nobody'), undefined);
  assert.equal(loadPersonTierIndex(path.join(charDir, '不存在.json')).size, 0);
  fs.writeFileSync(file, '{ 坏掉的 json', 'utf8');
  assert.equal(loadPersonTierIndex(file).size, 0, '读坏文件只能返回空表，绝不能抛');
  assert.equal(loadPersonTierIndex('').size, 0);
});

test('认谁：先说话人本人 → 会话/群 → 昵称兜底', () => {
  assert.deepEqual(
    personTierKeysOf({ senderId: '111', conversationKey: 'group:999', speaker: '张三' }),
    ['111', 'group:999', '999', 'name:张三'],
  );
  assert.deepEqual(
    personTierKeysOf({ conversationKey: 'private:222', speaker: '土豆' }),
    ['private:222', '222', 'name:土豆'],
  );
  // 去重 + 跳过空值
  assert.deepEqual(personTierKeysOf({ senderId: '333', conversationKey: 'private:333' }), ['333', 'private:333']);
  assert.deepEqual(personTierKeysOf({}), []);
  assert.deepEqual(personTierKeysOf(null), []);
});

test('personTierOf：群里的外人认他自己，认不到才退回整个群的分量', () => {
  const index = new Map([
    ['111', { key: '111', tier: 0 }],
    ['group:999', { key: 'group:999', tier: 3 }],
    ['name:老熟人', { key: 'name:老熟人', tier: 2 }],
  ]);
  assert.equal(personTierOf({ senderId: '111', conversationKey: 'group:999', speaker: '外人' }, index), 0, '说话人有档案 → 用他自己的档');
  assert.equal(personTierOf({ senderId: '222', conversationKey: 'group:999', speaker: '谁' }, index), 3, '说话人没档案 → 退到群的分量');
  assert.equal(personTierOf({ conversationKey: 'private:111' }, index), 0, '私聊 → 对方本人');
  assert.equal(personTierOf({ speaker: '老熟人' }, index), 2, '桌宠 → 昵称兜底');
  assert.equal(personTierOf({ senderId: '777', conversationKey: 'group:888' }, index), null, '都认不到 → null（不是 0）');
  assert.equal(personTierOf({ senderId: '111' }, new Map()), null, '空表一律 null');
  assert.equal(personTierOf({ senderId: '111' }, null), null, '没有索引也一律 null');
});

test('refreshPersonTiers：盖戳、幂等、未知名单盖 null、可限制条数', () => {
  const charDir = tempDir();
  const memoryDir = path.join(charDir, 'memory');
  fs.mkdirSync(memoryDir, { recursive: true });
  writeRelations(charDir, {
    version: 1,
    people: { 2021116102: { uin: '2021116102', name: '土豆', tier: 4, points: 40 } },
    groups: { 'group:698629870': { name: '台账群', tier: 2, points: 12 } },
  });
  const paths = resolveMemoryCardPaths(memoryDir);
  const card = createEmptyCard(NOW);
  card.records = [agedRecord(), agedRecord({ id: 'mem_group', senderId: '', conversationKey: 'group:698629870' }), agedRecord({ id: 'mem_stranger', senderId: '999', conversationKey: 'private:999' })];

  const first = refreshPersonTiers(paths, card, {}, NOW);
  assert.equal(first.changed, 3);
  assert.equal(first.people, 3, '两个人和一个群 = 3 条可识别档位（name: 与群 key 都算）');
  assert.equal(card.records[0].personTier, 4);
  assert.equal(card.records[1].personTier, 2);
  assert.equal(card.records[2].personTier, null, '档案里没有的人 → null');
  assert.ok(card.records[0].personTierAt, '盖戳要留时间');

  const again = refreshPersonTiers(paths, card, {}, NOW);
  assert.equal(again.changed, 0, '同一份档案第二次跑不该再改（否则每次维护都写盘）');

  const limited = createEmptyCard(NOW);
  limited.records = [agedRecord({ id: 'a' }), agedRecord({ id: 'b' })];
  assert.equal(refreshPersonTiers(paths, limited, {}, NOW, { maxRecords: 1 }).changed, 1);
  assert.equal(limited.records[1].personTier ?? null, null);

  const off = createEmptyCard(NOW);
  off.records = [agedRecord({ id: 'c' })];
  assert.equal(refreshPersonTiers(paths, off, { personDecay: { enabled: false } }, NOW).changed, 0);
  assert.equal(off.records[0].personTier ?? null, null, '关掉分档时一个字段都不碰（连 null 戳都不盖）');

  fs.rmSync(path.join(charDir, 'relations.json'));
  const noFile = createEmptyCard(NOW);
  noFile.records = [agedRecord({ id: 'd', personTier: 3 })];
  assert.equal(refreshPersonTiers(paths, noFile, {}, NOW).changed, 1, '档案没了 → 已盖的戳要擦成 null');
  assert.equal(noFile.records[0].personTier, null);
});

test('档位戳必须活着穿过 loadMemoryCard → saveMemoryCardOutputs（白名单的坑）', () => {
  const memoryDir = tempDir();
  const paths = resolveMemoryCardPaths(memoryDir);
  const card = createEmptyCard(NOW);
  card.records = [agedRecord({ personTier: 3, personTierAt: new Date(NOW).toISOString() })];
  fs.writeFileSync(paths.json, JSON.stringify(card, null, 2), 'utf8');

  const loaded = loadMemoryCard(paths);
  assert.equal(loaded.records[0].personTier, 3, '读盘不能把档位丢了');
  saveMemoryCardOutputs(paths, loaded, normalizeMemoryCardConfig({}), NOW);
  const raw = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  assert.equal(raw.records[0].personTier, 3, '存盘往返不能把档位抹掉（senderId 就吃过这个亏）');

  // null 也要活着穿过去，且不能被读成 0
  const card2 = createEmptyCard(NOW);
  card2.records = [agedRecord({ personTier: null })];
  fs.writeFileSync(paths.json, JSON.stringify(card2, null, 2), 'utf8');
  const loaded2 = loadMemoryCard(paths);
  assert.equal(loaded2.records[0].personTier, null, 'null 必须还是 null，不能变成 0（陌生）');
});

test('targetClarity：低分量的人掉得更快、自己人更慢', () => {
  // 10 天前、importance 67：无档留存 65.95（clear）；乘系数后
  //   陌生 ×0.7 = 46.2 → fuzzy；熟人 ×1.0 = 65.95 → clear；
  //   亲近 ×1.2 = 79.1 → vivid；自己人 ×1.5 = 98.9 → vivid（被主人保底撑住也说得通）
  const make = (tier) => agedRecord({ importance: 67, personTier: tier });
  const cfg = normalizeMemoryCardConfig({});
  const base = targetClarity(agedRecord({ importance: 67 }), cfg, NOW);
  const stranger = targetClarity(make(0), cfg, NOW);
  const familiar = targetClarity(make(2), cfg, NOW);
  const close = targetClarity(make(3), cfg, NOW);
  const self = targetClarity(make(4), cfg, NOW);
  assert.equal(base, 'clear');
  assert.equal(stranger, 'fuzzy');
  assert.equal(familiar, 'clear', '熟人档系数正好是 1：与不调整完全一致');
  assert.equal(close, 'vivid', '亲近 ×1.2 越过 78 的 vivid 门槛');
  assert.equal(self, 'vivid');
  const rank = { forgotten: 0, trace: 1, fuzzy: 2, clear: 3, vivid: 4 };
  assert.ok(rank[stranger] < rank[base], '陌生必须比查不到更快掉');
  assert.ok(rank[self] >= rank[base], '自己人必须不比查不到更慢掉');
});

test('targetClarity：personTier=null 与没这个字段等价；关掉分档后与改造前一致', () => {
  const cfg = normalizeMemoryCardConfig({});
  assert.equal(targetClarity(agedRecord({ personTier: null }), cfg, NOW), targetClarity(agedRecord(), cfg, NOW));
  const off = normalizeMemoryCardConfig({ personDecay: { enabled: false } });
  const a = targetClarity(agedRecord({ personTier: 0 }), off, NOW);
  const b = targetClarity(agedRecord({ personTier: 4 }), off, NOW);
  assert.equal(a, b, '关掉分档后档位不再影响清晰度');
  assert.equal(a, targetClarity(agedRecord(), off, NOW));
  // 主人保底不受档位影响：保底在系数之前就抬过了
  const owner = agedRecord({ personTier: 0, importance: 70, tags: ['owner'] });
  assert.notEqual(targetClarity(owner, cfg, NOW), 'forgotten');
});

test('维护器接线：maintainMemoryCard 会盖档位戳并报条数', () => {
  const charDir = tempDir();
  const memoryDir = path.join(charDir, 'memory');
  fs.mkdirSync(memoryDir, { recursive: true });
  writeRelations(charDir, {
    version: 1,
    people: { 2021116102: { uin: '2021116102', name: '土豆', tier: 4, points: 40 } },
  });
  const paths = resolveMemoryCardPaths(memoryDir);
  const card = createEmptyCard(NOW);
  card.records = [agedRecord()];
  fs.writeFileSync(paths.json, JSON.stringify(card, null, 2), 'utf8');

  const out = maintainMemoryCard({ paths, config: {}, now: NOW });
  assert.equal(out.personTiers, 1, '本轮盖了 1 条戳');
  const raw = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  assert.equal(raw.records[0].personTier, 4, '戳要落盘（曲线每晚读它）');
  const second = maintainMemoryCard({ paths, config: {}, now: NOW + 60 * 1000 });
  assert.equal(second.personTiers, 0, '关系没变就不该反复写');
});

test('配置白名单：personDecay 与 curve.writeClarity 都读得到、写不进去的按默认走', () => {
  const cfg = normalizeMemoryCardConfig({ personDecay: { tiers: [0.5, 0.5, 0.5, 0.5, 0.5], unknown: 0.5 } });
  assert.deepEqual(cfg.personDecay.tiers, [0.5, 0.5, 0.5, 0.5, 0.5]);
  assert.equal(cfg.personDecay.unknown, 0.5);
  assert.equal(normalizeMemoryCardConfig({}).personDecay.enabled, true);
  assert.equal(normalizeMemoryCardConfig({}).curve.writeClarity, false, '写回默认必须是关：打开会真的降档/归档');
  assert.equal(normalizeMemoryCardConfig({ curve: { writeClarity: true } }).curve.writeClarity, true);
  assert.equal(normalizeMemoryCardConfig({ curve: { writeClarity: 'yes' } }).curve.writeClarity, false, '只有显式 true 才算打开');
});
