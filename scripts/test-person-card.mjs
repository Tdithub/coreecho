// 人物卡单元测试：档位换算 / 衰减 / 记忆挑选（隐私防线）/ 预算截断 / 选人成卡
// 口令：npm run test:person-card
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_PERSON_CARD_CONFIG,
  PERSON_TIER_LABELS,
  PERSON_TIER_THRESHOLDS,
  buildPersonCard,
  formatRelative,
  loadRelations,
  normalizePersonCardConfig,
  personDecayedPoints,
  personEffectiveTier,
  personEntryOf,
  personTierFromPoints,
  personTierLabel,
  pickPersonMemories,
  relationsPathFor,
} from '../src/person-card.js';

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-11-18T12:00:00+08:00');

function person(over = {}) {
  return {
    uin: '10001',
    name: '土豆',
    tier: 4,
    points: PERSON_TIER_THRESHOLDS[4],
    ownerApproved: true,
    created: new Date(NOW - 30 * DAY).toISOString(),
    lastInteractionAt: new Date(NOW - 2 * 3600 * 1000).toISOString(),
    counters: { chats: 12, helped: 2, hurt: 0, lastSeen: new Date(NOW - 2 * 3600 * 1000).toISOString() },
    events: [{ ts: new Date(NOW - 3 * DAY).toISOString(), kind: 'helped', note: '半夜帮我修桥接' }],
    ...over,
  };
}

function rec(over = {}) {
  return {
    id: 'r1',
    text: '说过想去海边',
    importance: 50,
    clarity: 'clear',
    pinned: false,
    sensitive: false,
    conversationKey: 'group:123456',
    senderId: '20002',
    createdAt: new Date(NOW - 5 * DAY).toISOString(),
    ...over,
  };
}

function tmpFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'person-card-'));
  const file = path.join(dir, name);
  if (content !== undefined) fs.writeFileSync(file, content);
  return file;
}

test('档位阈值：五档边界与上溢', () => {
  const thresholds = [0, 12, 30, 55, 100];
  assert.deepEqual([...PERSON_TIER_THRESHOLDS], thresholds, '人物卡阈值必须与 relations.js 同值');
  assert.equal(personTierFromPoints(0), 0);
  assert.equal(personTierFromPoints(11), 0);
  assert.equal(personTierFromPoints(12), 1);
  assert.equal(personTierFromPoints(29), 1);
  assert.equal(personTierFromPoints(30), 2);
  assert.equal(personTierFromPoints(54), 2);
  assert.equal(personTierFromPoints(55), 3);
  assert.equal(personTierFromPoints(99), 3);
  assert.equal(personTierFromPoints(100), 4);
  assert.equal(personTierFromPoints(999), 4);
  assert.equal(personTierFromPoints(undefined), 0);
  assert.equal(personTierFromPoints('30'), 2);
  assert.equal(PERSON_TIER_LABELS.length, 5);
});

test('自己人必须主人点头，否则压在亲近', () => {
  const [, , , closePt, selfPt] = PERSON_TIER_THRESHOLDS;
  assert.equal(personEffectiveTier(person({ ownerApproved: true }), selfPt), 4);
  assert.equal(personEffectiveTier(person({ ownerApproved: false }), selfPt), 3);
  assert.equal(personEffectiveTier(person({ ownerApproved: false }), selfPt + 20), 3);
  assert.equal(personEffectiveTier(person({ ownerApproved: true }), closePt), 3);
  // 未审批但份数只有亲近：不受影响
  assert.equal(personEffectiveTier(person({ ownerApproved: false }), closePt), 3);
});

test('衰减：21 天内不掉，之后每周 1 份，最低 0', () => {
  const base = PERSON_TIER_THRESHOLDS[4];
  const at = (days) => ({ points: base, lastInteractionAt: new Date(NOW - days * DAY).toISOString() });
  assert.equal(personDecayedPoints(at(0), NOW), base);
  assert.equal(personDecayedPoints(at(21), NOW), base);
  assert.equal(personDecayedPoints(at(28), NOW), base - 1);
  assert.equal(personDecayedPoints(at(35), NOW), base - 2);
  assert.equal(personDecayedPoints({ points: 1, lastInteractionAt: new Date(NOW - 400 * DAY).toISOString() }, NOW), 0);
  // 没记录时间 → 不衰减（宁可显示原值，也不凭空扣）
  assert.equal(personDecayedPoints({ points: 7 }, NOW), 7);
});

test('相对时间：刚刚 / 分钟 / 小时 / 天 / 月', () => {
  assert.equal(formatRelative(new Date(NOW - 10 * 1000).toISOString(), NOW), '刚刚');
  assert.equal(formatRelative(new Date(NOW - 5 * 60 * 1000).toISOString(), NOW), '5 分钟前');
  assert.equal(formatRelative(new Date(NOW - 3 * 3600 * 1000).toISOString(), NOW), '3 小时前');
  assert.equal(formatRelative(new Date(NOW - 2 * DAY).toISOString(), NOW), '2 天前');
  assert.equal(formatRelative(new Date(NOW - 45 * DAY).toISOString(), NOW), '1 个月前');
  assert.equal(formatRelative('', NOW), '');
  assert.equal(formatRelative('不是时间', NOW), '');
});

test('路径规则与记忆卡同源：<char>/relations.json', () => {
  const dir = path.join('C:', 'chars', 'char-1', 'memory');
  const file = relationsPathFor({ dir });
  assert.equal(path.basename(file), 'relations.json');
  assert.equal(path.dirname(file), path.join('C:', 'chars', 'char-1'));
  assert.equal(relationsPathFor({}), '');
  assert.equal(relationsPathFor(null), '');
});

test('loadRelations：文件缺失 / JSON 坏了 / 正常，都不抛', () => {
  assert.deepEqual(loadRelations(''), { version: 1, people: {}, groups: {} });
  assert.deepEqual(loadRelations(tmpFile('nope.json')), { version: 1, people: {}, groups: {} });
  assert.deepEqual(loadRelations(tmpFile('bad.json', '{ 这不是 json')), { version: 1, people: {}, groups: {} });
  const file = tmpFile('ok.json', JSON.stringify({ version: 1, people: { 10001: person() }, groups: {} }));
  assert.equal(loadRelations(file).people['10001'].name, '土豆');
});

test('取档案：私聊按 QQ 号，群按 group:<群号>', () => {
  const relations = { people: { 10001: person() }, groups: { 'group:123456': { name: '测试群' } } };
  assert.equal(personEntryOf(relations, { key: 'private:10001', uin: '10001' }).name, '土豆');
  assert.equal(personEntryOf(relations, { key: 'group:123456', uin: '20002' }).name, '测试群');
  assert.equal(personEntryOf(relations, { key: 'group:999', uin: '999' }), null);
  assert.equal(personEntryOf(null, { uin: '10001' }), null);
});

test('档位显示：主人不算档位', () => {
  const selfPt = PERSON_TIER_THRESHOLDS[4];
  assert.equal(personTierLabel(person(), { isOwner: true }), '主人');
  assert.equal(personTierLabel(person(), { isOwner: false, points: selfPt }), '自己人');
  assert.equal(personTierLabel(person({ ownerApproved: false }), { isOwner: false, points: selfPt }), '亲近');
  assert.equal(personTierLabel(null, {}), '还没记档');
});

test('配置归一：默认值与越界夹取', () => {
  assert.deepEqual(normalizePersonCardConfig(), DEFAULT_PERSON_CARD_CONFIG);
  assert.equal(normalizePersonCardConfig({ enabled: false }).enabled, false);
  assert.equal(normalizePersonCardConfig({ maxChars: 5 }).maxChars, 80);
  assert.equal(normalizePersonCardConfig({ maxChars: 99999 }).maxChars, 2000);
  assert.equal(normalizePersonCardConfig({ maxItems: -3 }).maxItems, 0);
  assert.equal(normalizePersonCardConfig({ maxItems: 99 }).maxItems, 10);
  assert.equal(normalizePersonCardConfig(null).maxItems, 3);
  assert.equal(normalizePersonCardConfig({ maxChars: 'abc' }).maxChars, DEFAULT_PERSON_CARD_CONFIG.maxChars);
});

test('记忆挑选：串台防线 —— 只认当前会话', () => {
  const records = [
    rec({ id: 'a', text: '本群说过的话' }),
    rec({ id: 'b', text: '别群的私事', conversationKey: 'group:999' }),
    rec({ id: 'c', text: '别人私聊', conversationKey: 'private:30003' }),
  ];
  const got = pickPersonMemories(records, { key: 'group:123456', uin: '20002' });
  assert.deepEqual(got.map((r) => r.id), ['a']);
});

test('记忆挑选：群里必须对上说话人，别把别人的话安到他头上', () => {
  const records = [
    rec({ id: 'a', senderId: '20002', text: '我说的' }),
    rec({ id: 'b', senderId: '30003', text: '别人说的' }),
    rec({ id: 'c', senderId: '', text: '没记说话人' }),
  ];
  assert.deepEqual(pickPersonMemories(records, { key: 'group:123456', uin: '20002' }).map((r) => r.id), ['a']);
});

test('记忆挑选：私聊是一对一，会话本身即这个人', () => {
  const records = [
    rec({ id: 'a', conversationKey: 'private:10001', senderId: '10001', text: '她说的' }),
    rec({ id: 'b', conversationKey: 'private:10001', senderId: '', text: '老记录没有 senderId' }),
    rec({ id: 'c', conversationKey: 'group:123456', senderId: '10001', text: '群里说的' }),
  ];
  assert.deepEqual(pickPersonMemories(records, { key: 'private:10001', uin: '10001' }).map((r) => r.id), ['a', 'b']);
});

test('记忆挑选：sensitive 与 forgotten 永不入选', () => {
  const records = [
    rec({ id: 'a', text: '公开的', sensitive: false }),
    rec({ id: 'b', text: '时政敏感', sensitive: true }),
    rec({ id: 'c', text: '已经忘掉的', clarity: 'forgotten' }),
    rec({ id: 'd', text: '她自己回的那句', isSelf: true, senderId: '' }),
  ];
  assert.deepEqual(pickPersonMemories(records, { key: 'group:123456', uin: '20002' }).map((r) => r.id), ['a']);
  // 私聊里她自己说的话同样不算「他记得他的事」
  assert.deepEqual(
    pickPersonMemories(
      [rec({ id: 'e', conversationKey: 'private:10001', isSelf: true, senderId: '99999', text: '我说的' })],
      { key: 'private:10001', uin: '10001' },
    ),
    [],
  );
});

test('记忆挑选：pinned 优先，其次重要度，再其次最近提到', () => {
  const records = [
    rec({ id: 'low', importance: 10 }),
    rec({ id: 'high', importance: 90 }),
    rec({ id: 'pin', importance: 1, pinned: true }),
    rec({ id: 'fresh', importance: 90, lastSeenAt: new Date(NOW - 1000).toISOString() }),
  ];
  const got = pickPersonMemories(records, { key: 'group:123456', uin: '20002' }, { maxItems: 4 });
  assert.deepEqual(got.map((r) => r.id), ['pin', 'fresh', 'high', 'low']);
  assert.equal(pickPersonMemories(records, { key: 'group:123456', uin: '20002' }, { maxItems: 2 }).length, 2);
  assert.deepEqual(pickPersonMemories(records, { key: 'group:123456', uin: '20002' }, { maxItems: 0 }), []);
});

test('成卡：主人成卡带主人标签与称呼', () => {
  const relations = { people: { 10001: person({ name: '土豆' }) }, groups: {} };
  const card = buildPersonCard({
    relations,
    records: [rec({ conversationKey: 'private:10001', senderId: '10001', text: '想去海边' })],
    focus: { key: 'private:10001', uin: '10001', isOwner: true },
    now: NOW,
    ownerLabel: '土豆',
  });
  assert.equal(card.stats.reason, 'ok');
  assert.match(card.text, /^【眼前这个人】土豆（主人）｜主人/);
  assert.match(card.text, /你记得土豆说过：想去海边/);
  assert.match(card.text, new RegExp(`关系 ${PERSON_TIER_THRESHOLDS[4]} 份`));
  assert.equal(card.stats.tier, 4);
});

test('成卡：群友成卡 —— 档位、行为提示、只带自己的事', () => {
  const relations = { people: { 20002: person({ name: '阿河', points: PERSON_TIER_THRESHOLDS[2], ownerApproved: false }) }, groups: {} };
  const card = buildPersonCard({
    relations,
    records: [
      rec({ id: 'a', text: '他养了只猫' }),
      rec({ id: 'b', text: '别人的事', senderId: '30003' }),
    ],
    focus: { key: 'group:123456', uin: '20002', name: '阿河' },
    now: NOW,
    config: { includeEvent: false },
  });
  assert.match(card.text, /^【眼前这个人】阿河｜熟人 · /);
  assert.match(card.text, /他养了只猫/);
  assert.doesNotMatch(card.text, /别人的事/);
  assert.equal(card.stats.items, 1);
  assert.equal(card.stats.tier, 2);
});

// [localpatch:person-card-identity-only] 2026-12-10 去重①（audit 2026-12-09 ①）：
// 档位/份数只在一处报。认知块在场时人物卡只留身份；认知块缺席（默认 shadow）时照旧念档位，
// 保证「档位一定有人说一次」而不是两头都省掉。
test('去重①：认知块已报关系 → 人物卡只留身份，不再念档位/份数', () => {
  const relations = { people: { 20002: person({ name: '阿河', points: PERSON_TIER_THRESHOLDS[2], ownerApproved: false }) }, groups: {} };
  const base = {
    relations,
    records: [rec({ id: 'a', text: '他养了只猫' })],
    focus: { key: 'group:123456', uin: '20002', name: '阿河' },
    now: NOW,
    config: { includeEvent: false },
  };
  const withCognition = buildPersonCard({ ...base, relationInjected: true });
  assert.equal(withCognition.text.split('\n')[0], '【眼前这个人】阿河', '认知块在场时抬头只写名字');
  assert.doesNotMatch(withCognition.text, /熟人/, '档位不在人物卡里重念');
  assert.doesNotMatch(withCognition.text, /份/, '份数只有认知块那处报');
  assert.match(withCognition.text, /他养了只猫/, '身份之外的「记得他说过什么」仍要留着');
  assert.equal(withCognition.stats.identityOnly, true);

  const withoutCognition = buildPersonCard(base);
  assert.match(withoutCognition.text, /^【眼前这个人】阿河｜熟人 · /, '认知块缺席 → 老写法兜底');
  assert.match(withoutCognition.text, /关系 \d+ 份/);
  assert.equal(withoutCognition.stats.identityOnly, false);
});

test('成卡：不认识的人但有本会话记忆 —— 也成卡，标「还没记档」', () => {  const card = buildPersonCard({
    relations: { people: {}, groups: {} },
    records: [rec({ text: '第一次来就在问配置' })],
    focus: { key: 'group:123456', uin: '20002', name: '路人甲' },
    now: NOW,
  });
  assert.match(card.text, /^【眼前这个人】路人甲｜还没记档/);
  assert.match(card.text, /第一次来就在问配置/);
  assert.equal(card.stats.tier, null);
});

test('成卡：空场景一律返回空串（不注入空块）', () => {
  const focus = { key: 'group:123456', uin: '20002', name: '路人甲' };
  assert.equal(buildPersonCard({ config: { enabled: false }, focus, now: NOW }).text, '');
  assert.equal(buildPersonCard({ focus: { key: 'group:123456', uin: '' }, now: NOW }).text, '');
  assert.equal(buildPersonCard({ focus, now: NOW }).text, '');
  assert.equal(buildPersonCard({ relations: null, records: [], focus, now: NOW }).text, '');
  assert.equal(buildPersonCard({ relations: null, records: [], focus, now: NOW }).stats.reason, 'unknown-person');
  assert.equal(buildPersonCard({ config: { enabled: false }, focus, now: NOW }).stats.reason, 'disabled');
});

test('成卡：超预算先丢事实行，绝不丢「这个人是谁」那一行', () => {
  const relations = { people: { 20002: person({ name: '阿河' }) }, groups: {} };
  const records = [
    rec({ id: 'a', text: '一句很长很长的话'.repeat(4) }),
    rec({ id: 'b', text: '第二句也长'.repeat(4) }),
    rec({ id: 'c', text: '第三句还是长'.repeat(4) }),
  ];
  const head = buildPersonCard({ relations, records: [], focus: { key: 'group:123456', uin: '20002' }, now: NOW }).text.split('\n')[0];
  const tight = buildPersonCard({
    relations, records, focus: { key: 'group:123456', uin: '20002' }, now: NOW, config: { maxChars: 90 },
  });
  assert.ok(tight.text.length <= 90, `长度应被压到 90 以内，实际 ${tight.text.length}`);
  assert.equal(tight.text.split('\n')[0], head);
  assert.ok(tight.stats.items >= 1);
  // 预算有下限（80），不给配置把卡压没：传 20 也按 80 算
  assert.equal(normalizePersonCardConfig({ maxChars: 20 }).maxChars, 80);
  // 病态配置（超长称号）也别想撑破预算：头一行就超 → 硬截断，但开头标记必须留住
  const brutal = buildPersonCard({
    relations,
    records,
    focus: { key: 'group:123456', uin: '20002', isOwner: true },
    now: NOW,
    config: { maxChars: 20 },
    ownerLabel: '主'.repeat(200),
  });
  assert.ok(brutal.text.length <= 80, `病态称号也要被压住，实际 ${brutal.text.length}`);
  assert.match(brutal.text, /^【眼前这个人】/);
});

test('成卡：关系事件只取最近一条带 note 的', () => {
  const relations = {
    people: {
      20002: person({
        name: '阿河',
        events: [
          { ts: new Date(NOW - 10 * DAY).toISOString(), kind: 'chat', note: '' },
          { ts: new Date(NOW - 3 * DAY).toISOString(), kind: 'helped', note: '帮我看了日志' },
          { ts: new Date(NOW - 1 * DAY).toISOString(), kind: 'hurt', note: '爽约了一次' },
        ],
      }),
    },
    groups: {},
  };
  const card = buildPersonCard({ relations, records: [], focus: { key: 'group:123456', uin: '20002' }, now: NOW });
  assert.match(card.text, /关系：爽约了一次（1 天前）/);
  assert.doesNotMatch(card.text, /帮我看了日志/);
  const off = buildPersonCard({
    relations, records: [], focus: { key: 'group:123456', uin: '20002' }, now: NOW, config: { includeEvent: false },
  });
  assert.doesNotMatch(off.text, /关系：/);
});

test('成卡：读不到 relations 文件也只是空卡，不抛', () => {
  const relations = loadRelations(path.join(os.tmpdir(), 'definitely-missing-relations.json'));
  const card = buildPersonCard({ relations, records: [], focus: { key: 'private:1', uin: '1' }, now: NOW });
  assert.equal(card.text, '');
  assert.equal(card.stats.reason, 'unknown-person');
});
