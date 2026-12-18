// bump-rev.mjs — 全仓统一 bump rev（单一真源，替代 70 处手改）。
//
// 为什么需要：core/*.js 的模块级状态在 DSH 宿主进程里靠 `?rev=` 缓存破坏后缀保持单实例，
// 全仓必须同值（见 test-core-rev-sync.mjs §4）。历史上改一次 rev 要手改 core/ src/ plugins/
// 里 70+ 处 import，容易漏、容易漂移（2026-12-07 就发现 bridge.js 里 v16 / v7-v1 两处漂移）。
//
// 用法：node scripts/bump-rev.mjs <新rev>  例如  node scripts/bump-rev.mjs 20261208-v1
//   · 只改 import 说明符里的 `?rev=<旧值>`（后面紧跟引号才算，避免误改注释里的历史 rev 引用）；
//   · privacy.js 的无 rev 例外不受影响（本脚本只动「带 rev」的说明符）；
//   · 跑完会打印改动文件数 + 剩余 rev 分布，建议再 `node scripts/test-core-rev-sync.mjs` 复核。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// ── [localpatch:rev-fingerprint] 2026-12-08 点火抖动复盘的账 ──
// 「core 变了、rev 没变」查不出来 → 宿主进程加载旧 core → 行为没变 → 被当灵异抖动
// （2026-12-08 stage 点火真实事故）。堵法：bump 时顺手记 core/ 内容指纹，
// test-core-rev-sync 校验「指纹对不上 = 改了 core 没 bump」。
// 用法：node scripts/bump-rev.mjs --fingerprint-only  → 只重算指纹不改 rev
import crypto from 'node:crypto';
import { fileHash } from './lib/rev-hash.mjs';

export function fingerprintCore() {
  const coreDir = path.join(ROOT, 'core');
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) { walk(full); continue; }
      if (!name.endsWith('.js')) continue;
      const rel = path.relative(ROOT, full).replace(/\\/g, '/');
      const hash = fileHash(full);
      files.push({ file: rel, hash });
    }
  };
  walk(coreDir);
  return files;
}

export const FINGERPRINT_PATH = path.join(ROOT, 'scripts', 'rev-fingerprint.json');

export function writeFingerprint(rev) {
  const files = fingerprintCore();
  fs.writeFileSync(FINGERPRINT_PATH, JSON.stringify({ rev, at: new Date().toISOString(), files }, null, 2) + '\n');
  return files.length;
}

const TARGETS = ['core', 'src', 'plugins'];
const newRev = String(process.argv[2] ?? '').trim();
// [localpatch:rev-fingerprint] --fingerprint-only：只重算指纹（rev 已对、补基线时用）。
if (newRev === '--fingerprint-only') {
  const fpRev = String(fs.readFileSync(path.join(ROOT, 'core', 'index.js'), 'utf8').match(/const REV = '([^']+)'/)?.[1] ?? '');
  if (!fpRev) { console.error('❌ core/index.js 里找不到 const REV'); process.exit(1); }
  const n = writeFingerprint(fpRev);
  console.log(`✅ 指纹基线重记：${n} 个文件 @ rev ${fpRev}（不改 rev）`);
  console.log('   提醒：改 core 后必须重启 DSH 宿主才生效（plugins 无热重载，PITFALLS #161）。');
  process.exit(0);
}
// [localpatch:rev-fingerprint] 2026-12-18 撞过：把 `--help` 误当 rev 传进来，旧校验
// /^[A-Za-z0-9._-]+$/ 放行了 `--help`，全仓 122 个文件 419 处 ?rev= 被写成 `?rev=--help`
// （CORE_REV 也变成 --help，还记进了指纹基线）。rev 不能以 `-` 开头。
if (!/^[A-Za-z0-9._-]+$/.test(newRev) || newRev.startsWith('-')) {
  console.error('用法：node scripts/bump-rev.mjs <新rev> | --fingerprint-only（只补指纹基线）');
  process.exit(1);
}

// 只匹配「import 说明符里、rev 后面紧跟引号」的 ?rev=值，跳过注释里的历史 rev 引用。
const REV_RE = /\?rev=[A-Za-z0-9._-]*(?=')/g;

const walk = (dir, acc = []) => {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, acc);
    else if (name.endsWith('.js') || name.endsWith('.mjs')) acc.push(full);
  }
  return acc;
};

let changedFiles = 0;
let changedHits = 0;
const afterRevs = new Map();
for (const sub of TARGETS) {
  const dir = path.join(ROOT, sub);
  if (!fs.existsSync(dir)) continue;
  for (const file of walk(dir)) {
    let text = fs.readFileSync(file, 'utf8');
    const orig = text;
    text = text.replace(REV_RE, (m) => {
      changedHits += 1;
      return `?rev=${newRev}`;
    });
    if (text !== orig) {
      fs.writeFileSync(file, text);
      changedFiles += 1;
    }
  }
}

// 打印结果 + 剩余 rev 分布（供复核）。
for (const sub of TARGETS) {
  const dir = path.join(ROOT, sub);
  if (!fs.existsSync(dir)) continue;
  for (const file of walk(dir)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\?rev=([A-Za-z0-9._-]*)(?=')/g)) {
      const v = m[1] || '(空)';
      afterRevs.set(v, (afterRevs.get(v) || 0) + 1);
    }
  }
}
console.log(`✅ bump 完成：${changedFiles} 个文件、${changedHits} 处 → ?rev=${newRev}`)
// [localpatch:rev-fingerprint] bump 后重记 core 指纹（新 rev 对应的新内容基线）。

// 同步门面常量 `core/index.js` 的 `const REV = '<值>'`。
// 它是 CORE_REV 的真源，**不是** import 说明符，正则上面抓不到；漏掉会让
// test-core-boundary §6 报「CORE_REV 必须与 import 用的 rev 同值」（2026-12-07 撞过）。
const facade = path.join(ROOT, 'core', 'index.js');
if (fs.existsSync(facade)) {
  const text = fs.readFileSync(facade, 'utf8');
  const next = text.replace(/(const REV = ')[A-Za-z0-9._-]+(')/, `$1${newRev}$2`);
  if (next !== text) {
    fs.writeFileSync(facade, next);
    console.log(`✅ 同步 CORE_REV 常量：core/index.js → ${newRev}`);
  } else {
    console.log('⚠️ core/index.js 里没找到 `const REV = \'…\'`，CORE_REV 可能没跟着变，请人工核对');
  }
}
// [localpatch:rev-fingerprint] 指纹基线在 CORE_REV 同步**之后**记（index.js 内容已定稿，
// 顺序反了会把 index.js 漏进基线——2026-12-08 自己踩过：v6 bump 后 §6 还红一个文件）。
const fpCount = writeFingerprint(newRev);
console.log(`✅ 已记 core 指纹基线：${fpCount} 个文件（scripts/rev-fingerprint.json）`);
console.log(`剩余 rev 分布：${[...afterRevs.entries()].map(([k, v]) => `${k}×${v}`).join('，') || '无'}`);
console.log('下一步：node scripts/test-core-rev-sync.mjs 复核；然后 plugin_manager set_plugin 触发插件重载。');
