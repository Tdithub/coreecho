// 独立单测：core/mind-model.js 的知识图持久化与学习（设计稿 v50 F1）
//
// 这层要防的三个毛病（都写成断言）：
//   ① 落卡的数据必须能被读回成同一张图，坏数据不能把 cognize 弄崩；
//   ② 学知识只许碰图，**绝不许碰记忆记录的权重/效价**（设计稿「本地可证伪，LLM 只负责抽取填充」）；
//   ③ LLM 抽出来的边必须有上限与白名单，模型自造的关系词进不了图。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KnowledgeGraph, DEFAULT_RELATIONS, KG_STORAGE_VERSION, KG_MAX_TRIPLES, KG_MAX_TERM_CHARS,
  kgToJSON, kgFromJSON, learnFromRecords, llmExtractAsync, kgSnapshot, templateExtract,
} from '../core/mind-model.js';

function graphWith(triples) {
  const kg = new KnowledgeGraph();
  for (const [s, r, o] of triples) kg.add(s, r, o);
  return kg;
}

test('落卡形状：版本号、关系表、三元组数组', () => {
  const kg = graphWith([['小明', DEFAULT_RELATIONS.isA, '朋友'], ['朋友', DEFAULT_RELATIONS.can, '聊天']]);
  const data = kgToJSON(kg, { learned: 2, at: '2026-12-02T00:00:00.000Z' });
  assert.equal(data.v, KG_STORAGE_VERSION);
  assert.equal(data.at, '2026-12-02T00:00:00.000Z');
  assert.equal(data.learned, 2);
  assert.deepEqual(data.relations, { ...DEFAULT_RELATIONS });
  assert.deepEqual(data.triples, [['小明', '是一种', '朋友'], ['朋友', '可以', '聊天']]);
});

test('往返：写出去再读回来，查询结果一致（含「可以」的祖先传递）', () => {
  const kg = graphWith([
    ['小明', '是一种', '朋友'],
    ['朋友', '是一种', '人'],
    ['人', '可以', '聊天'],
  ]);
  const back = kgFromJSON(JSON.parse(JSON.stringify(kgToJSON(kg))));
  assert.deepEqual(back.infer('小明', back.relations.isA).sort(), ['人', '朋友'].sort());
  assert.equal(back.can('小明', '聊天'), true, '能力边要沿 isA 祖先链传递');
  assert.deepEqual(kgSnapshot(back, '小明'), { 是一种: ['朋友', '人'], 可以: ['聊天'] });
});

test('坏数据：null / 空对象 / 垃圾三元组 → 空图，不抛', () => {
  for (const bad of [null, undefined, {}, { triples: 'nope' }, { triples: [null, [], ['a'], [1, 2, 3]] }]) {
    const kg = kgFromJSON(bad);
    assert.ok(kg instanceof KnowledgeGraph);
    assert.equal(kg.triples.length, 0, JSON.stringify(bad) + ' 不该产出边');
  }
});

test('上限：超过 KG_MAX_TRIPLES 只留最近的，术语超长会被截断', () => {
  const kg = new KnowledgeGraph();
  for (let i = 0; i < KG_MAX_TRIPLES + 25; i += 1) kg.add('s' + i, '可以', 'o' + i);
  const data = kgToJSON(kg);
  assert.equal(data.triples.length, KG_MAX_TRIPLES, '落卡要有硬上限（图不是第二个记忆库）');
  assert.equal(data.triples[data.triples.length - 1][0], 's' + (KG_MAX_TRIPLES + 24), '留最新的（FIFO 丢最老）');
  const long = kgToJSON(graphWith([['长'.repeat(120), '可以', 'o']]));
  assert.equal(long.triples[0][0].length, KG_MAX_TERM_CHARS);
});

test('睡眠期学习：只认「X是Y」模板，认不出的跳过，重复的不再记', () => {
  const kg = new KnowledgeGraph();
  const records = [
    { id: 'a', text: '小明是一种猫', lastSeenAt: '2026-12-02T01:00:00.000Z' },
    { id: 'b', text: '今天天气不错', lastSeenAt: '2026-12-02T02:00:00.000Z' },
    { id: 'c', text: '小明是一种猫', lastSeenAt: '2026-12-02T03:00:00.000Z' },
  ];
  const out = learnFromRecords(kg, records);
  assert.equal(out.scanned, 3);
  assert.equal(out.learned, 2, '两次都命中模板（去重发生在 add 里）');
  assert.equal(kg.triples.length, 1, '同一条边只留一份');
  assert.deepEqual(kg.triples[0], ['小明', '是一种', '猫']);
});

test('睡眠期学习：since 过滤 + limit 按最近优先，非数组/空数组不崩', () => {
  const kg = new KnowledgeGraph();
  const records = [
    { id: 'old', text: 'A是一种B', lastSeenAt: '2026-11-01T00:00:00.000Z' },
    { id: 'new1', text: 'C是一种D', lastSeenAt: '2026-12-02T00:00:00.000Z' },
    { id: 'new2', text: 'E是一种F', lastSeenAt: '2026-12-01T00:00:00.000Z' },
  ];
  const since = Date.parse('2026-11-20T00:00:00.000Z');
  const out = learnFromRecords(kg, records, { since, limit: 1 });
  assert.equal(out.scanned, 1);
  assert.deepEqual(kg.triples, [['C', '是一种', 'D']], 'limit 只取最近的那一条');
  const empty = learnFromRecords(new KnowledgeGraph(), null);
  assert.deepEqual(empty, { scanned: 0, learned: 0, triples: [] });
});

test('学知识绝不碰记忆记录的权重/效价（只进图，不进权重）', () => {
  const kg = new KnowledgeGraph();
  const records = [{
    id: 'r1', text: '小明是一种猫', weight: 2.5, weight0: 1, eValencePos: 0.7, eValenceNeg: 0.1,
    clarity: 0.9, importance: 80, recallCount: 3, forgetState: 'active',
  }];
  const snapshot = JSON.parse(JSON.stringify(records));
  learnFromRecords(kg, records, { limit: 10 });
  assert.deepEqual(records, snapshot, '入参记录一个字段都不许变');
  assert.equal(kg.triples.length, 1);
});

test('LLM 抽取：围栏 JSON 能解，白名单外的关系词一律拒绝', async () => {
  const ok = await llmExtractAsync('随便一段话', { complete: async () => '\u0060\u0060\u0060json\n{"subj":"小明","rel":"是一种","obj":"猫"}\n\u0060\u0060\u0060' });
  assert.deepEqual(ok, { subj: '小明', rel: '是一种', obj: '猫' });

  const badRel = await llmExtractAsync('x', { complete: async () => '{"subj":"a","rel":"导致","obj":"b"}' });
  assert.equal(badRel, null, '关系词必须命中白名单，模型自造的边进不了图');

  const missing = await llmExtractAsync('x', { complete: async () => '{"subj":"a"}' });
  assert.equal(missing, null);

  const garbage = await llmExtractAsync('x', { complete: async () => '我觉得他是猫' });
  assert.equal(garbage, null);

  const throws = await llmExtractAsync('x', { complete: async () => { throw new Error('net'); } });
  assert.equal(throws, null, '模型挂了只返回 null，不抛');

  const noFn = await llmExtractAsync('x', {});
  assert.equal(noFn, null);

  const blank = await llmExtractAsync('   ', { complete: async () => '{"subj":"a","rel":"可以","obj":"b"}' });
  assert.equal(blank, null, '空文本不该浪费一次模型调用');
});

test('LLM 抽取：结果超长会被截断（同一套上限），空图也能被 snapshot 安全处理', async () => {
  const long = await llmExtractAsync('x', { complete: async () => JSON.stringify({ subj: '长'.repeat(100), rel: '可以', obj: 'o' }) });
  assert.equal(long.subj.length, KG_MAX_TERM_CHARS);
  assert.equal(kgSnapshot(null, '小明'), null);
  assert.equal(kgSnapshot(new KnowledgeGraph(), ''), null);
});

test('模板抽取本身：认「是一种」优先于裸「是」，认不出返回 null', () => {
  assert.deepEqual(templateExtract('小明是一种猫'), { subj: '小明', rel: '是一种', obj: '猫' });
  assert.deepEqual(templateExtract('小明是猫'), { subj: '小明', rel: '是一种', obj: '猫' });
  assert.equal(templateExtract('没有关系词'), null);
  assert.equal(templateExtract('是一种猫'), null, '没有主语就不算知识');
});
