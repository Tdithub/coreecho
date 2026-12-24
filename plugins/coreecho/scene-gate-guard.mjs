// scene-gate-guard — 场景 → 工具守卫的**唯一实现**（工厂）。各通道各挂一次，共用同一份判据。
//
// 为什么是工厂（2026-12-10 用户裁定）：此前只有一个 `qq-scene-gate.mjs`，名字里就写着
// 「只有 QQ」。采样 818 条里 816 条来自 QQ 会话，而 B站/搜索的主场地是只读调度子 agent
// （`coreecho-dispatch`），那里**根本没挂守卫**——于是「样本没异常」被误读成「不需要拦」。
// 判据（`src/scene-tool-gate.js`）本来就是 core 纯函数，错的只是「挂在哪」被写死在插件名里。
//
// 现在的形态：判据留在 core；这里只做「拿场地 → 判 → 采样/拦」三段，场地来源由挂载方声明：
//   · `venue: ''`（缺省）   → 按桥接 `/api/sessions` 把 agentId 反查成 QQ 会话 key（原 QQ 行为）
//   · `venue: 'dispatch'`  → 声明式场地，没有会话 key 也照判照采样（只读子 agent 用这条）
//
// 三档开关（与旧版一致，配置热读 60s）：
//   enabled=false             不挂守卫，零开销（缺省）
//   enabled=true shadow=true  只落样本（state/scene-gate-shadow.jsonl），不拦
//   enabled=true shadow=false 真拦：返回 denial，模型会收到「场景不允许」的错误
//
// 为什么挂在 preset（而不是 bundle 级）：guard 的作用域是「调用者的 agent scope」，
// 挂在 bundle 级会把某个通道的规则套到所有 agent（包括开发会话）身上。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { decideSceneTool, normalizeSceneGateConfig, shadowSample } from '../../src/scene-tool-gate.js?rev=20261224-v51-correction-note-retry';

export const SCENE_GATE_GUARD_VERSION = 1;

const DSH_HOME_OF = () => process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
// 路径**延迟到调用时**算：模块级 sys 常量会把 DSH_HOME 冻在 import 那一刻，
// 测试里换临时 home 就查不到配置（表现为「闸门静默变关」）。别改回常量。
const stateDirOf = (override) => String(override ?? '').trim() || path.join(DSH_HOME_OF(), 'coreecho');
const configFileOf = (override) => path.join(stateDirOf(override), 'config.json');
const sampleFileOf = (override, stateDirOverride) => String(override ?? '').trim() || path.join(stateDirOf(stateDirOverride), 'scene-gate-shadow.jsonl');
const SESSION_TTL_MS = 20_000;
const LOG_THROTTLE_MS = 10 * 60_000;

// 仓库根：<repo>/plugins/coreecho/scene-gate-guard.mjs → 上两级。
// 桥接的令牌真相在 <repo>/config.json 的 consoleToken（没有才落 <repo>/state/console-token），
// 而 ~/.dsh/coreecho/ 下没有这个文件——只认 STATE_DIR 会 401，然后静默降级成「全部放行」。
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFileOf(), 'utf8'));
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
    path.join(stateDirOf(), 'console-token'),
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

// 拒绝理由里带上判据/规则的原文：只说「不允许」时，模型和日志都不知道为什么偏偏这条被拦。
function extraNote(result) {
  const why = String(result?.reason ?? '').trim();
  return why ? `（${why}）` : '';
}

/**
 * 造一个场景守卫插件。
 * @param {{name?:string, venue?:string, channel?:string, sampleFile?:string, stateDir?:string}} [options]
 *   venue/channel：声明式场地（不给 = 按会话归属反查）；sampleFile：想分开采样时指定。
 * @returns {{name:string, inject:string[], apply:Function}}
 */
export function makeSceneGatePlugin({ name = 'scene-gate', venue = '', channel = '', sampleFile = '', stateDir = '' } = {}) {
  const declaredVenue = String(venue ?? '').trim();
  const declaredChannel = String(channel ?? '').trim();
  const samplePathOf = () => sampleFileOf(sampleFile, stateDir);
  const tag = declaredVenue ? `scene-gate:${declaredVenue}` : 'scene-gate';

  function apply(ctx) {
    // 影子/真拦的开关每 60 秒重读一次，改配置不用重启 DSH。
    let cached = { at: 0, cfg: null };
    function current() {
      if (Date.now() - cached.at < 60_000 && cached.cfg) return cached.cfg;
      const file = readConfig();
      cached = { at: Date.now(), cfg: { gate: pickSceneGateConfig(file), file } };
      return cached.cfg;
    }

    // sessionId → { key, owner }；桥接挂掉/超时都退化为空表（放行）。
    // 声明了 venue 的通道不需要查表，直接跳过（省一次网络往返）。
    let sessions = { at: 0, map: new Map() };
    async function refreshSessions(file) {
      if (declaredVenue) return sessions.map;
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
      const logTag = `${result.key}|${result.tool}|${result.shadow ? 'shadow' : 'block'}`;
      const last = logs.get(logTag) || 0;
      if (Date.now() - last < LOG_THROTTLE_MS) return;
      logs.set(logTag, Date.now());
      console.log(
        `[${tag}] ${result.shadow ? '影子' : '拦下'}：${result.key || result.venue} 场景=${result.venue} 工具=${result.tool}（${result.category}）`,
      );
    }

    function appendSample(result) {
      try {
        const line = shadowSample(result);
        if (!line) return;
        fs.appendFileSync(samplePathOf(), `${JSON.stringify(line)}\n`);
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
      // 声明式场地：不看会话归属；否则必须能反查到会话 key，查不到就放行。
      let key = '';
      let owner = false;
      if (!declaredVenue) {
        if (!agentId) return;
        const hit = sessions.map.get(agentId);
        if (!hit?.key) return;
        key = hit.key;
        owner = hit.owner === true;
      }
      const result = decideSceneTool({
        key,
        name: exec?.name,
        isOwner: owner,
        config: gate,
        venue: declaredVenue,
        channel: declaredChannel,
      });
      // 每次都落样本（放行也记）：只看「被拦的」看不到放行侧的分布，矩阵没法调。
      appendSample(result);
      if (result.allowed !== false) return;
      noteDropped(result);
      if (result.shadow === true) return;
      return {
        reason: `场景「${result.venue || '未知'}」不允许 ${result.category} 类工具「${result.tool}」，已拒绝${extraNote(result)}`,
        info: { name: result.tool, code: 'SCENE_TOOL_DENIED' },
      };
    });
  }

  return { name, inject: ['tools'], apply };
}
