/**
 * diagnose-memory-flags.mjs — 只读体检：把「还没开的开关」打开后会怎样，先用真实卡算一遍。
 *
 * 目的：给主人拍板用的数字，而不是「开了试试」。只读一份 memory-card.json，不写任何东西。
 *
 * 用法：
 *   node scripts/diagnose-memory-flags.mjs                 # 用实机卡
 *   node scripts/diagnose-memory-flags.mjs --card <路径>    # 指定卡
 *   node scripts/diagnose-memory-flags.mjs --json          # 只出 JSON
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { partitionByTier } from '../src/memory-tier.js';
import { DEFAULT_LIKING_CONFIG, likingIndex } from '../core/liking.js';

const argv = process.argv.slice(2);
const argOf = (name, fb = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fb;
};
const AS_JSON = argv.includes('--json');

function defaultCardPath() {
  const root = path.join(process.env.DSH_HOME || path.join(process.env.USERPROFILE || os.homedir(), '.dsh'), 'coreecho', 'characters');
  if (!fs.existsSync(root)) return null;
  for (const id of fs.readdirSync(root)) {
    const p = path.join(root, id, 'memory', 'memory-card.json');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const cardPath = argOf('--card', defaultCardPath());
if (!cardPath || !fs.existsSync(cardPath)) {
  console.error('找不到记忆卡（可用 --card 指定）');
  process.exit(1);
}
const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
const records = Array.isArray(card.records) ? card.records : [];
const now = Date.now();
const ageDaysOf = (r) => {
  const t = Date.parse(String(r?.createdAt ?? ''));
  return Number.isFinite(t) ? Math.max(0, (now - t) / 86400000) : 0;
};
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : '—');

// ① tier：只留 active 会砍掉多少、砍掉的是不是重要的
const tiers = partitionByTier(records, { activeDays: 7, activeMinW: 1.0, archiveMaxW: 0.3 });
const topByWeight = [...records].sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0)).slice(0, 30);
const topDropped = topByWeight.filter((r) => {
  const t = partitionByTier([r], { activeDays: 7, activeMinW: 1.0, archiveMaxW: 0.3 });
  return t.active.length === 0;
});
const tierOut = {
  total: records.length,
  active: tiers.active.length,
  vector: tiers.vector.length,
  archive: tiers.archive.length,
  dropRate: pct(tiers.vector.length + tiers.archive.length, records.length),
  top30Dropped: topDropped.length,
  topDroppedSamples: topDropped.slice(0, 5).map((r) => ({ w: Number(r.weight) || 0, ageDays: Math.round(ageDaysOf(r)), text: String(r.text ?? '').slice(0, 24) })),
};

// ② metacognition：置信度分布（开启后检索按 conf 加权 + 命中回冲）
const conf = records.map((r) => (Number.isFinite(Number(r.confidence)) ? Number(r.confidence) : null)).filter((v) => v !== null);
const bySource = {};
for (const r of records) {
  const k = String(r.knowledgeSource || r.source || 'unknown');
  bySource[k] = (bySource[k] || 0) + 1;
}
const metaOut = {
  withConfidence: conf.length,
  meanConfidence: conf.length ? Math.round((conf.reduce((a, b) => a + b, 0) / conf.length) * 1000) / 1000 : null,
  lowConfidence: conf.filter((c) => c < 0.6).length, // 推断/转述：开启后会往下压
  byKnowledgeSource: Object.fromEntries(Object.entries(bySource).sort((a, b) => b[1] - a[1]).slice(0, 8)),
};

// ③ assoc：联想边存量（开启后才有传播激活可跑）
const edgeCounts = records.map((r) => (Array.isArray(r.assoc) ? r.assoc.length : 0));
const assocOut = {
  recordsWithEdges: edgeCounts.filter((n) => n > 0).length,
  totalEdges: edgeCounts.reduce((a, b) => a + b, 0),
  maxEdges: edgeCounts.length ? Math.max(...edgeCounts) : 0,
};

// ④ liking：开启后每个对象的好感净值（只读计算，不改存储）
const likingCfg = { ...DEFAULT_LIKING_CONFIG, enabled: true };
const likeIndex = likingIndex(records, likingCfg);
const likes = [...likeIndex.entries()].map(([target, net]) => ({ target: String(target).slice(0, 20), net: Math.round(net * 1000) / 1000 }));
likes.sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
const likingOut = { targets: likes.length, strongest: likes.slice(0, 5) };

// ⑤ schema：已开的图式层产出
const schemaOut = { schemas: Array.isArray(card.schemas) ? card.schemas.length : 0 };

// ⑥ userModel：她自己的用户认知卡有没有落盘
const modelFile = path.join(path.dirname(path.dirname(path.dirname(cardPath))), 'user-model.json');
const userModelOut = { file: modelFile, exists: fs.existsSync(modelFile) };

const out = {
  card: cardPath,
  records: records.length,
  tier: tierOut,
  metacognition: metaOut,
  assoc: assocOut,
  liking: likingOut,
  schema: schemaOut,
  userModel: userModelOut,
};

if (AS_JSON) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`记忆卡：${cardPath}`);
  console.log(`记录：${out.records}\n`);
  console.log('① tier（只留 active 注入）：');
  console.log(`   active ${tierOut.active} / vector ${tierOut.vector} / archive ${tierOut.archive} → 会砍掉 ${tierOut.dropRate}`);
  console.log(`   权重前 30 里被砍 ${tierOut.top30Dropped} 条${tierOut.topDroppedSamples.length ? '：' + tierOut.topDroppedSamples.map((s) => `w=${s.w} ${s.ageDays}天「${s.text}」`).join(' / ') : ''}\n`);
  console.log('② metacognition（检索按置信度加权）：');
  console.log(`   有置信度 ${metaOut.withConfidence}/${out.records}，均值 ${metaOut.meanConfidence}，低于 0.6 的 ${metaOut.lowConfidence} 条`);
  console.log(`   来源分布 ${JSON.stringify(metaOut.byKnowledgeSource)}\n`);
  console.log('③ assoc（联想传播激活）：');
  console.log(`   有边的记录 ${assocOut.recordsWithEdges} 条，总边数 ${assocOut.totalEdges}，单条最多 ${assocOut.maxEdges}\n`);
  console.log('④ liking（好感反哺检索/抑制）：');
  console.log(`   对象 ${likingOut.targets} 个；最强 ${likingOut.strongest.map((x) => `${x.target}=${x.net}`).join(' / ') || '（无）'}\n`);
  console.log(`⑤ schema：${schemaOut.schemas} 个图式`);
  console.log(`⑥ userModel：${userModelOut.exists ? '已有文件' : '还没有生成'}（${userModelOut.file}）`);
}
