// 出席门影子统计：看 p 的分布、和实际决策不一致的地方。
// [localpatch:attend-gate] 2026-12-05 迁到仓库：surfcore → coreecho 搬家后，旧脚本还指着
//   ~/.dsh/surfcore/state（该目录下根本没有 attend-shadow.jsonl），于是每天静默写“还没有影子数据”。
// 现在按候选顺序自己找文件，找不到就明确报错（exit 2）并列出查过哪些路径。
// 用法：node scripts/attend-shadow-report.mjs [--tail 5000] [--file <path>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HOME = process.env.USERPROFILE || process.env.HOME || '.';
const argv = process.argv.slice(2);
const pick = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
const fileArg = pick('--file');
const tailN = Number(pick('--tail') || 0) || 0;

// 候选路径：显式参数 > 环境变量 > 仓库 state（现行） > ~/.dsh 两侧（历史）
const candidates = [
  fileArg,
  process.env.COREECHO_STATE_DIR ? path.join(process.env.COREECHO_STATE_DIR, 'attend-shadow.jsonl') : null,
  path.join(ROOT, 'state', 'attend-shadow.jsonl'),
  path.join(HOME, '.dsh', 'coreecho', 'state', 'attend-shadow.jsonl'),
  path.join(HOME, '.dsh', 'surfcore', 'state', 'attend-shadow.jsonl'),
].filter(Boolean);

const file = candidates.find((p) => fs.existsSync(p));

if (!file) {
  console.error('[fail] 找不到 attend-shadow.jsonl，查过：');
  for (const p of candidates) console.error(`  · ${p}`);
  console.error('[hint] 确认 bridge 跑过至少一次唤醒，或用 --file <path> 指定；');
  console.error('       仓库预期位置：state/attend-shadow.jsonl（COREECHO_STATE_DIR 可覆盖）。');
  process.exit(2);
}

const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
const rows = [];
let badLines = 0;
for (const line of lines) {
  try { rows.push(JSON.parse(line)); } catch { badLines += 1; }
}
const use = tailN > 0 ? rows.slice(-tailN) : rows;

const q = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

console.log(`文件：${file}`);
console.log(`体量：${(fs.statSync(file).size / 1024).toFixed(1)} KB`);
if (badLines) console.log(`坏行：${badLines}（已跳过）`);
console.log(`总记录：${rows.length}，本次统计：${use.length}${tailN ? `（末 ${tailN} 条）` : ''}`);

if (!use.length) {
  console.log('[warn] 文件里没有可解析的记录——桥接还没写过影子，或文件是空的。');
  process.exit(0);
}

const ps = use.map((r) => Number(r.p) || 0);
const verdicts = use.reduce((m, r) => { const k = String(r.verdict ?? '?'); m[k] = (m[k] || 0) + 1; return m; }, {});
const blocked = use.filter((r) => r.actual?.blocked);
const byReason = use.reduce((m, r) => { const k = String(r.reason ?? '?'); m[k] = (m[k] || 0) + 1; return m; }, {});

console.log(`时间范围：${use[0].at} → ${use[use.length - 1].at}`);
console.log(`p 分布：min=${q(ps, 0)} p25=${q(ps, 0.25)} median=${q(ps, 0.5)} p75=${q(ps, 0.75)} max=${q(ps, 0.999)}`);
console.log(`建议：act=${verdicts.act || 0}  maybe=${verdicts.maybe || 0}  quiet=${verdicts.quiet || 0}`);
console.log(`实际被拦：${blocked.length}（${Math.round((blocked.length / use.length) * 100)}%）`);
if (blocked.length) {
  const br = blocked.reduce((m, r) => { const k = String(r.actual?.blockReason ?? '?'); m[k] = (m[k] || 0) + 1; return m; }, {});
  console.log(`被拦原因：${Object.entries(br).map(([k, v]) => `${k}=${v}`).join('，')}`);
}
console.log(`唤醒原因分布：${Object.entries(byReason).map(([k, v]) => `${k}=${v}`).join('，')}`);

// 分歧：建议醒但被拦、建议静默却真的醒了
const shouldActBlocked = use.filter((r) => r.verdict === 'act' && r.actual?.blocked);
const shouldQuietWoke = use.filter((r) => r.verdict === 'quiet' && !r.actual?.blocked);
console.log('');
console.log(`分歧 A（建议醒但被拦）：${shouldActBlocked.length} 条`);
for (const r of shouldActBlocked.slice(-5)) {
  console.log(`  · ${r.at} ${r.key} ${r.reason} p=${r.p} 拦因=${r.actual?.blockReason || '?'}`);
}
console.log(`分歧 B（建议静默但放行）：${shouldQuietWoke.length} 条`);
for (const r of shouldQuietWoke.slice(-5)) {
  console.log(`  · ${r.at} ${r.key} ${r.reason} p=${r.p}`);
}
