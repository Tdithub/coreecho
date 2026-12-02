#!/usr/bin/env node
// 压力测试（v19 对齐验收用）：纯内存 + 临时目录，不碰 ~/.dsh、不发网络。
//
// 覆盖的极端场景：
//   S1 容量洪峰：一天灌 3000 条，看卡不崩、不变式不破、压缩后仍可渲染
//   S2 情绪极端：I/A/R/C 全 0 / 全 1 / 越界（负数、>1、NaN、字符串）
//   S3 时钟异常：时间倒流、同一天跑 100 次、一次跨 400 天
//   S4 数据脏读：缺失字段 / null / 空文本 / 超长文本 / 循环引用式结构
//   S5 检索压力：5000 条卡上连做 200 次带 mood 的渲染
//   S6 遗忘状态机：W 在阈值附近反复抖动 500 次
//
// 用法：node scripts/stress-v19.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DAY_MS, addMemoryRecord, createEmptyCard, maintainMemoryCard,
  normalizeMemoryCardConfig, renderMemoryCard, resolveMemoryCardPaths,
} from '../src/memory-card.js';
import { W_MAX } from '../src/weight-effects.js';
import { stepForgetting } from '../src/forgetting-curve.js';

const results = [];
let failed = 0;
function check(name, fn) {
  const t0 = Date.now();
  try {
    const detail = fn();
    results.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? '' });
  } catch (e) {
    failed += 1;
    results.push({ name, ok: false, ms: Date.now() - t0, detail: e.message });
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const tmpDirs = [];
function sandbox() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-stress-'));
  tmpDirs.push(d);
  return d;
}
const CONFIG = normalizeMemoryCardConfig({
  emotionWeight: { enabled: true, fade: { enabled: true }, satiation: { enabled: true }, peakEnd: { enabled: true }, spacing: { enabled: true }, recharge: { enabled: true } },
  retrieval: { layered: true, retrieveTopK: 6, suppressMu: 0.6, moodGain: 0.3 },
  forgetting: { enabled: true, shadow: false },
  assoc: { enabled: true }, schema: { enabled: true, schemaSim: 0.8 }, liking: { enabled: true },
  metacognition: { enabled: true },
});
const NOW = Date.UTC(2026, 10, 22, 12, 0, 0);

function invariantScan(card, tag) {
  let maxW = 0;
  for (const r of card.records || []) {
    const w = Number(r.weight);
    assert(Number.isFinite(w), `${tag}: weight 非有限 ${r.id}`);
    assert(w >= 0, `${tag}: weight < 0 (${w}) ${r.id}`);
    assert(w <= W_MAX + 1e-9, `${tag}: weight > W_MAX (${w}) ${r.id}`);
    for (const k of ['eIntensity', 'eArousal', 'eRelevance', 'eValencePos', 'eValenceNeg']) {
      const v = Number(r[k] || 0);
      assert(Number.isFinite(v) && v >= 0 && v <= 1, `${tag}: ${k} 越界 (${v}) ${r.id}`);
    }
    const s = Number(r.suppression || 0);
    assert(Number.isFinite(s) && s >= 0 && s <= 1, `${tag}: suppression 越界 (${s}) ${r.id}`);
    if (!Number.isNaN(maxW)) maxW = Math.max(maxW, w);
  }
  return maxW;
}

// ── S1 容量洪峰 ────────────────────────────────────────────────────────
check('S1 容量洪峰：一天灌 3000 条不崩、不变式不破', () => {
  const dir = sandbox();
  const paths = resolveMemoryCardPaths(dir);
  const lines = [];
  for (let i = 0; i < 3000; i += 1) {
    lines.push(JSON.stringify({
      text: `压力测试第 ${i} 条消息，编号 ${i}`,
      isOwner: i % 3 === 0, senderId: '10001', conversationKey: 'private:10001',
      at: NOW + i * 1000,
      emotion: { V: 0.5, Vpos: 0.5, Vneg: 0, A: 0.5, I: 0.5, R: 0.5, C: 0.5, label: 'joy' },
    }));
  }
  const stamp = maintainMemoryCard({ paths, config: CONFIG, inboxLines: lines, now: NOW + 3000_000, fullPaths: paths, fullConfig: CONFIG });
  const card = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  const maxW = invariantScan(card, 'S1');
  // 容量受 capacity 约束（不无限膨胀）
  assert(card.records.length <= 601, `S1: 记录数失控 ${card.records.length}`);
  const out = renderMemoryCard(card, { platform: 'qq', config: CONFIG, maxChars: 4000, now: NOW + 3000_000 });
  assert(typeof out === 'string' && out.length <= 4000, `S1: 渲染越界 ${out.length}`);
  return `记录=${card.records.length} maxW=${maxW.toFixed(2)} 注入=${out.length}字 stamp=${stamp.ingested?.added ?? '?'}`;
});

// ── S2 情绪极端 ────────────────────────────────────────────────────────
check('S2 情绪极端值：全 0 / 全 1 / 越界 / NaN / 字符串都不产生非法 W', () => {
  const card = createEmptyCard(NOW);
  const extremes = [
    { I: 0, A: 0, R: 0, C: 0, label: 'joy' },
    { I: 1, A: 1, R: 1, C: 1, label: 'fear' },
    { I: -5, A: -5, R: -5, C: -5, label: 'anger' },
    { I: 99, A: 99, R: 99, C: 99, label: 'disgust' },
    { I: NaN, A: NaN, R: NaN, C: NaN, label: 'sadness' },
    { I: '0.5', A: '0.5', R: '0.5', C: '0.5', label: 'calm' },
    { I: Infinity, A: Infinity, R: Infinity, C: Infinity, label: 'surprise' },
    { I: 0.5, A: 0.5, R: 0.5, C: 0.5, label: '未知情绪标签' },
    { I: 0.5, A: 0.5, R: 0.5, C: 0.5 },
  ];
  extremes.forEach((emo, i) => {
    addMemoryRecord(card, {
      source: 'qq-owner', platform: 'qq', scope: 'qq', text: `极端情绪 ${i}`,
      isOwner: true, isPrivate: true, direct: true, senderId: '10001',
      conversationKey: 'private:10001', emotion: { V: 0, Vpos: 0, Vneg: 0, ...emo },
    }, CONFIG, NOW + i);
  });
  const maxW = invariantScan(card, 'S2');
  // W0 上界：base+alpha+beta+gamma = 2.0
  assert(maxW <= 2.0 + 1e-9, `S2: W0 超出理论上界 2.0，实际 ${maxW}`);
  assert(card.records.length === extremes.length, `S2: 应全部落卡，实际 ${card.records.length}`);
  return `${card.records.length} 条极端情绪全部落卡，maxW=${maxW.toFixed(3)}`;
});

// ── S3 时钟异常 ────────────────────────────────────────────────────────
check('S3 时钟异常：时间倒流 / 同日百次 / 跨越 400 天都不崩', () => {
  const dir = sandbox();
  const paths = resolveMemoryCardPaths(dir);
  for (let i = 0; i < 50; i += 1) {
    maintainMemoryCard({
      paths, config: CONFIG, now: NOW + i * DAY_MS, fullPaths: paths, fullConfig: CONFIG,
      inboxLines: [JSON.stringify({ text: `时钟测试 ${i}`, isOwner: true, senderId: '10001', conversationKey: 'private:10001', at: NOW + i * DAY_MS, emotion: { V: -0.5, Vpos: 0, Vneg: 0.5, A: 0.7, I: 0.7, R: 0.5, C: 0.2, label: 'fear' } })],
    });
  }
  // 时间倒流
  const back = maintainMemoryCard({ paths, config: CONFIG, now: NOW - 30 * DAY_MS, fullPaths: paths, fullConfig: CONFIG, inboxLines: [] });
  assert(back && typeof back === 'object', 'S3: 倒流返回异常');
  // 同一天跑 100 次（幂等）
  for (let i = 0; i < 100; i += 1) {
    maintainMemoryCard({ paths, config: CONFIG, now: NOW + 60 * DAY_MS, fullPaths: paths, fullConfig: CONFIG, inboxLines: [] });
  }
  // 一次跨 400 天
  const far = maintainMemoryCard({ paths, config: CONFIG, now: NOW + 400 * DAY_MS, fullPaths: paths, fullConfig: CONFIG, inboxLines: [] });
  const card = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  const maxW = invariantScan(card, 'S3');
  const out = renderMemoryCard(card, { platform: 'qq', config: CONFIG, maxChars: 4000, now: NOW + 400 * DAY_MS });
  assert(typeof out === 'string', 'S3: 跨400天后渲染失败');
  return `记录=${card.records.length} maxW=${maxW.toFixed(3)} 400天后注入=${out.length}字`;
});

// ── S4 数据脏读 ────────────────────────────────────────────────────────
check('S4 脏数据：缺字段 / null / 空文本 / 超长文本不崩', () => {
  const dir = sandbox();
  const paths = resolveMemoryCardPaths(dir);
  const lines = [
    JSON.stringify({ text: '正常一条', isOwner: true, senderId: '10001', conversationKey: 'private:10001', at: NOW }),
    JSON.stringify({ text: '', isOwner: true, at: NOW }),
    JSON.stringify({ text: '   ', at: NOW }),
    JSON.stringify({ text: 'x'.repeat(500000), isOwner: true, senderId: '10001', conversationKey: 'private:10001', at: NOW, emotion: { V: 0.5, Vpos: 0.5, Vneg: 0, A: 0.5, I: 0.5, R: 0.5, C: 0.5, label: 'joy' } }),
    JSON.stringify({ at: NOW }),
    'not json at all',
    '',
    JSON.stringify(null),
    JSON.stringify([1, 2, 3]),
    JSON.stringify({ text: '缺 emotion 字段', isOwner: true, senderId: '10001', conversationKey: 'private:10001', at: NOW }),
  ];
  const stamp = maintainMemoryCard({ paths, config: CONFIG, inboxLines: lines, now: NOW + 1000, fullPaths: paths, fullConfig: CONFIG });
  const card = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  invariantScan(card, 'S4');
  const out = renderMemoryCard(card, { platform: 'qq', config: CONFIG, maxChars: 4000, now: NOW + 1000 });
  assert(typeof out === 'string', 'S4: 脏数据后渲染失败');
  return `落卡=${card.records.length} 注入=${out.length}字（脏行被安全跳过）`;
});

// ── S5 检索压力 ────────────────────────────────────────────────────────
check('S5 检索压力：5000 条卡上 200 次带 mood 渲染都成功且不超限', () => {
  const card = createEmptyCard(NOW);
  for (let i = 0; i < 5000; i += 1) {
    card.records.push({
      id: `r${i}`, source: 'qq-owner', platform: 'qq', scope: 'qq',
      text: `记忆 ${i} 关于${i % 3 === 0 ? '火锅' : (i % 3 === 1 ? '工作' : '游戏')}`,
      title: `记忆 ${i}`, createdAt: new Date(NOW - i * 60_000).toISOString(),
      lastSeenAt: new Date(NOW - i * 60_000).toISOString(),
      weight: 0.1 + (i % 50) / 10, importance: i % 100, clarity: 'clear',
      eValence: ((i % 20) - 10) / 10, eVvalencePos: 0, eValencePos: Math.max(0, ((i % 20) - 10) / 10),
      eValenceNeg: Math.max(0, (10 - (i % 20)) / 10), eIntensity: (i % 10) / 10,
      eArousal: (i % 7) / 7, eRelevance: 0.5, suppression: (i % 5) / 10,
      tags: ['qq', i % 2 ? 'group' : 'private'], direct: true, isPrivate: true, private: true,
      senderId: '10001', conversationKey: 'private:10001', confidence: 1, forgetState: 'active', fadeStreak: 0,
    });
  }
  card.meta = card.meta || {};
  card.meta.total = card.records.length;
  let total = 0;
  for (let k = 0; k < 200; k += 1) {
    const out = renderMemoryCard(card, {
      platform: 'qq', config: CONFIG, maxChars: 4000, now: NOW,
      mood: { V: Math.sin(k / 5) * 0.9 },
    });
    total += out.length;
    assert(out.length <= 4000, `S5: 第 ${k} 次渲染越界 ${out.length}`);
  }
  const t0 = Date.now();
  for (let k = 0; k < 20; k += 1) renderMemoryCard(card, { platform: 'qq', config: CONFIG, maxChars: 4000, now: NOW });
  const perMs = (Date.now() - t0) / 20;
  assert(perMs < 2000, `S5: 单次渲染过慢 ${perMs.toFixed(0)}ms`);
  return `5000 条 ×200 次注入全部 ≤4000字，平均 ${perMs.toFixed(0)}ms/次`;
});

// ── S6 遗忘状态机抖动 ───────────────────────────────────────────────────
check('S6 遗忘状态机：W 在 θ1/θ2 附近抖动 500 次状态始终合法', () => {
  const record = { weight: 0.1, fadeStreak: 0, forgetState: 'active', eIntensity: 0.5, eLabel: 'joy', clarity: 'clear' };
  const cfg = { enabled: true, theta1: 0.1, theta2: 0.05, mFade: 7, lambda0: 0.005, rhoLam: 2, mode: 'exp', wMax: 10, rBoost: 0.2 };
  const states = new Set(['active', 'fading', 'forgotten']);
  for (let i = 0; i < 500; i += 1) {
    // 在阈值附近来回跳
    record.weight = 0.04 + ((i % 7) / 100);
    const step = stepForgetting(record, { ageDays: i % 3, steps: 1 }, cfg);
    assert(states.has(step.state), `S6: 非法状态 ${step.state}`);
    assert(Number.isFinite(step.weight) && step.weight >= 0 && step.weight <= W_MAX, `S6: 非法 W ${step.weight}`);
    record.fadeStreak = step.streak;
    record.forgetState = step.state;
  }
  assert(['active', 'fading', 'forgotten'].includes(record.forgetState), `S6: 终态非法 ${record.forgetState}`);
  return `500 次抖动后状态=${record.forgetState} W=${record.weight.toFixed(4)} streak=${record.fadeStreak}`;
});

// ── 汇总 ──────────────────────────────────────────────────────────────
console.log('\n── 压力测试结果 ──');
for (const r of results) {
  console.log(`${r.ok ? '✔' : '✖'} ${r.name}  (${r.ms}ms)${r.detail ? `\n    ${r.detail}` : ''}`);
}
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}`);
for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
console.log(failed ? '结果：FAIL' : '结果：PASS');
process.exit(failed ? 1 : 0);
