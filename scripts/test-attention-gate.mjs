import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionFactors, attentionImportance, attentionGate, DEFAULT_ATTENTION_WEIGHTS } from '../src/attention-gate.js';

const sim = (a, b) => (a === b ? 1 : 0);

test('7 因子分别计算：显著性/流新异/威胁/情绪共振/情景/好感/启动', () => {
  const f = attentionFactors({
    event: { text: 'x', novelty: 1, surprise: 1, eIntensity: 1, eRelevance: 1, eValencePos: 0.5, eValenceNeg: 0.5 },
    stream: [{ text: 'y' }],
    V_cur: 0.6,
    ctx: 'x',
    likingNet: -0.4,
    recent: [{ text: 'x' }],
    similarity: sim,
  });
  const w = DEFAULT_ATTENTION_WEIGHTS;
  assert.equal(f.salience, w.wNovelty + w.wSurprise + w.wIntensity + w.wRelevance, '全满→显著性=各系数和');
  assert.equal(f.streamNovelty, 1, '与流内都不同 → 新异=1');
  assert.equal(f.threat, 0.5, '威胁=Vn');
  assert.equal(f.emotionResonance, 0.5 * 0.6 + 0.5 * 0, 'V⁺·Vcp + V⁻·Vcn');
  assert.equal(f.context, 1, '与情景相同');
  assert.equal(f.liking, 0.4, '|net|');
  assert.equal(f.priming, 1, '与最近检索相同');
});

test('加权重要性 = 各因子×系数之和', () => {
  const factors = { salience: 1, streamNovelty: 0.5, threat: 0.2, emotionResonance: 0.8, context: 0.3, liking: 0.4, priming: 0.1 };
  const w = DEFAULT_ATTENTION_WEIGHTS;
  const expect = w.salience * 1 + w.streamNovelty * 0.5 + w.threat * 0.2 + w.emotionResonance * 0.8 + w.context * 0.3 + w.liking * 0.4 + w.priming * 0.1;
  assert.equal(attentionImportance(factors, w), expect);
});

test('importance ≥ theta 才进短期记忆', () => {
  const high = attentionGate({ event: { text: 'x', novelty: 1, surprise: 1, eIntensity: 1, eRelevance: 1, eValenceNeg: 1 } }, { theta: 0.5, weights: DEFAULT_ATTENTION_WEIGHTS });
  assert.equal(high.attended, true);
  const low = attentionGate({ event: { text: 'x', novelty: 0, surprise: 0, eIntensity: 0, eRelevance: 0 } }, { theta: 0.5 });
  assert.equal(low.attended, false);
});

test('默认相似度 textSimilarity 可跑（无注入不崩）', () => {
  const g = attentionGate({ event: { text: '今天天气很好', eIntensity: 0.6, eValencePos: 0.5 }, V_cur: 0.4, ctx: '天气' });
  assert.ok(Number.isFinite(g.importance));
  assert.ok('attended' in g);
});
