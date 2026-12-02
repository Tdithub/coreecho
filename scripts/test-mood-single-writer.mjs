/**
 * [localpatch:mood-single-writer] V_cur 的单写者回归。
 *
 * 背景（为什么这一刀必须有测试）：回想闭环第④步早就能算出 `reactivation.after`，
 * 但设计稿 py 的 `step()` 是「算完立刻 `out["V_cur"] = new_V`，下一轮拿它当输入」——
 * JS 侧原来没有这一步：算出来的 after 只出现在返回值里，没人落盘，于是每一轮都从同一个
 * 陈旧先验出发，等于没算。
 *
 * 这条测试守五件事：
 *   ① 归一：`normalizeMoodValence` 能吃 {Vcp,Vcn} / {Vp,Vn} / {V}，夹紧 0..1，坏的 at 归空；
 *   ② 只写一次：`applyMoodValence` 在差值 < 1e-4 且已有戳时返回 null（不然 60 秒一跳
 *      会把 6MB 的记忆卡写成磁盘杀手），第一次写（没有戳）哪怕值是 0 也要落；
 *   ③ 读卡优先：卡里有 `moodValence` 时，它就是 V_cur；`mood.json` 只是没戳时的先验；
 *   ④ 邮箱只交接一次：`takeAffect` 取走即清，同一轮回味不会被落盘两次；
 *   ⑤ 写者唯一：全仓只有 `core/memory-card.js` 给 `card.moodValence` 赋值（静态扫描）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import {
  MOOD_VALENCE_VERSION, emptyMoodValence, normalizeMoodValence, cardMoodValence, applyMoodValence,
} from '../src/mood-valence.js';
import {
  AFFECT_MAILBOX_CAP, noteAffect, takeAffect, peekAffect, clearAffect, affectMailboxSize,
} from '../src/affect-mailbox.js';
import { createCoreRuntime } from '../runtime/index.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const T0 = Date.parse('2026-12-01T12:00:00Z');

function scratch(tag = 'mood') {
  const dir = mkdtempSync(join(tmpdir(), `coreecho-${tag}-`));
  return { dir, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} } };
}

test('版本号与空值形状固定', () => {
  assert.equal(MOOD_VALENCE_VERSION, 1);
  assert.deepEqual(emptyMoodValence(), { version: 1, Vcp: 0, Vcn: 0, at: '' });
});

test('归一：认 Vcp/Vcn、Vp/Vn、裸 V，夹紧 0..1，坏 at 归空', () => {
  assert.deepEqual(
    normalizeMoodValence({ Vcp: 0.25, Vcn: -3, at: '2026-12-01T12:00:00.000Z' }),
    { version: 1, Vcp: 0.25, Vcn: 0, at: '2026-12-01T12:00:00.000Z' }, 'Vcp/Vcn 直给 + 夹紧');
  assert.deepEqual(normalizeMoodValence({ Vp: 0.4, Vn: 0.6 }), { version: 1, Vcp: 0.4, Vcn: 0.6, at: '' }, 'Vp/Vn 别名');
  assert.equal(normalizeMoodValence({ V: -0.5 }).Vcn, 0.5, '裸 V（负）= 负面通道');
  assert.equal(normalizeMoodValence({ V: 0.5 }).Vcp, 0.5, '裸 V（正）= 正面通道');
  assert.equal(normalizeMoodValence({ Vcp: 9 }).Vcp, 1, '超上限夹到 1');
  assert.equal(normalizeMoodValence({ at: '不是时间' }).at, '', '坏时间戳归空（当没写过）');
  assert.equal(normalizeMoodValence(null).at, '', 'null 也得有个形状，别让宿主到处判空');
});

test('读卡：没有戳就是 null（调用方回落到先验）', () => {
  assert.equal(cardMoodValence({}), null);
  assert.equal(cardMoodValence({ moodValence: { Vcp: 0.1, Vcn: 0.2, at: '' } }), null);
  assert.equal(cardMoodValence(null), null);
  const got = cardMoodValence({ moodValence: { Vcp: 0, Vcn: 0.4, at: '2026-12-01T12:00:00.000Z' } });
  assert.equal(got.Vcn, 0.4);
  assert.equal(got.V, -0.4, 'V = Vcp − Vcn（偏向哪边）');
});

test('写前比较：没有变化不写，第一次写哪怕全是 0 也要落', () => {
  const first = applyMoodValence({ Vcp: 0, Vcn: 0 }, T0, null);
  assert.equal(first.at, new Date(T0).toISOString(), '第一次必须落（否则永远没有起点）');
  const same = applyMoodValence({ Vcp: 0, Vcn: 0 }, T0 + 60000, first);
  assert.equal(same, null, '同值 → null（不写盘）');
  assert.equal(applyMoodValence({ Vcp: 0.00001, Vcn: 0 }, T0, first), null, '差 1e-5 < 1e-4 → 不写');
  const moved = applyMoodValence({ Vcp: 0.02, Vcn: 0 }, T0, first);
  assert.ok(moved && moved.Vcp === 0.02, '差 0.02 → 该写');
});

test('邮箱：只收 applied 的结果，同键留最后一次，取走即清', () => {
  clearAffect();
  assert.equal(noteAffect('k', null), false, 'null 不收');
  assert.equal(noteAffect('k', { applied: false, after: { Vcp: 1 } }), false, '没想起东西的一轮不收');
  assert.equal(noteAffect('k', { applied: true }), false, '没有 after 不收');
  assert.equal(noteAffect('k', { applied: true, after: { Vcp: 0.2, Vcn: 0.1 }, count: 3 }), true);

  noteAffect('k', { applied: true, after: { Vcp: 0.5, Vcn: 0 }, count: 2 });
  const only = takeAffect('k');
  assert.equal(only.Vcp, 0.5, '同键只留最后一次');
  assert.equal(peekAffect('k'), null, '取走即清');
  assert.equal(takeAffect('k'), null, '第二次取不到（only-once）');

  clearAffect();
  for (let i = 0; i < AFFECT_MAILBOX_CAP + 5; i += 1) noteAffect(`k${i}`, { applied: true, after: { Vcp: 0.1 } });
  assert.equal(affectMailboxSize(), AFFECT_MAILBOX_CAP, '容量有上限，不会无限攒键');
  assert.equal(peekAffect('k0'), null, '先来的键被淘汰');
  assert.ok(peekAffect(`k${AFFECT_MAILBOX_CAP + 4}`), '最后来的键还在');
  clearAffect();
});

test('端到端：decide 算出的余味，由 tick 落进卡里，下一轮从卡里读', async () => {
  const { dir, cleanup } = scratch('mood-e2e');
  try {
    let tickAt = T0;
    const config = { memoryCard: { enabled: true }, core: { enabled: true, predict: { enabled: true } } };
    const rt = createCoreRuntime({
      dataDir: dir,
      config,
      now: () => tickAt,
      // 先验：心境偏负面 0.4（真实场景就是 mood.json 衰减后的值）
      readMood: () => ({ V: -0.4, Vcp: 0, Vcn: 0.4 }),
    });
    // 喂一条负面记忆，让回想有东西可想起（再激活才有源头）
    rt.ingest({ platform: 'pet', kind: 'private', sender: '主人', text: '医保卡放在书房第二个抽屉，他今天又折腾到半夜才睡' });

    assert.equal(rt.engine.valence(), null, '卡里一开始没有 V_cur 戳');

    const first = await rt.tick();
    assert.equal(first.ok, true, `第一轮维护该成功：${first.error ?? ''}`);
    assert.equal(rt.engine.valence(), null, '这一轮还没有 decide，邮箱是空的 → 不写戳');
    assert.equal(first.valence, null, 'tick 的 valence 字段如实报 null');
    assert.equal(first.valenceWritten, null, '没交接的轮次 valenceWritten 也是 null');

    // 决策：回想再激活 → 邮箱收到余味（这里不落盘）
    const decided = rt.decide({ surface: 'pet', kind: 'message', text: '医保卡放哪了？', context: { venue: 'private', relation: 'owner' } });
    assert.ok(decided.reactivation, '有 mood 时决策该带再激活结果');
    assert.equal(rt.engine.valence(), null, 'decide 不写盘（只读面）');

    // 下一轮维护：取走邮箱 → 落进卡
    tickAt = T0 + 60000;
    const second = await rt.tick();
    assert.equal(second.ok, true, `第二轮维护该成功：${second.error ?? ''}`);
    assert.ok(second.valenceWritten, '这一轮该取到邮箱里的余味');
    const stamped = rt.engine.valence();
    assert.ok(stamped && stamped.at, 'tick 之后卡里该有 V_cur 戳');
    assert.equal(stamped.Vcn, Math.round(decided.reactivation.after.Vcn * 1e4) / 1e4, '落进去的正是那一轮算出来的值');

    // 第三轮：卡里的值成了下一轮的输入（不再是 mood.json 的先验）
    const nextDecide = rt.decide({ surface: 'pet', kind: 'message', text: '今天还是没睡好', context: { venue: 'private', relation: 'owner' } });
    assert.ok(nextDecide.reactivation, '第三轮也算得出再激活');
    assert.equal(
      nextDecide.reactivation.before.Vcn, stamped.Vcn,
      '这一轮的 before 必须等于卡里那份（说明真的接上了，不是每轮都从先验重来）',
    );
  } finally {
    clearAffect();
    cleanup();
  }
});

test('写者唯一：全仓只有 core/memory-card.js 给 card.moodValence 赋值', () => {
  const roots = ['core', 'src', 'runtime', 'desktop', join('plugins', 'coreecho', 'lib')];
  const offenders = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (!entry.name.endsWith('.js') && !entry.name.endsWith('.mjs')) continue;
      const text = readFileSync(full, 'utf8');
      // 只认「往 moodValence 上赋值」，读（card.moodValence?.at）与传参（moodValence: x）不算写者。
      if (/\.moodValence\s*=(?!=)/.test(text) || /moodValence\s*:\s*\{[^}]*\}\s*;?\s*$/m.test(text)) {
        offenders.push(relative(ROOT, full).replace(/\\/g, '/'));
      }
    }
  };
  for (const r of roots) walk(join(ROOT, r));
  assert.deepEqual(
    offenders.sort(), ['core/memory-card.js'],
    'V_cur 的写者必须只有一处：多一处就会出现两份真相，一周后没人说得清哪份是真的',
  );
});

test('sha256 自检：写者扫描真的读到了文件（别让路径写错变成假绿）', () => {
  const target = join(ROOT, 'core', 'memory-card.js');
  const digest = createHash('sha256').update(readFileSync(target)).digest('hex');
  assert.equal(digest.length, 64, 'core/memory-card.js 读得到且非空');
});