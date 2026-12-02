/**
 * dryrun-forgetting.mjs —— 遗忘曲线（W 连续值模型）真数据只读试算。
 *
 * 只读：open 真记忆卡 → 逐条算 λ/衰减 → 打印分布，**不回写任何文件**。
 * 目的：在打开 memoryCard.forgetting.enabled 之前，先看她这些记忆会怎么掉。
 *
 * 用法：node scripts/dryrun-forgetting.mjs [天数] [模式 exp|power]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  DEFAULT_FORGETTING_CONFIG, normalizeForgettingConfig, lambdaOf, labelGOf, wFloorOf, stepForgetting,
  decayWeight, nextDecayState, LABEL_G,
} from '../src/forgetting-curve.js';

const CARD = path.join(os.homedir(), '.dsh', 'coreecho', 'characters', 'char-mw5te5m9', 'memory', 'memory-card.json');
const DAYS = Math.max(1, Number(process.argv[2]) || 30);
const MODE = process.argv[3] === 'power' ? 'power' : 'exp';

const before = fs.readFileSync(CARD);
const card = JSON.parse(before.toString('utf8'));
const records = (card.records || []).filter((r) => r.clarity !== 'forgotten');
const cfg = normalizeForgettingConfig({ ...DEFAULT_FORGETTING_CONFIG, enabled: true, mode: MODE });

console.log(`卡：${CARD}`);
console.log(`记录：${records.length} 条（clarity ≠ forgotten） ｜ 试算 ${DAYS} 天 ｜ 模式 ${MODE}`);
console.log(`λ0=${cfg.lambda0} ρ=${cfg.rhoLam} θ1=${cfg.theta1} θ2=${cfg.theta2} mFade=${cfg.mFade} W_MAX=${cfg.wMax}`);

// ── 1. 各标签的 λ（I=0 与 I=0.5 两档）────────────────────────────
console.log('\n[1] 各标签衰减速率 λ（I=0 / I=0.5）');
for (const label of Object.keys(LABEL_G)) {
  const l0 = lambdaOf(0, label, cfg);
  const l5 = lambdaOf(0.5, label, cfg);
  const half = (lam) => (lam > 0 ? Math.round(Math.log(0.5) / Math.log(1 - lam)) : Infinity);
  console.log(`  ${label.padEnd(4)} g=${String(labelGOf(label, cfg)).padEnd(4)} λ(I=0)=${l0.toFixed(4)} → 半衰 ${half(l0)} 天 ｜ λ(I=.5)=${l5.toFixed(4)} → 半衰 ${half(l5)} 天`);
}

// ── 2. 逐条推进 N 天，统计落档 ────────────────────────────────
const buckets = { active: 0, fading: 0, forgotten: 0 };
const byLabel = new Map();
let totalBefore = 0;
let totalAfter = 0;
let minW = Infinity;
let maxW = 0;
const samples = [];

for (const r of records) {
  // 与 refreshForgetting 口径一致：pinned 永不衰减（否则会高估遗忘量）
  if (r.pinned === true) continue;
  const w0 = Number(r.weight) || 0;
  const label = String(r.eLabel ?? '') || '（无）';
  const ageDays = Math.max(0, (Date.now() - Date.parse(r.weightAt || r.createdAt || 0)) / 86400000);
  let w = w0;
  let streak = Number(r.fadeStreak) || 0;
  let state = 'active';
  for (let d = 0; d < DAYS; d += 1) {
    w = decayWeight(w, { intensity: r.eIntensity, label: r.eLabel, ageDays: ageDays + d, steps: 1 }, cfg);
    const nx = nextDecayState(w, streak, cfg);
    streak = nx.streak;
    state = nx.state;
    if (state === 'forgotten') break;
  }
  buckets[state] += 1;
  const key = `${label}${r.pinned ? '（pinned）' : ''}`;
  const b = byLabel.get(key) || { n: 0, w0: 0, w1: 0 };
  b.n += 1; b.w0 += w0; b.w1 += w;
  byLabel.set(key, b);
  totalBefore += w0;
  totalAfter += w;
  minW = Math.min(minW, w);
  maxW = Math.max(maxW, w);
  if (samples.length < 5 && !r.pinned) {
    samples.push({ label, w0, w, state, text: String(r.text || '').slice(0, 26) });
  }
}

console.log(`\n[2] ${DAYS} 天后落档`);
console.log(`  活跃 ${buckets.active} ｜ 淡化池 ${buckets.fading} ｜ 遗忘 ${buckets.forgotten}`);
console.log(`  W 合计 ${totalBefore.toFixed(1)} → ${totalAfter.toFixed(1)}（保留 ${(totalAfter / (totalBefore || 1) * 100).toFixed(1)}%）｜ 区间 [${minW.toFixed(3)}, ${maxW.toFixed(3)}]`);

console.log('\n[3] 按标签平均 W');
for (const [label, b] of [...byLabel.entries()].sort((a, c) => c[1].n - a[1].n)) {
  console.log(`  ${label.padEnd(10)} n=${String(b.n).padStart(4)}  W ${(b.w0 / b.n).toFixed(3)} → ${(b.w1 / b.n).toFixed(3)}`);
}

console.log('\n[4] 样例');
for (const s of samples) {
  console.log(`  [${s.label}] W ${s.w0.toFixed(2)} → ${s.w.toFixed(3)} (${s.state})  ${s.text}`);
}

// ── 5. λ0 备选对照（同一批记录，365 天后还剩多少）────────────
console.log('\n[5] λ0 备选对照（365 天后 W 保留率 / 判到遗忘的条数）');
const live = records.filter((r) => r.pinned !== true && r.clarity !== 'forgotten');
for (const lam of [0.02, 0.01, 0.005, 0.002]) {
  const c = normalizeForgettingConfig({ ...cfg, lambda0: lam });
  let sum0 = 0;
  let sum1 = 0;
  let gone = 0;
  for (const r of live) {
    const w0 = Number(r.weight) || 0;
    const ageDays = Math.max(0, (Date.now() - Date.parse(r.weightAt || r.createdAt || 0)) / 86400000);
    let w = w0;
    let streak = Number(r.fadeStreak) || 0;
    let state = 'active';
    for (let d = 0; d < 365; d += 1) {
      w = decayWeight(w, { intensity: r.eIntensity, label: r.eLabel, ageDays: ageDays + d, steps: 1 }, c);
      const nx = nextDecayState(w, streak, c);
      streak = nx.streak; state = nx.state;
      if (state === 'forgotten') break;
    }
    sum0 += w0; sum1 += w;
    if (state === 'forgotten') gone += 1;
  }
  const half = Math.round(Math.log(0.5) / Math.log(1 - lam));
  console.log(`  λ0=${String(lam).padEnd(6)} 半衰≈${String(half).padStart(4)} 天  保留 ${(sum1 / (sum0 || 1) * 100).toFixed(1)}%  遗忘 ${gone}/${live.length}`);
}
// ── 7. 残底与闪光耐受的影响（走真实 stepForgetting 路径）──────────────
console.log('\n[7] 永久残底 / 闪光耐受（stepForgetting 真实路径，365 天）');
const base = records.filter((r) => r.pinned !== true && r.clarity !== 'forgotten');
const perm = base.filter((r) => wFloorOf(r, cfg).permanent);
console.log(`  永久记忆（pinned/anchor/flashbulb/importance>=${cfg.permanentImportance}）：${perm.length}/${base.length} 条`);

function runYear(useFloor) {
  const c = normalizeForgettingConfig({ ...cfg, enabled: true, wFloor: useFloor ? 0.2 : 0 });
  const out = { active: 0, fading: 0, forgotten: 0, sum: 0, min: Infinity, max: 0, floored: 0 };
  for (const r of base) {
    const rec = { ...r };
    const ageDays = Math.max(0, (Date.now() - Date.parse(r.weightAt || r.createdAt || 0)) / 86400000);
    let streak = Number(r.fadeStreak) || 0;
    let state = 'active';
    let w = Number(r.weight) || 0;
    for (let d = 0; d < 365; d += 1) {
      const step = stepForgetting({ ...rec, weight: w, fadeStreak: streak }, { ageDays: ageDays + d, steps: 1 }, c);
      w = step.weight; streak = step.streak; state = step.state;
      if (step.permanent) out.floored += 1;
      if (state === 'forgotten') break;
    }
    out[state] += 1;
    out.sum += w;
    out.min = Math.min(out.min, w);
    out.max = Math.max(out.max, w);
  }
  return out;
}
const noFloor = runYear(false);
const withFloor = runYear(true);
console.log(`  无残底：活跃 ${noFloor.active} ｜ 淡化池 ${noFloor.fading} ｜ 遗忘 ${noFloor.forgotten} ｜ W 合计 ${noFloor.sum.toFixed(1)} ｜ 最低 ${noFloor.min.toFixed(3)}`);
console.log(`  有残底：活跃 ${withFloor.active} ｜ 淡化池 ${withFloor.fading} ｜ 遗忘 ${withFloor.forgotten} ｜ W 合计 ${withFloor.sum.toFixed(1)} ｜ 最低 ${withFloor.min.toFixed(3)}`);

// 闪光耐受：假设同一批记录有一点是闪光灯，多保留多少
let sumN = 0;
let sumF = 0;
const cFlash = normalizeForgettingConfig({ ...cfg, enabled: true });
for (const r of base) {
  const w0 = Number(r.weight) || 0;
  sumN += decayWeight(w0, { intensity: r.eIntensity, label: r.eLabel, steps: 365 }, cFlash);
  sumF += decayWeight(w0, { intensity: r.eIntensity, label: r.eLabel, steps: 365, flashbulb: true }, cFlash);
}
console.log(`  若全部视为闪光灯：365 天后 W 合计 ${sumN.toFixed(1)} → ${sumF.toFixed(1)}（多保留 ${((sumF / (sumN || 1) - 1) * 100).toFixed(1)}%）`);

// ── 8. 只读确认 ───────────────────────────────────────────────
const after2 = fs.readFileSync(CARD);
console.log(`\n[8] 只读确认：卡文件 ${before.equals(after2) ? '未被修改 ✅' : '被改了 ❌'}`);