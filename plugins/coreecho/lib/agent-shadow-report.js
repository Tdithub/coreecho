/**
 * plugins/coreecho/lib/agent-shadow-report.js —— 每天把影子样本压成一份摘要。
 *
 * 为什么要有它：影子模式下每次「它想调哪个工具」都落一行 JSONL，但没人天天翻日志。
 * 这里一天跑一次（启动 3 分钟后第一次），把汇总写到 `<char>/memory/agent-task-shadow-report.md`，
 * 日志只留一行「交付/挑工具」的数字。样本不足时报告里会直说样本不够，不制造假结论。
 */
import fs from 'node:fs';
import path from 'node:path';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { renderAgentShadowReport, summarizeAgentShadow } from '../../../src/agent-shadow-report.js?rev=20261224-v51-correction-note-retry';

export const SHADOW_REPORT_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const SHADOW_REPORT_FIRST_DELAY_MS = 3 * 60 * 1000;

function pathsNow() {
  const dir = activeMemoryPaths().dir;
  return {
    dir,
    samples: dir ? path.join(dir, 'agent-task-shadow.jsonl') : '',
    report: dir ? path.join(dir, 'agent-task-shadow-report.md') : '',
  };
}

function readSamples(file) {
  try {
    const raw = String(fs.readFileSync(file, 'utf8') ?? '');
    return raw.split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/** 跑一次：读样本 → 汇总 → 写摘要文件。返回 summary（或 { skipped: true }）。 */
export function runAgentShadowReport({ log = () => {}, now = Date.now(), paths = null } = {}) {
  const p = paths ?? pathsNow();
  if (!p.samples || !p.report) return { skipped: true };
  if (!fs.existsSync(p.samples)) {
    log('[agent-shadow] 还没有影子样本，先不生成报告');
    return { skipped: true };
  }
  const rows = readSamples(p.samples);
  const summary = summarizeAgentShadow(rows, { now });
  const markdown = renderAgentShadowReport(summary);
  try {
    fs.mkdirSync(path.dirname(p.report), { recursive: true });
    fs.writeFileSync(p.report, markdown, 'utf8');
  } catch (e) {
    log(`[agent-shadow] 摘要写入失败：${e?.message ?? e}`);
    return summary;
  }
  log(
    `[agent-shadow] 影子摘要 ${summary.total} 条：动手 ${summary.usedTool} / 直接回答 ${summary.answeredDirectly}`
      + ` / 越权被拒 ${summary.deniedSteps}${summary.enough ? '' : '（样本不足）'}`,
  );
  return summary;
}

/**
 * 起一个每天一次的报告定时器。unref，不影响进程退出；stop() 清掉。
 */
export function startAgentShadowReportTimer({
  log = () => {},
  intervalMs = SHADOW_REPORT_INTERVAL_MS,
  firstDelayMs = SHADOW_REPORT_FIRST_DELAY_MS,
  paths = null,
} = {}) {
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    try {
      runAgentShadowReport({ log, paths });
    } catch (e) {
      log(`[agent-shadow] 摘要失败：${e?.message ?? e}`);
    }
  };
  const first = setTimeout(tick, Math.max(0, firstDelayMs));
  const interval = setInterval(tick, Math.max(60_000, intervalMs));
  first.unref?.();
  interval.unref?.();
  return {
    tick,
    stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(interval);
    },
  };
}
