// embedding runtime 的事件日志回归（2026-11-24 [localpatch:embed-events]）。
//
// 起因：这个服务在 2026-11-21 07:09 之后再没写过一行日志——service.err.log 是 0 字节、
// service.log 停在三天前。进程被硬杀时写不出任何东西，于是「几点死的、怎么死的」全丢了，
// 向量记忆与 CORE 语义召回就这样软失败了三天没人发现。
//
// 这份测试真的把 service 拉起来跑一遍（端口/落点全在临时目录，不碰线上 discovery）：
//   ① 起得来、discovery 写对、事件里有 start/ollama-ready/listening
//   ② 请求失败要留痕（request-fail 带 code）
//   ③ 硬杀之后 pid 文件残留 → 下次启动必须记 prev-unclean-exit（死亡窗口一眼可算）
//   ④ 心跳真的在写（HEARTBEAT_MS 调小验证）

import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVICE = path.join(ROOT, 'plugins', 'coreecho', 'runtime', 'embedding-service.mjs');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { failed += 1; console.log('  ✗ ' + name + '：' + (e?.message ?? e)); }
}

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs = 20000, stepMs = 100) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try { if (await fn()) return true; } catch {}
    await sleep(stepMs);
  }
  return false;
}
function readEvents(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch { return []; }
}

console.log('§1 源码带事件日志（仓库内版本）');
const src = fs.readFileSync(SERVICE, 'utf8');
check('有 recordEvent / EVENTS_FILE / 心跳常量', () => {
  assert.match(src, /function recordEvent\(/);
  assert.match(src, /COREECHO_EMBED_EVENTS_FILE/);
  assert.match(src, /HEARTBEAT_MS/);
  assert.match(src, /service-events\.jsonl/);
});
check('覆盖关键事件名', () => {
  for (const name of ['start', 'listening', 'prev-unclean-exit', 'request-fail', 'uncaught-exception', 'stop']) {
    assert.ok(src.includes(`recordEvent('${name}'`) || src.includes(`recordEvent('${name}',`), `缺少事件：${name}`);
  }
});
check('ollama 子进程退出要留痕', () => {
  assert.match(src, /ollamaChild\.on\('exit'/);
});

console.log('§2 真跑一遍：起服务 → 失败请求 → 硬杀 → 再起');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-runtime-log-'));
const discovery = path.join(tmp, 'embedding-service.json');
const events = path.join(tmp, 'events.jsonl');
const pidFile = path.join(tmp, 'service.pid');
const port = await freePort();

function envFor() {
  return {
    ...process.env,
    COREECHO_EMBED_PORT: String(port),
    COREECHO_EMBED_HOST: '127.0.0.1',
    // 指向一个必然连不上的 ollama：ensureOllama() 会把它当「外部 ollama」直接返回 true，
    // 于是服务照常监听，而 /v1/embeddings 一定 502 —— 正好用来验证失败留痕。
    COREECHO_EMBED_OLLAMA_URL: 'http://127.0.0.1:9',
    COREECHO_EMBED_DISCOVERY: discovery,
    COREECHO_EMBED_PID_FILE: pidFile,
    COREECHO_EMBED_EVENTS_FILE: events,
    COREECHO_EMBED_HEARTBEAT_MS: '300',
    COREECHO_EMBED_TOKEN: 'test-token-123',
  };
}
function startService() {
  const child = spawn(process.execPath, [SERVICE], { cwd: tmp, env: envFor(), stdio: 'ignore', windowsHide: true });
  return child;
}

const run1 = startService();
const up1 = await waitFor(() => fs.existsSync(discovery), 20000);
check('第一次启动写了 discovery', () => {
  assert.ok(up1, 'discovery 未出现');
  const info = JSON.parse(fs.readFileSync(discovery, 'utf8'));
  assert.equal(info.apiVersion, 'v1');
  assert.equal(Number(info.port), port);
  assert.equal(info.token, 'test-token-123');
});

let failStatus = 0;
let failCode = '';
if (up1) {
  const res = await fetch(`http://127.0.0.1:${port}/v1/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token-123' },
    body: JSON.stringify({ model: 'bge-m3', input: ['你好'] }),
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  failStatus = res?.status ?? 0;
  failCode = res ? (await res.json().catch(() => ({})))?.code ?? '' : '';
}

await sleep(800); // 让心跳至少落一条
// 硬杀：Windows 上 child.kill() 走 TerminateProcess，cleanup 不会执行 —— 这正是线上那次的样子
run1.kill();
await waitFor(() => run1.exitCode !== null || run1.signalCode !== null, 8000);

const events1 = readEvents(events);
check('事件里有 start / ollama-ready / listening', () => {
  const names = events1.map((e) => e.event);
  for (const name of ['start', 'ollama-ready', 'listening']) assert.ok(names.includes(name), `缺少 ${name}，实际：${names.join(',')}`);
  const start = events1.find((e) => e.event === 'start');
  assert.equal(Number(start.port), port);
  assert.ok(start.at, 'start 必须带时间戳');
});
check('心跳在写', () => {
  assert.ok(events1.some((e) => e.event === 'heartbeat'), '没有心跳事件');
});
check('失败请求留痕（request-fail 带 code）', () => {
  assert.ok(failStatus >= 500, `期望 5xx，实际 ${failStatus}`);
  const fail = events1.find((e) => e.event === 'request-fail');
  assert.ok(fail, '没有 request-fail 事件');
  assert.equal(fail.code, failCode || fail.code);
  assert.ok(String(fail.error || '').length > 0, 'request-fail 要带原因');
});
check('pid 文件残留（硬杀没走 cleanup）', () => {
  assert.ok(fs.existsSync(pidFile), 'pid 文件应残留');
});

// 第二次启动：pid 文件还在 → 必须记 prev-unclean-exit
const run2 = startService();
const up2 = await waitFor(() => {
  const list = readEvents(events);
  return list.some((e) => e.event === 'listening') && list.filter((e) => e.event === 'start').length >= 2;
}, 20000);
check('再次启动记 prev-unclean-exit（死亡窗口可回溯）', () => {
  assert.ok(up2, '第二次启动没起来');
  const list = readEvents(events);
  const unclean = list.find((e) => e.event === 'prev-unclean-exit');
  assert.ok(unclean, '没有 prev-unclean-exit 事件');
  assert.ok(Number(unclean.prevPid) > 0, 'prev-unclean-exit 要带上次 pid');
  const starts = list.filter((e) => e.event === 'start');
  assert.equal(starts[starts.length - 1].prevUnclean, true, 'start 要标 prevUnclean');
  assert.ok(starts[starts.length - 1].lastEvent, 'start 要带 lastEvent（上次最后一条事件）');
});
run2.kill();
await waitFor(() => run2.exitCode !== null || run2.signalCode !== null, 8000);

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}

console.log(`\nembedding-runtime-log: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
