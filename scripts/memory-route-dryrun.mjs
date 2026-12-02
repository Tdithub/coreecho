#!/usr/bin/env node
/**
 * 记忆检索路由 dry-run（只读）。
 *
 *   node scripts/memory-route-dryrun.mjs                 # 用真实角色 inbox，打印六层分布
 *   node scripts/memory-route-dryrun.mjs --samples=8     # 每层多打几条样例
 *   node scripts/memory-route-dryrun.mjs --file=<path>   # 换一份 inbox（仍只读）
 *   node scripts/memory-route-dryrun.mjs --include-self  # 连她自己的发言一起统计（默认跳过）
 *   node scripts/memory-route-dryrun.mjs --since=2026-11-15
 *   node scripts/memory-route-dryrun.mjs --json          # 机器可读
 *
 * 为什么有它：`memoryRoute.enabled` 默认关，打开会改变「哪些消息注入长期记忆」，
 * 属于用户可感知的行为变化 —— 打开前先看真数据上的分层分布和误判。
 *
 * 只读：不写任何文件、不碰记忆卡、不发网络请求。路由本身也不落盘。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { routeDecision } from '../src/memory-route.js';

const LAYER_LABEL = {
  time_window: '时间窗口',
  recent_context: '最近上下文',
  current_correction: '纠错/否定',
  current_state: '当前状态',
  low_information: '低信息',
  memory_retrieval: '长期记忆（默认）',
};

function parseArgs(argv) {
  const out = { file: '', samples: 5, includeSelf: false, since: 0, json: false };
  for (const item of argv) {
    const [key, value = ''] = String(item).split('=');
    if (key === '--file' && value) out.file = path.resolve(value);
    else if (key === '--samples' && value) out.samples = Math.max(0, Number.parseInt(value, 10) || 0);
    else if (key === '--include-self') out.includeSelf = true;
    else if (key === '--since' && value) out.since = Date.parse(value) || 0;
    else if (key === '--json') out.json = true;
  }
  return out;
}

/** 找到当前角色的记忆目录（和桥接/eval-recall 同一份 `characters/current.json`）。 */
function liveMemoryDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const base = path.resolve(process.env.DSH_MEME_HOME || path.join(home, 'coreecho'));
  try {
    const current = JSON.parse(fs.readFileSync(path.join(base, 'characters', 'current.json'), 'utf8'));
    const dir = String(current?.dir ?? '').trim();
    if (dir) return path.join(dir, 'memory');
  } catch {}
  try {
    const chars = path.join(base, 'characters');
    const first = fs.readdirSync(chars, { withFileTypes: true }).find((entry) => entry.isDirectory());
    if (first) return path.join(chars, first.name, 'memory');
  } catch {}
  return '';
}

function readInboxLines(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return raw.split('\n').filter((line) => line.trim());
}

function clip(text, max = 40) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let file = args.file;
  if (!file) {
    const dir = liveMemoryDir();
    if (!dir) {
      console.error('找不到角色记忆目录（看 DSH_HOME / DSH_MEME_HOME / characters/current.json），或用 --file=<inbox>。');
      return 1;
    }
    file = path.join(dir, 'memory-inbox.jsonl');
  }
  if (!fs.existsSync(file)) {
    console.error(`读不到 inbox：${file}`);
    return 1;
  }

  const stats = new Map();
  const reasons = new Map();
  const samples = new Map();
  let total = 0;
  let counted = 0;
  let skippedSelf = 0;
  let skippedOld = 0;
  let skippedBad = 0;

  for (const line of readInboxLines(file)) {
    total += 1;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      skippedBad += 1;
      continue;
    }
    if (!args.includeSelf && item.isSelf === true) {
      skippedSelf += 1;
      continue;
    }
    if (args.since && Date.parse(item.at ?? '') < args.since) {
      skippedOld += 1;
      continue;
    }
    const text = String(item.text ?? '');
    const out = routeDecision(text, { enabled: true });
    counted += 1;
    stats.set(out.layer, (stats.get(out.layer) ?? 0) + 1);
    const reasonKey = `${out.layer} ← ${out.reason}`;
    reasons.set(reasonKey, (reasons.get(reasonKey) ?? 0) + 1);
    if (args.samples > 0) {
      if (!samples.has(out.layer)) samples.set(out.layer, []);
      const list = samples.get(out.layer);
      if (list.length < args.samples) list.push({ at: item.at, sender: item.sender, text: clip(text, 48) });
    }
  }

  const order = ['memory_retrieval', 'time_window', 'current_state', 'recent_context', 'current_correction', 'low_information'];
  const rows = order
    .map((layer) => ({ layer, label: LAYER_LABEL[layer], count: stats.get(layer) ?? 0 }))
    .filter((row) => row.count > 0);
  const suppressed = rows
    .filter((row) => ['recent_context', 'current_correction', 'low_information'].includes(row.layer))
    .reduce((sum, row) => sum + row.count, 0);
  const pct = (n) => (counted ? `${((n / counted) * 100).toFixed(1)}%` : '—');

  if (args.json) {
    console.log(JSON.stringify({
      file, total, counted, skippedSelf, skippedOld, skippedBad,
      enabledFalseAllMemoryRetrieval: counted,
      layers: rows.map((row) => ({ ...row, pct: counted ? Number(((row.count / counted) * 100).toFixed(2)) : 0 })),
      suppressMemory: suppressed,
      reasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    }, null, 2));
    return 0;
  }

  console.log(`inbox：${file}`);
  console.log(`行数 ${total} · 统计 ${counted} · 跳过（自己的发言 ${skippedSelf} / 早于 --since ${skippedOld} / 坏 JSON ${skippedBad}）`);
  console.log('');
  console.log('layer                条数    占比   抑制长期记忆');
  for (const row of rows) {
    const mark = ['recent_context', 'current_correction', 'low_information'].includes(row.layer) ? '抑制' : '—';
    console.log(`${String(row.layer).padEnd(20)}${String(row.count).padStart(5)}  ${pct(row.count).padStart(6)}   ${mark}`);
  }
  console.log('');
  console.log(`开 = 会抑制 ${suppressed}/${counted}（${pct(suppressed)}）不看长期记忆；关 = 全部 ${counted} 条都按 memory_retrieval 走（零行为变化）`);
  if (args.since) console.log('（已按 --since 过滤）');
  for (const row of rows) {
    const list = samples.get(row.layer) ?? [];
    if (!list.length) continue;
    console.log('');
    console.log(`—— ${row.label}（${row.layer}）样例 ——`);
    for (const s of list) console.log(`  ${clip(s.at, 19)} ${clip(s.sender, 8)}：${s.text}`);
  }
  return 0;
}

process.exit(main());
