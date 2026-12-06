// [localpatch:self-model] 伙伴「自我」聚合（P0）的单元测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSelfModel, pickSalientValues, renderSelfText, summarizePersona, SELF_MODEL_VERSION } from '../src/self-model.js';

test('版本号', () => {
  assert.equal(SELF_MODEL_VERSION, 1);
});

test('pickSalientValues：偏离 0.5 到阈值才计入，标重视/回避', () => {
  const stance = { values: { loyalty: 0.9, safety: 0.5, autonomy: 0.2 } };
  const got = pickSalientValues(stance);
  assert.deepEqual(got.map((v) => v.key).sort(), ['autonomy', 'loyalty']);
  const loyalty = got.find((v) => v.key === 'loyalty');
  assert.equal(loyalty.label, '忠诚');
  assert.equal(loyalty.direction, '重视');
  const autonomy = got.find((v) => v.key === 'autonomy');
  assert.equal(autonomy.direction, '回避');
});

test('buildSelfModel：聚合世界观/价值观/身份/状态 + 可注入文本', () => {
  const m = buildSelfModel({
    schemas: [{ centroid: '主人爱吃辣', memberCount: 3, weight: 2 }, { centroid: '她怕打雷', memberCount: 2, weight: 1 }],
    stance: { values: { loyalty: 0.9, creativity: 0.8 } },
    personaText: '土豆是一个会傲娇的小鲸鱼\n（第二行）',
    mood: { Vcp: 0.3, Vcn: 0.1 },
    purposes: ['想了解你改了构图的原因'],
  });
  assert.equal(m.worldview[0].text, '主人爱吃辣');
  assert.equal(m.identity.role, '伙伴');
  assert.equal(m.identity.persona, '土豆是一个会傲娇的小鲸鱼');
  assert.deepEqual(m.values.map((v) => v.key), ['loyalty', 'creativity']);
  assert.equal(m.state.mood.Vcp, 0.3);
  assert.deepEqual(m.state.purposes, ['想了解你改了构图的原因']);
  assert.ok(m.text.includes('我是你的伙伴'), '文本应含伙伴身份');
  assert.ok(m.text.includes('我信：忠诚、创造'), '文本应含显著价值观');
  assert.ok(m.text.includes('我看世界：主人爱吃辣'), '文本应含世界观');
});

test('buildSelfModel 空输入：伙伴身份仍在，其余为空', () => {
  const m = buildSelfModel({});
  assert.equal(m.identity.role, '伙伴');
  assert.equal(m.identity.persona, '');
  assert.deepEqual(m.worldview, []);
  assert.deepEqual(m.values, []);
  assert.equal(m.text, '我是你的伙伴（不是被监管的助手或宠物）。');
});

test('renderSelfText：无价值观/世界观时只出身份句', () => {
  assert.equal(renderSelfText({ worldview: [], values: [], state: {} }), '我是你的伙伴（不是被监管的助手或宠物）。');
});

test('summarizePersona：取第一行 + 截断', () => {
  assert.equal(summarizePersona('第一行\n第二行', 10), '第一行');
  assert.equal(summarizePersona('', 10), '');
});
