// [localpatch:memory-find] 接线：memory_find 真的能翻到东西，且房间册子退对了三层目录。
//
// 这条测试要证明的不是「findDocuments 会匹配」（那个 core 有测试），而是：
//   ① 文档真的被取出来了（记忆卡原文 + 房间册子）；
//   ② 房间目录算对（<root>/home/<角色>/，从 memory 往上退三层）——退错一层就是「翻了个空册子」；
//   ③ 翻不到时给她一句「换个词 / 说记不清」，不是一片空白。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerMemoryFind } from '../plugins/coreecho-plus/host/memory-find.js';

function makeWorld() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-find-'));
  const charId = 'char-test';
  const memDir = path.join(root, 'characters', charId, 'memory');
  const roomDir = path.join(root, 'home', charId);
  fs.mkdirSync(memDir, { recursive: true });
  fs.mkdirSync(roomDir, { recursive: true });
  fs.writeFileSync(path.join(memDir, 'memory-card.json'), JSON.stringify({
    records: [
      { id: 'mem_1', title: '和土豆修电脑', text: '那天晚上修电脑修到两点，键盘灯是蓝的', createdAt: '2026-12-08T12:00:00.000Z', speaker: '土豆', scope: 'qq' },
      { id: 'mem_2', title: '吃面', text: '中午吃了碗面', createdAt: '2026-12-07T04:00:00.000Z' },
    ],
  }), 'utf8');
  fs.writeFileSync(path.join(roomDir, '暗号册.md'), '# 暗号\n\n月亮背后那盏灯。\n', 'utf8');
  return { root, memDir };
}

function capture() {
  const box = {};
  const ctx = { get: (n) => (n === 'tools' ? { register: (tool) => { box.tool = tool; return () => {}; } } : null) };
  return { box, ctx };
}

test('memory_find：翻得动记忆卡原文（摘录里带命中的话）', async () => {
  const { memDir } = makeWorld();
  const { box, ctx } = capture();
  registerMemoryFind(ctx, { dir: memDir, log: () => {} });
  assert.equal(box.tool.name, 'memory_find');
  const out = await box.tool.execute({ query: '修电脑' });
  assert.equal(out.total, 1);
  assert.equal(out.hits[0].kind, 'memory');
  assert.match(out.hits[0].excerpt, /修电脑/);
  assert.deepEqual(out.missing, []);
});

test('房间册子：从 memory 往上退三层才找得到（退错一层就是空册子）', async () => {
  const { memDir } = makeWorld();
  const { box, ctx } = capture();
  registerMemoryFind(ctx, { dir: memDir, log: () => {} });
  const out = await box.tool.execute({ query: '月亮' });
  assert.equal(out.total, 1);
  assert.equal(out.hits[0].kind, 'room');
  assert.equal(out.hits[0].title, '暗号册.md');
});

test('翻不到就明说：给 missing 和一句「换个词」', async () => {
  const { memDir } = makeWorld();
  const { box, ctx } = capture();
  registerMemoryFind(ctx, { dir: memDir, log: () => {} });
  const out = await box.tool.execute({ query: '从没发生过的事' });
  assert.equal(out.total, 0);
  assert.deepEqual(out.hits, []);
  assert.match(out.note, /记不清/);
});

test('一次只翻一页：limit 封顶 8，nextCursor 接着往下', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-find-many-'));
  const memDir = path.join(root, 'characters', 'char-x', 'memory');
  fs.mkdirSync(memDir, { recursive: true });
  const records = Array.from({ length: 12 }, (_, i) => ({
    id: `mem_${i}`, title: `生日第 ${i} 次`, text: '生日那天', createdAt: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
  }));
  fs.writeFileSync(path.join(memDir, 'memory-card.json'), JSON.stringify({ records }), 'utf8');
  const { box, ctx } = capture();
  registerMemoryFind(ctx, { dir: memDir, log: () => {} });
  const first = await box.tool.execute({ query: '生日', limit: 50 });
  assert.equal(first.hits.length, 8, 'limit 上限 8（一次别倒出太多）');
  assert.equal(first.total, 12);
  const second = await box.tool.execute({ query: '生日', cursor: first.nextCursor });
  // 断的是「翻得动」这条性质，不猜具体哪条排第一：
  // ① 第二页不重复第一页（游标没从头发）；② 两页合起来正好 12 条不重不漏。
  const idsFirst = first.hits.map((h) => h.id);
  const idsSecond = second.hits.map((h) => h.id);
  assert.equal(idsSecond.length, 4, '第二页只剩余下的 4 条');
  assert.equal(idsSecond.some((id) => idsFirst.includes(id)), false, '第二页不许重复第一页');
  assert.equal(new Set([...idsFirst, ...idsSecond]).size, 12, '两页合起来 12 条不重不漏');
  assert.ok(second.hits.every((h) => h.excerpt.includes('生日')), '摘录里要看得见命中的话');
});

test('enabled === false 时绝不注册（想让她老实说记不清就关掉）', () => {
  const { box, ctx } = capture();
  registerMemoryFind(ctx, { enabled: false, log: () => {} });
  assert.equal(box.tool, undefined);
});
