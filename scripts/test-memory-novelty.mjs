#!/usr/bin/env node
/**
 * 记忆「新颖值」+「长期记忆也衰减」的契约测试（2026-12-07 用户要求）。
 *
 * 覆盖四件事：
 *   1. 入库即算 novelty（0~1），并标 noveltySource='ingest'；
 *   2. 重复内容 → novelty 低；全新内容 → novelty 高；空文本 → null；
 *   3. ensureNovelty 给老记录回填（source='backfill'），幂等、按 chunk 分批；
 *   4. pinned / marked 也进衰减循环（旧实现是整条跳过 = 权重永远冻结），
 *      但 permanent 分支保证它「可以淡、永远不会被遗忘」（状态恒 active、权重不低于 permanentFloor）。
 *
 * 为什么第 4 条要钉住：用户原话「让长期记忆也有衰减」——如果哪天有人把 `if (record.pinned) continue;`
 * 加回去，这条会立刻红，而不是等线上发现「她永远忘不掉 11 月的寒暄」。
 */
import assert from 'node:assert';
import {
  createEmptyCard, addMemoryRecord, ensureNovelty, noveltyOfInbox,
  refreshForgetting, normalizeMemoryCardConfig,
} from '../core/memory-card.js';
import { stepForgetting, DEFAULT_FORGETTING_CONFIG } from '../core/forgetting-curve.js';

const NOW = Date.parse('2026-12-07T12:00:00+08:00');
const DAY = 86400000;
let pass = 0;
let fail = 0;
const test = (name, fn) => {
  try {
    fn();
    pass += 1;
    console.log(`✔ ${name}`);
  } catch (error) {
    fail += 1;
    console.error(`✖ ${name}`);
    console.error(`  ${error?.message || error}`);
  }
};

test('入库即算新颖值：重复内容 → 低，全新内容 → 高', () => {
  const card = createEmptyCard(NOW);
  const cfg = normalizeMemoryCardConfig({});
  const first = addMemoryRecord(card, { text: '今天在群里讨论守望先锋的联动皮肤', conversationKey: 'group:1' }, cfg, NOW);
  assert.equal(first.added, true);
  assert.ok(Number.isFinite(first.record.novelty), '入库必须落 novelty');
  assert.equal(first.record.noveltySource, 'ingest');
  assert.ok(first.record.novelty >= 0 && first.record.novelty <= 1, `novelty 必须在 0~1：${first.record.novelty}`);

  // 同一句话再说一遍：与刚存的那条高度相似 → novelty 应该很低
  const again = addMemoryRecord(card, { text: '今天在群里讨论守望先锋的联动皮肤', conversationKey: 'group:1' }, cfg, NOW + 1000);
  const lowNovelty = noveltyOfInbox({ text: '今天在群里讨论守望先锋的联动皮肤', conversationKey: 'group:1' }, card);
  assert.ok(lowNovelty != null && lowNovelty < 0.3, `重复内容的新颖值应低，实得 ${lowNovelty}`);

  // 完全不相干的新话题 → 高
  const fresh = noveltyOfInbox({ text: '明天要去医院复查牙', conversationKey: 'group:1' }, card);
  assert.ok(fresh != null && fresh > 0.5, `新话题的新颖值应高，实得 ${fresh}`);
  assert.ok(again, '为保持 lint 有用，引用一次 again');
});

test('空文本没有新颖值（不编造）', () => {
  assert.equal(noveltyOfInbox({ text: '   ' }, createEmptyCard(NOW)), null);
});

test('ensureNovelty：回填老记录，标 backfill，幂等，按 chunk 分批', () => {
  const card = createEmptyCard(NOW);
  // 造 5 条「老记录」：直接把 novelty 抹成 null，模拟历史数据
  for (let i = 0; i < 5; i += 1) {
    const r = addMemoryRecord(card, { text: `历史记录第 ${i} 条，说点不一样的事 ${i * 7}`, conversationKey: 'g:1' }, normalizeMemoryCardConfig({}), NOW + i * 1000);
    r.record.novelty = null;
    r.record.noveltySource = '';
  }
  const first = ensureNovelty(card, {}, NOW, { chunk: 2, window: 10 });
  assert.equal(first.changed, 2, `一批只补 chunk 条，实得 ${first.changed}`);
  assert.ok(first.remaining > 0, '应该还有剩余');
  // 同 core 的坑：Number(null) === 0 且是有限数，必须先判 null/空串
  const filled = card.records.filter((r) => r.novelty != null && r.novelty !== '' && Number.isFinite(Number(r.novelty)));
  assert.equal(filled.length, 2);
  assert.ok(filled.every((r) => r.noveltySource === 'backfill'), '回填要标 backfill，与真实入库值区分');

  const second = ensureNovelty(card, {}, NOW, { chunk: 10, window: 10 });
  assert.equal(second.changed, 3, `第二批补完剩下的 3 条，实得 ${second.changed}`);
  assert.equal(second.remaining, 0);
  // 幂等：再跑一次没有任何变化
  const third = ensureNovelty(card, {}, NOW, { chunk: 10, window: 10 });
  assert.equal(third.changed, 0, '已有值的不再重算');
});

test('长期记忆也衰减：pinned 会掉权重，但永远 active 且不低于 permanentFloor', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const rec = { weight: 5, pinned: true, eIntensity: 0, eLabel: '中性', fadeStreak: 0, forgetState: 'active' };
  const step = stepForgetting(rec, { ageDays: 3650, steps: 3650 }, cfg);
  assert.equal(step.permanent, true);
  assert.ok(step.weight < 5, `pinned 必须也会衰减（旧实现被整条跳过），实得 ${step.weight}`);
  assert.ok(step.weight >= (cfg.permanentFloor ?? 0.12) - 1e-9, `但不能跌破 permanentFloor：${step.weight}`);
  assert.equal(step.state, 'active', 'pinned 永不被遗忘');

  // 与同权重的普通记录比：pinned 掉得慢（permanentDecayFactor 0.35）
  const plain = { weight: 5, eIntensity: 0, eLabel: '中性', fadeStreak: 0, forgetState: 'active' };
  const plainStep = stepForgetting(plain, { ageDays: 3650, steps: 3650 }, cfg);
  assert.ok(plainStep.weight < step.weight, `普通记录应比 pinned 掉得更狠：plain ${plainStep.weight} vs pinned ${step.weight}`);
});

test('refreshForgetting 真跑一遍：pinned 进循环（decayed 计数包含它）', () => {
  const card = createEmptyCard(NOW);
  const cfg = normalizeMemoryCardConfig({ forgetting: { enabled: true, lambda0: 0.02 } });
  const plain = addMemoryRecord(card, { text: '普通的一条', conversationKey: 'g:2', createdAt: NOW - 3 * DAY, lastSeenAt: NOW - 3 * DAY }, cfg, NOW - 3 * DAY);
  const pinned = addMemoryRecord(card, { text: '钉住的一条', conversationKey: 'g:2', pinned: true, createdAt: NOW - 3 * DAY, lastSeenAt: NOW - 3 * DAY }, cfg, NOW - 3 * DAY);
  plain.record.weight = 2;
  pinned.record.weight = 2;
  const stamp = refreshForgetting(card, cfg, NOW);
  assert.equal(stamp.decayed, 2, `两条都该被衰减，实得 ${stamp.decayed}`);
  assert.ok(pinned.record.weight < 2, `pinned 的权重应下降，实得 ${pinned.record.weight}`);
  assert.equal(pinned.record.forgetState, 'active');
});

console.log(`\n${fail === 0 ? '🎉' : '❌'} test-memory-novelty: pass ${pass} / fail ${fail}`);
process.exit(fail === 0 ? 0 : 1);
