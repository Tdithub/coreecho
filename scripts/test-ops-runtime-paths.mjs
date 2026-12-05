#!/usr/bin/env node
/**
 * scripts/ops/runtime-paths.mjs 的测试：仓库根/运行时根/令牌的解析顺序。
 * 模块在 import 时就落定，所以每个用例都开子进程、用环境变量控制。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOD = path.join(REPO, 'scripts', 'ops', 'runtime-paths.mjs');
// Windows 上 import() 必须给 file:// URL，裸盘符会报 ERR_UNSUPPORTED_ESM_URL_SCHEME。
const CODE = `import(${JSON.stringify(pathToFileURL(MOD).href)}).then((m) => {
  console.log(JSON.stringify({
    repo: m.repoRoot(),
    runtime: m.runtimeHome(),
    cfg: m.configPath(),
    token: m.consoleToken(),
  }));
});`;

function probe(env = {}) {
  const r = spawnSync(process.execPath, ['-e', CODE], {
    encoding: 'utf8',
    cwd: REPO,
    env: { ...process.env, COREECHO_REPO: '', COREECHO_RUNTIME: '', COREECHO_CONSOLE_TOKEN: '', ...env },
  });
  assert.equal(r.status, 0, `子进程应当正常退出：${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

test('默认：仓库 = ~/coreecho，运行时 = ~/.dsh/coreecho', () => {
  const p = probe();
  assert.equal(p.repo, path.join(os.homedir(), 'coreecho'));
  assert.equal(p.runtime, path.join(os.homedir(), '.dsh', 'coreecho'));
});

test('COREECHO_REPO / COREECHO_RUNTIME 能覆盖（手机侧联调、临时目录都能用）', () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-paths-'));
  const p = probe({ COREECHO_REPO: fake, COREECHO_RUNTIME: path.join(fake, 'rt') });
  assert.equal(p.repo, fake);
  assert.equal(p.runtime, path.join(fake, 'rt'));
});

test('令牌优先级：环境变量 > 配置里的 consoleToken', () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-paths-'));
  fs.writeFileSync(path.join(fake, 'config.json'), JSON.stringify({ consoleToken: 'from-config' }), 'utf8');
  const fromCfg = probe({ COREECHO_REPO: fake });
  assert.equal(fromCfg.token, 'from-config');
  const fromEnv = probe({ COREECHO_REPO: fake, COREECHO_CONSOLE_TOKEN: 'from-env' });
  assert.equal(fromEnv.token, 'from-env');
});

test('都没有令牌时返回 null（调用方必须显式报错，不能静默 401）', () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-paths-'));
  fs.writeFileSync(path.join(fake, 'config.json'), JSON.stringify({}), 'utf8');
  const p = probe({ COREECHO_REPO: fake });
  assert.equal(p.token, null);
});

test('仓库里没有 config.json 时退回运行时目录那份（两台机器布局不同也能用）', () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-paths-'));
  const rt = path.join(fake, 'rt');
  fs.mkdirSync(rt, { recursive: true });
  fs.writeFileSync(path.join(rt, 'config.json'), JSON.stringify({ consoleToken: 'runtime-cfg' }), 'utf8');
  const p = probe({ COREECHO_REPO: fake, COREECHO_RUNTIME: rt });
  assert.equal(p.cfg, path.join(rt, 'config.json'));
  assert.equal(p.token, 'runtime-cfg');
});

test('两边都没有 config.json 时仍指向仓库（不崩、不猜别的目录）', () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-paths-'));
  const p = probe({ COREECHO_REPO: fake, COREECHO_RUNTIME: path.join(fake, 'rt') });
  assert.equal(p.cfg, path.join(fake, 'config.json'));
  assert.equal(fs.existsSync(p.cfg), false);
});
