// 回归：安装清单必须只包含 **git 跟踪的文件**（= GitHub archive 里会有的东西）。
// 2026-10-30 事故：清单从开发工作目录生成，混入 _backups/、audio/、本地改过的 docs/*
// → 用户下载的归档天然对不上 → 每次更新都在 verify 阶段失败，zip 安装自动更新 100% 不可用。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 2026-12-01：整个文件是**发版专用门禁**，编辑会话里必然红 ——
// `release/install-manifest.json` 是发版产物（本次生成于 2026-11-27T16:30Z，比 11-27~11-30 的
// 三次客户端包拆分还早），它列的是那次发版的 1014 个文件，里面有 client-src/api.js、
// client-src/cards/token-budget.js 这些早就搬走/删掉的文件，逐字节校验必然 275 处不符。
// 天天红、红得没有信息量，反而让人习惯性忽略整份 audit。
// 约定：发版时先 `node scripts/release-manifest.mjs` 生成清单，再设 COREECHO_RELEASE_VERIFY=1 跑本文件。
//
// 2026-12-02：这里原来 `process.exit(0)` —— 打印了「跳过」却以 0 退出，审计器把它算成 **passed**。
// 一份什么都没测的测试被记进分母的分子里，正是本仓那份「跳过 ≠ 通过」的 case 自己反对的事
// （`docs/cases/2026-12-02-live-gate-and-reverse-guard.md`）。改用统一的 `skip()`（exit 77），
// 审计器会把它单列进「另 N 条跳过」。
import { skip } from './lib/test-gate.mjs';

if (process.env.COREECHO_RELEASE_VERIFY !== '1') {
  skip(
    'test-release-manifest',
    '发版专用：清单是发版产物，编辑会话里对不上必然失败',
    '   发版流程：node scripts/release-manifest.mjs 生成清单 → COREECHO_RELEASE_VERIFY=1 node scripts/test-release-manifest.mjs',
  );
}

let failures = 0;
const ok = (cond, label, extra = '') => {
  if (cond) console.log(`✅ ${label}`);
  else { failures += 1; console.error(`❌ ${label} ${extra}`); }
};

const manifestFile = path.resolve('release/install-manifest.json');
ok(fs.existsSync(manifestFile), '存在 release/install-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const keys = Object.keys(manifest.files ?? {});
ok(keys.length > 0, `清单非空（${keys.length} 个文件）`);

const tracked = new Set(
  execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split(String.fromCharCode(0)).filter(Boolean),
);
const extra = keys.filter((rel) => !tracked.has(rel));
ok(extra.length === 0, '清单里没有"未被 git 跟踪"的文件', extra.slice(0, 5).join('、'));

const EXCLUDE_DIRS = ['_backups/', 'audio/', 'state/', 'backups/', 'logs/', 'staging/', 'node_modules/', 'video/', 'dist/', 'roles/', 'assets/', 'examples/'];
const badDir = keys.filter((rel) => EXCLUDE_DIRS.some((d) => rel.startsWith(d)));
ok(badDir.length === 0, '清单里没有运行数据/备份/视频等目录', badDir.slice(0, 5).join('、'));

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
ok(manifest.version === pkg.version, `清单版本与 package.json 一致（${manifest.version}）`, String(manifest.version));

// 清单里每个文件都必须真的存在于仓库（哈希才有意义）
const missing = keys.filter((rel) => !fs.existsSync(path.resolve(rel)));
ok(missing.length === 0, '清单里的文件都存在', missing.slice(0, 5).join('、'));

// ── 核心：清单哈希必须等于 git blob（= GitHub 归档字节），不能等于工作区文件 ──
// 2026-10-30 事故：工作区 CRLF / git 提交 LF → 清单与发布包 92 处哈希不符。
{
  const crypto = await import('node:crypto');
  const probe = ['.gitignore', 'README.en.md', 'docs/guides/VERSIONS.md', 'docs/guides/DSH_SETUP.md', 'package.json'];
  let checked = 0; const bad = [];
  for (const rel of probe) {
    let blob;
    try { blob = execFileSync('git', ['show', `HEAD:${rel}`], { maxBuffer: 32 * 1024 * 1024 }); } catch { continue; }
    const hash = crypto.createHash('sha256').update(blob).digest('hex');
    checked += 1;
    if (manifest.files?.[rel] !== hash) bad.push(rel);
  }
  ok(checked >= 3, `抽查 ${checked} 个文件的 blob 哈希`, '样本文件读不到');
  ok(bad.length === 0, '清单哈希 == git blob 哈希（不是工作区文件）', bad.join('、'));
}

// 发版硬门禁：清单与 HEAD 内容必须逐字节一致（只在 COREECHO_RELEASE_VERIFY=1 时才会走到这里）
{
  const out = execFileSync(process.execPath, ['scripts/release-manifest.mjs', '--verify-ref', 'HEAD'], { encoding: 'utf8' });
  ok(/问题 0 个/.test(out), 'verify-ref HEAD 通过（0 问题）', out.slice(-200));
}

if (failures) { console.error(`\n${failures} 项失败`); process.exit(1); }
console.log('\n✅ test-release-manifest 通过');
