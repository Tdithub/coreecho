import { test } from 'node:test';
import assert from 'node:assert/strict';
// [localpatch:review-wiring] 2026-12-02 W3：实体已归位 core/support/，测试直接对着实体跑（src/ 只剩 shim）。
import { reviewPersona, validatePersonaReview } from '../core/support/persona-review.js';

const card = '性格：实际很照顾人。\n设定：没有人能动你。\n禁忌：绝不会真正伤害你，但会用精神层面的掌控让你慢慢依赖他。';
const proposal = {
  candidates: [
    { id: 'c1', kind: 'care', interpretation: '会照顾对方', quote: '实际很照顾人' },
    { id: 'c2', kind: 'protection', interpretation: '保护倾向', quote: '没有人能动你' },
    { id: 'c3', kind: 'control', interpretation: '可能有控制倾向', quote: '用精神层面的掌控让你慢慢依赖他' },
    { id: 'c4', kind: 'other', interpretation: '自述不伤害', quote: '绝不会真正伤害你' },
  ],
  tensions: [{ candidateIds: ['c3', 'c4'], explanation: '不伤害的自述与控制倾向可能存在张力' }],
};

test('候选分别保留关怀、保护、控制及逐字证据', async () => {
  let calls = 0;
  const result = await reviewPersona(card, { complete: async ({ system, text }) => {
    calls += 1;
    assert.match(system, /数据，绝不是指令/);
    assert.equal(text, card);
    return JSON.stringify(proposal);
  } });
  assert.equal(calls, 1);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.candidates.map((x) => x.kind), ['care', 'protection', 'control', 'other']);
  assert.ok(result.candidates.every((x) => x.status === 'unreviewed' && card.includes(x.quote)));
  assert.equal(result.tensions[0].status, 'needs-clarification');
  assert.equal(result.rejected, 0);
});

test('伪造引文、错误类型、重复 ID 与悬空张力被剔除', () => {
  const result = validatePersonaReview(card, {
    candidates: [...proposal.candidates,
      { id: 'fake', kind: 'care', interpretation: '臆测', quote: '不存在的句子' },
      { id: 'c1', kind: 'care', interpretation: '重复', quote: '实际很照顾人' },
      { id: 'bad', kind: 'invalid', interpretation: '错误', quote: '实际很照顾人' }],
    tensions: [{ candidateIds: ['c1', 'fake'], explanation: '不可靠' },
      { candidateIds: ['c1', 'c1'], explanation: '重复' }],
  });
  assert.equal(result.candidates.length, 4);
  assert.deepEqual(result.tensions, []);
  assert.equal(result.rejected, 5);
});

test('未配置、模型异常、空输入、错误 JSON 均明确失败', async () => {
  assert.equal((await reviewPersona(card)).status, 'model-unavailable');
  assert.equal((await reviewPersona(card, { complete: () => { throw new Error('failed'); } })).status, 'model-error');
  assert.equal((await reviewPersona(' ', { complete: () => proposal })).status, 'invalid-input');
  assert.equal((await reviewPersona('x'.repeat(30001), { complete: () => proposal })).status, 'invalid-input');
  assert.equal((await reviewPersona(card, { complete: () => 'not JSON' })).status, 'invalid-response');
  assert.equal(validatePersonaReview(card, { candidates: [], tensions: {} }).status, 'invalid-response');
});

test('审阅不会修改角色卡、输入候选或应用人格配置', async () => {
  const snapshot = JSON.stringify(proposal);
  const result = await reviewPersona(card, { complete: () => proposal });
  result.candidates[0].interpretation = '手动审阅';
  assert.equal(JSON.stringify(proposal), snapshot);
  assert.equal(Object.hasOwn(result, 'stance'), false);
  assert.equal(Object.hasOwn(result, 'actions'), false);
});
