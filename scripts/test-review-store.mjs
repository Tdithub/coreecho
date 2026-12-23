// [localpatch:review-store] 会话整理「宿主侧」：写/读/记打开 + 锚点块只给标题。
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

test('原文参考：写时附在页下；改口不传保留、再传追加；attachSource 按 id 或标题挂上；打开时一起给', () => {
  const { dir, store } = tmpStore();
  store.write({ id: 'rv-1', title: '和土豆扯平那晚', body: '写完心里轻一点', sourceText: '原话一：那咱们扯平啦' }, { now: T0 + 1000 });
  // 改口没传原文：旧原文参考不能丢
  store.write({ id: 'rv-1', title: '和土豆扯平那晚', body: '换了更短的说法' }, { now: T0 + 2000 });
  let page = store.load(dir)[0];
  assert.equal(page.body, '换了更短的说法');
  assert.equal(page.sourceText, '原话一：那咱们扯平啦');
  // 宿主在写完印象后挂原文；重复挂不重复
  const attached = store.attachSource({ id: 'rv-1', sourceText: '原话二：嗯嗯' });
  assert.equal(attached.ok, true);
  assert.equal(attached.attached, true);
  assert.ok(attached.sourceChars > 0);
  const merged = store.load(dir)[0];
  assert.match(merged.sourceText, /原话一：那咱们扯平啦/);
  assert.match(merged.sourceText, /原话二：嗯嗯/);
  assert.equal(store.attachSource({ id: 'rv-1', sourceText: '原话二：嗯嗯' }).attached, false, '同一段不重复挂');
  // id 缺失时按标题兜底
  const byTitle = store.attachSource({ title: '扯平那晚', sourceText: '按标题挂上的原话' });
  assert.equal(byTitle.ok, true);
  assert.match(store.load(dir)[0].sourceText, /按标题挂上的原话/);
  const opened = store.open({ id: 'rv-1' }, { now: T0 + 3000 });
  assert.equal(opened.ok, true);
  assert.equal(opened.hasSource, true);
  assert.ok(opened.sourceChars > 0);
  assert.ok(opened.text.indexOf('换了更短的说法') < opened.text.indexOf('【原文参考】'), '正文在前');
  assert.ok(opened.text.includes('原话一：那咱们扯平啦'));
  assert.equal(store.attachSource({ id: '不存在', sourceText: 'x' }).reason, 'not-found');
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

test('接线：桥接不再有候选清单；收尾提示带整段对话', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  assert.doesNotMatch(bridgeSrc, /function reviewPromptBlock\(opts = \{\}\)/, '旧候选块应已删除（不再只挑几条）');
  assert.doesNotMatch(bridgeSrc, /reviewPromptBlock\(\{/, '不能再调旧候选块');
  assert.doesNotMatch(bridgeSrc, /reviewStoreSingleton/, '桥接不该再为候选建 store');
  assert.match(bridgeSrc, /formatReviewTranscript\(dialogue, \{ since: prevClosedAt \}\)/, '收尾时必须切出整段对话');
  assert.match(bridgeSrc, /st\.reviewCueTranscript = transcript/, '整段对话必须随提示存下');
  assert.match(bridgeSrc, /if \(notesBlock\) notesLine = `\\n\\n\$\{notesBlock\}\\n`/, 'notes 仍是在全局段出生的');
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

test('候选：今天已经写过一篇 → 不摆（会话整理一晚一次）', () => {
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

test('接线：收尾提示进唤醒提示词，debug 只读不消费', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  assert.match(bridgeSrc, /const reviewCueLine = reviewCuePromptLine\(st, \{ consume: reason !== 'debug' \}\)/, '唤醒提示词没挂收尾提示，或 debug 会消费它');
  const fn = bridgeSrc.indexOf('function reviewCuePromptLine(');
  assert.ok(fn > 0, '找不到 reviewCuePromptLine');
  const fnBody = bridgeSrc.slice(fn, bridgeSrc.indexOf('\n}\n', fn));
  assert.match(fnBody, /reviewCueTranscript/, '提示要带上整段对话');
  assert.match(fnBody, /【刚才那段对话】/, '要明确标出这是刚才那段对话');
  assert.match(fnBody, /if \(consume\)/, '要有 consume 开关（debug 不消费）');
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

function historyStore() {
  const { dir, store } = tmpStore();
  const file = path.join(dir, REVIEW_STORE_FILE);
  const pages = Array.from({ length: 205 }, (_, i) => reviewAnchor.normalizeReviewPage({
    id: `rv-${i + 1}`, title: `第${i + 1}页`, body: `正文${i + 1}`, at: T0 + i,
  }).page);
  fs.writeFileSync(file, JSON.stringify({ version: 1, pages }));
  return { store, file, pages };
}

function assertStoreFailure(result) {
  assert.equal(result.ok, false);
  assert.match(result.code, /\S/);
  assert.match(result.hint, /\S/);
}

test('打开、挂原文、写第 206 页都保留全册；读取、检索、打开只看最近 200 页', () => {
  const { store, file, pages } = historyStore();
  const check = () => {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')).pages;
    assert.equal(saved.length, pages.length);
    assert.deepEqual(saved, pages);
    const ids = pages.slice(-200).map((p) => p.id);
    assert.deepEqual(store.load().map((p) => p.id), ids);
    assert.deepEqual(store.docs().map((p) => p.id), ids);
    assert.equal(store.open({ id: pages.at(-201).id }).ok, false);
    assert.equal(store.open({ title: pages.at(-201).title }).ok, false);
  };
  const latest = pages.at(-1);
  assert.equal(store.open({ id: latest.id }, { now: T0 + 300 }).ok, true);
  latest.openCount = 1;
  latest.lastOpenedAt = T0 + 300;
  check();
  assert.equal(store.attachSource({ id: latest.id, sourceText: '原话' }).ok, true);
  latest.sourceText = '原话';
  check();
  const oldestVisible = pages.at(-200);
  assert.equal(store.open({ id: oldestVisible.id }, { now: T0 + 350 }).ok, true);
  oldestVisible.openCount = 1;
  oldestVisible.lastOpenedAt = T0 + 350;
  const next = { id: 'rv-206', title: '第206页', body: '正文206', at: T0 + 400 };
  assert.equal(store.write(next).ok, true);
  pages.push(reviewAnchor.normalizeReviewPage(next).page);
  check();
});

test('窗外同 id 不能覆盖旧页，也不能另写一篇', () => {
  const { store, file, pages } = historyStore();
  const before = fs.readFileSync(file);
  assertStoreFailure(store.write({ id: pages[0].id, title: '改写', body: '新正文' }));
  assert.deepEqual(fs.readFileSync(file), before);
});

test('历史数字编号与字符串同号；既有重号不阻止无关页计数', () => {
  const { store, file, pages } = historyStore();
  pages[0].id = 1;
  pages[1].id = pages[10].id;
  fs.writeFileSync(file, JSON.stringify({ version: 1, pages }));
  assertStoreFailure(store.write({ id: '1', title: '重复', body: '不能写入' }));
  assertStoreFailure(store.attachSource({ id: '1', title: pages[12].title, sourceText: '不应挂到同名页' }));
  assertStoreFailure(store.open({ id: pages[10].id }));
  assert.equal(store.open({ id: pages[12].id }).openCount, 1);
  pages[12].openCount = 1;
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).pages;
  assert.ok(saved[12].lastOpenedAt > 0);
  pages[12].lastOpenedAt = saved[12].lastOpenedAt;
  assert.deepEqual(saved, pages);
});

for (const [kind, raw] of [['坏 JSON', '{"pages":'], ['未知格式', '{"entries":[]}']]) {
  test(`${kind}：拒绝写入，原文件逐字节不变`, () => {
    const { dir, store } = tmpStore();
    const file = path.join(dir, REVIEW_STORE_FILE);
    fs.writeFileSync(file, raw);
    assertStoreFailure(store.write({ title: '新页', body: '正文' }));
    assert.deepEqual(fs.readFileSync(file), Buffer.from(raw));
  });
}

test('打开计数无法保存时不能报成功', () => {
  const { dir, store } = tmpStore();
  assert.equal(store.write({ id: 'rv-1', title: '一页', body: '正文' }).ok, true);
  const brokenFs = { ...fs, writeFileSync() { throw new Error('写入失败'); } };
  const reader = createReviewStore({ fs: brokenFs, path, memoryDir: dir, core: reviewAnchor });
  assertStoreFailure(reader.open({ id: 'rv-1' }));
  assert.equal(store.load()[0].openCount, 0);
});
