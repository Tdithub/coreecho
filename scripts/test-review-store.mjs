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

test('接线：桥接真的会算锚点块、默认关时不读盘', () => {
﻿// [localpatch:anchor-meta] 接线断言：桥接真的会算锚点块、且默认关时不读盘。
// 这条不测「块里有几行」，只测「线接上了没有」——否则 store 再好也永远不被调用。
const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
assert.match(bridgeSrc, /function reviewPromptBlock\(\)/, '缺少 reviewPromptBlock');
assert.match(bridgeSrc, /const reviewText = reviewPromptBlock\(\);/, 'texts 里没接 review 档');
assert.match(bridgeSrc, /reviewStoreSingleton\.anchors\(\{ records: \[\], config: reviewCfg, now \}\)/, '没走 store.anchors');
assert.match(bridgeSrc, /if \(reviewCfg\.enabled === true\)/, '没有 review.enabled 开关（灰度纪律）');
assert.match(bridgeSrc, /\[b\.persona, b\.misc, b\.skills, b\.review, b\.tools, b\.memory\]/, 'joinBlocks 没带上 review 档');
});
