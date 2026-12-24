// 对话收尾判断接线：真实 bridge.js 的状态/提示词/收尾接口（VM 夹具，不连真 QQ）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import { createReviewStore } from '../src/bridge/review-store.js';
import * as reviewAnchor from '../core/review-anchor.js';

let failures = 0;
async function test(name, run, options) {
  const h = await bridgeHarness(options);
  try {
    h.setMode('reserved2');
    await run(h);
    console.log('PASS', name);
  } catch (error) {
    failures += 1;
    console.error('FAIL', name, error.message);
  } finally {
    await h.close();
  }
}

const now = Date.now();
function seedChat(h, key = 'private:123') {
  h.appendSocialV2Message(key, '主人', '诶～原来弥叭也会脸红的呀', '诶～原来弥叭也会脸红的呀', false, true, 'm1');
  h.appendSocialV2Message(key, '主人', '那咱们扯平啦，谁都不许先低头', '那咱们扯平啦，谁都不许先低头', false, true, 'm2');
  const st = h.getSocialV2State(key);
  // 模拟她刚发完「嗯嗯」：reserved2 的工具发送会记进 sentTexts / recentMessages，
  // 这里直接补一条 isSelf 的最近消息，等价于「我最后一句是收尾」。
  st.recentMessages.push({
    seq: 0, messageId: null, sender: '弥', userId: null,
    text: '嗯嗯', plain: '嗯嗯', tail: '嗯嗯', isSelf: true,
    isOwner: false, media: [], hasMedia: false, time: now - 30 * 1000,
  });
  st.lastAiReplyAt = now - 30 * 1000;
  // 模拟「这些消息已经通过唤醒快照展示给模型」；close 只确认展示过的水位。
  st.modelSeenSeqs = new Set(st.unread.map((m) => m.seq));
  // 同时走真实入站记忆事件 → 静默缓冲（pendingMemory），这样 flush 时能验证原文冻结与分岔。
  for (const [i, body] of ['诶～原来弥叭也会脸红的呀', '那咱们扯平啦，谁都不许先低头'].entries()) {
    h.recordMemoryInboxEvent({
      key, kind: 'private',
      event: { message_id: `m${i + 1}`, time: Math.floor((now - 90_000 + i * 1000) / 1000), sender: { nickname: '主人' }, user_id: '1', group_id: '' },
      plainContent: body, textContent: body, isOwner: true, quoteTargetIsSelf: false,
    });
  }
  h.recordSelfMemoryEvent(key, '嗯嗯');
  return st;
}

await test('收尾接口：写结束点、保持唤醒配置、返回冷却，不发消息', async (h) => {
  const st = seedChat(h);
  const beforeWc = JSON.stringify(st.wakeConfig);
  const beforeUnread = st.unread.length;
  const r = h.closeConversationV2('private:123', {
    reason: 'natural',
    summary: '聊到扯平这件事',
    nextOpening: '问问她周末去不去看展',
  });
  assert.equal(r.ok, true);
  assert.equal(r.wakeKept, true);
  assert.equal(r.markedCount, beforeUnread);
  assert.equal(r.unreadCount, 0);
  assert.ok(r.cooldownUntil > now);
  assert.equal(st.closure.summary, '聊到扯平这件事');
  assert.equal(st.closure.nextOpening, '问问她周末去不去看展');
  assert.equal(st.closure.reason, 'natural');
  assert.equal(JSON.stringify(st.wakeConfig), beforeWc, '收尾不是潜水：wakeConfig 不能变');
  assert.equal(h.calls.sent.length, 0, '收尾不能发 QQ 消息');
  assert.ok(st.lastActionAt >= now);
});

await test('对方还在提问：收尾接口硬拒绝，状态不变', async (h) => {
  h.appendSocialV2Message('private:123', '主人', '你最近在忙什么', '你最近在忙什么', false, true, 'm3');
  const st = h.getSocialV2State('private:123');
  const before = JSON.stringify({ closure: st.closure, unread: st.unread.length });
  assert.throws(
    () => h.closeConversationV2('private:123', {}),
    (error) => error.statusCode === 409 && error.code === 'open-question' && /先.*回/.test(error.message),
  );
  assert.equal(JSON.stringify({ closure: st.closure, unread: st.unread.length }), before);
});

await test('收尾不走沉睡前观察；唤醒提示带判断块与上次结束点', async (h) => {
  seedChat(h);
  // 关键：当前是潜水配置、刚刚还有新消息 —— mark_read 会被 preSleepWaitBlockedV2 拦，
  // 但 close 不是潜水，必须直接成功（否则「发完嗯嗯想结束」永远要等 5 分钟）。
  const st = h.getSocialV2State('private:123');
  st.wakeConfig.mode = 'diving';
  st.wakeConfig.infinite = true;
  st.wakeConfig.confirmedAt = 0;
  st.preSleepWaitSatisfiedAt = 0;
  st.preSleepWaitObservedAt = 0;
  const r = h.closeConversationV2('private:123', { summary: '收在这里' });
  assert.equal(r.ok, true);
  const prompt = h.buildWakePromptV2('private:123', 'replyCheck');
  assert.match(prompt, /【对话收尾判断】先判断这段是否已经自然走到终点/);
  assert.match(prompt, /qq_close_conversation/);
  assert.match(prompt, /不用沉睡前观察/);
  assert.match(prompt, /上次这段/);
  assert.match(prompt, /收在这里/);
});

await test('冷却只压普通概率唤醒；被叫到/私聊照常醒', async (h) => {
  seedChat(h);
  h.closeConversationV2('private:123', {});
  const st = h.getSocialV2State('private:123');
  assert.equal(h.closureSuppressesWake(st.closure, 'probability'), true);
  assert.equal(h.closureSuppressesWake(st.closure, 'replyCheck'), true);
  assert.equal(h.closureSuppressesWake(st.closure, 'proactiveCheck'), true);
  assert.equal(h.closureSuppressesWake(st.closure, 'atMention'), false);
  assert.equal(h.closureSuppressesWake(st.closure, 'question'), false);
  assert.equal(h.closureSuppressesWake(st.closure, 'private'), false);
});

await test('对方再开口：私聊重开；群聊普通消息不重开、叫到才重开', async (h) => {
  seedChat(h);
  h.closeConversationV2('private:123', {});
  const st = h.getSocialV2State('private:123');
  const reopened = h.noteClosureReopenV2('private:123', st, { plain: '嗯嗯', text: '嗯嗯' });
  assert.equal(reopened, true);
  assert.ok(st.closure.reopenedAt > 0);

  h.appendSocialV2Message('group:456', '群友', '今天吃啥', '今天吃啥', false, false, 'g1');
  h.closeConversationV2('group:456', {});
  const gst = h.getSocialV2State('group:456');
  assert.equal(h.noteClosureReopenV2('group:456', gst, { plain: '今天吃啥', text: '今天吃啥' }), false);
  assert.equal(h.noteClosureReopenV2('group:456', gst, { plain: '弥在吗', text: '弥在吗', directAddress: true }), true);
});

await test('关掉开关：收尾接口 403，提示词不注入判断块', async (h) => {
  seedChat(h);
  h.cfg.socialV2.closure = { enabled: false };
  assert.throws(() => h.closeConversationV2('private:123', {}), (error) => error.statusCode === 403);
  const prompt = h.buildWakePromptV2('private:123', 'replyCheck');
  assert.doesNotMatch(prompt, /先判断这段是否已经自然走到终点/);
}, { config: { socialV2: { closure: { enabled: false } } } });

await test('收尾记录进状态接口所需的持久化字段', async (h) => {
  seedChat(h);
  h.closeConversationV2('private:123', { summary: '话题聊完', nextOpening: '下次问问看展' });
  const st = h.getSocialV2State('private:123');
  const saved = JSON.parse(JSON.stringify(st.closure));
  assert.equal(saved.summary, '话题聊完');
  assert.equal(saved.kind, 'private');
  assert.ok(saved.at > 0);
});

function expireMemoryHold(h, key = 'private:123') {
  const st = h.getSocialV2State(key);
  st.memoryLastActivityAt = Date.now() - h.memoryHoldMsV2() - 1;
  h.flushMemoryHoldV2(key);
  return st;
}

function inboxPath(h) { return path.join(h.temp, 'dsh', 'coreecho', 'memory', 'memory-inbox.jsonl'); }
function inboxRaw(h) {
  const p = inboxPath(h);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '';
}
function inboxLines(h) {
  const raw = inboxRaw(h);
  return raw ? raw.split('\n') : [];
}

await test('静默满 10 分钟挂记忆锚点提示：原文先冻结，下一次唤醒带整段对话；不写→回合结束才进普通记忆', async (h) => {
  seedChat(h);
  const r = h.closeConversationV2('private:123', { summary: '聊到扯平' });
  assert.equal(r.ok, true);
  const st = h.getSocialV2State('private:123');
  // [localpatch:memory-hold] 收尾只写结束点：先缓冲 10 分钟，期间有人说话就不挂提示。
  assert.ok(!h.isReviewCuePendingV2(st), '收尾那一刻不能立刻挂提示');
  assert.ok(Number(st.memoryLastActivityAt) > 0, '收尾后静默计时还在等，满 10 分钟没人说话才 flush');
  expireMemoryHold(h);
  assert.ok(st.reviewCueLine.includes('这段聊完了'), '静默满 10 分钟后 flush 要挂上提示');
  assert.ok(st.reviewCueTranscript.includes('诶～原来弥叭也会脸红的呀'), '第一条也要在');
  assert.ok(st.reviewCueTranscript.includes('那咱们扯平啦，谁都不许先低头'), '第二条也要在');
  assert.ok(st.reviewCueTranscript.includes('嗯嗯'), '她自己的回话也要在');
  assert.equal(st.pendingMemory.length, 0, 'flush 先把原文从静默缓冲挪进分岔缓冲');
  assert.equal(h.isMemoryChoicePendingV2(st), true, '静默到点后进入「等她写/不写」');
  assert.ok(Number(st.memoryChoiceAt) > 0, '分岔起点要记下');
  assert.equal(st.memoryChoiceRaw.length, 3, '主人两句 + 她一句原文冻结在 memoryChoiceRaw');
  assert.equal(inboxRaw(h), '', '她还没写、也没说不写之前，原文不能先写进 memory-inbox');
  assert.equal(st.reviewCueShownAt, 0, '还没摆过');
  const prompt = String(h.buildWakePromptV2('private:123', 'replyCheck') || '');
  assert.ok(prompt.includes('【刚才那段对话】'), '唤醒要带整段对话块');
  assert.ok(prompt.includes('那咱们扯平啦') && prompt.includes('嗯嗯'), '整段会话原文都要在，而不是候选条目');
  assert.ok(st.reviewCueShownAt > 0, '摆过要记 shownAt');
  // 这一轮结束了，她没写：此时原文才作为普通记忆进感时层（inbox）。
  assert.equal(h.maybeResolveMemoryChoiceAtTurnEndV2('private:123'), true, '提示展示过的那一轮结束，才按「没写」落定');
  assert.equal(h.isMemoryChoicePendingV2(st), false);
  assert.equal(st.memoryChoiceRaw.length, 0, '分岔缓冲落定后清空');
  assert.equal(st.reviewCueAt, 0, '一次性提示退休');
  assert.equal(st.reviewCueLine, '');
  assert.equal(st.reviewCueTranscript, '');
  const lines = inboxLines(h);
  assert.equal(lines.length, 3, '不写：原文三句作为普通记忆写进 inbox');
  assert.match(lines.map((l) => l).join('\n'), /那咱们扯平啦/);
  const again = String(h.buildWakePromptV2('private:123', 'replyCheck') || '');
  assert.ok(!again.includes('【刚才那段对话】'), '同一段会话只摆一次，落定后不能每轮重念');
}, { config: { review: { enabled: true } } });

await test('写了记忆锚点：分岔按「写」落定 → 原文不再作为普通记忆进感时', async (h) => {
  seedChat(h);
  h.closeConversationV2('private:123', { summary: '聊到扯平' });
  const st = h.getSocialV2State('private:123');
  expireMemoryHold(h);
  h.buildWakePromptV2('private:123', 'memory-idle');
  assert.equal(h.isMemoryChoicePendingV2(st), true);
  assert.equal(st.memoryChoiceRaw.length, 3, '原文正冻结着等她决定');
  // 模拟 review_write 成功：先 resolv 掉分岔，再做后续；原文整段不再进 inbox。
  assert.equal(h.resolveMemoryChoiceV2('private:123', st, { written: true, reason: 'review-write' }), true);
  assert.equal(h.isMemoryChoicePendingV2(st), false);
  assert.equal(st.memoryChoiceRaw.length, 0);
  assert.equal(st.reviewCueAt, 0, '写过之后不再留提示');
  assert.equal(inboxRaw(h), '', '写了印象：原文一句都不能作为普通记忆进 inbox');
  // 再拨一次静默到点也不会把这段已经写过的原文补写进普通记忆。
  st.memoryLastActivityAt = Date.now() - h.memoryHoldMsV2() - 1;
  h.flushMemoryHoldV2('private:123');
  assert.equal(inboxRaw(h), '', '写过印象的原文不会在后续 flush 里漏进普通记忆');
}, { config: { review: { enabled: true } } });

await test('写了记忆锚点：整段原文挂在印象页下面作参考，仍不进普通记忆', async (h) => {
  seedChat(h);
  h.closeConversationV2('private:123', { summary: '聊到扯平' });
  const st = h.getSocialV2State('private:123');
  expireMemoryHold(h);
  h.buildWakePromptV2('private:123', 'memory-idle');
  assert.equal(h.isMemoryChoicePendingV2(st), true);
  const transcript = String(st.reviewCueTranscript);
  const dir = path.join(h.temp, 'dsh', 'coreecho', 'memory');
  const store = createReviewStore({ fs, path, memoryDir: dir, core: reviewAnchor });
  const wrote = store.write({ id: 'rv-source-test', title: '扯平那晚', body: '写完心里轻一点。' }, { now: Date.now() });
  assert.equal(wrote.ok, true);
  // 模拟 review_write 成功的 tool/result：bridge 先挂原文，再落定分岔。
  const done = h.completeReviewWriteV2('private:123', 'sess-x', 'call-x', { text: JSON.stringify({ id: 'rv-source-test', title: '扯平那晚' }) });
  assert.equal(done, true);
  assert.equal(h.isMemoryChoicePendingV2(st), false);
  assert.equal(st.reviewCueAt, 0);
  const page = store.load(dir).find((p) => p.id === 'rv-source-test');
  assert.ok(page && page.sourceText.includes('诶～原来弥叭也会脸红的呀'));
  assert.ok(page.sourceText.includes('那咱们扯平啦') && page.sourceText.includes('嗯嗯'));
  assert.equal(page.sourceText, transcript, '原文参考就是冻结的整段原文');
  const opened = store.open({ id: 'rv-source-test' }, { now: Date.now() + 1000 });
  assert.equal(opened.hasSource, true);
  assert.ok(opened.text.indexOf('写完心里轻一点。') < opened.text.indexOf('【原文参考】'));
  assert.ok(opened.text.includes('诶～原来弥叭也会脸红的呀'));
  assert.equal(inboxRaw(h), '', '写了印象：原文仍不能作为普通记忆进 inbox');
});

await test('已保存的历史回执不能把本轮原文挂到过去的页或替本轮作出选择', async h => {
  const key = 'private:123';
  const st = seedChat(h);
  const store = createReviewStore({ fs, path, memoryDir: path.join(h.temp, 'dsh', 'coreecho', 'memory'), core: reviewAnchor });
  const input = { title: '上次', body: '旧整理' };
  const request = { sessionId: 'session', callId: 'past' };
  assert.ok(store.write(input, { request }).ok);
  Object.assign(st, { memoryChoiceAt: Date.now(), reviewCueTranscript: '新对话', memoryChoiceRaw: [{ text: '新对话' }] });
  const before = fs.readFileSync(store.file());
  const result = store.write(input, { request });
  assert.equal(result.replayed, true);
  assert.equal(h.completeReviewWriteV2(key, request.sessionId, request.callId, { text: JSON.stringify(result) }), false);
  assert.equal(st.reviewCueTranscript, '新对话');
  assert.ok(h.isMemoryChoicePendingV2(st));
  assert.equal(st.memoryChoiceRaw.length, 1);
  assert.deepEqual(fs.readFileSync(store.file()), before);
  const persisted = JSON.parse(fs.readFileSync(path.join(h.temp, 'state', 'social-v2.json'), 'utf8')).conversations[key];
  assert.equal(persisted.reviewReplayAt, st.memoryChoiceAt);
  st.reviewCueAt = st.reviewCueShownAt = st.memoryChoiceAt;
  assert.equal(h.maybeResolveMemoryChoiceAtTurnEndV2(key), false);
  assert.equal(h.isMemoryChoicePendingV2(st), false);
  assert.equal(st.reviewAttachmentHolds[0].code, 'REVIEW_REPLAY_UNBOUND');
  assert.equal(st.reviewAttachmentHolds[0].transcript, '新对话');
  assert.equal(st.reviewAttachmentHolds[0].raw[0].text, '新对话');
  assert.equal(h.resolveMemoryChoiceV2(key, st, { written: false, reason: 'review-round-turn-end' }), false);
  assert.equal(st.reviewAttachmentHolds.length, 1);
  assert.equal(st.reviewReplayAt, 0);
  assert.equal(inboxRaw(h), '');
  assert.equal(h.calls.sent.length, 0);
});

await test('回执重放后同轮确实另写新页，只给新页附原文', async h => {
  const key = 'private:123';
  const st = seedChat(h);
  const store = createReviewStore({ fs, path, memoryDir: path.join(h.temp, 'dsh', 'coreecho', 'memory'), core: reviewAnchor });
  const input = { title: '同标题', body: '同正文' };
  const receipt = callId => ({ text: JSON.stringify(store.write(input, { request: { sessionId: 's', callId } })) });
  receipt('old');
  Object.assign(st, { memoryChoiceAt: Date.now(), reviewCueTranscript: '本轮原文', memoryChoiceRaw: [{ text: '本轮原文' }] });
  assert.equal(h.completeReviewWriteV2(key, 's', 'old', receipt('old')), false);
  assert.equal(h.completeReviewWriteV2(key, 's', 'new', receipt('new')), true);
  assert.deepEqual(store.load().map(p => p.sourceText), ['', '本轮原文']);
  assert.equal(st.reviewReplayAt, 0);
  assert.equal(st.reviewAttachmentHolds?.length ?? 0, 0);
  assert.equal(inboxRaw(h), '');
});

await test('分岔期间新消息不丢：先留在缓冲，落定后另起下一段', async (h) => {
  seedChat(h);
  h.closeConversationV2('private:123', { summary: '聊到扯平' });
  const st = h.getSocialV2State('private:123');
  expireMemoryHold(h);
  h.buildWakePromptV2('private:123', 'memory-idle');
  // 等她决定写/不写的这段时间，又进来一句新消息。
  const fresh = '分岔期间新进来的一句';
  h.appendSocialV2Message('private:123', '主人', fresh, fresh, false, true, 'm9');
  h.recordMemoryInboxEvent({
    key: 'private:123', kind: 'private',
    event: { message_id: 'm9', time: Math.floor(Date.now() / 1000), sender: { nickname: '主人' }, user_id: '1', group_id: '' },
    plainContent: fresh, textContent: fresh, isOwner: true, quoteTargetIsSelf: false,
  });
  assert.equal(st.pendingMemory.length, 1, '新消息在静默缓冲里等下一段');
  st.memoryLastActivityAt = Date.now() - h.memoryHoldMsV2() - 1;
  h.flushMemoryHoldV2('private:123');
  assert.equal(h.isMemoryChoicePendingV2(st), true, '上一段没落定，不急着开下一段');
  assert.equal(st.pendingMemory.length, 1, '分岔没落定前，新消息不能被冲掉');
  assert.equal(st.memoryChoiceRaw.length, 3, '上一段冻结原文还完整着');
  assert.equal(h.maybeResolveMemoryChoiceAtTurnEndV2('private:123'), true);
  assert.equal(st.memoryChoiceAt, 0);
  assert.equal(st.pendingMemory.length, 1, '上一段落定后，新消息还在下一段缓冲里');
  assert.equal(inboxLines(h).length, 3, '落定后只有上一段三句进了 inbox');
  // 下一段静默到点：新消息才进它自己的冻结原文。
  st.memoryLastActivityAt = Date.now() - h.memoryHoldMsV2() - 1;
  h.flushMemoryHoldV2('private:123');
  assert.equal(h.isMemoryChoicePendingV2(st), true);
  assert.equal(st.memoryChoiceRaw.length, 1, '新消息成为下一段的冻结原文');
  assert.match(st.reviewCueTranscript, /分岔期间新进来的一句/);
}, { config: { review: { enabled: true } } });

await test('每次静默 flush 都提示：连轴转的短会话也不受 6 小时/每天次数限制', async (h) => {
  seedChat(h);
  h.closeConversationV2('private:123', {});
  expireMemoryHold(h);
  h.buildWakePromptV2('private:123', 'replyCheck');
  const st = h.getSocialV2State('private:123');
  // 第一段这一轮结束，她没写：先落定第一段（原文进普通记忆），第二段才能另起。
  assert.equal(h.maybeResolveMemoryChoiceAtTurnEndV2('private:123'), true);
  // 第二段：对方又开口，聊一句再收尾；时间离上一回 flush 只差几毫秒（远小于旧的 6 小时/30 分钟门槛）
  await new Promise((resolve) => setTimeout(resolve, 5));
  h.appendSocialV2Message('private:123', '主人', '还有一件小事', '还有一件小事', false, true, 'm3');
  h.recordMemoryInboxEvent({
    key: 'private:123', kind: 'private',
    event: { message_id: 'm3', time: Math.floor(Date.now() / 1000), sender: { nickname: '主人' }, user_id: '1', group_id: '' },
    plainContent: '还有一件小事', textContent: '还有一件小事', isOwner: true, quoteTargetIsSelf: false,
  });
  h.noteClosureReopenV2('private:123', st, { plain: '还有一件小事', text: '还有一件小事' });
  h.recordSentMessagesV2('private:123', ['嗯你说']);
  st.lastAiReplyAt = Date.now();
  st.modelSeenSeqs = new Set(st.unread.map((m) => m.seq));
  const r2 = h.closeConversationV2('private:123', {});
  assert.equal(r2.ok, true);
  assert.ok(!h.isReviewCuePendingV2(st), '下一段收尾也不立刻挂');
  expireMemoryHold(h);
  assert.ok(st.reviewCueLine.includes('这段聊完了'), '第一段刚摆过，第二段静默完照样要有提示');
  assert.ok(st.reviewCueTranscript.includes('还有一件小事'), '第二段的新对话要进来');
  assert.ok(!st.reviewCueTranscript.includes('那咱们扯平啦'), '上一段已经整理/摆过的不重复带');
  assert.equal(st.reviewCueShownAt, 0, '新一轮要重新等下一次唤醒');
}, { config: { review: { enabled: true } } });

await test('整段对话按时间排序：实时缓冲与 recentMessages 兜底合并不是按拼接顺序', async (h) => {
  const st = seedChat(h);
  st.reviewDialogue = [
    {
      time: now - 60 * 1000, sender: '我', ownerLabel: '我', isSelf: true,
      text: '缓冲里后一句', plain: '缓冲里后一句',
    },
    {
      time: now - 180 * 1000, sender: '主人', ownerLabel: '主人', isSelf: false,
      text: '缓冲里最早一句', plain: '缓冲里最早一句',
    },
  ];
  h.closeConversationV2('private:123', {});
  expireMemoryHold(h);
  const transcript = String(st.reviewCueTranscript || '');
  const indexEarly = transcript.indexOf('缓冲里最早一句');
  const indexLate = transcript.indexOf('缓冲里后一句');
  const indexLast = transcript.indexOf('嗯嗯');
  assert.ok(indexEarly >= 0 && indexLate >= 0 && indexLast >= 0, '三句都在整理材料里');
  assert.ok(indexEarly < indexLate && indexLate < indexLast, '输出按时间从旧到新，不按两个来源的拼接顺序');
}, { config: { review: { enabled: true } } });

await test('长会话：消息超过 recentMessages 窗口，静默 flush 的整段对话也不丢开头', async (h) => {
  seedChat(h);
  for (let i = 1; i <= 130; i += 1) {
    h.appendSocialV2Message('private:123', '主人', `长会话第${i}句`, `长会话第${i}句`, false, true, `long-${i}`);
  }
  h.recordSentMessagesV2('private:123', ['最后收个尾']);
  const st = h.getSocialV2State('private:123');
  assert.ok(st.recentMessages.length <= 100, '前提：滚动窗口确实只留 100 条');
  const r = h.closeConversationV2('private:123', {});
  assert.equal(r.ok, true);
  assert.ok(!h.isReviewCuePendingV2(st), '没到 10 分钟静默不挂提示');
  expireMemoryHold(h);
  assert.ok(st.reviewCueTranscript.includes('诶～原来弥叭也会脸红的呀'), '窗口外的开头第一句也要在整段对话里');
  assert.ok(st.reviewCueTranscript.includes('长会话第1句'), '超出窗口的第一句不能在整理里丢掉');
  assert.ok(st.reviewCueTranscript.includes('长会话第130句'), '最后一句也在');
  assert.ok(st.reviewCueTranscript.includes('最后收个尾'), '她自己最后那句也要在');
  assert.equal(st.reviewDialogue.length, 0, '静默 flush 读完清空本段缓冲，下一段重新累积');
}, { config: { review: { enabled: true } } });

await test('页已写而原文保存失败：跨回合保留，重新整理只补原页，不进普通记忆', async (h) => {
  const key = 'private:123';
  h.setPresets(['standard']);
  h.setReady(true);
  const sid = await h.ensureSession(key);
  const st = seedChat(h);
  expireMemoryHold(h);
  h.buildWakePromptV2(key, 'memory-idle');
  const transcript = st.reviewCueTranscript;
  assert.ok(transcript);
  const dir = path.join(h.temp, 'dsh', 'coreecho', 'memory');
  const store = createReviewStore({ fs, path, memoryDir: dir, core: reviewAnchor });
  const page = { id: 'rv-original', title: '整理', body: '正文' };
  assert.equal(store.write(page).ok, true);
  const tmp = `${store.file()}.tmp`;
  fs.mkdirSync(tmp);
  const receipt = { text: JSON.stringify({ id: page.id, title: page.title, chars: 2, pages: 1, updated: false }) };
  h.reviewWriteCallArgs.set(sid, new Map([['call', page]]));
  assert.equal(h.completeReviewWriteV2(key, sid, 'call', receipt), false);
  assert.equal(h.maybeResolveMemoryChoiceAtTurnEndV2(key), false);
  assert.equal(h.resolveMemoryChoiceV2(key, st, { written: false, reason: 'review-round-turn-end' }), false);
  assert.equal(st.reviewCueTranscript, transcript);
  assert.equal(st.memoryChoiceRaw.length, 3);
  const saved = JSON.parse(fs.readFileSync(path.join(h.temp, 'state', 'social-v2.json'), 'utf8')).conversations[key];
  assert.equal(saved.reviewAttachmentPending.id, page.id);
  assert.equal(saved.reviewCueTranscript, transcript);
  assert.ok(saved.reviewAttachmentPending.version);
  for (const edit of [{ body: '改写' }, { title: '改名' }, { at: 1 }, {}]) {
    const original = store.load()[0];
    const book = { pages: [{ ...original, ...edit }] };
    const restarted = await bridgeHarness({
      config: { socialV2: { agentPreset: 'standard' } },
      globals: { activeMemoryPaths: () => ({ dir }) },
      files: { 'state/social-v2.json': { conversations: { [key]: saved } } },
    });
    try {
      restarted.setMode('reserved2');
      restarted.setReady(true);
      restarted.setPresets(['standard']);
      await restarted.ensureSession(key);
      const current = restarted.getSocialV2State(key);
      const before = fs.readFileSync(store.file());
      fs.writeFileSync(store.file(), JSON.stringify(book));
      try {
        const result = await restarted.startReviewRoundV2(key, 'self');
        if (Object.keys(edit).length) {
          assert.equal(result.code, 'REVIEW_TARGET_CHANGED');
          assert.equal(current.reviewAttachmentHolds[0].transcript, transcript);
          assert.equal(restarted.isMemoryChoicePendingV2(current), false);
          assert.equal(fs.readFileSync(store.file(), 'utf8'), JSON.stringify(book));
        } else {
          assert.equal(result.code, 'REVIEW_SAVE_FAILED');
          assert.equal(current.reviewCueTranscript, transcript);
          fs.rmdirSync(tmp);
          try {
            assert.equal((await restarted.startReviewRoundV2(key, 'self')).attachmentRetried, true);
            assert.equal(store.load()[0].sourceText, transcript);
          } finally { fs.mkdirSync(tmp); }
        }
        assert.equal(inboxRaw(restarted), '');
      } finally { fs.writeFileSync(store.file(), before); }
    } finally { await restarted.close(); }
  }
  assert.equal((await h.startReviewRoundV2(key, 'self')).ok, false);
  fs.rmdirSync(tmp);
  const lock = `${store.file()}.lock`;
  fs.mkdirSync(lock);
  try {
    const busy = await h.startReviewRoundV2(key, 'self');
    assert.equal(busy.code, 'REVIEW_BUSY');
    assert.equal(busy.reason, 'attachment-pending');
    assert.equal(st.reviewAttachmentPending.version, saved.reviewAttachmentPending.version);
    assert.equal(st.reviewCueTranscript, transcript);
    assert.equal(store.load()[0].sourceText, '');
  } finally { fs.rmdirSync(lock); }
  assert.equal(store.write({ ...page, id: 'other' }).ok, true);
  assert.equal(h.completeReviewWriteV2(key, sid, 'another', { text: '{"id":"other"}' }), false);
  const retry = await h.startReviewRoundV2(key, 'self');
  assert.equal(retry.attachmentRetried, true, JSON.stringify(retry));
  assert.equal(h.isMemoryChoicePendingV2(st), false);
  assert.equal(store.load()[0].sourceText, transcript);
  assert.equal(store.load()[1].sourceText, '');
  assert.equal(inboxRaw(h), '');
  assert.equal(h.calls.sent.length, 0);
}, { config: { review: { enabled: true }, socialV2: { agentPreset: 'standard' } } });

await test('无编号、原文超限连续两次转待核对，下一段仍能整理', async h => {
  const key = 'private:123';
  h.setReady(true);
  h.setPresets(['standard']);
  const sid = await h.ensureSession(key);
  const st = h.getSocialV2State(key);
  const store = createReviewStore({ fs, path, memoryDir: path.join(h.temp, 'dsh', 'coreecho', 'memory'), core: reviewAnchor });
  assert.ok(store.write({ id: 'r', title: '标题', body: '正文', sourceText: '甲'.repeat(200000) }).ok);
  const before = fs.readFileSync(store.file());
  for (const [id, text] of [['', '一'], ['r', '二']]) {
    Object.assign(st, { memoryChoiceAt: Date.now(), reviewCueTranscript: text, memoryChoiceRaw: [{ text }] });
    assert.equal(h.completeReviewWriteV2(key, sid, 'c', { text: JSON.stringify({ id, title: '标题', chars: 2 }) }), false);
    assert.equal(h.isMemoryChoicePendingV2(st), false);
  }
  assert.deepEqual(Array.from(st.reviewAttachmentHolds, x => x.transcript), ['一', '二']);
  assert.deepEqual(fs.readFileSync(store.file()), before);
  st.recentMessages = [{ time: Date.now(), sender: '甲', text: '新一段', isSelf: false }];
  assert.ok((await h.startReviewRoundV2(key, 'self')).ok);
  assert.equal(inboxRaw(h), '');
  assert.equal(h.calls.sent.length, 0);
}, { config: { socialV2: { agentPreset: 'standard' } } });

let blockState = false;
await test('待补存与清理状态落盘失败：区分内存保留与原文已附', async h => {
  const key = 'private:123';
  h.setReady(true);
  h.setPresets(['standard']);
  const sid = await h.ensureSession(key);
  const st = h.getSocialV2State(key);
  const dir = path.join(h.temp, 'dsh', 'coreecho', 'memory');
  const store = createReviewStore({ fs, path, memoryDir: dir, core: reviewAnchor });
  const page = store.write({ id: 'r', title: '标题', body: '正文' });
  Object.assign(st, { memoryChoiceAt: Date.now(), reviewCueTranscript: '待补原文' });
  fs.mkdirSync(`${store.file()}.tmp`);
  blockState = true;
  try {
    assert.equal(h.completeReviewWriteV2(key, sid, 'call', { text: JSON.stringify(page) }), false);
    const failure = await h.startReviewRoundV2(key, 'self');
    assert.equal(failure.persisted, false);
    assert.match(failure.error, /未持久化/);
    fs.rmdirSync(`${store.file()}.tmp`);
    const result = await h.startReviewRoundV2(key, 'self');
    assert.equal(result.code, 'REVIEW_STATE_FAILED');
    assert.match(result.error, /原文已附上/);
    assert.equal(store.load()[0].sourceText, '待补原文');
  } finally { blockState = false; }
}, { config: { socialV2: { agentPreset: 'standard' } }, globals: { fs: { ...fs, writeFileSync(file, ...rest) {
  if (blockState && path.basename(file).startsWith('social-v2.json.')) throw new Error('模拟状态写入失败');
  return fs.writeFileSync(file, ...rest);
} } } });

console.log(`\n${failures ? 'FAILED' : 'OK'}（closure wiring）`);
process.exitCode = failures ? 1 : 0;
