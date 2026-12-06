// [localpatch:core-tier-shadow] tier.activeMinW 阈值影子汇总：core-shadow.jsonl → 「换成 0.40 池子会多大」
//
// 为什么单独一个脚本：2026-12-06 的一年压测给出的是**仿真语料**的静态分布
//   （activeMinW 0.5→6.3%、0.4→15.3%），但真实流量的权重分布跟仿真不是一回事
//   （真卡 W p50 0.913 远高于仿真），所以阈值只能靠真实唤醒回答。
//   src/bridge/core-line.js 的 fire+telemetry 分支因此每次记一个 poolShadow：
//   { "0.35": n, "0.4": n, "0.45": n } —— 同一批 records 用不同 activeMinW 各数一遍。
//
// 只读、不改配置。看的是「如果当时把阈值换成 X，终端/渲染层会看到多少条」。
//
// 用法：node scripts/summarize-tier-shadow.mjs [--file <path>] [--days <n>] [--limit <n>]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DEFAULT_FILE = process.env.CORE_SHADOW_FILE
  || path.join(os.homedir(), '.dsh', 'coreecho', 'core-shadow.jsonl');

function parseArgs(argv) {
  const args = { file: DEFAULT_FILE, days: 0, limit: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) { args.file = argv[i + 1]; i += 1; }
    else if (argv[i] === '--days' && argv[i + 1]) { args.days = Number(argv[i + 1]) || 0; i += 1; }
    else if (argv[i] === '--limit' && argv[i + 1]) { args.limit = Number(argv[i + 1]) || 0; i += 1; }
  }
  return args;
}

function pct(n, d) { return d > 0 ? Math.round((n / d) * 1000) / 10 : 0; }
function pctl(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[i];
}
function avg(list) { return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0; }

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.file)) {
    console.log('[tier-shadow] 没有文件：' + args.file);
    return;
  }
  const lines = fs.readFileSync(args.file, 'utf8').split('\n').filter((l) => l.trim().length > 0);
  const sliced = args.limit > 0 ? lines.slice(-args.limit) : lines;
  const rows = [];
  let parseFailed = 0;
  let fireRows = 0;
  const thresholds = new Set();
  for (const line of sliced) {
    let row;
    try { row = JSON.parse(line); } catch { parseFailed += 1; continue; }
    if (row?.mode !== 'fire') continue;
    fireRows += 1;
    if (!row.poolShadow || typeof row.poolShadow !== 'object') continue;
    const at = Date.parse(row.at ?? '');
    rows.push({
      atMs: Number.isFinite(at) ? at : null,
      key: row.key ?? '',
      total: Number(row.poolTotal) || 0,
      active: Number(row.poolActive) || 0,
      shadow: row.poolShadow,
    });
    for (const k of Object.keys(row.poolShadow)) thresholds.add(Number(k));
  }

  console.log('[tier-shadow] 文件：' + args.file);
  console.log('[tier-shadow] 总行数 ' + sliced.length + '（解析失败 ' + parseFailed + '）／fire 行 ' + fireRows + '／带 poolShadow 的 fire 行 ' + rows.length);
  if (!rows.length) {
    console.log('[tier-shadow] 还没有 poolShadow 数据。两种可能：');
    console.log('  ① bridge 还没重启，跑的还是旧 core-line.js（重启后第一轮唤醒才会写新字段）；');
    console.log('  ② memoryCard.core.telemetry 没开，或 tier.enabled 不是 true —— 这两种情况都不写 pool 字段。');
    return;
  }

  const from = args.days > 0
    ? Math.max(...rows.map((r) => r.atMs).filter(Number.isFinite)) - args.days * 864e5
    : -Infinity;
  const kept = rows.filter((r) => Number.isFinite(r.atMs) && r.atMs >= from);
  const times = kept.map((r) => r.atMs);
  const spanDays = times.length >= 2 ? (Math.max(...times) - Math.min(...times)) / 864e5 : 0;

  console.log('[tier-shadow] 统计窗口：' + (args.days > 0 ? '最近 ' + args.days + ' 天 → ' : '全部 → ')
    + kept.length + ' 条，跨度 ' + spanDays.toFixed(2) + ' 天'
    + (times.length ? '（' + new Date(Math.min(...times)).toISOString() + ' → ' + new Date(Math.max(...times)).toISOString() + '）' : ''));

  const totals = kept.map((r) => r.total).sort((a, b) => a - b);
  const actives = kept.map((r) => r.active).sort((a, b) => a - b);
  console.log('[tier-shadow] 池子总量 poolTotal：均值 ' + avg(totals).toFixed(1)
    + '，p10/p50/p90 = ' + pctl(totals, 10) + '/' + pctl(totals, 50) + '/' + pctl(totals, 90));
  console.log('[tier-shadow] 现阈值 active 池：均值 ' + avg(actives).toFixed(1)
    + '（' + pct(avg(actives), avg(totals)) + '% of total），p10/p50/p90 = ' + pctl(actives, 10) + '/' + pctl(actives, 50) + '/' + pctl(actives, 90));

  // ── 阈值影子：同一批记录换阈值会放出多少条 ───────────────────────────────
  const sortedTh = [...thresholds].filter((n) => Number.isFinite(n)).sort((a, b) => b - a);
  console.log('[tier-shadow] ── 换阈值的池子（同一批 records 各数一遍）──');
  for (const th of sortedTh) {
    const vals = kept.filter((r) => Number.isFinite(Number(r.shadow?.[String(th)]))).map((r) => Number(r.shadow[String(th)]));
    if (!vals.length) continue;
    const sorted = [...vals].sort((a, b) => a - b);
    const a0 = avg(vals);
    console.log('  · activeMinW=' + th.toFixed(2) + '：均值 ' + a0.toFixed(1)
      + ' 条（' + pct(a0, avg(totals)) + '% of total），p10/p50/p90 = ' + pctl(sorted, 10) + '/' + pctl(sorted, 50) + '/' + pctl(sorted, 90)
      + '，相对现值 ' + (a0 - avg(actives) >= 0 ? '+' : '') + (a0 - avg(actives)).toFixed(1) + ' 条');
  }

  // ── 按日趋势：阈值影子会不会随时间漂（记录越老越轻，池子会自然缩） ─────────
  const byDay = new Map();
  for (const r of kept) {
    const day = new Date(r.atMs).toISOString().slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
  }
  console.log('[tier-shadow] ── 按日 ──');
  for (const day of [...byDay.keys()].sort()) {
    const g = byDay.get(day);
    const t = avg(g.map((r) => r.total));
    const cells = ['总数 ' + t.toFixed(0), '现 ' + avg(g.map((r) => r.active)).toFixed(1)];
    for (const th of sortedTh) {
      const vals = g.filter((r) => Number.isFinite(Number(r.shadow?.[String(th)]))).map((r) => Number(r.shadow[String(th)]));
      if (vals.length) cells.push(th.toFixed(2) + '→' + avg(vals).toFixed(1));
    }
    console.log('  · ' + day + '：' + g.length + ' 次唤醒｜' + cells.join('｜'));
  }

  console.log('[tier-shadow] 提醒：poolShadow 只说明「池子大小」，不说明「注入块长度」——'
    + '渲染层还受 injectMaxChars/块上限/排序截断影响，真换阈值前要再看一轮 cognitionChars/coreChars。');
}

main();
