// [localpatch:self-state] 自身状态（心境+醒睡+自我+目的）单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSelfState, moodNetValence, isAsleep, SELF_STATE_VERSION } from '../src/self-state.js';

test('版本号', () => {
  assert.equal(SELF_STATE_VERSION, 1);
});

test('normalizeSelfState：心境/醒睡/自我/目的都归一', () => {
  const s = normalizeSelfState({
    mood: { Vcp: 0.3, Vcn: 0.1 },
    wake: 'act',
    self: { identity: { role: '伙伴' }, text: '我是你的伙伴' },
    purpose: '想了解你改了构图的原因',
  });
  assert.deepEqual(s.mood, { Vcp: 0.3, Vcn: 0.1 });
  assert.equal(s.wake, 'act');
  assert.equal(s.self.identity.role, '伙伴');
  assert.equal(s.purpose, '想了解你改了构图的原因');
});

test('normalizeSelfState：坏输入/缺字段', () => {
  const s = normalizeSelfState({ mood: { Vcp: 'x' }, wake: 'nope' });
  assert.deepEqual(s.mood, { Vcp: 0, Vcn: 0 });
  assert.equal(s.wake, null);
  assert.equal(s.self, null);
  assert.equal(s.purpose, '');
});

test('moodNetValence：Vcp - Vcn', () => {
  assert.equal(moodNetValence({ mood: { Vcp: 0.5, Vcn: 0.2 } }), 0.3);
  assert.equal(moodNetValence({ mood: null }), 0);
});

test('isAsleep：quiet 才算睡着', () => {
  assert.equal(isAsleep({ wake: 'quiet' }), true);
  assert.equal(isAsleep({ wake: 'act' }), false);
  assert.equal(isAsleep({ wake: null }), false);
});
