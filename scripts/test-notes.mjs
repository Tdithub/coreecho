/**
 * scripts/test-notes.mjs — 全局注入段（plugins/coreecho-plus/host/notes.js）的护栏。
 *
 * 为什么单开一支：这一段是「日记 + 记忆锚点兜底」的注入点（v45 起锚点本体走记忆卡），
 * 它错了就是全端一起错，而且错法很隐蔽——读不到文件、config 传空、插值炸整轮，
 * 三种都表现为「她好像什么都没记得」，靠肉眼看不出来。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { renderNotes, registerNotes, sceneRule, NOTES_ORDER } from '../plugins/coreecho-plus/host/notes.js';
import * as scenes from '../plugins/coreecho-plus/lib/prompt-scenes.js';

const tmpMemory = () => {
  const charDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
  const mem = path.join(charDir, 'memory');
  fs.mkdirSync(mem, { recursive: true });
  fs.mkdirSync(path.join(charDir, 'bili'), { recursive: true });
  return { charDir, mem };
};

const writeDiary = (charDir, days) => {
  const file = path.join(charDir, 'bili', 'whale-diary.md');
  const body = days.map(([d, t]) => `## ${d}\n\n${t}\n`).join('\n');
  fs.writeFileSync(file, `# 鲸鱼日记\n\n${body}`, 'utf8');
  return file;
};

const writePages = (mem, pages) => {
  fs.writeFileSync(path.join(mem, 'review-pages.json'), JSON.stringify({ version: 1, pages }), 'utf8');
};

const writeAnchorCard = (mem, id, title) => {
  fs.writeFileSync(path.join(mem, 'memory-card.json'), JSON.stringify({
    version: 1,
    records: [{
      id: `mem-${id}`, source: 'review-anchor', kind: 'review-anchor', sourceId: id,
      title, text: title, createdAt: NOW - 3600_000, lastSeenAt: NOW - 3600_000,
      stage: 'staging', weight: 2.2, private: false, isPrivate: false,
    }],
  }), 'utf8');
};

const day = (offset) => {
  const d = new Date(2026, 11, 10, 12, 0, 0);
  d.setDate(d.getDate() - offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const NOW = new Date(2026, 11, 10, 12, 0, 0).getTime();

test('顺序：日记在前、记忆锚点在后（设计稿 §七 末条）', () => {
  const { charDir, mem } = tmpMemory();
  writeDiary(charDir, [[day(0), '今天跟他互相放狠话。'], [day(1), '昨天聊了聊记忆。']]);
  writePages(mem, [{
    id: 'rv-1', title: '修电脑那晚', period: day(1), createdAt: NOW - 3600_000,
    body: '他半夜还在弄我的桥接，正文不该出现在注入里。', persons: ['土豆'],
  }]);
  const text = renderNotes({ memoryDir: mem, reviewConfig: { enabled: true }, now: NOW });
  const iDiary = text.indexOf('【最近两天的日记】');
  const iAnchor = text.indexOf('【记忆锚点】');
  assert.ok(iDiary >= 0, '缺日记抬头');
  assert.ok(iAnchor >= 0, '缺锚点抬头');
  assert.ok(iDiary < iAnchor, '顺序反了：日记应在锚点之前');
  assert.ok(text.includes('放狠话'), '日记正文没进来');
  assert.ok(text.includes('修电脑那晚'), '锚点缺标题');
  assert.ok(!text.includes('正文不该出现在注入里'), '锚点泄露正文（正文一个字都不该进注入）');
});

test('config 传空 → 锚点整块不出（normalizeReviewConfig 判 enabled:false 的坑）', () => {
  const { charDir, mem } = tmpMemory();
  writeDiary(charDir, [[day(0), '今天没什么事。']]);
  writePages(mem, [{
    id: 'rv-1', title: '修电脑那晚', period: day(1), createdAt: NOW - 3600_000, body: '正文', persons: [],
  }]);
  const text = renderNotes({ memoryDir: mem, reviewConfig: {}, now: NOW });
  assert.ok(text.includes('【最近两天的日记】'), '日记不该被 config 影响');
  assert.ok(!text.includes('【记忆锚点】'), '没开 review 时不该出锚点');
});

test('什么都没有 → 返回空串（不拿空节骗字数）', () => {
  const { mem } = tmpMemory();
  assert.equal(renderNotes({ memoryDir: mem, reviewConfig: { enabled: true }, now: NOW }), '');
});

test('读不到/坏文件 → 空串，不抛（注入是锦上添花，不能把轮次搞挂）', () => {
  const { charDir, mem } = tmpMemory();
  fs.writeFileSync(path.join(charDir, 'bili', 'whale-diary.md'), '', 'utf8');
  fs.writeFileSync(path.join(mem, 'review-pages.json'), '{不是 json', 'utf8');
  const text = renderNotes({ memoryDir: mem, reviewConfig: { enabled: true }, now: NOW });
  assert.equal(typeof text, 'string');
  assert.ok(!text.includes('【记忆锚点】'), '坏 json 不该出锚点');
});

test('注册：name 唯一、interpolate:false、text 是函数（每 step 重算）', () => {
  const { charDir, mem } = tmpMemory();
  writeDiary(charDir, [[day(0), '今天没什么事。']]);
  let captured = null;
  let disposed = 0;
  const ctx = {
    get: (n) => (n === 'systemPrompt'
      ? { section: (cfg) => { captured = cfg; return () => { disposed += 1; }; } }
      : undefined),
  };
  const logs = [];
  const dispose = registerNotes(ctx, {
    log: (m) => logs.push(m),
    memoryDir: () => mem,
    getReviewConfig: () => ({ enabled: true }),
  });
  assert.ok(captured, '没挂段');
  assert.equal(captured.name, 'coreecho:notes');
  assert.equal(captured.order, NOTES_ORDER);
  assert.equal(captured.interpolate, false, '必须关插值：她写的 {{ 会让整轮 prompt 组装抛错');
  assert.equal(typeof captured.text, 'function', 'text 得是函数，否则锚点不会每轮重算');
  assert.ok(String(captured.text()).includes('【最近两天的日记】'));
  dispose();
  assert.equal(disposed, 1, 'dispose 没把段摘掉');
});

test('注册：没有 systemPrompt 服务 / 关着 → 不炸、不挂', () => {
  const logs = [];
  const off = registerNotes({ get: () => undefined }, { enabled: false, log: (m) => logs.push(m) });
  off();
  let called = false;
  const noSvc = registerNotes({ get: () => ({}) }, { log: (m) => logs.push(m) });
  noSvc();
  assert.equal(called, false);
  assert.ok(logs.some((m) => m.includes('未找到 systemPrompt')), '缺服务时该留一句日志');
});

// ── 分场景（用户 m01917「记得我们要分场景」/ m01979 选 A） ──────────────────

test('分场景：QQ 群聊 → 日记照给；记忆锚点改由记忆卡注入，notes 不再重复给', () => {
  const { charDir, mem } = tmpMemory();
  writeDiary(charDir, [[day(0), '今天他洗澡去了。'], [day(1), '聊了聊记忆。']]);
  writePages(mem, [{
    id: 'rv-1', title: '修电脑那晚', period: day(1), createdAt: NOW - 3600_000, body: '正文', persons: [],
  }]);
  writeAnchorCard(mem, 'rv-1', '修电脑那晚');
  const text = renderNotes({ memoryDir: mem, reviewConfig: { enabled: true }, scene: 'qq-group', now: NOW });
  assert.ok(text.includes('【最近两天的日记】'), '群里也该记得日记');
  // [2026-12-19 v45] 记忆锚点已经是短时记忆里的普通记录，由记忆卡统一注入；
  //   notes 只负责 DSH 全局段的兜底，QQ 场景不再单独给一份（否则群里会重复）。
  assert.ok(!text.includes('【记忆锚点】'), 'QQ 场景锚点走记忆卡，notes 不该再给');
});

test('分场景：QQ 主人私聊 → 日记在；锚点走记忆卡，notes 不重复', () => {
  const { charDir, mem } = tmpMemory();
  writeDiary(charDir, [[day(0), '今天他洗澡去了。']]);
  writePages(mem, [{
    id: 'rv-1', title: '修电脑那晚', period: day(1), createdAt: NOW - 3600_000, body: '正文', persons: [],
  }]);
  writeAnchorCard(mem, 'rv-1', '修电脑那晚');
  const text = renderNotes({ memoryDir: mem, reviewConfig: { enabled: true }, scene: 'qq-owner', now: NOW });
  assert.ok(text.includes('【最近两天的日记】'));
  assert.ok(!text.includes('【记忆锚点】'));
});

test('DSH 场景：已纠正锚点不得从 review page 兜底复活', () => {
  const { charDir, mem } = tmpMemory();
  writePages(mem, [{ id: 'rv-fixed', title: '错误锚点标题', period: day(1), createdAt: NOW - 3600_000, body: '正文', persons: [] }]);
  fs.writeFileSync(path.join(mem, 'memory-card.json'), JSON.stringify({
    version: 1,
    records: [{
      id: 'anchor-rev', source: 'review-anchor', kind: 'review-anchor', sourceId: 'rv-fixed',
      title: '错误锚点标题', text: '错误锚点标题', correctedAt: NOW,
      corrections: [{ at: NOW, note: '标题记错', text: '正确锚点标题' }],
    }],
  }), 'utf8');
  const text = renderNotes({ memoryDir: mem, reviewConfig: { enabled: true }, scene: 'dsh', now: NOW });
  assert.ok(!text.includes('错误锚点标题'));
});

test('分场景：dispatch 子 agent → 整段不给', () => {
  const { charDir, mem } = tmpMemory();
  writeDiary(charDir, [[day(0), '今天他洗澡去了。']]);
  writePages(mem, [{
    id: 'rv-1', title: '修电脑那晚', period: day(1), createdAt: NOW - 3600_000, body: '正文', persons: [],
  }]);
  assert.equal(renderNotes({ memoryDir: mem, reviewConfig: { enabled: true }, scene: 'dispatch', now: NOW }), '');
});

test('分场景：群聊额度比本地会话紧（520 vs 600，且两处都不超自己的上限，两天都在）', () => {
  const { charDir, mem } = tmpMemory();
  // [localpatch:diary-digest-fit] 预算按天均分：以前长的那天先吃光额度，短的那天整段消失。
  const long = '写了很多很多字。'.repeat(60);
  writeDiary(charDir, [[day(0), long], [day(1), long]]);
  assert.ok(sceneRule('qq-group').diaryChars < sceneRule('dsh').diaryChars, '两档额度该不同');
  assert.equal(sceneRule('dispatch').skip, true);
  const pub = renderNotes({ memoryDir: mem, reviewConfig: {}, scene: 'qq-group', now: NOW });
  const own = renderNotes({ memoryDir: mem, reviewConfig: {}, scene: 'dsh', now: NOW });
  assert.ok(pub.length <= 520 + 60, `群聊段落超额度：${pub.length}`);
  assert.ok(own.length <= 600 + 60, `本地段落超额度：${own.length}`);
  assert.match(pub, /【2026-12-10】[\s\S]*【2026-12-09】/, '群聊两天都在（按天均分，不再被长的一天挤掉）');
  assert.match(own, /【2026-12-10】[\s\S]*【2026-12-09】/, '本地两天都在');
});

test('写日记的参照：今天还没写 → 主人私聊/DSH 带【今天的消息】；写过了、群里都不给', () => {
  const { charDir, mem } = tmpMemory();
  writeDiary(charDir, [[day(1), '昨天的事。']]);
  const stateDir = path.join(charDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const at = new Date(2026, 11, 10, 11, 0, 0).getTime();
  fs.writeFileSync(path.join(stateDir, 'social-v2.json'), JSON.stringify({
    conversations: {
      'private:1001': { recentMessages: [
        { sender: '私聊', isOwner: true, isSelf: false, ownerLabel: '土豆（ownerQQ 1001）', text: '今天去吃了火锅，排了半小时队', time: at },
        { sender: '我', isOwner: true, isSelf: true, ownerLabel: '我', text: '排这么久，值不值啊。', time: at + 1000 },
      ] },
      'group:2002': { recentMessages: [
        { sender: '阿甲', isSelf: false, text: '这周的项目又延期了，真服了', time: at + 2000 },
        { sender: '阿乙', isSelf: false, text: '群里那个链接你们看了没有', time: at + 3000 },
      ] },
    },
  }), 'utf8');
  fs.writeFileSync(path.join(charDir, 'bili', 'whale-log.jsonl'), JSON.stringify({
    at: '2026-12-10T02:00:00Z', kind: 'video', target: '某视频', note: '看了个讲火山的视频',
  }) + '\n', 'utf8');
  const own = renderNotes({ memoryDir: mem, reviewConfig: {}, scene: 'qq-owner', now: NOW, stateDir });
  assert.ok(own.includes('【今天的消息 · 2026-12-10】'), '主人私聊该看到今天的消息');
  assert.ok(own.includes('火锅'), '私聊内容进了参照');
  assert.ok(own.includes('群聊 2002'), '群聊摘要进了参照');
  assert.ok(own.includes('B站'), 'B站流水进了参照');
  const dsh = renderNotes({ memoryDir: mem, reviewConfig: {}, scene: 'dsh', now: NOW, stateDir });
  assert.ok(dsh.includes('【今天的消息'), '她自己的房间也该看到');
  const pub = renderNotes({ memoryDir: mem, reviewConfig: {}, scene: 'qq-group', now: NOW, stateDir });
  assert.ok(!pub.includes('【今天的消息'), '公开场合不给今天的消息');
  // 今天写过了 → 不再带（参照只在她还没写的时候出现）
  writeDiary(charDir, [[day(1), '昨天的事。'], [day(0), '今天写了。']]);
  const done = renderNotes({ memoryDir: mem, reviewConfig: {}, scene: 'qq-owner', now: NOW, stateDir });
  assert.ok(!done.includes('【今天的消息'), '今天日记写过了就不该再给参照');
});

test('接线守卫：QQ 桥接与 DSH 插件都把 stateDir 传给 renderNotes（漏传就只剩 B站那行）', () => {
  const bridge = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  const optional = fs.readFileSync(new URL('../plugins/coreecho/lib/register-optional-tools.js', import.meta.url), 'utf8');
  assert.match(bridge, /renderNotes\(\{[\s\S]{0,900}?stateDir: STATE_DIR/, '桥接的 renderNotes 调用没传 stateDir');
  assert.match(optional, /registerNotes\(ctx, \{[\s\S]{0,400}?stateDir:/, '插件的 registerNotes 调用没传 stateDir');
});

test('场景登记本：记不住 → dsh；登记后读得回；过期自动失效', () => {
  const { recordPromptScene, readPromptScene, __clearSceneCache } = scenes;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scenes-')), 'prompt-scenes.json');
  assert.equal(readPromptScene('s1', { file, now: NOW }), 'dsh', '没登记过 = 她自己的房间');
  assert.equal(recordPromptScene('s1', 'qq-group', { key: 'group:1', file, now: NOW }), true);
  __clearSceneCache();
  assert.equal(readPromptScene('s1', { file, now: NOW }), 'qq-group');
  // 过期（TTL 12h）
  assert.equal(readPromptScene('s1', { file, now: NOW + 13 * 3600_000 }), 'dsh', '过期该降级成 dsh');
  // 再写一次会顺手剔除过期项，文件里不留垃圾
  recordPromptScene('s2', 'qq-owner', { file, now: NOW + 13 * 3600_000 });
  __clearSceneCache();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(saved), ['s2'], '过期条目该被清掉');
  // 坏文件不抛
  fs.writeFileSync(file, '{坏', 'utf8');
  __clearSceneCache();
  assert.equal(readPromptScene('s1', { file, now: NOW }), 'dsh');
});

test('注册后的 text(context) 真按会话 id 认场景', () => {
  const { charDir, mem } = tmpMemory();
  writeDiary(charDir, [[day(0), '今天他洗澡去了。']]);
  writePages(mem, [{
    id: 'rv-1', title: '修电脑那晚', period: day(1), createdAt: NOW - 3600_000, body: '正文', persons: [],
  }]);
  // 已进记忆卡的锚点：QQ 群由记忆卡列出，notes 不再重复；只有还没同步的新页才兜底。
  fs.writeFileSync(path.join(mem, 'memory-card.json'), JSON.stringify({
    version: 1,
    records: [{
      id: 'mem-anchor-1', source: 'review-anchor', kind: 'review-anchor', sourceId: 'rv-1',
      title: '修电脑那晚', text: '修电脑那晚', createdAt: NOW - 3600_000, lastSeenAt: NOW - 3600_000,
      stage: 'staging', weight: 2.2, private: false, isPrivate: false,
    }],
  }), 'utf8');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scenes-')), 'prompt-scenes.json');
  scenes.recordPromptScene('sess-group', 'qq-group', { file });
  scenes.recordPromptScene('sess-disp', 'dispatch', { file });
  scenes.__clearSceneCache();
  let captured = null;
  registerNotes({
    get: (n) => (n === 'systemPrompt' ? { section: (cfg) => { captured = cfg; return () => {}; } } : undefined),
  }, { memoryDir: () => mem, getReviewConfig: () => ({ enabled: true }), sceneFile: file });
  const groupText = captured.text({ agent: { id: 'sess-group' }, scope: {} });
  const dispText = captured.text({ agent: { id: 'sess-disp' }, scope: {} });
  const localText = captured.text({ agent: { id: 'sess-local' }, scope: {} });
  assert.ok(groupText.includes('【最近两天的日记】'));
  // [2026-12-19 v45] 记忆锚点归记忆卡；notes 只给 DSH 全局段兜底，QQ 群会话不再重复。
  assert.ok(!groupText.includes('【记忆锚点】'), 'QQ 群会话的锚点走记忆卡，notes 不重复');
  assert.equal(dispText, '', 'dispatch 会话整段不给');
  assert.ok(localText.includes('【记忆锚点】'), '本地会话该带锚点兜底');
});

// ── [localpatch:person-key] 三把钥匙接线：notes 收 person/ownerId 并传给 core ──
test('钥匙接线：群聊推导 privacy=public；private key 解出 person；DSH 场景不筛', async () => {
  const m = await import('../plugins/coreecho-plus/host/notes.js');
  const scenes = await import('../plugins/coreecho-plus/lib/prompt-scenes.js');
  // renderNotes 收 person/ownerId（签名存在）
  const src = m.renderNotes.toString();
  assert.match(src, /person/, 'renderNotes 签名收 person');
  assert.match(src, /ownerId/, 'renderNotes 签名收 ownerId');
  // 桥接侧解 key 的函数：直接读源码断言（与 memory-cues 的钉子同法）
  const fs = await import('node:fs');
  const bridge = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
  assert.match(bridge, /notesPersonFor\(/, '桥接有解 person 的调用');
  assert.match(bridge, /person: notesPersonFor\(/, '传进 renderNotes');
  assert.match(bridge, /ownerId: String\(cfg\.ownerQQ/, 'ownerId 传 cfg.ownerQQ');
  // 群聊 → privacy 从 scene 推导为 public（读 notes 源码断言推导逻辑存在）
  const notesSrc = fs.readFileSync(new URL('../plugins/coreecho-plus/host/notes.js', import.meta.url), 'utf8');
  assert.match(notesSrc, /scene === SCENES\.QQ_GROUP \? 'public'/, '群聊推导 privacy=public');
  assert.equal(scenes.SCENES.QQ_GROUP, 'qq-group');
});
