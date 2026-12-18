// [localpatch:day-digest] 当天的消息汇总：给写日记当「参照」。
//
// 为什么要有这一层（2026-12-18 用户拍板）：
//   写日记时她手里只有「最近两天的日记 + 最多 3 条 B 站标题」，当天的 QQ 私聊、群聊、B 站流水
//   都不在提示词里。结果 12-17 那篇把 12-16 的句子又抄了一遍（日记看起来在写，其实在抄旧账）。
//   这一层把「今天所有消息」按天归拢成一小段，只给 qq-owner / dsh 且今天日记还没写的时候。
//
// 口径（用户原话：「截断别按 240 字硬切（按段落收，或者长文至少保住它写的是哪件事）；
//   公共额度 420 放不下两天（要 505）也一起调；按天的消息汇总（私聊 + 群聊摘要 + B站 流水）」）：
//   · 私聊：当天所有 private 会话，按时间正序；全量能放下就两句都列，放不下退回「只列他说的 + 我回了 N 句」。
//   · 群聊：当天所有 group 会话，从最新往前挑最多 3 条有内容、尽量不同发言人的，单条截短。
//   · B站：当天 whale-log 的 note（按**本地日**筛，不能按 UTC 日期前缀——旧 todaysWatches 的坑）。
//
// 纯函数、不碰文件：读 social-v2.json / whale-log.jsonl 是宿主（notes.js）的事，这里只收数据。
import { dayKeyOf } from './self-memory.js?rev=20261218-v37';

/** 各段字数上限（含行首「· …：」）。合计 500+200+90 + 抬头 25 ≈ 815，留 5 字余量。 */
export const DAY_DIGEST_LIMITS = Object.freeze({ total: 820, private: 500, group: 200, bili: 90 });

const clip = (text, n) => {
  const s = String(text ?? '');
  const max = Math.max(1, Math.floor(Number(n) || 1));
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/**
 * 把一条 QQ 消息清成能进摘要的一行：去引用前缀、图片描述收成 `[图]`、表情编号收成 `[表情]`。
 * @param {string} raw
 * @returns {string}
 */
export function cleanMsgText(raw) {
  let t = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  // `[引用 谁：被引用的内容]正文` → 只留正文（被引用的内容通常是一整段，而且引用里可能带 `[图片]`）。
  // 引用本身被 200 字截断、没有闭合 `]` 时，这行只剩引用内容，不算她自己说的话 → 清成空。
  if (t.startsWith('[引用')) {
    const m = t.match(/^\[引用[\s\S]*\]/);
    t = m ? t.slice(m[0].length).replace(/^\]\s*/, '').trim() : '';
  }
  // 图片描述：`[图片]\n[图片内容]「…」` → `[图]`
  t = t.replace(/\[图片\]\s*\[图片内容\]「[^」]*」/g, '[图]').replace(/\[图片\]/g, '[图]');
  t = t.replace(/\[表情\d*\]/g, '[表情]');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

const ownerNameOf = (messages = []) => {
  const hit = messages.find((m) => m && m.isOwner && !m.isSelf && String(m.ownerLabel ?? '').trim());
  return hit ? String(hit.ownerLabel).replace(/[（(].*$/, '').trim() || '土豆' : '土豆';
};

/**
 * 私聊摘要。
 * @param {Array<object>} messages 当天的私聊消息（已按时间升序）
 * @param {number} budget 这一行最多多少字
 * @returns {string} 空串 = 今天没有私聊
 */
export function fitPrivateDay(messages = [], budget = 500) {
  const clean = (Array.isArray(messages) ? messages : [])
    .map((m) => ({ ...m, clean: cleanMsgText(m.text) }))
    .filter((m) => m && m.clean);
  const total = clean.length;
  if (!total) return '';
  const ownerName = ownerNameOf(clean);
  const label = (m) => (m.isSelf ? '我' : ownerName);
  const selfCount = clean.filter((m) => m.isSelf).length;
  const owners = clean.filter((m) => !m.isSelf);

  // 1) 两句都列：能全量放下就全量（她的回复也是当天的事实）
  const headAll = `· 私聊（${total} 条）：`;
  const full = clean.map((m) => `${label(m)}：${clip(m.clean, m.isSelf ? 20 : 44)}`).join('｜');
  if (headAll.length + full.length <= budget) return headAll + full;

  // 2) 放不下 → 只列他说的（保住一整天都覆盖到），她回了多少句用括号带一句
  if (owners.length) {
    const head = `· 私聊（${total} 条，只列他说的）：`;
    const suffix = selfCount ? `（我回了 ${selfCount} 句）` : '';
    for (const per of [44, 36, 28, 20, 14]) {
      const body = owners.map((m) => `${ownerName}：${clip(m.clean, per)}`).join('｜');
      const line = `${head}${body}${suffix}`;
      if (line.length <= budget) return line;
    }
    // 还是装不下：按条数截（保留靠前的），末尾注明后面还有多少条
    let body = '';
    let kept = 0;
    for (let i = 0; i < owners.length; i += 1) {
      const piece = `${ownerName}：${clip(owners[i].clean, 14)}`;
      const next = body ? `${body}｜${piece}` : piece;
      const rest = owners.length - (i + 1);
      const tail = rest > 0 ? `｜…（后面还有 ${rest} 条）${suffix}` : suffix;
      if (head.length + next.length + tail.length > budget) break;
      body = next;
      kept = i + 1;
    }
    if (body) return `${head}${body}${kept < owners.length ? `｜…（后面还有 ${owners.length - kept} 条）${suffix}` : suffix}`;
    // 预算极小：至少留第一条
    return `${head}${clip(owners[0].clean, 14)}｜…${suffix}`;
  }

  // 3) 只有她说的：按条数截
  const head = `· 私聊（${total} 条）：`;
  let body = '';
  for (let i = 0; i < clean.length; i += 1) {
    const piece = `我：${clip(clean[i].clean, 20)}`;
    const next = body ? `${body}｜${piece}` : piece;
    if (head.length + next.length + 1 > budget) break;
    body = next;
  }
  if (!body) return head;
  return `${head}${body}${body.length < full.length ? '…' : ''}`;
}

/**
 * 群聊摘要：从最新往前挑最多 3 条有内容、尽量不同发言人的，单条截短。
 * @param {Array<object>} messages 当天的群消息
 * @param {number} budget
 * @param {string} groupId
 * @returns {string}
 */
export function fitGroupDay(messages = [], budget = 200, groupId = '') {
  const clean = (Array.isArray(messages) ? messages : [])
    .map((m) => ({ ...m, clean: cleanMsgText(m.text), who: String(m?.sender ?? '').trim() || '群友' }))
    .filter((m) => m.clean);
  const total = clean.length;
  if (!total) return '';
  const selfCount = clean.filter((m) => m.isSelf).length;
  const others = clean.filter((m) => !m.isSelf);
  const head = `· 群聊 ${groupId || '?'}（${total} 条）：`;
  const suffix = selfCount ? `（我发了 ${selfCount} 条）` : '';
  const contentful = (c) => {
    if (/^\[拍一拍\]/.test(c)) return false; // 戳一戳不算「说了什么」
    const bare = c.replace(/@\S+/g, '').replace(/\[(图|表情|拍一拍|视频)\]/g, '').trim();
    return bare.length >= 8;
  };
  const picked = [];
  const seen = new Set();
  for (let i = others.length - 1; i >= 0 && picked.length < 3; i -= 1) {
    const m = others[i];
    if (!contentful(m.clean)) continue;
    if (seen.has(m.who)) continue;
    seen.add(m.who);
    picked.push(m);
  }
  picked.reverse();
  if (!picked.length) {
    const line = `${head}大家冒了个泡${suffix}`;
    return line.length <= budget ? line : line.slice(0, Math.max(1, budget));
  }
  for (const maxItems of [3, 2]) {
    for (const per of [56, 44, 34, 24, 14]) {
      const items = picked.slice(-maxItems);
      const body = items.map((m) => `${clip(m.who, 8)}：${clip(m.clean, per)}`).join('｜');
      const line = `${head}${body}${suffix}`;
      if (line.length <= budget) return line;
    }
  }
  const one = `${clip(picked[picked.length - 1].who, 8)}：${clip(picked[picked.length - 1].clean, 12)}`;
  const line = `${head}${one}${suffix}`;
  return line.length <= budget ? line : line.slice(0, Math.max(1, budget));
}

/**
 * B 站流水：当天 whale-log 的 note（按本地日筛，ISO 的 UTC 日期不等于本地日）。
 * @param {Array<{at:string,kind?:string,note?:string,title?:string,target?:string}>} rows
 * @param {string} day YYYY-MM-DD（本地日）
 * @param {number} budget
 * @returns {string}
 */
export function fitBiliDay(rows = [], day = '', budget = 90) {
  const onDay = (Array.isArray(rows) ? rows : []).filter((r) => {
    if (!r || !r.at) return false;
    const at = Date.parse(r.at);
    return Number.isFinite(at) && dayKeyOf(at) === day;
  });
  if (!onDay.length) return '· B站：今天没有流水';
  const notes = onDay
    .map((r) => String(r.note ?? r.title ?? r.target ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const head = '· B站：';
  if (!notes.length) return `${head}今天记了 ${onDay.length} 条`;
  const lead = `${head}今天记了 ${onDay.length} 条：`;
  let body = '';
  let kept = 0;
  for (const n of notes) {
    const piece = clip(n, 40);
    const next = body ? `${body}｜${piece}` : piece;
    const more = kept + 1 < notes.length ? 1 : 0;
    if (lead.length + next.length + more > budget) break;
    body = next;
    kept += 1;
  }
  if (!body) return clip(lead + notes[0], budget);
  return clip(`${lead}${body}${kept < notes.length ? '…' : ''}`, budget);
}

/**
 * 拼「今天的消息」整段。
 * @param {{social?: object, biliLog?: Array<object>, day?: string, now?: number, limits?: object}} opts
 * @returns {{text: string, chars: number, parts: string[], day: string}}
 */
export function renderDayDigest({ social = null, biliLog = [], day = '', now = Date.now(), limits = {} } = {}) {
  const lim = { ...DAY_DIGEST_LIMITS, ...(limits && typeof limits === 'object' ? limits : {}) };
  const targetDay = /^\d{4}-\d{2}-\d{2}$/.test(String(day)) ? String(day) : dayKeyOf(now);
  const convs = social && typeof social === 'object' && social.conversations && typeof social.conversations === 'object'
    ? social.conversations
    : {};
  const privMsgs = [];
  const groups = [];
  for (const [key, conv] of Object.entries(convs)) {
    const msgs = Array.isArray(conv?.recentMessages) ? conv.recentMessages : [];
    const onDay = msgs.filter((m) => m && dayKeyOf(Number(m.time) || 0) === targetDay);
    if (!onDay.length) continue;
    if (String(key).startsWith('private:')) privMsgs.push(...onDay);
    else if (String(key).startsWith('group:')) groups.push({ id: String(key).slice(6), messages: onDay });
  }
  privMsgs.sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));
  const priv = fitPrivateDay(privMsgs, lim.private);
  groups.sort((a, b) => b.messages.length - a.messages.length);
  const groupLines = groups.map((g) => fitGroupDay(g.messages, lim.group, g.id)).filter(Boolean);
  // 今天既没有私聊也没有群聊 → 整段不出（凌晨/安静的日子不拿「B站今天没有流水」占位）
  if (!priv && !groupLines.length) return { text: '', chars: 0, parts: [], day: targetDay };
  const bili = fitBiliDay(biliLog, targetDay, lim.bili);
  const parts = [priv, ...groupLines, bili].filter(Boolean);
  const head = `【今天的消息 · ${targetDay}】`;
  const kept = [];
  let used = head.length;
  for (const p of parts) {
    if (used + 1 + p.length > lim.total) break;
    kept.push(p);
    used += 1 + p.length;
  }
  if (!kept.length) return { text: '', chars: 0, parts: [], day: targetDay };
  const text = `${head}\n${kept.join('\n')}`;
  return { text, chars: text.length, parts: kept, day: targetDay };
}
