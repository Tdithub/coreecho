// C3 门禁口径回归（[localpatch:core-shadow] 2026-11-22）：
// C3 依据是「异常率」——解析失败率 + bridge.log 的 [core-wiring] 失败数；
// 脱敏丢弃（textDropped）是隐私闸门在正常工作，只报告、不进这道门。
//
// 跑法：node scripts/test-core-shadow-report.mjs（npm run test:core-shadow:report）

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'summarize-core-shadow.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'core-shadow-report-'));

let passed = 0;
const ok = (label, fn) => {
  try { fn(); passed += 1; } catch (error) { console.error(`FAIL: ${label}`); console.error(error?.stack ?? error); process.exitCode = 1; }
};

const v2Row = (over = {}) => JSON.stringify({
  v: 2, at: '2026-11-22T00:00:00.000Z', key: 'private:1', venue: 'private', relation: 1,
  text: '今天有点累，早点睡', textDropped: null, tone: 'warm', decision: '趋近',
  Vp: 0.2, Vn: 0.1, I: 0.3, approach: 0.4, likingNet: 0.2, schemaCount: 0,
  visibleCount: 2, recordCount: 3, memories: [{ valence: 0.4, weight: 5, confidence: 0.7 }], liking: [],
  ...over,
});

/** 造一份观测文件 + 一份 bridge.log，跑脚本，返回完整输出。 */
function run({ rows = [], badLines = 0, wiringLines = 0, withLog = true } = {}) {
  const file = path.join(TMP, `shadow-${Math.random().toString(36).slice(2)}.jsonl`);
  const log = path.join(TMP, `bridge-${Math.random().toString(36).slice(2)}.log`);
  const body = [...rows];
  for (let i = 0; i < badLines; i += 1) body.push('{"v":2,"at": 这不是 JSON');
  fs.writeFileSync(file, `${body.join('\n')}\n`, 'utf8');
  if (withLog) {
    const lines = ['[唤醒] 普通日志一行'];
    for (let i = 0; i < wiringLines; i += 1) lines.push(`[core-wiring] 生成 CORE 引导块失败（本轮不注入）：boom ${i}`);
    fs.writeFileSync(log, `${lines.join('\n')}\n`, 'utf8');
  }
  const args = [SCRIPT, '--file', file];
  if (withLog) args.push('--log', log);
  else args.push('--log', path.join(TMP, 'no-such-bridge.log'));
  const res = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return `${res.stdout ?? ''}${res.stderr ?? ''}`;
}

const c3line = (out) => out.split('\n').find((l) => l.includes('C3')) ?? '';
const reportLine = (out, key) => out.split('\n').find((l) => l.includes(key)) ?? '';

// ── ① 干净数据 + 零接线失败 → C3 过 ──
ok('解析全好、wiring 0 次 → C3 ✅', () => {
  const out = run({ rows: [v2Row(), v2Row({ at: '2026-11-22T01:00:00.000Z' })], wiringLines: 0 });
  assert.ok(c3line(out).includes('✅'), `实际：${c3line(out)}`);
  assert.ok(c3line(out).includes('失败 0/2 次'), '报出 wiring 计数');
});

// ── ② 有解析失败 → C3 挂（解析失败率是门禁的一部分）──
ok('一行坏 JSON → 解析失败率超 1% → C3 ❌', () => {
  const out = run({ rows: [v2Row()], badLines: 1, wiringLines: 0 });
  assert.ok(c3line(out).includes('❌'), `实际：${c3line(out)}`);
  assert.ok(reportLine(out, '解析失败：').includes('1/2'), '报告里报出解析失败行数');
});

// ── ③ 接线失败超过 2 次 → C3 挂 ──
ok('bridge.log 里 [core-wiring] 3 次 → C3 ❌', () => {
  const out = run({ rows: [v2Row(), v2Row({ at: '2026-11-22T01:00:00.000Z' })], wiringLines: 3 });
  assert.ok(c3line(out).includes('❌'), `实际：${c3line(out)}`);
  assert.ok(c3line(out).includes('3/2 次'), '报出真实次数');
});

// ── ④ 恰好 2 次仍是「≤2」→ 过 ──
ok('恰好 2 次接线失败 → 仍 ✅（门槛是 ≤2）', () => {
  const out = run({ rows: [v2Row(), v2Row({ at: '2026-11-22T01:00:00.000Z' })], wiringLines: 2 });
  assert.ok(c3line(out).includes('✅'), `实际：${c3line(out)}`);
});

// ── ⑤ 脱敏丢弃不再当门禁：全丢弃也只报告 ──
ok('全部 textDropped 也照样 C3 ✅，但报告里有丢弃率提示', () => {
  const out = run({
    rows: [
      v2Row({ textDropped: 'private-topic' }),
      v2Row({ at: '2026-11-22T01:00:00.000Z', textDropped: 'secret-or-pii' }),
    ],
    wiringLines: 0,
  });
  assert.ok(c3line(out).includes('✅'), `丢弃不该拖垮 C3：${c3line(out)}`);
  assert.ok(reportLine(out, '脱敏丢弃：').includes('100%'), '丢弃率照样报告');
  assert.ok(out.includes('丢弃率 100% > 5%'), '过 5% 给提示');
});

// ── ⑥ 日志不可用 → 不当作 0，如实标注 ──
ok('bridge.log 不存在 → 详情里标明「日志不可用（未计入）」', () => {
  const out = run({ rows: [v2Row(), v2Row({ at: '2026-11-22T01:00:00.000Z' })], withLog: false });
  assert.ok(c3line(out).includes('日志不可用（未计入）'), `实际：${c3line(out)}`);
  assert.ok(c3line(out).includes('✅'), '解析全好时不该因为查不到日志就判挂');
});

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`core-shadow-report: ${passed} passed${process.exitCode ? '（有失败）' : ''}`);
