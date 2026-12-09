// 一次性维护脚本：把真机 relations.json 里过期的 tier 字段按现份数重算。
//
// 背景：2026-12-09 把档位门槛从 [0,5,12,22,40] 抬到 [0,12,30,55,100]，
// 档案里的 tier 是旧算法写下的快照，不重算就会出现「describePerson 说陌生、
// 总览说眼熟」这种一份档案两种结论。只改 tier 字段，**不动 points**——
// 主人已拍板「不缩放，按新标准重算」，份数是多少就是多少。
import fs from 'node:fs';
import { ensurePoints, effectiveTier, decayedPoints } from '../src/relations.js';

const file = process.argv[2];
if (!file) {
  console.error('用法: node scripts/fix-stale-relation-tiers.mjs <relations.json 路径>');
  process.exit(2);
}

const db = JSON.parse(fs.readFileSync(file, 'utf8'));
const bak = file + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(file, bak);
console.log('备份:', bak);
console.log('');

let changed = 0;
const fix = (recs, kind) => {
  for (const rec of Object.values(recs || {})) {
    const oldTier = rec.tier;
    ensurePoints(rec); // 老档案只有 tier 时按门槛补 points
    rec.tier = effectiveTier(rec, decayedPoints(rec));
    const mark = oldTier === rec.tier ? '  ' : '→ ';
    if (oldTier !== rec.tier) changed += 1;
    console.log(`${mark}${kind} ${rec.name}: points=${rec.points} tier ${oldTier} -> ${rec.tier}`);
  }
};
fix(db.people, '人');
fix(db.groups, '群');

fs.writeFileSync(file, JSON.stringify(db, null, 2), 'utf8');
console.log('');
console.log(`已写回，${changed} 条 tier 变了。`);
