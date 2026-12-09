// [localpatch:self-memory] 她自己写的记忆层：登记 / 归整 / 上限 / 注入选择。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SELF_MEMORY_LAYERS, SELF_MEMORY_LAYER_IDS, herWrittenLayers, layerOf,
  normalizeSelfWrite, planSelfNoteRetention, selectSelfMemoryLayers,
} from '../src/self-memory.js';

const NOW = Date.parse('2026-12-09T10:05:00+08:00');

test('登记表：她的三层 vs 系统的两层，作者字段一眼可查', () => {
  assert.deepEqual(herWrittenLayers().sort(), ['diary', 'room', 'self']);
  assert.equal(SELF_MEMORY_LAYERS.leaves.author, 'system', '最近常干的是系统算的，不是她的记忆');
  assert.equal(SELF_MEMORY_LAYERS.digest.author, 'generated', '日签是生成物');
  for (const id of SELF_MEMORY_LAYER_IDS) {
    const l = SELF_MEMORY_LAYERS[id];
    assert.ok(l.label && l.budget, `${id} 有标签和预算归口`);
  }
  assert.equal(layerOf('不存在'), null);
});

test('写入规整：房间笔记自动带时间戳，日记/自述不加', () => {
  const room = normalizeSelfWrite('room', '  记住他爱吃麻辣火锅  ', { now: NOW });
  assert.equal(room.ok, true);
  assert.match(room.line, /^2026-12-09 10:05 记住他爱吃麻辣火锅$/, '房间笔记带时间戳');
  const diary = normalizeSelfWrite('diary', '今天他修了一整天电脑。', { now: NOW });
  assert.equal(diary.line, '今天他修了一整天电脑。', '日记不自加时间戳');
  const self = normalizeSelfWrite('self', '我是一头会偷吃 token 的鲸鱼。', { now: NOW });
  assert.equal(self.ok, true);
  assert.equal(self.line.includes('2026-12-09'), false, '自述不加时间');
});

test('写入规整：超长/空/系统层/未知层都拒绝并说明原因', () => {
  assert.equal(normalizeSelfWrite('room', '').reason, 'empty');
  assert.equal(normalizeSelfWrite('nope', 'x').reason, 'unknown-layer');
  assert.equal(normalizeSelfWrite('leaves', 'x').reason, 'not-her-layer', '系统层不许她写');
  const long = normalizeSelfWrite('room', 'x'.repeat(201));
  assert.equal(long.ok, false);
  assert.match(long.reason, /^too-long:201>200$/, '超长整条拒绝并报出长度（不静默截断）');
  assert.equal(normalizeSelfWrite('room', 'x'.repeat(200)).ok, true, '刚好 200 通过');
});

test('房间笔记上限 80 条：超出部分进待归档，旧在前', () => {
  const lines = Array.from({ length: 85 }, (_, i) => `第${i}条`);
  const r = planSelfNoteRetention(lines);
  assert.equal(r.keep.length, 80);
  assert.equal(r.retire.length, 5);
  assert.equal(r.overflow, 5);
  assert.deepEqual(r.retire.slice(0, 2), ['第0条', '第1条'], '最早 5 条被腾出');
  assert.equal(r.keep[0], '第5条', '保留最新 80 条');
  // 未超限：原样
  const small = planSelfNoteRetention(['a', 'b']);
  assert.deepEqual(small.keep, ['a', 'b']);
  assert.equal(small.overflow, 0);
  // 日记不限条数
  const d = planSelfNoteRetention(Array.from({ length: 200 }, (_, i) => `d${i}`), { layerId: 'diary' });
  assert.equal(d.retire.length, 0, '日记不设条数上限');
});

test('注入选择：只给她写的层（自述已撤，只认日记+笔记），空内容跳过，统计字数', () => {
  const contents = { diary: '日记正文', self: '自述正文', room: '笔记', leaves: '系统算的', digest: '摘要' };
  const her = selectSelfMemoryLayers({ contents });
  // 2026-12-09：self 层 inject:false（与日记+认知模型重复）；
  //            room 层 inject:false（册子里有暗号答案，正文绝不进注入，只注入目录）
  assert.deepEqual(her.layers.map((l) => l.id).sort(), ['diary'], '只剩日记可注入');
  assert.equal(her.totalChars, '日记正文'.length);
  assert.equal(SELF_MEMORY_LAYERS.room.inject, false, '房间正文不注入（暗号在里面）');
  const all = selectSelfMemoryLayers({ contents, author: '*' });
  assert.equal(all.layers.length, 3, 'author=* 拿全部可注入的（self/room 都撤）');
  const excluded = selectSelfMemoryLayers({ contents, exclude: ['diary'] });
  assert.equal(excluded.layers.some((l) => l.id === 'diary'), false);
});
