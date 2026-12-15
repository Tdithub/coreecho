// 找到「当前正在运行的那只 DSH」的 Web 地址。
//
// 为什么需要独立模块：DSH 桌面端每次启动会挑一个空闲回环端口（实测 28918 → 15016 →
// 41742 → 42212），而桥接铸造的会话 Cookie 把 host:port 绑进签名载荷，端口错只会 401。
// 正常路径有两条：DSH 拉起桥接时带 `DSH_WEB_URL`，或 `start-with-dsh-port.bat` 先跑
// `scripts/sync-dsh-port.mjs`。但直接 `npm start` / `node src/bridge.js` 时两条都没走，
// config.json 里的旧端口会让桥接一直 401/超时——表现却是「QQ 有消息、DSH 没反应」，
// 极难自查。所以这里把探测抽成共用逻辑：脚本用它写回配置，桥接启动时用它兜底。
//
// 平台：Windows 走 netstat + tasklist；其他平台只做 HTTP 探活（不枚举进程）。
import { execSync } from 'node:child_process';

/** 列出「某个进程在 127.0.0.1 上监听的端口」。 */
export function listeningLoopbackPorts() {
  let out = '';
  try {
    out = execSync('netstat -ano -p TCP', { encoding: 'utf8', windowsHide: true });
  } catch {
    return [];
  }
  const rows = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.includes('LISTENING')) continue;
    const cols = line.trim().split(/\s+/);
    const local = cols[1] ?? '';
    const pid = cols[4] ?? '';
    if (!/^127\.0\.0\.1:\d+$/.test(local)) continue;
    rows.push({ port: Number(local.split(':').pop()), pid });
  }
  return rows;
}

function processNames() {
  const map = new Map();
  try {
    const out = execSync('tasklist /fo csv /nh', { encoding: 'utf8', windowsHide: true });
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^"([^"]+)","(\d+)"/);
      if (m) map.set(m[2], m[1]);
    }
  } catch { /* 拿不到进程名就只按端口探测 */ }
  return map;
}

/** DSH 的 Web 服务对未鉴权请求返回 401（有时 200），并带自己的响应头。 */
export async function looksLikeDsh(port, timeoutMs = 1500) {
  return probeDshBaseUrl(`http://127.0.0.1:${port}`, timeoutMs);
}

/**
 * 枚举本机正在监听的 DSH，返回 `http://127.0.0.1:<port>`；找不到返回 null。
 *
 * [localpatch:dsh-api-port-split] 2026-12-13：DSH NEXT 起，**同一个进程**会听两个回环端口——
 * 一个是 Web GUI（`DSH_WEB_URL`，未带凭据的 `/api/*` 回 403），另一个才是 API 代理
 * （`/api/status` 回 401，`remote.mux` 在这里）。旧版两者同端口，所以「拿 DSH_WEB_URL
 * 直接当 baseUrl」曾经是对的；新版照做会让桥接每一跳都 403，表现为「QQ 有消息、
 * DSH 毫无反应」，且日志里只会看到事件流连上又空结束。
 *
 * 于是 discovery 接受一个 `webUrl` 提示：先由它定位到**拥有该端口的进程**，
 * 只在这个进程自己的监听端口里挑 API（排除 web 端口本身）。同机多只 DSH 时
 * 这样不会挑到别人家的 API。
 */
export async function discoverDshTarget({ webUrl = '' } = {}) {
  if (process.platform !== 'win32') return { baseUrl: null, kind: 'unknown', webPort: 0 };
  const rows = listeningLoopbackPorts();
  const webPort = (() => {
    try {
      const u = new URL(String(webUrl ?? '').trim());
      return Number(u.port) || 0;
    } catch {
      return 0;
    }
  })();
  const pidOf = (port) => rows.find((r) => r.port === port)?.pid ?? '';
  const samePid = webPort ? pidOf(webPort) : '';
  const unique = (ports) => ports.filter((p, i, all) => all.indexOf(p) === i);

  // ⓪ 新版桌面端：Web GUI 端口本身就是 API 端口，只是「普通浏览器访问」被关掉时会回 403。
  // 这种情况下正确做法不是去别的端口找，而是把 web 端口判出来、把开关问题报给人。
  if (webPort) {
    const verdict = await classifyDshBaseUrl(`http://127.0.0.1:${webPort}`);
    if (verdict.kind === 'dsh') return { baseUrl: `http://127.0.0.1:${webPort}`, kind: 'dsh', webPort };
    if (verdict.kind === 'browser-disabled') {
      return { baseUrl: `http://127.0.0.1:${webPort}`, kind: 'browser-disabled', webPort };
    }
  }
  // ① 最精确：与 Web GUI 同一个进程的那些端口（不含 Web 端口自己）。
  let browserDisabled = null;
  const noteDisabled = (port) => { browserDisabled ??= `http://127.0.0.1:${port}`; };
  if (samePid) {
    const siblings = unique(rows.filter((r) => r.pid === samePid && r.port !== webPort).map((r) => r.port));
    for (const port of siblings) {
      const verdict = await classifyDshBaseUrl(`http://127.0.0.1:${port}`);
      if (verdict.kind === 'dsh') return { baseUrl: `http://127.0.0.1:${port}`, kind: 'dsh', webPort };
      if (verdict.kind === 'browser-disabled') noteDisabled(port);
    }
  }
  // ② 退回到「按进程名找」的老口径。
  const names = processNames();
  const candidates = unique(
    rows
      .filter(({ pid }) => /harness|dsh/i.test(names.get(pid) ?? ''))
      .map(({ port }) => port)
      .filter((port) => port !== webPort),
  );
  for (const port of candidates) {
    const verdict = await classifyDshBaseUrl(`http://127.0.0.1:${port}`);
    if (verdict.kind === 'dsh') return { baseUrl: `http://127.0.0.1:${port}`, kind: 'dsh', webPort };
    if (verdict.kind === 'browser-disabled') noteDisabled(port);
  }
  if (browserDisabled) return { baseUrl: browserDisabled, kind: 'browser-disabled', webPort };
  return { baseUrl: null, kind: 'not-found', webPort };
}

/** 兼容旧调用：只要地址，不要诊断细节。 */
export async function discoverDshBaseUrl(options = {}) {
  const target = await discoverDshTarget(options);
  return target.baseUrl;
}

/**
 * 这个地址上是否有一个活着的 DSH。
 *
 * 401 = 教科书式的「DSH 在，但要鉴权」；200 只有 Server 头或 /api/status
 * 的 JSON 形状像 DSH 时才认——否则回环上任何一个别的 Web 服务（开发服务器、
 * 别的控制台）都会被当成 DSH，桥接就会把消息投给错误的目标。
 */
export async function classifyDshBaseUrl(baseUrl, timeoutMs = 2000) {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!base) return { kind: 'down', status: 0 };
  let status = 0;
  let text = '';
  let server = '';
  try {
    const res = await fetch(`${base}/api/status`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
    status = res.status;
    server = String(res.headers.get('server') ?? '');
    text = (await res.text().catch(() => '')).trim();
  } catch {
    return { kind: 'down', status: 0 };
  }
  // DSH 桌面端（DSH NEXT 起）把「普通浏览器」挡在门外：未带 Electron renderer 头的请求
  // 一律 403 + "Browser access is disabled"。这不是「没有 DSH」，而是「DSH 在，但开关关着」，
  // 必须单独识别，否则会一路退到别的端口上去，最后 401 到天荒地老。
  if (status === 403 && /browser access is disabled/i.test(text)) {
    return { kind: 'browser-disabled', status };
  }
  if (status === 200) {
    try {
      const body = JSON.parse(text);
      const looks = body && typeof body === 'object'
        && ('modelConnection' in body || 'latestEventCursor' in body || 'sessions' in body);
      if (looks) return { kind: 'dsh', status };
    } catch { /* 不是 JSON 就不是 DSH 的 /api/status */ }
    // 200 但不是那份 JSON：旧判据还认 Server: dsh。部分构建只在根路径带这个头，
    // /api/status 本身没有，所以头对不上时再探一次 `/`。
    if (/dsh/i.test(server)) return { kind: 'dsh', status };
    try {
      const root = await fetch(`${base}/`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
      const rootServer = String(root.headers.get('server') ?? '');
      await root.body?.cancel?.();
      if (root.status === 200 && /dsh/i.test(rootServer)) return { kind: 'dsh', status: root.status };
    } catch { /* 根路径探不到就按不是 DSH */ }
    return { kind: 'other', status };
  }
  if (status === 401) {
    // 回环上还有别的 401 服务：OpenAI 兼容网关（"invalid_api_key"）、LAN 网关（"LAN key"）。
    // 只要响应体是那种 OpenAI 形状的错误，就明确不是 DSH。
    if (/"type"\s*:\s*"(authentication_error|invalid_request_error)"/.test(text) || /invalid_api_key|LAN key/i.test(text)) {
      return { kind: 'other', status };
    }
    // 没有可辨识错误体的 401：老版 DSH 的教科书式「在，但要鉴权」。
    return { kind: 'dsh', status };
  }
  return { kind: 'other', status };
}

export async function probeDshBaseUrl(baseUrl, timeoutMs = 2000) {
  const verdict = await classifyDshBaseUrl(baseUrl, timeoutMs);
  return verdict.kind === 'dsh';
}

/** 只对回环地址做「端口漂移」兜底；远程 DSH 由用户显式配置，不能被本地探测覆盖。 */
export function isLoopbackBaseUrl(baseUrl) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(String(baseUrl ?? '').trim());
}
