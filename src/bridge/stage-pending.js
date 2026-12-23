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
      pendingSince: (() => {
        const real = Number(it?.pendingSince ?? it?.at);
        if (Number.isFinite(real) && real > 86_400_000) return real;
        return Math.max(0, Math.round((now + tail * 86_400_000) / 86_400_000)) * 1000;
      })(),
      daysLeft: Number.isFinite(daysLeft) ? daysLeft : null,
      // [localpatch:stage-pending-since] core 给了真实挂起时刻就用它（pendingSince 或 at）。
      //   没有才退回「剩余天数」反推——那只是个稳定键，不是时刻，攒批闸不拿它算静默。
      enteredAt: (() => {
        const real = Number(it?.pendingSince ?? it?.at);
        return Number.isFinite(real) && real > 86_400_000 ? real : 0;
      })(),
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
    const head = Number.isFinite(totalSoon) && totalSoon > soon.length ? `【还有 ${totalSoon} 篇印象在退后】` : `【有 ${soon.length} 篇印象在退后】`;
    out.push(`${head}它们退后就不在常驻注入里了，但不会删：`);
    out.push(...soon.map((it, i) => one(it, i, 'soon')));
  }
  if (retired.length) {
    out.push(`【${retired.length} 篇印象已经退后了】还在，只是不再天天摆在眼前：`);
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
    // [localpatch:stage-batch-resink] 攒批闸：minItems（满几条才推，默认 3）、
    //   maxShown（攒够几条立刻推，默认 5）、holdHours（满 minItems 后最新一条静多久才推，默认 2）。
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
          // [localpatch:stage-hold] 每条提议「第一次进清单」的时刻（id → ms）。
          //   「2 小时没有新的就推」就是拿最新这条的时刻算的。
          seenAt: data.seenAt && typeof data.seenAt === 'object' ? data.seenAt : {},
          updatedAt: Number(data.updatedAt) || 0,
        };
      }
    } catch { /* 文件不存在/坏了都当空状态：这里只是触发侧记账，不承载真相 */ }
    return { v: STAGE_PENDING_VERSION, askedAt: 0, items: [], asked: {}, seenAt: {}, updatedAt: 0 };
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
      // [localpatch:stage-batch-resink] 清单按全量记账，不裁。
      //   以前裁到前 8 条：被裁掉的「已念过」下一轮不在清单里，injectedIds 被摘掉，
      //   同一批又被当成新的再推。全量留着，「念过」才挡得住同一批；
      //   真正离开清单的（晋升 / 被留住 / 被想起 / 落档）仍按条摘，再沉下来算新的一次。
      cache = items.slice();
      // [localpatch:stage-batch-ephemeral] 「念过」只活在这一轮进程里，不落盘。
      //   离开清单的那条从内存里摘掉：再沉下来算新的一次。重启即清空，这批重新算。
      const live = new Set(items.map((it) => String(it?.id ?? '')));
      const kept = injectedIds.filter((id) => live.has(id));
      if (kept.length !== injectedIds.length) injectedIds = kept;
      // [localpatch:stage-hold] 记账：新进来的记时刻，已经不在清单里的删掉（别无限长）。
      //   重启只丢「念过」（内存），不重记 seenAt：上一轮已经在清单里的条目沿用旧时刻，
      //   否则「静满 2 小时」会被一次重启清零，这批永远等不到。
      const seenAt = {};
      const prevSeen = state.seenAt || {};
      for (const it of cache) {
        const id = String(it?.id ?? '');
        if (!id) continue;
        const prev = Number(prevSeen[id]);
        // 真实挂起时刻优先：它在 core 的卡上，重启、换进程都不会丢。
        //   seenAt 只是没拿到真实时刻时的兜底（旧查询接口不带 pendingSince）。
        const real = Number(it?.enteredAt);
        if (Number.isFinite(real) && real > 86_400_000) seenAt[id] = real;
        else seenAt[id] = (Number.isFinite(prev) && prev > 0) ? prev : now();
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
        // 只认带 kind 的（refresh 自己写的）。老的 asked 记账没有 kind，别拿来当清单——
        // 它的 pendingSince 是「问过的时刻」，和「挂起时刻」不是一回事。
        if (Array.isArray(items) && items.length && items.some((it) => it?.kind === 'proposed')) {
          cache = items.slice();
        }
      } catch { /* 读不到就当没有：提示词少一段，不影响链路 */ }
    }
    return cache.slice();
  }

  // [localpatch:stage-batch-resink] 攒批闸（2026-12-15 主人把口径说完整）：
  //   「每一层掉档时都会进这个流程，只要满足 3 条就有推送的条件（每一条分开，都可以单独选择
  //     淡忘还是留住），攒够 5 条立刻推；满 3 条、并且最新一条进来后 2 小时没有新的，也推；
  //     只有 1～2 条先攒着。推送完之后接着下一次满足 3 的条件。她不选，记忆不放行。」
  //   同时修「淡下去—晋升—再淡下去」的漏：离开清单的那条从「念过」摘掉，再沉下来算新的一次。
  //   2026-12-15 主人补一句：「念过」是临时事件，不落盘。重启即清空，这批重新算，下次一样生效。
  //   2026-12-15 早些时候拆掉攒批（来一条提一次 / 按话头）是误读，这里加回来。
  const DEFAULT_MIN_ITEMS = 3;
  const DEFAULT_MAX_SHOWN = PENDING_MAX_PER_ROUND; // 5
  const DEFAULT_HOLD_MS = 2 * 60 * 60 * 1000;
  // [localpatch:stage-batch-ephemeral] 这一轮已经摆给她看过的 id。只在内存里，不写 stage-pending.json。
  let injectedIds = [];

  function gateConfig() {
    const gate = (() => { try { return promptGate() || {}; } catch { return {}; } })();
    const num = (v, d, min) => { const n = Number(v); return Number.isFinite(n) && n >= min ? n : d; };
    return {
      minItems: num(gate.minItems, DEFAULT_MIN_ITEMS, 1),
      maxShown: num(gate.maxShown, DEFAULT_MAX_SHOWN, 1),
      holdMs: num(gate.holdHours, DEFAULT_HOLD_MS / 3600000, 0) * 3600000,
    };
  }

  /** 这条「第一次进清单」的时刻：seenAt 有就用，没有就退回 pendingSince（别把老条目当成刚来的）。 */
  function seenAtOf(it, seenAt) {
    const id = String(it?.id ?? '');
    const seen = Number(seenAt?.[id]);
    if (Number.isFinite(seen) && seen > 0) return seen;
    const since = Number(it?.pendingSince);
    return Number.isFinite(since) && since > 0 ? since : 0;
  }

  /**
   * 提示词用：这轮该不该摆、摆什么。返回 {text, reason, count, total}。
   * reason：full（≥maxShown 立刻推）| held（≥minItems 且最新一条静满 holdMs）|
   *   below-min | waiting-new | no-new-event | anchors-only | render-empty。
   */
  function promptBlock() {
    const list = cached();
    const { minItems, maxShown, holdMs } = gateConfig();
    // [localpatch:stage-resink] 「念过」只对**还在清单里**的条目有效，而且只活在这一轮进程里。
    //   某条一离开清单（晋升 / 被她留住 / 被想起 / 落档）就从内存里摘掉；
    //   它以后再沉下来，就是新的一次，还会再攒进下一批提醒。按条摘，不整批清。
    //   重启即清空：主人 2026-12-15 说「作为临时事件，不储存就行，下次一样会生效」。
    const live = new Set(list.map((it) => String(it?.id ?? '')));
    const kept = injectedIds.filter((id) => live.has(id));
    if (kept.length !== injectedIds.length) injectedIds = kept;
    const shown = new Set(injectedIds);
    const fresh = list.filter((it) => it && !shown.has(String(it.id ?? '')));
    // [localpatch:anchor-retire] 整理稿那侧不受散记这道闸：它只有「快退后/刚退后」两种状态，
    //   次数天然稀疏，攒批反而会让提示落在退后之后（那时候就晚了）。
    const anchors = (() => { try { return pendingAnchors() || null; } catch { return null; } })();
    const anchorCount = Array.isArray(anchors?.items) ? anchors.items.length : 0;
    let picked = [];
    let reason = 'no-new-event';
    if (fresh.length >= maxShown) {
      picked = fresh.slice(0, maxShown);
      reason = 'full';
    } else if (fresh.length >= minItems) {
      const seenAt = (() => { try { return readState().seenAt || {}; } catch { return {}; } })();
      const newest = fresh.reduce((m, it) => Math.max(m, seenAtOf(it, seenAt)), 0);
      if (newest > 0 && now() - newest >= holdMs) {
        picked = fresh.slice(0, maxShown);
        reason = 'held';
      } else {
        reason = 'waiting-new';
      }
    } else if (fresh.length) {
      reason = 'below-min';
    }
    if (!picked.length) {
      const anchorText = anchorCount ? renderAnchorRetirePrompt(anchors) : '';
      return { text: anchorText, reason: anchorText ? 'anchors-only' : reason, count: 0, total: fresh.length };
    }
    const total = fresh.length;
    const text = renderPendingSelfPrompt(picked, { total, anchors });
    if (!text) return { text: '', reason: 'render-empty', count: 0, total };
    // [localpatch:stage-pending-wake] 这里只挑，不记账。
    //   叫醒要晚几秒才发出（batchWindowFor 私聊 4 秒），记账若放在这里，
    //   到她真醒来时这段已经变成「念过」，叫醒等于空跑。
    //   记账改由 markShown() 做，stagePendingPromptLine() 拼进提示词之后才调用。
    return { text, reason, count: picked.length, total, ids: picked.map((it) => String(it?.id ?? '')) };
  }

  /** 把这一批记成「念过」（只在内存里，不落盘）。拼进提示词之后才调用，别在 promptBlock() 里提前记。 */
  function markShown(ids) {
    const add = (Array.isArray(ids) ? ids : []).map((id) => String(id ?? '')).filter(Boolean);
    if (!add.length) return;
    injectedIds = [...new Set([...injectedIds, ...add])];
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
      // 顺延期内的条目不算 liveItems：只要清单里还有东西（哪怕全在顺延），就报 deferred 而不是 nothing-pending。
      if (!items.length) return { asked: 0, reason: state.items.length ? 'deferred' : 'nothing-pending' };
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
   *
   * [localpatch:stage-reply-gate] 2026-12-21：只有桥接真的问过主人、还在等答案窗口里
   * （maybeAsk 写了 askedAt，且没超过 reAskAfterMs），这句话才算对清单的表态。
   * 3e 之后清单只摆给她自己、桥接不再攒批问主人，askedAt 一直是 0：主人聊天里随口一句
   * 「再看看」「都留着吧」本来就不是在回答清单，不能吞掉他的消息，更不能替她回一句
   * 「N 条过几天再问你」——那句话她自己的会话和记录里都没有，回头根本翻不到。
   * @returns {Promise<{handled:boolean, reply?:string, keep?:number, letGo?:number, postpone?:number}>}
   */
  async function handleReply(text) {
    const state = readState();
    if (!state.items.length) return { handled: false };
    const askedAt = Number(state.askedAt) || 0;
    if (!(askedAt > 0 && now() - askedAt < reAskAfterMs)) return { handled: false, reason: 'no-open-ask' };
    const pick = classifyReply(text, state.items);
    if (!pick.keep.length && !pick.letGo.length && !pick.postpone.length) return { handled: false };
    const results = { keep: 0, letGo: 0, postpone: 0, failed: 0, limit: 0 };
    const settled = new Set();
    for (const key of ['keep', 'letGo']) {
      for (const id of new Set(pick[key])) {
        try {
          const r = key === 'keep' ? await applyAction?.('keep', { id })
            : await applyAction?.('let-go', { id, mode: 'down' });
          if (r?.ok !== true) { results.failed++; continue; }
          results[key]++;
          settled.add(String(id));
        } catch { results.failed++; }
      }
    }
    const defer = new Map();
    for (const id of pick.postpone) {
      try {
        const r = await applyAction?.('postpone', { id, days: 3 });
        if (r?.ok !== true) {
          if (r?.code === 'POSTPONE_LIMIT') results.limit += 1; else results.failed += 1;
        } else {
          results.postpone += 1;
          // core 给的 daysLeft 是「含这次顺延」的总剩余天数；钳在 0.5~30 天后作为本地的再问时间。
          const days = Math.min(30, Math.max(0.5, Number(r?.daysLeft) || 3));
          defer.set(String(id), now() + days * DAY_MS);
        }
      } catch { results.failed += 1; }
    }
    const remain = state.items
      .filter((it) => !settled.has(String(it.id)))
      .map((it) => (defer.has(String(it.id)) ? { ...it, deferUntil: defer.get(String(it.id)) } : it));
    // 推过的条目要从「问过」账里摘掉：否则到点后 collectPending 仍按旧 pendingSince 判"问过"，再也不问。
    const asked = { ...state.asked };
    for (const id of defer.keys()) delete asked[id];
    const stateSaved = writeState({ ...state, asked, items: remain, askedAt: remain.length ? state.askedAt : 0 });
    const bits = [];
    if (results.keep) bits.push(`留住了 ${results.keep} 条`);
    if (results.letGo) bits.push(`放下了 ${results.letGo} 条`);
    if (results.postpone) bits.push(`${results.postpone} 条过几天再问你`);
    if (results.limit) bits.push(`${results.limit} 条已经推过两次了，这回得给个准话`);
    if (results.failed) bits.push(`${results.failed} 条未确认成功，请核对后按以下新编号重试：\n${renderPendingAsk(remain)}`);
    if (!stateSaved) bits.push('本地待答状态没写进去；刚才成功项可能已执行，请先核对记忆再答，暂勿重试');
    const reply = bits.length ? `${bits.join('，')}。` : '';
    try { appendBridgeLog?.(`[stage-pending] 表态落地：keep=${results.keep} letGo=${results.letGo} postpone=${results.postpone} limit=${results.limit} failed=${results.failed}`); } catch {}
    return { handled: true, reply, keep: results.keep, letGo: results.letGo, postpone: results.postpone, stateSaved };
  }

  return Object.freeze({ maybeAsk, handleReply, refresh, cached, promptBlock, markShown, _file: file });
}
