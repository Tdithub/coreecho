// EOL 契约测试（2026-11-26，配套仓库根 .gitattributes）。
//
// 守的是「行尾与二进制判定不再依赖任何机器的 core.autocrlf」：
//   1. .gitattributes 存在，且含三件套：兜底 `* text=auto eol=lf`、
//      Windows 批处理 `*.bat/*.cmd text eol=crlf`、二进制显式 `binary`；
//   2. **索引里**每个文本文件都是 LF（i/lf）——不许出现 i/crlf / i/mixed；
//      每个声明为二进制的文件都是 i/-text（不许被当文本转换）；
//   3. 文本 blob 里不许有**孤立 CR**（CR 后面不是 LF）——那会让 git 的
//      自动探测把整个文件判成二进制，从此不再规范化（见 PITFALLS 对应条目）。
//      本仓库曾有 6 个真文本文件因为一个多余的 CR 被判成二进制。
//   4. 属性解析符合预期：.js → text/eol=lf，.bat → text/eol=crlf，.png → text unset。
//
// 纯离线：只读 git 元数据与 blob，不连网、不改工作区。
// 跑法：node scripts/test-eol-policy.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
const ok = (label, fn) => {
  try {
    fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL: ${label}`);
    console.error(error?.stack ?? error);
    process.exitCode = 1;
  }
};

const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], {
  encoding: 'buffer',
  maxBuffer: 256 * 1024 * 1024,
});

const gitText = (...args) => git(...args).toString('utf8');

// ── 0. .gitattributes 存在且含必需规则 ──────────────────────────────────────
const ATTRS_PATH = path.join(ROOT, '.gitattributes');
const attrLines = fs.existsSync(ATTRS_PATH)
  ? fs.readFileSync(ATTRS_PATH, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/\s+/g, ' '))
      .filter((l) => l && !l.startsWith('#'))
  : [];

const catchAll = attrLines.find((l) => l === '* text=auto eol=lf');
const batRule = attrLines.find((l) => l === '*.bat text eol=crlf');
const cmdRule = attrLines.find((l) => l === '*.cmd text eol=crlf');

/** 从 .gitattributes 解析出「声明为二进制」的扩展名集合。 */
const binaryExts = new Set();
for (const line of attrLines) {
  const m = /^\*\.([A-Za-z0-9]+)\s+binary$/.exec(line);
  if (m) binaryExts.add(`.${m[1].toLowerCase()}`);
}

ok('.gitattributes 存在且声明三件套', () => {
  assert.ok(fs.existsSync(ATTRS_PATH), '仓库根缺 .gitattributes：行尾又会退回系统 core.autocrlf');
  assert.ok(catchAll, '缺兜底规则 `* text=auto eol=lf`（未列出的文件必须也走 LF）');
  assert.ok(batRule, '缺 `*.bat text eol=crlf`（cmd.exe 对 LF-only 的 .bat 解析不可靠）');
  assert.ok(cmdRule, '缺 `*.cmd text eol=crlf`');
  assert.ok(binaryExts.size > 0, '没声明任何二进制扩展名');
});

// ── 1. 解析 git ls-files --eol -z ──────────────────────────────────────────
// 记录形如：`i/lf    w/crlf  attr/text eol=lf \t<path>`，以 NUL 分隔。
const eolRecords = git('ls-files', '--eol', '-z')
  .toString('utf8')
  .split('\0')
  .filter(Boolean)
  .map((rec) => {
    const tab = rec.indexOf('\t');
    assert.ok(tab > 0, `ls-files --eol 记录没有 TAB 分隔：${JSON.stringify(rec.slice(0, 80))}`);
    const meta = rec.slice(0, tab).trim().split(/\s+/);
    return { index: meta[0] ?? '', worktree: meta[1] ?? '', attrs: meta[2] ?? '', file: rec.slice(tab + 1) };
  });

ok('ls-files --eol 解析出全部跟踪文件', () => {
  assert.ok(eolRecords.length > 100, `只解析到 ${eolRecords.length} 个文件，解析方式不对`);
});

const extOf = (file) => path.extname(file).toLowerCase();

// ── 2. 索引 EOL：文本必须 i/lf，二进制必须 i/-text ──────────────────────────
const offenders = [];
for (const rec of eolRecords) {
  const ext = extOf(rec.file);
  const isBinaryDeclared = binaryExts.has(ext);
  if (isBinaryDeclared) {
    if (!rec.index.startsWith('i/-text')) offenders.push(`${rec.file}：声明 binary，但索引是 ${rec.index}`);
    continue;
  }
  // 未声明二进制 → 必须按文本处理，且索引里是纯 LF（空文件是 i/none）
  if (rec.index === 'i/none') continue;
  if (!rec.index.startsWith('i/lf')) offenders.push(`${rec.file}：索引 EOL 是 ${rec.index}（必须是 i/lf）`);
}

ok('索引里所有文本文件都是 LF，所有声明二进制的文件都是 -text', () => {
  assert.equal(offenders.length, 0, `以下文件行尾/二进制判定不对（${offenders.length} 个）：\n  ${offenders.slice(0, 20).join('\n  ')}`);
});

// ── 3. 文本 blob 里不许有孤立 CR ──────────────────────────────────────────
// 用 git cat-file --batch 一次性取回 blob 字节（与 release-manifest.mjs 同法）。
const tracked = git('ls-files', '-s', '-z')
  .toString('utf8')
  .split('\0')
  .filter(Boolean)
  .map((line) => {
    const [meta, file] = line.split('\t');
    const [, sha] = meta.split(/\s+/);
    return { sha, file };
  });

const blobs = new Map();
{
  const input = tracked.map((t) => `${t.sha}\n`).join('');
  const out = execFileSync('git', ['-C', ROOT, 'cat-file', '--batch'], {
    input,
    maxBuffer: 512 * 1024 * 1024,
  });
  let offset = 0;
  for (const t of tracked) {
    const nl = out.indexOf(10, offset);
    if (nl < 0) break;
    const header = out.subarray(offset, nl).toString('utf8').split(' ');
    const size = Number(header[2]);
    const start = nl + 1;
    blobs.set(t.file, out.subarray(start, start + size));
    offset = start + size + 1;
  }
}

const loneCrFiles = [];
for (const { file, sha } of tracked) {
  if (binaryExts.has(extOf(file))) continue;
  const blob = blobs.get(file);
  if (!blob) continue;
  for (let i = 0; i < blob.length; i += 1) {
    if (blob[i] === 0x0d && blob[i + 1] !== 0x0a) {
      loneCrFiles.push(`${file}（第 ${i} 字节处有孤立 CR）`);
      break;
    }
  }
  void sha;
}

ok('文本 blob 里没有孤立 CR（否则 git 会把整文件判成二进制）', () => {
  assert.equal(loneCrFiles.length, 0, `以下文本文件含孤立 CR（${loneCrFiles.length} 个）：\n  ${loneCrFiles.slice(0, 20).join('\n  ')}`);
});

// ── 4. 属性解析符合预期 ────────────────────────────────────────────────────
const attrOf = (file) => {
  const out = gitText('check-attr', 'text', 'eol', '--', file);
  const map = {};
  for (const line of out.split(/\r?\n/)) {
    const m = /^(.*): (text|eol): (.*)$/.exec(line);
    if (m) map[m[2]] = m[3].trim();
  }
  return map;
};

const sampleJs = tracked.find((t) => t.file.endsWith('.js') && !t.file.includes('/node_modules/'))?.file;
const sampleBat = tracked.find((t) => t.file.toLowerCase().endsWith('.bat'))?.file;
const samplePng = tracked.find((t) => t.file.toLowerCase().endsWith('.png'))?.file;

ok('.js 的属性是 text + eol=lf', () => {
  assert.ok(sampleJs, '仓库里没有 .js 可测');
  const a = attrOf(sampleJs);
  assert.equal(a.text, 'set', `${sampleJs} 的 text 应为 set`);
  assert.equal(a.eol, 'lf', `${sampleJs} 的 eol 应为 lf`);
});

ok('.bat 的属性是 text + eol=crlf', () => {
  assert.ok(sampleBat, '仓库里没有 .bat 可测');
  const a = attrOf(sampleBat);
  assert.equal(a.text, 'set', `${sampleBat} 的 text 应为 set`);
  assert.equal(a.eol, 'crlf', `${sampleBat} 的 eol 应为 crlf（cmd.exe 需要 CRLF）`);
});

ok('.png 的属性是 text unset（不做行尾转换）', () => {
  assert.ok(samplePng, '仓库里没有 .png 可测');
  const a = attrOf(samplePng);
  assert.equal(a.text, 'unset', `${samplePng} 的 text 应为 unset`);
});

// ── 5. 曾经被误判成二进制的 4 个文件必须已经是文本 ────────────────────────
const FORMER_FALSE_BINARIES = [
  'plugins/coreecho/client-src/tabs/AdvancedTab.js',
  'plugins/coreecho/client-src/tabs/CharactersTab.js',
  'plugins/coreecho/client-src/tabs/DiagnosticsTab.js',
  'plugins/coreecho/client-src/tabs/ExtensionsTab.js',
];

ok('曾因孤立 CR 被误判成二进制的 4 个文件现在都是 i/lf', () => {
  for (const file of FORMER_FALSE_BINARIES) {
    const rec = eolRecords.find((r) => r.file === file);
    assert.ok(rec, `${file} 不在跟踪文件里`);
    assert.ok(rec.index.startsWith('i/lf'), `${file} 的索引 EOL 是 ${rec.index}（应 i/lf）`);
  }
});

console.log(`eol-policy: ${passed} passed${process.exitCode ? '（有失败）' : ''}`);
