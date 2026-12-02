// [localpatch:obs] 桥接的「第二本账」：把关键事件抽成 JSONL，供 /api/diag 与 ops status 看。
// 只做被动记录，不改变任何行为；写失败一律吞掉，绝不让日志把进程带走。
//
// [localpatch:obs-inrepo] 2026-11-24 收编：原先 bridge.js 从仓库外、junction 到 surfcore 的
// 一份 file:// 绝对路径顶层 import，换台机器/全新 clone 会 ERR_MODULE_NOT_FOUND。现在搬进仓库、
// 改相对 import，落点从硬编码的 surfcore/state 改为 OBS_STATE_DIR || 仓库根/state，
// 与 bridge 自己的 STATE_DIR 同源。API（tap/recent/summary）与吞异常语义逐行不变。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = process.env.OBS_STATE_DIR || path.join(REPO_ROOT, 'state');
const FILE = path.join(STATE_DIR, 'events.jsonl');
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_MEM = 300;

const mem = [];
const counters = { startedAt: new Date().toISOString(), media: 0, wake: 0, send: 0, error: 0, rollover: 0 };

function classify(line) {
  const m = /^(\d{2}:\d{2}:\d{2}) \[bridge\] (.*)$/.exec(line);
  const at = m ? m[1] : '';
  const body = m ? m[2] : line;
  if (/\[media\]|动图已拆帧|图片查询失败/.test(body)) return { evt: 'media', at, body };
  if (/唤醒|苏醒/.test(body)) return { evt: 'wake', at, body };
  if (/工具统一发送|已发送语音|管理员通知已私聊/.test(body)) return { evt: 'send', at, body };
  if (/\[rollover\]|换新会话/.test(body)) return { evt: 'rollover', at, body };
  if (/处理出错|error|失败|Timed out|timeout/i.test(body)) return { evt: 'error', at, body };
  return null;
}

export function tap(line) {
  try {
    const hit = classify(String(line ?? ''));
    if (!hit) return;
    counters[hit.evt] = (counters[hit.evt] || 0) + 1;
    const rec = { t: new Date().toISOString(), clock: hit.at, evt: hit.evt, msg: hit.body.slice(0, 400) };
    mem.push(rec);
    if (mem.length > MAX_MEM) mem.splice(0, mem.length - MAX_MEM);
    fs.mkdirSync(STATE_DIR, { recursive: true });
    try {
      const st = fs.statSync(FILE);
      if (st.size > MAX_BYTES) fs.renameSync(FILE, FILE + '.1');
    } catch {}
    fs.appendFileSync(FILE, JSON.stringify(rec) + '\n', 'utf8');
  } catch {}
}

export function recent(n = 50) {
  return mem.slice(-Math.max(1, Math.min(300, n)));
}

export function summary() {
  return { ...counters, now: new Date().toISOString(), eventsFile: FILE };
}
