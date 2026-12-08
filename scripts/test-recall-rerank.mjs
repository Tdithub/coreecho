// 唤醒时「二次重排 + 多步导航」（src/recall-rerank.js）的离线单测。
// 覆盖：相关记录被重排到前面 / 不相关的不进候选 / 开关与空 query / 多步导航扩展与收敛 / 渲染块。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localScoreOf, navigateRecall, renderRecallBlock, rerankRecall } from '../src/recall-rerank.js';

const DAY = 86400000;
const now = Date.parse('2026-11-19T12:00:00+08:00');

function rec(over = {}) {
  return {
    id: over.id ?? 'm1',
    title: '',
    text: '',
    tags: [],
    weight: 1,
    clarity: 'clear',
    importance: 60,
    eValence: 0,
    suppression: 0,
    createdAt: new Date(now - 10 * DAY).toISOString(),
    lastSeenAt: new Date(now - 10 * DAY).toISOString(),
    ...over,
  };
}

// 一组互不相关的底噪记录：词面完全不重合，但权重很高。
const noise = Array.from({ length: 12 }, (_, i) => rec({
  id: `noise-${i}`,
  text: `今天吃了${['面条', '米饭', '包子', '饺子', '火锅'][i % 5]}，天气还行，没什么特别的第${i}条`,
  weight: 3 - i * 0.1,
  tags: ['daily'],
}));

test('rerankRecall：跟这句话词面相关的记录被重排到最前', () => {
  const target = rec({ id: 'target', text: '上次说的那个游戏是空洞骑士，超好玩', tags: ['game'], weight: 1 });
  const out = rerankRecall({ query: '上次说的那个游戏叫什么来着', records: [...noise, target], config: { topN: 3 }, now });
  assert.equal(out.picks[0].rec.id, 'target', '相关的那条应该排第一');
  assert.ok(out.picks.length >= 1);
  assert.equal(out.steps, 1);
});

test('rerankRecall：完全不相关的消息不硬塞候选', () => {
  const out = rerankRecall({ query: '晚安', records: noise, config: { topN: 3 }, now });
  assert.equal(out.picks.length, 0, '词面完全不重合时宁可不注入');
  assert.equal(out.reason, 'below_threshold');
});

test('rerankRecall：开关关掉 / 空 query / 空池 都返回空且不抛错', () => {
  assert.equal(rerankRecall({ query: '游戏', records: noise, config: { enabled: false }, now }).picks.length, 0);
  assert.equal(rerankRecall({ query: '   ', records: noise, now }).reason, 'no_query');
  assert.equal(rerankRecall({ query: '游戏', records: [], now }).reason, 'empty_pool');
});

test('rerankRecall：forgotten / 隔离区 / 权重为 0 的记录不参与', () => {
  const pool = [
    rec({ id: 'gone', text: '游戏', clarity: 'forgotten', weight: 5 }),
    rec({ id: 'quar', text: '游戏', quarantined: true, weight: 5 }),
    rec({ id: 'zero', text: '游戏', weight: 0 }),
    rec({ id: 'ok', text: '游戏' }),
  ];
  const out = rerankRecall({ query: '游戏', records: pool, now });
  assert.deepEqual(out.picks.map((p) => p.rec.id), ['ok']);
});

test('rerankRecall：条数不超过 topN', () => {
  const many = Array.from({ length: 10 }, (_, i) => rec({ id: `g-${i}`, text: '游戏 好玩' }));
  const out = rerankRecall({ query: '游戏', records: many, config: { topN: 2 }, now });
  assert.equal(out.picks.length, 2);
});

test('localScoreOf：和记忆卡检索层同一套公式（weight × 抑制 × 情绪滤镜）', () => {
  // [localpatch:v19-alignment] §29 后无 mood（V_cur）时情绪滤镜恒为 1，退化为纯 weight×抑制。
  const r = rec({ weight: 2, suppression: 0.5, eValence: 1 });
  const expect = 2 * (1 - 0.4 * 0.5);
  assert.ok(Math.abs(localScoreOf(r) - expect) < 1e-9, `实际 ${localScoreOf(r)}，期望 ${expect}`);
  // 给正心境 + 正效价 → 放大；给负心境 + 正效价 → 抑制。
  const up = localScoreOf(r, { mood: { V: 1 }, moodGain: 0.3 });
  assert.ok(Math.abs(up - expect * 1.3) < 1e-9, `一致心境应 ×1.3，实际 ${up}`);
  const down = localScoreOf(r, { mood: { V: -1 }, moodGain: 0.3 });
  assert.ok(Math.abs(down - expect * 0.7) < 1e-9, `不一致心境应 ×0.7，实际 ${down}`);
});

test('navigateRecall：第一层不够时顺着标签再翻一层', () => {
  const seed = rec({ id: 'seed', text: '上次说的那个游戏是空洞骑士', tags: ['game'], weight: 0.6 });
  const seed2 = rec({ id: 'seed2', text: '那个游戏的手柄手感不错', tags: ['game'], weight: 0.55 });
  const linked = rec({ id: 'linked', text: '空洞骑士的 DLC 好像还没打完', tags: ['game'], weight: 0.5 });
  const out = navigateRecall({
    query: '上次说的那个游戏叫什么来着',
    records: [seed, seed2, linked, ...noise],
    config: { topN: 3, maxSteps: 2, perStep: 6 },
    now,
  });
  assert.equal(out.steps, 2, '应该走到第二层');
  assert.ok(out.picks.some((p) => p.via === 'linked'), '应该有一条是顺着标签想起来的');
  assert.ok(out.picks.length <= 3);
});

test('navigateRecall：maxSteps=1 时不扩展', () => {
  const seed = rec({ id: 'seed', text: '上次说的那个游戏是空洞骑士', tags: ['game'] });
  const linked = rec({ id: 'linked', text: '空洞骑士 DLC 没打完', tags: ['game'] });
  const out = navigateRecall({ query: '上次说的那个游戏', records: [seed, linked], config: { maxSteps: 1 }, now });
  assert.equal(out.steps, 1);
  assert.equal(out.expanded, 0);
});

test('renderRecallBlock：空列表不产出；有列表时带标题且用拟人化口吻', () => {
  assert.equal(renderRecallBlock([]), '');
  const picks = [{ rec: rec({ id: 'a', text: '你的新头像', speaker: '土荳' }), via: 'direct' }];
  const block = renderRecallBlock(picks, {
    voice: { enabled: true, timeFade: true, fadeDays: 180, compactPlace: true, instruction: true },
    ownerLabel: '土荳',
    platform: 'qq',
    now,
  });
  assert.ok(block.includes('## 这会儿想起来的'));
  assert.ok(block.includes('你的新头像'));
  assert.ok(!block.includes('[清楚]'), '拟人化后不该再带清晰度标签');
});

test('renderRecallBlock：超过 maxChars 会截断', () => {
  const picks = Array.from({ length: 6 }, (_, i) => ({ rec: rec({ id: `x-${i}`, text: `很长的记忆正文${'啊'.repeat(80)}` }), via: 'direct' }));
  const block = renderRecallBlock(picks, { maxChars: 300, now });
  assert.ok(block.length <= 300, `实际 ${block.length}`);
  assert.ok(block.endsWith('…'));
});

// ── [localpatch:liking-recall] 好感偏置接进「翻旧事」这条链 ─────────────────
test('localScoreOf：不传 likeIndex 时与纯权重公式逐字节等价', () => {
  const r = rec({ weight: 2, suppression: 0.3, eValence: 0.5 });
  const expected = 2 * (1 - 0.4 * 0.3);
  assert.equal(localScoreOf(r, { mu: 0.4 }), Math.max(0, expected));
  assert.equal(localScoreOf(r, { mu: 0.4, likeIndex: null, likeCfg: null }), Math.max(0, expected));
});

test('localScoreOf：net=+1 抬到 e^kappaLike、net=-1 压到 e^-kappaLike', () => {
  const r = rec({ weight: 1, text: '主人今天很开心', tags: ['owner'] });
  const idx = (net) => new Map([['owner', net]]);
  const cfg = { kappaLike: 0.3 };
  assert.ok(Math.abs(localScoreOf(r, { likeIndex: idx(1), likeCfg: cfg }) - Math.exp(0.3)) < 1e-9);
  assert.ok(Math.abs(localScoreOf(r, { likeIndex: idx(-1), likeCfg: cfg }) - Math.exp(-0.3)) < 1e-9);
  // 没有 target 的记录（无 tags/无 senderId）不该被任何好感牵连
  const orphan = rec({ weight: 1, text: '无主记录' });
  assert.equal(localScoreOf(orphan, { likeIndex: idx(-1), likeCfg: cfg }), 1);
});

test('navigateRecall：好感偏置会改变 picks 顺序（同一批记录只差 likeIndex）', () => {
  const liked = rec({ id: 'liked', text: '和这个人的旧事', tags: ['qq'], senderId: '100', weight: 1 });
  const disliked = rec({ id: 'disliked', text: '和那个人的旧事', tags: ['qq'], senderId: '200', weight: 1 });
  const base = { query: '旧事', records: [liked, disliked], config: { topN: 2, maxSteps: 1 }, now };
  const idx = new Map([['qq:100', 1], ['qq:200', -1]]); // targetOf = qq:<senderId>
  const without = navigateRecall({ ...base });
  const withLike = navigateRecall({ ...base, likeIndex: idx, likeCfg: { kappaLike: 0.3 } });
  // 关着时两条同权同相关度，顺序由稳定排序决定；开了之后喜欢的那条必须排前面。
  // 反向再验一次：把好感反过来，排在前面的人必须跟着换——否则这条断言会被稳定排序糊过去。
  assert.equal(withLike.picks[0].rec.id, 'liked');
  assert.ok(withLike.picks[0].local > without.picks[0].local, '喜欢的那条本地分应被抬高');
  const flipped = navigateRecall({ ...base, likeIndex: new Map([['qq:100', -1], ['qq:200', 1]]), likeCfg: { kappaLike: 0.3 } });
  assert.equal(flipped.picks[0].rec.id, 'disliked', '好感反过来，排第一的也必须换人');
});
