#!/usr/bin/env node
/**
 * attend-replay 的测试：影子样本 → 离线重算，参数改了 verdict 要跟着变。
 * 用临时文件跑真实脚本（--json），不碰线上 state/attend-shadow.jsonl。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireRepoConfig } from './lib/test-gate.mjs';
requireRepoConfig('test-attend-replay');

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO, 'scripts', 'attend-replay.mjs');

function tmpShadow(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attend-replay-'));
  const file = path.join(dir, 'attend-shadow.jsonl');
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  return file;
}

function runRaw(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: REPO });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

function runJson(args) {
  const r = runRaw(args);
  const at = r.out.indexOf('{');
  assert.ok(at >= 0, `应当输出 JSON，实际 stdout=${r.out.slice(0, 200)} stderr=${r.err.slice(0, 200)}`);
  return { code: r.code, json: JSON.parse(r.out.slice(at)), out: r.out };
}

// inputs.direct 存的是 0/1（影子行就是这么写的），不是布尔——回归用数字。
const row = (p, inputs, verdict, extra = {}) => ({
  at: extra.at || '2026-12-05T10:00:00.000Z',
  key: 'private:1',
  reason: extra.reason || 'private',
  p,
  verdict,
  inputs,
  actual: { blocked: extra.blocked === true, blockReason: extra.blocked ? 'channel' : '' },
});

const base = { direct: 0, noteworthy: 0, owner: 0, quota: 0, quotaActive: false, gap: 0, fatigue: 0 };
const SAMPLES = [
  row(0.45, { ...base, direct: 1, gap: 0.5 }, 'maybe'),
  row(0.05, { ...base, gap: 0.5 }, 'quiet', { reason: 'backlog' }),
  row(0.6, { ...base, direct: 1, owner: 1, gap: 0.9 }, 'act'),
  row(0.12, { ...base, noteworthy: 1, gap: 0.2 }, 'maybe', { blocked: true, reason: 'replyCheck' }),
];

test('JSON 输出：条数、被挡数、三档加起来等于总数', () => {
  const file = tmpShadow(SAMPLES);
  const { code, json } = runJson(['--file', file, '--json']);
  assert.equal(code, 0);
  assert.equal(json.rows, SAMPLES.length);
  assert.equal(json.now.blocked, 1);
  const sum = json.now.verdicts.act + json.now.verdicts.maybe + json.now.verdicts.quiet;
  assert.equal(sum, SAMPLES.length);
});

test('默认基线取线上 config.json 的阈值（不是代码默认）', () => {
  const file = tmpShadow(SAMPLES);
  const { json } = runJson(['--file', file, '--json']);
  const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'config.json'), 'utf8'));
  const liveActAt = cfg?.socialV2?.attendGate?.actAt;
  if (typeof liveActAt === 'number') assert.equal(json.actAt, liveActAt);
});

test('--defaults 强制用代码默认阈值', () => {
  const file = tmpShadow(SAMPLES);
  const { json } = runJson(['--file', file, '--json', '--defaults']);
  assert.equal(json.actAt, 0.4);
  assert.equal(json.dropBelow, 0.1);
});

test('--act-at 调低 → act 变多', () => {
  const file = tmpShadow(SAMPLES);
  const lo = runJson(['--file', file, '--json', '--act-at', '0.3']).json;
  const hi = runJson(['--file', file, '--json', '--act-at', '0.9']).json;
  assert.ok(lo.cand.verdicts.act > hi.cand.verdicts.act, `0.3 应判更多 act（${lo.cand.verdicts.act} vs ${hi.cand.verdicts.act}）`);
});

test('--weights gap=0 → 纯看 direct/owner/noteworthy，quiet 不会变少', () => {
  const file = tmpShadow(SAMPLES);
  const plain = runJson(['--file', file, '--json']).json;
  const noGap = runJson(['--file', file, '--json', '--weights', 'gap=0']).json;
  assert.ok(noGap.cand.verdicts.quiet >= plain.cand.verdicts.quiet);
});

test('--since 把旧样本排除在外', () => {
  const old = row(0.6, { ...base, direct: 1, gap: 1 }, 'act', { at: '2026-11-20T00:00:00.000Z' });
  const file = tmpShadow([old, ...SAMPLES]);
  const all = runJson(['--file', file, '--json']).json;
  const recent = runJson(['--file', file, '--json', '--since', '2026-12-01']).json;
  assert.equal(all.rows, SAMPLES.length + 1);
  assert.equal(recent.rows, SAMPLES.length);
});

test('人类输出必须讲清「影子 ≠ 事实」并给出真门投影', () => {
  const file = tmpShadow(SAMPLES);
  const { out } = runRaw(['--file', file]);
  // 2026-12-05 起 enforce 已接进 bridge，输出不再说「只记录不拦截」，
  // 但必须仍然明确「影子记录的是建议、不是事实」，并给出真门投影（开/关两种都算合格）。
  assert.match(out, /影子记录的是「建议」，不是「事实」/);
  assert.match(out, /真门投影/);
  assert.match(out, /判 quiet 但实际醒了/);
});

test('定时器类样本：默认吃 tick（quiet→maybe），--weights tick=0 退回原判', () => {
  const timer = row(0.05, { ...base, gap: 0.5 }, 'quiet', { reason: 'backlog' });
  const file = tmpShadow([timer]);
  const plain = runJson(['--file', file, '--json']).json;
  const noTickJson = runJson(['--file', file, '--json', '--weights', 'tick=0']).json;
  const noTick = noTickJson;
  assert.equal(plain.cand.verdicts.maybe, 1, '0.05 + tick 0.15 = 0.20 → maybe');
  assert.equal(plain.cand.verdicts.quiet, 0);
  assert.equal(noTick.cand.verdicts.quiet, 1, '关掉 tick 后回到 0.05 → quiet');
  assert.equal(noTickJson.weights.tick, 0, '顶层 weights 应回显候选参数');
});

test('非定时器样本不受 tick 影响：private / atMention 判不变', () => {
  const rows = [
    row(0.2, { ...base, noteworthy: 1 }, 'maybe', { reason: 'private' }),
    row(0.05, { ...base, gap: 0.5 }, 'quiet', { reason: 'atMention' }),
  ];
  const file = tmpShadow(rows);
  const plain = runJson(['--file', file, '--json']).json.cand;
  const noTick = runJson(['--file', file, '--json', '--weights', 'tick=0']).json.cand;
  assert.deepEqual(plain.verdicts, noTick.verdicts, 'private/atMention 不该因为 tick 改判');
});

test('文件不存在 → exit 2 且报出找的路径', () => {
  const { code, err } = runRaw(['--file', path.join(os.tmpdir(), 'nope-attend-shadow.jsonl')]);
  assert.equal(code, 2);
  assert.match(err, /找不到影子样本/);
});
