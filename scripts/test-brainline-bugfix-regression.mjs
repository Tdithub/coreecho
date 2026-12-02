// 三个真 bug 的缺陷驱动回归（defect-driven regression）：
// 这些用例必须用「会触发原 bug 的输入」，否则测试等于没写。
//   BUG 1: V 有符号量被 clamp01 抹平负效价 → mood 共振 0.9 掉到 0.3
//          触发输入：负 V 的记忆 + 负心境（V=-0.9）
//   BUG 2: seed 的 ts 用 createdAt → 三个月前的记忆进 3 天窗立刻被逐出，导入白导
//          触发输入：createdAt 是 90 天前的记忆卡记录
//   BUG 3: forever 模板串里 seq++ → SyntaxError: Missing } in template expression
//          触发输入：模块能 import 且能连续 remember 多次（id 自增）
// 运行：node scripts/test-brainline-bugfix-regression.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBrainline } from '../src/brainline.js';
import { perceive } from '../src/perceive.js';
import { createForever, FOREVER_VERSION } from '../src/forever.js';

let pass = 0;
const ok = (cond, label) => { assert.ok(cond, label); pass += 1; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bugfix-'));
const DAY = 24 * 3600 * 1000;
const T0 = 1795249980000; // 2026-11-21 附近的假时钟
const cleanup = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } };

// ══ BUG 1：负效价不能被 clamp01 抹平 ═════════════════════════════════════════
// 原 bug：normalizeE / normalizeEmotion 里 V 用了 clamp01 → 负 V 全变 0 →
//         brainline 的 mood = 1 - |e.V - moodV|，两个 -0.9 本该共振 1.0，
//         结果 e.V 被抹成 0，mood = 1 - |0 - (-0.9)| = 0.1（旧注释写 0.3，同向大幅衰减）。
{
  // 1a) perceive 层：负效价透传
  const p = perceive(
    { surface: 'qq', text: '我今天真的很难过', venue: 'private', ts: T0 },
    { emotion: { V: -0.9, Vneg: 0.9, A: 0.6, I: 0.8 }, history: {}, now: T0 },
  );
  ok(p.emotion.V === -0.9, `perceive 负 V 不被抹平（实际 ${p.emotion.V}）`);
  ok(p.emotion.Vpos === 0 && p.emotion.Vneg === 0.9, 'perceive Vpos/Vneg 分量正确');

  // 1b) brainline 层：负 V + 负心境 → mood 高位共振（这是原 bug 的直接触发场景）
  //     走真实链路：perceive(raw, {emotion}) → ingest(perceived, {mood})
  const bl = createBrainline({ file: '', now: () => T0, config: { enabled: true } });
  const perceived1 = perceive(
    { surface: 'qq', kind: 'message', venue: 'private', text: '我今天真的很难过', ts: T0 },
    { emotion: { V: -0.9, Vneg: 0.9, A: 0.6, I: 0.8 }, history: {}, now: T0 },
  );
  const rec = bl.ingest(perceived1, { mood: { V: -0.9 } });
  ok(rec.e.V === -0.9, `brainline 负 V 不被抹平（实际 ${rec.e.V}）`);
  ok(rec.attn.factors.mood === 1, `负效价同向共振 mood=1（实际 ${rec.attn.factors.mood}，原 bug 会掉到 0.1）`);

  // 1c) 反例：负 V 记忆 + 正心境 → mood 低位（证明不是永远满分）
  const perceived2 = perceive(
    { surface: 'qq', kind: 'message', venue: 'private', text: '失落', ts: T0 + 1000 },
    { emotion: { V: -0.9, Vneg: 0.9 }, history: {}, now: T0 + 1000 },
  );
  const rec2 = bl.ingest(perceived2, { mood: { V: 0.9 } });
  ok(rec2.attn.factors.mood === 0, `负记忆+正心境完全相反 mood=0（实际 ${rec2.attn.factors.mood}）`);

  // 1d) 旧字段 eValencePos/Neg 也要能推出负 V
  const perceived3 = perceive(
    { surface: 'qq', kind: 'message', venue: 'private', text: '难受', ts: T0 + 2000 },
    { emotion: { eValencePos: 0.05, eValenceNeg: 0.8, eArousal: 0.4 }, history: {}, now: T0 + 2000 },
  );
  const rec3 = bl.ingest(perceived3, { mood: { V: -0.75 } });
  ok(Math.abs(rec3.e.V - (-0.75)) < 1e-9, `旧字段推负 V（实际 ${rec3.e.V}）`);
  ok(rec3.attn.factors.mood === 1, '旧字段负 V 共振正确');
}

// ══ BUG 2：seed 不能用 createdAt 当 ts（三个月前记忆会被 3 天窗逐出）═════════
{
  const seedFile = path.join(tmp, 'seed-bug.jsonl');
  const now = () => T0;
  const bl = createBrainline({ file: seedFile, now, config: { enabled: true, seedMax: 10 } });
  const oldCard = {
    records: [
      {
        id: 'mem_old_90d', pinned: true, importance: 95,
        text: '三个月前和主人的约定',
        createdAt: new Date(T0 - 90 * DAY).toISOString(),
      },
    ],
  };
  const res = bl.seed({ records: oldCard.records });
  ok(res.added === 1, '90 天前的置顶记忆被导入');
  const seeded = bl.recent({ limit: 10 })[0];
  ok(seeded.ts === T0, `seed ts = 导入时刻（实际 ${seeded.ts}，原 bug 会用 90 天前的 createdAt）`);
  ok(seeded.ref.originalAt === oldCard.records[0].createdAt, 'createdAt 存进 ref.originalAt 不丢');
  // 关键：经过一次 prune（3 天窗）后这条必须还在
  const removed = bl.prune({ now: () => T0 });
  ok(removed === 0, `prune 后 90 天前种子仍在（移除 ${removed}，原 bug 会立刻被逐出）`);
  ok(bl.recent({ limit: 10 }).length === 1, '导入没白导：种子还在脑线里');
  // 跨实例重载也保留
  const bl2 = createBrainline({ file: seedFile, now, config: { enabled: true } });
  ok(bl2.recent({ limit: 10 }).length === 1, '跨实例重载种子仍在');
}

// ══ BUG 3：forever 的 seq++ 模板串语法 + id 自增 ═══════════════════════════════
{
  // 能 import 到 FOREVER_VERSION 本身就证明模块无 SyntaxError（原 bug 会 import 失败）
  ok(FOREVER_VERSION === 1, 'forever 模块可导入（无模板串语法错误）');
  const fvFile = path.join(tmp, 'forever-bug.jsonl');
  const fv = createForever({ file: fvFile, now: () => T0 });
  const r1 = fv.remember({ text: '永远记得这件事', who: '主人' });
  const r2 = fv.remember({ text: '还有这一件也不能忘', who: '主人' });
  const r3 = fv.remember({ text: '第三件', who: '主人' });
  ok(r1.ok && r2.ok && r3.ok, '连续三次 remember 都成功（seq++ 正常运行）');
  const ids = new Set([r1.entry.id, r2.entry.id, r3.entry.id]);
  ok(ids.size === 3, `id 三次都不同（自增正常，实际 ${[...ids].join(',')}）`);
  ok(/^fv_/.test(r1.entry.id), `id 前缀 fv_（实际 ${r1.entry.id}）`);
  ok(fv.listForever().length === 3, '落盘后 listForever 读到三条');
  // 显式忘掉 + 审计
  ok(fv.forgetForever(r2.entry.id, { by: 'she', why: '她说不用记了' }).ok, 'forgetForever 成功');
  ok(fv.listForever().length === 2, '忘掉后只剩两条');
  ok(fs.existsSync(fvFile), 'forever.jsonl 已落盘');
}

cleanup();
console.log(`brainline bugfix regression OK (${pass} assertions)`);
