/**
 * scripts/test-prompt-volume.mjs — T1 验收线：唤醒提示词的「体积行」。
 *
 * 用户 2026-12-10 要的是「每轮一次的体积日志」；判据后来统一收到 core
 * （`promptBudgetDigest` + `shouldLogPromptBudget`，af486ec），桥接只负责
 * 把真实块长喂进去、按 core 的结论决定打不打。
 *
 * 口径（别按旧印象改）：core 是「超阈值立刻打 / 否则每 20 轮采样一行」，
 * 不是纯静默——纯静默在没超阈值时永远没有基线，等于「不知道平时多大」。
 *
 * 为什么守它：注入体积以前只能靠人肉量 `prompt` 文件，而那是记忆卡渲染、
 * 根本不是唤醒提示词（看错物证那类坑）；`lastWakePromptMeta` 算完就扔。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const BUDGET = { totalChars: 14000 };

async function withHarness(fn) {
  const h = await bridgeHarness({ config: {}, files: {} });
  try {
    h.setMode('reserved2');
    return await fn(h);
  } finally {
    await h.close();
  }
}

// 尺寸照真机来：5641 总量 / 2055 人格 / 610 最近聊天记录 / 118 候选 / 2786 记忆
// 另有 live（刚才这一会儿）——真机 116~243 字，**不是** recent 那一档（见下方口径钉子）
const REAL = { base: 5641, role: 2055, live: 243, recentChat: 610, review: 118, memory: 2786, recall: 0 };

test('真机尺寸：新进程首轮按日界基线必打一行，但不算违规', async () => {
  // 12-12 改口径：core 加了「跨天首轮给一个日基线」（shouldLogPromptBudget 的 day-baseline），
  // 桥接传真实 localDayKey + 上次打点日；刚重启时上次为空 → 首轮必打。
  // 这条以前写的是「普通轮次不该落盘」，那是日界基线落地前的旧印象——
  // 「同一天里不刷屏」由 core 的 dayKey==lastDayKey 判据守（test-prompt-budget.mjs:213）。
  const out = await withHarness((h) => h.wakeVolumeLineV2(REAL, BUDGET, 3));
  assert.equal(out.log, true, '首轮是日界基线，必须落一行');
  assert.equal(out.reason, 'day-baseline');
  assert.equal(out.over, false);
  assert.match(out.line, /^\[prompt\] total=5641\/14000 persona=36\.4% live=243 recent=610/);
  assert.match(out.line, /review=118 memory=2786/);
  assert.doesNotMatch(out.line, /⚠/, '真机数字不误报——「人格 36.4%」不是违规，总量变小占比自然高');
});

test('人格绝对字数超 3000 → 违规（比例不做硬判据）', async () => {
  const out = await withHarness((h) => h.wakeVolumeLineV2({ ...REAL, role: 3400 }, BUDGET, 3));
  assert.equal(out.over, true);
  assert.match(out.line, /persona 3400>3000/);
});

test('总量顶破 totalChars → 立刻打，不等采样轮次', async () => {
  const out = await withHarness((h) => h.wakeVolumeLineV2({ ...REAL, base: 15000 }, BUDGET, 7));
  assert.equal(out.over, true);
  assert.equal(out.log, true);
  assert.match(out.line, /total 15000>14000/);
});

test('没超阈值的第 20 轮照样打一行（这是基线，不是刷屏）', async () => {
  const out = await withHarness((h) => h.wakeVolumeLineV2(REAL, BUDGET, 20));
  assert.equal(out.log, true);
  assert.match(out.line, /^\[prompt\] total=5641/);
  assert.doesNotMatch(out.line, /⚠/, '采样行本身不带违规标记');
});

test('live 不是 recent：没拼最近聊天记录块就不判 recent（假红钉子）', async () => {
  // 真机症状（2026-12-11）：唤醒提示词里没有「最近聊天记录」块，live（刚才这一会儿）
  // 只有 116~243 字，被塞进 allocations.recent 后每轮都 `⚠ recent 243<500`，
  // 一整天 11 行全红却没有一次是真的。
  const out = await withHarness((h) => h.wakeVolumeLineV2({ ...REAL, live: 243, recentChat: 0 }, BUDGET, 3));
  assert.equal(out.over, false, 'live 再小也不是 recent，不该红');
  assert.match(out.line, /live=243/);
  assert.doesNotMatch(out.line, /recent=/);
  // 真拼了最近聊天记录块且偏短 → 照旧报，别把守卫做成一刀切
  const short = await withHarness((h) => h.wakeVolumeLineV2({ ...REAL, recentChat: 200 }, BUDGET, 3));
  assert.equal(short.over, true);
  assert.match(short.line, /recent 200<500/);
});

test('空/坏输入不炸，也不判成超阈值', async () => {
  const out = await withHarness((h) => [
    h.wakeVolumeLineV2(null, BUDGET, 3),
    h.wakeVolumeLineV2({}, BUDGET, 3),
    h.wakeVolumeLineV2({ base: 0, role: 0 }, BUDGET, 3),
  ]);
  for (const one of out) {
    assert.equal(one.log, false);
    assert.equal(one.over, false);
    assert.equal(one.line, '');
  }
});

test('桥接里不许再养第二套体积判据（判据只在 core）', () => {
  const src = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  assert.match(src, /promptBudgetDigest\(/);
  assert.match(src, /shouldLogPromptBudget\(/);
  assert.doesNotMatch(src, /体积顶破上限/, '第一版自写的判据行已撤，别再长回来');
});
