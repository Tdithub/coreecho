// 对话收尾判断接线：真实 bridge.js 的状态/提示词/收尾接口（VM 夹具，不连真 QQ）。
import assert from 'node:assert/strict';
import { bridgeHarness } from './audit-bridge-harness.mjs';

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

await test('静默满 10 分钟才挂整理提示：下一次唤醒带整段对话，只摆一次（不再只挑候选）', async (h) => {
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
  assert.ok(Array.isArray(st.pendingMemory) && st.pendingMemory.length === 0, 'flush 完缓冲清空');
  assert.equal(st.reviewCueShownAt, 0, '还没摆过');
  const prompt = String(h.buildWakePromptV2('private:123', 'replyCheck') || '');
  assert.ok(prompt.includes('【刚才那段对话】'), '唤醒要带整段对话块');
  assert.ok(prompt.includes('那咱们扯平啦') && prompt.includes('嗯嗯'), '整段会话原文都要在，而不是候选条目');
  assert.ok(st.reviewCueShownAt > 0, '摆过要记 shownAt');
  const again = String(h.buildWakePromptV2('private:123', 'replyCheck') || '');
  assert.ok(!again.includes('【刚才那段对话】'), '同一段会话只摆一次，不能每轮重念');
}, { config: { review: { enabled: true } } });

await test('每次静默 flush 都提示：连轴转的短会话也不受 6 小时/每天次数限制', async (h) => {
  seedChat(h);
  h.closeConversationV2('private:123', {});
  expireMemoryHold(h);
  h.buildWakePromptV2('private:123', 'replyCheck');
  const st = h.getSocialV2State('private:123');
  // 第二段：对方又开口，聊一句再收尾；时间离上一回 flush 只差几毫秒（远小于旧的 6 小时/30 分钟门槛）
  await new Promise((resolve) => setTimeout(resolve, 5));
  h.appendSocialV2Message('private:123', '主人', '还有一件小事', '还有一件小事', false, true, 'm3');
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

console.log(`\n${failures ? 'FAILED' : 'OK'}（closure wiring）`);
process.exitCode = failures ? 1 : 0;
