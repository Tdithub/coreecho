// [localpatch:skill-panel] 技能板块：开关 / 场景匹配 / 能力门槛 / 预算 / 排序。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SKILL_SCENES, DEFAULT_SKILL_CONFIG, normalizeSkillConfig, normalizeSkillCatalog, selectSkills,
} from '../src/skill-panel.js';

const catalog = [
  { id: 'qq.send', title: '发消息', scenes: ['qq-group', 'qq-private'], requires: ['qq.send'], text: '核对会话和收件人再发。', weight: 3 },
  { id: 'qq.sticker', title: '表情', scenes: ['qq-group', 'qq-private'], requires: ['qq.sticker'], text: '合气氛才发，文字表情分开发。' },
  { id: 'bili.comment', title: 'B站评论', scenes: ['bili'], requires: ['bili.comment'], text: '贴着看过的片段说。' },
  { id: 'common.memory', title: '记忆', scenes: ['common'], text: '记一条要点，带来源。' },
  { id: 'pet.quiet', title: '桌宠安静', scenes: ['pet'], text: '对方忙就安静。' },
];

test('开关：默认关，关着完全不注入（灰度纪律）', () => {
  assert.equal(DEFAULT_SKILL_CONFIG.enabled, false);
  const off = selectSkills({ scene: 'qq-private', capabilities: ['qq.send'], catalog });
  assert.equal(off.enabled, false);
  assert.equal(off.text, '');
  assert.equal(off.used.length, 0);
  assert.equal(selectSkills({ scene: 'qq-private', capabilities: ['qq.send'], catalog, config: { enabled: true } }).enabled, true);
});

test('场景匹配：只给当前场景 + common，别的场景不外泄', () => {
  const r = selectSkills({
    scene: 'qq-private', capabilities: ['qq.send', 'qq.sticker'],
    catalog, config: { enabled: true },
  });
  const ids = r.used.map((u) => u.id);
  assert.ok(ids.includes('qq.send') && ids.includes('qq.sticker'), 'QQ 私聊拿到 QQ 技能');
  assert.ok(ids.includes('common.memory'), 'common 技能在所有场景可用');
  assert.equal(ids.includes('bili.comment'), false, 'B站技能不进 QQ');
  assert.equal(ids.includes('pet.quiet'), false, '桌宠技能不进 QQ');
  // 空场景只给 common
  const empty = selectSkills({ scene: '', catalog, config: { enabled: true } });
  assert.deepEqual(empty.used.map((u) => u.id), ['common.memory']);
});

test('能力门槛：没这能力就不教（防她照着说明书假装能用）', () => {
  const r = selectSkills({ scene: 'qq-private', capabilities: [], catalog, config: { enabled: true } });
  assert.deepEqual(r.used.map((u) => u.id), ['common.memory'], '没有 qq.* 能力就只给 common');
  assert.ok(r.omitted.some((o) => o.id === 'qq.send' && o.reason.startsWith('missing:')));
  // 关掉门槛则照给（调试/预览用）
  const loose = selectSkills({ scene: 'qq-private', capabilities: [], catalog, config: { enabled: true, requireCapabilities: false } });
  assert.ok(loose.used.some((u) => u.id === 'qq.send'));
});

test('预算：按权重取，超了记 omitted，不塞半条', () => {
  const r = selectSkills({
    scene: 'qq-private', capabilities: ['qq.send', 'qq.sticker'],
    catalog, config: { enabled: true, maxChars: 200 },
  });
  assert.ok(r.chars <= 200, `预算内（${r.chars}）`);
  assert.ok(r.used.length >= 1);
  const tight = selectSkills({
    scene: 'qq-private', capabilities: ['qq.send', 'qq.sticker'],
    catalog, config: { enabled: true, maxChars: 200, maxSkills: 1 },
  });
  assert.equal(tight.used.length, 1, 'maxSkills 生效');
  assert.equal(tight.used[0].id, 'qq.send', '权重高的先给');
});

test('排序：权重 > 场景精确 > common；同权时稳定', () => {
  const r = selectSkills({ scene: 'pet', catalog, config: { enabled: true } });
  assert.deepEqual(r.used.map((u) => u.id), ['pet.quiet', 'common.memory'], '场景专用先于 common');
  const twice = selectSkills({ scene: 'pet', catalog, config: { enabled: true } });
  assert.deepEqual(r.used.map((u) => u.id), twice.used.map((u) => u.id), '输出稳定');
});

test('归一化：非法条目丢弃、id 去重、场景/能力钳制', () => {
  const list = normalizeSkillCatalog([
    { id: 'a', text: 'ok', scenes: ['qq-group', '乱写'] },
    { id: 'a', text: '重复' },
    { id: '', text: '没有 id' },
    { id: 'b', text: '' },
    { id: 'c', text: 'x'.repeat(2000) },
    null, 'str',
  ]);
  assert.deepEqual(list.map((x) => x.id), ['a', 'c'], '去重 + 丢弃空条目');
  assert.deepEqual(list[0].scenes, ['qq-group'], '非法场景被过滤');
  assert.ok(list[1].text.length <= 800, '文本超长截断');
  const cfg = normalizeSkillConfig({ maxChars: 1, maxSkills: 999 });
  assert.equal(cfg.maxChars, 200);
  assert.equal(cfg.maxSkills, 24);
  assert.ok(SKILL_SCENES.includes('common'));
});

test('端到端：QQ 私聊注入块形状可读，没有 B站/桌宠内容', () => {
  const r = selectSkills({
    scene: 'qq-private', capabilities: ['qq.send', 'qq.sticker'],
    catalog, config: { enabled: true },
  });
  assert.match(r.text, /^【动手用的经验】/);
  assert.match(r.text, /发消息/);
  assert.equal(r.text.includes('B站评论'), false);
  assert.equal(r.text.includes('桌宠'), false);
});
