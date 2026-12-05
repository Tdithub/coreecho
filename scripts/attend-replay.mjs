#!/usr/bin/env node
/**
 * 【离线】拿 state/attend-shadow.jsonl 里的历史样本，按给定权重重算 verdict，对比现状。
 *
 * 为什么要它：分歧 B（quiet 但实际放行 216/1442）看着像判断错了，其实是
 * 「权重表里没有『定时器到点该看一眼』这个信号」+「影子只记录、从不拦截」。
 * 调阈值前先用同一批样本回放，别拿线上真流量试参数。
 *
 * 用法：
 *   node scripts/attend-replay.mjs
 *   node scripts/attend-replay.mjs --weights noteworthy=0.3,gap=0.2 --act-at 0.35
 *   node scripts/attend-replay.mjs --json > /tmp/replay.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAttendGate, scoreFromInputs, isTimerWake, decideAttendEnforcement } from '../src/attend-gate.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function argOf(name, fallback = '') {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const at = process.argv.indexOf(`--${name}`);
  const next = at >= 0 ? process.argv[at + 1] : undefined;
  if (next && !next.startsWith('--')) return next;
  return fallback;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

const file = path.resolve(argOf('file', path.join(REPO, 'state', 'attend-shadow.jsonl')));
if (!fs.existsSync(file)) {
  console.error(`[fail] 找不到影子样本：${file}`);
  console.error('[hint] 先让桥接跑一阵；影子关着时不会产生这个文件');
  process.exit(2);
}

const since = argOf('since', '');
const allRows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}).filter((r) => r && r.inputs && typeof r.p === 'number');

const rows = since ? allRows.filter((r) => String(r.at || '') >= since) : allRows;
const dropped = allRows.length - rows.length;

if (!rows.length) {
  console.error(`[fail] ${file} 里没有带 inputs 的样本（旧格式？）`);
  process.exit(2);
}

// 现配置：默认读仓库 config.json 的 socialV2.attendGate（线上真正在跑的那份），
// 拿不到才退回代码默认值。--defaults 可强制用代码默认（用来对比“改代码默认”的影响）。
const cfgFile = path.resolve(argOf('config', path.join(REPO, 'config.json')));
let liveGate = {};
if (!hasFlag('defaults') && fs.existsSync(cfgFile)) {
  try {
    liveGate = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))?.socialV2?.attendGate ?? {};
  } catch {
    liveGate = {};
  }
}
const baseCfg = normalizeAttendGate(liveGate);
const candidate = { ...baseCfg, weights: { ...baseCfg.weights } };
if (hasFlag('act-at')) candidate.actAt = Number(argOf('act-at'));
if (hasFlag('drop-below')) candidate.dropBelow = Number(argOf('drop-below'));
if (hasFlag('gap-ref')) candidate.gapRefMinutes = Number(argOf('gap-ref'));
for (const pair of String(argOf('weights', '')).split(',').filter(Boolean)) {
  const [k, v] = pair.split('=');
  if (k && Number.isFinite(Number(v))) candidate.weights[k.trim()] = Number(v);
}

// 影子行里没有 tick 字段（那一代代码还没这个因子），所以按 reason 现推：定时器类记 1 分。
const withTick = (r) => ({ ...r.inputs, tick: isTimerWake(r.reason) ? 1 : 0 });
const blocked = (r) => r.actual?.blocked === true;
const allowed = (r) => !blocked(r);

function tally(scoreOf) {
  const out = { total: rows.length, verdicts: { act: 0, maybe: 0, quiet: 0 }, allowed: { act: 0, maybe: 0, quiet: 0 }, blocked: 0, byReason: {} };
  for (const r of rows) {
    const { verdict } = scoreOf(r);
    out.verdicts[verdict] += 1;
    if (blocked(r)) out.blocked += 1;
    else {
      out.allowed[verdict] += 1;
      if (verdict === 'quiet') out.byReason[r.reason] = (out.byReason[r.reason] || 0) + 1;
    }
  }
  return out;
}

const now = tally((r) => ({ verdict: r.verdict })); // 存下来的就是线上判的
const replay = tally((r) => scoreFromInputs(withTick(r), baseCfg)); // 用当前代码重算（应当与 now 完全一致）
const cand = tally((r) => scoreFromInputs(withTick(r), candidate));

const pct = (n, d) => (d ? `${Math.round((n / d) * 1000) / 10}%` : '0%');
const verdictLine = (label, t) => `${label.padEnd(10, ' ')} act ${String(t.verdicts.act).padStart(4)} · maybe ${String(t.verdicts.maybe).padStart(4)} · quiet ${String(t.verdicts.quiet).padStart(4)}  （被挡 ${t.blocked}）`;

const drift = Object.keys(now.verdicts).filter((k) => now.verdicts[k] !== replay.verdicts[k]);
// 只对「最近一批」较真：老样本是旧阈值时代留下的，跨代不一致是正常的。
const recent = rows.slice(-50);
const recentDrift = recent.filter((r) => scoreFromInputs(withTick(r), baseCfg).verdict !== r.verdict).length;
if (recentDrift > 0) {
  console.log(`[warn] 最近 ${recent.length} 条里有 ${recentDrift} 条回放不出线上判决（${drift.join('/')}）——样本跨配置代，先别拿这个结果调参`);
}

const sortedReasons = Object.entries(cand.byReason).sort((a, b) => b[1] - a[1]);

if (hasFlag('json')) {
  console.log(JSON.stringify({ file, rows: rows.length, weights: candidate.weights, actAt: candidate.actAt, dropBelow: candidate.dropBelow, now, replay, cand }, null, 2));
} else {
  console.log(`样本 ${file}`);
  console.log(`  共 ${rows.length} 条${dropped ? `（另有 ${dropped} 条早于 --since ${since} 被排除）` : ''}，被挡 ${now.blocked} 条（被挡 = 当时真的没醒）`);
  console.log(`  基线 ${hasFlag('defaults') ? '代码默认 DEFAULT_ATTEND_GATE' : `线上配置 ${cfgFile}`}：actAt=${baseCfg.actAt} dropBelow=${baseCfg.dropBelow}`);
  if (!since) console.log('  提示：历史段跨了「额度常数」那次改动，阈值不同代，结论建议加 --since 只看新样本\n');
  else console.log('');
  console.log(verdictLine('线上', now));
  console.log(verdictLine('回放(现参)', replay));
  console.log(verdictLine('候选参数', cand));
  console.log(`\n权重 actAt=${candidate.actAt} dropBelow=${candidate.dropBelow} ${JSON.stringify(candidate.weights)}`);
  console.log(`\n「判 quiet 但实际醒了」：线上 ${now.allowed.quiet} 条 → 候选 ${cand.allowed.quiet} 条（${pct(cand.allowed.quiet, rows.length)}）`);
  if (sortedReasons.length) {
    console.log('  按原因：');
    for (const [reason, n] of sortedReasons) console.log(`    ${String(reason).padEnd(16, ' ')} ${n}`);
  }
  // 真门投影（2026-12-05 起 enforce 已接进 bridge）：用线上配置里的 enforce* 跑一遍，
  // 直接回答「按现在这套规则，历史这 N 天会被拦掉多少」——不加 --enforce 也照样算，因为配置是现读的。
  const enforceCfg = normalizeAttendGate(baseCfg);
  if (enforceCfg.enforce) {
    const hist = [];
    const released = [];
    let lastWake = 0;
    let hit = 0;
    let freed = 0;
    const perDay = new Map();
    const why = new Map();
    for (const r of rows) {
      const sc = scoreFromInputs(withTick(r), baseCfg);
      const at = Date.parse(r.at);
      const d = decideAttendEnforcement({
        p: sc.p, verdict: sc.verdict, reason: r.reason, inputs: sc.inputs,
        config: enforceCfg, now: at, lastWakeAt: lastWake, history: hist, allowHistory: released,
      });
      why.set(d.why, (why.get(d.why) || 0) + 1);
      if (d.block) {
        hit += 1;
        hist.push(at);
        const day = String(r.at).slice(0, 10);
        perDay.set(day, (perDay.get(day) || 0) + 1);
      } else if (d.release) {
        freed += 1;
        released.push(at);
      }
      if (!blocked(r)) lastWake = at;
    }
    const days = perDay.size;
    const topWhy = [...why.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k}=${n}`).join(' ');
    console.log(`\n真门投影（enforce=on，原因 ${enforceCfg.enforceReasons.join('/')}，`
      + `间隔≥${enforceCfg.minGapMinutesForEnforce}分，放出上限 ${enforceCfg.enforceMaxAllowPerHour}/时·${enforceCfg.enforceMaxAllowPerDay}/天）：`
      + `会拦 ${hit} 条 · 覆盖 ${days} 天 · 日均 ${(hit / Math.max(1, days)).toFixed(1)} · 放行低价值 ${freed} 条`);
    console.log(`  判定去向：${topWhy}`);
  } else {
    console.log('\n真门投影：配置里 enforce 未开（只记录不拦截）。');
  }
  console.log('\n注意：影子记录的是「建议」，不是「事实」——被挡的样本 blockReason 才是当时真拦住的原因；');
  console.log('      上面的真门投影说明「按当前规则会被拦掉多少」，与影子判决本身不是同一件事。');
}
