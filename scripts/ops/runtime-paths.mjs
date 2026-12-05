// 运行时路径的唯一出口（2026-12-05 补）。
// 背景：`surfcore` → `coreecho` 改名 / 搬家后，十几个定时脚本各自写死了
//   `~/surfcore/config.json`、`~/surfcore/state/...`、`C:/Users/Muxi/surfcore/state`，
//   结果每天静默失败（diary-nudge 连续多天 401、denied-watch 直接 ENOENT、attend-shadow 没数据）。
// 这里把「仓库在哪 / 运行时数据在哪 / 令牌从哪取」收成一处，谁再要路径就 import 这里，别再写死。
//
// 约定：
//   仓库（代码 + state/ + config.json）  = COREECHO_REPO || ~/coreecho
//   运行时数据（characters/、logs/、插件配置） = ~/.dsh/coreecho（旧名 ~/.dsh/surfcore，是同一个 junction）
//   桥接令牌 = COREECHO_CONSOLE_TOKEN || <repo>/config.json#consoleToken || <repo>/state/console-token
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir();

const firstExisting = (candidates) => candidates.find((p) => {
  try { return !!p && fs.existsSync(p); } catch { return false; }
}) ?? null;

/**
 * 环境变量一旦显式给了就照用（哪怕是还不存在的目录——调用方要能看到自己的错），
 * 没给才去默认候选里挑第一个存在的。静默回退会让人以为「明明设了却没生效」。
 */
function envOrExisting(envName, defaults, fallback) {
  const env = String(process.env[envName] || '').trim();
  if (env) return path.resolve(env);
  return firstExisting(defaults) ?? fallback;
}

/** 仓库根：优先环境变量，其次 ~/coreecho，最后退回旧的 ~/surfcore。 */
export function repoRoot() {
  return envOrExisting('COREECHO_REPO', [
    path.join(HOME, 'coreecho'),
    path.join(HOME, 'surfcore'),
  ], path.join(HOME, 'coreecho'));
}

/** 运行时数据目录（插件就是往这里写 characters/、logs/、config.json）。 */
export function runtimeHome() {
  return envOrExisting('COREECHO_RUNTIME', [
    path.join(HOME, '.dsh', 'coreecho'),
    path.join(HOME, '.dsh', 'surfcore'),
  ], path.join(HOME, '.dsh', 'coreecho'));
}

/** 桥接配置：仓库根的 config.json（consoleToken / consolePort 都在这里），没有就退回运行时目录那份。 */
export function configPath() {
  return firstExisting([
    path.join(repoRoot(), 'config.json'),
    path.join(runtimeHome(), 'config.json'),
  ]) ?? path.join(repoRoot(), 'config.json');
}

export function readConfig() {
  const file = configPath();
  if (!file) return { file: null, config: null };
  try {
    return { file, config: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { file, config: null, error: err?.message || String(err) };
  }
}

/** 控制台令牌：五级候选，找不到返回 null（调用方要把它变成可见失败）。 */
export function consoleToken() {
  const env = String(process.env.COREECHO_CONSOLE_TOKEN || '').trim();
  if (env) return env;
  const { config } = readConfig();
  const fromCfg = String(config?.consoleToken || '').trim();
  if (fromCfg) return fromCfg;
  const file = firstExisting([
    path.join(repoRoot(), 'state', 'console-token'),
    path.join(runtimeHome(), 'console-token'),
  ]);
  if (file) {
    const txt = fs.readFileSync(file, 'utf8').trim();
    if (txt) return txt;
  }
  return null;
}

export function consolePort() {
  const { config } = readConfig();
  return Number(config?.consolePort) || 3100;
}
