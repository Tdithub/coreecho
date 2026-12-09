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

// ── [localpatch:skill-usage] 「叶」的用进退废 ──
test('用进退废：用得多的权重升，长期不用回落，不好用就退役', async () => {
  const m = await import('../src/skill-panel.js');
  const NOW = Date.parse('2026-12-08T12:00:00+08:00');
  const DAY = 86_400_000;
  // 新品：系数 1
  assert.equal(m.skillUsageFactor({ useCount: 0 }, { now: NOW }), 1);
  // 用得多 → 升，但封顶 2 倍（对数增长，越用越钝）
  const used10 = m.skillUsageFactor({ useCount: 10, lastUsedAt: NOW }, { now: NOW });
  const used100 = m.skillUsageFactor({ useCount: 100, lastUsedAt: NOW }, { now: NOW });
  assert.ok(used10 > 1, `用过 10 次该升（${used10}）`);
  assert.ok(used100 <= 2, `封顶 2 倍（${used100}）`);
  assert.ok(used100 - used10 < used10 - 1 + 1, '对数增长：边际递减');
  // 时间衰减：同样用过 10 次，30 天没再用 → 加成减半
  const stale = m.skillUsageFactor({ useCount: 10, lastUsedAt: NOW - 30 * DAY }, { now: NOW });
  assert.ok(stale < used10, `30 天没用该回落（${stale} < ${used10}）`);
  assert.ok(stale > 1, '回落但不归零（还记着它顺手）');
  // 有效权重 = 声明 weight × 加成
  assert.ok(m.effectiveSkillWeight({ weight: 2, useCount: 5, lastUsedAt: NOW }, { now: NOW }) > 2);

  // 记录使用：成功加计，失败到阈值退役，revive 能救回
  let s = { id: 'x', weight: 1, enabled: true };
  s = m.applySkillOutcome(s, { outcome: 'helped', now: NOW });
  assert.equal(s.useCount, 1);
  assert.equal(s.successCount, 1);
  assert.equal(s.lastUsedAt, NOW);
  s = m.applySkillOutcome(s, { outcome: 'failed', now: NOW });
  assert.equal(s.failCount, 1);
  assert.equal(s.enabled, true, '一次不顺手还不退役');
  s = m.applySkillOutcome(s, { outcome: 'failed', now: NOW });
  assert.equal(s.enabled, false, '连续两次不顺手 → 退役（退）');
  assert.ok(s.retiredAt > 0);
  const revived = m.applySkillOutcome(s, { outcome: 'revive', now: NOW + DAY });
  assert.equal(revived.enabled, true, 'revive 恢复');
  assert.equal(revived.failCount, 0, '清失败计数');
  assert.equal(revived.useCount, s.useCount, '使用次数保留（历史不抹）');
});

test('用进退废影响注入排序：用得多的高权重技能排前，退役的不注入', async () => {
  const m = await import('../src/skill-panel.js');
  const NOW = Date.parse('2026-12-08T12:00:00+08:00');
  const list = m.normalizeSkillCatalog([
    { id: 'a.old', title: '老经验', scenes: ['common'], weight: 2, text: 'A' },
    { id: 'b.used', title: '常用经验', scenes: ['common'], weight: 2, text: 'B', useCount: 20, lastUsedAt: NOW },
    { id: 'c.retired', title: '退役经验', scenes: ['common'], weight: 9, text: 'C', enabled: false },
  ]);
  // 使用记录必须穿过归一化（否则重载后「用进退废」归零）
  assert.equal(list[1].useCount, 20, '归一化保留 useCount');
  assert.equal(list[1].lastUsedAt, NOW, '归一化保留 lastUsedAt');
  const r = m.selectSkills({ scene: 'qq-private', catalog: list, config: { enabled: true }, now: NOW });
  const ids = r.used.map((u) => u.id);
  assert.equal(ids.includes('c.retired'), false, '退役技能不注入（退）');
  assert.deepEqual(ids.slice(0, 2).sort(), ['a.old', 'b.used'].sort());
});

// ── triggers（话题命中加权：按需出现，而不是永远排前排）──
const trigCatalog = normalizeSkillCatalog([
  { id: 'c.light', title: '轻', scenes: ['common'], weight: 0.9, triggers: ['名片', '昵称'], text: '分量轻的卡：改名片。' },
  { id: 'c.heavy', title: '重', scenes: ['common'], weight: 1.6, text: '分量重的卡：好感。' },
]);

test('triggers：没聊到时轻卡排后面，聊到了就抬到前面', () => {
  const none = selectSkills({ scene: 'qq-private', catalog: trigCatalog, config: { enabled: true } });
  assert.deepEqual(none.used.map((u) => u.id), ['c.heavy', 'c.light'], '没命中：按 weight');
  const hit = selectSkills({ scene: 'qq-private', catalog: trigCatalog, config: { enabled: true }, context: '能不能把你昵称改一下' });
  assert.deepEqual(hit.used.map((u) => u.id), ['c.light', 'c.heavy'], '命中 ×3 权重 → 抬到前面');
  assert.equal(hit.used.find((u) => u.id === 'c.light').hit, 1, '记下命中次数（日志要用）');
});

test('triggers：多个词命中算多次；triggerBonus=0 时话题不改变顺序', () => {
  const r = selectSkills({ scene: 'qq-private', catalog: trigCatalog, config: { enabled: true }, context: '名片、昵称都想改' });
  assert.equal(r.used.find((u) => u.id === 'c.light').hit, 2);
  const off = selectSkills({ scene: 'qq-private', catalog: trigCatalog, config: { enabled: true, triggerBonus: 0 }, context: '昵称' });
  assert.deepEqual(off.used.map((u) => u.id), ['c.heavy', 'c.light']);
});

test('triggers：归一会去掉空词、最多 12 个', () => {
  const list = normalizeSkillCatalog([{
    id: 'x', title: 'x', scenes: ['common'], text: 'x',
    triggers: [' a ', '', null, ...Array.from({ length: 15 }, (_, i) => `k${i}`)],
  }]);
  assert.deepEqual(list[0].triggers[0], 'a');
  assert.equal(list[0].triggers.length, 12);
});

test('标题也吃预算：chars 不超过 maxChars（原来标题白拿 8 个字，干跑出过 3008/3000）', () => {
  const list = normalizeSkillCatalog(
    Array.from({ length: 12 }, (_, i) => ({
      id: `c${i}`, title: `卡${i}`, scenes: ['common'], weight: 1, text: '字'.repeat(60),
    })),
  );
  const r = selectSkills({ scene: 'qq-private', catalog: list, config: { enabled: true, maxSkills: 99 }, maxChars: 400 });
  assert.ok(r.chars > 0, '应该有卡进来');
  assert.ok(r.chars <= 400, `chars ${r.chars} 超过 maxChars 400`);
  assert.ok(r.text.startsWith('【动手用的经验】'), '标题应在最前');
});

test('预算不够整条就不塞半条：整卡要么进去，要么记 omitted，不出现省略号', () => {
  const list = normalizeSkillCatalog([
    { id: 'a.big', title: '大', scenes: ['common'], weight: 5, text: '甲'.repeat(120) },
    { id: 'a.small', title: '小', scenes: ['common'], weight: 1, text: '乙'.repeat(10) },
  ]);
  const r = selectSkills({ scene: 'qq-private', catalog: list, config: { enabled: true }, maxChars: 100 });
  assert.deepEqual(r.used.map((u) => u.id), ['a.small'], '第一条放不下就跳过，后面短卡整条进来');
  assert.equal(r.text.includes('…'), false);
  assert.ok(r.omitted.some((o) => o.id === 'a.big' && o.reason === 'maxChars'));
});
