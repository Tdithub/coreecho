/**
 * test-recall-purpose.mjs —— src/recall-purpose.js 的单测
 * 覆盖：五目的齐全 / 未知目的回落 / 各目的排序偏置 / 不修改入参。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RECALL_PURPOSES, DEFAULT_PURPOSE_CONFIG, purposeBias, recallFor, inferPurpose } from '../src/recall-purpose.js';
import { DEFAULT_STANCE } from '../src/stance.js';

const recs = [
  { id: 'a', importance: 90, eValencePos: 0.1, eValenceNeg: 0.9, confidence: 0.5, recency: 0.2 }, // 高风险负面
  { id: 'b', importance: 90, eValencePos: 0.9, eValenceNeg: 0.1, confidence: 0.5, recency: 0.2 }, // 高正面
  { id: 'c', importance: 50, eValencePos: 0.5, eValenceNeg: 0.1, confidence: 0.9, recency: 0.9 }, // 高置信高近因
];

test('五种目的齐全，未知目的回落 answer', () => {
  assert.deepEqual([...RECALL_PURPOSES], ['answer', 'decide', 'predict', 'regulate', 'plan']);
  assert.equal(recallFor('chaos', recs)[0].id, recallFor('answer', recs)[0].id);
  assert.ok(DEFAULT_PURPOSE_CONFIG.answer && DEFAULT_PURPOSE_CONFIG.decide, '默认配置含各目的权重');
});

test('decide 风险优先：负面最重的排最前', () => {
  assert.equal(recallFor('decide', recs)[0].id, 'a');
});

test('regulate 正面优先：正效价最高的排最前', () => {
  assert.equal(recallFor('regulate', recs)[0].id, 'b');
});

test('predict 近因优先：recency 最高的排最前', () => {
  assert.equal(recallFor('predict', recs)[0].id, 'c');
});

test('plan 置信优先：confidence 最高的排最前', () => {
  assert.equal(recallFor('plan', recs)[0].id, 'c');
});

test('purposeBias 是纯函数：同输入同输出', () => {
  const a = purposeBias('answer', recs[0]);
  const b = purposeBias('answer', recs[0]);
  assert.equal(a, b);
});

test('不修改入参（数组与元素都不动）', () => {
  const snap = JSON.stringify(recs);
  recallFor('decide', recs);
  assert.equal(JSON.stringify(recs), snap);
});

test('recallFor 作为目的偏置层：combined = base + λ×bias', () => {
  const cands = [
    { id: 'a', score: 0.9, eValenceNeg: 0.9, eValencePos: 0, importance: 50, confidence: 0.5, recency: 0.1 }, // 相关但负面
    { id: 'b', score: 0.5, eValenceNeg: 0.1, eValencePos: 0.9, importance: 50, confidence: 0.5, recency: 0.1 }, // 不相关但正面
  ];
  // λ=0：只看基础分 → 相关的 a 在前
  assert.equal(recallFor('answer', cands, DEFAULT_PURPOSE_CONFIG, { lambda: 0 })[0].id, 'a');
  // decide：风险偏置，a 的负性进一步靠前
  assert.equal(recallFor('decide', cands, DEFAULT_PURPOSE_CONFIG, { lambda: 1.0 })[0].id, 'a');
  // regulate：正面偏置够强时，不相关的 b 超到前面（目的改变排序）
  assert.equal(recallFor('regulate', cands, DEFAULT_PURPOSE_CONFIG, { lambda: 1.0 })[0].id, 'b');
});

test('inferPurpose：从这句话猜「想起记忆要干什么」（纯规则、确定性）', () => {
  const cases = [
    ['我今天好难过，心里堵得慌', 'regulate'],
    ['抱抱我吧', 'regulate'],
    ['最近压力好大，快撑不住了', 'regulate'],
    ['要不要换一份工作', 'decide'],
    ['这两个哪个好一点', 'decide'],
    ['我该不该去', 'decide'],
    ['明天会不会下雨', 'predict'],
    ['这件事以后会怎么发展', 'predict'],
    ['这个周末怎么安排', 'plan'],
    ['下一步怎么办', 'plan'],
    ['你还记得我们上次去的那个地方吗', 'answer'],
    ['', 'answer'],
  ];
  for (const [text, want] of cases) {
    const got = inferPurpose(text);
    assert.equal(got.purpose, want, `「${text}」应判为 ${want}（实际 ${got.purpose}）`);
    assert.ok(RECALL_PURPOSES.includes(got.purpose), '猜出来的目的必须在五目的内');
    assert.equal(inferPurpose(text).purpose, got.purpose, '同名调用必须确定性');
  }
  // 优先级：情绪求助压过决策（「要不要」+「难过」时先安抚）
  assert.equal(inferPurpose('我好难过，要不要去找他').purpose, 'regulate');
});

test('inferPurpose 的审计理由可读（不是 undefined）', () => {
  for (const text of ['我很难过', '要不要买', '会不会来', '怎么安排', '随便说说']) {
    const out = inferPurpose(text);
    assert.equal(typeof out.reason, 'string');
    assert.ok(out.reason.length > 0, `「${text}」的 reason 不能为空`);
  }
});

test('接线契约：pick 的重排摊平层不丢字段、不改基础分', () => {
  // bridge 的 recallRerankBlockV2 里 picks 的元素是 {rec, rel, local, combined, via}。
  // 目的层要读记忆字段（importance/eValenceNeg/…），基础分在 combined 上，
  // 所以接线时摊成一层临时对象、重排后再按 __pick 找回原 pick。这里把那段契约钉住：
  const picks = [
    { rec: { id: 'a', importance: 90, eValenceNeg: 0.9, eValencePos: 0.1, confidence: 0.5, recency: 0.1 }, rel: 0.9, local: 0.8, combined: 0.85, via: 'direct' },
    { rec: { id: 'b', importance: 50, eValenceNeg: 0.1, eValencePos: 0.9, confidence: 0.5, recency: 0.1 }, rel: 0.4, local: 0.5, combined: 0.45, via: 'linked' },
  ];
  const tmp = picks.map((pick) => ({ ...pick.rec, score: Number(pick.combined) || 0, __pick: pick }));
  const reordered = recallFor('regulate', tmp, undefined, { lambda: 1.0, scoreKey: 'score' })
    .map((item) => item.__pick || item);
  assert.equal(reordered.length, picks.length, '条数不变');
  assert.equal(reordered[0].rec.id, 'b', 'regulate 目的下正面记忆排前');
  // 原 pick 对象原封不动（via 等字段还在，基础分没被改）
  assert.equal(reordered[0].via, 'linked');
  assert.equal(reordered[1].via, 'direct');
  assert.equal(reordered[1].combined, 0.85);
  assert.equal(picks[0].rec.id, 'a', '原 picks 的顺序语义不被就地修改（重排返回新数组）');
  assert.equal(tmp[0].rec, undefined, '临时层是摊平的，没有嵌套 rec 字段');
});

test('中立立场保持原目的权重；价值观调制目的偏置', () => {
  const cands = [
    { id: 'risk', score: 0.4, eValenceNeg: 0.9, eValencePos: 0.1, importance: 50, confidence: 0.5, recency: 0.1 },
    { id: 'bond', score: 0.4, eValenceNeg: 0.1, eValencePos: 0.9, importance: 50, confidence: 0.5, recency: 0.1 },
  ];
  const neutral = recallFor('decide', cands, DEFAULT_PURPOSE_CONFIG, { stance: DEFAULT_STANCE, lambda: 0.5 });
  const safety = recallFor('decide', cands, DEFAULT_PURPOSE_CONFIG, { stance: { values: { safety: 1 } }, lambda: 0.5 });
  assert.equal(neutral[0].id, 'risk');
  assert.equal(safety[0].id, 'risk');
  const lowHarmony = recallFor('regulate', cands, DEFAULT_PURPOSE_CONFIG, { stance: { values: { loyalty: 0, harmony: 0 } }, lambda: 0.5 });
  assert.equal(lowHarmony[0].id, 'risk', '低关系/和气权重时，不特别偏好正面关系记忆');
});

test('好感反哺回想：喜欢的人多想他的好，讨厌的人多想他的坏，κ=0 默认不生效', () => {
  const cands = [
    { id: 'pos', score: 1.0, eValencePos: 0.9, eValenceNeg: 0.0 },
    { id: 'neg', score: 1.0, eValencePos: 0.0, eValenceNeg: 0.9 },
  ];
  // κ=0（默认）：好感项为 0，排序不变（按 score 相同则稳定顺序）
  const off = recallFor('answer', cands, DEFAULT_PURPOSE_CONFIG, { likingNet: 0.8, kappaLike: 0 });
  assert.equal(off[0].id, 'pos', 'κ=0 好感不参与，保持原序');
  // 喜欢（net>0）：正面记忆排前
  const like = recallFor('answer', cands, DEFAULT_PURPOSE_CONFIG, { likingNet: 0.8, kappaLike: 0.5 });
  assert.equal(like[0].id, 'pos', '喜欢的人，正面记忆被优先想起');
  // 讨厌（net<0）：负面记忆排前
  const dislike = recallFor('answer', cands, DEFAULT_PURPOSE_CONFIG, { likingNet: -0.8, kappaLike: 0.5 });
  assert.equal(dislike[0].id, 'neg', '讨厌的人，负面记忆被优先想起');
});
