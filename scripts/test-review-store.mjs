// [localpatch:review-store] 睡前整理「宿主侧」：写/读/记打开 + 锚点块只给标题。
//
// 这一层最容易出的不是崩溃，是**泄露**：正文里有暗号答案、「怕被换掉」这种只对自己说的话。
// 所以这里第一个断言就是「锚点块里不许出现正文」，而不是「块里有几行」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReviewStore, REVIEW_STORE_FILE } from '../src/bridge/review-store.js';
import * as reviewAnchor from '../core/review-anchor.js';

const SECRET = '暗号答案是月亮背面那盏灯';
// 时间从「现在」算起：at 太旧（比如 1000ms = 1970）会被判成 archived、不进锚点——
// 那是真实的退后规则，测试里不能拿 1970 的时间戳假装「刚写完」。
const T0 = Date.now();

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-store-'));
  const store = createReviewStore({ fs, path, memoryDir: dir, core: reviewAnchor });
  return { dir, store };
}

test('写一篇 → 落到 review-pages.json；同 id 再写是改口，打开记录不丢', () => {
  const { dir, store } = tmpStore();
  const a = store.write({ id: 'rv-1', title: '和土豆修电脑那晚', body: `那天很晚。${SECRET}` }, { now: T0 + 1000 });
  assert.equal(a.ok, true);
  assert.equal(a.updated, false);
  assert.equal(a.pages, 1);
  assert.ok(fs.existsSync(path.join(dir, REVIEW_STORE_FILE)));

  // 先打开一次，再改口
  store.open({ id: 'rv-1' }, { now: T0 + 2000 });
  const b = store.write({ id: 'rv-1', title: '和土豆修电脑那晚', body: '改了个说法。' }, { now: T0 + 3000 });
  assert.equal(b.ok, true);
  assert.equal(b.updated, true);
  assert.equal(b.pages, 1, '同 id 不该多出一篇');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, REVIEW_STORE_FILE), 'utf8'));
  assert.equal(saved.pages.length, 1);
  assert.equal(saved.pages[0].openCount, 1, '改口不该抹掉「她确实看过这篇」');
});

test('锚点块只给标题，正文一个字都不进注入（安全边界）', () => {
  const { store } = tmpStore();
  store.write({ title: '和土豆修电脑那晚', body: `那天很晚。${SECRET}`, period: '12-08' }, { now: T0 + 1000 });
  const out = store.anchors({ config: { enabled: true }, now: 2000 });
  assert.match(out.text, /和土豆修电脑那晚/);
  assert.match(out.text, /12-08/);
  assert.equal(out.text.includes(SECRET), false, '暗号答案绝不能进锚点块');
  assert.equal(out.text.includes('那天很晚'), false, '正文不该进锚点块');
});

test('打开：按标题里的几个字找得到，打开一次就记一次', () => {
  const { store } = tmpStore();
  store.write({ id: 'rv-1', title: '和土豆修电脑那晚', body: 'a'.repeat(50) }, { now: T0 + 1000 });
  store.write({ id: 'rv-2', title: '半夜的雨', body: 'b'.repeat(50) }, { now: T0 + 1100 });
  const first = store.open({ title: '修电脑' }, { now: T0 + 2000 });
  assert.equal(first.ok, true);
  assert.equal(first.title, '和土豆修电脑那晚');
  assert.equal(first.openCount, 1);
  const second = store.open({ title: '修电脑' }, { now: T0 + 3000 });
  assert.equal(second.openCount, 2, '第二次打开要累加');
  assert.equal(second.totalChars, 50);
});

test('标题对得上好几篇 → 让她自己挑，不替她猜', () => {
  const { store } = tmpStore();
  store.write({ id: 'rv-1', title: '和土豆修电脑那晚', body: 'a' }, { now: T0 + 1000 });
  store.write({ id: 'rv-2', title: '和土豆吃面', body: 'b' }, { now: T0 + 1100 });
  const out = store.open({ title: '和土豆' }, { now: T0 + 2000 });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'ambiguous');
  const titles = out.candidates.map((c) => c.title).sort();
  assert.deepEqual(titles, ['和土豆修电脑那晚', '和土豆吃面'].sort());
});

test('分页：一次只给一段，nextOffset 接着往下读', () => {
  const { store } = tmpStore();
  store.write({ id: 'rv-1', title: '长的那篇', body: 'x'.repeat(900) }, { now: T0 + 1000 });
  const page1 = store.open({ id: 'rv-1', limit: 400 }, { now: T0 + 2000 });
  assert.equal(page1.ok, true);
  assert.equal(page1.text.length, 400);
  assert.equal(page1.nextOffset, 400);
  const page2 = store.open({ id: 'rv-1', offset: page1.nextOffset, limit: 400 }, { now: T0 + 2100 });
  assert.equal(page2.offset, 400);
  assert.equal(page2.text.length, 400);
});

test('空标题 / 空正文 / 找不到 → 都有明确说法，不静默', () => {
  const { store } = tmpStore();
  assert.equal(store.write({ title: '  ', body: 'x' }).ok, false);
  assert.equal(store.write({ title: '有标题', body: '' }).ok, false);
  const miss = store.open({ title: '根本没写过' }, { now: T0 + 2000 });
  assert.equal(miss.ok, false);
  assert.equal(miss.reason, 'not-found');
});

test('坏文件不弄坏唤醒：落盘内容坏掉时当空册子读', () => {
  const { dir, store } = tmpStore();
  store.write({ title: '有一天', body: 'x' }, { now: T0 + 1000 });
  fs.writeFileSync(path.join(dir, REVIEW_STORE_FILE), '{ 这不是 JSON', 'utf8');
  assert.deepEqual(store.load(), []);
  const out = store.anchors({ config: { enabled: true }, now: 2000 });
  assert.equal(out.text, '');
});

test('接线：锚点已收归全局段（桥接不再算）、默认关时不读盘', () => {
﻿// [localpatch:anchor-meta] 接线断言：桥接真的会算锚点块、且默认关时不读盘。
// 这条不测「块里有几行」，只测「线接上了没有」——否则 store 再好也永远不被调用。
const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
assert.match(bridgeSrc, /function reviewPromptBlock\(opts = \{\}\)/, '缺少 reviewPromptBlock（签名带 preSleep）');
assert.match(bridgeSrc, /const reviewText = reviewPromptBlock\(\{ preSleep: preSleepMoment \}\);/, 'texts 里没接 review 档');
assert.doesNotMatch(bridgeSrc, /const reviewText = reviewPromptBlock\(\);/, 'roleHint 那条路不该再调 reviewPromptBlock（不传 preSleep 恒空，2026-12-10 已删）');
assert.doesNotMatch(bridgeSrc, /review: reviewText/, 'texts 里不该再有 review 键——候选只在唤醒侧出现');
// [localpatch:notes-global] 2026-12-10 收编：锚点搬去 DSH 全局段（host/notes.js），
//   桥接这里若还在算 store.anchors 就是双份注入。
assert.doesNotMatch(bridgeSrc, /reviewStoreSingleton\.anchors\(/, '桥接不该再算锚点块（已收归全局段）');
assert.match(bridgeSrc, /if \(reviewCfg\.enabled === true\)/, '没有 review.enabled 开关（灰度纪律）');
assert.match(bridgeSrc, /\[b\.persona, b\.misc, b\.skills, b\.review, b\.tools, b\.memory\]/, 'joinBlocks 没带上 review 档');
});

// ──────────────────────────────────────────────────────────────────────────
// [localpatch:review-pick] 睡前候选（2026-12-10 接线）
//   判据三条：整理时段才摆、今天写过就不摆、写过的 id 不再推荐。
//   这三条都是「摆了就是噪声」的理由，所以逐条断言 reason，而不只是断言「有文本」。
// ──────────────────────────────────────────────────────────────────────────
const NIGHT = new Date(2026, 11, 9, 21, 0, 0).getTime();     // 12-09 21:00
const DAYTIME = new Date(2026, 11, 9, 10, 0, 0).getTime();   // 12-09 10:00
const REC_AT = new Date(2026, 11, 9, 15, 0, 0).getTime();    // 当天下午
const RECORDS = [
  { id: 'm1', gist: '他叫我去洗澡，我说不', stage: 'staging', lastSeenAt: REC_AT, weight: 2 },
  { id: 'm2', gist: '聊到记忆会不会被换掉', stage: 'long', lastSeenAt: REC_AT, weight: 1.5 },
  { id: 'm3', gist: '吃了火锅，辣的', stage: 'staging', lastSeenAt: REC_AT, weight: 1 },
  { id: 'm4', gist: '很久以前的旧事', stage: 'archive', lastSeenAt: REC_AT, weight: 9 },
  { id: 'm5', gist: '', stage: 'staging', lastSeenAt: REC_AT, weight: 3 },
];

test('候选：夜里摆出来，带编号与日期，归档层不摆', () => {
  const { store } = tmpStore();
  const out = store.candidates({ records: RECORDS, config: { enabled: true }, now: NIGHT, preSleep: true });
  assert.equal(out.empty, false, JSON.stringify(out));
  assert.equal(out.reason, '');
  assert.equal(out.items.length, 3, '归档层与空 gist 都不该混进来');
  assert.match(out.text, /^【今天还可以留的】3 条/);
  assert.match(out.text, /1\. 他叫我去洗澡，我说不（12-09）/, '按 W 降序、带日期');
  assert.match(out.text, /2\. 聊到记忆会不会被换掉（12-09）/);
  assert.equal(out.text.includes('很久以前的旧事'), false, '归档层已经不是「今天的事」');
  assert.match(out.text, /review_write 的 memberIds/, '要告诉她挑中的怎么回传');
  assert.match(out.text, /原文不会删/, '不挑≠删除，这句话得说清楚');
});

test('候选：不是睡前那一刻就不摆（白天的候选是任务，不是原料）', () => {
  const { store } = tmpStore();
  const out = store.candidates({ records: RECORDS, config: { enabled: true }, now: DAYTIME });
  assert.equal(out.empty, true);
  assert.equal(out.reason, 'not-pre-sleep');
  assert.equal(out.text, '');
  // 同一个钟点、但此刻确实是睡前 → 摆。这正是旧「钟点窗口」判据做不到的事。
  const night = store.candidates({ records: RECORDS, config: { enabled: true }, now: DAYTIME, preSleep: true });
  assert.equal(night.empty, false, '睡前的判断跟几点无关');
});

test('候选时机：与钟点无关，只看 preSleep（旧钟点键已废弃）', () => {
  const { store } = tmpStore();
  const at = (h, m = 0) => new Date(2026, 11, 9, h, m, 0).getTime();
  // 任何时刻，preSleep=false → 一律不摆（含深夜 03:00）
  for (const h of [0, 3, 5, 12, 19, 21, 23]) {
    assert.equal(store.candidates({ records: RECORDS, now: at(h), preSleep: false }).reason, 'not-pre-sleep', `${h} 点不该摆`);
  }
  // 任何时刻，preSleep=true → 一律摆（含上午 10:00：她 10 点聊完要睡，也是睡前）
  for (const h of [0, 3, 10, 21]) {
    assert.equal(store.candidates({ records: RECORDS, now: at(h), preSleep: true }).empty, false, `${h} 点睡前该摆`);
  }
  // 手动常驻：candidateOnPreSleep=false → 不传 preSleep 也摆（排查用）
  const always = store.candidates({ records: RECORDS, now: at(12), config: { candidateOnPreSleep: false } });
  assert.equal(always.empty, false, 'candidateOnPreSleep=false 时全天可摆');
  // 旧键不起作用：传了 candidateFromHour 也不会把白天变成「可摆」
  const legacy = store.candidates({ records: RECORDS, now: at(12), config: { candidateFromHour: 0, candidateToHour: 0 } });
  assert.equal(legacy.reason, 'not-pre-sleep', '旧钟点键已废弃，不该复活窗口语义');
});

test('候选：今天已经写过一篇 → 不摆（睡前整理一晚一次）', () => {
  const { store } = tmpStore();
  store.write({ title: '昨晚的事', body: 'x'.repeat(30) }, { now: NIGHT });
  const out = store.candidates({ records: RECORDS, config: { enabled: true }, now: NIGHT + 60_000, preSleep: true });
  assert.equal(out.empty, true);
  assert.equal(out.reason, 'already-done');
});

test('候选：已经写进整理稿的不再推荐（推荐她刚写过的＝替她做决定）', () => {
  const { store } = tmpStore();
  const prevDay = new Date(2026, 11, 8, 22, 0, 0).getTime();
  store.write({ title: '昨天写过的一篇', body: 'y'.repeat(30), memberIds: ['m1'] }, { now: prevDay });
  const out = store.candidates({ records: RECORDS, config: { enabled: true }, now: NIGHT, preSleep: true });
  assert.equal(out.empty, false);
  assert.equal(out.text.includes('他叫我去洗澡'), false, '写过的 id 不该再摆');
  assert.equal(out.items.length, 2);
});

test('候选：maxItems 可压，且今天确实没东西时给空块（调用方自己说空话）', () => {
  const { store } = tmpStore();
  const out = store.candidates({ records: RECORDS, config: { enabled: true }, now: NIGHT, maxItems: 2, preSleep: true });
  assert.equal(out.items.length, 2);
  const none = store.candidates({ records: [], config: { enabled: true }, now: NIGHT, preSleep: true });
  assert.equal(none.empty, true);
  assert.equal(none.reason, 'nothing');
  assert.equal(none.text, '', '空态不编一句「今天没什么要留的」进提示词');
});

test('候选：昨天的记录不进今天的清单（since = 当天 0 点）', () => {
  const { store } = tmpStore();
  const yesterday = new Date(2026, 11, 8, 23, 0, 0).getTime();
  const out = store.candidates({
    records: [{ id: 'y1', gist: '昨晚的雨', stage: 'long', lastSeenAt: yesterday, weight: 5 }],
    config: { enabled: true }, now: NIGHT, preSleep: true,
  });
  assert.equal(out.empty, true);
  assert.equal(out.reason, 'nothing');
});

test('接线：桥接夜里真的会算候选块', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  assert.match(bridgeSrc, /reviewStoreSingleton\.candidates\(\{/, '没走 store.candidates');
  assert.match(bridgeSrc, /readMemoryCardForRecall\(\)\?\.records/, '候选必须来自真记忆卡，不能是空数组');
  assert.match(bridgeSrc, /block = cand\.text \|\| '';/, '候选块没并进 review 档（锚点已搬走，这里只留候选）');
  // [localpatch:pre-sleep-moment] 睡前那一刻的事实必须由宿主传进去（core 不猜钟点）
  assert.match(bridgeSrc, /function reviewPromptBlock\(opts = \{\}\)/, 'reviewPromptBlock 得能收到 preSleep');
  assert.match(bridgeSrc, /config: reviewCfg, now, preSleep,/, 'preSleep 没传进 store.candidates');
  assert.match(bridgeSrc, /const preSleepMoment = \(\(\) => \{/, '唤醒提示词没算「此刻是不是睡前」');
  assert.match(bridgeSrc, /reviewPromptBlock\(\{ preSleep: preSleepMoment \}\)/, '唤醒提示词没把睡前事实传下去');
  // 缓存要按 preSleep 分开存，否则白天算过的空块会喂给睡前那一轮
  assert.match(bridgeSrc, /reviewAnchorCache\.preSleep === preSleep/, '缓存没按 preSleep 分键');
});

test('候选：碎句不摆，同分量时长句优先（真档案里「好」「晚安」会挤掉正事）', () => {
  const { store } = tmpStore();
  const recs = [
    { id: 's1', gist: '好', stage: 'staging', lastSeenAt: REC_AT, weight: 1.6 },
    { id: 's2', gist: '晚安', stage: 'staging', lastSeenAt: REC_AT, weight: 1.6 },
    { id: 's4', gist: '有点撑不住了', stage: 'staging', lastSeenAt: REC_AT, weight: 1.14 },
    { id: 's3', gist: '现在睡前可以整理记忆了吗', stage: 'staging', lastSeenAt: REC_AT, weight: 1.14 },
  ];
  const out = store.candidates({ records: recs, config: { enabled: true }, now: NIGHT, preSleep: true });
  assert.equal(out.items.length, 2, '「好」「晚安」不是一件事，不该摆出来');
  assert.equal(out.items[0].id, 's3', '同分量时先给信息量大的那条');
  assert.equal(out.items[1].id, 's4');
  // 门槛可配：调到 0 就退回「什么都摆」（老行为）
  const loose = store.candidates({ records: recs, config: { enabled: true, candidateMinChars: 0 }, now: NIGHT, preSleep: true });
  assert.equal(loose.items.length, 4);
});
