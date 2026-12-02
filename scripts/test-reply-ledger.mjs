// 回复台账：让模型压缩上下文之后还记得「这句我已经回过了」。
//
// 事故背景（2026-11-20）：模型自己 compress 掉上下文，再从摘要里把「小美鱼」那段旧玩笑
// 读成新消息，于是同一句答了两遍；用户看到的是「发一次消息回两遍」。
// 桥接所有已读语义都只给可见性不给确认，所以没有任何地方沉淀「回过没」。
// 这里锁死判据，并检查 bridge.js 真的把这一行接进了唤醒提示与 wait 返回。
import assert from 'node:assert/strict';
import { readBridgeSource } from './lib/bridge-source.mjs'; // [core-extraction:P7b-2] 桥接 + 搬出的路由模块
import fs from 'node:fs';
import {
  ANSWERED_TOLERANCE_MS,
  buildReplyStateLine,
  buildWaitNote,
  clockOf,
  lastPeerMessage,
  replyStateOf,
  snapshotReplyState
} from '../src/reply-ledger.js';

// ── 基本取材 ────────────────────────────────────────────────────────────────
const now = Date.parse('2026-11-20T16:20:00+08:00');
const minute = 60_000;
const peerAt = Date.parse('2026-11-20T16:03:54+08:00');
const selfAt = Date.parse('2026-11-20T16:04:30+08:00');
const incidentRecent = [
  { isSelf: false, seq: 1272, sender: '土豆', text: '小美鱼', time: peerAt },
  { isSelf: true, text: '？小美鱼 你又现编的吧', time: selfAt },
  { isSelf: true, text: '才不美……再说了，鲸鱼，不是鱼，哼', time: selfAt }
];
assert.equal(lastPeerMessage(incidentRecent).seq, 1272);
assert.equal(lastPeerMessage([]), null);

// ── 事故现场：对方最后一句之后她已经回过 → answered ─────────────────────────
const answered = replyStateOf({ recentMessages: incidentRecent, unread: [], lastAiReplyAt: selfAt }, now);
assert.equal(answered.answered, true);
assert.equal(answered.peerSeq, 1272);
assert.equal(answered.selfAt, selfAt);
assert.equal(answered.minutesSincePeer, 16);
const line = buildReplyStateLine(answered);
assert.ok(line.includes('【回话状态】'), '提示必须以【回话状态】开头，模型才认得出这是状态块');
assert.ok(line.includes('seq 1272'), '必须带 seq，方便和 get_unread 对齐');
assert.ok(line.includes('16:03') && line.includes('16:04'), '必须给出双方时间点');
assert.ok(line.includes('已经回过了') && line.includes('别再答一遍'), '必须说清「别重答」');
assert.ok(line.endsWith('\n\n'), '提示后面要留空行，避免和下一块粘成一坨');

// ── 对方又发了新消息 → 不算回过，也不出提示（没回过是常态，别占 token） ──────
const newer = replyStateOf({
  recentMessages: [...incidentRecent, { isSelf: false, seq: 1286, sender: '土豆', text: '好像出问题了', time: now - minute }],
  unread: [],
  lastAiReplyAt: selfAt
}, now);
assert.equal(newer.answered, false);
assert.equal(newer.peerSeq, 1286);
assert.equal(buildReplyStateLine(newer), '');

// ── 同一毫秒收发（对方刚发完立刻回）按容差算「没回过」，不能误判 ──────────────
const sameMs = replyStateOf({
  recentMessages: [{ isSelf: false, text: '在吗', time: selfAt }, { isSelf: true, text: '在', time: selfAt }],
  unread: [],
  lastAiReplyAt: selfAt
}, selfAt + ANSWERED_TOLERANCE_MS - 1);
assert.equal(sameMs.answered, false);

// ── 未读里更新的消息优先：不能在还有未读时说她「已经回过了」 ──────────────────
const withUnread = replyStateOf({
  recentMessages: incidentRecent,
  unread: [{ seq: 1290, sender: '土豆', text: '你看这个', time: now - 2 * minute }],
  lastAiReplyAt: selfAt
}, now);
assert.equal(withUnread.answered, false);
assert.equal(withUnread.peerSeq, 1290);
assert.equal(withUnread.unreadCount, 1);

// ── 空状态：不炸、不出提示 ──────────────────────────────────────────────────
const empty = replyStateOf({}, now);
assert.equal(empty.answered, false);
assert.equal(buildReplyStateLine(empty), '');
assert.equal(buildWaitNote(empty, {}), '');
assert.equal(buildReplyStateLine(null), '');
assert.equal(clockOf(0), '');

// ── wait 返回里的 note 三种口径 ─────────────────────────────────────────────
assert.ok(buildWaitNote(answered, {}).includes('不要再重复回答'));
assert.equal(buildWaitNote(answered, { arrived: true }), '', '等到新消息时不需要再劝她别重答');
assert.ok(buildWaitNote(withUnread, {}).includes('未读'));
const pending = replyStateOf({
  recentMessages: [{ isSelf: false, text: '你去看看那个 repo', time: now - minute }],
  unread: [],
  lastAiReplyAt: selfAt - 30 * minute
}, now);
assert.equal(pending.answered, false);
assert.ok(buildWaitNote(pending, {}).includes('还没回'));

// ── 快照字段：小而稳，供 get_unread/get_recent 结构化读取 ─────────────────────
assert.deepEqual(snapshotReplyState(answered), {
  answered: true, peerSeq: 1272, peerAt, selfAt, unreadCount: 0
});
assert.equal(snapshotReplyState(null), null);

// ── 接线断言：bridge.js 三处都真的用上了 ────────────────────────────────────
const bridge = readBridgeSource();
assert.ok(/from '\.\/reply-ledger\.js(\?rev=[^']*)?'/.test(bridge), 'bridge.js 必须 import reply-ledger');
assert.ok(
  bridge.includes('+ buildReplyStateLine(replyStateOf(st))'),
  '唤醒提示的【此刻状态】后面必须接一行回话状态'
);
assert.ok(
  bridge.includes('packet.replyState = snapshotReplyState(replyStateOf(st))'),
  '唤醒快照必须带 replyState 字段'
);
assert.ok(
  bridge.includes('const waitReplyState = replyStateOf(st)')
  && bridge.includes('replyNote: waitReplyNote'),
  'wait 返回必须带 replyState/replyNote'
);
assert.ok(
  bridge.includes('const promptReplyState = replyStateOf(st)')
  && bridge.includes('replyLine: buildReplyStateLine(promptReplyState).trim() || null'),
  'qq_get_prompt 必须带 replyState/replyLine（事故里模型正是先 get_prompt 再重答）'
);
// 台账不该顺手推进已读水位：那是 qq_mark_read 的事，动了会吞掉真正的未读。
assert.ok(
  !/replyStateOf\([^)]*\)[\s\S]{0,120}acknowledgeMessagesV2/.test(bridge),
  'reply-ledger 不能顺手 acknowledge 未读'
);

console.log('✅ 回复台账通过');
