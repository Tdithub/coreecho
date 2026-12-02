// [localpatch:metacognition] dry-run：用真实 memory-card.json 跑知识来源分类，量误判率。
// 只读、不写盘、不改任何数据。跑法：node scripts/dryrun-metacognition.mjs <memory-card.json>
import { readFileSync } from 'node:fs';
import { classifyKnowledgeSource } from '../src/metacognition.js';

const file = process.argv[2] || process.env.USERPROFILE + '\\.dsh\\coreecho\\characters\\char-mw5te5m9\\memory\\memory-card.json';
const raw = readFileSync(file, 'utf8');
const parsed = JSON.parse(raw);
const records = Array.isArray(parsed) ? parsed : (parsed.records ?? []);

const counts = { experience: 0, inference: 0, social: 0 };
const socialSamples = [];
const inferenceSamples = [];
const noText = [];

for (const rec of records) {
  const text = rec.text ?? '';
  const title = rec.title ?? '';
  if (!text && !title) { noText.push(rec.id); continue; }
  const src = classifyKnowledgeSource({ text, title, source: rec.source, kind: rec.kind });
  counts[src] = (counts[src] ?? 0) + 1;
  if (src === 'social') socialSamples.push({ id: rec.id, kind: rec.kind, source: rec.source, text: (text || title) });
  if (src === 'inference') inferenceSamples.push({ id: rec.id, kind: rec.kind, source: rec.source, text: (text || title) });
}

console.log('== 总记录 ==', records.length, '  无文本跳过:', noText.length);
console.log('== 分类计数 ==');
console.log(JSON.stringify(counts, null, 0));
console.log('== 判成 social（转述）的样本（人工看误判）==', socialSamples.length, '条');
for (const s of socialSamples) console.log('  [social]', s.id, `(${s.kind})`, s.text);
console.log('== 判成 inference（推断）的样本 ==', inferenceSamples.length, '条');
for (const s of inferenceSamples) console.log('  [inference]', s.id, `(${s.kind})`, s.text);
