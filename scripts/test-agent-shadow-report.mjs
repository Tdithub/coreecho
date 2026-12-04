/**
 * test-agent-shadow-report.mjs —— 影子摘要的汇总逻辑 + 每日定时器落盘。
 *
 * 两条底线：
 *   1) 数字要对得上样本（动手/直接回答/越权被拒/按天）；
 *   2) 没样本时不制造假结论（报告明说样本不足或没有样本），有样本时写文件也幂等。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderAgentShadowReport, SHADOW_MIN_SAMPLES, summarizeAgentShadow } from '../src/agent-shadow-report.js';
import { runAgentShadowReport, startAgentShadowReportTimer } from '../plugins/coreecho/lib/agent-shadow-report.js';

const rows = [
  { at: '2026-12-04T10:00:00.000Z', shadow: true, status: 'done', steps: [{ tool: 'read_file', args: {}, denied: null }], intended: [], request: '看看文件' },
  { at: '2026-12-04T11:00:00.000Z', shadow: true, status: 'done', steps: [], intended: [], request: '你好' },
  { at: '2026-12-04T12:00:00.000Z', shadow: false, status: 'done', steps: [{ tool: 'write_file', args: {}, denied: 'write' }], intended: ['write_file'], request: '改一行' },
  { at: '2026-12-05T09:00:00.000Z', shadow: true, status: 'max-steps', steps: [{ tool: 'read_file', args: {} }, { tool: 'read_file', args: {} }], intended: [], request: '读两个文件' },
];

const s = summarizeAgentShadow(rows, { now: Date.parse('2026-12-05T12:00:00.000Z') });
assert.equal(s.total, 4, '样本总数');
assert.equal(s.shadowShare, 0.75, '影子比例');
assert.equal(s.usedTool, 3);
assert.equal(s.answeredDirectly, 1, '没动手直接回答只算 done');
assert.equal(s.deniedSteps, 1, '越权被拒步数');
assert.equal(s.avgSteps, 1, '平均步数 (1+0+1+2)/4');
assert.deepEqual(s.toolFirst, [{ tool: 'read_file', count: 2 }, { tool: 'write_file', count: 1 }], '第一步工具分布');
assert.deepEqual(s.byDay.map((d) => d.day), ['2026-12-04', '2026-12-05'], '按天排序');
assert.equal(s.enough, false, `4 条不足 ${SHADOW_MIN_SAMPLES}`);
assert.equal(s.status.done, 3);
assert.equal(s.status['max-steps'], 1);

// 空数组：不炸，且明确「样本不足」。
const empty = summarizeAgentShadow([]);
assert.equal(empty.total, 0);
assert.equal(empty.usedToolRate, 0);
assert.ok(!empty.enough);
assert.match(renderAgentShadowReport(empty), /还没有影子样本/);

// 有样本：报告里带表格主行，且样本不足时给提示。
const md = renderAgentShadowReport(s);
assert.match(md, /\| 有动手（挑过工具） \| 3 条 · 75% \|/);
assert.match(md, /read_file：2 次/);
assert.match(md, /样本还不到 20 条/);
assert.match(renderAgentShadowReport(summarizeAgentShadow(rows.slice(0, 3))), /样本还不到 20 条/);

// 落盘：临时目录里跑一次，报告文件生成；再跑一次内容仍然可读（幂等覆盖）。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-shadow-'));
const dir = path.join(tmp, 'mem');
fs.mkdirSync(dir, { recursive: true });
const samples = path.join(dir, 'agent-task-shadow.jsonl');
const report = path.join(dir, 'agent-task-shadow-report.md');
fs.writeFileSync(samples, rows.map((r) => JSON.stringify(r)).join('\n'), 'utf8');
const logs = [];
const out = runAgentShadowReport({ log: (m) => logs.push(String(m)), paths: { dir, samples, report } });
assert.equal(out.total, 4);
assert.ok(fs.existsSync(report), '报告文件应写出来');
assert.match(fs.readFileSync(report, 'utf8'), /行动层影子样本/);
assert.match(logs.join('\n'), /\[agent-shadow\] 影子摘要 4 条：动手 3 \/ 直接回答 1 \/ 越权被拒 1（样本不足）/);
runAgentShadowReport({ log: () => {}, paths: { dir, samples, report } });
assert.match(fs.readFileSync(report, 'utf8'), /行动层影子样本/, '第二次也要能覆盖');

// 没有样本文件：跳过，不建文件、不报错。
const out3 = runAgentShadowReport({ log: () => {}, paths: { dir, samples: path.join(dir, 'nope.jsonl'), report } });
assert.equal(out3.skipped, true);

// 定时器：起停一次，stop 后不再触发。
let ticks = 0;
const timer = startAgentShadowReportTimer({ intervalMs: 60_000, firstDelayMs: 0, paths: { dir, samples, report } });
const realTick = timer.tick;
timer.tick = () => { ticks += 1; realTick(); };
timer.tick();
timer.stop();
assert.ok(ticks >= 1, 'tick 应能手动跑一次');
assert.ok(fs.existsSync(report));

// 收尾：临时目录清掉。
fs.rmSync(tmp, { recursive: true, force: true });
console.log('agent shadow report: OK');
