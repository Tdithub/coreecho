// 只读 dry-run：读真记忆卡 → 用 queryCore 跑几条样例消息 + 不同场地 → 看效果。
// 不改任何数据。用法：node scripts/dryrun-core-terminal.mjs [记忆卡路径]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { queryCore } from '../src/core-terminal.js';
import { recordVenueCeiling } from '../src/venue-gate.js';

const cardPath = process.argv[2] || path.join(os.homedir(), '.dsh', 'coreecho', 'characters', 'char-mw5te5m9', 'memory', 'memory-card.json');
const card = JSON.parse(readFileSync(cardPath, 'utf8'));
const records = card.records ?? [];
console.log(`records = ${records.length}`);

// 先看场地天花板分布（ceiling 0/1/2 各多少条）
const ceilDist = { 0: 0, 1: 0, 2: 0 };
for (const r of records) ceilDist[recordVenueCeiling(r)] = (ceilDist[recordVenueCeiling(r)] ?? 0) + 1;
console.log(`ceiling 分布  公开(0)=${ceilDist[0]}  半公开(1)=${ceilDist[1]}  私密(2)=${ceilDist[2]}`);

const config = {
  enabled: true,
  venueGate: { enabled: true },
  affect: true,
  predict: { enabled: true, topK: 4, minSimilarity: 0.15 },
  schema: { enabled: true, schemaNMin: 3, schemaTopN: 3 },
};

const samples = [
  { message: '今晚吃火锅吗' },
  { message: '我好难过' },
  { message: 'snowluma 是不是跑路了' },
  { message: '想你了' },
];

const venues = ['private', 'semi-public', 'public'];

for (const s of samples) {
  console.log(`\n========== 「${s.message}」 ==========`);
  for (const venue of venues) {
    const r = queryCore({ message: s.message, context: { venue }, card, config });
    const aff = r.affect && !r.affect.neutral ? r.affect.tone : '—';
    console.log(`\n[venue=${venue}] 可见 ${r.meta.visibleCount}/${r.meta.recordCount}`);
    console.log(`  语气: ${aff}`);
    if (r.schemas.length) {
      console.log(`  图式(${r.schemas.length}):`);
      for (const sc of r.schemas) console.log(`    · ${sc.centroid}（${sc.memberCount}次）`);
    }
    if (r.memories.length) {
      console.log(`  记忆(${r.memories.length}):`);
      for (const m of r.memories) {
        const src = m.knowledgeSource || '?';
        console.log(`    · [${src}/${m.label || '?'}] ${m.text}`);
      }
    } else {
      console.log(`  记忆: (无召回)`);
    }
    if (r.prediction) {
      console.log(`  预测: Vp=${r.prediction.Vp} Vn=${r.prediction.Vn} I=${r.prediction.I} approach=${r.prediction.approach} → ${r.decision}`);
    }
  }
}
