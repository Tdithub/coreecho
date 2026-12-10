#!/usr/bin/env node
/**
 * 召回评测 CLI（P1）。
 *
 *   node scripts/eval-recall.mjs                     # 跑全部 case，打印报告（失败退出码 1）
 *   node scripts/eval-recall.mjs --surface=vector    # 只跑某一路
 *   node scripts/eval-recall.mjs --cases=<path>      # 换评测集
 *   node scripts/eval-recall.mjs --json              # 机器可读输出（给 CI / 回归比对）
 *   node scripts/eval-recall.mjs --live              # 只读真实角色数据，打印卡片实际浮上来的内容（不作断言）
 *
 * 只读：除 --live 外只碰临时目录；--live 只读线上记忆卡，不写任何文件。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatRecallReport, runRecallEval } from './lib/recall-eval.mjs';
import { loadMemoryCard, renderMemoryCard, resolveMemoryCardPaths } from '../src/memory-card.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CASES = path.join(HERE, 'fixtures', 'recall-cases.jsonl');

function parseArgs(argv) {
  const out = { cases: DEFAULT_CASES, surface: '', json: false, live: false, conversationKey: '', platform: 'qq' };
  for (const item of argv) {
    const [key, value] = String(item).split('=');
    if (key === '--cases' && value) out.cases = path.resolve(value);
    else if (key === '--surface' && value) out.surface = value;
    else if (key === '--conversationKey' && value) out.conversationKey = value;
    else if (key === '--platform' && value) out.platform = value;
    else if (key === '--json') out.json = true;
    else if (key === '--live') out.live = true;
  }
  return out;
}

/** 找到当前角色的记忆目录（和桥接同一份 `characters/current.json`）。 */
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

function runLive(args) {
  const dir = liveMemoryDir();
  if (!dir) {
    console.error('找不到角色记忆目录（看 DSH_HOME / DSH_MEME_HOME / characters/current.json）。');
    return 1;
  }
  const paths = resolveMemoryCardPaths(dir);
  const card = loadMemoryCard(paths);
  if (!card) {
    console.error(`读不到记忆卡：${paths.json}`);
    return 1;
  }
  const text = renderMemoryCard(card, {
    platform: args.platform === 'bili' ? 'bili' : 'qq',
    conversationKey: args.conversationKey,
    maxChars: 2200,
    now: Date.now(),
  });
  console.log(`记忆卡：${paths.json}（${card.records.length} 条记录）`);
  console.log(`平台 ${args.platform}${args.conversationKey ? ` · 会话 ${args.conversationKey}` : ' · 未指定会话'}`);
  console.log('—'.repeat(60));
  console.log(text || '(这块卡是空的：没有任何一条能进这个会话)');
  console.log('—'.repeat(60));
  const lines = text ? text.split('\n').length : 0;
  console.log(`${text.length} 字 / ${lines} 行（--live 只展示，不作断言）`);
  return 0;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.live) return runLive(args);
  if (!fs.existsSync(args.cases)) {
    console.error(`评测集不存在：${args.cases}`);
    return 1;
  }
  const text = fs.readFileSync(args.cases, 'utf8');
  let payload;
  try {
    payload = runRecallEval({ text, tmpRoot: os.tmpdir() });
  } catch (error) {
    console.error(String(error?.message ?? error));
    return 1;
  }
  const results = args.surface ? payload.results.filter((row) => row.surface === args.surface) : payload.results;
  const metrics = args.surface ? payload.metrics.filter((row) => row.surface === args.surface) : payload.metrics;
  if (args.json) {
    console.log(JSON.stringify({ cases: args.cases, results, metrics }, null, 2));
  } else {
    console.log(formatRecallReport({ results, metrics }));
  }
  return results.every((row) => row.pass) ? 0 : 1;
}

process.exitCode = main();
