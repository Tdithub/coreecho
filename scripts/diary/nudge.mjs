#!/usr/bin/env node
/**
 * 日记保底：每天检查她今天有没有写日记（whale-diary.md 里有没有今天的日期小节）。
 * 没写就通过桥接叫醒她一次，让她自己写一句——不代写。
 *
 * node nudge.mjs [--dry] [--force]
 *
 * 2026-12-05 修：consoleToken() 读的是写死的 C:/Users/Muxi/surfcore/config.json（搬家后不存在），
 * 于是令牌为空、桥接回 401，日志里连续多天 "叫醒结果 ok=false status=401" —— 日记保底其实早就失效。
 * 现在令牌走 scripts/ops/runtime-paths.mjs，取不到就 [fail] + exit 2，别再把 401 当成"叫过了"。
 */
import fs from 'node:fs';
import path from 'node:path';
import { consoleToken, runtimeHome } from '../ops/runtime-paths.mjs';

const SURF = runtimeHome();
const LOG = path.join(SURF, 'logs', 'diary-nudge.log');
const STATE = path.join(SURF, 'state', 'diary-nudge.json');
const KEY = process.env.DIARY_NUDGE_KEY || 'private:2021116102';
const BRIDGE = process.env.BRIDGE_URL || 'http://127.0.0.1:3100';

const dry = process.argv.includes('--dry');
const force = process.argv.includes('--force');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `${line}\n`, 'utf8');
  } catch { /* 日志失败不影响判断 */ }
}

function charDir() {
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(SURF, 'characters', 'current.json'), 'utf8'));
    if (cur && cur.dir) return String(cur.dir);
  } catch { /* 没有 current.json 就用运行时根 */ }
  return SURF;
}

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 今天她看了什么（从事件流水里捞 1-3 条，给她当引子）
function todaysWatches() {
  const file = path.join(charDir(), 'bili', 'whale-log.jsonl');
  if (!fs.existsSync(file)) return [];
  const day = today();
  const out = [];
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-400);
  for (const line of lines.reverse()) {
    try {
      const j = JSON.parse(line);
      const at = String(j.at || j.time || '');
      if (!at.startsWith(day)) continue;
      const t = j.title || j.note || j.target || '';
      if (t && !out.includes(t)) out.push(String(t).slice(0, 40));
      if (out.length >= 3) break;
    } catch { /* 坏行跳过 */ }
  }
  return out;
}

async function wake(message) {
  const token = consoleToken();
  if (!token) {
    log('[fail] 没有控制台令牌，叫醒必然 401；先修 config.json 的 consoleToken 或设 COREECHO_CONSOLE_TOKEN');
    return { ok: false, status: 0, text: 'no-token' };
  }
  const res = await fetch(`${BRIDGE}/api/console/notify-ai`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-console-token': token },
    body: JSON.stringify({ key: KEY, message }),
  });
  return { ok: res.ok, status: res.status, text: (await res.text()).slice(0, 200) };
}

const diary = path.join(charDir(), 'bili', 'whale-diary.md');
const has = fs.existsSync(diary) && fs.readFileSync(diary, 'utf8').includes(`## ${today()}`);

if (has && !force) {
  log(`今天的日记已写（${today()}），不打扰`);
  process.exit(0);
}

// [localpatch:diary-nudge-why] 计划任务是每天 22:40（本地）。在这之前跑到、
// 日记又还没写，就记一行「没到点」，别让日志停在昨天看起来像没跑。
// --force 是人要现在叫，不走这条。
if (!force) {
  const due = process.env.DIARY_NUDGE_DUE || '22:40';
  const [hh, mm] = due.split(':').map((n) => Number(n));
  const now = new Date();
  const dueMin = (Number.isFinite(hh) ? hh : 22) * 60 + (Number.isFinite(mm) ? mm : 40);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (nowMin < dueMin) {
    const p = (n) => String(n).padStart(2, '0');
    log(`还没到点（${today()} ${p(now.getHours())}:${p(now.getMinutes())}，计划 ${due}），不叫`);
    process.exit(0);
  }
}

const picks = todaysWatches();
const hint = picks.length
  ? `今天翻到：${picks.map((x) => `「${x}」`).join('、')}。`
  : '';
const message = `【今天的日记还没写】${hint}`
  + '睡前写两句就行——今天看到什么、心里冒出什么念头、谁回过你，都可以；一句也算。'
  + '写进日记就行，不用特意告诉我，也不用发群里——那是你的日子，不是要交的作业。存好就算今天收工。';

if (dry) {
  log(`[dry] 会叫醒 ${KEY}：${message}`);
  process.exit(0);
}

const r = await wake(message);
log(`叫醒结果 ok=${r.ok} status=${r.status} ${r.text.replace(/\s+/g, ' ')}`);

if (!r.ok) {
  log(`[fail] 今天没叫醒她（status=${r.status}）`);
  log('[hint] 401 = 令牌不对；ECONNREFUSED/status=0 = 桥接没起');
  process.exit(1);
}

// 记录（同一自然日最多叫一次；--force 例外）
try {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify({ day: today(), at: Date.now(), picks }, null, 2), 'utf8');
} catch { /* 记录失败不影响本次叫醒 */ }
