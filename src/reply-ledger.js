// [localpatch:reply-ledger] 回复台账：「对方最后一句之后，我到底说没说上话」。
//
// 为什么需要它（2026-11-20 事故）：用户报「发一次消息 bot 回两遍」。查下来不是桥接重发，
// 也不是什么「发送回执」——是模型自己调了 compress，把上下文压成摘要，再从摘要里把
// 「小美鱼」那段旧玩笑读成新消息，于是同一句被答了两遍（同一 sessionId，时间线见
// docs/cases）。桥接这边的已读语义一律只给可见性，不给确认：
//     「Acceptance grants visibility, never acknowledgement.」
// 于是没有任何地方沉淀「这条我已经回过」，模型一旦压缩掉自己那半截记忆就无从知道。
//
// 这层台账只做一件事：拿 lastAiReplyAt（每次成功发送都会刷新）跟最后一条对方消息的时间
// 比较，得出「这条之后你已经说过话」。它**不推进已读水位**（那是 qq_mark_read 的事，
// 动了水位会吞掉真正的未读），只在三处当一句提示：
//   ① 唤醒提示的【此刻状态】后面 → 刚醒来的回合不会重答上一句；
//   ② qq_wait_for_messages 的返回 → 压缩之后再看一眼，也知道「没有新消息，别重答」；
//   ③ 唤醒快照 packet.replyState → get_unread/get_recent 的结构化答案。
//
// 判定故意容差 1 秒：同一毫秒里「对方刚发完我就回」不该被算成 answered=false。

export const ANSWERED_TOLERANCE_MS = 1000;

function timeOf(message) {
  const value = Number(message?.time ?? message?.at);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function lastPeerMessage(recentMessages) {
  const list = Array.isArray(recentMessages) ? recentMessages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (message && !message.isSelf) return message;
  }
  return null;
}

export function lastSelfMessageAt(recentMessages) {
  const list = Array.isArray(recentMessages) ? recentMessages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i];
    if (message && message.isSelf) {
      const at = timeOf(message);
      if (at) return at;
    }
  }
  return 0;
}

function previewOf(message) {
  const text = String(message?.plain ?? message?.text ?? '').replace(/\s+/g, ' ').trim();
  return text.length > 24 ? `${text.slice(0, 24)}…` : text;
}

// 纯函数：从会话状态算出「回没回」。st 只需要 lastIncomingAt / lastAiReplyAt /
// recentMessages / unread 这四样，别的一概不读，方便直接拿测试对象喂。
export function replyStateOf(st, now = Date.now()) {
  const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
  const unread = Array.isArray(st?.unread) ? st.unread : [];
  const peer = lastPeerMessage(recent);
  const lastUnread = unread.length ? unread[unread.length - 1] : null;
  let peerAt = timeOf(peer) || Number(st?.lastIncomingAt) || 0;
  let peerSeq = Number.isSafeInteger(peer?.seq) ? peer.seq : null;
  let peerSender = String(peer?.sender ?? '').trim();
  let peerPreview = previewOf(peer);
  // 未读里若有更新的对方消息，它就是「真正最后一句」——此时当然还没回。
  const unreadAt = timeOf(lastUnread);
  if (unreadAt && unreadAt > peerAt) {
    peerAt = unreadAt;
    peerSeq = Number.isSafeInteger(lastUnread?.seq) ? lastUnread.seq : peerSeq;
    peerSender = String(lastUnread?.sender ?? '').trim() || peerSender;
    peerPreview = previewOf(lastUnread) || peerPreview;
  }
  const selfAt = Math.max(Number(st?.lastAiReplyAt) || 0, lastSelfMessageAt(recent));
  const at = Number(now);
  const reference = Number.isFinite(at) && at > 0 ? at : Date.now();
  const answered = Boolean(peerAt) && selfAt > peerAt + ANSWERED_TOLERANCE_MS;
  return {
    answered,
    peerAt,
    selfAt,
    peerSeq,
    peerSender,
    peerPreview,
    unreadCount: unread.length,
    minutesSincePeer: peerAt ? Math.max(0, Math.round((reference - peerAt) / 60000)) : null,
    minutesSinceSelf: selfAt ? Math.max(0, Math.round((reference - selfAt) / 60000)) : null,
  };
}

export function clockOf(ts) {
  const value = Number(ts);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function agoText(minutes) {
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `约 ${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `约 ${hours} 小时前` : `约 ${Math.floor(hours / 24)} 天前`;
}

// 唤醒提示里的一行。只在「已经回过」时出现：没回过是常态，多一行只会占 token 又没用。
export function buildReplyStateLine(state) {
  if (!state || !state.answered || !state.peerAt) return '';
  const seq = Number.isSafeInteger(state.peerSeq) ? `seq ${state.peerSeq}，` : '';
  const who = state.peerSender ? `${state.peerSender} 的` : '对方';
  const quoted = state.peerPreview ? `「${state.peerPreview}」` : '最后那句话';
  const peerClock = clockOf(state.peerAt);
  const selfClock = clockOf(state.selfAt);
  const peerAgo = agoText(state.minutesSincePeer);
  const meta = [peerClock, peerAgo].filter(Boolean).join('，');
  return `【回话状态】${who}最后一条消息（${seq}${meta ? `${meta}，` : ''}${quoted}）之后你已经在 ${selfClock} 说过话 —— 这句已经回过了，别再答一遍；对方又发了新内容才需要接。\n\n`;
}

// qq_wait_for_messages 返回里的 note。压缩上下文之后模型多半就靠这一句判断「上面那段是不是新的」。
export function buildWaitNote(state, { arrived = false } = {}) {
  if (!state) return '';
  if (arrived) return '';
  if (state.answered && state.peerAt) {
    const selfClock = clockOf(state.selfAt);
    const peerClock = clockOf(state.peerAt);
    return `没有新消息。最近一条对方消息（${peerClock}）你已经在 ${selfClock} 回过了，不要再重复回答——要收尾就收尾，要等就设置下一次唤醒。`;
  }
  if (state.unreadCount > 0) return `还有 ${state.unreadCount} 条未读没有处理，先看它们。`;
  if (state.peerAt) return '没有新消息，对方最后一条你还没回。';
  return '';
}

// 快照里的结构化字段：小、稳定，方便模型/脚本直接读，不用解一段中文。
export function snapshotReplyState(state) {
  if (!state) return null;
  return {
    answered: Boolean(state.answered),
    peerSeq: state.peerSeq ?? null,
    peerAt: state.peerAt || 0,
    selfAt: state.selfAt || 0,
    unreadCount: state.unreadCount || 0,
  };
}
