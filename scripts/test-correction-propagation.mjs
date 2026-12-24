import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { currentMemoryRecords, isSupersededMemory } from '../core/correction-state.js';
import { aggregateValence } from '../core/liking.js';
import { predictAffect } from '../core/predict-affect.js';
import { recallFor } from '../core/recall-purpose.js';
import { rerankRecall } from '../core/recall-rerank.js';
import { sleepConsolidate, normalizeConsolidationConfig } from '../core/memory-consolidation.js';
import { cognize } from '../core/mind-model.js';
import { collectEmotionJudgeQueue, correctMemoryRecord, createEmptyCard, normalizeCard, refineEmotionWeights, touchMemories } from '../core/memory-card.js';
import { renderMemoryCard } from '../core/memory-card.js';
import { queryCore } from '../core/core-terminal.js';

const old = {
  id: 'old-negative', text: '主人答应的事没做到，我很难过', weight: 8, weight0: 8,
  confidence: 0.475, correctedAt: 100, corrections: [{ at: 100, note: '事实记错' }],
  tags: ['owner'], eLabel: '负面', eValenceNeg: 0.9, eIntensity: 0.8, stage: 'long',
};
const revision = {
  id: 'fix-old-negative', text: '主人那天只是迟到了，并非失约', source: 'correction', corrects: old.id,
  weight: 6, weight0: 6, confidence: 1, tags: ['owner'], eLabel: '中性',
  eValencePos: 0, eValenceNeg: 0, eIntensity: 0, stage: 'long',
};
const records = [old, revision];

test('纠正后的旧记录保留原文，但不再进入当前判断候选', () => {
  assert.equal(isSupersededMemory(old, records), true);
  assert.equal(isSupersededMemory(revision, records), false);
  assert.deepEqual(currentMemoryRecords(records).map((r) => r.id), [revision.id]);
  assert.equal(old.text, '主人答应的事没做到，我很难过');
  const chained = [
    { id: 'chain-a', text: '旧错误' },
    { id: 'chain-b', source: 'correction', corrects: 'chain-a', text: '第一次修正' },
    { id: 'chain-c', source: 'correction', corrects: 'chain-b', text: '再次修正' },
  ];
  assert.deepEqual(currentMemoryRecords(chained).map((r) => r.id), ['chain-c']);
  const noteOnlyChild = { id: 'chain-b', source: 'correction', corrects: 'chain-a', correctedAt: 200, corrections: [{ at: 200, note: '再次纠正' }] };
  assert.deepEqual(currentMemoryRecords([chained[0], noteOnlyChild]), []);
  const markedWithoutId = { correctedAt: 100, corrections: [{ at: 100 }] };
  assert.equal(isSupersededMemory(markedWithoutId, []), true);
  assert.deepEqual(currentMemoryRecords([markedWithoutId]), []);
  assert.ok(!renderMemoryCard({ records }, { platform: 'qq' }).includes(old.text));
  const terminal = queryCore({ message: '主人答应的事没做到', card: { records }, config: {
    enabled: true,
    predict: { enabled: true, topK: 10 },
    liking: { enabled: true },
  } });
  assert.ok(!terminal.memories.some((item) => item.id === old.id));
});

test('好感与情绪预测只使用纠正后的当前记录', () => {
  const liking = aggregateValence(records, { minStrength: 0 });
  assert.ok(!liking.evidence.some((r) => r.id === old.id));
  assert.equal(liking.count, 0, 'neutral correction is intentionally not a liking vote');
  const replacement = { ...revision, eLabel: '正面', eValencePos: 0.7, eIntensity: 0.5 };
  const affect = predictAffect('', [old, replacement], { topK: 10 });
  assert.deepEqual(affect.evidence.map((r) => r.id), [replacement.id]);
});

test('常规目的回想与重排不返回旧记录，正确记录仍可返回', () => {
  assert.deepEqual(recallFor('answer', records).map((r) => r.id), [revision.id]);
  const mind = cognize('主人答应的事没做到', 'answer', records, null, 'owner');
  assert.ok(!mind.recalledRefs.some((r) => r.text === old.text));
  const out = rerankRecall({
    query: '主人答应的事没做到', records,
    config: { enabled: true, topN: 5, minRelevance: 0 },
  });
  assert.ok(out.picks.every((pick) => pick.rec.id !== old.id));
  const outsideTopN = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `filler-${i}`, weight: 20 - i, text: `填充记录${i}` })),
    { ...old, correctedAt: undefined, corrections: undefined },
    revision,
  ];
  assert.ok(!currentMemoryRecords(outsideTopN).some((r) => r.id === old.id));
  assert.ok(currentMemoryRecords(outsideTopN).some((r) => r.id === revision.id));
});

test('睡眠重放不再抬高旧记录权重或置信度', () => {
  const cfg = normalizeConsolidationConfig({ enabled: true, replayTopN: 0, replayTheta: 1 });
  const out = sleepConsolidate(records, cfg, 200);
  const afterOld = out.records.find((r) => r.id === old.id);
  const afterRevision = out.records.find((r) => r.id === revision.id);
  assert.deepEqual(afterOld, old, '审计用旧记录不被睡眠重放或情绪剥离改写');
  assert.ok(afterRevision.confidence >= revision.confidence);
});

test('对话命中不会给纠正后的旧记录记复习或回冲', () => {
  const card = { records: [{ ...old }, { ...revision }] };
  const before = { ...card.records[0] };
  touchMemories(card, '主人答应的事没做到，我很难过', 300, {
    metacognition: { enabled: true },
    emotionWeight: { recharge: { enabled: true, r: 0.8 } },
  });
  assert.deepEqual(card.records[0], before);
});

test('仅说明纠正也立即退出常规判断，原文与纠正史仍可审计', async () => {
  const card = { records: [{ ...old }] };
  card.records[0].eSource = 'rule';
  const beforeCorrections = card.records[0].corrections.length;
  const result = correctMemoryRecord(card, old.id, { note: '这条事实记错了', now: 400 });
  assert.equal(result.ok, true);
  assert.equal(currentMemoryRecords(card.records).length, 0);
  assert.equal(card.records[0].text, old.text);
  assert.equal(card.records[0].corrections.length, beforeCorrections + 1);
  const afterFirst = card.records[0].confidence;
  const retry = correctMemoryRecord(card, old.id, { note: '这条事实记错了', now: 401 });
  assert.equal(retry.reason, 'already-corrected');
  assert.equal(card.records[0].confidence, afterFirst);
  assert.equal(card.records[0].corrections.length, beforeCorrections + 1);
  assert.ok(!collectEmotionJudgeQueue(card, { emotionWeight: { enabled: true, refineEnabled: true, refineBatch: 50 } }, 500).some((item) => item.id === old.id));
  const forcedQueue = [{ id: old.id, text: old.text }];
  const beforeLabel = card.records[0].eLabel;
  await refineEmotionWeights(card, forcedQueue, { emotionWeight: { enabled: true } }, 600);
  assert.equal(card.records[0].eLabel, beforeLabel, '即使旧队列残留，执行前守卫也不改审计记录');
});

test('重复相同纠正请求幂等返回既有替代记录', () => {
  const card = { records: [{ ...old }] };
  const request = { note: '事实更正', correctedText: '主人那天只是迟到了', now: 700 };
  const first = correctMemoryRecord(card, old.id, request);
  const count = card.records.length;
  const corrections = card.records.find((r) => r.id === old.id).corrections.length;
  const second = correctMemoryRecord(card, old.id, { ...request, now: 701 });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.reason, 'already-corrected');
  assert.equal(card.records.length, count);
  assert.equal(card.records.find((r) => r.id === old.id).corrections.length, corrections);
});

test('replacement rejected by duplicate/capacity is atomic and reports failure', () => {
  const source = { ...old };
  const correctionId = `fix_${createHash('sha1').update(`${old.id}|事实更正|重复纠正事实`).digest('hex').slice(0, 24)}`;
  const duplicate = {
    id: correctionId, source: 'correction', sourceId: `correction:${correctionId}`, corrects: old.id, text: '重复纠正事实',
    title: '重复纠正事实', speaker: '我', weight: 1, createdAt: new Date(500).toISOString(),
    tags: [], platform: 'qq', scope: 'qq', conversationKey: '',
  };
  const card = { records: [source, duplicate], stats: {}, meta: {} };
  const snapshot = JSON.stringify(card);
  const result = correctMemoryRecord(card, old.id, {
    note: '事实更正', correctedText: duplicate.text, now: 500,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'replacement-write-failed');
  assert.equal(JSON.stringify(card), snapshot, '失败不得留下半完成纠正');
});

test('真实纠正入口生成正权重中性替代记录并防止补判覆盖', () => {
  const card = createEmptyCard(500);
  card.records.push({
    ...old, id: 'real-old', target: 'owner', source: 'qq-owner',
    createdAt: new Date(100).toISOString(), lastSeenAt: new Date(100).toISOString(),
    weight: 3, weight0: 3,
  });
  const result = correctMemoryRecord(card, 'real-old', {
    note: '事实更正', correctedText: '主人那天只是迟到了，不是失约', now: 600,
  });
  assert.equal(result.ok, true);
  const replacement = card.records.find((r) => r.id === result.revisionId);
  assert.ok(replacement);
  assert.ok(replacement.weight > 0 && replacement.weight0 > 0);
  assert.equal(replacement.eLabel, '中性');
  assert.equal(replacement.eSource, 'correction');
  assert.ok(!collectEmotionJudgeQueue(card, { emotionWeight: { enabled: true, refineEnabled: true, refineBatch: 50 } }, 700).some((item) => item.id === replacement.id));
  const reloaded = normalizeCard(JSON.parse(JSON.stringify(card)));
  const reloadReplacement = reloaded.records.find((r) => r.id === result.revisionId);
  assert.ok(reloadReplacement.weight > 0 && reloadReplacement.weight0 > 0);
  assert.equal(reloadReplacement.eSource, 'correction');
  assert.ok(rerankRecall({ query: '主人迟到', records: [reloadReplacement], config: { enabled: true, topN: 3, minRelevance: 0 } }).picks.length > 0);
  assert.equal(predictAffect('', [reloadReplacement], { topK: 3 }).count, 1);
  assert.equal(sleepConsolidate([reloadReplacement], normalizeConsolidationConfig({ enabled: true, replayTopN: 0, replayTheta: 0.5 }), 800).replayed, 1);
});
