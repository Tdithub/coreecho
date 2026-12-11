#!/usr/bin/env node
// repair-pasted-records.mjs — 修「粘贴物整段成一条记忆」的历史脏数据（PITFALLS #179）。
//
// 干的活：把正文里的日记/聊天记录表头行与裸时间行剥掉，标题按剥完的正文重建
// （原来标题是照抄表头，重建后是「和土豆：我是小回音，也叫小鲸鱼…」）。
// 只动正文以表头/裸时间开场的记录，别的一条不碰。
//
//   node scripts/repair-pasted-records.mjs           # 预演，只报不改
//   node scripts/repair-pasted-records.mjs --write   # 落盘（先备份 .bak-<时间戳>）

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { scrubPastedStructure } from '../core/memory-card.js';

const write = process.argv.includes('--write');
const CHAR_DIR = process.env.COREE_ECHO_CHAR
  ?? path.join(os.homedir(), '.dsh', 'surfcore', 'characters', 'char-mw5te5m9');
const FILE = process.argv.find((a) => a.endsWith('.json'))
  ?? path.join(CHAR_DIR, 'memory', 'memory-card.json');

const short = (text, max = 24) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

const card = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const records = Array.isArray(card.records) ? card.records : [];

// 知识图谱里同源的垃圾：三元组的主语是粘贴进来的表头片段（「— — 2026-12-9 — — 17:11:52 我」）。
// 这类三元组没有任何意义，留着还会被当成「她学到的东西」。
const triples = Array.isArray(card.knowledgeGraph?.triples) ? card.knowledgeGraph.triples : [];
const junkTriples = [];
for (const t of triples) {
  if (!Array.isArray(t)) continue;
  const head = String(t[0] ?? '');
  if (!head) continue;
  if (scrubPastedStructure(head).trim().length < 4) junkTriples.push(t);
}
if (junkTriples.length) {
  console.log(`知识图谱：命中粘贴垃圾三元组 ${junkTriples.length} 条（例句：${JSON.stringify(String(junkTriples[0][0]).slice(0, 30))}）`);
}

const hits = [];
const emptied = [];
for (const r of records) {
  const text = String(r.text ?? '');
  const cleaned = scrubPastedStructure(text);
  if (cleaned === text) continue;           // 没结构噪声，别碰
  if (cleaned.length < 4) {
    // 剥完只剩空串（例如正文本来就只有一行裸时间 `14:00`）：
    // 这不是「粘贴噪声」，是低信息记录本身——不动它，交给低信息闸/人工清理。
    emptied.push(r);
    continue;
  }
  const oldTitle = String(r.title ?? '');
  const owner = String(r.speaker ?? '').trim();
  const title = owner ? `和${owner}：${short(cleaned)}` : short(cleaned);
  hits.push({ r, cleaned, oldTitle, title });
}

console.log(`file: ${FILE}`);
console.log(`records: ${records.length}  命中: ${hits.length}  剥完为空（跳过）: ${emptied.length}`);
for (const r of emptied) console.log(`  skip ${r.id}  ${JSON.stringify(String(r.text))}  title=${JSON.stringify(String(r.title ?? ''))}`);
for (const h of hits) {
  console.log('---');
  console.log(`id    ${h.r.id}  stage=${h.r.stage}  w=${h.r.weight}`);
  console.log(`title ${JSON.stringify(h.oldTitle)}`);
  console.log(`  →   ${JSON.stringify(h.title)}`);
  console.log(`text  ${JSON.stringify(String(h.r.text).slice(0, 40))} …`);
  console.log(`  →   ${JSON.stringify(h.cleaned.slice(0, 40))} …  (${String(h.r.text).length} → ${h.cleaned.length} 字)`);
}

if (!write) {
  console.log('\n（预演。加 --write 落盘）');
  process.exit(0);
}
if (!hits.length && !junkTriples.length) process.exit(0);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const bak = `${FILE}.bak-${stamp}`;
fs.copyFileSync(FILE, bak);
for (const h of hits) {
  h.r.text = h.cleaned;
  h.r.title = h.title;
  h.r.pastedScrubbedAt = new Date().toISOString();
}
if (junkTriples.length && Array.isArray(card.knowledgeGraph?.triples)) {
  const junk = new Set(junkTriples);
  card.knowledgeGraph.triples = card.knowledgeGraph.triples.filter((t) => !junk.has(t));
}
const tmp = `${FILE}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(card, null, 1), 'utf8');
fs.renameSync(tmp, FILE);
console.log(`\n已改写 ${hits.length} 条；备份 ${path.basename(bak)}`);

// 改完 json 必须重渲染注入块：prompt-qq.md 是卡的投影，不重渲染就是
// 「卡里干净了、提示词里还是旧文本」（PITFALLS #181）。这里直接调 core 的自愈入口。
try {
  const { ensurePromptBlocksFresh, resolveMemoryCardPaths } = await import('../core/memory-card.js');
  const r = ensurePromptBlocksFresh(resolveMemoryCardPaths(path.dirname(FILE)), {});
  console.log(`注入块：${r.refreshed ? '已重渲染' : `跳过（${r.reason}）`}`);
} catch (e) {
  console.log(`注入块重渲染失败（下次唤醒会自愈）：${e?.message ?? e}`);
}
