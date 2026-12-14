// [localpatch:stage-pending-wire] 3e 触发侧：掉档提议的「攒批问一次 → 她表态 → 落档」。
//
// 为什么在桥接：core 的三段式（core/memory-card.js refreshMemoryStages）只写 record.pendingDemotion，
// 不认识 QQ；插件把每条提议透传进 stage-demotions.jsonl（kind='proposed'）；**问话**发生在会话里，
// 所以触发侧只能在这儿。切法与 src/bridge/core-line.js 同一范式：本模块零 import、零全局读取，
// fs / 路径 / 读取器 / 发送 / 时钟全部构造时注入（可直接单测）。
//
// 会话形态（用户 2026-12-08 拍板）：**攒好几条、一次投递、每条各自可选**——
// 不逐条刷屏问，也不做「全留着」一言堂；一次最多 PENDING_MAX_PER_ROUND 条，
// 主人回「都留着」「1 留 3 放」「别的放了吧」都能解析（classifyReply）。
//
// 几条硬规则（都是踩过的）：
//   · 只问 kind='proposed'：confirmed 已经落档，再问就是骗人；
//   · 同一条提议只问一次（asked[id+pendingSince]）——挂起期有 3/7 天，不记账会每跳都问；
//   · 24 小时内没被回答就不再重问（避免催促），超时由 core 自己落档；
//   · 解析不了的话当没看见（主人在聊别的），绝不吃消息；
//   · 表态本身写回 core：bridge → /dsh-coreecho/api `keep` / `let-go`（跨进程唯一通路）。

export const STAGE_PENDING_VERSION = 1;

/** 一轮最多问几条（用户拍板 3–5 条攒批；取上限 5）。 */
export const PENDING_MAX_PER_ROUND = 5;

const DAY_MS = 86_400_000;

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * 从 notices 挑出「现在该问」的提议（纯函数）。
 *
 * @param {Array} notices stage-demotions.jsonl 的通知（可能重复：同一提议在挂起期每跳都会出现）
 * @param {object} opt
 * @param {object} [opt.asked] { [id]: pendingSince } 已经问过的（同 pendingSince 不再问）
 * @param {number} [opt.max] 本轮上限
 * @returns {Array<{id,gist,from,to,reason,pendingSince,weight}>}
 */
export function pendingProposals(notices, { asked = {}, max = PENDING_MAX_PER_ROUND } = {}) {
  const latest = new Map();
  for (const n of Array.isArray(notices) ? notices : []) {
    if (!n || n.kind !== 'proposed') continue;
    const id = String(n.id ?? '').trim();
    if (!id) continue;
    const since = Number(n.pendingSince) || 0;
    const prev = latest.get(id);
    // 同一条提议反复出现时取最新的那次挂起（pendingSince 更大）；没有 pendingSince 的旧行按 0。
    if (!prev || since >= (Number(prev.pendingSince) || 0)) {
      latest.set(id, {
        id,
        gist: clip(n.gist, 30),
        from: String(n.from ?? ''),
        to: String(n.to ?? ''),
        reason: String(n.reason ?? ''),
        weight: Number(n.weight) || 0,
        pendingSince: since,
      });
    }
  }
  const out = [];
  for (const item of latest.values()) {
    const seen = Number(asked?.[item.id]);
    // 问过且还是同一次挂起 → 不再问；没记过、或挂了新的一次（pendingSince 变了）→ 可以再问。
    if (Number.isFinite(seen) && seen > 0 && seen === item.pendingSince) continue;
    out.push(item);
    if (out.length >= Math.max(1, Number(max) || PENDING_MAX_PER_ROUND)) break;
  }
  return out;
}

/**
 * 把插件查询接口（action='pending'）的返回归一成提议形状。
 * core pendingDemotions 返回 {id,gist,from,to,daysLeft}：没有 reason/weight/pendingSince，
 * 这里按"剩余天数"反推挂起时刻，让去重（pendingSince）与超时提示都能用同一条路径。
 */
export function proposalsFromQuery(payload, { now = Date.now() } = {}) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const out = [];
  for (const it of items) {
    const id = String(it?.id ?? '').trim();
    if (!id) continue;
    const daysLeft = Number(it.daysLeft);
    const tail = Number.isFinite(daysLeft) ? daysLeft : 0;
    out.push({
      // [localpatch:stage-pending-query-kind] 必须补 kind：下游 pendingProposals 只收 kind==='proposed'，
      // 查询路径（core pendingDemotions）不带这个字段，少了它 8 条提议会被静默清成「没有待问」。
      kind: 'proposed',
      id,
      gist: clip(it?.gist, 30),
      from: String(it?.from ?? ''),
      to: String(it?.to ?? ''),
      reason: String(it?.reason ?? ''),
      weight: Number(it?.weight) || 0,
      // 没有真实挂起时刻时用"剩余天数"做稳定键：同一提议每晚算出的值会漂，所以取天级整数并
      // 向下取整——一天之内问过就不会重复问，跨天才会再问一次（比没有去重好，比错问一次轻）。
      pendingSince: Math.max(0, Math.round((now + tail * 86_400_000) / 86_400_000)) * 1000,
      daysLeft: Number.isFinite(daysLeft) ? daysLeft : null,
    });
  }
  return out;
}

/** 把一批提议渲染成一条消息（每条编号，末尾给回法）。 */
export function renderPendingAsk(items, { max = PENDING_MAX_PER_ROUND } = {}) {
  const list = (Array.isArray(items) ? items : []).slice(0, max);
  if (!list.length) return '';
  const lines = list.map((it, i) => {
    const gist = clip(it?.gist, 30) || '（没有摘要）';
    const dir = it?.to === 'quantum' ? '快变模糊了' : '快想不起来了';
    return `${i + 1}. ${gist} —— ${dir}`;
  });
  return [
    '有几件事我有点记不清了：',
    ...lines,
    '还想留着的，回「1 留着」这样就行；想让我放下的，回「2 放了吧」。',
    '一次说清也行：「都留着」「都放了吧」。',
  ].join('\n');
}

/**
 * [localpatch:stage-self-decide] 给**她自己看**的挂起清单（2026-12-10 主人拍板：
 * 「让她自己决定吧，拿不动注意也可以来找我」）。
 *
 * 与 renderPendingAsk 的区别：那条是**问主人**（攒批发出去等他表态）；
 * 这条进她自己的提示词，把处置权交回她——想留用 keep_memory，想放用 letgo_memory，
 * 拿不准再自己开口问主人（她的会话本来就能发消息，不需要这里替她问）。
 */
export function renderPendingSelfPrompt(items, { max = PENDING_MAX_PER_ROUND, total, anchors = null } = {}) {
  const all = Array.isArray(items) ? items : [];
  const anchorText = renderAnchorRetirePrompt(anchors);
  if (!all.length) return anchorText;
  const list = all.slice(0, max);
  // [localpatch:stage-hold] 只摆前几条时，抬头要报「真实总数」而不是「摆了几条」，
  //   否则她会以为清单只有 5 件事（其余 4 件永远不会被提起）。
  const totalCount = Number.isFinite(Number(total)) ? Math.max(Number(total), list.length) : all.length;
  const rest = totalCount - list.length;
  const lines = list.map((it, i) => {
    const gist = clip(it?.gist, 30) || '（没有摘要）';
    const days = Number(it?.daysLeft);
    const left = Number.isFinite(days) ? `，还剩 ${Math.max(0, Math.round(days * 10) / 10)} 天` : '';
    return `${i + 1}. ${gist}（${it?.id ?? ''}${left}）`;
  });
  return [
    `【有 ${totalCount} 件事在变模糊】正往下沉：`,
    ...lines,
    '我要是还惦记着，就 keep_memory 把它按回上面；要是觉得已经过去了，letgo_memory 松一下手就行。真是拿不准，我再开口问一声。',
    ...(rest > 0 ? [`……另外还有 ${rest} 条沉得更深的，先不翻。`] : []),
    ...(anchorText ? [anchorText] : []),
  ].join('\n');
}

/**
 * [localpatch:anchor-retire] 2026-12-11 主人：「掉层提示，无论是现在零散的记忆还是锚点。」
 *
 * 散记（card record）沉下去会有上面那段提示，整理稿（anchor page）退后以前是**静默**的。
 * 这里补上：快退后的（还 active、冷热已压到门槛附近）和刚退后的都摆出来。
 * 复活方式是「打开一次」（review_open），打开即回温——所以这里不让她去改权重，只让她去看。
 */
export function renderAnchorRetirePrompt(anchors = null) {
  const items = Array.isArray(anchors?.items) ? anchors.items : [];
  if (!items.length) return '';
  const soon = items.filter((i) => i.stage !== 'retired');
  const retired = items.filter((i) => i.stage === 'retired');
  const out = [];
  const one = (it, i, kind) => {
    const title = clip(it?.title, 24) || '（没标题）';
    const tail = kind === 'retired'
      ? `已经不进常驻注入了${Number.isFinite(Number(it?.ageDays)) ? `（${Math.max(0, Math.round(Number(it.ageDays) * 10) / 10)} 天前）` : ''}`
      : `约 ${Math.max(0, Math.round(Number(it?.daysLeft ?? 0) * 10) / 10)} 天后退后`;
    return `${i + 1}. ${title}（${it?.id ?? ''}，${tail}）`;
  };
  if (soon.length) {
    const totalSoon = Number(anchors?.soon);
    const head = Number.isFinite(totalSoon) && totalSoon > soon.length ? `【还有 ${totalSoon} 篇整理稿在退后】` : `【有 ${soon.length} 篇整理稿在退后】`;
    out.push(`${head}它们退后就不在常驻注入里了，但不会删：`);
    out.push(...soon.map((it, i) => one(it, i, 'soon')));
  }
  if (retired.length) {
    out.push(`【${retired.length} 篇整理稿已经退后了】还在，只是不再天天摆在眼前：`);
    out.push(...retired.map((it, i) => one(it, i, 'retired')));
  }
  out.push('想留住哪篇就 review_open 打开它一次——打开一次就回温；真觉得可以过去了，就让它退后。');
  return out.join('\n');
}

/**
 * 解析主人的表态（纯函数）。返回：
 *   { keep: [id...], letGo: [id...], postpone: [id...] }（可能都空 = 没说话）
 * 解析不了就都空 —— 上层当「不是回答」，消息继续走正常流程。
 * 「再看看」= 把挂起窗口往后推（[localpatch:stage-postpone]，core 里钳 2 次）；
 * 带编号只推那一条，不带编号（且整句没有别的表态）推整批。
 */
export function classifyReply(text, items) {
  const list = Array.isArray(items) ? items : [];
  const raw = String(text ?? '');
  const out = { keep: [], letGo: [], postpone: [], all: null };
  if (!raw.trim() || !list.length) return out;
  const idAt = (n) => {
    const idx = Number(n) - 1;
    return idx >= 0 && idx < list.length ? String(list[idx].id ?? '') : '';
  };
  // 「都留着」/「全都留着吧」：整批 keep。
  if (/(都|全都|一律).{0,4}(留着|留下|记住|别忘)/.test(raw)) {
    out.all = 'keep';
    out.keep = list.map((i) => String(i.id ?? '')).filter(Boolean);
    return out;
  }
  // 「都放了吧」/「都忘了」：整批 letGo。
  if (/(都|全都|一律).{0,4}(放|忘|删)/.test(raw)) {
    out.all = 'letGo';
    out.letGo = list.map((i) => String(i.id ?? '')).filter(Boolean);
    return out;
  }
  // 逐条：「1 留着 2 放了吧」「第3条留着」——按编号就近判意图。
  const re = /(?:第\s*)?(\d{1,2})\s*(?:条|个)?\s*([^，。；,;\s]{0,6})/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const id = idAt(m[1]);
    if (!id) continue;
    const tail = m[2] || '';
    const isKeep = /(留|记|别忘|要|保留)/.test(tail);
    const isLet = /(放|忘|删|不要|不用)/.test(tail);
    if (isKeep && !isLet) out.keep.push(id);
    else if (isLet && !isKeep) out.letGo.push(id);
    else if (isPostponeText(tail)) out.postpone.push(id);
  }
  // 不带编号的「再看看」「再想想」：整句没有别的表态时，推整批。
  if (!out.keep.length && !out.letGo.length && !out.postpone.length && isPostponeText(raw)) {
    out.all = 'postpone';
    out.postpone = list.map((i) => String(i.id ?? '')).filter(Boolean);
  }
  return out;
}

/** 「再看看」类表态（[localpatch:stage-postpone]）。 */
function isPostponeText(text) {
  return /(再看看|再想想|再等等|过几天再|回头再说|以后再说|晚点再说)/.test(String(text ?? ''));
}

/**
 * 触发侧实例。全部依赖注入，便于单测与「不启用时零副作用」。
 *
 * @param {object} deps
 * @param {object} deps.fs
 * @param {object} deps.path
 * @param {string} deps.stateDir
 * @param {Function} deps.readStageDemotions () => {notices: []} | null
 * @param {Function} deps.sendToQQ (key, msg) => Promise
 * @param {Function} deps.applyAction (action, payload) => Promise<{ok, ...}>  // keep / let-go
 * @param {Function} deps.ownerKey () => 'private:<uin>'
 * @param {Function} [deps.backlogAllowed] () => boolean    // 安静时段/机器模式闸
 * @param {Function} [deps.log]
 * @param {Function} [deps.appendBridgeLog]
 * @param {Function} [deps.now]
 * @param {number} [deps.reAskAfterMs] 未回答多久后放弃重问（默认 24h）
 */
export function createStagePending(deps = {}) {
  const {
    fs, path, stateDir, readStageDemotions, sendToQQ, applyAction,
    // [localpatch:stage-pending-query] 插件查询接口（action='pending'）：跨 tick 的完整挂起清单。可选。
    requestPending,
    ownerKey, backlogAllowed, log, appendBridgeLog,
    now = () => Date.now(),
    reAskAfterMs = DAY_MS,
    // [localpatch:stage-prompt-gate] 提示词闸的旋钮（设计稿口径：攒够几件一起推，平时不注入）。
    promptGate = () => ({}),
    // [localpatch:anchor-retire] 整理稿的「快退后/刚退后」（core 的 pendingAnchorRetirements 结果）。
    pendingAnchors = () => null,
  } = deps;
  const file = path.join(String(stateDir || '.'), 'stage-pending.json');
  let cache = [];

  function readState() {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data && typeof data === 'object') {
        return {
          v: STAGE_PENDING_VERSION,
          askedAt: Number(data.askedAt) || 0,
          items: Array.isArray(data.items) ? data.items : [],
          asked: data.asked && typeof data.asked === 'object' ? data.asked : {},
          // [localpatch:stage-prompt-gate] 上一批「念给她听」的是哪几条、什么时候念的。
          injectedIds: Array.isArray(data.injectedIds) ? data.injectedIds.map(String) : [],
          injectedAt: Number(data.injectedAt) || 0,
          // [localpatch:stage-hold] 每条提议「第一次进清单」的时刻（id → ms）。
          //   「2 小时没有新的就推」就是拿最新这条的时刻算的。
          seenAt: data.seenAt && typeof data.seenAt === 'object' ? data.seenAt : {},
          updatedAt: Number(data.updatedAt) || 0,
        };
      }
    } catch { /* 文件不存在/坏了都当空状态：这里只是触发侧记账，不承载真相 */ }
    return { v: STAGE_PENDING_VERSION, askedAt: 0, items: [], asked: {}, injectedIds: [], injectedAt: 0, seenAt: {}, updatedAt: 0 };
  }

  function seenAtMap() {
    try { return readState().seenAt || {}; } catch { return {}; }
  }

  function writeState(state) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ ...state, v: STAGE_PENDING_VERSION, updatedAt: now() }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, file);
      return true;
    } catch (error) {
      try { log?.('[stage-pending] 状态写入失败：', error?.message ?? error); } catch {}
      return false;
    }
  }

  /**
   * 取当前该问的提议：优先插件查询（跨 tick 更完整），失败回退事件流。
   * 查询失败不打断流程——事件流本来就够用，只是会漏掉「那一跳没记上」的少数情况。
   */
  async function collectPending(state) {
    if (typeof requestPending === 'function') {
      try {
        const res = await requestPending();
        if (res?.ok && Array.isArray(res.items)) {
          return pendingProposals(proposalsFromQuery(res, { now: now() }), { asked: state.asked });
        }
        if (res?.ok === false) {
          try { log?.(`[stage-pending] 查询挂起提议失败（回退事件流）：${res?.code ?? ''} ${res?.error ?? ''}`); } catch {}
        }
      } catch (error) {
        try { log?.(`[stage-pending] 查询挂起提议异常（回退事件流）：${error?.message ?? error}`); } catch {}
      }
    }
    const snap = typeof readStageDemotions === 'function' ? readStageDemotions() : null;
    return pendingProposals(snap?.notices, { asked: state.asked });
  }

  /**
   * [localpatch:stage-self-decide] 刷新「正在变模糊的清单」并缓存，供她的提示词用。
   * 与 maybeAsk 的差别：**不问主人、不改 askedAt**，只把清单抓进来（含已被问过的），
   * 让她自己在会话里决定 keep / letgo。
   */
  async function refresh() {
    try {
      const state = readState();
      let items = [];
      if (typeof requestPending === 'function') {
        try {
          const res = await requestPending();
          if (res?.ok && Array.isArray(res.items)) items = proposalsFromQuery(res, { now: now() });
        } catch { /* 查询失败就走事件流兜底 */ }
      }
      if (!items.length) {
        const snap = typeof readStageDemotions === 'function' ? readStageDemotions() : null;
        items = pendingProposals(snap?.notices, { asked: {} });
      }
      // 给她自己看的那份比「攒批问」多留几条。已经念过的也留着：
      // 裁掉的话，下一轮它们不在清单里，injectedIds 会被清掉，同一批又被当成新的再推。
      cache = items.slice(0, Math.max(PENDING_MAX_PER_ROUND, 8)); // 给她自己看的那份比「攒批问」多留几条
      // 离开清单的 id 不再挡：同一条浮上来再沉下去时，id 不在 injectedIds 里，当新的一次推。
      // 还挂在清单里的（含被裁出 cache 的）继续留着，挡住「同一批下一轮又念一遍」。
      const live = new Set(items.map((it) => String(it?.id ?? '')));
      const keptIds = injectedState().ids.filter((id) => live.has(String(id)));
      if (keptIds.length !== injectedState().ids.length) {
        injectedMemo = { ids: keptIds, at: keptIds.length ? injectedState().at : 0 };
        try {
          const st = readState();
          writeState({ ...st, injectedIds: keptIds, injectedAt: injectedMemo.at });
        } catch { /* 清不掉就下次再清 */ }
      }
      // [localpatch:stage-hold] 记账：新进来的记时刻，已经不在清单里的删掉（别无限长）。
      const seenAt = {};
      const prevSeen = state.seenAt || {};
      for (const it of cache) {
        const id = String(it?.id ?? '');
        if (!id) continue;
        seenAt[id] = Number(prevSeen[id]) || now();
      }
      if (cache.length || state.items.length) writeState({ ...state, items: cache, seenAt });
      return cache;
    } catch (error) {
      try { log?.(`[stage-pending] 刷新挂起清单失败：${String(error?.message || error)}`); } catch {}
      return cache;
    }
  }

  /** 提示词用：上一次 refresh 的清单（同步）。
   *  refresh 由 purpose tick 驱动，但「第一次 tick 之前的那次唤醒」也要能看见清单，
   *  所以缓存空时补读一次 state 文件（这就是当初 3e 真机写进去的那几行，不算新 IO）。 */
  function cached() {
    if (!cache.length) {
      try {
        const items = readState().items;
        if (Array.isArray(items) && items.length) cache = items.slice();
      } catch { /* 读不到就当没有：提示词少一段，不影响链路 */ }
    }
    return cache.slice();
  }

  // [localpatch:stage-prompt-gate] 设计稿口径：**攒够几件一起推，平时不注入**。
  //   2026-12-11 主人两次定口径：
  //     「3 条够了、2 小时没有新的就推，不要堆积太久」
  //     「推完之后接着攒下一批，不用等 24 小时，我上面提的就是一个循环」
  //   所以这是一台循环机，不是一次性通告：
  //   ① 未念过 ≥ maxShown（默认 5）→ 不等了，立刻推（full）；
  //   ② 未念过 ≥ minItems（默认 3）且「最新一条进来」已过 holdMs（默认 2h）→ 推（held）；
  //   ③ 未念过 1~2 条 → 先攒着（below-min）。不满一批不单推。
  //   ④ 这一批念过，injectedIds 只活到这一批：推完就清。同一条以后再沉下来，当新的一次再推。
  //   ⑤ 清单里没有没念过的 → 静默（already-shown）。resurfaceHours 配成正数才整批重提。
  const DEFAULT_MIN_ITEMS = 3;
  const DEFAULT_MAX_SHOWN = PENDING_MAX_PER_ROUND;
  const DEFAULT_HOLD_MS = 2 * 60 * 60 * 1000;
  const DEFAULT_RESURFACE_MS = 0; // 0 = 不重提：推完这一批就接着攒下一批
  const DEFAULT_STALE_MS = 0; // 0 = 不满一批不单推。显式配成正数才走旧的「等太久单独推」
  let injectedMemo = null;

  function injectedState() {
    if (!injectedMemo) {
      const st = readState();
      injectedMemo = { ids: st.injectedIds, at: st.injectedAt };
    }
    return injectedMemo;
  }

  function gateConfig() {
    const gate = (() => { try { return promptGate() || {}; } catch { return {}; } })();
    const pick = (value, fallback, min = 1) => {
      const n = Number(value);
      return Number.isFinite(n) && n >= min ? n : fallback;
    };
    return {
      minItems: pick(gate.minItems, DEFAULT_MIN_ITEMS),
      maxShown: pick(gate.maxShown, DEFAULT_MAX_SHOWN),
      holdMs: pick(gate.holdMs, DEFAULT_HOLD_MS, 0),
      // 默认**不重提**：推完这一批，念过的就永远不再念（主人的口径是「推完接着攒下一批」）。
      // 想让它重提就把 resurfaceHours 配成正数。
      resurfaceAfterMs: pick(gate.resurfaceAfterMs, DEFAULT_RESURFACE_MS, 0),
      // 不满一批不单推。staleMs 留着只为兼容旧配置：配成 0（默认）就当没这条路。
      staleMs: pick(gate.staleMs, 0, 0),
    };
  }

  function pickForPrompt(items) {
    const { minItems, maxShown, holdMs, resurfaceAfterMs, staleMs } = gateConfig();
    const list = Array.isArray(items) ? items : [];
    const total = list.length;
    if (!total) return { items: [], reason: 'empty', total: 0 };
    const shown = new Set(injectedState().ids);
    const unshown = list.filter((it) => it && !shown.has(String(it.id ?? '')));
    const seen = seenAtMap();
    const seenOf = (it) => Number(seen[String(it?.id ?? '')]) || 0;
    if (unshown.length >= maxShown) return { items: unshown.slice(0, maxShown), reason: 'full', total };
    if (unshown.length >= minItems) {
      // 「2 小时没有新的」= 最新那条进清单的时刻起算，而不是最早那条。
      const newest = unshown.reduce((max, it) => Math.max(max, seenOf(it)), 0);
      if (!newest || now() - newest >= holdMs) return { items: unshown.slice(0, maxShown), reason: 'held', total };
      return { items: [], reason: 'waiting-new', total };
    }
    if (!unshown.length) {
      // 默认 resurfaceAfterMs = 0（关）：念过的不再念。配了正数才按窗口重提。
      if (resurfaceAfterMs > 0 && now() - injectedState().at >= resurfaceAfterMs) {
        return { items: list.slice(0, maxShown), reason: 'resurface', total };
      }
      return { items: [], reason: 'already-shown', total };
    }
    // 只剩 1~2 条（凑不满一批）：继续攒。默认不单推；只有显式配了 staleMs 才走旧的兜底。
    if (staleMs > 0) {
      const oldest = unshown.reduce((min, it) => {
        const at = seenOf(it);
        return at && (min === 0 || at < min) ? at : min;
      }, 0);
      if (oldest && now() - oldest >= staleMs) {
        return { items: unshown.slice(0, maxShown), reason: 'stale', total };
      }
    }
    return { items: [], reason: 'below-min', total };
  }

  /** 提示词用：过闸之后该不该摆、摆什么。返回 {text, reason, count}。 */
  function promptBlock() {
    const list = cached();
    const picked = pickForPrompt(list);
    // [localpatch:anchor-retire] 整理稿那侧不受「攒够 3 件」的闸：它只有「快退后/刚退后」两种状态，
    //   次数天然稀疏，攒批反而会让提示落在退后之后（那时候就晚了）。
    const anchors = (() => { try { return pendingAnchors() || null; } catch { return null; } })();
    const anchorCount = Array.isArray(anchors?.items) ? anchors.items.length : 0;
    if (!picked.items.length) {
      // 这一批还挂在清单里：injectedIds 留着，挡住「同一批下一轮又念一遍」。
      // 等这批 id 离开清单（她留住了、或又被想起），再清。之后同一条重新沉下来，当新的一次推。
      if (picked.reason === 'already-shown' && injectedState().ids.length) {
        const still = new Set(list.map((it) => String(it?.id ?? '')));
        if (!injectedState().ids.some((id) => still.has(String(id)))) {
          injectedMemo = { ids: [], at: 0 };
          try {
            const st = readState();
            writeState({ ...st, injectedIds: [], injectedAt: 0 });
          } catch { /* 清不掉就下次再清：同一批仍被挡着，不会重复念 */ }
        }
      }
      const anchorText = anchorCount ? renderAnchorRetirePrompt(anchors) : '';
      return { text: anchorText, reason: anchorText ? 'anchors-only' : picked.reason, count: 0 };
    }
    const shown = new Set(injectedState().ids);
    const text = renderPendingSelfPrompt(picked.items, { total: picked.total, anchors });
    if (!text) return { text: '', reason: 'render-empty', count: 0 };
    // [localpatch:stage-loop] injectedIds 只活在这一批：这一批里没念过的全部记下
    //   （含「另外还有 N 条」没摆出来的），用来挡「同一批下一轮又念一遍」。
    //   等这批 id 离开清单再清。同一条以后浮上来再沉下去，id 不在这儿，当新的一次再推。
    const ids = [...new Set([
      ...injectedState().ids.map(String),
      ...list.filter((it) => it && !shown.has(String(it.id ?? ''))).map((it) => String(it.id ?? '')),
    ])];
    injectedMemo = { ids, at: now() };
    try {
      const st = readState();
      // 清单本身别被「这次只摆 5 条」裁掉：state.items 存全量，只有 injectedIds 记「念过哪几条」。
      writeState({ ...st, items: list, injectedIds: ids, injectedAt: injectedMemo.at });
    } catch { /* 记账失败不影响这次注入：下次会当成新提议再念一遍 */ }
    return { text, reason: picked.reason, count: picked.items.length, total: picked.total };
  }

  /** 有该问的就问一次；没有就什么都不做（零副作用、零消息）。 */
  async function maybeAsk() {
    try {
      if (typeof backlogAllowed === 'function' && backlogAllowed() !== true) return { asked: 0, reason: 'not-allowed' };
      const state = readState();
      // 「再看看」推过窗口的条目：到点了才再问（[localpatch:stage-postpone]）。
      const deferUntil = new Map(state.items.map((it) => [String(it.id), Number(it.deferUntil) || 0]));
      const liveItems = state.items.filter((it) => !(deferUntil.get(String(it.id)) > now()));
      // 上一条还没被回答：24 小时内不催，之后交给 core 超时落档。
      if (liveItems.length && now() - state.askedAt < reAskAfterMs) return { asked: 0, reason: 'awaiting-answer' };
      const collected = await collectPending(state);
      const items = collected.filter((it) => !(deferUntil.get(String(it.id)) > now()));
      if (!items.length) return { asked: 0, reason: liveItems.length ? 'deferred' : 'nothing-pending' };
      const text = renderPendingAsk(items);
      if (!text) return { asked: 0, reason: 'empty-render' };
      const key = typeof ownerKey === 'function' ? ownerKey() : '';
      if (!key) return { asked: 0, reason: 'no-owner' };
      if (typeof sendToQQ === 'function') await sendToQQ(key, text);
      const asked = { ...state.asked };
      for (const it of items) asked[it.id] = it.pendingSince;
      writeState({ ...state, askedAt: now(), items, asked });
      try { appendBridgeLog?.(`[stage-pending] 攒批问了一次：${items.length} 条（${items.map((i) => i.id).join(',')}）`); } catch {}
      return { asked: items.length, items };
    } catch (error) {
      try { appendBridgeLog?.(`[stage-pending] 提问失败（本轮不问）：${String(error?.message || error)}`); } catch {}
      return { asked: 0, reason: 'error', error: String(error?.message || error) };
    }
  }

  /**
   * 主人回话时先过一遍：是表态就执行并清账，返回 handled:true；不是就当没看见。
   * 「再看看」不清账——挂起留着、窗口顺延，过几天再问（[localpatch:stage-postpone]）。
   * @returns {Promise<{handled:boolean, reply?:string, keep?:number, letGo?:number, postpone?:number}>}
   */
  async function handleReply(text) {
    const state = readState();
    if (!state.items.length) return { handled: false };
    const pick = classifyReply(text, state.items);
    if (!pick.keep.length && !pick.letGo.length && !pick.postpone.length) return { handled: false };
    const results = { keep: 0, letGo: 0, postpone: 0, failed: 0, limit: 0 };
    for (const id of pick.keep) {
      try {
        const r = await applyAction?.('keep', { id });
        if (r?.ok === false) results.failed += 1; else results.keep += 1;
      } catch { results.failed += 1; }
    }
    for (const id of pick.letGo) {
      try {
        const r = await applyAction?.('let-go', { id, mode: 'down' });
        if (r?.ok === false) results.failed += 1; else results.letGo += 1;
      } catch { results.failed += 1; }
    }
    const defer = new Map();
    for (const id of pick.postpone) {
      try {
        const r = await applyAction?.('postpone', { id, days: 3 });
        if (r?.ok === false) {
          if (r.code === 'POSTPONE_LIMIT') results.limit += 1; else results.failed += 1;
        } else {
          results.postpone += 1;
          // core 给的 daysLeft 是「含这次顺延」的总剩余天数；钳在 0.5~30 天后作为本地的再问时间。
          const days = Math.min(30, Math.max(0.5, Number(r?.daysLeft) || 3));
          defer.set(String(id), now() + days * DAY_MS);
        }
      } catch { results.failed += 1; }
    }
    const settled = new Set([...pick.keep, ...pick.letGo].map(String));
    const remain = state.items
      .filter((it) => !settled.has(String(it.id)))
      .map((it) => (defer.has(String(it.id)) ? { ...it, deferUntil: defer.get(String(it.id)) } : it));
    // 推过的条目要从「问过」账里摘掉：否则到点后 collectPending 仍按旧 pendingSince 判"问过"，再也不问。
    const asked = { ...state.asked };
    for (const id of defer.keys()) delete asked[id];
    writeState({ ...state, asked, items: remain, askedAt: remain.length ? state.askedAt : 0 });
    const bits = [];
    if (results.keep) bits.push(`留住了 ${results.keep} 条`);
    if (results.letGo) bits.push(`放下了 ${results.letGo} 条`);
    if (results.postpone) bits.push(`${results.postpone} 条过几天再问你`);
    if (results.limit) bits.push(`${results.limit} 条已经推过两次了，这回得给个准话`);
    if (results.failed) bits.push(`${results.failed} 条没弄成（插件那头没响应）`);
    const reply = bits.length ? `${bits.join('，')}。` : '';
    try { appendBridgeLog?.(`[stage-pending] 表态落地：keep=${results.keep} letGo=${results.letGo} postpone=${results.postpone} limit=${results.limit} failed=${results.failed}`); } catch {}
    return { handled: true, reply, keep: results.keep, letGo: results.letGo, postpone: results.postpone };
  }

  return Object.freeze({ maybeAsk, handleReply, refresh, cached, promptBlock, _file: file });
}
