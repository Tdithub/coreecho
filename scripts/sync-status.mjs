#!/usr/bin/env node
// sync-status.mjs — 两侧（PC 落地 / 手机 开发）同步对账：一条命令看清「谁能推、谁该拉、谁的文件撞了」。
//
// 背景（2026-12-05 用户定案）：同一个仓库两边都在改——一边（PC）在真机上落地/验证，另一边（手机）写代码。
// 两边不需要实时连接，但**框架必须同步**：谁落后、谁本地有脏文件、谁和谁的路径重叠，必须一眼能看出来，
// 否则就会出现「这边以为推了、那边没拉到」「两边同时改同一文件」这类只能在合并时才发现的事故。
//
// 只读：除了 `git fetch`（可 --offline 关掉）与 `--mark` 往台账追加一行，不写仓库任何东西。
//
// 用法：
//   node scripts/sync-status.mjs                 # 默认：fetch + 报告
//   node scripts/sync-status.mjs --offline       # 不联网，只看本地已知的 origin/main
//   node scripts/sync-status.mjs --json          # 机器可读（给别的脚本/会话读）
//   node scripts/sync-status.mjs --mark pc       # 同步完成后往台账追加一行（side: pc / phone）
//
// 退出码：0 = 已对齐且无撞车风险；1 = 需要动作（落后 / 两侧都有脏文件）；2 = git 调用失败。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const LEDGER = path.join(ROOT, 'docs', 'SYNC-LEDGER.md');

// 分工表与 docs/COORDINATION.md §0.0「文件分工」保持一致；改那边就改这里，别两套说法。
// 顺序有意义：`src/bridge.js` 属于落地侧，必须排在开发侧的 `/^src\//` 前面先命中。
const OWNERS = [
  { side: 'landing', patterns: [/^src\/bridge\.js$/, /^plugins\//, /^runtime\//, /^dsh\//] },
  { side: 'dev', patterns: [/^src\//, /^core\//, /^docs\/guides\//, /^docs\/handoffs\//, /^scripts\/test-/, /^docs\/cases\//] },
];

export function classifyPath(rel) {
  for (const { side, patterns } of OWNERS) {
    if (patterns.some((re) => re.test(rel))) return side;
  }
  return 'other';
}

function git(args, { allowFail = false, trim = true } = {}) {
  try {
    const out = execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
    return trim ? out.trim() : out;
  } catch (err) {
    if (allowFail) return null;
    throw err;
  }
}

function parseLedger() {
  if (!fs.existsSync(LEDGER)) return [];
  const rows = [];
  for (const line of fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('| 20')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    rows.push({ time: cells[0], side: cells[1], commit: cells[2], action: cells[3], note: cells[4] ?? '' });
  }
  return rows;
}

function short(sha) {
  return (sha || '').slice(0, 7);
}

function collect({ offline }) {
  const head = git(['rev-parse', 'HEAD']);
  if (!offline) git(['fetch', '--quiet', 'origin'], { allowFail: true });
  const hasOrigin = git(['rev-parse', '--verify', 'origin/main'], { allowFail: true }) !== null;
  const behind = hasOrigin ? Number(git(['rev-list', '--count', 'HEAD..origin/main'])) : 0;
  const ahead = hasOrigin ? Number(git(['rev-list', '--count', 'origin/main..HEAD'])) : 0;
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  // `-uall` 必须带：不带时 git 会把整个未跟踪目录折叠成 `?? src/`，分类会退化成「other」。
  // 这里**不能** trim 整段输出：` M foo` 这类行的第一位是状态空格，整段 trim 会把首行的这一位吃掉，
  // 结果首行的 path 少一个字符（`docs/README.md` → `ocs/README.md`），分类也跟着退化。
  const statusLines = git(['status', '--porcelain', '-uall'], { trim: false })
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter(Boolean);
  const dirty = statusLines.map((line) => {
    let pathPart = line.slice(3).trim().replace(/^"|"$/g, '');
    const arrow = pathPart.lastIndexOf(' -> ');
    if (arrow >= 0) pathPart = pathPart.slice(arrow + 4).replace(/^"|"$/g, '');
    return { path: pathPart, code: line.slice(0, 2), owner: classifyPath(pathPart) };
  });
  const byOwner = { dev: [], landing: [], other: [] };
  for (const file of dirty) byOwner[file.owner].push(file);
  return { head, branch, behind, ahead, hasOrigin, dirty, byOwner, ledger: parseLedger() };
}

function advice(state) {
  const tips = [];
  if (!state.hasOrigin) tips.push('本地没有 origin/main：先确认远端配置（git remote -v）。');
  if (state.behind > 0) tips.push(`落后 origin/main ${state.behind} 笔：先 git fetch && git rebase origin/main 再动手。`);
  if (state.ahead > 0) tips.push(`本地领先 ${state.ahead} 笔未推：小步快推，别攒。`);
  if (state.byOwner.dev.length && state.byOwner.landing.length) {
    tips.push(`脏文件横跨两侧（开发 ${state.byOwner.dev.length} / 落地 ${state.byOwner.landing.length}）：先各自提交，别交叉改。`);
  }
  if (state.byOwner.other.length) tips.push(`有 ${state.byOwner.other.length} 个未归类路径的改动（对账时人工确认归属）。`);
  if (!tips.length) tips.push('已对齐：HEAD == origin/main，工作树干净或在单侧。可以直接干活。');
  return tips;
}

function printHuman(state) {
  const tips = advice(state);
  const rows = state.ledger.slice(-4).reverse();
  console.log(`仓库  ${ROOT}`);
  console.log(`分支  ${state.branch} @ ${short(state.head)}   origin/main ${state.hasOrigin ? `${short(git(['rev-parse', 'origin/main']))}` : '（缺失）'}`);
  console.log(`差距  ahead ${state.ahead} / behind ${state.behind}`);
  console.log(`脏文件 ${state.dirty.length} 个 —— 开发侧 ${state.byOwner.dev.length} / 落地侧 ${state.byOwner.landing.length} / 未归类 ${state.byOwner.other.length}`);
  for (const file of state.dirty.slice(0, 12)) console.log(`   ${file.code} [${file.owner}] ${file.path}`);
  if (state.dirty.length > 12) console.log(`   … 另 ${state.dirty.length - 12} 个`);
  if (rows.length) {
    console.log('最近台账：');
    for (const row of rows) console.log(`   ${row.time}  ${row.side}  ${row.commit}  ${row.action}  ${row.note}`);
  } else {
    console.log('最近台账：（空，第一次同步后用 --mark 记一行）');
  }
  console.log('建议：');
  for (const tip of tips) console.log(`   - ${tip}`);
}

function mark(side) {
  if (!['pc', 'phone'].includes(side)) {
    console.error(`[sync-status] --mark 只认 pc / phone，收到：${side}`);
    process.exit(2);
  }
  const head = short(git(['rev-parse', 'HEAD']));
  const behind = Number(git(['rev-list', '--count', 'HEAD..origin/main'], { allowFail: true }) ?? 0);
  const action = behind > 0 ? '待拉取' : '已对齐';
  // 台账时间用**本机时区**：toISOString() 是 UTC，写进去会比本地少 8 小时，对账时容易误判先后。
  const stamp = new Date().toLocaleString('sv-SE', { hour12: false }).slice(0, 16);
  if (!fs.existsSync(LEDGER)) {
    console.error(`[sync-status] 台账不存在：${LEDGER}`);
    process.exit(2);
  }
  const row = `| ${stamp} | ${side} | ${head} | ${action} | 由 sync:status --mark 记录 |`;
  fs.appendFileSync(LEDGER, `${row}\n`, 'utf8');
  console.log(`[sync-status] 已记账：${row}`);
}

const argv = process.argv.slice(2);
const offline = argv.includes('--offline');
const json = argv.includes('--json');
const markIdx = argv.indexOf('--mark');
if (markIdx >= 0) {
  mark(argv[markIdx + 1] || '');
  process.exit(0);
}

const state = collect({ offline });
if (json) {
  console.log(JSON.stringify({ ...state, advice: advice(state) }, null, 2));
} else {
  printHuman(state);
}
const needsAction = state.behind > 0 || (state.byOwner.dev.length > 0 && state.byOwner.landing.length > 0);
process.exit(needsAction ? 1 : 0);
