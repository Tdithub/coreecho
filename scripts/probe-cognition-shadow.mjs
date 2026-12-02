// [localpatch:cognition-shadow-probe] 认知影子记录的只读统计（设计稿 P1-5 / W4）
//
// 为什么要有这个脚本：cognition 默认 { enabled:false, shadow:true }，于是每一天都在往
// ~/.dsh/coreecho/cognition-shadow.jsonl 写记录（src/bridge/cognition-line.js:76-87，8 MB 轮转），
// 但**没有任何人看**。判据不明就翻开 enabled:true，等于拿线上行为做无对照实验。
//
// 这个脚本只读：不写文件、不改配置、不发网络请求、不轮转 shadow。默认不跑（ROADMAP 守则第 6 条），
// 要跑就显式 npm run probe:cognition-shadow。
//
// 它**算不出「判对率」**，这一点必须说清楚：影子记录里既没有正确答案，也**不含原话**
// （cognition-line 只记 key/purpose/reason/target/recalled 标题，不记消息正文）。所以事后无法
// 逐条核对「这次猜成 answer 对不对」。要拿判对率只有两条路：① shadow v2 让记录带一段脱敏片段
// （隐私成本要单独决定）；② 灰度 A/B（enabled:true 前后各一段，看回复/召回差异）。在此之前，
// 这个脚本只判定四个可机械判定的前置条件（G1-G4），任一不过就先别翻开关：
//   G1 样本量：>=50 条且跨度 >=3 天（一两天的数据看不出分布，设计稿要求 >=20 轮唤醒）；
//   G2 关键词表有效：非 default 占比 >=10% 且非 default 的 purpose 种类 >=2。这两条只证明
//      「这把尺子在工作」，不证明「量得准」——日常闲聊本来就该落到 answer，default 率高不等于错。
//      真不过，该调的是 core/recall-purpose.js:33 的关键词表，不是 cognition.enabled。
//   G3 召回命中率：recalled 非空的占比 >=20%。全空要么是没记忆、要么是召回没接上。
//   G4 意志支柱：只在 purpose==='decide' 的记录里算（core/mind-model.js:182-200 只有 decide 分支
//      才产出 lean）。decide 少于 5 条时判「无法验证」而不是判失败——否则会把「关键词表从不返回
//      decide」错记成「lean 分支坏了」，两件事的修法完全不同（前者调关键词表，后者调 cognize）。
//
// 附带报告（不设门禁，但是判断「三支柱到底几根」的直接证据）：
//   · knowledge 非空条数 —— 目前应为 0（opts.kg 从没传进去，F1 未接）；
//   · stanceSource 分布 —— 看人格立场是真的被读到，还是恒为默认；
//   · target 归属（owner / qq:<uin> / null）与 dominant 心境分布。
//
// 用法：node scripts/probe-cognition-shadow.mjs [--file <path>] [--sample <n>] [--json]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DEFAULT_FILE = process.env.COREECHO_COGNITION_SHADOW
  || path.join(os.homedir(), '.dsh', 'coreecho', 'cognition-shadow.jsonl');

// 门禁阈值：改这里要先改 docs/cases 里对应 case，别两边漂移。
const GATE = Object.freeze({
  G1: { minRecords: 50, minDays: 3 },
  // G2 只做「尺子在动」的健全性检查（见文件头），别把它当判对率。
  G2: { minNonDefaultRatio: 0.10, minPurposeKinds: 2 },
  G3: { minRecallRatio: 0.20 },
  // G4：decide 至少 5 条才判定；有 lean 的占比要 >=80%（decide 分支就是为产 lean 而存在的）。
  G4: { minDecideRecords: 5, minDecideLeanRatio: 0.80 },
});

function parseArgs(argv) {
  const args = { file: DEFAULT_FILE, sample: 5, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--file' && argv[i + 1]) { args.file = argv[i + 1]; i += 1; }
    else if (argv[i] === '--sample' && argv[i + 1]) { args.sample = Number(argv[i + 1]) || 0; i += 1; }
    else if (argv[i] === '--json') { args.json = true; }
  }
  return args;
}

function readRows(file) {
  if (!fs.existsSync(file)) return { rows: [], bad: 0, total: 0 };
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim().length > 0);
  const rows = [];
  let bad = 0;
  for (const line of lines) {
    try { rows.push(JSON.parse(line)); } catch { bad += 1; }
  }
  return { rows, bad, total: lines.length };
}

const count = (rows, pick) => {
  const map = new Map();
  for (const row of rows) {
    const key = pick(row);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
};
const ratio = (n, d) => (d > 0 ? n / d : 0);
const pct = (x) => (x * 100).toFixed(1) + '%';

export function summarize(rows) {
  const times = rows.map((r) => Date.parse(r?.at)).filter((t) => Number.isFinite(t));
  const spanDays = times.length > 1 ? (Math.max(...times) - Math.min(...times)) / 86400000 : 0;
  const purpose = count(rows, (r) => String(r?.purpose ?? '') || '(空)');
  const reason = count(rows, (r) => String(r?.reason ?? '') || '(空)');
  const lean = count(rows, (r) => String(r?.lean ?? '') || '(空)');
  const stanceSource = count(rows, (r) => String(r?.stanceSource ?? '') || '(空)');
  const dominant = count(rows, (r) => String(r?.dominant ?? '') || '(空)');
  const targetKind = count(rows, (r) => {
    const t = String(r?.target ?? '');
    if (!t) return '(空)';
    if (t === 'owner') return 'owner';
    return t.startsWith('qq:') ? 'qq' : t;
  });
  const withRecall = rows.filter((r) => Array.isArray(r?.recalled) && r.recalled.length > 0).length;
  const withLean = rows.filter((r) => String(r?.lean ?? '').trim() !== '').length;
  const withPurpose = rows.filter((r) => String(r?.reason ?? '') !== 'default').length;
  const withKnowledge = rows.filter((r) => r?.knowledge && ((r.knowledge['是一种'] || []).length || (r.knowledge['可以'] || []).length)).length;
  const decideRows = rows.filter((r) => String(r?.purpose ?? '') === 'decide');
  const decideWithLean = decideRows.filter((r) => String(r?.lean ?? '').trim() !== '').length;
  return {
    total: rows.length,
    spanDays,
    purpose, reason, lean, stanceSource, dominant, targetKind,
    recallRatio: ratio(withRecall, rows.length),
    leanRatio: ratio(withLean, rows.length),
    purposeRatio: ratio(withPurpose, rows.length),
    knowledgeCount: withKnowledge,
    nonDefaultKinds: reason.filter(([k]) => k !== 'default' && k !== '(空)').length,
    decideCount: decideRows.length,
    decideLeanRatio: ratio(decideWithLean, decideRows.length),
  };
}

export function verdict(summary) {
  const gates = [];
  gates.push({ id: 'G1', ok: summary.total >= GATE.G1.minRecords && summary.spanDays >= GATE.G1.minDays, detail: summary.total + ' 条 / 跨度 ' + summary.spanDays.toFixed(1) + ' 天（要 >= ' + GATE.G1.minRecords + ' 条且 >= ' + GATE.G1.minDays + ' 天）' });
  const nonDefaultKinds = summary.reason.filter(([k]) => k !== 'default' && k !== '(空)').length;
  gates.push({
    id: 'G2',
    ok: summary.purposeRatio >= GATE.G2.minNonDefaultRatio && nonDefaultKinds >= GATE.G2.minPurposeKinds,
    detail: '非 default 占比 ' + pct(summary.purposeRatio) + '（要 >= ' + pct(GATE.G2.minNonDefaultRatio) + '）、非默认目的 ' + nonDefaultKinds + ' 种（要 >= ' + GATE.G2.minPurposeKinds + '）——只证尺子在动，不证量得准',
  });
  gates.push({ id: 'G3', ok: summary.recallRatio >= GATE.G3.minRecallRatio, detail: '召回命中率 ' + pct(summary.recallRatio) + '（要 >= ' + pct(GATE.G3.minRecallRatio) + '）' });
  // G4 只在 decide 样本足够时判定（见文件头）；样本不足记 null = 无法验证。
  const g4ok = summary.decideCount >= GATE.G4.minDecideRecords
    ? summary.decideLeanRatio >= GATE.G4.minDecideLeanRatio
    : null;
  gates.push({
    id: 'G4',
    ok: g4ok,
    detail: summary.decideCount === 0
      ? 'decide 0 条（仰仗 purpose 关键词表先能取到 decide），本轮无法验证 lean 分支'
      : 'decide ' + summary.decideCount + ' 条，其中 lean 有值 ' + pct(summary.decideLeanRatio) + (g4ok === null ? '（decide 不足 ' + GATE.G4.minDecideRecords + ' 条，无法验证）' : '（要 >= ' + pct(GATE.G4.minDecideLeanRatio) + '）'),
  });
  const failed = gates.filter((g) => g.ok === false);
  return { gates, failed, pass: failed.length === 0, unverified: gates.filter((g) => g.ok === null).length };
}

function printReport(file, summary, v, bad, sampleRows) {
  console.log('认知影子记录报告（只读）');
  console.log('  文件：' + file);
  console.log('  记录：' + summary.total + ' 条（解析失败 ' + bad + ' 条）/ 跨度 ' + summary.spanDays.toFixed(1) + ' 天');
  const table = (title, entries) => {
    console.log('  ' + title + '：' + entries.slice(0, 8).map(([k, n]) => k + ' ' + n + '(' + pct(ratio(n, summary.total)) + ')').join(' · '));
  };
  table('purpose', summary.purpose);
  table('reason ', summary.reason);
  table('lean   ', summary.lean);
  table('立场来源', summary.stanceSource);
  table('心境', summary.dominant);
  table('对象', summary.targetKind);
  console.log('  decide 样本：' + summary.decideCount + ' 条（只有这个分支会产 lean，见 core/mind-model.js:182-200）');
  console.log('  召回非空：' + pct(summary.recallRatio) + '（' + Math.round(summary.recallRatio * summary.total) + ' 条）');
  console.log('  知识非空：' + summary.knowledgeCount + ' 条' + (summary.knowledgeCount === 0 ? '（符合现状：opts.kg 未接，F1 未做）' : '（意外：三支柱第三根已经通了？）'));
  console.log('');
  console.log('  判对率：本脚本算不出来（影子记录不含原话）。要算得走 shadow v2 带脱敏片段，或做 enabled 前后灰度 A/B。');
  console.log('');
  console.log('  门禁（任一不过就先别翻 cognition.enabled）：');
  for (const gate of v.gates) console.log('   ' + (gate.ok === true ? 'PASS' : gate.ok === false ? 'FAIL' : 'N/A ') + ' ' + gate.id + ' ' + gate.detail);
  console.log('');
  console.log(v.pass
    ? '  结论：门禁全过' + (v.unverified ? '（另有 ' + v.unverified + ' 条无法验证，见 N/A）' : '') + '。可以灰度开 enabled:true（先 shadow:false + enabled:true 观察一轮再全量），开前人工抽查下面样本。'
    : '  结论：还没到开 enabled:true 的时候（FAIL ' + v.failed.map((g) => g.id).join('/') + '）。先补数据或先调关键词表，别拿线上行为做无对照实验。');
  if (sampleRows.length) {
    console.log('');
    console.log('  样本（' + sampleRows.length + ' 条；recalled 是记忆标题，仅供本地核对）：');
    for (const row of sampleRows) {
      console.log('   - ' + row.at + ' ' + row.key + ' purpose=' + row.purpose + ' reason=' + row.reason
        + ' lean=' + (row.lean || '-') + ' target=' + (row.target || '-')
        + ' recalled=' + (Array.isArray(row.recalled) ? row.recalled.length : 0));
    }
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { rows, bad } = readRows(args.file);
  const summary = summarize(rows);
  const v = verdict(summary);
  if (args.json) {
    console.log(JSON.stringify({ file: args.file, bad, summary, gates: v.gates, pass: v.pass }, null, 2));
    return v.pass ? 0 : 1;
  }
  // 抽样取最早一半与最近一半：只看最新会漏掉参数改过之前的形态。
  const half = Math.max(0, Math.floor(args.sample / 2));
  const sampleRows = args.sample > 0
    ? [...rows.slice(0, half), ...rows.slice(Math.max(half, rows.length - (args.sample - half)))]
    : [];
  printReport(args.file, summary, v, bad, sampleRows);
  return 0;
}

main();
