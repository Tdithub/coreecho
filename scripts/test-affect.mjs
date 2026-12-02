// 每轮情绪判定（src/affect.js）的离线单测。
// 覆盖：六类语气命中 / 弱信号不算判定 / 平票优先级 / 气口提示文案与长度 / 和她自己心气的冲突提醒。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TONE_GUIDANCE, TONE_ORDER, affectPromptLine, judgeTurnTone,
} from '../src/affect.js';

test('judgeTurnTone：六类语气各命中一次', () => {
  assert.equal(judgeTurnTone('今天真的有点难过，想哭').tone, 'vulnerable');
  assert.equal(judgeTurnTone('烦死了，凭什么又是我').tone, 'distressed');
  assert.equal(judgeTurnTone('说实话，我跟你说个事').tone, 'serious');
  assert.equal(judgeTurnTone('想你了，抱抱').tone, 'warm');
  assert.equal(judgeTurnTone('还记得以前我们一起看的那个视频吗').tone, 'nostalgic');
  assert.equal(judgeTurnTone('哈哈哈哈哈笑死我了').tone, 'playful');
});

test('judgeTurnTone：弱信号不判（空消息 / 普通应答 / 单个单字词）', () => {
  for (const text of ['', '   ', '好的', '嗯', '收到', '草']) {
    const out = judgeTurnTone(text);
    assert.equal(out.tone, 'neutral', `「${text}」不该被判出语气`);
    assert.equal(out.neutral, true);
  }
});

test('judgeTurnTone：平票按优先级（先照顾情绪）', () => {
  // 「离谱」同时在 distressed 和 playful 里，平票时 distressed 优先。
  assert.equal(judgeTurnTone('这也太离谱了').tone, 'distressed');
  // 情绪词更多时按分数取胜。
  assert.equal(judgeTurnTone('好烦啊烦死了，哈哈').tone, 'distressed');
});

test('judgeTurnTone：多关键词累加，hits 记下来方便排查', () => {
  const out = judgeTurnTone('好难过，心里难受，撑不住了');
  assert.equal(out.tone, 'vulnerable');
  assert.ok(out.score >= 6);
  assert.ok(out.hits.includes('难过'));
  assert.ok(out.hits.includes('难受'));
});

test('affectPromptLine：neutral 整段不出现', () => {
  assert.equal(affectPromptLine(judgeTurnTone('好的')), '');
  assert.equal(affectPromptLine(null), '');
  assert.equal(affectPromptLine({ tone: 'neutral' }), '');
});

test('affectPromptLine：每种语气都带自己的接法，且不超过上限', () => {
  for (const tone of TONE_ORDER) {
    const line = affectPromptLine({ tone, score: 3 });
    assert.ok(line.includes('【这一句的情绪】'), `${tone} 少了标题`);
    assert.ok(line.includes(TONE_GUIDANCE[tone]), `${tone} 少了接法`);
    assert.ok(line.length <= 180, `${tone} 超长：${line.length}`);
  }
});

test('affectPromptLine：她自己烦躁/疲惫时，对方脆弱会被额外提醒压脾气', () => {
  const mood = { emotion: '烦躁', intensity: 70 };
  const line = affectPromptLine({ tone: 'vulnerable', score: 3 }, mood);
  assert.ok(line.includes('别把脾气带给他'));

  const calm = affectPromptLine({ tone: 'vulnerable', score: 3 }, { emotion: '平静', intensity: 70 });
  assert.ok(!calm.includes('别把脾气带给他'));

  const low = affectPromptLine({ tone: 'vulnerable', score: 3 }, { emotion: '烦躁', intensity: 20 });
  assert.ok(!low.includes('别把脾气带给他'));
});

test('affectPromptLine：自定义上限生效（下限 60 字，免得把提示截成半句）', () => {
  const line = affectPromptLine({ tone: 'nostalgic', score: 3 }, null, { maxChars: 60 });
  assert.ok(line.length <= 60, `实际 ${line.length}`);
});
