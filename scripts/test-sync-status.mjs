#!/usr/bin/env node
// test-sync-status.mjs — 钉住两侧同步对账脚本：分类、ahead/behind、撞车判定、台账记账。
// 全部在临时 git 仓库里跑，不碰本仓，不需要网络（--offline）。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve('scripts/sync-status.mjs');
const results = [];

function check(name, fn) {
  try {
    fn();
    results.push([true, name]);
    console.log(`✅ ${name}`);
  } catch (err) {
    results.push([false, name]);
    console.log(`❌ ${name}\n   ${err.message}`);
  }
}

function sh(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 24,
  }).trim();
}

function makeRepo({ withOrigin = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-status-'));
  sh(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, 'README.md'), '# t\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'init');
  if (withOrigin) sh(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return dir;
}

function run(dir, ...extra) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, '--offline', '--json', ...extra], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 1 << 24,
    });
    return { code: 0, json: JSON.parse(stdout) };
  } catch (err) {
    const stdout = (err.stdout || '').toString();
    return { code: err.status ?? 2, json: stdout.trim().startsWith('{') ? JSON.parse(stdout) : null };
  }
}

function touch(dir, rel, text = 'x\n') {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

// ── 分类表 ──────────────────────────────────────────────────────────────────
check('src/bridge.js 归落地侧（不是开发侧）', () => {
  const dir = makeRepo();
  touch(dir, 'src/bridge.js');
  const { json } = run(dir);
  const owners = json.dirty.map((d) => [d.path, d.owner]);
  assert.deepEqual(owners, [['src/bridge.js', 'landing']]);
});

check('src/scene-tool-gate.js 归开发侧、plugins/coreecho/x.mjs 归落地侧', () => {
  const dir = makeRepo();
  touch(dir, 'src/scene-tool-gate.js');
  touch(dir, 'plugins/coreecho/x.mjs');
  const { json } = run(dir);
  const map = Object.fromEntries(json.dirty.map((d) => [d.path, d.owner]));
  assert.equal(map['src/scene-tool-gate.js'], 'dev');
  assert.equal(map['plugins/coreecho/x.mjs'], 'landing');
});

check('docs/handoffs 与 docs/cases 归开发侧；未知路径归 other', () => {
  const dir = makeRepo();
  touch(dir, 'docs/handoffs/a.md');
  touch(dir, 'docs/cases/b.md');
  touch(dir, 'weird/thing.txt');
  const { json } = run(dir);
  const map = Object.fromEntries(json.dirty.map((d) => [d.path, d.owner]));
  assert.equal(map['docs/handoffs/a.md'], 'dev');
  assert.equal(map['docs/cases/b.md'], 'dev');
  assert.equal(map['weird/thing.txt'], 'other');
});

// 真 bug 回归：`git status --porcelain` 的首行形如 ` M path`（第一位是状态空格）。
// 早期实现把整段输出 `.trim()` 了，首行少一个字符 → path `src/bridge.js` 变成 `rc/bridge.js`，
// 分类从 landing 掉到 other。这条断言钉住「首行也要原样解析」。
check('修改行（` M ` 开头）的首行不被吃掉第一个字符', () => {
  const dir = makeRepo();
  touch(dir, 'src/bridge.js', 'a\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'add bridge');
  fs.writeFileSync(path.join(dir, 'src', 'bridge.js'), 'b\n');
  const { json } = run(dir);
  assert.deepEqual(
    json.dirty.map((d) => [d.path, d.owner]),
    [['src/bridge.js', 'landing']],
  );
});

// ── 差距与退出码 ────────────────────────────────────────────────────────────
check('干净且对齐 → ahead/behind 为 0，退出码 0', () => {
  const dir = makeRepo();
  const { code, json } = run(dir);
  assert.equal(json.ahead, 0);
  assert.equal(json.behind, 0);
  assert.equal(code, 0);
});

check('origin/main 领先一笔 → behind=1，退出码 1', () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'remote ahead');
  sh(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  sh(dir, 'reset', '-q', '--hard', 'HEAD~1');
  const { code, json } = run(dir);
  assert.equal(json.behind, 1);
  assert.equal(code, 1);
});

check('本地领先一笔 → ahead=1，但仍可推（退出码 0）', () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, 'c.txt'), 'c\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'local ahead');
  const { code, json } = run(dir);
  assert.equal(json.ahead, 1);
  assert.equal(code, 0);
});

check('两侧同时有脏文件 → 退出码 1（撞车风险）', () => {
  const dir = makeRepo();
  touch(dir, 'src/foo.js');
  touch(dir, 'plugins/coreecho/y.mjs');
  const { code, json } = run(dir);
  assert.equal(json.byOwner.dev.length, 1);
  assert.equal(json.byOwner.landing.length, 1);
  assert.equal(code, 1);
});

check('只有一侧脏 → 退出码 0', () => {
  const dir = makeRepo();
  touch(dir, 'plugins/coreecho/z.mjs');
  const { code } = run(dir);
  assert.equal(code, 0);
});

// ── 台账记账 ────────────────────────────────────────────────────────────────
check('--mark pc 往台账追加一行且只追加一行', () => {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'docs', 'SYNC-LEDGER.md'),
    '# x\n\n| 时间 | 侧 | 跟到的提交 | 动作 | 备注 |\n| --- | --- | --- | --- | --- |\n',
  );
  execFileSync(process.execPath, [SCRIPT, '--mark', 'pc'], { cwd: dir, encoding: 'utf8' });
  const text = fs.readFileSync(path.join(dir, 'docs', 'SYNC-LEDGER.md'), 'utf8');
  const rows = text.split(/\r?\n/).filter((line) => line.startsWith('| 20'));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /\| pc \|/);
});

check('--mark 只认 pc / phone（写错不落盘）', () => {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'SYNC-LEDGER.md'), '| 时间 |\n');
  const before = fs.readFileSync(path.join(dir, 'docs', 'SYNC-LEDGER.md'), 'utf8');
  let code = 0;
  try {
    execFileSync(process.execPath, [SCRIPT, '--mark', 'desktop'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    code = err.status;
  }
  assert.equal(code, 2);
  assert.equal(fs.readFileSync(path.join(dir, 'docs', 'SYNC-LEDGER.md'), 'utf8'), before);
});

check('台账不存在时 --mark 拒绝（不偷偷造文件）', () => {
  const dir = makeRepo();
  let code = 0;
  try {
    execFileSync(process.execPath, [SCRIPT, '--mark', 'pc'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    code = err.status;
  }
  assert.equal(code, 2);
  assert.equal(fs.existsSync(path.join(dir, 'docs', 'SYNC-LEDGER.md')), false);
});

check('--mark 记的是本机时间（`toISOString` 的 UTC 差 8 小时坑）', () => {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'docs', 'SYNC-LEDGER.md'),
    '# x\n\n| 时间 | 侧 | 跟到的提交 | 动作 | 备注 |\n| --- | --- | --- | --- | --- |\n',
  );
  execFileSync(process.execPath, [SCRIPT, '--mark', 'phone'], { cwd: dir, encoding: 'utf8' });
  const row = fs
    .readFileSync(path.join(dir, 'docs', 'SYNC-LEDGER.md'), 'utf8')
    .split(/\r?\n/)
    .find((line) => line.startsWith('| 20'));
  const stamp = row.split('|')[1].trim();
  const now = new Date().toLocaleString('sv-SE', { hour12: false }).slice(0, 16);
  assert.equal(stamp.slice(0, 10), now.slice(0, 10), `日期不符：${stamp} vs ${now}`);
  const diffMinutes = Math.abs(
    Date.parse(stamp.replace(' ', 'T')) - Date.parse(now.replace(' ', 'T')),
  ) / 60000;
  assert.ok(diffMinutes <= 2, `时间差了 ${diffMinutes} 分钟（多半是写成 UTC 了）：${stamp} vs ${now}`);
});

const failed = results.filter(([ok]) => !ok).length;
console.log(`\nAudit: ${results.length - failed}/${results.length} 通过${failed ? `，${failed} 条失败` : ''}`);
process.exit(failed ? 1 : 0);
