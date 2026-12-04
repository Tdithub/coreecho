// DSH 升级后的健康检查（2026-11-01 用户反馈：升级 rc.5 后 QQ 会话没有 qq_* 工具）。
//
// 三个独立故障面：
//   ① profile 里的 MCP 条目被摘 → 新会话也拿不到 qq_* 工具（要重跑 setup-dsh.mjs + 重启 DSH）；
//   ② MCP 条目还在，但 args 里指的脚本**不存在**（2026-12-04 实测：核心提取把
//      src/mcp-*.js 搬进 plugins/coreecho-plus/lib/ 后，profile 仍指旧路径）→ DSH 拉起
//      MCP 客户端直接失败，会话里 qq_* 工具集体消失，日志里一句报错都没有；
//   ③ 旧会话是在 preset 还完整时创建的 → 工具表定死，修复 profile 后旧会话仍然没有 qq_*，
//      必须重建会话。
//
// 这里只做纯判断，读写/DSH 调用由 bridge 做。
import fs from 'node:fs';
import path from 'node:path';

export const REQUIRED_MCP_IDS = Object.freeze(['mcp-snowluma', 'mcp-snowluma-host', 'mcp-web-search-safe', 'mcp-cua']);

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 解析 YAML 里一个标量（单/双引号或裸值）。 */
export function yamlScalar(raw) {
  const text = String(raw ?? '').trim();
  if (text.startsWith("'")) {
    const end = text.lastIndexOf("'");
    return end > 0 ? text.slice(1, end).replace(/''/g, "'") : text.slice(1);
  }
  if (text.startsWith('"')) {
    const end = text.lastIndexOf('"');
    return end > 0 ? text.slice(1, end).replace(/\\(["\\])/g, '$1') : text.slice(1);
  }
  return text.replace(/\s+#.*$/, '').trim();
}

/**
 * 取 profile 文本里每个 MCP 条目的启动脚本（args 的第一项）。
 * 解析失败/没有 args 的条目直接跳过——宁可少报，不要误报。
 */
export function mcpScriptPaths(text, { ids = REQUIRED_MCP_IDS } = {}) {
  const lines = String(text ?? '').split(/\r?\n/);
  const out = [];
  for (const id of ids) {
    const idRe = new RegExp(`^\\s*-?\\s*(?:id:\\s*)?${escapeRe(id)}\\b`);
    const at = lines.findIndex((line) => idRe.test(line));
    if (at < 0) continue;
    let script = '';
    for (let i = at + 1; i < Math.min(lines.length, at + 16); i += 1) {
      if (/^\s*-\s+id:/.test(lines[i]) && i > at + 1) break; // 下一个条目
      if (!/^\s*args:\s*$/.test(lines[i])) continue;
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j += 1) {
        const m = /^\s*-\s+(.+)$/.exec(lines[j]);
        if (m) { script = yamlScalar(m[1]); break; }
        if (/^\s*[A-Za-z_]+:/.test(lines[j])) break; // args 结束
      }
      break;
    }
    out.push({ id, script });
  }
  return out;
}

/** 扫 ~/.dsh/profiles/<name>/cordis.patch.yml，找缺条目或缺脚本的 profile。 */
export function checkProfileMcp(home, { ids = REQUIRED_MCP_IDS } = {}) {
  const root = path.join(String(home || ''), '.dsh', 'profiles');
  const profiles = [];
  let names = [];
  try { names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  for (const name of names) {
    const file = path.join(root, name, 'cordis.patch.yml');
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const brokenScripts = mcpScriptPaths(text, { ids })
      .filter((s) => s.script && path.isAbsolute(s.script) && !fs.existsSync(s.script));
    profiles.push({
      name,
      file,
      missing: ids.filter((id) => !new RegExp(`(^|\\n)\\s*-?\\s*(?:id:\\s*)?${escapeRe(id)}\\b`).test(text)),
      brokenScripts,
      hasCoreecho: /\bcoreecho\b/.test(text),
    });
  }
  const healthy = profiles.filter((p) => p.missing.length === 0 && p.brokenScripts.length === 0);
  return {
    ok: healthy.length > 0,
    checked: profiles.length,
    healthy: healthy.map((p) => p.name),
    broken: profiles
      .filter((p) => p.missing.length > 0 || p.brokenScripts.length > 0)
      .map((p) => ({ profile: p.name, missing: p.missing, brokenScripts: p.brokenScripts, file: p.file })),
    brokenScripts: profiles.flatMap((p) => p.brokenScripts.map((s) => ({ profile: p.name, id: s.id, script: s.script }))),
  };
}

/**
 * 会话的 preset 是否与当前配置不一致。
 * 只在「实际值存在且与期望不同」时判为不一致；实际值缺失（旧会话没记录 preset）只告警不动，
 * 避免把一批老会话全删掉。
 */
export function presetMismatch(expected, actual) {
  const want = String(expected ?? '').trim();
  const got = String(actual ?? '').trim();
  if (!want || !got) return false;
  return want !== got;
}

/**
 * 带退避的重试（2026-12-04：DSH 刚就绪时 sessions.list 会偶发 15s 超时，
 * 04:37 / 12:08 各一次，导致「会话 preset 审计」静默跳过）。
 *
 * 只做「重试 + 退避」，不碰 DSH：调用方把一次尝试包成 fn，这里只管次数、
 * 间隔和放弃。delays[i] 是第 i 次失败后等多久再试（毫秒），下标缺省用最后一个。
 * onRetry(error, attempt, delayMs) 用来记日志。
 */
export async function retryWithBackoff(fn, { attempts = 3, delays = [0, 3000, 8000], onRetry = null, sleep = null } = {}) {
  const total = Math.max(1, Math.trunc(Number(attempts) || 1));
  const wait = typeof sleep === 'function' ? sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let lastError = null;
  for (let attempt = 1; attempt <= total; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= total) break;
      const delay = Number(delays[Math.min(attempt, delays.length - 1)] ?? 0);
      try { onRetry?.(error, attempt, delay); } catch {}
      if (delay > 0) { try { await wait(delay); } catch {} }
    }
  }
  throw lastError ?? new Error('retryWithBackoff: 没有尝试');
}
