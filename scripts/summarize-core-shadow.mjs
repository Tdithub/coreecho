// [localpatch:core-shadow] 汇总 shadow 观测：core-shadow.jsonl → 终端健康报告 + 点火门禁
//
// 只读。兼容三种行格式（2026-11-21 shadow 统一前的旧数据仍在文件里，且**旧 bridge 行没有 v 字段**）：
//   · v2（现行，src/core-terminal.js 的 coreShadowRecord + 我们的脱敏口径）：
//       { v:2, at, key, venue, relation, text, textDropped, tone, decision(字符串),
//         Vp,Vn,I,approach,likingNet, schemaCount, visibleCount, recordCount,
//         memories:[{valence,weight,confidence}...], liking:[...] }
//   · bridge-legacy（另一会话 bridge 直写的旧格式，**无 v 字段**，message 留原话未脱敏）：
//       { at, key, venue, relation, message(原文), tone, decision, Vp,Vn,I, ...,
//         memories:[{text(原文),valence,weight,confidence}...] }
//   · observer-v1（本插件 observer 的摄取 tick 旧链，已退役）：
//       { v:1, ts(ms), shadow:true, surface, venue, text, textDropped, tone, toneScore,
//         recordCount, visibleCount, memories(数字), schemas(数字),
//         prediction:{Vp,Vn,I}, decision, decisionSource }
// 三种都归一成同一形状再统计，识别靠字段特征不靠 v。
//
// 点火门禁 C1–C4（设计稿 §10.3，没全过就不该翻 enabled:true）：
//   C1 样本量：≥500 条、≥2 种 venue、跨度 ≥7 天 —— 一两天的数据看不出分布；
//   C2 决策多样性：≥2 种决策动作、非 neutral 语气占比 ≥10% —— 全是一个动作说明决策层没在干活；
//   C3 低故障率：**解析失败率 <1%** 且 bridge.log 观察期内 `[core-wiring]` 失败 ≤2 次。
//      （2026-11-22 按设计稿回归「异常率」口径：textDropped 是隐私闸门在正常工作，
//        不是故障——它降级为报告项，>5% 时给提示，不再当门禁。）
//   C4 记忆有效：记忆可见率 >0%、有预测的记录 >0 —— 全空说明 readCard/predict 没接上。
//
// 用法：node scripts/summarize-core-shadow.mjs [--file <path>] [--limit <n>] [--log <bridge.log>]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const DEFAULT_FILE = process.env.CORE_SHADOW_FILE
  || path.join(os.homedir(), '.dsh', 'coreecho', 'core-shadow.jsonl');

// bridge.log 位置（src/bridge.js:176 `STATE_DIR = path.join(ROOT,'state')`）。
// 插件仓库与桥接仓库可能不是同一份，所以允许 --log 覆盖；找不到就只按解析失败率判 C3。
const DEFAULT_LOG = process.env.CORE_BRIDGE_LOG
  || path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'state', 'bridge.log');

// 门禁阈值（改这里要先改设计稿 §10.3，别两边漂移）
const GATE = Object.freeze({
  C1: { minRecords: 500, minVenues: 2, minDays: 7 },
  C2: { minDecisions: 2, minNonNeutralToneRatio: 0.10 },
  C3: { maxParseFailRatio: 0.01, maxWiringFailures: 2 },
  C4: { minMemoryVisibleRatio: 0.01 },
});

// 丢弃率不再是门禁，但过线要在报告里点一句（真点火后她会不会什么都看不见）。
const DROP_HINT_RATIO = 0.05;

function parseArgs(argv) {
  const args = { file: DEFAULT_FILE, log: DEFAULT_LOG, limit: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) { args.file = argv[i + 1]; i += 1; }
    else if (argv[i] === '--log' && argv[i + 1]) { args.log = argv[i + 1]; i += 1; }
    else if (argv[i] === '--limit' && argv[i + 1]) { args.limit = Number(argv[i + 1]) || 0; i += 1; }
  }
  return args;
}

/** 读观测文件：返回 {rows, bad, total}——bad 是**解析失败**的行数（C3 的依据）。 */
function readLines(file, limit) {
  if (!fs.existsSync(file)) return { rows: [], bad: 0, total: 0 };
  const raw = fs.readFileSync(file, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  const sliced = limit > 0 ? lines.slice(-limit) : lines;
  const rows = [];
  let bad = 0;
  for (const line of sliced) {
    try { rows.push(JSON.parse(line)); } catch { bad += 1; }
  }
  return { rows, bad, total: sliced.length };
}

/**
 * 数 bridge.log 里的 `[core-wiring]` 失败行（core-line.js:63 影子写入失败 / :124 引导块生成失败）。
 * 日志是 2000 行封顶的，所以只能算「当前可见窗口内」——如实说，不假装是全程。
 * 找不到日志返回 null（不当作 0，免得把「查不到」说成「没失败」）。
 */
function countWiringFailures(logPath) {
  const files = [logPath, `${logPath}.1`].filter((f) => f && fs.existsSync(f));
  if (!files.length) return null;
  let count = 0;
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) if (line.includes('[core-wiring]')) count += 1;
  }
  return count;
}

/** 把三种行格式归一成同一形状，缺字段给 null，统计层不用关心来源。
 *  识别靠字段特征而不是 v 字段——旧 bridge 直写的行**没有 v**，不能默认成 v1。 */
function normalizeRow(row) {
  // legacy-bridge：另一会话 bridge 直写的旧格式（无 v、有 at+message+扁平 Vp、memories 带原文）
  // legacy-observer：本插件 observer 的摄取 tick 旧链（v:1、ts(ms)、prediction 嵌套、memories 是数字）
  // v2：现行（v:2、at、text/textDropped、扁平 Vp、memories 只留形状）
  const isObserver = Number.isFinite(row.ts);
  const isLegacyBridge = !isObserver && row.v === undefined;
  const format = isObserver ? 'observer-v1' : isLegacyBridge ? 'bridge-legacy' : `v${row.v}`;
  const atMs = isObserver ? row.ts : Date.parse(row.at ?? '');
  const pred = row.prediction && typeof row.prediction === 'object'
    ? row.prediction
    : { Vp: row.Vp, Vn: row.Vn, I: row.I };
  const memoriesCount = typeof row.memories === 'number'
    ? row.memories
    : (Array.isArray(row.memories) ? row.memories.length : 0);
  const decision = typeof row.decision === 'string'
    ? row.decision
    : (row.decision?.action ?? row.decision?.kind ?? null);
  return {
    format,
    atMs: Number.isFinite(atMs) ? atMs : null,
    venue: row.venue ?? '(空)',
    tone: row.tone ?? '(空)',
    decision,
    // 旧 bridge 格式没有脱敏字段，但 message 里留了原话——记一笔「legacy-plaintext」，
    // 提醒这份旧数据本身是未脱敏的（新格式已修，见 core-terminal.js coreShadowRecord）。
    textDropped: row.textDropped || null,
    legacyPlaintext: isLegacyBridge && typeof row.message === 'string' && row.message.length > 0,
    memoriesCount,
    hasPrediction: Number.isFinite(pred?.Vp),
    Vp: Number(pred?.Vp) || 0,
    Vn: Number(pred?.Vn) || 0,
    I: Number(pred?.I) || 0,
    visibleCount: Number(row.visibleCount) || 0,
    recordCount: Number(row.recordCount) || 0,
    // [localpatch:core-evidence-gate] 决策的证据口径（v3 起落盘；老行为 null）。
    evidenceCount: Number.isFinite(Number(row.evidenceCount)) ? Number(row.evidenceCount) : null,
    affectMass: Number.isFinite(Number(row.affectMass)) ? Number(row.affectMass) : null,
  };
}

/**
 * [localpatch:core-evidence-gate] 把一行归到「证据有多硬」的三档。
 *
 * 为什么需要：旧口径下「无证据」与「有证据」在数值上无法区分（都是 Vp=Vn=0），
 * 于是 48.4% 的零证据被 decide 判成「趋近」。v3 起 shadow 直接落 evidenceCount/affectMass，
 * 用他们分档；老行（无这两个字段）退回特征反推：没召回 → 无；有召回但 Vp=Vn=0 → 有召回无情绪。
 * 反推不完美（一条记录若 eValencePos/Neg 恰好都是 0，也会落到「有召回无情绪」），
 * 所以报告里对老行标注来源。
 */
function evidenceStratum(r) {
  if (Number.isFinite(r.evidenceCount)) {
    if (r.evidenceCount <= 0) return 'none-recalled';
    if (Number.isFinite(r.affectMass) && r.affectMass <= 0) return 'recalled-no-affect';
    return 'with-affect';
  }
  if (!r.hasPrediction) return 'unknown';
  if (r.memoriesCount <= 0) return 'none-recalled';
  if (r.Vp === 0 && r.Vn === 0) return 'recalled-no-affect';
  return 'with-affect';
}

const STRATUM_LABEL = {
  'none-recalled': '没召回',
  'recalled-no-affect': '有召回·无情绪',
  'with-affect': '有情绪分量',
  unknown: '无预测',
};

function bump(map, key) {
  const k = key === undefined || key === null || key === '' ? '(空)' : String(key);
  map[k] = (map[k] ?? 0) + 1;
}

function pct(n, d) { return d > 0 ? Math.round((n / d) * 1000) / 10 : 0; }

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { rows: rawRows, bad: parseFailed, total: linesSeen } = readLines(args.file, args.limit);
  if (rawRows.length === 0 && parseFailed === 0) {
    console.log(`[core-shadow] 没有观测数据：${args.file}`);
    console.log('[core-shadow] 提示：shadow 观测点在 bridge 真实唤醒处，等她真的被叫醒说话才会有记录。');
    return;
  }
  const rows = rawRows.map(normalizeRow);
  const total = rows.length;

  const toneDist = {};
  const actionDist = {};
  const venueDist = {};
  const dropDist = {};
  const versionDist = {};
  let withDecision = 0;
  let withPrediction = 0;
  let withMemories = 0;
  let nonNeutralTone = 0;
  let dropped = 0;
  let legacyPlaintext = 0;
  let vpSum = 0, vnSum = 0, iSum = 0;
  // [localpatch:core-evidence-gate] 证据口径分档 + 「零证据却判趋近」计数（修复后的体检项）
  const stratumDist = {};
  const stratumActions = {};
  let flatTendency = 0;
  let legacyStratum = 0;

  for (const r of rows) {
    bump(versionDist, r.format);
    bump(venueDist, r.venue);
    bump(toneDist, r.tone);
    if (r.tone && r.tone !== 'neutral' && r.tone !== '(空)') nonNeutralTone += 1;
    if (r.textDropped) { dropDist[r.textDropped] = (dropDist[r.textDropped] ?? 0) + 1; dropped += 1; }
    if (r.legacyPlaintext) legacyPlaintext += 1;
    if (r.memoriesCount > 0) withMemories += 1;
    if (r.hasPrediction) { withPrediction += 1; vpSum += r.Vp; vnSum += r.Vn; iSum += r.I; }
    if (r.decision) { bump(actionDist, r.decision); withDecision += 1; }
    const stratum = evidenceStratum(r);
    bump(stratumDist, stratum);
    if (!Number.isFinite(r.evidenceCount)) legacyStratum += 1;
    if (r.decision) {
      if (!stratumActions[stratum]) stratumActions[stratum] = {};
      bump(stratumActions[stratum], r.decision);
    }
    const noEvidence = stratum === 'none-recalled' || stratum === 'recalled-no-affect';
    if (noEvidence && r.decision === '趋近') flatTendency += 1;
  }

  const times = rows.map((r) => r.atMs).filter((t) => Number.isFinite(t));
  const spanDays = times.length >= 2
    ? (Math.max(...times) - Math.min(...times)) / 86400000
    : 0;

  console.log(`[core-shadow] 文件：${args.file}`);
  console.log(`[core-shadow] 记录数：${total}（格式 ${JSON.stringify(versionDist)}）`);
  if (times.length >= 2) {
    console.log(`[core-shadow] 时间跨度：${spanDays.toFixed(2)} 天（${new Date(Math.min(...times)).toISOString()} → ${new Date(Math.max(...times)).toISOString()}）`);
  }
  console.log('[core-shadow] venue 分布：', JSON.stringify(venueDist));
  console.log('[core-shadow] 情绪档分布：', JSON.stringify(toneDist));
  console.log(`[core-shadow] 记忆可见：${withMemories}/${total}（${pct(withMemories, total)}%）`);
  console.log(`[core-shadow] 有预测：${withPrediction}/${total}` +
    (withPrediction ? `（Vp ${(vpSum / withPrediction).toFixed(3)} / Vn ${(vnSum / withPrediction).toFixed(3)} / I ${(iSum / withPrediction).toFixed(3)}）` : ''));
  console.log(`[core-shadow] 有决策：${withDecision}/${total}；动作分布：`, JSON.stringify(actionDist));
  console.log(`[core-shadow] 脱敏丢弃：${dropped}/${total}（${pct(dropped, total)}%）`, JSON.stringify(dropDist));
  console.log(`[core-shadow] 解析失败：${parseFailed}/${linesSeen} 行（${pct(parseFailed, linesSeen)}%）`);
  if (dropped / total > DROP_HINT_RATIO) {
    console.log(`[core-shadow] ⚠ 丢弃率 ${pct(dropped, total)}% > ${DROP_HINT_RATIO * 100}%：不是故障（隐私闸门在干活），但真点火后她看见的记忆会明显变少，值得回头核一眼阈值。`);
  }
  if (legacyPlaintext > 0) {
    console.log(`[core-shadow] ⚠ 旧格式明文：${legacyPlaintext}/${total} 行是统一前 bridge 直写的（message 留原话未脱敏）。新代码已修，建议归档旧文件后继续观察。`);
  }

  // ── [localpatch:core-evidence-gate] 决策证据口径 ─────────────────────────────
  //   为什么单独报：点火门禁 C2 看「决策多样性」、C4 看「记忆可见」，都不管「这条决策有没有证据」。
  //   2026-12-06 实测 48.4% 的零证据被 decide 判成「趋近」（`Vp >= Vn` 对 0>=0 成立），
  //   门禁全绿而结论是错的。这一段补那个缺口：零证据必须「观望」，否则一眼可见。
  console.log('[core-shadow] ── 决策证据口径（没证据就不许表态）──');
  for (const key of ['none-recalled', 'recalled-no-affect', 'with-affect', 'unknown']) {
    const n = stratumDist[key] ?? 0;
    if (!n) continue;
    const acts = Object.entries(stratumActions[key] ?? {}).map(([a, c]) => a + ' ' + c).join(' / ') || '(无决策)';
    console.log('  · ' + STRATUM_LABEL[key] + '：' + n + ' 条（' + pct(n, total) + '%）→ ' + acts);
  }
  if (legacyStratum > 0) {
    console.log('  （注：' + legacyStratum + '/' + total + ' 行是 v3 之前的记录，档位靠「有没有召回 + Vp=Vn=0」反推）');
  }
  if (flatTendency > 0) {
    console.log('  ⚠ 零证据却判「趋近」：' + flatTendency + ' 条 —— v6 之后应恒为 0；大于 0 说明这份日志里还有修复前的行。');
  }

  // ── 点火门禁 C1–C4 ──────────────────────────────────────────────────────
  const gates = [];
  const venues = Object.keys(venueDist).filter((v) => v !== '(空)').length;
  const decisions = Object.keys(actionDist).length;
  const wiringFailures = countWiringFailures(args.log);
  gates.push({
    id: 'C1', name: '样本量',
    ok: total >= GATE.C1.minRecords && venues >= GATE.C1.minVenues && spanDays >= GATE.C1.minDays,
    detail: `记录 ${total}/${GATE.C1.minRecords}、venue ${venues}/${GATE.C1.minVenues}、跨度 ${spanDays.toFixed(1)}/${GATE.C1.minDays} 天`,
  });
  gates.push({
    id: 'C2', name: '决策多样性',
    ok: decisions >= GATE.C2.minDecisions && (nonNeutralTone / total) >= GATE.C2.minNonNeutralToneRatio,
    detail: `决策动作 ${decisions}/${GATE.C2.minDecisions} 种、非 neutral 语气 ${pct(nonNeutralTone, total)}%/${GATE.C2.minNonNeutralToneRatio * 100}%`,
  });
  // C3 = 异常率：解析失败率（数据本身坏没坏）+ bridge.log 的 [core-wiring] 失败数（接线有没有在报错）。
  //   脱敏丢弃**不是故障**（那是隐私闸门按设计工作），所以它只是上面的报告项，不进这道门。
  gates.push({
    id: 'C3', name: '低故障率',
    ok: (parseFailed / Math.max(linesSeen, 1)) <= GATE.C3.maxParseFailRatio
      && (wiringFailures === null || wiringFailures <= GATE.C3.maxWiringFailures),
    detail: `解析失败 ${pct(parseFailed, linesSeen)}% ≤ ${GATE.C3.maxParseFailRatio * 100}%、`
      + `[core-wiring] 失败 ${wiringFailures === null ? '日志不可用（未计入）' : `${wiringFailures}/${GATE.C3.maxWiringFailures} 次`}`,
  });
  gates.push({
    id: 'C4', name: '记忆有效',
    ok: withMemories > 0 && withPrediction > 0,
    detail: `记忆可见 ${pct(withMemories, total)}%、有预测 ${withPrediction}/${total}`,
  });
  console.log('[core-shadow] ── 点火门禁（设计稿 §10.3，没全过就不该翻 enabled:true）──');
  for (const g of gates) console.log(`  ${g.ok ? '✅' : '❌'} ${g.id} ${g.name}：${g.detail}`);
  const passed = gates.filter((g) => g.ok).length;
  console.log(passed === gates.length
    ? '[core-shadow] ✅ 门禁全过：可以开评审会讨论点火了（但仍需拍板，不是自动翻）'
    : `[core-shadow] ⏳ 门禁 ${passed}/${gates.length}：继续观察，别点火`);
}

main();
