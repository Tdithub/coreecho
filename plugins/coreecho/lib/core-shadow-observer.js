// [localpatch:core-shadow]
// CORE shadow 观测记录器（Phase 2 前置）：终端「算但不影响行为」时，把每次决策落成
// 一行 JSONL，供 shadows 报告脚本统计。这是 Q1 拍板「先 shadow 跑一段再决定点火」
// 的数据来源——没有这个文件，shadow 就只是空转。
//
// 设计边界（为什么这么写）：
//   1) **零行为影响**：本模块只写观测文件，从不改配置、不写记忆卡、不碰 inbox。
//      shadow 决策结果不许回流到任何「要发什么/要不要醒」的判断里——那条线一旦
//      接上就不是 shadow 了（AGENTS 铁律：先分析再动手，别顺手点火）。
//   2) **有上限**：单文件 maxBytes（默认 4MB）满了一滚成 .1，只留一份历史，
//      不让观测把磁盘吃掉（memory/ 已经有很多 JSONL 了）。
//   3) **先脱敏再落盘**：记的是「决策形状」不是原话。message 走 sanitizeText
//      （严重命中整条丢弃），更细的数字/链接由它统一打码；记不得就不记。
//   4) **写失败即静默停**：观测失败不该影响她说话，记一次日志后本进程停掉
//      （不刷屏、不重试风暴），行为完全不降级。
//
// 文件：<STATE_DIR>/core-shadow.jsonl（跟插件其余状态放一起）

import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR, maskPath } from './paths.js';
import { sanitizeText } from './privacy.js';

export const CORE_SHADOW_VERSION = 1;
export const CORE_SHADOW_FILE = path.join(STATE_DIR, 'core-shadow.jsonl');
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/** 观测里允许留下的字段：够统计就行，多一个字段就多一次泄漏机会。 */
const KEEP_DECISION_KEYS = ['action', 'approach', 'confidence', 'reason', 'kind', 'intent'];

function pickDecision(decision) {
  // queryCore 的真实 decision 是**字符串**（'趋近'/'回避'/'观望'，来自
  // predict-affect.decide），不是对象。早先这里只认对象，结果真实 shadow 数据里
  // decision 永远被记成 null——测试用的对象形状 fixture 把这个坑盖住了。
  // 两种形态都收：字符串直接留（截短防注入长文本），对象走下面的白名单。
  if (typeof decision === 'string') return decision.trim() ? decision.slice(0, 200) : null;
  if (!decision || typeof decision !== 'object') return null;
  const out = {};
  for (const key of KEEP_DECISION_KEYS) {
    const value = decision[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'object') continue; // 嵌套结构不进观测（不可控的形状最容易带出内容）
    out[key] = typeof value === 'string' ? value.slice(0, 200) : value;
  }
  return Object.keys(out).length ? out : null;
}

function pickMemories(memories) {
  if (!Array.isArray(memories)) return 0;
  return memories.length;
}

/**
 * 造一个 shadow 观测记录器。
 *
 * @param {object} [options]
 * @param {string} [options.file]     观测文件（默认 CORE_SHADOW_FILE）
 * @param {number} [options.maxBytes] 单文件上限，满了滚成 .1
 * @param {(msg:string)=>void} [options.log]
 * @param {()=>number} [options.now]
 * @returns {{ record:(entry:object)=>boolean, path:string, hasWritten:()=>boolean }}
 */
export function createShadowObserver({
  file = CORE_SHADOW_FILE,
  maxBytes = DEFAULT_MAX_BYTES,
  log = () => {},
  now = () => Date.now(),
} = {}) {
  let disabled = false;
  let wroteOnce = false;
  let loggedError = false;

  function record(entry = {}) {
    if (disabled) return false;
    const verdict = entry.verdict ?? {};
    const meta = verdict.meta ?? {};
    // 只有真的在算（enabled 或 shadow）才值得记；关着时每小时几百条 disabled 是噪音。
    if (meta.disabled === true) return false;

    const sanitized = entry.text ? sanitizeText(entry.text, { maxChars: 200 }) : { ok: false, text: '' };
    const line = {
      v: CORE_SHADOW_VERSION,
      ts: now(),
      shadow: meta.shadow === true,
      surface: entry.surface ?? verdict.envelope?.surface ?? '',
      venue: meta.venue ?? '',
      // 原话：严重命中就整条不留（此时只记形状，用于统计「多少条会被隐私闸门拦」）
      text: sanitized.ok ? sanitized.text : '',
      textDropped: sanitized.ok ? false : (sanitized.reason || 'dropped'),
      tone: verdict.affect?.tone ?? '',
      toneScore: Number.isFinite(verdict.affect?.score) ? verdict.affect.score : 0,
      recordCount: Number.isFinite(meta.recordCount) ? meta.recordCount : 0,
      visibleCount: Number.isFinite(meta.visibleCount) ? meta.visibleCount : 0,
      memories: pickMemories(verdict.memories),
      schemas: Array.isArray(verdict.schemas) ? verdict.schemas.length : 0,
      prediction: verdict.prediction ? {
        Vp: Number(verdict.prediction.Vp) || 0,
        Vn: Number(verdict.prediction.Vn) || 0,
        I: Number(verdict.prediction.I) || 0,
      } : null,
      decision: pickDecision(verdict.decision),
      decisionSource: Array.isArray(meta.decisionSource) ? meta.decisionSource.slice(0, 8) : [],
    };

    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        const stat = fs.statSync(file);
        if (stat.size > Math.max(1024, Number(maxBytes) || DEFAULT_MAX_BYTES)) {
          try { fs.rmSync(`${file}.1`, { force: true }); } catch {}
          fs.renameSync(file, `${file}.1`);
        }
      } catch {}
      fs.appendFileSync(file, `${JSON.stringify(line)}\n`, { encoding: 'utf8', mode: 0o600 });
      wroteOnce = true;
      return true;
    } catch (error) {
      // 观测失败不影响她：停掉本进程的观测，只报一次。
      disabled = true;
      if (!loggedError) {
        loggedError = true;
        log(`[core-shadow] 观测写入失败，已停止本进程观测：${String(error?.message ?? error).slice(0, 160)}（${maskPath(file)}）`);
      }
      return false;
    }
  }

  return {
    record,
    path: file,
    hasWritten: () => wroteOnce,
  };
}
