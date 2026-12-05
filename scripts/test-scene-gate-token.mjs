#!/usr/bin/env node
// 场景闸门的「令牌 → 会话 key」链路测试。
//
// 钉住的事故（2026-12-05）：守卫只从 ~/.dsh/coreecho/console-token 取令牌，而桥接真正的
// 令牌在 <repo>/config.json 的 consoleToken —— 取不到就 401，refreshSessions 静默留空表，
// 于是每次调用都「查不到会话 → 放行」。界面看起来 enabled=true，实际零拦截、零样本。
//
// 这里用假桥接（本地 HTTP）验两条：
//   1. 带令牌 → 样本按 group:xxx 落盘（拿得到会话 key）；
//   2. 令牌错 → 不崩、不写样本（fail-open 仍然是 fail-open，但不许假装生效）。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const GATE = path.join(ROOT, 'plugins', 'coreecho', 'qq-scene-gate.mjs');

const TOKEN = 'test-token-0123456789abcdef';
const SESSION_ID = 'session-test-0001';
const SESSION_KEY = 'group:123456';

let failures = 0;
function check(name, ok, detail = '') {
  if (ok) {
    console.log(`  ✓ ${name}`);
    return;
  }
  failures += 1;
  console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
}

function makeHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-gate-'));
  const state = path.join(dir, 'coreecho');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(
    path.join(state, 'config.json'),
    JSON.stringify({ tools: { sceneGate: { enabled: true, shadow: true } } }, null, 2),
    'utf8',
  );
  return { dir, sampleFile: path.join(state, 'scene-gate-shadow.jsonl') };
}

async function run({ token }) {
  const home = makeHome();
  const server = http.createServer((req, res) => {
    const got = String(req.headers['x-console-token'] ?? '').trim();
    if (got !== TOKEN) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '未授权' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, sessions: [{ sessionId: SESSION_ID, key: SESSION_KEY, owner: false }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const savedEnv = {
    DSH_HOME: process.env.DSH_HOME,
    COREECHO_CONSOLE_BASE: process.env.COREECHO_CONSOLE_BASE,
    COREECHO_CONSOLE_TOKEN: process.env.COREECHO_CONSOLE_TOKEN,
  };
  process.env.DSH_HOME = home.dir;
  process.env.COREECHO_CONSOLE_BASE = base;
  if (token) process.env.COREECHO_CONSOLE_TOKEN = token;
  else delete process.env.COREECHO_CONSOLE_TOKEN;

  let guard = null;
  try {
    // 带 cache-busting 的 query，保证每次都是新的模块实例（模块级缓存表不能跨用例复用）。
    const mod = await import(`${pathToFileURL(GATE).href}?case=${Math.random().toString(36).slice(2)}`);
    mod.apply({ tools: { guard(fn) { guard = fn; } }, effect() {} });
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (typeof guard === 'function') guard({ name: 'web_search', agent: { id: SESSION_ID } });
  } finally {
    server.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  const lines = fs.existsSync(home.sampleFile)
    ? fs.readFileSync(home.sampleFile, 'utf8').split('\n').filter((l) => l.trim())
    : [];
  fs.rmSync(home.dir, { recursive: true, force: true });
  return { guardRegistered: typeof guard === 'function', lines };
}

console.log('场景闸门 · 令牌链路');
const ok = await run({ token: TOKEN });
check('守卫已注册', ok.guardRegistered);
check('影子样本落盘 1 条', ok.lines.length === 1, `实际 ${ok.lines.length} 条`);
if (ok.lines.length === 1) {
  const row = JSON.parse(ok.lines[0]);
  check('样本会话 key 是 group:xxx', row.key === SESSION_KEY, `实际 ${row.key}`);
  check('样本场景判定为群聊', row.venue === 'qq-group', `实际 ${row.venue}`);
  check('影子样本不含拦截字样', row.shadow === true);
}

const bad = await run({ token: 'wrong-token-ffffffffffffffff' });
check('令牌错时不崩、守卫仍注册', bad.guardRegistered);
check('令牌错时不写样本（fail-open 不假装生效）', bad.lines.length === 0, `实际 ${bad.lines.length} 条`);

if (failures > 0) {
  console.log(`\n失败 ${failures} 条`);
  process.exit(1);
}
console.log('\n全部通过');
