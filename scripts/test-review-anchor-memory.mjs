// 记忆锚点作为普通记忆进短时层：只把标题同步成记忆记录，正文/原文留在 review-pages.json。
// 覆盖：维护同步、幂等且不覆盖日常衰减、群/私聊都可见、渲染不泄漏正文、compose 去重与沉底不兜底。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  maintainMemoryCard,
  normalizeMemoryCardConfig,
  renderMemoryCard,
  resolveMemoryCardPaths,
} from '../src/memory-card.js';
import { composeAnchorLines } from '../src/review-anchor.js';

const NOW = Date.parse('2026-12-19T12:00:00+08:00');

function pages() {
  return [{
    id: 'rv-test-1',
    title: '关于名字和壳',
    at: NOW,
    to: 'memory',
    body: '正文只放在这里 BODY_SENTINEL',
    sourceText: '原文也只放在这里 SOURCE_SENTINEL',
    affect: { label: '暖', tone: 0.6 },
  }];
}

function maintained() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anchor-memory-'));
  const cfg = normalizeMemoryCardConfig({});
  const paths = resolveMemoryCardPaths(dir);
  const result = maintainMemoryCard({ paths, config: cfg, reviewPages: pages(), now: NOW });
  return { dir, cfg, paths, result };
}

test('维护时把记忆锚点同步成一条普通短时记忆记录', () => {
  const { dir, paths, result } = maintained();
  try {
    const rec = result.card.records.find(r => r.source === 'review-anchor');
    assert.ok(rec, '应生成 review-anchor 记录');
    assert.equal(rec.sourceId, 'rv-test-1');
    assert.equal(rec.kind, 'review-anchor');
    assert.equal(rec.title, '关于名字和壳');
    assert.equal(rec.text, '关于名字和壳', '卡里只放标题，不放正文');
    assert.equal(rec.stage, 'staging', '初始进短时记忆');
    assert.equal(rec.pinned, false, '不是永久钉住');
    assert.equal(rec.anchor, false, 'anchor:true 是永久钉住，不能设');
    assert.ok(rec.weight < 1.6, '初始权重低于长期线，走普通短时记忆');
    assert.equal(rec.private, false);
    const whole = JSON.stringify(result.card);
    assert.ok(!whole.includes('BODY_SENTINEL'), '正文不搬进卡');
    assert.ok(!whole.includes('SOURCE_SENTINEL'), '原文不搬进卡');
    const readBack = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
    assert.equal(readBack.records.filter(r => r.source === 'review-anchor').length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('再次维护不重复加记录，也不把衰减后的权重/阶段重置', () => {
  const { dir, cfg, paths, result } = maintained();
  try {
    const disk = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
    const rec = disk.records.find(r => r.source === 'review-anchor');
    rec.weight = 2.4;
    rec.stage = 'long';
    fs.writeFileSync(paths.json, `${JSON.stringify(disk, null, 2)}\n`);
    for (let i = 0; i < 3; i++) {
      maintainMemoryCard({ paths, config: cfg, reviewPages: pages(), now: NOW + 1000 });
    }
    const readBack = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
    const list = readBack.records.filter(r => r.source === 'review-anchor');
    assert.equal(list.length, 1, '同一条锚点只保留一条记录');
    assert.equal(list[0].weight, 2.4, '重复同步不能覆盖已衰减权重');
    assert.equal(list[0].stage, 'long', '重复同步不能把长期记忆打回短时');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('锚点在群聊和私聊里都可见，但渲染不泄漏正文', () => {
  const { dir, cfg, result } = maintained();
  try {
    for (const conversationKey of ['group:123', 'private:456']) {
      const text = renderMemoryCard(result.card, {
        config: cfg,
        platform: 'qq',
        conversationKey,
        now: NOW,
        maxChars: 3000,
      });
      assert.ok(text.includes('关于名字和壳'), `${conversationKey} 应显示锚点标题`);
      assert.ok(text.includes('记忆锚点'), '用「记忆锚点」分节');
      assert.ok(!text.includes('BODY_SENTINEL'), '渲染不带正文');
      assert.ok(!text.includes('SOURCE_SENTINEL'), '渲染不带原文');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('compose 不重复展示锚点；沉底后旧页面不能兜底把它捞回来', () => {
  const { dir, result } = maintained();
  try {
    const rec = result.card.records.find(r => r.source === 'review-anchor');
    const live = composeAnchorLines({
      pages: pages(),
      records: result.card.records,
      config: { enabled: true },
      now: NOW,
    });
    assert.equal((live.lines.join('\n').match(/关于名字和壳/g) || []).length, 1, '只出现一次');
    assert.ok(live.lines.some(line => line.includes('记忆锚点')), '有记忆锚点分组');
    assert.ok(live.lines.some(line => line.includes('想细看哪篇')), '保留打开提示');

    rec.weight = 0.1;
    rec.stage = 'staging';
    const sunk = composeAnchorLines({
      pages: pages(),
      records: [rec],
      config: { enabled: true },
      now: NOW,
    });
    assert.equal(sunk.lines.join('\n').includes('关于名字和壳'), false, '沉底后不该再出现');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
