// [localpatch:outreach-cognition] 主动搭话认知决策链（proactive）单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cognizeOutreach, noteOutreachFeedback, OUTREACH_COGNITION_VERSION } from '../src/outreach-cognition.js';

test('版本号', () => {
  assert.equal(OUTREACH_COGNITION_VERSION, 1);
});

test('cognizeOutreach：想做 → 回想目的 → 认知决策 → 方向', () => {
  const memories = [
    { id: 'good', gist: '主人请我吃饭', tags: ['owner'], weight: 5, confidence: 0.9, eValencePos: 0.8, eValenceNeg: 0, eLabel: 'joy', eIntensity: 0.7 },
  ];
  // 想做：邀请（invite）→ plan；正面记忆 → 结论方向偏趋近/正面
  const r = cognizeOutreach(
    { need: 'play', action: 'invite', text: '想邀主人一起玩' },
    memories,
    'owner',
    { kappaLike: 0.5 },
  );
  assert.equal(r.purpose, 'plan', '邀请 → 回想目的 plan');
  assert.ok(r.cognition, '有认知结果');
  assert.ok(r.cognition.recalled.length >= 1, '有回想');
  assert.ok(r.direction.length > 0, '有方向');
  assert.ok(r.lean === '趋近' || r.lean === '回避', '有倾向');
});

test('cognizeOutreach：倾诉/关心 → regulate，负面 → 共情', () => {
  const memories = [
    { id: 'bad', gist: '主人最近很累', tags: ['owner'], weight: 5, confidence: 0.9, eValencePos: 0, eValenceNeg: 0.7, eLabel: 'sad', eIntensity: 0.7 },
  ];
  const r = cognizeOutreach({ need: 'care', action: 'confide', text: '想关心主人' }, memories, 'owner', {});
  assert.equal(r.purpose, 'regulate', '关心/倾诉 → regulate');
  assert.equal(r.direction, '共情', '负面回想 → 共情');
});

test('noteOutreachFeedback：反馈 → 好感 delta（用 cognize 透传的累计量）', () => {
  const memories = [
    { id: 'm', gist: '主人请我吃饭', tags: ['owner'], weight: 10, confidence: 1, eValencePos: 0.9, eValenceNeg: 0, eLabel: 'joy' },
  ];
  const r = cognizeOutreach({ need: 'share', action: 'share', text: '分享一件事' }, memories, 'owner', {});
  assert.ok(r.cognition.liking, 'cognize 应透传 liking 累计量');
  assert.ok(r.cognition.liking.sum > 0, '累计量 sum 应 > 0');
  // 反馈：一条负面记忆 → 好感下降
  const fb = noteOutreachFeedback(r.cognition, { weight: 10, confidence: 1, eValencePos: 0, eValenceNeg: 0.9, eLabel: 'fear' }, {});
  assert.ok(fb.delta < 0, `负面反馈应降低好感，delta=${fb.delta}`);
  assert.ok(fb.after < fb.before, 'after 应 < before');
});
