// [localpatch:outreach-cognition] 主动搭话认知决策链（proactive）单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { cognizeOutreach, noteOutreachFeedback, OUTREACH_COGNITION_VERSION } from '../src/outreach-cognition.js';

const NOW = Date.parse('2026-10-01T12:00:00+08:00');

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

test('cooled 联动：挫败感折算 + 反馈记忆分寸（被晾不伤感情太深）', async () => {
  const m = await import('../src/outreach-cognition.js');
  // frustrationOf：单调递增，封顶 0.2
  assert.equal(m.frustrationOf(0), 0, '没被晾不挫败');
  assert.equal(m.frustrationOf(1), 0.02, '一次被晾轻微低落');
  assert.ok(m.frustrationOf(5) > m.frustrationOf(2), '越晾越低落');
  assert.equal(m.frustrationOf(9), m.frustrationOf(50), '封顶 0.2（钳到 9）');
  assert.ok(m.frustrationOf(9) <= 0.2, '封顶值 0.2');

  // cooledFeedbackRecord：负效价轻，随 streak 微调封顶 0.3
  const r1 = m.cooledFeedbackRecord({ now: NOW, coolStreak: 1 });
  assert.equal(r1.eValenceNeg, 0.2, '第一次被晾轻负 0.2');
  assert.equal(r1.eLabel, 'sad', '失望不是恐惧');
  assert.ok(r1.text.includes('被晾'), '记忆有可读文本');
  const r5 = m.cooledFeedbackRecord({ now: NOW, coolStreak: 5 });
  assert.ok(r5.eValenceNeg > r1.eValenceNeg, '连击更疼一点');
  assert.ok(m.cooledFeedbackRecord({ now: NOW, coolStreak: 99 }).eValenceNeg <= 0.3, '封顶 0.3——十次被晾也不崩');

  // 端到端：cognition（好感账）+ cooled 反馈 → 好感 delta 温和为负
  const { cognizeOutreach, noteOutreachFeedback } = await import('../src/outreach-cognition.js');
  const mem = await import('../src/memory-card.js');
  const st = await import('../src/memory-stage.js');
  const card = mem.createEmptyCard(NOW);
  const base = { source: 'qq-owner', platform: 'qq', scope: 'qq', isOwner: true, isPrivate: true, direct: true, senderId: '1', conversationKey: 'private:1' };
  mem.addMemoryRecord(card, { ...base, text: '和主人聊得很开心' }, {}, NOW);
  const r = card.records[0];
  r.weight = 8; r.eValencePos = 0.8; r.eValenceNeg = 0; r.eLabel = 'joy'; r.stage = 'long';
  const out = cognizeOutreach({ need: 'share', action: 'share', text: '分享一件事' }, card.records, 'owner', { likingCfg: { minStrength: 0 } });
  const before = out.cognition.liking.net;
  const fb = noteOutreachFeedback(out.cognition, m.cooledFeedbackRecord({ now: NOW, coolStreak: 2 }));
  assert.ok(fb.delta < 0, `被晾 → 好感 delta 为负（${fb.delta}）`);
  assert.ok(Math.abs(fb.delta) < 0.2, `分寸：delta 温和（${fb.delta}），不会一次被晾就冷淡`);
});
