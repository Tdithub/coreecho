// [localpatch:skill-catalog] 技能卡读盘：front-matter / 目录 / 坏文件隔离 / 与 core 的拼接。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseSkillFile, loadSkillCatalog, SKILL_FILE_MAX_BYTES } from '../src/skill-catalog.js';
import { selectSkills, normalizeSkillCatalog } from '../src/skill-panel.js';

function tmpSkills(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-catalog-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text, 'utf8');
  return dir;
}

test('front-matter：六个字段全读出来（含 triggers）', () => {
  const entry = parseSkillFile(`---
id: points-rule
title: 好感份数
scenes: qq-group, qq-private
requires: core.relation, core.mood
triggers: 好感, 份数, 自己人
weight: 1.4
---
好感靠用，不靠刷。
`);
  assert.equal(entry.id, 'points-rule');
  assert.equal(entry.title, '好感份数');
  assert.deepEqual(entry.scenes, ['qq-group', 'qq-private']);
  assert.deepEqual(entry.requires, ['core.relation', 'core.mood']);
  assert.deepEqual(entry.triggers, ['好感', '份数', '自己人'], 'triggers 也是列表字段');
  assert.equal(entry.weight, 1.4);
  assert.equal(entry.text, '好感靠用，不靠刷。');
});

test('没有 front-matter：文件名兜底 id，scenes 交给 core 默认成 common', () => {
  const entry = parseSkillFile('想起来再记一句。\n', { fallbackId: 'loose-note' });
  assert.equal(entry.id, 'loose-note');
  assert.equal(entry.title, 'loose-note');
  assert.deepEqual(entry.scenes, []);
  assert.equal(entry.weight, 1);
  // core 归一化把空 scenes 兜成 common
  assert.deepEqual(normalizeSkillCatalog([entry])[0].scenes, ['common']);
});

test('列表字段：中文逗号、方括号、空格都认', () => {
  const a = parseSkillFile('---\nscenes: [qq-group，bili]\nrequires: qq.send qq.image\n---\n正文', { fallbackId: 'listy' });
  assert.equal(a.id, 'listy', '没写 id 就用文件名');
  assert.deepEqual(a.scenes, ['qq-group', 'bili']);
  assert.deepEqual(a.requires, ['qq.send', 'qq.image']);
});

test('坏的输入不吞卡：没闭合的 front-matter 当正文，没正文的返回 null', () => {
  const open = parseSkillFile('---\nid: x\n没有闭合也没正文', { fallbackId: 'fallback' });
  assert.equal(open.id, 'fallback', '未闭合时 id 走文件名兜底');
  assert.match(open.text, /没有闭合也没正文/);
  assert.equal(parseSkillFile('   \n\n'), null);
  assert.equal(parseSkillFile('---\nid: only-meta\n---\n'), null, '只有 front-matter 没有正文 = 不算一条');
});

test('读目录：稳定排序、跳过 _ 与 . 开头、读不到目录返回空', () => {
  const dir = tmpSkills({
    'b-second.md': '---\ntitle: 第二条\n---\n内容 B',
    'a-first.md': '---\ntitle: 第一条\n---\n内容 A',
    '_template.md': '---\nid: tpl\n---\n模板不该进来',
    '.hidden.md': '---\nid: hid\n---\n也不该进来',
    'not-markdown.txt': '不是 md',
  });
  const catalog = loadSkillCatalog(dir);
  assert.deepEqual(catalog.map((s) => s.id), ['a-first', 'b-second']);
  assert.deepEqual(loadSkillCatalog(path.join(dir, 'not-here')), []);
  assert.deepEqual(loadSkillCatalog(''), []);
});

test('单份读坏不影响整层', () => {
  const dir = tmpSkills({
    'good.md': '---\ntitle: 好的\n---\n能用',
    'empty.md': '',
  });
  assert.deepEqual(loadSkillCatalog(dir).map((s) => s.id), ['good']);
});

test('超体积文件被跳过（防误把人格卡塞进来）', () => {
  const dir = tmpSkills({ 'huge.md': `---\ntitle: 大\n---\n${'字'.repeat(SKILL_FILE_MAX_BYTES)}` });
  assert.deepEqual(loadSkillCatalog(dir), []);
});

test('截断口径只在 core：loader 交全文，normalize 才钳到 800 字', () => {
  const long = '长'.repeat(900);
  const dir = tmpSkills({ 'long.md': `---\ntitle: 长\n---\n${long}` });
  const [raw] = loadSkillCatalog(dir);
  assert.equal(raw.text.length, 900, 'loader 不预截');
  const [clamped] = normalizeSkillCatalog([raw]);
  assert.equal(clamped.text.length, 800, 'core 钳到 800');
  assert.ok(clamped.text.endsWith('…'));
});

test('端到端：读盘 → 按场景+能力选段（默认关着不注入）', () => {
  const dir = tmpSkills({
    'points.md': '---\ntitle: 好感份数\nscenes: common\nrequires: core.relation\nweight: 2\n---\n份数靠用长。',
    'img.md': '---\ntitle: 发表情\nscenes: qq-group, qq-private\nrequires: qq.sticker\n---\n合气氛才发。',
    'bili.md': '---\ntitle: B站评论\nscenes: bili\nrequires: bili.comment\n---\n贴着片段说。',
  });
  const catalog = loadSkillCatalog(dir);

  const off = selectSkills({ scene: 'qq-group', capabilities: ['core.relation'], catalog });
  assert.equal(off.text, '', '默认关：一条都不给');

  const group = selectSkills({ scene: 'qq-group', capabilities: ['core.relation', 'qq.sticker'], catalog, config: { enabled: true } });
  const ids = group.used.map((u) => u.id);
  assert.ok(ids.includes('points'), 'common 技能在任何场景可用');
  assert.ok(ids.includes('img'), '有表情能力就教她发');
  assert.equal(ids.includes('bili'), false, 'B站技能不进 QQ');
  assert.match(group.text, /【动手用的经验】/, '带块标题');
  assert.match(group.text, /· 好感份数/, '按标题成形');

  const noCap = selectSkills({ scene: 'qq-group', capabilities: ['core.relation'], catalog, config: { enabled: true } });
  assert.equal(noCap.used.map((u) => u.id).includes('img'), false, '没这能力就不教她假装会');
});
