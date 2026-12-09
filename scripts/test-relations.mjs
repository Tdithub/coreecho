// test-relations.mjs — 人际档案（relations.json）读写层。
//
// 这套用例守的是「关系怎么涨、怎么掉、写坏了会怎样」——以前这部分只活在
// 仓库外的 qq-image-mcp/server.mjs 里，没有任何测试。现在规则搬进 src/relations.js，
// 就用这些用例钉住行为：份数、日程上限、升档规矩、原子写、写锁。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  RELATION_CHAT_MIN_GAP_MS,
  RELATION_EVENT_KEEP,
  RELATION_EVENT_POINTS,
  RELATION_MAX_DAILY_GAIN,
  RELATION_MAX_DAILY_LOSS,
  RELATION_SELF_TIER,
  RELATION_TIER_LABELS,
  RELATION_TIER_THRESHOLDS,
  acquireRelationsLock,
  applyRelationEvent,
  decayedPoints,
  describePerson,
  describeRelationsOverview,
  effectiveTier,
  emptyPerson,
  emptyRelations,
  ensurePoints,
  localDay,
  mergePersonProfile,
  normalizeRelations,
  pointsToday,
  readRelations,
  relationEntryOf,
  relationsPathForDir,
  tierFromPoints,
  tierLabelFor,
  relationToolDoc,
  relationEventDoc,
  relationTierLadderText,
  updateRelations,
  writeRelations,
} from '../src/relations.js';

const DAY = 86400000;

function tmpFile(name = 'relations.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relations-test-'));
  return path.join(dir, name);
}

function person(uin, extra = {}) {
  return { ...emptyPerson(uin, '测试'), ...extra };
}

// ---------------------------------------------------------------- 纯函数

test('档位阈值：份数落在门槛上就是那一档', () => {
  // 门槛本身按常量走，别再硬编码数字——2026-12-09 抬阈值时这几个字面量全碎过一次。
  const [t0, t1, t2, t3, t4] = RELATION_TIER_THRESHOLDS;
  assert.equal(tierFromPoints(t0), 0);
  assert.equal(tierFromPoints(t1 - 1), 0);
  assert.equal(tierFromPoints(t1), 1);
  assert.equal(tierFromPoints(t2 - 1), 1);
  assert.equal(tierFromPoints(t2), 2);
  assert.equal(tierFromPoints(t3), 3);
  assert.equal(tierFromPoints(t4 - 1), 3);
  assert.equal(tierFromPoints(t4), 4);
  assert.equal(tierFromPoints(999), 4);
  assert.equal(tierFromPoints(undefined), 0);
});

test('「自己人」要主人点头：没 ownerApproved 就压在「亲近」', () => {
  const selfTier = RELATION_TIER_THRESHOLDS[RELATION_SELF_TIER];
  const rec = person('1001', { points: selfTier });
  assert.equal(effectiveTier(rec), 3);
  rec.ownerApproved = true;
  assert.equal(effectiveTier(rec), 4);
  assert.equal(effectiveTier({ points: selfTier, ownerApproved: true }), 4);
});

test('ensurePoints：老档案只有 tier 时按门槛补分，且 points 不为负', () => {
  const rec = { tier: 2 };
  ensurePoints(rec);
  assert.equal(rec.points, RELATION_TIER_THRESHOLDS[2]);
  assert.equal(rec.tier, 2);
  const neg = { points: -5, tier: 0 };
  ensurePoints(neg);
  assert.equal(neg.points, 0);
});

test('衰减：21 天内不掉，之后每满 7 天掉 1 份，最低 0，没有时间就不掉', () => {
  const now = Date.now();
  const mk = (days) => person('1002', { points: 10, lastInteractionAt: new Date(now - days * DAY).toISOString() });
  assert.equal(decayedPoints(mk(21), now), 10);
  assert.equal(decayedPoints(mk(28), now), 9);
  assert.equal(decayedPoints(mk(35), now), 8);
  assert.equal(decayedPoints(mk(400), now), 0);
  assert.equal(decayedPoints(person('1003', { points: 7 }), now), 7);
});

test('localDay / pointsToday：按自然日统计当天加减', () => {
  assert.equal(localDay('2026-11-18T01:00:00+08:00'), '2026-11-18');
  assert.equal(localDay(''), '');
  assert.equal(localDay('不是时间'), '');
  const rec = person('1004', {
    events: [
      { ts: '2026-11-18T10:00:00+08:00', day: '2026-11-18', p: 2 },
      { ts: '2026-11-18T11:00:00+08:00', day: '2026-11-18', p: -1 },
      { ts: '2026-11-17T10:00:00+08:00', day: '2026-11-17', p: 3 },
    ],
  });
  assert.deepEqual(pointsToday(rec, '2026-11-18'), { gain: 2, loss: 1 });
  assert.deepEqual(pointsToday(rec, '2026-11-17'), { gain: 3, loss: 0 });
});

test('normalizeRelations：脏数据收成空档案，不抛', () => {
  assert.deepEqual(normalizeRelations(null), emptyRelations());
  assert.deepEqual(normalizeRelations('x'), emptyRelations());
  assert.deepEqual(normalizeRelations({ people: 'bad' }).people, {});
  const ok = normalizeRelations({ people: { a: { uin: 'a' } } });
  assert.equal(ok.people.a.uin, 'a');
});

test('tierLabelFor / relationEntryOf：主人不按档位显示；按名字找得到人', () => {
  assert.equal(tierLabelFor(3, { uin: '2021116102', ownerUin: '2021116102' }), '主人');
  assert.equal(tierLabelFor(3, { uin: '9', ownerUin: '2021116102' }), RELATION_TIER_LABELS[3]);
  const db = { people: { '1': { uin: '1', name: '土豆' } }, groups: {} };
  assert.equal(relationEntryOf(db, { name: '土豆' })?.uin, '1');
  assert.equal(relationEntryOf(db, { name: '土' })?.uin, '1');
  assert.equal(relationEntryOf(db, { name: '没有这个人' }), null);
  assert.equal(relationEntryOf(db, { uin: '1' })?.name, '土豆');
});

// ---------------------------------------------------------------- 文件读写

test('读不到文件 = 空档案；坏了 = 空档案 + 警告（不抛、不动原文件）', () => {
  const file = tmpFile();
  const miss = readRelations(file);
  assert.deepEqual(miss.db, emptyRelations());
  assert.equal(miss.warning, '');

  fs.writeFileSync(file, '{ 这不是 json', 'utf8');
  const bad = readRelations(file);
  assert.deepEqual(bad.db, emptyRelations());
  assert.match(bad.warning, /读 .* 失败/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ 这不是 json');
});

test('原子写：落盘是版本 1 形状，且不留 .tmp 残渣', () => {
  const file = tmpFile();
  writeRelations(file, { people: { '1': person('1') }, groups: {} });
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.version, 1);
  assert.ok(raw.people['1']);
  const leftovers = fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.tmp-'));
  assert.deepEqual(leftovers, []);
});

test('updateRelations：读-改-写一趟，锁用完就放', () => {
  const file = tmpFile();
  const pts = RELATION_TIER_THRESHOLDS[1]; // 落在「眼熟」门槛上，用来验证写进去的档位算对了
  const { result } = updateRelations(file, (db) => {
    const rec = emptyPerson('1005', '小五');
    rec.points = pts;
    rec.tier = effectiveTier(rec, pts);
    db.people['1005'] = rec;
    return { created: true };
  });
  assert.deepEqual(result, { created: true });
  assert.equal(readRelations(file).db.people['1005'].tier, 1);
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test('写锁：别人拿着锁时不硬写，说清楚为什么', () => {
  const file = tmpFile();
  writeRelations(file, emptyRelations());
  const held = acquireRelationsLock(file, { timeoutMs: 50 });
  try {
    assert.throws(() => updateRelations(file, () => {}), /正被另一个写者占用/);
  } finally {
    held.release();
  }
  // 锁放掉之后又能写
  updateRelations(file, (db) => { db.people['1'] = person('1'); });
  assert.ok(readRelations(file).db.people['1']);
});

test('写锁：残留的旧锁会被接管（不是死等）', () => {
  const file = tmpFile();
  writeRelations(file, emptyRelations());
  const lock = `${file}.lock`;
  fs.writeFileSync(lock, '{"pid":1}', 'utf8');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  const got = acquireRelationsLock(file, { timeoutMs: 50 });
  got.release();
  assert.equal(fs.existsSync(lock), false);
});

// ---------------------------------------------------------------- 事件语义

test('chat：一天只算一份，第二次同一天只记事件', () => {
  const db = emptyRelations();
  const now = Date.parse('2026-11-18T10:00:00+08:00');
  const first = applyRelationEvent(db, { uin: '2001', event: 'chat', note: '聊了两句' }, { now });
  assert.equal(first.want, 1);
  assert.equal(first.points, 1);
  assert.equal(db.people['2001'].counters.chats, 1);
  const second = applyRelationEvent(db, { uin: '2001', event: 'chat' }, { now: now + 60_000 });
  assert.equal(second.want, 0);
  assert.match(second.skipped, /今天已经算过一次对话/);
  assert.equal(db.people['2001'].counters.chats, 2, '事件照记，只是不加分');
  assert.equal(db.people['2001'].points, 1);
});

test('chat：同一个自然日的第二次只记事件；跨天的「不到 4 小时」检查被前一个分支挡住（照抄上游，不改语义）', () => {
  const db = emptyRelations();
  const now = Date.parse('2026-11-18T10:00:00+08:00');
  applyRelationEvent(db, { uin: '2002', event: 'chat' }, { now });
  const rec = db.people['2002'];
  // 同一天再来一次：一天只算一份
  const sameDay = applyRelationEvent(db, { uin: '2002', event: 'chat' }, { now: now + 60_000 });
  assert.equal(sameDay.want, 0);
  assert.match(sameDay.skipped, /今天已经算过一次对话/);
  // 跨天、但距离上一次只过了 1 小时：上游先命中「今天没算过 → 加 1」，4 小时门槛轮不到。
  // 这是既有行为（qq-image-mcp/server.mjs:2770-2773 同样如此），搬进来时原样保留，
  // 免得搬迁顺手改了规则；要不要收紧留给主人决定。
  rec.events = [{ ts: new Date(now).toISOString(), kind: 'chat', day: '2026-11-17', p: 1, d: 0 }];
  const crossDay = applyRelationEvent(db, { uin: '2002', event: 'chat' }, { now: now + RELATION_CHAT_MIN_GAP_MS - 1000 });
  assert.equal(crossDay.want, 1);
  assert.equal(crossDay.skipped, '');
});

test('每天加分封顶 +3：到顶之后只记事件', () => {
  const db = emptyRelations();
  const base = Date.parse('2026-11-18T08:00:00+08:00');
  applyRelationEvent(db, { uin: '2003', event: 'helped' }, { now: base });
  applyRelationEvent(db, { uin: '2003', event: 'helped' }, { now: base + 1000 });
  applyRelationEvent(db, { uin: '2003', event: 'helped' }, { now: base + 2000 });
  assert.equal(db.people['2003'].points, RELATION_MAX_DAILY_GAIN);
  const more = applyRelationEvent(db, { uin: '2003', event: 'tender' }, { now: base + 3000 });
  assert.equal(more.want, 0);
  assert.match(more.skipped, /今天加分到上限/);
});

test('每天扣分封顶 -6', () => {
  const db = emptyRelations();
  const base = Date.parse('2026-11-18T08:00:00+08:00');
  applyRelationEvent(db, { uin: '2004', event: 'overset' }, { now: base }); // 先把人建出来
  for (let i = 0; i < 2; i++) applyRelationEvent(db, { uin: '2004', event: 'boundary' }, { now: base + i * 1000 });
  const third = applyRelationEvent(db, { uin: '2004', event: 'boundary' }, { now: base + 5000 });
  assert.equal(third.want, 0, '已经扣满 6 份，第三次不再扣');
  assert.equal(db.people['2004'].points, 0, '份数不会变负');
});

test('delta 手动指定会被夹在 -10~+10', () => {
  const db = emptyRelations();
  const now = Date.parse('2026-11-18T08:00:00+08:00');
  const up = applyRelationEvent(db, { uin: '2005', event: 'helped', delta: 99 }, { now });
  assert.equal(up.want, RELATION_MAX_DAILY_GAIN, '还要受当天上限约束');
  const down = applyRelationEvent(db, { uin: '2005', event: 'hurt', delta: -99 }, { now: now + 1000 });
  assert.equal(down.want, -RELATION_MAX_DAILY_LOSS);
});

test('overset 升档：一次一档、一天一次、必须写原因', () => {
  const db = emptyRelations();
  const now = Date.parse('2026-11-18T08:00:00+08:00');
  const jump = applyRelationEvent(db, { uin: '2006', event: 'overset', tier: 4, note: '想直接给' }, { now });
  assert.equal(db.people['2006'].tier, 1, '一次只能升一档，而且「自己人」还要主人同意');
  assert.match(jump.skipped, /一次只能升一档|自己人/);

  const second = applyRelationEvent(db, { uin: '2006', event: 'overset', tier: 3, note: '再升' }, { now: now + 1000 });
  assert.equal(db.people['2006'].tier, 1);
  assert.match(second.skipped, /今天已经升过一次/);

  const noNote = applyRelationEvent(db, { uin: '2007', event: 'overset', tier: 1 }, { now });
  assert.equal(db.people['2007'].tier, 0);
  assert.match(noNote.skipped, /必须写清原因/);
});

test('overset「自己人」：没主人同意压回「亲近」；带 approvedByOwner 才认，且降档会撤销', () => {
  const db = emptyRelations();
  const now = Date.parse('2026-11-18T08:00:00+08:00');
  // 先把他放到「亲近」那一档的份数上，才谈得上升「自己人」
  db.people['2008'] = person('2008', { points: RELATION_TIER_THRESHOLDS[3], tier: 3 });
  const blocked = applyRelationEvent(db, { uin: '2008', event: 'overset', tier: 4, note: '想当自己人' }, { now });
  assert.equal(db.people['2008'].tier, RELATION_SELF_TIER - 1);
  assert.match(blocked.skipped, /自己人.*主人同意/);
  assert.equal(db.people['2008'].ownerApproved, undefined);

  const approved = applyRelationEvent(db, { uin: '2008', event: 'overset', tier: 4, note: '问过主人了', approvedByOwner: true }, { now: now + 1000 });
  assert.equal(approved.rec.tier, RELATION_SELF_TIER);
  assert.equal(approved.rec.ownerApproved, true);
  assert.ok(approved.rec.ownerApprovedAt);

  const down = applyRelationEvent(db, { uin: '2008', event: 'overset', tier: 2, note: '主人改主意了' }, { now: now + 2000 });
  assert.equal(down.rec.tier, 2);
  assert.equal(down.rec.ownerApproved, false, '降档必须把「自己人」的授权一起撤掉');
});

test('事件流只留最近 30 条，最新那条带 note/day/增减', () => {
  const db = emptyRelations();
  const base = Date.parse('2026-11-01T08:00:00+08:00');
  for (let i = 0; i < 40; i++) {
    applyRelationEvent(db, { uin: '2009', event: 'chat', note: `第 ${i} 次`, delta: 0 }, { now: base + i * DAY });
  }
  const rec = db.people['2009'];
  assert.equal(rec.events.length, RELATION_EVENT_KEEP);
  assert.equal(rec.events[rec.events.length - 1].note, '第 39 次');
  assert.ok(rec.events[0].note.startsWith('第 1'), '最老的被挤掉了');
});

test('不认识的 event 名按 chat 处理（不静默加 0 分）', () => {
  const db = emptyRelations();
  const now = Date.now();
  const res = applyRelationEvent(db, { uin: '2010', event: '乱写的', note: 'x' }, { now });
  assert.equal(res.event, 'chat');
  assert.equal(res.want, 1);
});

test('没给 uin 也没记过名字：返回可行动的话，不建记录', () => {
  const db = emptyRelations();
  const res = applyRelationEvent(db, { event: 'chat' }, { now: Date.now() });
  assert.equal(res.missing, true);
  assert.match(res.message, /给我 QQ 号/);
  assert.deepEqual(db.people, {});
});

test('按 group:<群号> 记群：进 groups，不碰 people', () => {
  const db = emptyRelations();
  const res = applyRelationEvent(db, { uin: 'group:698629870', name: '台账群', event: 'chat' }, { now: Date.now() });
  assert.equal(res.isGroup, true);
  assert.ok(db.groups['group:698629870']);
  assert.deepEqual(db.people, {});
});

// ---------------------------------------------------------------- 资料 / 展示

test('mergePersonProfile：幂等；没变化就不动文件', () => {
  const file = tmpFile();
  writeRelations(file, emptyRelations());
  const first = updateRelations(file, (db) => mergePersonProfile(db, '3001', { sex: 'male', age: 27, birthday: '1999-02-12' }));
  assert.equal(first.db.people['3001'].sex, 'male');
  assert.equal(first.db.people['3001'].age, 27);
  const before = fs.statSync(file).mtimeMs;
  const again = updateRelations(file, (db) => mergePersonProfile(db, '3001', { sex: 'male', age: 27, birthday: '1999-02-12' }));
  assert.equal(again.result.touched, false);
  assert.equal(again.written, false, 'mutate 说没变就别落盘');
  assert.equal(fs.statSync(file).mtimeMs, before, '没有变化就不该重写文件');
  // 脏值被忽略
  const dirty = mergePersonProfile(again.db, '3001', { sex: '??', age: 999, birthday: '' });
  assert.equal(dirty.touched, false);
  assert.equal(dirty.rec.age, 27);
});

test('describePerson：主人不按档位讲话；陌生人给出「再几份到下一档」', () => {
  const ownerPts = RELATION_TIER_THRESHOLDS[4];
  const owner = person('2021116102', { name: '土豆', points: ownerPts, ownerApproved: true, tier: 4, counters: { chats: 12, helped: 2, hurt: 0, lastSeen: '' }, events: [{ ts: '2026-11-10T00:00:00Z', kind: 'helped', note: '把我装起来', p: 3, d: 1 }] });
  const ownerText = describePerson(owner, { ownerUin: '2021116102' });
  assert.match(ownerText, new RegExp(`土豆（2021116102）· 主人 · ${ownerPts} 份（主人不用算档位） · 聊过 12 次`));
  assert.match(ownerText, /帮过你 2 次/);
  assert.match(ownerText, /记得的事：/);
  assert.match(ownerText, /＋ 2026-11-10 把我装起来/);

  const stranger = describePerson(person('4001', { name: '路人', points: 3 }), { ownerUin: '2021116102' });
  assert.match(stranger, new RegExp(`路人（4001）· 陌生 · 3 份（再 ${RELATION_TIER_THRESHOLDS[1] - 3} 份到「眼熟」）`));

  const almost = person('4002', { points: RELATION_TIER_THRESHOLDS[4] });
  assert.match(describePerson(almost, {}), /份数够了，但「自己人」要主人同意/);
});

test('describeRelationsOverview：空档案给出下一步；有人时按档位排序、群单独一行', () => {
  assert.match(describeRelationsOverview(emptyRelations()), /档案还是空的/);
  const db = {
    people: {
      '1': { uin: '1', name: '小五', tier: 1 },
      '2': { uin: '2', name: '老六', tier: 3 },
    },
    groups: { 'group:1': { uin: 'group:1', name: '台账群', tier: 2 } },
  };
  const text = describeRelationsOverview(db, { ownerUin: '2' });
  const lines = text.split('\n');
  assert.match(lines[1], /老六 2 · 主人/);
  assert.match(lines[2], /小五 1 · 眼熟/);
  assert.match(lines[3], /群 台账群 · 熟人/);
});

test('describeRelationsOverview：档位按份数现算，不信档案里过期的 tier 字段', () => {
  // 真机事故（2026-12-09 抬阈值后）：Daleth 档案 points=5 但 tier 还留着旧算法写的 1，
  // describePerson 按份数说「陌生」、总览却照抄 tier 说「眼熟」——一份档案两种结论。
  // 总览必须和 describePerson 同一口径：份数说了算。
  const db = {
    people: { '1574517932': { uin: '1574517932', name: 'Daleth', points: 5, tier: 1 } },
    groups: {},
  };
  const text = describeRelationsOverview(db, {});
  assert.match(text, /Daleth 1574517932 · 陌生/, `总览该按 5 份判成陌生：${text}`);
  assert.doesNotMatch(text, /Daleth.*眼熟/);
  // 同一份档案，两处口径必须对上
  assert.match(describePerson(db.people['1574517932'], {}), /Daleth（1574517932）· 陌生/);
});

test('describeRelationsOverview：只读不写（不就地改对象）', () => {
  // 排序/判档都是在读，不能顺手把 points 补进调用方的对象里（那是写者的活）。
  const rec = { uin: '1', name: '小五', tier: 2 };
  const snapshot = JSON.stringify(rec);
  describeRelationsOverview({ people: { '1': rec }, groups: {} }, {});
  assert.equal(JSON.stringify(rec), snapshot, '总览不该就地改写档案对象');
});

test('relationsPathForDir：就是 <角色目录>/relations.json', () => {
  assert.equal(relationsPathForDir('C:\\x\\char-1'), path.join('C:\\x\\char-1', 'relations.json'));
});

// ---------------------------------------------------------------------------
// 工具文案必须由常量生成
//
// 事故背景：relation_update 的 description 手写死在仓库外那份 server.mjs 里，写着
// 「眼熟 3 / 熟人 8 / 亲近 15 / 自己人 25」，真源却是 [0,5,12,22,40]。她按说明判断
// 「我们挺熟了吧」时**每次都高估一档**——而且过期的是用来引导行为的文字，最难发现。
// 这组用例钉住：文案里的每个数字都得跟常量对得上，谁再手写一遍就红。
// ---------------------------------------------------------------------------
test('[tool-doc] 档位阶梯文案里的份数逐个来自 RELATION_TIER_THRESHOLDS', () => {
  const ladder = relationTierLadderText();
  for (let i = 1; i < RELATION_TIER_LABELS.length; i += 1) {
    const expected = `${RELATION_TIER_LABELS[i]} ${RELATION_TIER_THRESHOLDS[i]}`;
    assert.ok(ladder.includes(expected), `文案里应有「${expected}」，实际：${ladder}`);
  }
  // 陌生是 0 份的默认态，不单独列出，但它的数字更不能冒充别的档位
  assert.ok(!ladder.includes(`${RELATION_TIER_LABELS[0]} `), '陌生不该出现在阶梯里');
});

test('[tool-doc] 曾经写错的四个数字一个都不许再出现', () => {
  // 3/8/15/25 是旧手写文案里的错值（全部比真源低一档多）；
  // 抬阈值前的 5/12/22/40 也算「旧值」——它们曾经是对的，但门槛变了就不再对，
  // 所以这组断言改成逐档跟常量比，而不是再写一遍字面量（写一遍就等于又开了一个漂移源）。
  const doc = relationToolDoc();
  for (const wrong of ['眼熟 3', '熟人 8', '亲近 15', '自己人 25']) {
    assert.ok(!doc.includes(wrong), `文案里不该再有「${wrong}」：${doc}`);
  }
  for (let i = 1; i < RELATION_TIER_LABELS.length; i += 1) {
    const right = `${RELATION_TIER_LABELS[i]} ${RELATION_TIER_THRESHOLDS[i]}`;
    assert.ok(doc.includes(right), `文案里应有「${right}」：${doc}`);
  }
  // 抬阈值前的老值（40）不许残留。这类「必须消失」的字面量只能写死，
  // 因为它要钉的正是「某个具体数字已经不该存在」。
  if (RELATION_TIER_THRESHOLDS[RELATION_SELF_TIER] !== 40) {
    assert.ok(!doc.includes('自己人 40'), `旧阈值文案没清干净：${doc}`);
  }
});

test('[tool-doc] 每日上限 / 衰减天数也来自常量', () => {
  const doc = relationToolDoc();
  assert.ok(doc.includes(`升 ${RELATION_MAX_DAILY_GAIN} 份`) || doc.includes(`涨 ${RELATION_MAX_DAILY_GAIN} 份`), doc);
  assert.ok(doc.includes(`降 ${RELATION_MAX_DAILY_LOSS} 份`), doc);
  assert.ok(doc.includes('21 天'), doc);
});

test('[tool-doc] 事件分值文案与 RELATION_EVENT_POINTS 完全一致', () => {
  const text = relationEventDoc();
  for (const [kind, points] of Object.entries(RELATION_EVENT_POINTS)) {
    if (kind === 'overset') continue;
    const signed = `${points > 0 ? '+' : ''}${points}`;
    assert.ok(text.includes(`${kind} `), `缺 ${kind}：${text}`);
    assert.ok(text.includes(signed), `${kind} 的分值 ${signed} 没写对：${text}`);
  }
  assert.ok(text.includes('overset 直接设成 tier'));
});

test('[tool-doc] 文案里的档位数字和 tierFromPoints 的推导必须自洽', () => {
  // 最强的一条：拿文案里宣称的份数喂给真实的推导函数，必须得到文案宣称的那个档
  const ladder = relationTierLadderText();
  for (let i = 1; i < RELATION_TIER_LABELS.length; i += 1) {
    const label = RELATION_TIER_LABELS[i];
    const points = RELATION_TIER_THRESHOLDS[i];
    assert.ok(ladder.includes(`${label} ${points}`));
    assert.equal(tierFromPoints(points), i, `${points} 份应推出「${label}」`);
    // 少一份就不该到这一档（阈值是「到这个份数才算」）
    if (i > 0) {
      assert.equal(tierFromPoints(points - 1), i - 1, `${points - 1} 份还不该是「${label}」`);
    }
  }
});

test('[tier-single-source] MCP 里 relation_update 的兜底文案不许写死档位数字', () => {
  // [localpatch:tier-single-source] 那份兜底文案以前手写过 3/8/15/25，又改成 5/12/22/40，
  // 再改成 12/30/55/100——每次都靠人记得改。现在一律不写数字，这条测试钉死这个约定：
  // 兜底里出现「眼熟 数字」这种配对就是漂移，红。
  const src = fs.readFileSync(path.join(import.meta.dirname, 'qq-image-mcp', 'server.mjs'), 'utf8');
  const m = src.match(/name:\s*'relation_update',[\s\S]{0,1600}?description:\s*'([^']*)'/);
  assert.ok(m, '没找到 relation_update 的兜底 description');
  const desc = m[1];
  for (let i = 1; i < RELATION_TIER_LABELS.length; i += 1) {
    const label = RELATION_TIER_LABELS[i];
    assert.ok(
      !new RegExp(label + '\\s*\\d').test(desc),
      `兜底文案里不该出现「${label} <数字>」——数字由 relationToolDoc() 现算：${desc}`,
    );
  }
});
