/**
 * scripts/test-notes-qq.mjs — QQ 唤醒提示词里那段注入口的端到端护栏。
 *
 * 为什么单开一支：`renderNotes` 自己的单测（test-notes.mjs）只证明「函数会拼」，
 * 证明不了「桥接真的把它拼进唤醒提示词、且只拼一次」。2026-12-10 实测踩到：
 * 桥接那层的目录解析在测试/子进程里会掉到 legacy `<DSH_HOME>/coreecho/memory`，
 * 日记文件找不到 → try/catch 吞成空串 → golden 六场景那段计数恒 0，看着绿其实没渲染过。
 *
 * 这里断言的是「出现几次」而不是逐字文本：逐字归 golden-wake，次数归这里。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bridgeHarness } from './audit-bridge-harness.mjs';
import { renderNotes } from '../plugins/coreecho-plus/host/notes.js';

const CHAR_ROOT = 'home/.dsh/coreecho/characters/char-mw5te5m9';
const OWNER = '10001';

const DIARY = {
  [`${CHAR_ROOT}/bili/whale-diary.md`]:
    '# 鲸鱼日记\n\n## 2026-11-19\n\n今天在评论区看到有人说夜里听雨声最安心，我也这么觉得。\n',
};

const PAGES = {
  [`${CHAR_ROOT}/memory/review-pages.json`]: {
    version: 1,
    pages: [{
      id: 'rv-fixture-1', title: '修电脑那晚', period: '11-19',
      at: Date.parse('2026-11-19T20:00:00'), chars: 12, body: '正文不该出现在注入里。',
      memberIds: [], tags: [], scene: '', persons: [], relation: '', openCount: 1,
      lastOpenedAt: Date.parse('2026-11-19T21:00:00'), affect: null,
    }],
  },
};

/** 已同步进记忆卡的锚点：QQ 提示词由记忆卡列，notes 不再重复；夹具只验证 notes 不重复给。 */
const CARD = {
  [`${CHAR_ROOT}/memory/memory-card.json`]: {
    version: 1,
    records: [{
      id: 'mem-rv-fixture-1', source: 'review-anchor', kind: 'review-anchor', sourceId: 'rv-fixture-1',
      title: '修电脑那晚', text: '修电脑那晚', createdAt: Date.parse('2026-11-19T20:00:00'),
      lastSeenAt: Date.parse('2026-11-19T20:00:00'), stage: 'staging', weight: 2.2,
      private: false, isPrivate: false,
    }],
  },
};

/** 冷热档按 now 算分，真实时间会让夹具在不同日子翻档 → 测试里把 activeMin 压到 -1 锁住。 */
const REVIEW_ON = { enabled: true, activeMin: -1 };

const count = (text, needle) => String(text).split(needle).length - 1;

async function promptFor({ key, reason = 'question', config, files }) {
  const h = await bridgeHarness({ config, files });
  try {
    h.setMode('reserved2');
    return String(h.buildWakePromptV2(key, reason));
  } finally {
    await h.close();
  }
}

test('群聊：日记摘要照给；记忆锚点走记忆卡，notes 不再单独给', async () => {
  const text = await promptFor({
    key: 'group:456',
    config: { ownerQQ: OWNER, review: REVIEW_ON },
    files: { ...DIARY, ...PAGES, ...CARD },
  });
  assert.equal(count(text, '【最近两天的日记】'), 1, '日记摘要该出现且只出现一次');
  assert.ok(text.includes('夜里听雨声'), '日记正文该带出来');
  // [2026-12-19 v45] 记忆锚点进短时记忆后由记忆卡给（本夹具没有 memory-card prompt，故这里 0）；
  //   notes 在 QQ 场景不再重复一份，避免两处各给一次。
  assert.equal(count(text, '【记忆锚点】'), 0, 'QQ 群锚点走记忆卡，notes 不重复');
  assert.ok(!text.includes('修电脑那晚'), 'notes 不该再把锚点标题塞进 QQ 提示词');
});

test('主人私聊：日记在；记忆锚点走记忆卡，notes 不重复、不泄正文', async () => {
  const text = await promptFor({
    key: `private:${OWNER}`,
    config: { ownerQQ: OWNER, review: REVIEW_ON },
    files: { ...DIARY, ...PAGES, ...CARD },
  });
  assert.equal(count(text, '【最近两天的日记】'), 1);
  assert.equal(count(text, '【记忆锚点】'), 0, 'QQ 私聊锚点走记忆卡，notes 不重复');
  assert.ok(!text.includes('修电脑那晚'), 'notes 不该再把锚点标题塞进 QQ 提示词');
  assert.ok(!text.includes('正文不该出现在注入里'), '锚点正文一个字都不进提示词');
});

test('review.enabled 关着：日记照给，记忆锚点整段不出现', async () => {
  const text = await promptFor({
    key: `private:${OWNER}`,
    config: { ownerQQ: OWNER, review: { enabled: false } },
    files: { ...DIARY, ...PAGES },
  });
  assert.equal(count(text, '【最近两天的日记】'), 1);
  assert.equal(count(text, '【记忆锚点】'), 0);
});

test('没有日记文件：两段都空，提示词照常出（注入失败不能弄坏唤醒）', async () => {
  const text = await promptFor({
    key: `private:${OWNER}`,
    config: { ownerQQ: OWNER, review: REVIEW_ON },
    files: {},
  });
  assert.equal(count(text, '【最近两天的日记】'), 0);
  assert.equal(count(text, '【记忆锚点】'), 0);
  assert.ok(text.includes('【唤醒】'), '主体结构还在');
});

// [localpatch:silent-degradation] #168：降级可以，静默不行——这两种「空」必须能分开。
test('整理稿文件坏了：仍然给空串，但必须留一行痕迹', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-bad-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-bad-state-'));
  try {
    fs.writeFileSync(path.join(dir, 'review-pages.json'), '{ 这不是 JSON', 'utf8');
    const logs = [];
    const out = renderNotes({
      memoryDir: dir, scene: 'private', now: Date.parse('2026-11-19T22:00:00'),
      log: (m) => logs.push(m), stateDir,
    });
    assert.equal(out, '', '坏文件不能把整段注入搞挂');
    assert.equal(logs.length, 1, '「本该有但取不到」必须留痕');
    assert.match(logs[0], /整理稿取不到/, '痕迹要能看出是哪一段');
    assert.ok(logs[0].includes(dir), '痕迹要带目录，否则不知道该去哪找');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(stateDir, { recursive: true, force: true }); }
});

test('本来就没写日记/整理稿：一句日志都不该有（静默属于正常）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-empty-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-empty-state-'));
  try {
    const logs = [];
    const out = renderNotes({
      memoryDir: dir, scene: 'private', now: Date.parse('2026-11-19T22:00:00'),
      log: (m) => logs.push(m), stateDir,
    });
    assert.equal(out, '');
    assert.deepEqual(logs, [], '没数据不是故障，别在日志里制造噪音');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(stateDir, { recursive: true, force: true }); }
});
