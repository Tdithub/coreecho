// [localpatch:core-shadow] CORE 决策脑 shadow 数据分布报告。
// 读 ~/.dsh/coreecho/core-shadow.jsonl（shadow 模式写入的影子记录），汇总分布，
// 并按「翻转点火」的四条验收条件（docs/CORE-CENTRIC-ARCHITECTURE.md §10.3）逐条打勾/打叉。
// 只读，零副作用。用法：npm run core:shadow:report
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const SHADOW_FILE = process.env.CORE_SHADOW_FILE || path.join(DSH_HOME, 'coreecho', 'core-shadow.jsonl');

// ── 点火门槛（§10.3，跟架构文档保持同步）──────────────────────────────────
const GATE = {
  C1: { minRecords: 500, minVenues: 2, minDays: 7 },
  C2: { minDecisions: 2, minNonNeutralToneRatio: 0.10 },
  C3: { maxDirtyRatio: 0.01 },
  C4: { sampleSize: 20 },
};

function pct(n, d) {
  if (!d) return '0%';
  return `${((n / d) * 100).toFixed(1)}%`;
}

function mean(vals) {
  const list = vals.filter((v) => Number.isFinite(Number(v)));
  if (!list.length) return null;
  return list.reduce((a, b) => a + Number(b), 0) / list.length;
}

function minMax(vals) {
  const list = vals.filter((v) => Number.isFinite(Number(v))).map(Number);
  if (!list.length) return null;
  return { min: Math.min(...list), max: Math.max(...list) };
}

function main() {
  if (!fs.existsSync(SHADOW_FILE)) {
    console.log('还没有 shadow 数据。');
    console.log(`  期望路径：${SHADOW_FILE}`);
    console.log('  原因：shadow 代码是新增的，需要重启 DeepSeek Desktop 让 bridge 重新加载，');
    console.log('  之后记忆卡每摄取新记录（QQ 消息/桌宠对话进来）才会开始写影子记录。');
    process.exit(0);
  }

  const raw = fs.readFileSync(SHADOW_FILE, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim());
  if (!lines.length) {
    console.log('shadow 文件是空的（还没有任何记录）。');
    process.exit(0);
  }

  const records = [];
  let dirty = 0;
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {
      dirty += 1;
    }
  }

  const total = records.length;
  console.log('═══════════════════════════════════════════════════════════');
  console.log('CORE 决策脑 shadow 分布报告');
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`文件：${SHADOW_FILE}`);
  console.log(`有效记录：${total}　脏行（解析失败）：${dirty}`);

  if (!total) {
    console.log('没有有效记录，无法统计。');
    process.exit(0);
  }

  // 时间跨度
  const times = records.map((r) => r?.at).filter((t) => !Number.isNaN(Date.parse(t))).map((t) => Date.parse(t));
  const spanDays = times.length ? Math.max(1, Math.round((Math.max(...times) - Math.min(...times)) / 86400000)) : 0;
  const byDay = new Map();
  for (const t of times) {
    const d = new Date(t).toISOString().slice(0, 10);
    byDay.set(d, (byDay.get(d) || 0) + 1);
  }
  console.log(`时间跨度：${spanDays} 天（${byDay.size} 个自然日）`);
  console.log(`日均：${(total / Math.max(1, byDay.size)).toFixed(1)} 条`);

  // venue 分布
  const venue = new Map();
  for (const r of records) {
    const v = String(r?.venue ?? '(空)');
    venue.set(v, (venue.get(v) || 0) + 1);
  }
  console.log('\n【场地 venue】');
  for (const [k, v] of [...venue.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v} (${pct(v, total)})`);
  }

  // relation 分布
  const relation = new Map();
  for (const r of records) {
    const rel = Number(r?.relation);
    const label = Number.isFinite(rel) ? ['陌生', '眼熟', '熟人', '亲近', '自己人'][rel] ?? `档${rel}` : '(空)';
    relation.set(label, (relation.get(label) || 0) + 1);
  }
  console.log('\n【好感档位 relation】');
  for (const [k, v] of [...relation.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v} (${pct(v, total)})`);
  }

  // tone 分布
  const tone = new Map();
  for (const r of records) {
    const t = String(r?.tone ?? '(空)');
    tone.set(t, (tone.get(t) || 0) + 1);
  }
  console.log('\n【语气 tone】');
  for (const [k, v] of [...tone.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v} (${pct(v, total)})`);
  }

  // decision 分布
  const decision = new Map();
  for (const r of records) {
    const d = String(r?.decision ?? '(空)');
    decision.set(d, (decision.get(d) || 0) + 1);
  }
  console.log('\n【决策倾向 decision】');
  for (const [k, v] of [...decision.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v} (${pct(v, total)})`);
  }

  // 情绪预测统计
  const numField = (name) => records.map((r) => Number(r?.[name])).filter((v) => Number.isFinite(v));
  console.log('\n【情绪预测统计】（Vp 正向效价 / Vn 负向 / I 强度 / approach 趋近度 / likingNet 好感）');
  for (const f of ['Vp', 'Vn', 'I', 'approach', 'likingNet']) {
    const mm = minMax(records.map((r) => r?.[f]));
    const m = mean(records.map((r) => r?.[f]));
    console.log(`  ${f}: 均值 ${m === null ? '—' : m.toFixed(3)}　范围 ${mm ? `[${mm.min.toFixed(3)}, ${mm.max.toFixed(3)}]` : '—'}`);
  }

  // 图式/可见/记录数统计
  console.log('\n【每轮记忆量】（schemaCount 图式数 / visibleCount 场地过滤后可见 / recordCount 原始记录数）');
  for (const f of ['schemaCount', 'visibleCount', 'recordCount']) {
    const m = mean(records.map((r) => r?.[f]));
    console.log(`  ${f}: 均值 ${m === null ? '—' : m.toFixed(1)}`);
  }

  // ── 点火条件检查（§10.3）───────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('翻转点火条件（§10.3）—— shadow → enabled=true 的验收');
  console.log('═══════════════════════════════════════════════════════════');

  const nonNeutral = [...tone.entries()].filter(([k]) => k !== 'neutral' && k !== '(空)').reduce((a, [, v]) => a + v, 0);
  const nonNeutralRatio = nonNeutral / total;
  const dirtyRatio = dirty / (total + dirty);
  const c1ok = total >= GATE.C1.minRecords && venue.size >= GATE.C1.minVenues && spanDays >= GATE.C1.minDays;
  const c2ok = decision.size >= GATE.C2.minDecisions && nonNeutralRatio >= GATE.C2.minNonNeutralToneRatio;
  const c3ok = dirtyRatio < GATE.C3.maxDirtyRatio;
  const c4 = '（需人工抽查，见下方样本）';

  console.log(`\nC1 覆盖充分（≥${GATE.C1.minRecords} 条 + ≥${GATE.C1.minVenues} 场地 + ≥${GATE.C1.minDays} 天）: ${c1ok ? '✅' : '❌'}  [${total}/${GATE.C1.minRecords} 条, ${venue.size}/${GATE.C1.minVenues} 场地, ${spanDays}/${GATE.C1.minDays} 天]`);
  console.log(`C2 决策有区分度（≥${GATE.C2.minDecisions} 种决策 + 非 neutral 语气 ≥${(GATE.C2.minNonNeutralToneRatio * 100).toFixed(0)}%）: ${c2ok ? '✅' : '❌'}  [${decision.size}/${GATE.C2.minDecisions} 种, 非 neutral ${(nonNeutralRatio * 100).toFixed(1)}%]`);
  console.log(`C3 低故障率（脏数据 <${(GATE.C3.maxDirtyRatio * 100).toFixed(0)}%）: ${c3ok ? '✅' : '❌'}  [${(dirtyRatio * 100).toFixed(2)}%]`);
  console.log(`C4 决策合理（抽样 ${GATE.C4.sampleSize} 条人工检查 decision 与 message 语义匹配）: ${c4}`);

  const passCount = [c1ok, c2ok, c3ok].filter(Boolean).length;
  console.log(`\n自动检查：${passCount}/3 通过（C4 需人工）。观察满一周 + 四条全满足，才把 memoryCard.core 从 shadow:true 翻成 enabled:true。`);

  // C4 抽样样本：按时间均匀抽 GATE.C4.sampleSize 条
  const step = Math.max(1, Math.floor(total / GATE.C4.sampleSize));
  const samples = [];
  for (let i = 0; i < total && samples.length < GATE.C4.sampleSize; i += step) samples.push(records[i]);
  console.log('\n【C4 抽样样本】（message → decision，供人工核对决策是否合理）');
  for (const s of samples) {
    const msg = String(s?.message ?? '').slice(0, 40);
    console.log(`  [${s?.venue ?? '?'}/${s?.tone ?? '?'}] "${msg}" → ${s?.decision ?? '(空)'}`);
  }

  console.log('\n（每天跑一次即可；数据够一周后回来对照这四条。）');
}

try {
  main();
} catch (err) {
  console.error(`core:shadow:report 失败：${err?.message ?? err}`);
  process.exit(1);
}
