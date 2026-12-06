// [localpatch:decision-trace] 决策链 trace（P3）单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { composeDecisionTrace, DECISION_TRACE_VERSION } from '../src/decision-trace.js';

test('版本号', () => {
  assert.equal(DECISION_TRACE_VERSION, 1);
});

test('空输入：只出 at + 各步 null', () => {
  const t = composeDecisionTrace({ at: 1700000000000 });
  assert.equal(t.v, 1);
  assert.equal(t.at, new Date(1700000000000).toISOString());
  assert.equal(t.scene, null);
  assert.equal(t.perceive, null);
  assert.equal(t.cognize, null);
  assert.equal(t.wake, null);
  assert.equal(t.act, null);
});

test('各步依据都收进 trace，可回放', () => {
  const t = composeDecisionTrace({
    scene: { venue: 'qq-private', platform: 'qq' },
    perceive: { memories: [1, 2, 3], schemas: [1], decision: { say: 'hi' }, affect: { V: 0.3 } },
    cognize: { recalled: ['主人爱吃辣', '她怕打雷'], decision: 'lean', mood: { vp: 0.3, vn: 0 } },
    wake: 'act',
    act: {
      status: 'done',
      answer: '记好了',
      steps: [{ tool: 'write_diary', args: { text: 'x' }, result: { ok: true } }, { tool: 'terminal', args: {}, denied: 'terminal' }],
      basis: { purpose: 'answer', recalled: ['主人爱吃辣'] },
    },
    at: 1700000000000,
  });
  assert.deepEqual(t.scene, { venue: 'qq-private', platform: 'qq' });
  assert.equal(t.perceive.memories, 3);
  assert.equal(t.cognize.recalled[0], '主人爱吃辣');
  assert.equal(t.wake, 'act');
  assert.equal(t.act.status, 'done');
  assert.deepEqual(t.act.steps[0], { tool: 'write_diary', denied: null, ok: true });
  assert.deepEqual(t.act.steps[1], { tool: 'terminal', denied: 'terminal', ok: true });
  assert.equal(t.act.basis.purpose, 'answer');
});
