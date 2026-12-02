// [localpatch:forgetting-params-probe] 五个手设参数的只读校准报告（设计稿 P2-6 / W5）
//
// 五个数决定「她多容易被情绪顶到」和「忘掉的东西去哪」：
//   core/forgetting-curve.js:141 unconsciousVn 0.5   —— 负性多强的记录被压抑而不是抹掉
//   core/forgetting-curve.js:142 intrudeBase   0.4   —— 闯入概率的基数 p = clamp01(intrudeBase · mood · (1+Vn))
//   core/forgetting-curve.js:143 extinctionRate 0.1  —— 每次安全回想的消退比例
//   core/forgetting-curve.js:144 reconsolRate  0.05  —— 每次回想的再巩固增幅
//   core/forgetting-curve.js:152 extinctionSafeVn 0.3 —— 消退到多低才算「真的淡了」
// （行号以 2026-12-02 的 core/forgetting-curve.js 为准；ROADMAP §4 要求「任何会改变数据存放位置/
//  阈值语义」都要人工决策点——所以本脚本**只报告不动手**，默认参数一个都不改。）
//
// 它给出的不是「最优参数」，而是三个能一眼看出参数是否离谱的判据：
//   P1 压抑池：记录里 Vn >= unconsciousVn 的占比。这个池子越大，「遗忘」越是变成「压抑」，
//      与 v50「淡下去不是压下去」的命题越冲突；>50% 时该问的是「为什么这么多记录这么负面」，
//      不是继续调高 unconsciousVn。
//   P2 闯入面：Vn >= intrudeBase 的占比。<2% 说明几乎不会被顶到（参数偏高），>40% 说明一半记忆
//      都可能顶上来（参数偏低）。这是**必要条件**不是充分条件——真正的触发还要乘 mood。
//   P3 消退进度：unconscious 记录里 extinctionSafeCount 的分布 + 有多少已到 extinctionReviveCount。
//      全 0 说明消退链路还没被真实跑过（也是 W2 上线后要盯的第一个数）。
//
// 隐私：只打印分位数与计数，不打印任何记忆正文；--samples 时最多印 3 条标题。
//
// 用法：node scripts/probe-forgetting-params.mjs [--file <memory-card.json>] [--json] [--samples]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_FORGETTING_CONFIG } from '../core/forgetting-curve.js';

const CARD_DEFAULT = (() => {
  const base = path.join(os.homedir(), '.dsh', 'coreecho', 'characters');
  try {
    for (const id of fs.readdirSync(base)) {
      const p = path.join(base, id, 'memory', 'memory-card.json');
      if (fs.existsSync(p)) return p;
    }
  } catch { /* 没装过角色卡就走 --file */ }
  return '';
})();

const MOOD_FILE = path.join(os.homedir(), '.dsh', 'coreecho', 'state', 'mood.json');

function parseArgs(argv) {
  const args = { file: process.env.COREECHO_MEMORY_CARD || CARD_DEFAULT, json: false, samples: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) { args.file = argv[i + 1]; i += 1; }
    else if (argv[i] === '--json') { args.json = true; }
    else if (argv[i] === '--samples') { args.samples = true; }
  }
  return args;
}

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function distribution(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return {
    n: sorted.length,
    p50: quantile(sorted, 0.5),
    p90: quantile(sorted, 0.9),
    p99: quantile(sorted, 0.99),
    max: sorted.length ? sorted[sorted.length - 1] : 0,
  };
}

function readMoodStrength(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const v = Number(raw?.V ?? raw?.valence ?? 0);
    const i = Number(raw?.I ?? raw?.intensity ?? 0);
    // mood 强度口径与 core/forgetting-curve.js:477 一致：|V| 与 I 都在 0..1
    return { V: Number.isFinite(v) ? v : 0, I: Number.isFinite(i) ? i : 0, strength: clamp01(Math.abs(Number.isFinite(v) ? v : 0)) };
  } catch {
    return null;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file || !fs.existsSync(args.file)) {
    console.error('找不到记忆卡，用 --file 指定 characters/<id>/memory/memory-card.json');
    return 2;
  }
  const card = JSON.parse(fs.readFileSync(args.file, 'utf8'));
  const records = Array.isArray(card?.records) ? card.records : [];
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const mood = readMoodStrength(MOOD_FILE);

  const vn = records.map((r) => clamp01(r?.eValenceNeg));
  const vp = records.map((r) => clamp01(r?.eValencePos));
  const weight = records.map((r) => Number(r?.weight) || 0);
  const stateCount = new Map();
  for (const r of records) {
    const s = String(r?.forgetState ?? '(空)');
    stateCount.set(s, (stateCount.get(s) || 0) + 1);
  }
  const unconscious = records.filter((r) => r?.forgetState === 'unconscious');
  const safeCounts = unconscious.map((r) => Number(r?.extinctionSafeCount) || 0);
  const safeHist = new Map();
  for (const n of safeCounts) safeHist.set(n, (safeHist.get(n) || 0) + 1);

  const overIntrude = vn.filter((v) => v >= cfg.intrudeBase).length;
  const overUnconscious = vn.filter((v) => v >= cfg.unconsciousVn).length;
  // 闯入概率的上界（mood=1 时）：用来判断「参数组合下 p 能不能到 1」
  const pMax = clamp01(cfg.intrudeBase * 1 * (1 + 1));
  const pAtCurrentMood = mood ? clamp01(cfg.intrudeBase * mood.strength * (1 + 1)) : null;

  const summary = {
    file: args.file,
    records: records.length,
    vn: distribution(vn),
    vp: distribution(vp),
    weight: distribution(weight),
    stateCount: [...stateCount.entries()].sort((a, b) => b[1] - a[1]),
    unconsciousPool: { count: overUnconscious, ratio: records.length ? overUnconscious / records.length : 0 },
    intrudeSurface: { count: overIntrude, ratio: records.length ? overIntrude / records.length : 0 },
    cfg: { unconsciousVn: cfg.unconsciousVn, intrudeBase: cfg.intrudeBase, extinctionRate: cfg.extinctionRate, reconsolRate: cfg.reconsolRate, extinctionSafeVn: cfg.extinctionSafeVn, extinctionReviveCount: cfg.extinctionReviveCount, extinctionReviveVnRatio: cfg.extinctionReviveVnRatio },
    mood, pMax, pAtCurrentMood,
    extinction: {
      unconsciousCount: unconscious.length,
      safeCountHist: [...safeHist.entries()].sort((a, b) => a[0] - b[0]),
      reachedReviveCount: safeCounts.filter((n) => n >= cfg.extinctionReviveCount).length,
    },
  };

  const pct = (x) => (x * 100).toFixed(1) + '%';
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  }
  console.log('遗忘参数校准报告（只读，不改任何参数）');
  console.log('  记忆卡：' + args.file);
  console.log('  记录：' + records.length + ' 条');
  console.log('  Vn 分位：p50 ' + summary.vn.p50.toFixed(3) + ' / p90 ' + summary.vn.p90.toFixed(3) + ' / p99 ' + summary.vn.p99.toFixed(3) + ' / max ' + summary.vn.max.toFixed(3));
  console.log('  Vp 分位：p50 ' + summary.vp.p50.toFixed(3) + ' / p90 ' + summary.vp.p90.toFixed(3) + ' / p99 ' + summary.vp.p99.toFixed(3) + ' / max ' + summary.vp.max.toFixed(3));
  console.log('  权重分位：p50 ' + summary.weight.p50.toFixed(3) + ' / p90 ' + summary.weight.p90.toFixed(3) + ' / max ' + summary.weight.max.toFixed(3));
  console.log('  状态：' + summary.stateCount.map(([k, n]) => k + ' ' + n).join(' · '));
  console.log('');
  console.log('  P1 压抑池（Vn >= unconsciousVn ' + cfg.unconsciousVn + '）：' + summary.unconsciousPool.count + ' 条（' + pct(summary.unconsciousPool.ratio) + '）');
  console.log('  P2 闯入面（Vn >= intrudeBase ' + cfg.intrudeBase + '）：' + summary.intrudeSurface.count + ' 条（' + pct(summary.intrudeSurface.ratio) + '）');
  console.log('     当前心境：' + (mood ? 'V=' + mood.V.toFixed(2) + ' I=' + mood.I.toFixed(2) + ' → 强度 ' + mood.strength.toFixed(2) : '读不到 state/mood.json') + '，此心境下闯入概率 p≈' + (pAtCurrentMood === null ? '?' : pAtCurrentMood.toFixed(3)) + '（mood=1 时上界 ' + pMax.toFixed(3) + '）');
  console.log('  P3 消退：unconscious ' + summary.extinction.unconsciousCount + ' 条，安全计数分布 ' + (summary.extinction.safeCountHist.length ? summary.extinction.safeCountHist.map(([k, n]) => k + '次:' + n).join(' · ') : '（池子里没有记录）') + '，达到上浮门槛(' + cfg.extinctionReviveCount + ') 的 ' + summary.extinction.reachedReviveCount + ' 条');
  console.log('');
  const notes = [];
  if (summary.unconsciousPool.ratio > 0.5) notes.push('压抑池占比 ' + pct(summary.unconsciousPool.ratio) + ' > 50%：先查「为什么这么多记录这么负面」，不要靠调高 unconsciousVn 解决（那是把「压下去」做成终点）。');
  if (summary.intrudeSurface.ratio < 0.02) notes.push('闯入面 ' + pct(summary.intrudeSurface.ratio) + ' < 2%：intrudeBase ' + cfg.intrudeBase + ' 偏高，几乎不会被顶到；要动先看 design 文稿的 p 公式。');
  if (summary.intrudeSurface.ratio > 0.40) notes.push('闯入面 ' + pct(summary.intrudeSurface.ratio) + ' > 40%：intrudeBase ' + cfg.intrudeBase + ' 偏低，近一半记忆都可能顶上来。');
  if (summary.extinction.unconsciousCount === 0) notes.push('压抑池里没有记录：W2 的消退/上浮链路还没被真实数据跑过，上线后盯第一个数就是这个。');
  if (!notes.length) notes.push('三个判据都在合理区间：参数暂时不用动（没有数据支撑的调参就是猜）。');
  for (const note of notes) console.log('  → ' + note);
  if (args.samples && records.length) {
    console.log('');
    console.log('  样本（最多 3 条标题，只看形态）：');
    for (const r of records.slice(0, 3)) console.log('   - ' + String(r?.title ?? '').slice(0, 40) + ' Vn=' + clamp01(r?.eValenceNeg).toFixed(2) + ' W=' + (Number(r?.weight) || 0).toFixed(2) + ' 状态=' + (r?.forgetState ?? '-'));
  }
  return 0;
}

main();
