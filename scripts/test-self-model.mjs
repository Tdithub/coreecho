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
  // [localpatch:self-model-dedup] 身份宣言已移出（归人格卡），本模块只出算出来的东西
  assert.equal(m.text.includes('我是你的伙伴'), false, '不再输出身份宣言');
  assert.ok(m.text.includes('我信：忠诚、创造'), '文本应含显著价值观');
  assert.ok(m.text.includes('我看世界：主人爱吃辣'), '文本应含世界观');
});

test('buildSelfModel 空输入：身份字段仍在（供决策用），文本为空', () => {
  const m = buildSelfModel({});
  assert.equal(m.identity.role, '伙伴', 'identity 字段用于决策，不用于注入');
  assert.equal(m.identity.persona, '');
  assert.deepEqual(m.worldview, []);
  assert.deepEqual(m.values, []);
  // [localpatch:self-model-dedup] 身份宣言不进文本（归人格卡）；没数据就不硬凑句子
  assert.equal(m.text, '', '空模型文本为空');
});

test('renderSelfText：无价值观/世界观时只出身份句', () => {
  assert.equal(renderSelfText({ worldview: [], values: [], state: {} }), '', '没数据就是空串，不硬凑身份句');
});

test('summarizePersona：取第一行 + 截断', () => {
  assert.equal(summarizePersona('第一行\n第二行', 10), '第一行');
  assert.equal(summarizePersona('', 10), '');
});

// ── [localpatch:self-model-dedup] 数据附注：不单独成块 ──
test('renderSelfAside：一句括注，没有数据给空串', async () => {
  const m = await import('../src/self-model.js');
  const aside = m.renderSelfAside({ values: [{ label: '诚实' }, { label: '关心' }], state: { mood: { Vcp: 0.6, Vcn: 0.1 } } });
  assert.match(aside, /^（最近的我：偏向诚实、关心；心境偏正）$/, aside);
  assert.equal(m.renderSelfAside({ values: [], state: {} }), '', '空模型不出括注');
  // 负心境
  assert.match(m.renderSelfAside({ values: [], state: { mood: { Vcp: 0.1, Vcn: 0.7 } } }), /心境偏负/);
  // 中性不写
  assert.equal(m.renderSelfAside({ values: [], state: { mood: { Vcp: 0.5, Vcn: 0.5 } } }), '');
});
