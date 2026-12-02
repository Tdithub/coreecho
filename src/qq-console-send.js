// QQ 安全发送门面：只走 bridge 正式 /api/send/*，不启动或导入 bridge。
// 会话令牌必须由可信调用方按目标提供；不从环境或磁盘猜测会话授权。
import fs from 'node:fs';
import path from 'node:path';

export const QQ_CONSOLE_VERSION = 2;
export const QQ_KEY_RE = /^(group|private):[0-9]+$/;
export const DEFAULT_CONSOLE_PORT = 3100;
export const DEFAULT_CONSOLE_HOST = '127.0.0.1';
export const DEFAULT_TIMEOUT_MS = 20_000;
export const SEND_ENDPOINT = Object.freeze({ group: '/api/send/group', private: '/api/send/private' });
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function isValidQqKey(key) {
  if (typeof key !== 'string') return false;
  const match = QQ_KEY_RE.exec(key.trim());
  if (!match) return false;
  const id = Number(key.trim().split(':')[1]);
  return Number.isSafeInteger(id) && id > 0;
}

export function resolveConsoleToken({ root = '', token = '', env = process.env } = {}) {
  if (String(token ?? '').trim()) return { token: String(token).trim(), source: 'opts' };
  if (String(env.COREECHO_CONSOLE_TOKEN ?? '').trim()) return { token: String(env.COREECHO_CONSOLE_TOKEN).trim(), source: 'env:COREECHO_CONSOLE_TOKEN' };
  if (!root) return { token: '', source: '' };
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
    if (String(cfg?.consoleToken ?? '').trim()) return { token: String(cfg.consoleToken).trim(), source: 'config.json' };
  } catch { /* try state */ }
  try {
    const value = fs.readFileSync(path.join(root, 'state', 'console-token'), 'utf8').trim();
    if (value) return { token: value, source: 'state/console-token' };
  } catch { /* missing */ }
  return { token: '', source: '' };
}

export function resolveConsoleBase({ base = '', port = 0, env = process.env } = {}) {
  return String(base || env.COREECHO_BRIDGE_URL || `http://${DEFAULT_CONSOLE_HOST}:${port || env.COREECHO_CONSOLE_PORT || DEFAULT_CONSOLE_PORT}`).trim().replace(/\/+$/, '');
}

function safeBase(base) {
  try {
    // Reject credentials, paths, query and fragments before any request or diagnostic.
    const url = new URL(base);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return '';
    return url.origin;
  } catch { return ''; }
}

export function createQqConsoleSend({ root = '', base = '', port = 0, token = '', timeoutMs = DEFAULT_TIMEOUT_MS, log = () => {}, env = process.env, fetchImpl = null, getSessionToken = null } = {}) {
  const resolvedBase = safeBase(resolveConsoleBase({ base, port, env }));
  const resolved = resolveConsoleToken({ root, token, env });
  const fail = (code, error, hint) => ({ ok: false, code, error, hint });
  return {
    version: QQ_CONSOLE_VERSION,
    describe() { return { base: resolvedBase || '(无效)', hasToken: Boolean(resolved.token), tokenSource: resolved.source, hasSessionProvider: typeof getSessionToken === 'function' }; },
    async send(key, text) {
      const target = typeof key === 'string' ? key.trim() : '';
      if (!isValidQqKey(target)) return fail('qq.target-invalid', '会话目标不合法', '请使用有效的 group:<数字> 或 private:<数字>');
      if (typeof text !== 'string' || !text.trim()) return fail('qq.text-empty', '要发的话是空的', '请提供非空文本');
      if (!resolvedBase) return fail('qq.console-base-invalid', '控制台地址不安全', '只允许无凭据、路径和参数的 http://127.0.0.1 地址');
      if (!resolved.token) return fail('qq.console-token-missing', '缺少控制台令牌', '配置控制台令牌后重试');
      if (!TOKEN_RE.test(resolved.token)) return fail('qq.console-token-invalid', '控制台令牌格式无效', '检查控制台令牌配置');
      if (typeof getSessionToken !== 'function') return fail('qq.session-token-missing', '缺少目标会话授权', '由可信会话调用方提供该目标的有效会话令牌');
      let sessionToken;
      try { sessionToken = await getSessionToken(target); } catch { return fail('qq.session-token-unavailable', '无法取得会话授权', '检查当前会话授权来源'); }
      if (typeof sessionToken !== 'string' || !sessionToken.trim() || /[\r\n]/.test(sessionToken)) return fail('qq.session-token-missing', '缺少目标会话授权', '由可信会话调用方提供该目标的有效会话令牌');
      sessionToken = sessionToken.trim();
      const fetcher = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
      if (typeof fetcher !== 'function') return fail('qq.console-unavailable', '当前运行环境没有 fetch', '请使用受支持的 Node.js');
      const [kind, id] = target.split(':');
      const body = { [kind === 'group' ? 'groupId' : 'userId']: id, message: text.trim(), token: sessionToken };
      let res;
      try {
        res = await fetcher(`${resolvedBase}${SEND_ENDPOINT[kind]}`, {
          method: 'POST', redirect: 'error',
          headers: { 'content-type': 'application/json', 'x-console-token': resolved.token, 'x-agent-call': '1', 'x-agent-token': sessionToken },
          body: JSON.stringify(body), signal: AbortSignal.timeout(Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_TIMEOUT_MS),
        });
      } catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        return fail(timedOut ? 'qq.console-timeout' : 'qq.bridge-down', timedOut ? '请求桥接超时，发送结果未知' : '无法连接桥接或请求被拒，发送结果未知', '请检查桥接状态；确认结果前不要盲目重试');
      }
      if (res.status >= 300 && res.status < 400) return fail('qq.redirect-refused', '桥接返回重定向，已拒绝', '检查控制台地址');
      if (res.status === 401) return fail('qq.console-unauthorized', '控制台授权失败', '检查控制台令牌');
      let payload;
      try { payload = JSON.parse(await res.text()); } catch { return fail('qq.console-bad-response', '桥接响应无效，发送结果未知', '检查桥接状态；确认结果前不要盲目重试'); }
      // Never echo bridge errors or exception text: they can contain either token.
      if (!res.ok || payload?.ok !== true || payload?.sent !== 1 || payload?.failed !== 0) {
        return fail(res.status === 429 ? 'qq.rate-limited' : 'qq.send-refused', `桥接未确认发送（HTTP ${Number(res.status) || 0}）`, '检查会话授权、模式、白名单和限流状态；确认结果前不要盲目重试');
      }
      try { log('[qq-console] 桥接确认发送一条'); } catch { /* logging must not change send outcome */ }
      return { ok: true, sent: true, target };
    },
  };
}
