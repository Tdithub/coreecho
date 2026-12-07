#!/usr/bin/env node
// [localpatch:novelty-split-backfill] 给「新颖度拆分」上线前的老记录补 satiationScale。
//
// 背景：`core/memory-card.js:2991-3001` 只在**新记录落卡时**算 emotionWeight.satiation，
// 把结果存成 `record.satiationScale`（§12 之前叫 satiation）。老记录没这个字段，
// `retrievalScore = weight × satiationScale`（`core/memory-card.js:1683-1687`）对它们退化成
// 纯 weight —— 检索排序里「见过很多次的同类」不会打折，新颖度拆分只对新记录生效。
//
// 这里按**当时的**视角回填，不看未来：
//   对记录 r（按 createdAt 升序处理），只数「比 r 早、同 eLabel、且在 r 之前 sameWindowH 小时内」的记录，
//   得到 nSame，再乘 `satiationFactor(nSame, eta)`（与落卡时同一个函数、同一个地板）。
// 因此同一批记录无论跑几次结果都一样（幂等：已有 satiationScale 的一律跳过）。
//
// 用法：
//   node scripts/backfill-satiation.mjs                 # 只算不写（默认 dry-run）
//   node scripts/backfill-satiation.mjs --apply         # 先备份再写盘
//   node scripts/backfill-satiation.mjs --char char-xxx # 指定角色目录（默认取最近的）
//   node scripts/backfill-satiation.mjs --json          # 机器可读输出
//
// 退出码：0 成功（含 nothing-to-do）；1 参数/读写失败；2 备份失败（拒绝写盘）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadMemoryCard, resolveMemoryCardPaths } from '../core/memory-card.js';
import { satiationFactor, SATIATION_FLOOR, distinctLabelDays } from '../core/weight-effects.js';

const HOME = os.homedir();
const RUNTIME = process.env.COREECHO_RUNTIME || path.join(HOME, '.dsh', 'coreecho');
const CHARS_DIR = path.join(RUNTIME, 'characters');
const BACKUP_DIR = path.join(HOME, '.dsh', '_backups');

function parseArgs(argv) {
  const out = { apply: false, json: false, char: '', help: false, reset: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--reset') out.reset = true;
    else if (a === '--json') out.json = true;
    else if (a === '--char') out.char = String(argv[i + 1] ?? '').trim(), (i += 1);
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return out;
}

function pickCharDir(wanted) {
  if (wanted) {
    const dir = path.join(CHARS_DIR, wanted);
    if (!fs.existsSync(dir)) throw new Error(`角色目录不存在：${dir}`);
    return dir;
  }
  if (!fs.existsSync(CHARS_DIR)) throw new Error(`角色根目录不存在：${CHARS_DIR}`);
  const dirs = fs.readdirSync(CHARS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(CHARS_DIR, d.name))
    .filter((d) => fs.existsSync(path.join(d, 'memory', 'memory-card.json')))
    .map((d) => ({ dir: d, mtime: fs.statSync(path.join(d, 'memory', 'memory-card.json')).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!dirs.length) throw new Error(`没有找到带 memory-card.json 的角色目录：${CHARS_DIR}`);
  return dirs[0].dir;
}

const timeOf = (v, fallback = 0) => {
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? t : fallback;
};

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

export function backfillSatiation(card, sat = {}) {
  const eta = Number.isFinite(Number(sat.eta)) ? Number(sat.eta) : 0.5;
  const windowH = Number.isFinite(Number(sat.sameWindowH)) ? Number(sat.sameWindowH) : 24;
  const mode = String(sat.mode ?? '').trim() === 'days' ? 'days' : 'count';
  const windowDays = Number.isFinite(Number(sat.sameWindowDays)) ? Number(sat.sameWindowDays) : 14;
  const windowMs = windowH * 3600 * 1000;
  const reset = sat.reset === true;
  const records = Array.isArray(card?.records) ? card.records.slice() : [];
  const order = records
    .map((r, idx) => ({ r, idx, t: timeOf(r?.createdAt, 0) }))
    .sort((a, b) => a.t - b.t || a.idx - b.idx);

  let filled = 0;
  let skippedExisting = 0;
  let skippedNoLabel = 0;
  let skippedNoWeight = 0;
  let sum = 0;
  let min = null;
  let max = null;

  for (const { r, t } of order) {
    if (!reset && num(r?.satiationScale) !== null) { skippedExisting += 1; continue; }
    if (num(r?.satiationScale) !== null) skippedExisting += 1;
    if (!r?.eLabel) { skippedNoLabel += 1; continue; }
    if (!((Number(r?.weight) || 0) > 0)) { skippedNoWeight += 1; continue; }
    let nSame;
    if (mode === 'days') {
      // [localpatch:novelty-days] 按「窗口内同标签出现过几天」回填（一天来几十条只算 1 天）。
      nSame = distinctLabelDays(records, { label: r.eLabel, at: t, windowDays, excludeId: r.id });
    } else {
      nSame = 0;
      for (const { r: other, t: ot } of order) {
        if (other === r) continue;
        if (ot > t) break;                      // 只看比它早的（同一时刻算「早」）
        if (ot < t - windowMs) continue;        // 窗口外的不算
        if (other.eLabel !== r.eLabel) continue;
        nSame += 1;
      }
    }
    const factor = satiationFactor(nSame, eta, SATIATION_FLOOR);
    r.satiationScale = factor;
    filled += 1;
    sum += factor;
    min = min === null ? factor : Math.min(min, factor);
    max = max === null ? factor : Math.max(max, factor);
  }

  return {
    filled,
    skippedExisting,
    skippedNoLabel,
    skippedNoWeight,
    total: records.length,
    eta,
    windowH,
    mode,
    windowDays,
    reset,
    avg: filled ? sum / filled : null,
    min,
    max,
  };
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log('用法：node scripts/backfill-satiation.mjs [--apply] [--reset] [--char <id>] [--json]');
    return 0;
  }
  const charDir = pickCharDir(args.char);
  const paths = resolveMemoryCardPaths(path.join(charDir, 'memory'));
  const card = loadMemoryCard(paths);
  const config = {};
  try {
    const text = fs.readFileSync(path.join(RUNTIME, 'config.json'), 'utf8').replace(/^\uFEFF/, '');
    const raw = JSON.parse(text);
    Object.assign(config, raw?.memoryCard?.emotionWeight?.satiation ?? {});
  } catch { /* 配置读不到就用默认 eta=0.5 / 24h */ }

  const stat = backfillSatiation(card, { ...config, reset: args.reset === true });
  const result = {
    ok: true,
    applied: false,
    charDir,
    cardPath: paths.json,
    cardBytes: fs.existsSync(paths.json) ? fs.statSync(paths.json).size : 0,
    ...stat,
  };

  if (args.apply && stat.filled > 0) {
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const backup = path.join(BACKUP_DIR, `memory-card-${path.basename(charDir)}-${stamp}.json`);
      fs.copyFileSync(paths.json, backup);
      result.backupPath = backup;
    } catch (err) {
      result.ok = false;
      result.error = `备份失败，拒绝写盘：${err?.message ?? err}`;
      result.hint = `检查目录是否可写：${BACKUP_DIR}`;
      console.log(JSON.stringify(result, null, 2));
      return 2;
    }
    const tmp = `${paths.json}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(card), 'utf8');
    fs.renameSync(tmp, paths.json);
    result.applied = true;
  }

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const pct = (n) => `${((n / Math.max(1, result.total)) * 100).toFixed(1)}%`;
    console.log(`记忆卡：${paths.json}`);
    console.log(`记录总数 ${result.total}｜补写 ${result.filled}（${pct(result.filled)}）｜已有 ${result.skippedExisting}｜无情绪标签 ${result.skippedNoLabel}｜weight≤0 ${result.skippedNoWeight}`);
    if (result.filled) console.log(`satiationScale：min ${result.min.toFixed(3)} / avg ${result.avg.toFixed(3)} / max ${result.max.toFixed(3)}（口径 ${result.mode}，eta=${result.eta}，${result.mode === 'days' ? `窗口 ${result.windowDays} 天` : `窗口 ${result.windowH}h`}，地板 ${SATIATION_FLOOR}${result.reset ? '，--reset 全量重算' : ''}）`);
    console.log(result.applied ? `已写盘（备份：${result.backupPath}）` : 'dry-run：未写盘（要写就加 --apply）');
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(`[fail] ${err?.message ?? err}`);
    console.error('[hint] 先确认 ~/.dsh/coreecho/characters/<id>/memory/memory-card.json 存在且可读');
    process.exitCode = 1;
  }
}
