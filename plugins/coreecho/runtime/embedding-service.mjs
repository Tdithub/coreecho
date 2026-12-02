// CoreEcho Embedding Runtime（Node 版，无 Python/Ollama 之外依赖）
// 对 CoreEcho 暴露 /health /v1/models /v1/embeddings /v1/status；
// 本地走 Ollama /api/embed，云端走 OpenAI 兼容 endpoint。
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PID_FILE = process.env.COREECHO_EMBED_PID_FILE || path.join(HERE, 'service.pid');
const BUNDLED_OLLAMA = path.join(HERE, 'ollama.exe');
const BUNDLED_MODELS = process.env.COREECHO_EMBED_OLLAMA_MODELS || path.join(HERE, 'ollama-models');
const OLLAMA_HOST = process.env.COREECHO_EMBED_OLLAMA_HOST || '127.0.0.1:11435';

const HOST = process.env.COREECHO_EMBED_HOST || '127.0.0.1';
const PORT = Number(process.env.COREECHO_EMBED_PORT || 18765);
const TOKEN = String(process.env.COREECHO_EMBED_TOKEN || crypto.randomBytes(24).toString('hex'));
let OLLAMA_URL = String(process.env.COREECHO_EMBED_OLLAMA_URL || '').replace(/\/+$/, '');
let ollamaChild = null;
let ollamaBackend = 'external';
const DISCOVERY = process.env.COREECHO_EMBED_DISCOVERY
  || path.join(process.env.USERPROFILE || os.homedir(), '.dsh', 'coreecho', 'embedding-service.json');
const DEFAULT_MODEL = String(process.env.COREECHO_EMBED_DEFAULT_MODEL || 'bge-m3');

// ── [localpatch:embed-events] 事件日志 ─────────────────────────────────────
// 起因（2026-11-24 定因）：这个服务在 11-21 07:09 之后再没写过一行日志——service.err.log
// 是 0 字节、service.log 停在三天前。进程被硬杀时写不出任何东西，于是「几点死的、怎么死的」
// 全丢了，向量记忆与 CORE 语义召回就这样软失败了三天没人发现。
// 做法：把「起/停/崩/心跳/请求失败」按时间写成一秒一行（jsonl）。硬杀依旧写不出东西，
// 但下次启动会读到「最后一条事件是几点的什么」并记一条 prev-unclean-exit —— 死亡窗口
// 一眼可算。超过 2MB 自动轮转一份 .1，不会长成第二个失控的 events.jsonl。
const EVENTS_FILE = process.env.COREECHO_EMBED_EVENTS_FILE
  || process.env.SURFCORE_EMBED_EVENTS_FILE
  || path.join(HERE, 'service-events.jsonl');
const EVENTS_MAX_BYTES = Number(process.env.COREECHO_EMBED_EVENTS_MAX_BYTES || 2 * 1024 * 1024);
const HEARTBEAT_MS = Number(process.env.COREECHO_EMBED_HEARTBEAT_MS ?? 10 * 60 * 1000);
const counters = { startedAt: new Date().toISOString(), requests: 0, failures: 0, embeddings: 0, texts: 0 };

function recordEvent(event, detail = {}) {
  try {
    try {
      if (fs.statSync(EVENTS_FILE).size > EVENTS_MAX_BYTES) fs.renameSync(EVENTS_FILE, `${EVENTS_FILE}.1`);
    } catch {}
    fs.appendFileSync(EVENTS_FILE, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...detail })}\n`, { encoding: 'utf8' });
  } catch {}
}

function lastEventLine() {
  try {
    const lines = fs.readFileSync(EVENTS_FILE, 'utf8').split(/\r?\n/).filter(Boolean);
    const last = lines[lines.length - 1];
    if (!last) return null;
    const parsed = JSON.parse(last);
    return { event: parsed.event, at: parsed.at };
  } catch { return null; }
}

const LOCAL = Object.freeze({
  'bge-m3': { tag: 'bge-m3:latest', space: 'bge-m3@1024-f16-v1', dimension: 1024 },
  'bge-m3:latest': { tag: 'bge-m3:latest', space: 'bge-m3@1024-f16-v1', dimension: 1024 },
  'qwen3-embedding-0.6b': { tag: 'qwen3-embedding:0.6b', space: 'qwen3-embedding-0.6b@1024-q8-v1', dimension: 1024 },
  'qwen3-embedding:0.6b': { tag: 'qwen3-embedding:0.6b', space: 'qwen3-embedding-0.6b@1024-q8-v1', dimension: 1024 },
  'bge-small-zh-v1.5': { tag: 'bge-small-zh-v1.5:latest', space: 'bge-small-zh-v1.5@512-f16-v1', dimension: 512 },
  'bge-small-zh-v1.5:latest': { tag: 'bge-small-zh-v1.5:latest', space: 'bge-small-zh-v1.5@512-f16-v1', dimension: 512 },
});

const CLOUD = {
  endpoint: String(process.env.COREECHO_EMBED_CLOUD_ENDPOINT || ''),
  model: String(process.env.COREECHO_EMBED_CLOUD_MODEL || ''),
  space: String(process.env.COREECHO_EMBED_CLOUD_SPACE || ''),
  dimension: Number(process.env.COREECHO_EMBED_CLOUD_DIMENSION || 0),
  apiKey: String(process.env.COREECHO_EMBED_API_KEY || ''),
  allowRemote: process.env.COREECHO_EMBED_ALLOW_REMOTE === 'true',
};

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}

function fail(res, status, code, error, hint = '', requestId = crypto.randomUUID()) {
  // [localpatch:embed-events] 服务自己的失败也要留痕：以前只有调用方那条 fetch failed，
  // 服务内部到底为什么拒（维度不符 / Ollama 不可达 / 认证非授权）在日志里查不到。
  counters.failures += 1;
  recordEvent('request-fail', { status, code, error: String(error).slice(0, 300), path: String(res?.embeddingPath || '') });
  json(res, status, { ok: false, code, error, hint, request_id: requestId, error_obj: { code, message: error } });
}

function estimatedTokens(text) {
  return Math.max(1, Math.ceil(String(text).length / 3));
}

/** 云端 embedding 用量回传桥接账本；失败不影响编码，只记一行日志。 */
async function reportCloudUsage(model, texts, usage = null) {
  const url = String(process.env.COREECHO_LEDGER_URL || '').trim();
  const token = String(process.env.COREECHO_LEDGER_TOKEN || '').trim();
  if (!url || !token) return;
  const tokens = Math.max(0, Math.round(Number(usage?.total_tokens ?? usage?.prompt_tokens) || texts.reduce((sum, text) => sum + estimatedTokens(text), 0)));
  if (!tokens) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-console-token': token },
      body: JSON.stringify({ channel: 'embedding-cloud', tokens, cost: 0, note: String(model || '') }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    console.error(`[embedding] 云端用量记账失败：${error?.message ?? error}`);
  }
}

function normalizeVector(value, expected) {
  if (!Array.isArray(value) || !value.length) return null;
  let norm = 0;
  const out = value.map((item) => {
    const n = Number(item);
    norm += n * n;
    return n;
  });
  if (!(norm > 0)) return null;
  const scale = 1 / Math.sqrt(norm);
  const normalized = out.map((n) => n * scale);
  if (expected && expected > 0 && normalized.length !== expected) return null;
  return normalized;
}

function localSpec(model) {
  return LOCAL[String(model || DEFAULT_MODEL)] ?? LOCAL[DEFAULT_MODEL] ?? LOCAL['bge-m3'];
}

async function readJson(req, limit = 32 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('请求体过大'), { status: 413, code: 'request.too-large' });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw Object.assign(new Error('JSON 无效'), { status: 400, code: 'request.invalid-json' }); }
}

async function ollamaEmbed(model, texts) {
  const spec = localSpec(model);
  let response;
  try {
    response = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: spec.tag, input: texts }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    throw Object.assign(new Error(`Ollama 不可达：${error?.message ?? error}`), { status: 503, code: 'service.ollama-down', hint: '启动 Ollama 运行时（端口 11435）' });
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw Object.assign(new Error(`Ollama 返回 ${response.status}${detail ? `：${detail.slice(0, 160)}` : ''}`), { status: 502, code: 'service.ollama-failed', hint: `确认模型 ${spec.tag} 已安装` });
  }
  const body = await response.json().catch(() => null);
  const rows = Array.isArray(body?.embeddings) ? body.embeddings : null;
  if (!rows || rows.length !== texts.length) {
    throw Object.assign(new Error('Ollama 返回的 embeddings 数量不符'), { status: 502, code: 'service.invalid-response', hint: '检查 Ollama 版本/模型' });
  }
  const vectors = rows.map((row) => normalizeVector(row, spec.dimension));
  if (vectors.some((row) => !row)) {
    throw Object.assign(new Error('Ollama 返回的向量维度不符'), { status: 502, code: 'dimension.mismatch', hint: `期望 ${spec.dimension} 维` });
  }
  return { vectors, model: spec.tag, modelSpace: spec.space, dimension: spec.dimension };
}

async function cloudEmbed(model, texts) {
  if (!CLOUD.endpoint || !CLOUD.model || !CLOUD.space) {
    throw Object.assign(new Error('云端 provider 未配置'), { status: 503, code: 'cloud.not-configured', hint: '在云端包填写 endpoint/model/space/key' });
  }
  if (!CLOUD.apiKey) {
    throw Object.assign(new Error('云端 API key 未配置'), { status: 503, code: 'cloud.not-configured', hint: '在云端包填写 API Key' });
  }
  let response;
  try {
    response = await fetch(CLOUD.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CLOUD.apiKey}` },
      body: JSON.stringify({ model: CLOUD.model, input: texts, encoding_format: 'float' }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw Object.assign(new Error(`云端不可达：${error?.message ?? error}`), { status: 502, code: 'cloud.unavailable', hint: '检查 endpoint/网络/allowRemote' });
  }
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error('云端认证失败'), { status: 502, code: 'cloud.auth-failed', hint: '检查 API key' });
  }
  if (response.status === 429) {
    throw Object.assign(new Error('云端限流'), { status: 429, code: 'cloud.rate-limited', hint: '稍后重试或降低频率' });
  }
  if (!response.ok) {
    throw Object.assign(new Error(`云端返回 ${response.status}`), { status: 502, code: 'cloud.unavailable', hint: '检查 provider 状态/模型名' });
  }
  const body = await response.json().catch(() => null);
  const rows = Array.isArray(body?.data) ? [...body.data].sort((a, b) => Number(a?.index || 0) - Number(b?.index || 0)) : null;
  if (!rows || rows.length !== texts.length) {
    throw Object.assign(new Error('云端返回的 data 数量不符'), { status: 502, code: 'cloud.invalid-response', hint: '确认 OpenAI 兼容格式' });
  }
  const vectors = rows.map((row) => normalizeVector(row?.embedding, CLOUD.dimension || 0));
  if (vectors.some((row) => !row)) {
    throw Object.assign(new Error('云端返回的向量为空或维度不符'), { status: 502, code: 'dimension.mismatch', hint: CLOUD.dimension ? `期望 ${CLOUD.dimension} 维` : '检查 provider 是否返回 embeddings' });
  }
  // 不同服务商默认维度不同（1024/1536/2048）；未显式指定时按实际返回维度走。
  const dimension = vectors[0].length;
  if (vectors.some((row) => row.length !== dimension)) {
    throw Object.assign(new Error('云端同一次返回的向量维度不一致'), { status: 502, code: 'dimension.mismatch', hint: '检查 provider 响应' });
  }
  return { vectors, model: CLOUD.model, modelSpace: CLOUD.space, dimension, usage: body?.usage ?? null };
}

function authorized(req) {
  const header = String(req.headers.authorization || '');
  return header === `Bearer ${TOKEN}`;
}

async function waitOllama(url, timeoutMs = 30000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const response = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return true;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

async function ensureOllama() {
  if (OLLAMA_URL) {
    ollamaBackend = 'external';
    recordEvent('ollama-backend', { backend: 'external', url: OLLAMA_URL });
    return true;
  }
  if (fs.existsSync(BUNDLED_OLLAMA)) {
    fs.mkdirSync(BUNDLED_MODELS, { recursive: true });
    OLLAMA_URL = `http://${OLLAMA_HOST}`;
    ollamaBackend = 'bundled';
    ollamaChild = spawn(BUNDLED_OLLAMA, ['serve'], {
      cwd: HERE,
      env: { ...process.env, OLLAMA_HOST, OLLAMA_MODELS: BUNDLED_MODELS },
      stdio: 'ignore',
      windowsHide: true,
    });
    // [localpatch:embed-events] ollama 子进程死掉必须留痕：以前它没了只会表现为
    // 「/v1/embeddings 502」，看不出到底是模型崩了还是端口被抢了。
    ollamaChild.on('exit', (code, signal) => recordEvent('ollama-exit', { code, signal }));
    ollamaChild.on('error', (error) => recordEvent('ollama-error', { message: String(error?.message ?? error) }));
    recordEvent('ollama-spawn', { pid: ollamaChild.pid, host: OLLAMA_HOST, models: BUNDLED_MODELS });
    const ready = await waitOllama(OLLAMA_URL);
    if (!ready) throw new Error('bundled Ollama 启动超时');
    return true;
  }
  OLLAMA_URL = 'http://127.0.0.1:11434';
  ollamaBackend = 'system';
  recordEvent('ollama-backend', { backend: 'system', url: OLLAMA_URL });
  return waitOllama(OLLAMA_URL, 5000);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const requestId = crypto.randomUUID();
  // [localpatch:embed-events] 请求计数与路径给失败事件用（客户端的 fetch failed 里没有这个信息）
  counters.requests += 1;
  res.embeddingPath = url.pathname;
  if (req.method === 'GET' && url.pathname === '/health') {
    json(res, 200, { ok: true, status: 'ok', service: 'coreecho-embedding', apiVersion: 'v1', backends: { local: ollamaBackend, cloud: Boolean(CLOUD.endpoint) } });
    return;
  }
  if (url.pathname.startsWith('/v1/') && !authorized(req)) {
    fail(res, 401, 'auth.invalid', '缺少或错误的 Bearer token', '从 discovery 文件读取 token', requestId);
    return;
  }
  try {
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      json(res, 200, { object: 'list', data: Object.entries(LOCAL).filter(([key]) => !key.includes(':')).map(([id, spec]) => ({ id, object: 'model', model_space: spec.space, dimension: spec.dimension, provider: 'ollama' })) });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/status') {
      json(res, 200, { ok: true, apiVersion: 'v1', defaultModel: DEFAULT_MODEL, local: { url: OLLAMA_URL }, cloud: { configured: Boolean(CLOUD.endpoint), model: CLOUD.model ? '[set]' : '', space: CLOUD.space || '' } });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/embeddings') {
      const body = await readJson(req);
      const input = Array.isArray(body.input) ? body.input.map((text) => String(text ?? '')) : [String(body.input ?? '')];
      if (!input.length || input.some((text) => !text.trim())) {
        fail(res, 400, 'request.invalid', 'input 不能为空', '传字符串或字符串数组', requestId);
        return;
      }
      const model = String(body.model || DEFAULT_MODEL);
      const useCloud = CLOUD.endpoint && CLOUD.model && model === CLOUD.model;
      const result = useCloud ? await cloudEmbed(model, input) : await ollamaEmbed(model, input);
      counters.embeddings += 1;
      counters.texts += input.length;
      const usage = {
        prompt_tokens: input.reduce((sum, text) => sum + estimatedTokens(text), 0),
        total_tokens: input.reduce((sum, text) => sum + estimatedTokens(text), 0),
      };
      if (useCloud) void reportCloudUsage(result.model, input, result.usage ?? usage);
      json(res, 200, {
        object: 'list',
        model: result.model,
        model_space: result.modelSpace,
        dimension: result.dimension,
        data: result.vectors.map((embedding, index) => ({ object: 'embedding', index, embedding })),
        usage,
      });
      return;
    }
    fail(res, 404, 'request.not-found', `未知路径：${url.pathname}`, '可用 /health /v1/models /v1/embeddings /v1/status', requestId);
  } catch (error) {
    fail(res, Number(error?.status) || 500, error?.code || 'server.error', String(error?.message ?? error), String(error?.hint ?? ''), requestId);
  }
});

function writeDiscovery() {
  try {
    fs.mkdirSync(path.dirname(DISCOVERY), { recursive: true });
    fs.writeFileSync(DISCOVERY, `${JSON.stringify({
      schema: 1, apiVersion: 'v1', port: PORT, token: TOKEN, defaultModel: DEFAULT_MODEL,
      backend: CLOUD.endpoint ? 'hybrid' : 'ollama', updatedAt: new Date().toISOString(),
    }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    console.error(`[embedding-runtime] 写 discovery 失败：${error?.message ?? error}`);
  }
}

function cleanup() {
  try {
    const current = JSON.parse(fs.readFileSync(DISCOVERY, 'utf8'));
    if (Number(current.port) === PORT && current.token === TOKEN) fs.rmSync(DISCOVERY, { force: true });
  } catch {}
  try { fs.rmSync(PID_FILE, { force: true }); } catch {}
  try { ollamaChild?.kill(); } catch {}
}

// ── [localpatch:embed-events] 启动：先记「上次是不是硬杀」，再干活 ─────────
function previousRunInfo() {
  let prevPid = 0;
  try { prevPid = Number(fs.readFileSync(PID_FILE, 'utf8').trim()) || 0; } catch { return null; }
  let alive = false;
  try { if (prevPid) { process.kill(prevPid, 0); alive = true; } } catch {}
  return { prevPid, alive };
}

const previousRun = previousRunInfo();
if (previousRun) {
  // pid 文件还在 = 上次没走 cleanup（硬杀 / 断电 / 宿主强杀）。这正是 2026-11-21 那次
  // 「err.log 0 字节、三天没人发现」的正面回答：下次谁重启都能直接看到断在哪。
  recordEvent('prev-unclean-exit', { ...previousRun, hint: 'pid 文件残留：上次没走 cleanup（硬杀/断电/宿主强杀）' });
}
recordEvent('start', {
  port: PORT, host: HOST, backend: CLOUD.endpoint ? 'hybrid' : 'ollama', defaultModel: DEFAULT_MODEL,
  prevUnclean: Boolean(previousRun), lastEvent: lastEventLine(),
});

try {
  await ensureOllama();
  recordEvent('ollama-ready', { backend: ollamaBackend, url: OLLAMA_URL, childPid: ollamaChild?.pid ?? 0 });
} catch (error) {
  recordEvent('start-failed', { stage: 'ollama', error: String(error?.message ?? error) });
  console.error(`[embedding-runtime] 本地 Ollama 启动失败：${error?.message ?? error}`);
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  writeDiscovery();
  try { fs.writeFileSync(PID_FILE, String(process.pid), { encoding: 'utf8', mode: 0o600 }); } catch {}
  recordEvent('listening', { port: PORT, host: HOST, backend: ollamaBackend });
  console.log(`[embedding-runtime] listening http://${HOST}:${PORT} (${CLOUD.endpoint ? 'hybrid' : 'ollama'})`);
});
server.on('error', (error) => {
  recordEvent('server-error', { message: String(error?.message ?? error), code: String(error?.code || '') });
  console.error(`[embedding-runtime] 启动失败：${error?.message ?? error}`);
  process.exitCode = 1;
});

// 心跳：硬杀写不出任何东西，但「最后一条心跳 + 下次 start 的 lastEvent」就能框出死亡窗口
if (HEARTBEAT_MS > 0) {
  setInterval(() => recordEvent('heartbeat', { ...counters, uptimeMs: Date.now() - Date.parse(counters.startedAt) }), HEARTBEAT_MS).unref?.();
}

function shutdown(signal) {
  recordEvent('signal', { signal });
  cleanup();
  recordEvent('stop', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGBREAK', () => shutdown('SIGBREAK'));
process.on('exit', (code) => recordEvent('exit', { code, ...counters }));

// 未捕获异常不能静默：先落完整栈再退出，让插件的 5 分钟自愈把它拉起来
process.on('uncaughtException', (error) => {
  recordEvent('uncaught-exception', { message: String(error?.message ?? error), stack: String(error?.stack ?? '').slice(0, 1200) });
  try { cleanup(); } catch {}
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  recordEvent('unhandled-rejection', { message: String((reason && reason.message) || reason), stack: String((reason && reason.stack) || '').slice(0, 1200) });
});

