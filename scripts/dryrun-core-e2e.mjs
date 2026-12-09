// [localpatch:core-e2e] 真数据端到端测试（只读）。
//
// 目的：把 P1–P6 + venue-gate + core-terminal + liking(§16 v6) 整条链路放到**真实记忆卡**上跑一遍，
//   用断言（不是眼看）检查几条不该破的不变式，并量化图式层注入链路的隐私缺口。
//
// 只读：不写 memory-card.json、不写 inbox、不改任何落盘字段（用例 A 自己校验这一点）。
// 用法：node scripts/dryrun-core-e2e.mjs [记忆卡路径]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { queryCore } from '../src/core-terminal.js';
import { recordVenueCeiling, venueFilter } from '../src/venue-gate.js';
import { buildSchemas } from '../src/schema.js';
import { likingAll } from '../src/liking.js';

const cardPath = process.argv[2] || path.join(os.homedir(), '.dsh', 'coreecho', 'characters', 'char-mw5te5m9', 'memory', 'memory-card.json');
const raw = readFileSync(cardPath, 'utf8');
const card = JSON.parse(raw);
const records = card.records ?? [];

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? `  — ${detail}` : ''}`);
}

// ── 全开的终端配置（线上若开，就是这套）────────────────────────────────
const TERMINAL_CONFIG = {
  enabled: true,
  venueGate: { enabled: true, relation: { enabled: true, minTierForPrivate: 3 } },
  affect: true,
  predict: { enabled: true, topK: 4, minSimilarity: 0.15 },
  schema: { enabled: true, schemaNMin: 3, schemaTopN: 3 },
  liking: { enabled: true, halo: 0.3, kappaLike: 0.3 },
};
const MESSAGES = ['今晚吃火锅吗', '想你了', '我好难过', 'snowluma 是不是跑路了'];
const VENUES = ['private', 'semi-public', 'public'];
const DECISIONS = ['趋近', '回避', '观望'];

console.log(`记忆卡: ${cardPath}`);
console.log(`记录数: ${records.length}\n`);

// ── A. 只读性：终端跑完不许改动卡 ────────────────────────────────────────
const before = JSON.stringify(card);
for (const m of MESSAGES) {
  for (const v of VENUES) queryCore({ message: m, context: { venue: v, relation: 4 }, card, config: TERMINAL_CONFIG });
}
check('A 只读：终端跑完记忆卡逐字节不变', JSON.stringify(card) === before);

// ── B/C. 场地过滤：单调 + 独立校验不泄漏 ─────────────────────────────────
const counts = { private: 0, 'semi-public': 0, public: 0 };
let leakPublic = 0;
let leakSemi = 0;
for (const v of VENUES) {
  const r = queryCore({ message: '今晚吃火锅吗', context: { venue: v, relation: 4 }, card, config: TERMINAL_CONFIG });
  counts[v] = r.meta.visibleCount;
}
check('B 场地单调：私密 ≥ 半公开 ≥ 公开',
  counts.private >= counts['semi-public'] && counts['semi-public'] >= counts.public,
  `私密 ${counts.private} / 半公开 ${counts['semi-public']} / 公开 ${counts.public}`);

// 独立校验（不依赖 venue-gate 自己的判断）：不许出现「天花板高于当前场地」的记录。
// [localpatch:c2-venue-ceiling] 2026-12-09 修：原判据把 `conversationKey.startsWith('group:')`
//   也算「私密来源」，于是半公开场地里每一条群记录 (473 条) 都被计成泄漏——但群聊的天花板
//   本来就是 1（半公开），它出现在 semi-public 完全合规。判据要表达的是：
//     **某场地里不许出现「本该更私密」的记录**，即 ceiling(record) > rank(venue)。
//   现在直接用 recordVenueCeiling 的独立重算，而不是另抄一份规则（另抄一份就会再漂一次）。
const RANK_OF = { public: 0, 'semi-public': 1, private: 2 };
for (const v of VENUES) {
  const visible = venueFilter(records, v, 4, TERMINAL_CONFIG.venueGate);
  const bad = visible.filter((r) => recordVenueCeiling(r) > RANK_OF[v]);
  if (v === 'public') leakPublic = bad.length;
  if (v === 'semi-public') leakSemi = bad.length;
}
check('C 公开场地无越级记录（天花板 > 0 的不该出现）', leakPublic === 0, `泄漏 ${leakPublic} 条`);
check('C2 半公开场地无越级记录（天花板 > 1 的不该出现）', leakSemi === 0, `泄漏 ${leakSemi} 条`);

// 场地单调性已经在 B 里验过；这里补一条「半公开场地确实放行了群记录」，
// 防止将来把 venue-gate 改严到「连群聊都不给」，表面全绿实际把功能关死。
const semiVisible = venueFilter(records, 'semi-public', 4, TERMINAL_CONFIG.venueGate);
const semiGroupRecords = records.filter((r) => String(r.conversationKey ?? '').startsWith('group:')
  && r.private !== true && r.sensitive !== true).length;
check('C3 半公开场地确实放行群记录（没把功能一起关死）',
  semiGroupRecords === 0 || semiVisible.length >= semiGroupRecords - 2,
  `半公开可见 ${semiVisible.length} / 应可见群记录 ${semiGroupRecords}`);

// ── D. 好感闸门（venue-gate 第二维度）───────────────────────────────────
const asStranger = venueFilter(records, 'private', 0, TERMINAL_CONFIG.venueGate);
const asClose = venueFilter(records, 'private', 4, TERMINAL_CONFIG.venueGate);
const strangerPrivate = asStranger.filter((r) => r.private === true || r.sensitive === true).length;
check('D 陌生人对私密场地拿不到 private/sensitive 记录',
  strangerPrivate === 0 && asStranger.length <= asClose.length,
  `陌生 ${asStranger.length} 条 / 自己人 ${asClose.length} 条`);

// ── E/F. 每个消息×场地：预测数值与决策合法性 + 好感边界 ──────────────────
let numBad = 0;
let decBad = 0;
let netBad = 0;
let emptyRecall = 0;
for (const m of MESSAGES) {
  for (const v of VENUES) {
    const r = queryCore({ message: m, context: { venue: v, relation: 4 }, card, config: TERMINAL_CONFIG });
    if (r.prediction) {
      for (const k of ['Vp', 'Vn', 'I', 'approach']) {
        const n = r.prediction[k];
        if (!Number.isFinite(n) || n < 0 || n > 1) numBad += 1;
      }
    }
    if (r.decision !== null && !DECISIONS.includes(r.decision)) decBad += 1;
    for (const l of r.liking) if (!Number.isFinite(l.net) || l.net < -1 || l.net > 1) netBad += 1;
    if (!r.memories.length) emptyRecall += 1;
  }
}
check('E 预测数值都在 [0,1]（无 NaN）', numBad === 0, `越界 ${numBad} 个`);
check('E2 决策只有 趋近/回避/观望', decBad === 0, `非法 ${decBad} 个`);
check('F 好感 net 都在 [−1,1]', netBad === 0, `越界 ${netBad} 个`);
{
  const miss = {};
  for (const v of VENUES) {
    miss[v] = 0;
    for (const m of MESSAGES) {
      const r = queryCore({ message: m, context: { venue: v, relation: 4 }, card, config: TERMINAL_CONFIG });
      if (!r.memories.length) miss[v] += 1;
    }
  }
  console.log(`   （参考：${MESSAGES.length} 条消息里没召回记忆的次数 — 私密 ${miss.private} / 半公开 ${miss['semi-public']} / 公开 ${miss.public}；`
    + `半公开+公开没数据是因为 803 条全是私密来源）`);
}

// ── F2. 好感反哺 v6 是否看得见（真实数据、光环偏置前后对比）──────────────
{
  const base = { ...TERMINAL_CONFIG, liking: { ...TERMINAL_CONFIG.liking, enabled: false } };
  const m = '想你了';
  const off = queryCore({ message: m, context: { venue: 'private', relation: 4 }, card, config: base });
  const on = queryCore({ message: m, context: { venue: 'private', relation: 4 }, card, config: TERMINAL_CONFIG });
  const changed = JSON.stringify(off.prediction) !== JSON.stringify(on.prediction);
  check('F2 好感反哺在真数据上确实改变了预测（不是空转）', changed,
    `关: Vp=${off.prediction?.Vp} → 开: Vp=${on.prediction?.Vp}（likingNet=${on.prediction?.likingNet}）`);
  const tops = likingAll(venueFilter(records, 'private', 4, TERMINAL_CONFIG.venueGate), TERMINAL_CONFIG.liking).slice(0, 3);
  console.log('   好感榜前三：');
  for (const l of tops) console.log(`     · ${l.target}  net=${l.net}  (${l.count} 条记忆)`);
}

// ── G. 图式层注入链路的隐私缺口（量化）─────────────────────────────────
{
  const cfg = TERMINAL_CONFIG.schema;
  const allSchemas = buildSchemas(records, cfg);
  const pubVisible = venueFilter(records, 'public', 4, TERMINAL_CONFIG.venueGate);
  const pubSchemas = buildSchemas(pubVisible, cfg);
  const byId = new Map(records.map((r) => [String(r.id), r]));
  let nonPublicMembers = 0;
  let clustersWithNonPublic = 0;
  for (const s of allSchemas) {
    let hit = 0;
    for (const id of s.memberIds ?? []) {
      const rec = byId.get(String(id));
      if (rec && recordVenueCeiling(rec) > 0) hit += 1;
    }
    nonPublicMembers += hit;
    if (hit > 0) clustersWithNonPublic += 1;
  }
  console.log(`\n图式层（只看注入链路会用的 card.schemas = 全量记录聚类）：`);
  console.log(`   全量聚类出 ${allSchemas.length} 个簇，其中 ${clustersWithNonPublic} 个含非公开来源成员（共 ${nonPublicMembers} 条成员）`);
  console.log(`   若先按「公开场地」过滤再聚类：${pubSchemas.length} 个簇（成员全为公开来源）`);
  check('G 终端的图式 = 过滤后聚类（公开场地下不该有私密来源的稳定认知）',
    pubSchemas.every((s) => (s.memberIds ?? []).every((id) => recordVenueCeiling(byId.get(String(id)) ?? {}) === 0)));
  if (clustersWithNonPublic > 0) {
    console.log('   ⚠️  缺口：memory-card 注入链路（src/memory-card.js:3546-3548）直接用 card.schemas，');
    console.log('       而 src/schema.js:125 的 refreshSchemas 吃的是**全量 records** → 上面这些非公开来源的「稳定认知」');
    console.log('       会原样出现在 QQ/B站 的注入块里。终端那条链路是对的（先过滤再聚类）。');
  }
}

// ── H. 诊断：真数据上的好感到底是什么样（尤其 owner 为负这件事）──────────
{
  const vis = venueFilter(records, 'private', 4, TERMINAL_CONFIG.venueGate);
  const all = likingAll(vis, TERMINAL_CONFIG.liking);
  console.log('\n好感诊断（私密场地 · 全部可见记录）：');
  console.log(`   聚出 ${all.length} 个对象（target）：${all.map((l) => `${l.target}(net=${l.net.toFixed(3)}, ${l.count}条)`).join('  ')}`);
  if (!all.length) {
    console.log('   （一个对象都没聚出来 — targetOf 在真数据上退化）');
  } else {
    const top = all[0];
    const owners = vis.filter((r) => (r.tags ?? []).includes('owner'));
    let pos = 0;
    let neg = 0;
    let eq = 0;
    let sumP = 0;
    let sumN = 0;
    for (const r of owners) {
      const vp = Number(r.eValencePos) || 0;
      const vn = Number(r.eValenceNeg) || 0;
      sumP += vp;
      sumN += vn;
      if (vp > vn) pos += 1;
      else if (vn > vp) neg += 1;
      else eq += 1;
    }
    console.log(`   对象 ${top.target}：L⁺=${top.Lp}  L⁻=${top.Ln}  net=${top.net.toFixed(4)}  count=${top.count}`);
    console.log(`   其中正>负 ${pos} 条 / 负>正 ${neg} 条 / 相等 ${eq} 条；平均 V⁺=${(sumP / (owners.length || 1)).toFixed(3)}  V⁻=${(sumN / (owners.length || 1)).toFixed(3)}`);
    const labels = {};
    for (const r of owners) labels[r.eLabel || '(空)'] = (labels[r.eLabel || '(空)'] ?? 0) + 1;
    console.log(`   label 分布：${Object.entries(labels).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    // 微小负效价是哪来的？看 eSource + 中性记录的净效价
    const src = {};
    for (const r of owners) src[r.eSource || '(空)'] = (src[r.eSource || '(空)'] ?? 0) + 1;
    console.log(`   eSource 分布：${Object.entries(src).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' ')}`);
    const neutral = owners.filter((r) => (r.eLabel || '') === '中性');
    const negNeutral = neutral.filter((r) => (Number(r.eValence) || 0) < -0.01).length;
    const avgNet = neutral.reduce((s, r) => s + (Number(r.eValence) || 0), 0) / (neutral.length || 1);
    const weak = owners.filter((r) => Math.abs(Number(r.eValence) || 0) < 0.2).length;
    console.log(`   中性 ${neutral.length} 条里 ${negNeutral} 条净效价为负，平均净效价=${avgNet.toFixed(4)}；`);
    console.log(`   全体中 |净效价|<0.2 的「弱信号」有 ${weak}/${owners.length} 条`);
    console.log(`   → net 的分母只有 L⁺+L⁻=${(top.Lp + top.Ln).toFixed(4)}，把 ~0.05 量级的弱信号放大成了 ${top.net.toFixed(3)} 的极端读数`);
  }
}

// ── 汇总 ────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
console.log(`\n===== 端到端：${results.length - failed.length}/${results.length} 通过 =====`);
for (const f of failed) console.log(`  ❌ ${f.name} ${f.detail}`);
process.exitCode = failed.length ? 1 : 0;

// ── 数据回传：把「终端作为总闸」到底拦了什么，落成结构化 JSON ────────────
// [localpatch:e2e-report] 用户要求「测试数据返回仓库」：每次跑完把关键数字写进
//   docs/reports/core-e2e-gate.json，供仓库里追踪闸门随数据漂移的变化。
//   只写比值和计数，**不写任何记忆原文**（这个文件是要进 git 的）。
function gateReport() {
  const rank = { public: 0, 'semi-public': 1, private: 2 };
  const byCeiling = { 0: 0, 1: 0, 2: 0 };
  for (const r of records) byCeiling[recordVenueCeiling(r)] = (byCeiling[recordVenueCeiling(r)] ?? 0) + 1;
  const perVenue = {};
  for (const v of VENUES) {
    const before = records.length;
    const after = venueFilter(records, v, 4, TERMINAL_CONFIG.venueGate).length;
    const stranger = venueFilter(records, v, 0, TERMINAL_CONFIG.venueGate).length;
    perVenue[v] = {
      total: before,
      visibleAsSelf: after,
      blockedAsSelf: before - after,
      visibleAsStranger: stranger,
      blockedAsStranger: before - stranger,
      // 这个场地到底放行了哪些天花板等级（= 闸门口径的可读快照）
      passedCeilings: [0, 1, 2].filter((c) => c <= rank[v]),
    };
  }
  // 各会话来源计数：跨群/跨私聊是否存在，一眼可查
  const sources = { group: 0, private: 0, pet: 0, bili: 0, other: 0 };
  for (const r of records) {
    const ck = String(r.conversationKey ?? '');
    if (ck.startsWith('group:')) sources.group += 1;
    else if (ck.startsWith('private:')) sources.private += 1;
    else if (ck.startsWith('pet:') || r.platform === 'pet') sources.pet += 1;
    else if (String(r.platform ?? '') === 'bili') sources.bili += 1;
    else sources.other += 1;
  }
  return {
    generatedAt: new Date().toISOString(),
    cardPath: path.basename(path.dirname(path.dirname(cardPath))) + '/memory/memory-card.json',
    recordCount: records.length,
    checks: { total: results.length, passed: results.length - failed.length, failed: failed.map((f) => f.name) },
    venueCeilingDistribution: byCeiling,
    perVenue,
    sources,
  };
}
try {
  const outDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'docs', 'reports');
  mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'core-e2e-gate.json');
  writeFileSync(outFile, `${JSON.stringify(gateReport(), null, 2)}\n`, 'utf8');
  console.log(`\n闸门数据已写回仓库：docs/reports/core-e2e-gate.json`);
} catch (e) {
  console.log(`\n（闸门数据写回失败，不影响测试结论：${e.message}）`);
}
