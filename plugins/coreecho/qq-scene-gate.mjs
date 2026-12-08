// qq-scene-gate — 场景 → 工具过滤的 A 影子版（执行期守卫）。
//
// 设计：docs/handoffs/2026-12-04-full-package.md §4.5。DSH tools service 没有「按会话取
// 工具清单」的入口，所以走 `tools.guard`：每次调用拿 `execution.agent.id` → 查桥接
// /api/sessions 得 QQ 会话 key → resolveInfoFlow 判场景 → sceneToolPolicy 判类别。
//
// 两档：
//   enabled=false          不装守卫，零开销（缺省）。
//   enabled=true shadow=true   只记样本（state/scene-gate-shadow.jsonl），不拦。
//   enabled=true shadow=false  真拦：返回 denial，模型会收到「场景不允许」的错误。
//
// 为什么挂在 preset（而不是 bundle 级）：guard 的作用域是「调用者的 agent scope」，
// 挂在 bundle 级会把 QQ 的场景规则套到所有 agent（包括开发会话）身上。两个 QQ preset
// 各引一行，作用域天然就是那一个 QQ 会话。
//
// 会话归属靠桥接的 /api/sessions（`{ sessions: [{ key, sessionId, owner }] }`）；
// 查不到就放行（fail-open）——影子期的目标是拿数据，不是制造误拦。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { decideSceneTool, normalizeSceneGateConfig, shadowSample } from '../../src/scene-tool-gate.js?rev=20261208-v10';

export const name = 'qq-scene-gate';

export const inject = ['tools'];

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const STATE_DIR = path.join(DSH_HOME, 'coreecho');
const CONFIG_FILE = path.join(STATE_DIR, 'config.json');
const SAMPLE_FILE = path.join(STATE_DIR, 'scene-gate-shadow.jsonl');
const SESSION_TTL_MS = 20_000;
const LOG_THROTTLE_MS = 10 * 60_000;

// 仓库根：<repo>/plugins/coreecho/qq-scene-gate.mjs → 上两级。
// 桥接的令牌真相在 <repo>/config.json 的 consoleToken（没有才落 <repo>/state/console-token），
// 而 ~/.dsh/coreecho/ 下没有这个文件——只认 STATE_DIR 会 401，然后静默降级成「全部放行」。
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function consoleBase(cfg) {
  const explicit = String(process.env.COREECHO_CONSOLE_BASE ?? '').trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const configured = String(cfg?.bridge?.consoleBase ?? '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  const port = Number(cfg?.bridge?.consolePort ?? cfg?.consolePort ?? 3100) || 3100;
  return `http://127.0.0.1:${port}`;
}

// 控制台令牌查找顺序（第一处命中即返回）：
//   1. 环境变量 COREECHO_CONSOLE_TOKEN（临时排障用，不进配置文件）
//   2. 统一配置的 consoleToken
//   3. <repo>/config.json 的 consoleToken —— 桥接真正读的那份（本文件就在仓库里）
//   4. <repo>/state/console-token —— 桥接首次自动生成时落的文件
//   5. ~/.dsh/coreecho/console-token —— 旧路径，保留兼容
function consoleToken(cfg) {
  const fromEnv = String(process.env.COREECHO_CONSOLE_TOKEN ?? '').trim();
  if (fromEnv) return fromEnv;
  const configured = String(cfg?.consoleToken ?? '').trim();
  if (configured) return configured;
  const files = [
    path.join(REPO_ROOT, 'config.json'),
    path.join(REPO_ROOT, 'state', 'console-token'),
    path.join(STATE_DIR, 'console-token'),
  ];
  for (const file of files) {
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (!raw) continue;
      if (file.endsWith('.json')) {
        const token = String(JSON.parse(raw)?.consoleToken ?? '').trim();
        if (token) return token;
        continue;
      }
      return raw;
    } catch {
      // 下一个候选。
    }
  }
  return '';
}

/**
 * 从统一配置里取场景闸配置。统一配置在 socialV2.tools 下；老位置 tools 也认。
 * 抽成独立函数是为了能被测试钉住——读错层级时闸门会静默变回「关」，
 * 线上表现为「采样文件一直是旧的」，极难发现（2026-12-07 实际踩过）。
 */
export function pickSceneGateConfig(file) {
  return normalizeSceneGateConfig(file?.socialV2?.tools?.sceneGate ?? file?.tools?.sceneGate);
}

export function apply(ctx) {
  // 影子/真拦的开关每 60 秒重读一次，改配置不用重启 DSH。
  let cached = { at: 0, cfg: null };
  function current() {
    if (Date.now() - cached.at < 60_000 && cached.cfg) return cached.cfg;
    const file = readConfig();
    cached = { at: Date.now(), cfg: { gate: pickSceneGateConfig(file), file } };
    return cached.cfg;
  }

  // sessionId → { key, owner }；桥接挂掉/超时都退化为空表（放行）。
  let sessions = { at: 0, map: new Map() };
  async function refreshSessions(file) {
    if (Date.now() - sessions.at < SESSION_TTL_MS) return sessions.map;
    sessions.at = Date.now();
    try {
      const base = consoleBase(file);
      const token = consoleToken(file);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${base}/api/sessions`, {
        headers: { accept: 'application/json', ...(token ? { 'x-console-token': token } : {}) },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      const data = await res.json().catch(() => null);
      const map = new Map();
      for (const row of Array.isArray(data?.sessions) ? data.sessions : []) {
        const id = String(row?.sessionId ?? '').trim();
        if (id) map.set(id, { key: String(row?.key ?? ''), owner: row?.owner === true });
      }
      if (map.size) sessions.map = map;
    } catch {
      // 桥接没起来就保持旧表；旧表也没有就继续放行。
    }
    return sessions.map;
  }

  const logs = new Map();
  function noteDropped(result) {
    const tag = `${result.key}|${result.tool}|${result.shadow ? 'shadow' : 'block'}`;
    const last = logs.get(tag) || 0;
    if (Date.now() - last < LOG_THROTTLE_MS) return;
    logs.set(tag, Date.now());
    console.log(
      `[scene-gate] ${result.shadow ? '影子' : '拦下'}：${result.key} 场景=${result.venue} 工具=${result.tool}（${result.category}）`,
    );
  }

  function appendSample(result) {
    try {
      const line = shadowSample(result);
      if (!line) return;
      fs.appendFileSync(SAMPLE_FILE, `${JSON.stringify(line)}\n`);
    } catch {
      // 样本写不进去不影响判定。
    }
  }

  // 桥接查表放在后台刷新，守卫本身必须是同步的（ToolGuard 的签名是同步返回
  // string | ToolGuardDenial | undefined；返回 Promise 会被当成「永远拒绝」）。
  const timer = setInterval(() => { void refreshSessions(current().file); }, SESSION_TTL_MS);
  timer.unref?.();
  void refreshSessions(current().file);
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => { clearInterval(timer); });
  }

  ctx.tools.guard((exec) => {
    const { gate } = current();
    if (gate.enabled !== true) return;
    const agentId = String(exec?.agent?.id ?? '').trim();
    if (!agentId) return;
    const hit = sessions.map.get(agentId);
    if (!hit?.key) return;
    const result = decideSceneTool({
      key: hit.key,
      name: exec?.name,
      isOwner: hit.owner === true,
      config: gate,
    });
    // 每次都落样本（放行也记）：只看「被拦的」看不到放行侧的分布，矩阵没法调。
    appendSample(result);
    if (result.allowed !== false) return;
    noteDropped(result);
    if (result.shadow === true) return;
    return {
      reason: `场景「${result.venue || '未知'}」不允许 ${result.category} 类工具「${result.tool}」，已拒绝`,
      info: { name: result.tool, code: 'SCENE_TOOL_DENIED' },
    };
  });
}
