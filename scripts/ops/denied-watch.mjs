// [ops] 被关掉/被拦的工具 → 主动告诉主人（每个工具每天最多一次，不刷屏）
// 用法：node denied-watch.mjs [--dry] [--test]
//
// 2026-12-05 修：原来把 CFG/STATE_DIR 写死成 ~/surfcore/**，搬家后 config.json 读不到，
// 第 13 行直接 ENOENT，任务每天静默失败。现在路径统一走 scripts/ops/runtime-paths.mjs，
// 读不到配置/令牌就明确 [fail] + [hint] 并 exit 2，不再假装"没被挡的工具，静默"。
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, runtimeHome, readConfig, consoleToken, consolePort } from './runtime-paths.mjs';

const REPO = repoRoot();
const STATE_DIR = path.join(REPO, 'state');
const EVENTS = path.join(STATE_DIR, 'events.jsonl');
const SEEN = path.join(STATE_DIR, 'denied-notified.json');
const LOG = path.join(runtimeHome(), 'logs', 'denied-watch.log');

const DRY = process.argv.includes('--dry');
const TEST = process.argv.includes('--test');

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `${line}\n`);
  } catch { /* 日志写不进去不该带走进程 */ }
}

const { file: cfgFile, config: cfg, error: cfgError } = readConfig();
if (!cfg) {
  log(`[fail] 读不到桥接配置 config.json${cfgError ? `（${cfgError}）` : ''}`);
  log(`[hint] 期望在 ${path.join(REPO, 'config.json')}；可用 COREECHO_REPO 指向仓库根，或先确认桥接已生成配置`);
  process.exit(2);
}

const TOKEN = consoleToken();
if (!TOKEN && !DRY) {
  log('[fail] 没有控制台令牌，私聊通知会 401');
  log(`[hint] 在 ${cfgFile} 里配 consoleToken，或设 COREECHO_CONSOLE_TOKEN 环境变量`);
  process.exit(2);
}

const PORT = consolePort();
const today = new Date().toISOString().slice(0, 10);

function readSeen() {
  try { return JSON.parse(fs.readFileSync(SEEN, 'utf8')); } catch { return {}; }
}

// 从事件账本里捞「工具未启用：xxx」/「当前模式不允许」等被挡记录
function collectDenied() {
  const hits = new Map();
  let text = '';
  try { text = fs.readFileSync(EVENTS, 'utf8'); } catch { return hits; }
  const lines = text.split('\n').filter(Boolean).slice(-5000);
  for (const l of lines) {
    let rec;
    try { rec = JSON.parse(l); } catch { continue; }
    if (rec.evt !== 'error' && rec.evt !== 'guard') continue;
    const m = /工具未启用[：:]\s*([A-Za-z0-9_]+)/.exec(rec.msg || '');
    if (m) { hits.set(m[1], rec.clock || ''); continue; }
    if (/当前模式不允许|不在允许列表/.test(rec.msg || '')) hits.set('(会话不在白名单)', rec.clock || '');
  }
  return hits;
}

async function notify(title, message) {
  if (DRY) { log(`[dry] 会私聊主人：${title} / ${message}`); return; }
  const res = await fetch(`http://127.0.0.1:${PORT}/api/notify/owner`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-console-token': TOKEN },
    body: JSON.stringify({ title, message }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.ok === false) {
    const err = new Error(body?.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  log(`已私聊主人：${title}（messageId=${body?.messageId ?? '?'}）`);
}

async function main() {
  if (TEST) {
    await notify('小鲸鱼 · 工具提醒通道', '这条是自检：以后她要是撞上「工具被关着」，我会在这里告诉你一次（每个工具每天最多一次）。');
    return;
  }
  const seen = readSeen();
  const hits = collectDenied();
  const fresh = [];
  for (const [tool, clock] of hits) {
    if (seen[tool] === today) continue;
    fresh.push(`${tool}${clock ? `（最后 ${clock}）` : ''}`);
    seen[tool] = today;
  }
  if (!fresh.length) { log(`没有被挡的工具，静默（事件 ${fs.existsSync(EVENTS) ? '已读' : '缺失：' + EVENTS}）`); return; }
  await notify('小鲸鱼 · 有工具被关着', `她今天有这些能力被挡住了：\n${fresh.join('\n')}\n\n如果确实要用，去「设置 → SurfCore → 工具」里打开；不打开也没关系，她会用别的办法。`);
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(SEEN, JSON.stringify(seen, null, 2), 'utf8');
}

main().catch((e) => {
  log(`失败：${e?.message || e}${e?.status ? `（HTTP ${e.status}）` : ''}`);
  log('[hint] 401 = 令牌不对；ECONNREFUSED = 桥接没起（先在控制台确认 3100 在听）');
  process.exitCode = 1;
});
