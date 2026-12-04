#!/usr/bin/env node
// 30 天离线模拟（v19 对齐验收用）：
//   纯内存 + 临时目录，不碰 ~/.dsh、不发网络、不发消息。
//   每天：灌入一批聊天事件 → maintainMemoryCard（情绪衰减 / 遗忘 / 图式 / 检索注入）
//   → 记录指标 → 断言不变式。
//
// 用法：node scripts/simulate-v19-30d.mjs [--days 30] [--seed 20261122] [--verbose]
//
// 设计依据（v19 文稿）：
//   §4.1 W0 三项非负 + n_same 饱和 + W 上界
//   §6.2 抑制用 Avo
//   §29 情绪一致只走「滤镜」，不再有静态 kappa 偏置
//   §17 负性情绪消退更快（fading affect bias）

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DAY_MS, addMemoryRecord, createEmptyCard, maintainMemoryCard, normalizeMemoryCardConfig,
  renderMemoryCard, resolveMemoryCardPaths,
} from '../src/memory-card.js';
import { W_MAX } from '../src/weight-effects.js';

// ── 参数 ──────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const DAYS = Math.max(1, Math.min(365, Number(argOf('days', 30)) || 30));
const SEED = Number(argOf('seed', 20261122)) || 20261122;
// [localpatch:v23] 卡片容量：默认沿用 normalizeMemoryCardConfig 的 600；
//   实机是 2000，长跑要用 --maxRecords 2000 才贴近真实触顶时间。
const MAX_RECORDS = Math.max(0, Number(argOf('maxRecords', 0)) || 0);
// [localpatch:v23] 每天新事件条数：默认 8~14（原压测口径）；
//   --perDay N 用来贴实机流量（本机真卡 28 天 2000 条 ≈ 71/天）。
const PER_DAY = Math.max(0, Number(argOf('perDay', 0)) || 0);
const VERBOSE = args.includes('--verbose');

// ── 确定性 PRNG（mulberry32），让模拟可复现 ─────────────────────────────
function mulberry32(a) {
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(SEED);
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const range = (lo, hi) => lo + rnd() * (hi - lo);

// ── 语料：覆盖七类情绪 + 中性 + 重复同主题（触发 n_same / 图式）────────────
const THEMES = [
  { tag: 'food', lines: ['和主人一起吃火锅，特别开心', '今天又吃了那家火锅，还是很香', '火锅吃多了有点腻', '主人带我去吃新开的火锅店'] },
  { tag: 'work', lines: ['主人今天加班到很晚，很累', '工作上的事有点烦', '主人说项目终于上线了，松了口气', '又开会开了一下午'] },
  { tag: 'pet', lines: ['主人摸摸我的头，好温暖', '今天被主人凶了一句，有点难过', '主人夸我可爱', '想主人了'] },
  { tag: 'game', lines: ['主人打游戏输了很生气', '一起打空洞骑士，卡在同一个 boss', '游戏通关了，超开心', '手柄又漂移了，烦'] },
  { tag: 'scare', lines: ['半夜听到奇怪的声音，有点害怕', '差点被吓到', '做了个噩梦，心跳很快', '看到一只大虫子，恶心'] },
  { tag: 'daily', lines: ['今天天气不错', '在楼下散了个步', '买了个新杯子', '睡了很久'] },
  { tag: 'plan', lines: ['和主人约好周末去看电影', '说好明天早点睡', '计划下个月去旅行', '约定要一起学做饭'] },
];
const EMOTION_CYCLE = ['joy', 'calm', 'anger', 'sadness', 'fear', 'disgust', 'surprise', '中性'];

function makeEvent(day, seq) {
  const theme = pick(THEMES);
  const text = pick(theme.lines);
  const label = pick(EMOTION_CYCLE);
  const isNeutral = label === '中性';
  // 情绪维度：非负，且 A 与 I 独立（v19 要求；A 可高于 I）
  const I = isNeutral ? range(0, 0.15) : range(0.25, 0.95);
  const A = isNeutral ? range(0, 0.2) : range(0.15, 0.98);
  const R = range(0.3, 0.9);
  const C = range(0.1, 0.9);
  const sign = ['joy', 'calm'].includes(label) ? 1 : (['anger', 'sadness', 'fear', 'disgust'].includes(label) ? -1 : 0);
  const Vpos = sign > 0 ? I : 0;
  const Vneg = sign < 0 ? I : 0;
  const at = DAY0 + day * DAY_MS + seq * (DAY_MS / 50);
  return {
    text,
    isOwner: rnd() < 0.55,
    senderId: '10001',
    conversationKey: 'private:10001',
    at,
    emotion: {
      V: (Vpos - Vneg),
      Vpos, Vneg, A, I, R, C,
      label,
    },
  };
}

// ── 初始化 ────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coreecho-sim-'));
const paths = resolveMemoryCardPaths(tmp);
const DAY0 = Date.UTC(2026, 10, 1, 1, 0, 0); // 2026-11-01 01:00 UTC

// 生产参数（尽量贴近运行时 config.json 里我们决定「开」的那一档）
const CONFIG = normalizeMemoryCardConfig({
  emotionWeight: {
    enabled: true,
    fade: { enabled: true },
    satiation: { enabled: true },
    peakEnd: { enabled: true },
    spacing: { enabled: true },
    recharge: { enabled: true },
  },
  retrieval: { layered: true, retrieveTopK: 6, suppressMu: 0.6, moodGain: 0.3 },
  // [localpatch:v22-alignment] §32 自发回想也全开进模拟（确定性 rng 在模块外，spontaneous
  //   只读内存态，不影响持久化数据）。
  spontaneity: { enabled: true },
  forgetting: { enabled: true, shadow: false },
  assoc: { enabled: true },
  schema: { enabled: true, schemaSim: 0.8 },
  liking: { enabled: true },
  metacognition: { enabled: true },
  rerank: { enabled: true },
  reconsolidation: { enabled: true },
});
if (MAX_RECORDS) CONFIG.maxRecords = MAX_RECORDS;

const metrics = {
  days: [],
  violations: [],
  peakRecords: 0,
  totalAdded: 0,
  totalEvicted: 0,
  totalForgotten: 0,
  totalFading: 0,
};
function violation(msg) { metrics.violations.push(`[day ${metrics.days.length + 1}] ${msg}`); }

// ── 主循环 ────────────────────────────────────────────────────────────
console.log(`${DAYS} 天模拟：days=${DAYS} seed=${SEED} maxRecords=${CONFIG.maxRecords}${PER_DAY ? ` perDay≈${PER_DAY}` : ''} tmp=${tmp}`);
console.log(`配置：emotionWeight/fade/satiation/peakEnd/spacing/recharge 全开，forgetting 实跑，assoc/schema/liking/metacognition 开`);

// 累积「已进卡」的事件，供后续天次重复提及（触发间隔/回冲/检索）
let backlog = [];
let prevRecords = 0;

for (let day = 0; day < DAYS; day += 1) {
  const now = DAY0 + day * DAY_MS + 20 * 3600_000; // 每天 20:00 维护
  const inboxLines = [];
  // 每天 8~14 条新事件（--perDay N 时改为 N×[0.7,1.3]，贴实机流量）
  const nNew = PER_DAY
    ? Math.max(1, Math.round(range(PER_DAY * 0.7, PER_DAY * 1.3)))
    : Math.floor(range(8, 15));
  for (let i = 0; i < nNew; i += 1) {
    const ev = makeEvent(day, i);
    inboxLines.push(JSON.stringify(ev));
    backlog.push(ev);
  }
  // 5~10% 概率重复提及旧事（触发 touch / spacing / recharge / 检索命中）
  const nMention = Math.floor(range(1, 4));
  for (let i = 0; i < nMention && backlog.length; i += 1) {
    const old = pick(backlog);
    inboxLines.push(JSON.stringify({ ...old, at: now - 3600_000, text: `${old.text}（又提起）` }));
  }

  const stamp = maintainMemoryCard({
    paths, config: CONFIG, inboxLines, now, fullPaths: paths, fullConfig: CONFIG,
  });
  // [localpatch:v22-alignment] 进卡计数读 maintainMemoryCard 的真实返回：
  //   stamp.qq / stamp.pet / stamp.bili 是三个数字（各自新增条数），
  //   原来读 stamp.ingested?.added 恒为 0 —— 卡在长（记录数确实涨），统计却报「进卡≈0」。
  const addedNow = (Number(stamp.qq) || 0) + (Number(stamp.pet) || 0) + (Number(stamp.bili) || 0);
  metrics.totalAdded += addedNow;

  // 读回卡片资产
  const raw = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
  const records = raw.records || [];
  metrics.peakRecords = Math.max(metrics.peakRecords, records.length);
  // 淘汰事件数：昨天条数 + 今天进卡 - 今天条数（卡片触顶 maxRecords=600 后每天都淘汰）
  metrics.totalEvicted += Math.max(0, prevRecords + addedNow - records.length);
  prevRecords = records.length;

  // ── 不变式检查 ──────────────────────────────────────────────────────
  let maxW = 0;
  let minW = Infinity;
  let neg = 0;
  let overCap = 0;
  let badEmotion = 0;
  let suppressionBad = 0;
  for (const r of records) {
    const w = Number(r.weight);
    if (!Number.isFinite(w)) { violation(`weight 非有限：${r.id}`); continue; }
    if (w < 0) neg += 1;
    if (w > W_MAX + 1e-9) overCap += 1;
    maxW = Math.max(maxW, w);
    minW = Math.min(minW, w);
    // 情绪字段非负
    for (const k of ['eIntensity', 'eArousal', 'eRelevance', 'eValencePos', 'eValenceNeg']) {
      const v = Number(r[k] || 0);
      if (!Number.isFinite(v) || v < 0 || v > 1) badEmotion += 1;
    }
    // 抑制必须 ∈ [0,1]（Avo·(1-C)）
    const s = Number(r.suppression || 0);
    if (!Number.isFinite(s) || s < 0 || s > 1) suppressionBad += 1;
    // 正效价记忆（joy）不应被抑制
    if (r.eLabel === 'joy' && s > 0) violation(`joy 被抑制 s=${s}（${r.id}）`);
  }
  if (neg) violation(`${neg} 条 weight < 0`);
  if (overCap) violation(`${overCap} 条 weight > W_MAX`);
  if (badEmotion) violation(`${badEmotion} 个非负情绪字段越界`);
  if (suppressionBad) violation(`${suppressionBad} 条 suppression 越界`);

  // ── 检索注入：必须能渲染、不崩、有条数上限 ─────────────────────────────
  let rendered = '';
  let report = {};
  try {
    rendered = renderMemoryCard(raw, {
      platform: 'qq', config: CONFIG, maxChars: 4000, now, report,
      mood: { V: Math.sin(day / 3) * 0.8 }, // 每天心境不同，压测滤镜
    });
  } catch (e) {
    violation(`renderMemoryCard 抛错：${e.message}`);
  }
  const layeredCount = (report.layeredIds || []).length;
  // [localpatch:v22-alignment] §32 自发回想统计：模拟期间到底「忽然想起」了几次。
  //   不做断言（概率事件，30 天可能一次都不中），但必须可见——否则「开了跟没开一样」看不出来。
  if (report.spontaneous) {
    metrics.spontaneous = metrics.spontaneous || { rolls: 0, fired: 0, reasons: {} };
    metrics.spontaneous.rolls += 1;
    const rsn = report.spontaneous.reason || 'unknown';
    metrics.spontaneous.reasons[rsn] = (metrics.spontaneous.reasons[rsn] || 0) + 1;
    if (report.spontaneous.fired === true) metrics.spontaneous.fired += 1;
  }
  // 检索层上限 = retrieveTopK + 联想扩散 spreadTopN（§5 传播激活会把强关联邻居一并带出）
  const layerCap = (CONFIG.retrieval?.retrieveTopK ?? 6) + (CONFIG.assoc?.spreadTopN ?? 4);
  if (layeredCount > layerCap) violation(`检索层超过上限 ${layerCap}：${layeredCount}`);

  const stale = records.filter((r) => r.forgetState === 'forgotten').length;
  const fading = records.filter((r) => r.forgetState === 'fading').length;
  // [localpatch:v23] 可淘汰池：pinned / isInitial / owner 重要 之外的那部分。
  //   实机 2000 条里只有 390 条（19.5%）可淘汰；模拟里这个比例决定「触顶后挤得动多少」。
  const evictable = records.filter((r) => !r.pinned && !r.isInitial).length;
  const initial = records.filter((r) => r.isInitial).length;
  metrics.totalForgotten = Math.max(metrics.totalForgotten, stale);
  metrics.totalFading = Math.max(metrics.totalFading, fading);

  metrics.days.push({
    day: day + 1,
    records: records.length,
    maxW: Math.round(maxW * 1000) / 1000,
    minW: minW === Infinity ? 0 : Math.round(minW * 1000) / 1000,
    fading, forgotten: stale, layeredCount,
    renderedChars: rendered.length,
    hydrated: addedNow,
    evictable, initial,
  });

  if (VERBOSE || day === 0 || day === DAYS - 1) {
    const d = metrics.days[metrics.days.length - 1];
    console.log(`day ${String(d.day).padStart(3)}  记录=${String(d.records).padStart(4)}  W=[${d.minW},${d.maxW}]  fading=${d.fading} forgotten=${d.forgotten}  注入=${d.layeredCount}条/${d.renderedChars}字  进卡=${d.hydrated}  可淘汰=${d.evictable}`);
  }
  // 月度快照：一年模拟只看首尾会漏掉「什么时候触顶、什么时候开始挤掉旧记忆」
  if ((day + 1) % 30 === 0 || day === DAYS - 1) {
    const d = metrics.days[metrics.days.length - 1];
    console.log(`  ── 第 ${d.day} 天：记录=${d.records} 累计进卡=${metrics.totalAdded} 累计淘汰=${metrics.totalEvicted} 初始=${d.initial} 可淘汰=${d.evictable}（${((d.evictable / Math.max(1, d.records)) * 100).toFixed(1)}%） fading=${d.fading} forgotten=${d.forgotten} 注入=${d.layeredCount}条/${d.renderedChars}字`);
  }
}

// ── 汇总 ──────────────────────────────────────────────────────────────
const last = metrics.days[metrics.days.length - 1];
console.log('\n── 汇总 ──');
console.log(`天数=${DAYS}  最终记录=${last.records}  峰值记录=${metrics.peakRecords}`);
console.log(`最终 W 区间=[${last.minW}, ${last.maxW}]  fading=${last.fading}  forgotten=${last.forgotten}`);
console.log(`模拟期间累计进卡=${metrics.totalAdded}  累计淘汰=${metrics.totalEvicted}`);
console.log(`不变式违规=${metrics.violations.length}`);
// [localpatch:v22-alignment] §32 自发回想：把「忽然想起」的触发情况打出来（概率事件，不断言）。
if (metrics.spontaneous) {
  const sp = metrics.spontaneous;
  const reasons = Object.entries(sp.reasons).map(([k, v]) => `${k}=${v}`).join(' ');
  console.log(`自发回想：机会=${sp.rolls} 触发=${sp.fired}（${reasons}）`);
}
if (metrics.violations.length) {
  for (const v of metrics.violations.slice(0, 20)) console.log('  ✖ ' + v);
  if (metrics.violations.length > 20) console.log(`  …… 还有 ${metrics.violations.length - 20} 条`);
}

// 收尾：清理临时目录（不删除用户数据）
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}

const failed = metrics.violations.length > 0;
console.log(failed ? '\n结果：FAIL' : `\n结果：PASS（${DAYS} 天全绿：无负 W、无越界、无异常抑制、注入未超限）`);
process.exit(failed ? 1 : 0);
