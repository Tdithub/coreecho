#!/usr/bin/env node
// [localpatch:recall-rerank] 只读 dry-run：拿真实记忆卡 + 真实聊天消息，看二次重排/多步导航会翻出什么。
//
// 用途：调 minRelevance / topN / maxSteps 之前先看一眼真数据，别凭感觉定阈值。
// 只读：不写任何文件、不调模型、不发消息。
//
// 用法：
//   node scripts/recall-rerank-dryrun.mjs                     # 用最近 20 条真人消息各跑一遍
//   node scripts/recall-rerank-dryrun.mjs --samples=50        # 多跑几条
//   node scripts/recall-rerank-dryrun.mjs --text="上次说的那个游戏"   # 只跑一句话
//   node scripts/recall-rerank-dryrun.mjs --json              # 机器可读
//   node scripts/recall-rerank-dryrun.mjs --dir=<memory 目录>
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { normalizeMemoryCardConfig, normalizeRerankConfig, resolveMemoryCardPaths, selectVisibleRecords } from '../src/memory-card.js';
import { navigateRecall, renderRecallBlock } from '../src/recall-rerank.js';

const args = process.argv.slice(2);
const argOf = (name, fallback = '') => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const flag = (name) => args.includes(`--${name}`);

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function currentMemoryDir(explicit = '') {
  if (explicit) return explicit;
  const coreecho = path.join(dshHome(), 'coreecho');
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(coreecho, 'characters', 'current.json'), 'utf8'));
    const id = cur?.id || cur?.characterId;
    if (id) return path.join(coreecho, 'characters', id, 'memory');
  } catch {}
  try {
    const chars = path.join(coreecho, 'characters');
    const first = fs.readdirSync(chars).find((name) => fs.existsSync(path.join(chars, name, 'memory')));
    if (first) return path.join(chars, first, 'memory');
  } catch {}
  return '';
}

function readJsonl(file) {
  const out = [];
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try { out.push(JSON.parse(trimmed)); } catch {}
    }
  } catch {}
  return out;
}

const dir = currentMemoryDir(argOf('dir'));
if (!dir) {
  console.error('找不到记忆目录：用 --dir=<memory 目录> 指定');
  process.exit(2);
}
const paths = resolveMemoryCardPaths(dir);
let card = null;
try {
  card = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
} catch (e) {
  console.error(`读不到记忆卡 ${paths.json}：${e.message}`);
  process.exit(2);
}
const records = Array.isArray(card?.records) ? card.records : [];
// 用真实合体层配置（voice / ownerLabel / sharing / rerank 阈值都从这里来）。
let memCfg = normalizeMemoryCardConfig({});
try {
  const raw = JSON.parse(fs.readFileSync(path.join(dshHome(), 'coreecho', 'config.json'), 'utf8'));
  memCfg = normalizeMemoryCardConfig(raw?.memoryCard ?? {});
} catch {}
const config = normalizeRerankConfig(argOf('rerank') ? JSON.parse(argOf('rerank')) : memCfg.rerank ?? {});
// 预渲染卡：已经出现在卡里的行别再贴一遍。
let groupBlocks = {};
try {
  groupBlocks = JSON.parse(fs.readFileSync(path.join(dir, 'memory-card-prompt-qq-groups.json'), 'utf8'))?.blocks ?? {};
} catch {}
const samples = Math.max(1, Number(argOf('samples', '20')) || 20);
const fixedText = argOf('text', '');

// 取样：从 inbox 里取最近若干条「不是她自己发的」消息。
const inbox = readJsonl(paths.inbox);
const queries = fixedText
  ? [{ text: fixedText, key: '', at: '' }]
  : inbox
    .filter((row) => row && !row.isSelf && String(row.text ?? row.plain ?? '').trim())
    .slice(-samples)
    .reverse()
    .map((row) => ({ text: String(row.text ?? row.plain ?? '').trim(), key: String(row.key ?? row.conversationKey ?? ''), at: String(row.at ?? row.createdAt ?? '') }));

if (!queries.length) {
  console.error('inbox 里没有可用样本');
  process.exit(2);
}

const rows = [];
for (const q of queries) {
  const visible = q.key
    ? selectVisibleRecords(card, { platform: 'qq', config: memCfg, conversationKey: q.key })
    : records;
  const out = navigateRecall({ query: q.text, records: visible, config });
  rows.push({ ...q, visible: visible.length, ...out });
}

const withPicks = rows.filter((r) => r.picks.length);
const summary = {
  dir,
  records: records.length,
  config,
  samples: rows.length,
  withPicks: withPicks.length,
  steps2: rows.filter((r) => r.steps === 2).length,
  avgPicks: withPicks.length ? (withPicks.reduce((n, r) => n + r.picks.length, 0) / withPicks.length).toFixed(2) : '0',
  expanded: rows.reduce((n, r) => n + (r.expanded || 0), 0),
};

if (flag('json')) {
  console.log(JSON.stringify({ summary, rows }, null, 2));
  process.exit(0);
}

console.log(`记忆目录：${dir}`);
console.log(`记录数：${records.length} · 样本：${rows.length} · 有命中：${summary.withPicks}（${((summary.withPicks / rows.length) * 100).toFixed(0)}%）`);
console.log(`走到第二层：${summary.steps2} · 扩展条数合计：${summary.expanded} · 平均每次注入：${summary.avgPicks} 条`);
console.log(`阈值：minRelevance=${config.minRelevance} strongRelevance=${config.strongRelevance} topN=${config.topN} maxSteps=${config.maxSteps}`);
console.log('');
for (const row of rows.slice(0, 12)) {
  const head = row.text.length > 40 ? `${row.text.slice(0, 40)}…` : row.text;
  console.log(`── 「${head}」 可见 ${row.visible} 条 → 命中 ${row.picks.length} 条（${row.reason}，${row.steps} 步）`);
  if (row.picks.length) {
    const block = renderRecallBlock(row.picks, {
      voice: memCfg.voice ?? null,
      ownerLabel: memCfg.ownerLabel || '主人',
      platform: 'qq',
      maxChars: config.maxChars,
      avoidText: groupBlocks[row.key] ?? '',
    });
    console.log(block ? block.split('\n').slice(2).map((line) => `   ${line}`).join('\n') : '   （都被预渲染卡覆盖了，不会重复注入）');
  }
  console.log('');
}
