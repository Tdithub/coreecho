// 重复发送守卫：模型压缩上下文后把旧话题当新消息再答一遍，用户看到「发一次回两遍」。
// 这里锁死判据的关键行为，并检查 bridge.js 真的在三条发送出口上接了它。
import assert from 'node:assert/strict';
import { readBridgeSource } from './lib/bridge-source.mjs'; // [core-extraction:P7b-2] 桥接 + 搬出的路由模块
import fs from 'node:fs';
import {
  buildRepeatBlock,
  findRepeatSend,
  normalizeRepeatText,
  repeatGuardOptions,
  repeatSimilarity
} from '../src/repeat-guard.js';

// ── 归一化：标点/空白/符号不算差异 ────────────────────────────────────────────
assert.equal(normalizeRepeatText('？小美鱼 你又现编的吧'), '小美鱼你又现编的吧');
assert.equal(normalizeRepeatText('小美鱼，你又现编'), '小美鱼你又现编');
assert.equal(normalizeRepeatText('  Hello, World!  '), 'helloworld');
assert.equal(normalizeRepeatText(null), '');

// ── 相似度：同义改写高、无关话题低 ────────────────────────────────────────────
assert.equal(repeatSimilarity('abc', 'abc'), 1);
const near = repeatSimilarity(
  normalizeRepeatText('？小美鱼 你又现编的吧'),
  normalizeRepeatText('小美鱼，你又现编')
);
assert.ok(near >= 0.7, `真实重复对必须过阈值，实际 ${near.toFixed(2)}`);
const far = repeatSimilarity(
  normalizeRepeatText('coreecho 真挂上 GitHub 了？名字这下算落地了'),
  normalizeRepeatText('才不美，鲸鱼，不是鱼')
);
assert.ok(far < 0.3, `无关话题不该命中，实际 ${far.toFixed(2)}`);

// ── 真实回归：8 分钟前发过同一句玩笑，再发要被拦下 ────────────────────────────
const now = Date.parse('2026-11-20T16:12:18+08:00');
const st = {
  recentMessages: [
    { isSelf: false, text: '小美鱼', time: now - 9 * 60_000 },
    { isSelf: true, text: '？小美鱼 你又现编的吧', time: now - 8 * 60_000 },
    { isSelf: true, text: '才不美……再说了，鲸鱼，不是鱼，哼', time: now - 8 * 60_000 },
    { isSelf: true, text: 'coreecho 真挂上 GitHub 了？名字这下算落地了', time: now - 4 * 60_000 }
  ]
};
const hits = findRepeatSend({
  recentMessages: st.recentMessages,
  messages: ['小美鱼，你又现编', '才不美，鲸鱼，不是鱼'],
  now
});
assert.equal(hits.length, 1, '批次里第一条是重复，第二条相似度 0.5 不命中');
assert.equal(hits[0].previous, '？小美鱼 你又现编的吧');
assert.equal(hits[0].minutesAgo, 8);
assert.ok(hits[0].similarity >= 0.7);

// 拦下时给模型的响应：要能一眼看懂「你刚说过」并知道下一步怎么做。
const block = buildRepeatBlock(hits);
assert.equal(block.ok, false);
assert.equal(block.code, 'duplicate-message');
assert.match(block.error, /8 分钟前/);
assert.match(block.hint, /压缩/);
assert.equal(block.repeats.length, 1);

// ── 不该误伤的场景 ───────────────────────────────────────────────────────────
// 1) 全新内容
assert.deepEqual(
  findRepeatSend({ recentMessages: st.recentMessages, messages: ['那我先不翻了，别把人家的东西捅出来'], now }),
  []
);
// 2) 用户自己说过同样的话不算（只看 isSelf）
assert.deepEqual(
  findRepeatSend({ recentMessages: [{ isSelf: false, text: '小美鱼，你又现编', time: now - 60_000 }], messages: ['小美鱼，你又现编'], now }),
  []
);
// 3) 短句（< 6 字）不拦：真人会说两遍「好的呀」「嗯嗯」
assert.deepEqual(
  findRepeatSend({ recentMessages: [{ isSelf: true, text: '好的呀', time: now - 60_000 }], messages: ['好的呀'], now }),
  []
);
// 4) 超出窗口不拦（默认 15 分钟）
assert.deepEqual(
  findRepeatSend({ recentMessages: [{ isSelf: true, text: '？小美鱼 你又现编的吧', time: now - 16 * 60_000 }], messages: ['小美鱼，你又现编'], now }),
  []
);
// 5) 同一批里自己重复自己也要拦（minutesAgo=0 → 「刚才」）
const batchHits = findRepeatSend({ recentMessages: [], messages: ['记得改完再开放', '记得改完再开放'], now });
assert.equal(batchHits.length, 1);
assert.equal(batchHits[0].minutesAgo, 0);
assert.match(buildRepeatBlock(batchHits).error, /刚才/);
// 6) hits 有上限，不会因为整批重复而失控
const many = findRepeatSend({
  recentMessages: [{ isSelf: true, text: '记得改完再开放别让人说抄袭', time: now - 60_000 }],
  messages: ['记得改完再开放别让人说抄袭', '记得改完再开放别让人说抄袭', '记得改完再开放别让人说抄袭', '记得改完再开放别让人说抄袭'],
  now
});
assert.equal(many.length, 3);

// ── 配置覆盖 ─────────────────────────────────────────────────────────────────
assert.equal(repeatGuardOptions({}).windowMs, 15 * 60_000);
assert.equal(repeatGuardOptions({}).threshold, 0.7);
assert.equal(repeatGuardOptions({}).minChars, 6);
assert.equal(repeatGuardOptions({ repeatGuardSimilarity: 0.95 }).threshold, 0.95);
assert.equal(repeatGuardOptions({ repeatGuardSimilarity: 5 }).threshold, 1, '阈值上限');
assert.equal(repeatGuardOptions({ repeatGuardSimilarity: 0.1 }).threshold, 0.5, '阈值下限');
assert.equal(repeatGuardOptions({ repeatGuardWindowMs: 0 }).windowMs, 0);
assert.deepEqual(
  findRepeatSend({ recentMessages: [{ isSelf: true, text: '同一句话', time: now - 1000 }], messages: ['同一句话'], now, options: { windowMs: 0 } }),
  [],
  'windowMs=0 等于关掉'
);

// ── bridge.js 接线：三条文本发送出口都要接上 ─────────────────────────────────
const bridge = readBridgeSource();
assert.ok(/from '\.\/repeat-guard\.js(\?rev=[^']*)?'/.test(bridge), 'bridge 必须导入重复守卫');
assert.equal(
  (bridge.match(/const repeatBlock = repeatSendBlock\(st, messages\);/g) || []).length,
  2,
  'send-message 与 send-burst 两条出口都要接'
);
assert.ok(bridge.includes('repeatSendBlock(st, [message])'), '/api/send/* 单条出口也要接');
assert.ok(bridge.includes('function repeatSendBlock(st, messages)'), '守卫包装函数必须存在');
// 接线必须在真正发送之前（否则拦不住），且在限频预占之后无所谓，但一定不能晚于 recordSentMessagesV2。
const guardIdx = bridge.indexOf('const repeatBlock = repeatSendBlock(st, messages);');
// [core-extraction:P7b-2] 发送出口搬进了 routes-socialv2-send.js，拼接文本里桥接本体排在前面，
// 所以从守卫位置往后找同一条出口里的记账行。
const recordIdx = bridge.indexOf('recordSentMessagesV2(key, sentMessages);', guardIdx);
assert.ok(guardIdx > 0 && guardIdx < recordIdx, '守卫要在发送/记账之前');

console.log('✅ 重复发送守卫通过');