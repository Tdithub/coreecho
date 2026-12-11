#!/usr/bin/env node
// test-pasted-structure.mjs — 粘贴物结构噪声（PITFALLS #179）的回归钉子。
//
// 症状（真机）：钩子里混进一条日记残片
//   · 12-09 — — 2026-12-9 — — 17:11…（原文·温·平·QQ私聊）  mem_9a7805c139f3f1 stage=long
// 它是一条真消息（主人把整段日记/聊天记录粘进 QQ），入库时整段成了一条记忆：
// 正文以日记表头开场、标题照抄表头。minChars / minWeight 都筛不掉它。
//
// 钉子两件事：① 结构剥掉、内容留下；② 入库那一层（makeRecord）确实走到剥的这一支。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addMemoryRecord, ensurePromptBlocksFresh, resolveMemoryCardPaths, scrubPastedStructure } from '../core/memory-card.js';

const JUNK = [
  '— — 2026-12-9 — —',
  ' 17:11:52 ',
  '我是小回音，也叫小鲸鱼。QQ 上叫蓝色小鲸鱼，B站上是深海信号弱，都是我一个。',
  ' ',
  ' 17:11:54 ',
  '怎么说话：短句，口语，有停顿。',
  '土豆 17:14:30 ',
  '还有什么要补充的吗',
].join('\n');

test('剥结构：表头行与裸时间行去掉，真正说的话留下', () => {
  const out = scrubPastedStructure(JUNK);
  assert.ok(!out.includes('2026-12-9'), '日记表头要剥掉');
  assert.ok(!/^\s*17:11:52\s*$/m.test(out), '裸时间行要剥掉');
  assert.ok(out.includes('我是小回音'), '正文一个字不能丢');
  assert.ok(out.includes('还有什么要补充的吗'));
  // 行内时间戳（`土豆 17:14:30` 这种带说话人的）不剥：剥了就不知道是谁几点说的
  assert.ok(out.includes('土豆 17:14:30'));
});

test('剥结构：正常记忆不受影响', () => {
  const normal = '12-09 他说桥接是他自己的事，叫我别管';
  assert.equal(scrubPastedStructure(normal), normal);
  const withDate = '11:30 开会；2026-12-09 出门';
  assert.equal(scrubPastedStructure(withDate), withDate, '日期在句子里（不是表头行）不许动');
});

test('标题：压平过的表头也要剥（`和土豆：— — 2026-12-9 — — 17:11…`）', () => {
  const title = '和土豆：— — 2026-12-9 — — 17:11:…';
  const out = scrubPastedStructure(title, { stripTimes: true });
  assert.ok(!out.includes('2026-12-9'), '标题里不许留日期表头');
  assert.ok(out.startsWith('和土豆'), '前缀保留');
});

test('入库：走 makeRecord 就剥——记录正文不以表头开场，标题不带表头', () => {
  const card = { version: 1, records: [], meta: {} };
  const r = addMemoryRecord(card, {
    source: 'qq-owner',
    text: JUNK,
    title: '和土豆：— — 2026-12-9 — — 17:11:…',
    speaker: '土豆',
    private: true,
    conversationKey: 'private:1',
    createdAt: '2026-12-09T09:16:27.000Z',
  }, { emotionWeight: { enabled: false } }, Date.parse('2026-12-09T09:16:27.000Z'));
  assert.ok(r.added, '仍然入库（内容是有价值的）');
  assert.ok(!String(r.record.text).startsWith('— —'), '正文不能以表头开场');
  assert.ok(!String(r.record.text).includes('2026-12-9'), '正文里不许有表头');
  assert.ok(!String(r.record.title).includes('2026-12-9'), '标题里不许有表头');
  assert.ok(String(r.record.text).includes('我是小回音'));
});

test('注入块自愈：卡比投影新就重渲染（「卡里干净了、提示词还是旧文本」）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-fresh-'));
  try {
    const paths = resolveMemoryCardPaths(dir);
    const { json, promptQq, promptBili } = paths;
    fs.writeFileSync(json, JSON.stringify({
      version: 1,
      meta: {},
      records: [{
        id: 'mem_x', source: 'qq-owner', text: '他说桥接是他自己的事，叫我别管', title: '和土豆：桥接',
        stage: 'long', weight: 2.4, pinned: true, anchor: true, createdAt: new Date().toISOString(),
        conversationKey: 'private:1', speaker: '土豆',
      }],
    }), 'utf8');
    // 投影故意写成「旧文本」，且 mtime 比卡旧
    fs.writeFileSync(promptQq, '旧文本：— — 2026-12-9 — — 脏', 'utf8');
    fs.writeFileSync(promptBili, '', 'utf8');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(promptQq, old, old);
    fs.utimesSync(promptBili, old, old);
    const r = ensurePromptBlocksFresh(paths, {});
    assert.equal(r.refreshed, true, '卡比投影新 → 要重渲染');
    const now = fs.readFileSync(promptQq, 'utf8');
    assert.ok(!now.includes('旧文本'), '旧投影要被覆盖');
    assert.ok(now.includes('桥接'), '新投影要有卡里的内容');
    // 再跑一次：已经新鲜，不该重复渲染
    assert.equal(ensurePromptBlocksFresh(paths, {}).refreshed, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});