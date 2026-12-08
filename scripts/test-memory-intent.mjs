// [localpatch:memory-intent] 记忆操作意图识别：单测。
// 覆盖：keep/letGo/inventory 规则命中 · 优先级（letgo 排除句式先于 keep）·
//       目标短语匹配（Dice 命中/不命中）· 无意图句 · 空输入 · 配置钳制。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEMORY_INTENT_VERSION, DEFAULT_MEMORY_INTENT_CONFIG, normalizeMemoryIntentConfig, detectMemoryIntent,
} from '../src/memory-intent.js';

const pool = [
  { id: 'm1', text: '主人说爱吃辣的火锅配冰可乐' },
  { id: 'm2', text: '周末一起打了联机游戏很开心' },
  { id: 'm3', text: '主人加班到很晚看起来很累' },
  { id: 'm4', text: '上次吵架说了很重的话' },
];

test('版本与默认配置', () => {
  assert.equal(MEMORY_INTENT_VERSION, 1);
  assert.ok(DEFAULT_MEMORY_INTENT_CONFIG.matchThreshold > 0);
});

test('keep：主人说「记住…」→ op=keep + 目标命中候选池', () => {
  const r = detectMemoryIntent('记住我爱吃辣的火锅哈', pool);
  assert.equal(r.op, 'keep');
  assert.equal(r.reason, 'keyword:keep+match');
  assert.equal(r.targetId, 'm1', '「爱吃辣的火锅」应命中 m1');
  assert.ok(r.confidence >= 0.9);
  // 「别忘了」同款
  const r2 = detectMemoryIntent('别忘了周末要一起开黑', [{ id: 'g1', text: '周末一起开黑打游戏' }]);
  assert.equal(r2.op, 'keep');
  assert.equal(r2.targetId, 'g1');
});

test('letGo：「不用记了/忘了吧/当我没说」→ op=letgo，且优先于 keep（排除句式）', () => {
  // 关键：letgo 先于 keep 跑，否则 keepRe 的「记」会误吞「不用记了」
  const r = detectMemoryIntent('刚才那事不用记了，当我没说', pool);
  assert.equal(r.op, 'letgo', '排除句式必须走 letgo 不走 keep');
  assert.equal(r.reason, 'keyword:letgo');
  assert.equal(r.targetId, null, '无宾语短语 → 目标交给消费端按最近记录处理');
  const r2 = detectMemoryIntent('上次吵架的事忘了吧，别再提了', pool);
  assert.equal(r2.op, 'letgo');
  assert.equal(r2.targetId, 'm4', '「吵架」短语命中 m4');
});

test('inventory：「你还记得什么」→ op=inventory，无目标', () => {
  const r = detectMemoryIntent('你还记得什么呀，盘点一下嘛', pool);
  assert.equal(r.op, 'inventory');
  assert.equal(r.targetId, null);
  assert.ok(r.confidence >= 0.8);
});

test('无意图句 → none（普通聊天不误触发）', () => {
  for (const t of ['今天天气真好', '我们来聊聊那个游戏', '我饿了想吃东西', '哈哈哈这个梗太好笑了']) {
    const r = detectMemoryIntent(t, pool);
    assert.equal(r.op, 'none', `「${t}」不该触发记忆操作`);
    assert.equal(r.targetId, null);
  }
});

test('目标匹配不上线 → targetId=null，confidence 扣', () => {
  const r = detectMemoryIntent('记住明天下午三点开会', pool);
  assert.equal(r.op, 'keep');
  assert.equal(r.targetId, null, '池里没有相关记录，不硬选');
  assert.ok(r.confidence < 0.9, '匹配不上扣置信度');
  assert.ok(r.candidates.length <= 8, '候选列表有上限');
});

test('空输入/无候选池 → 安全返回', () => {
  assert.equal(detectMemoryIntent('', pool).op, 'none');
  const r = detectMemoryIntent('记住爱吃辣的火锅', []);
  assert.equal(r.op, 'keep');
  assert.equal(r.targetId, null, '池空不给目标');
});

test('normalizeMemoryIntentConfig：越界钳制', () => {
  const c = normalizeMemoryIntentConfig({ matchThreshold: 5, maxCandidates: 0 });
  assert.equal(c.matchThreshold, 1);
  assert.equal(c.maxCandidates, 1);
  assert.deepEqual(normalizeMemoryIntentConfig(null).keepRe, DEFAULT_MEMORY_INTENT_CONFIG.keepRe);
});

test('端到端：意图 → keep/letGo 落到真实卡上', async () => {
  // 用真实 memory-card 验证整条触发链（意图识别 → keepMemoryRecord / letGoMemoryRecord）
  const mem = await import('../src/memory-card.js');
  const card = { records: [{ id: 'q1', text: '上次说了很重的气话', weight: 1.9, stage: 'long', lastSeenAt: Date.now(), promotedAt: Date.now() - 40 * 86400000 }] };
  const intent = detectMemoryIntent('那次气话忘了吧', card.records);
  assert.equal(intent.op, 'letgo');
  assert.equal(intent.targetId, 'q1');
  const r = mem.letGoMemoryRecord(card, intent.targetId, { mode: 'down', now: Date.now() });
  assert.equal(r.letGo, true);
  assert.equal(card.records[0].stage, 'staging', '意图落成操作：长期记忆降一档');
  assert.equal(card.records[0].letGoCount, 1);
});
