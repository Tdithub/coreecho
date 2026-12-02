// test-emotion-fade.mjs — 情绪记忆的动态衰减（fading affect bias）。
//
// 守「负性情绪比正性淡得更快」这条规则的两个转折点：
//   1. 速率表：哪个 label 用哪个每日消退速率、认不出的 label 走 unknown、rate 夹取；
//   2. 每天只跑一次、关掉时零开销、I/V⁺/V⁻ 同步衰减、eValence 重算、weight 用「当前 I」重算。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import {
  createEmptyCard,
  emotionFadeRate,
  maintainMemoryCard,
  normalizeEmotionFade,
  normalizeMemoryCardConfig,
  refreshEmotionFade,
  resolveMemoryCardPaths,
} from '../src/memory-card.js';

const temps = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emotion-fade-test-'));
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

function near(actual, expected, eps = 1e-9) {
  assert.ok(Math.abs(actual - expected) < eps, `${actual} 应约等于 ${expected}`);
}

/** 手写一条「3 天前、情绪明确」的记录。情绪字段给确定值，断言衰减的精确数字。 */
function emotionRecord(extra = {}) {
  return {
    id: 'mem_fade',
    text: '一件带情绪的事',
    importance: 50,
    tags: [],
    recallCount: 0,
    clarity: 'clear',
    createdAt: new Date(NOW - 3 * DAY).toISOString(),
    lastSeenAt: new Date(NOW - 3 * DAY).toISOString(),
    conversationKey: 'private:2021116102',
    senderId: '2021116102',
    eLabel: '负面',
    eIntensity: 1,
    eValencePos: 0.2,
    eValenceNeg: 0.8,
    eValence: -0.6,
    eArousal: 0.5,
    eRelevance: 0.7,
    eControl: 0.3,
    affectL: 1,
    weight: 3.5,
    weightAt: new Date(NOW).toISOString(),
    suppression: 0,
    ...extra,
  };
}

const ON = { emotionWeight: { fade: { enabled: true } } };

test('normalizeEmotionFade：默认关、rate 夹取、rates 只认默认表里的 label', () => {
  const d = normalizeEmotionFade({});
  assert.equal(d.enabled, false, '默认必须关（开了会每天改写情绪字段与检索偏置）');
  assert.equal(d.rates['正面'], 0.003);
  assert.equal(d.rates['负面'], 0.010, '负性消退更快');
  assert.equal(d.rates['冲突'], 0.010);
  assert.equal(d.unknown, 0.006);

  // rate 夹 [0, 0.2]，越界回落默认
  assert.equal(normalizeEmotionFade({ enabled: true }).enabled, true);
  assert.equal(normalizeEmotionFade({ unknown: 5 }).unknown, 0.006, '越界回落默认，不夹成 0.2');
  assert.equal(normalizeEmotionFade({ unknown: 0.05 }).unknown, 0.05);
  // rates 只认默认表已有 label：未知 key 被忽略，不会进结果
  const wild = normalizeEmotionFade({ rates: { '负面': 0.2, '狂喜': 0.001, '正面': -1 } });
  assert.equal(wild.rates['负面'], 0.2);
  assert.equal(wild.rates['正面'], 0.003, '越界回落默认');
  assert.equal('狂喜' in wild.rates, false, '默认表没有的 label 不新增');
});

test('emotionFadeRate：映射、unknown、空 label', () => {
  const d = normalizeEmotionFade({});
  assert.equal(emotionFadeRate('负面', d), 0.010);
  assert.equal(emotionFadeRate('正面', d), 0.003);
  assert.equal(emotionFadeRate('混合', d), 0.006);
  assert.equal(emotionFadeRate('不存在的 label', d), d.unknown, '认不出走 unknown');
  assert.equal(emotionFadeRate('', d), d.unknown, '空 label 走 unknown');
  assert.equal(emotionFadeRate(undefined, d), d.unknown);
});

test('refreshEmotionFade：关掉时一个字段都不碰', () => {
  const card = createEmptyCard(NOW);
  card.records = [emotionRecord()];
  const before = JSON.stringify(card.records[0]);
  const out = refreshEmotionFade(card, {}, NOW);
  assert.deepEqual(out, { changed: 0, faded: 0 });
  assert.equal(JSON.stringify(card.records[0]), before, '关掉时情绪字段原样');
  assert.equal(card.lastFadeDate, '', '关掉时连 lastFadeDate 都不写');
});

test('refreshEmotionFade：每天只跑一次（幂等）', () => {
  const card = createEmptyCard(NOW);
  card.records = [emotionRecord()];
  const first = refreshEmotionFade(card, ON, NOW);
  assert.equal(first.faded, 1);
  assert.equal(card.lastFadeDate, '2026-11-18');
  const again = refreshEmotionFade(card, ON, NOW);
  assert.deepEqual(again, { changed: 0, faded: 0 }, '同一天第二次不该再衰减');
});

test('refreshEmotionFade：负性比正性淡得快、V⁺/V⁻ 同步、eValence 重算', () => {
  const card = createEmptyCard(NOW);
  card.records = [
    emotionRecord({ id: 'neg', eLabel: '负面', eIntensity: 1, eValencePos: 0.2, eValenceNeg: 0.8, eValence: -0.6 }),
    emotionRecord({ id: 'pos', eLabel: '正面', eIntensity: 1, eValencePos: 0.8, eValenceNeg: 0.2, eValence: 0.6 }),
  ];
  const out = refreshEmotionFade(card, ON, NOW);
  assert.equal(out.faded, 2);
  const neg = card.records.find((r) => r.id === 'neg');
  const pos = card.records.find((r) => r.id === 'pos');
  // 负面 rate 0.010：保留 0.99
  near(neg.eIntensity, 0.99);
  near(neg.eValencePos, 0.198);
  near(neg.eValenceNeg, 0.792);
  near(neg.eValence, 0.198 - 0.792, 1e-6);
  // 正面 rate 0.003：保留 0.997 —— 比负面淡得慢
  near(pos.eIntensity, 0.997);
  near(pos.eValencePos, 0.7976);
  near(pos.eValenceNeg, 0.1994);
  near(pos.eValence, 0.7976 - 0.1994, 1e-6);
  assert.ok(neg.eIntensity < pos.eIntensity, '负性消退必须比正性快');
});

test('refreshEmotionFade：weight 用「当前 I」重算', () => {
  const card = createEmptyCard(NOW);
  // weight 故意设一个异常值；衰减后必须被 computeWeight0 按衰减后的 I 重算，而不是留 999。
  card.records = [emotionRecord({ eLabel: '负面', eIntensity: 1, weight: 999 })];
  refreshEmotionFade(card, ON, NOW);
  const r = card.records[0];
  assert.notEqual(r.weight, 999, 'weight 必须被重算（文档：λ 用当前 I）');
  assert.ok(Number.isFinite(r.weight) && r.weight < 999);
  assert.ok(r.weightAt, '重算要留时间戳');
  // I 被衰减到 0.99，weight 应随之下降：与「不衰减」的参照比
  const ref = createEmptyCard(NOW);
  ref.records = [emotionRecord({ eLabel: '中性', eIntensity: 1, weight: 999 })];
  refreshEmotionFade(ref, { emotionWeight: { fade: { enabled: true, rates: { '负面': 0, '正面': 0, '约定': 0, '中性': 0, '混合': 0, '冲突': 0 } } } }, NOW);
  const rRef = ref.records[0];
  assert.ok(rRef.weight > r.weight, 'I 越高 weight 越高（alpha>0），证明 weight 确实跟着 I 走');
});

test('maintainMemoryCard 接线：fade 返回条数、落盘、同一天不反复写', () => {
  const memoryDir = tempDir();
  fs.mkdirSync(memoryDir, { recursive: true });
  const paths = resolveMemoryCardPaths(memoryDir);
  const card = createEmptyCard(NOW);
  card.records = [emotionRecord()];
  fs.writeFileSync(paths.json, JSON.stringify(card, null, 2), 'utf8');

  const out = maintainMemoryCard({ paths, config: ON, now: NOW });
  assert.equal(out.fade, 1, '本轮衰减 1 条');
  const raw = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  assert.ok(raw.records[0].eIntensity < 1, '衰减要落盘');
  assert.equal(raw.lastFadeDate, '2026-11-18');

  const second = maintainMemoryCard({ paths, config: ON, now: NOW + 60 * 1000 });
  assert.equal(second.fade, 0, '同一天（60 秒后）不反复衰减');
});

test('白名单：fade 读得到、默认关、只有显式 true 才开', () => {
  assert.equal(normalizeMemoryCardConfig({}).emotionWeight.fade.enabled, false);
  assert.equal(normalizeMemoryCardConfig({ emotionWeight: { fade: { enabled: true } } }).emotionWeight.fade.enabled, true);
  assert.equal(normalizeMemoryCardConfig({ emotionWeight: { fade: { enabled: 'yes' } } }).emotionWeight.fade.enabled, false, '只有显式 true 才算打开');
  assert.equal(normalizeMemoryCardConfig({ emotionWeight: { fade: { rates: { '负面': 0.02 } } } }).emotionWeight.fade.rates['负面'], 0.02, '自定义速率要读得到');
});
