#!/usr/bin/env node
/**
 * verify-switches.mjs — 灰度开关验收：每个开关一行 PASS / WAIT / NO-PROBE / OFF / FAIL。
 *
 * 为什么需要它：开关「装上了」不等于「在真机被调用到了」。单测证明代码对，
 * 但配置在统一配置里、判据在 bridge 里、证据在日志/影子文件里——三者对不上时
 * 靠人肉 grep 很容易把「没触发」误读成「坏了」，或者把「坏了」误读成「没触发」。
 *
 * 判定口径（每一行都给「缺什么」）：
 *   OFF       配置没开
 *   NO-PROBE  开了，但这条路径没有任何可观测出口 —— 需要先补日志，否则永远验不了
 *   PASS      本次桥接启动之后，出现了该开关专属的证据
 *   WAIT      开了、有出口，但启动之后还没出现证据（等一次触发）
 *   FAIL      配置自相矛盾，或已知必坏条件（例如场景闸门拿不到令牌＝必然全放行）
 *
 * 用法：
 *   node scripts/verify-switches.mjs            # 人读表格
 *   node scripts/verify-switches.mjs --json     # 机器读
 *   node scripts/verify-switches.mjs --since 120  # 只看最近 120 分钟的日志证据
 * 退出码：0 = 没有 FAIL；1 = 有 FAIL。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const REPO = process.env.COREECHO_REPO || path.join(HOME, 'coreecho');
const RUNTIME = process.env.COREECHO_RUNTIME || path.join(HOME, '.dsh', 'coreecho');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const sinceArg = args.indexOf('--since');
const sinceMinutes = sinceArg >= 0 ? Number(args[sinceArg + 1]) : 0;

const BRIDGE_LOG = path.join(REPO, 'state', 'bridge.log');
const ATTEND_SHADOW = path.join(REPO, 'state', 'attend-shadow.jsonl');
const SCENE_SHADOW = path.join(RUNTIME, 'scene-gate-shadow.jsonl');
const CORE_SHADOW = path.join(RUNTIME, 'core-shadow.jsonl');
const CARD = path.join(RUNTIME, 'characters', 'char-mw5te5m9', 'memory', 'memory-card.json');

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function readLines(file) {
  try { return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; }
}
function deepGet(obj, keyPath) {
  return String(keyPath).split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), obj);
}

const unified = readJson(path.join(RUNTIME, 'config.json'), {}) || {};
const repoCfg = readJson(path.join(REPO, 'config.json'), {}) || {};

const logLines = readLines(BRIDGE_LOG);
// 桥接启动点在日志里没有日期，只能按「位置」而不是按「时间」判：最后一次「桥接已启动」之后算本轮。
let startIdx = -1;
for (let i = logLines.length - 1; i >= 0; i -= 1) {
  if (/桥接已启动/.test(logLines[i])) { startIdx = i; break; }
}
const sinceStart = startIdx >= 0 ? logLines.slice(startIdx) : logLines;
const startedAt = startIdx >= 0 ? (logLines[startIdx].match(/\d{2}:\d{2}:\d{2}/) || ['?'])[0] : '?';
// 日志行只有时分秒、没有日期：按「今天这个时刻」还原时间戳，晚于现在则视为昨天那轮。
const startEpoch = (() => {
  const m = startedAt.match(/^(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return 0;
  const d = new Date();
  d.setHours(Number(m[1]), Number(m[2]), Number(m[3]), 0);
  if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
  return d.getTime();
})();

function windowFilter(lines) {
  if (!sinceMinutes) return lines;
  const now = new Date();
  const cutoff = new Date(now.getTime() - sinceMinutes * 60000);
  const hhmmss = `${String(cutoff.getHours()).padStart(2, '0')}:${String(cutoff.getMinutes()).padStart(2, '0')}:00`;
  // 日志行只有时分秒；跨零点时退化成全量（宁可多看，不可漏看）。
  if (cutoff.getDate() !== now.getDate()) return lines;
  return lines.filter((l) => (l.match(/\d{2}:\d{2}:\d{2}/) || ['00:00:00'])[0] >= hhmmss);
}

function logEvidence(re) {
  const hits = windowFilter(sinceStart).filter((l) => re.test(l));
  return { count: hits.length, last: hits.length ? hits[hits.length - 1].slice(0, 160) : null };
}
function shadowEvidence(file, { requireKey = null } = {}) {
  const lines = readLines(file);
  if (!lines.length) return { count: 0, last: null, lastAt: null };
  const parsed = [];
  for (const l of lines.slice(-2000)) {
    try { parsed.push(JSON.parse(l)); } catch { /* 坏行跳过 */ }
  }
  // 只认「本轮桥接启动之后」的样本：影子里存着上周的探针/历史，不按时间筛就会把旧样本读成 PASS。
  const fresh = parsed.filter((row) => {
    if (requireKey && !requireKey(row)) return false;
    const at = Date.parse(row.at || row.time || '');
    return Number.isFinite(at) && at >= startEpoch;
  });
  const last = fresh.length ? fresh[fresh.length - 1] : null;
  return {
    count: fresh.length,
    total: parsed.length,
    lastAt: last ? (last.at || last.time || null) : null,
    last: last ? JSON.stringify(last).slice(0, 200) : null,
  };
}

// 检索采样的证据在「注入日志」里：saveMemoryCardOutputs 只在真发生抽样时才带 sampling 字段。
// 找不到角色目录就返回 0 条（诚实 WAIT，不假装 PASS）。
function injectionEvidence() {
  const charsDir = path.join(RUNTIME, 'characters');
  let best = null;
  try {
    for (const name of fs.readdirSync(charsDir)) {
      const file = path.join(charsDir, name, 'memory', 'memory-injection-log.jsonl');
      try {
        const st = fs.statSync(file);
        if (!best || st.mtimeMs > best.mtimeMs) best = { file, mtimeMs: st.mtimeMs };
      } catch { /* 这个角色没有注入日志 */ }
    }
  } catch { return { count: 0, last: null, lastAt: null, missing: '读不到 characters/ 目录' }; }
  if (!best) return { count: 0, last: null, lastAt: null, missing: '没有 memory-injection-log.jsonl' };
  const parsed = [];
  for (const l of readLines(best.file).slice(-3000)) {
    try { parsed.push(JSON.parse(l)); } catch { /* 坏行跳过 */ }
  }
  const fresh = parsed.filter((row) => row?.sampling && Date.parse(row.at || '') >= startEpoch);
  const last = fresh.length ? fresh[fresh.length - 1] : null;
  return {
    count: fresh.length,
    file: path.relative(HOME, best.file),
    lastAt: last?.at ?? null,
    last: last ? JSON.stringify(last.sampling).slice(0, 160) : null,
  };
}

const SWITCHES = [
  {
    id: 'wakeRhythm.enforce',
    label: '唤醒节律·真门接管（该不该自己开口）',
    value: deepGet(unified, 'core.wakeRhythm.enforce'),
    expectOn: true,
    evidence: () => logEvidence(/\[wake-rhythm\] 跳过唤醒/),
    missing: '需要一次「backlog 类、判 quiet、不在静音时段」的唤醒',
    fail: () => {
      const r = deepGet(unified, 'core.wakeRhythm') || {};
      if (r.enforce === true && r.cfg?.enabled === false) return 'enforce=true 但 enabled=false，节律整体没开';
      if (r.enforce === true && !(Array.isArray(r.enforceReasons) && r.enforceReasons.length)) return 'enforce=true 但 enforceReasons 为空 → 永不命中';
      if (r.shadow === false && r.enforce !== true) return 'shadow=false 且 enforce≠true → 不记也不拦，等于关掉';
      return null;
    },
  },
  {
    id: 'wakeRhythm.quietHours',
    label: '唤醒节律·夜间静音',
    value: deepGet(unified, 'core.wakeRhythm.quietHours'),
    expectOn: (v) => v && v.enabled !== false,
    evidence: () => logEvidence(/\[wake-rhythm\] 跳过唤醒 .*quiet-hours/),
    missing: '需要一次落在静音时段内的定时唤醒（改 from/to 后重启桥接才生效）',
  },
  {
    id: 'memoryCard.core.enabled',
    label: '核心决策脑·心里的倾向进提示词',
    value: deepGet(unified, 'memoryCard.core.enabled'),
    expectOn: true,
    // [2026-12-07] 点火查出来：以前没人钉「块有没有真进 prompt」。
    //   现在有两路证据：core-shadow 的 mode:'fire' 行（真算过），以及桥接日志 [core] 决策块 chars=…
    evidence: () => {
      const shadow = shadowEvidence(CORE_SHADOW, { requireKey: (r) => r.mode === 'fire' });
      if (shadow.count > 0) return shadow;
      return logEvidence(/[core] 决策块 chars=/);
    },
    missing: '需要一次真的唤醒（块只在这时候拼进提示词）',
    fail: () => {
      const core = deepGet(unified, 'memoryCard.core') || {};
      if (core.enabled === true && core.shadow === true) return 'enabled=true 但 shadow=true → 只算不进 prompt';
      if (core.enabled === true && core.predict?.enabled !== true) return '预测关着 → 只有倾向没有证据，多数时候是空块';
      return null;
    },
  },
  {
    id: 'socialV2.wake.localFilterEnabled',
    label: '本地判断（影子）·该不该醒',
    value: deepGet(repoCfg, 'socialV2.wake.localFilterEnabled'),
    expectOn: true,
    evidence: () => logEvidence(/\[本地判断/),
    missing: '需要一次「软唤醒」（不是 @/私聊/拍一拍这类硬触发，硬触发不判）',
  },
  {
    id: 'tools.sceneGate.enabled',
    label: '场景闸门（影子）·这个会话能不能用这个工具',
    value: deepGet(unified, 'tools.sceneGate.enabled'),
    expectOn: true,
    evidence: () => shadowEvidence(SCENE_SHADOW),
    missing: '需要 QQ 会话里真的调一次工具（guard 只在工具调用时判）',
    fail: () => {
      const token = repoCfg.consoleToken || '';
      if (deepGet(unified, 'tools.sceneGate.enabled') === true && !token) return '拿不到 consoleToken → 会话表永远空 → 全部 fail-open（2026-12-05 踩过这个坑）';
      return null;
    },
  },
  {
    id: 'memoryCard.encodeModulation.enabled',
    label: '三维编码（身份+好感 → R/A）',
    value: deepGet(unified, 'memoryCard.encodeModulation.enabled'),
    expectOn: true,
    evidence: () => shadowEvidence(CORE_SHADOW, { requireKey: (r) => r.v >= 2 }),
    missing: '需要一次新的记忆编码（影子行 v≥2 才带编码结果）',
  },
  {
    id: 'memoryCard.retrieval.sampling.enabled',
    label: '检索采样（epsilon/topK）',
    value: deepGet(unified, 'memoryCard.retrieval.sampling.enabled'),
    expectOn: true,
    evidence: () => injectionEvidence(),
    missing: '需要一次真发生抽样的维护（注入日志里出现 sampling 字段）',
  },
  {
    id: 'memoryCard.rerank.reactivate.line',
    label: '联想重激活·终端渲染行',
    value: deepGet(unified, 'memoryCard.rerank.reactivate.line'),
    expectOn: true,
    evidence: () => logEvidence(/\[重激活\] 引导行已注入/),
    missing: '需要一次带当前心境的唤醒（终端算出 reactivation 且 renderLine=true）',
  },
  {
    id: 'socialV2.sticker.includeInPrompt',
    label: '表情进提示词',
    value: deepGet(repoCfg, 'socialV2.sticker.includeInPrompt'),
    expectOn: true,
    evidence: () => logEvidence(/\[sticker\] 提示词附带表情/),
    missing: '需要一次真的把表情摘要拼进提示词',
  },
];

const rows = SWITCHES.map((s) => {
  const on = typeof s.expectOn === 'function' ? !!s.expectOn(s.value) : s.value === s.expectOn;
  const hardFail = s.fail ? s.fail() : null;
  if (hardFail) return { ...s, on, verdict: 'FAIL', detail: hardFail, evidence: null };
  if (!on) return { ...s, on, verdict: 'OFF', detail: '配置未开', evidence: null };
  if (!s.evidence) return { ...s, on, verdict: 'NO-PROBE', detail: s.missing, evidence: null };
  const ev = s.evidence();
  if (ev && ev.count > 0) return { ...s, on, verdict: 'PASS', detail: `${ev.count} 条`, evidence: ev };
  return { ...s, on, verdict: 'WAIT', detail: s.missing, evidence: ev };
});

// 环境体检：DSH 抖动 + 记忆卡容量。这两个会让「WAIT」变成假象（唤醒被入队而不是被拦）。
const flapBad = sinceStart.filter((l) => /DSH 不可用/.test(l)).length;
const flapOk = sinceStart.filter((l) => /DSH 已就绪/.test(l)).length;
// 容量口径别自己算：告警里的百分比是 memory-card.js:5170 按「卡片正文字数 / warnChars」算的，
// 与文件字节（JSON 序列化后 5MB 级）不是一个量纲。直接抄日志里最后一条告警最诚实。
const cardAlerts = logLines.filter((l) => /记忆卡容量告警（([\d.]+)%）/.test(l));
const cardAlert = cardAlerts.length ? cardAlerts[cardAlerts.length - 1] : null;
const cardBytes = (() => { try { return fs.statSync(CARD).size; } catch { return null; } })();

if (asJson) {
  console.log(JSON.stringify({
    startedAt,
    env: { dshDown: flapBad, dshReady: flapOk, cardAlert, cardBytes },
    switches: rows.map((r) => ({ id: r.id, label: r.label, on: r.on, verdict: r.verdict, detail: r.detail, evidence: r.evidence })),
  }, null, 2));
} else {
  console.log(`桥接本轮启动 ${startedAt}（第 ${startIdx + 1}/${logLines.length} 行）｜DSH 抖动 ${flapBad} 次不可用 / ${flapOk} 次就绪`);
  console.log(`记忆卡文件 ${cardBytes ? `${(cardBytes / 1048576).toFixed(1)} MB` : '?'}｜最近容量告警 ${cardAlert ? cardAlert.replace(/^.*?(记忆卡容量告警.*)$/, '$1') : '无'}\n`);
  const w = Math.max(...rows.map((r) => r.label.length));
  for (const r of rows) {
    const mark = { PASS: '✅', WAIT: '⏳', OFF: '⭕', 'NO-PROBE': '🕳', FAIL: '❌' }[r.verdict];
    console.log(`${mark} ${r.label.padEnd(w)}  ${String(r.verdict).padEnd(9)} ${r.detail}`);
    if (r.evidence && r.evidence.last) console.log(`   ↳ ${r.evidence.last}`);
  }
  const fails = rows.filter((r) => r.verdict === 'FAIL').length;
  console.log(`\n汇总：PASS ${rows.filter((r) => r.verdict === 'PASS').length} / WAIT ${rows.filter((r) => r.verdict === 'WAIT').length} / NO-PROBE ${rows.filter((r) => r.verdict === 'NO-PROBE').length} / OFF ${rows.filter((r) => r.verdict === 'OFF').length} / FAIL ${fails}`);
}
process.exit(rows.some((r) => r.verdict === 'FAIL') ? 1 : 0);
