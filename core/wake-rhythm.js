/**
 * [core] 唤醒节律（wake rhythm）—— 「她该不该现在自己开口」。
 *
 * 2026-12-06 从 `src/attend-gate.js` 上移到 core 层：它是核心的判据，不是 QQ 的
 * 子功能。载体（QQ 桥接 / B站 计划 / 桌宠）只负责「喂上下文 + 执行拦」，
 * 阈值、权重、配额、静音这些规矩全在这里，一处改、处处一致。
 *
 * 契约：docs/CORE-CENTRIC-ARCHITECTURE.md §12（静音优先 · 放出上限 · 定时器不算信号）。
 * 旧名字（`*Attend*`）保留为别名，不让既有引用和测试断掉。
 */

export const DEFAULT_WAKE_RHYTHM = Object.freeze({
  /** 总开关：关掉就完全退回旧的散点门控（shadow 记录也停）。 */
  enabled: true,
  /** true = 只记录建议，不改变实际行为。改行为前必须先跑够样本。 */
  shadow: true,
  /**
   * p >= actAt → 建议醒。
   * 0.40 而不是 0.55：额度因子在「没有额度策略」时不再贡献常数 0.15（详见 computeWakeScore），
   * 阈值同步减掉这 0.15 才是与历史影子数据可比的 parity 点（0.55 - 0.15 = 0.40）。
   */
  actAt: 0.40,
  /** p < dropBelow → 建议静默（连记录都不必细看）。同样减掉 0.15 的 parity：0.25 - 0.15 = 0.10。 */
  dropBelow: 0.10,
  /** 间隔归一化的参考分钟数：距上次唤醒超过这么久，gap 因子记满分。 */
  gapRefMinutes: 10,
  weights: Object.freeze({
    direct: 0.40,      // 被 @ / 叫到名字 / 引用 / 私聊直接找
    noteworthy: 0.20,  // 消息本身值得接（有内容、有情绪、在提问）
    quota: 0.15,       // 今天的唤醒额度还剩多少
    gap: 0.10,         // 距上次醒来的间隔（越久越该醒）
    owner: 0.10,       // 主人说话
    // 定时器到点（backlog / replyCheck / proactiveCheck）：没人点名时，这是「该自己看一眼前情」的唯一凭据。
    // 0.15 的用意是「抬出静默区、但不越过阈值」：gap 满分也只有 0.10+0.15=0.25 < actAt(0.40)，
    // 所以定时器自己能到 maybe，却永远不会单靠时间把自己叫醒——要 act 必须有内容或有人。
    tick: 0.15,
    fatigue: -0.20,    // 本回合已经连续等了几次（越等越钝）
  }),
});

/** 定时器驱动的唤醒原因：只有这些原因才吃 tick 权重。 */
export const TIMER_REASONS = Object.freeze(['backlog', 'replyCheck', 'proactiveCheck']);
export const isTimerWake = (reason) => TIMER_REASONS.includes(String(reason ?? '').trim());

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(Number(v)) ? Number(v) : lo));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** 字符串数组收口：接受数组或逗号分隔的字符串（配置面板的数字/文本字段都按字符串回来）。 */
function strList(v, fallback) {
  if (typeof v === 'string') {
    const parts = v.split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean);
    return parts.length ? parts : [...fallback];
  }
  if (!Array.isArray(v)) return [...fallback];
  const out = v.map((s) => String(s ?? '').trim()).filter(Boolean);
  return out.length ? out : [...fallback];
}

/** 整数收口（带上下界）。 */
function int(v, fallback, lo, hi) {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(Math.round(n), lo, hi) : fallback;
}

/** 系数收口：非负，疲劳单独保留负号。 */
export function normalizeWakeRhythm(input = {}) {
  const d = DEFAULT_WAKE_RHYTHM;
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const wsrc = src.weights && typeof src.weights === 'object' ? src.weights : {};
  const pos = (key) => {
    const n = Number(wsrc[key]);
    return Number.isFinite(n) && n >= 0 ? n : d.weights[key];
  };
  const fat = Number(wsrc.fatigue);
  return {
    enabled: src.enabled !== false,
    shadow: src.shadow !== false,
    actAt: clamp(src.actAt ?? d.actAt, 0, 1),
    dropBelow: clamp(src.dropBelow ?? d.dropBelow, 0, 1),
    gapRefMinutes: Number.isFinite(Number(src.gapRefMinutes)) ? clamp(Math.round(Number(src.gapRefMinutes)), 1, 240) : d.gapRefMinutes,
    weights: {
      direct: pos('direct'),
      noteworthy: pos('noteworthy'),
      quota: pos('quota'),
      gap: pos('gap'),
      owner: pos('owner'),
      tick: pos('tick'),
      fatigue: Number.isFinite(fat) && fat <= 0 ? fat : d.weights.fatigue,
    },
    // ── 接管（2026-12-05）────────────────────────────────────────────────
    // `shadow` 管「记不记」，`enforce` 管「拦不拦」：两个开关独立，
    // 这样「影子照记、真门先只拦一类」与「真门全开、影子关掉」都表达得出来。
    enforce: src.enforce === true,
    /** 只有这些原因会被真门拦（判 quiet 时）。默认只拦 backlog：它占了定时器类空转的 87%。 */
    enforceReasons: strList(src.enforceReasons, ['backlog']),
    /**
     * 已废弃（契约 §12.7）：真门不再用 p 阈值判「低价值」，改由 verdict + direct/owner/noteworthy 决定。
     * 保留在归一化输出里只为回显，判定不使用——写了也不会生效，见 normalize 上方的告警。
     */
    enforceBelow: clamp(src.enforceBelow ?? 0, 0, 1),
    /** 距上次醒来不足这么多分钟就不拦：防止「刚醒→马上到点→判 quiet→不醒」连锁成整天静默。 */
    minGapMinutesForEnforce: int(src.minGapMinutesForEnforce, 10, 0, 240),
    /**
     * 配额 = **放出上限**（契约 §12.2 第 3 条）：每小时 / 每天最多放行几次「低价值」唤醒。
     * 数到上限就继续拦，而不是「拦够次数就放行」——后者的效果是白天把额度烧光、
     * 夜里反而全放行，静音被配额吃掉（模拟里 `0.30+夜间静音` 与 `0.30+节流` 两次结果完全一致）。
     * 0 = 不限。
     */
    enforceMaxAllowPerHour: int(src.enforceMaxAllowPerHour ?? src.enforceMaxPerHour, 5, 0, 100),
    enforceMaxAllowPerDay: int(src.enforceMaxAllowPerDay ?? src.enforceMaxPerDay, 12, 0, 1000),
    /**
     * 静音时段（可跨零点）。给了才生效；`also` 里的原因在该时段同样会被拦
     * （定时器类原因本身就一律生效，不必逐个写进 also）。
     * 面板上的「夜间静音」开关写 `quietHours.enabled:false` → 归一成 null（= 不静音）。
     */
    quietHours: src.quietHours && typeof src.quietHours === 'object' && src.quietHours.enabled !== false
      ? {
        from: int(src.quietHours.from, 23, 0, 23),
        to: int(src.quietHours.to, 8, 0, 23),
        also: strList(src.quietHours.also, ['proactiveCheck']),
      }
      : null,
  };
}

/** 是否落在静音时段（from <= hour < to；from > to 表示跨零点）。 */
export function inQuietHours(quietHours, now = Date.now()) {
  if (!quietHours) return false;
  const hour = new Date(now).getHours();
  const { from, to } = quietHours;
  if (from === to) return false;
  return from < to ? (hour >= from && hour < to) : (hour >= from || hour < to);
}

/**
 * 「真门」判定：这条唤醒该不该被 attend 拦掉。
 *
 * 契约见设计稿 §12（`docs/CORE-CENTRIC-ARCHITECTURE.md`）：
 *  1. 定时器不算信号 —— 低价值 = 「没有 direct/owner/noteworthy，且判决不是 act」；
 *  2. 静音优先于配额 —— 落在静音时段直接拦，不看配额还剩多少；
 *  3. 配额是「放出上限」 —— 数已放行的低价值唤醒，数满继续拦。
 * direct / owner / noteworthy 结构上永远放行，进不了这里。
 *
 * 返回 `{ block, why, release }`：
 *  - `why` 写进影子行的 blockReason 和日志，别让它变成不可解释的布尔值；
 *  - `release=true` 表示「这次低价值唤醒被放行了」，调用方要把它记进
 *    `st.attendReleaseTimes`，否则放出上限无从计数。
 */
export function decideWakeRhythm({
  p, verdict, reason, inputs = {}, config = {}, now = Date.now(), lastWakeAt = 0,
  history = [], allowHistory = [],
} = {}) {
  const cfg = normalizeWakeRhythm(config);
  if (!cfg.enforce) return { block: false, why: 'enforce-off', release: false };
  const src = inputs && typeof inputs === 'object' ? inputs : {};
  const flag = (v) => v === true || Number(v) === 1;
  const r = String(reason ?? '').trim();
  // 低价值：没有一个「为什么该醒」的理由成立。verdict 'act' 本身就是理由（内容值得接）。
  // 这里不再用 p 阈值判低价值——tick 权重让定时器的 p 长期停在 0.25，
  // 用阈值判等于把「到点没内容」这一类整片漏掉（模拟里静默 ≥10 分钟全部放行）。
  const v = String(verdict ?? '').trim();
  const lowValue = v !== 'act' && !flag(src.direct) && !flag(src.owner) && !flag(src.noteworthy);
  if (!lowValue) {
    const why = v === 'act' ? 'verdict-act' : 'direct-or-owner';
    return { block: false, why, release: false };
  }
  const reasonHit = cfg.enforceReasons.includes(r);
  // 静音时段对「定时器类」一律生效（契约 §12.2 第 2 条），不再要求把每个 reason 写进 also。
  const quietHit = inQuietHours(cfg.quietHours, now) && (isTimerWake(r) || cfg.quietHours.also.includes(r));
  if (!reasonHit && !quietHit) return { block: false, why: 'reason-not-enforced', release: false };
  // 刚醒过就别拦：这一条是防「连锁静默」，比省 token 重要。
  const gapMs = Number(now) - Number(lastWakeAt || 0);
  if (Number(lastWakeAt) > 0 && gapMs < cfg.minGapMinutesForEnforce * 60 * 1000) {
    return { block: false, why: 'just-woke', release: true };
  }
  // 静音优先：落在静音时段就拦，不看配额（配额是白天的预算，不是夜里放行的借口）。
  if (quietHit) return { block: true, why: `${r}@quiet-hours`, release: false };
  // 配额 = 放出上限：数的是「已经放行了几次低价值」，数满就继续拦。
  const released = Array.isArray(allowHistory) ? allowHistory.map(Number).filter((t) => Number.isFinite(t)) : [];
  const hourAgo = Number(now) - 60 * 60 * 1000;
  const dayAgo = Number(now) - 24 * 60 * 60 * 1000;
  if (cfg.enforceMaxAllowPerHour > 0 && released.filter((t) => t >= hourAgo).length >= cfg.enforceMaxAllowPerHour) {
    return { block: true, why: 'allow-cap-hour', release: false };
  }
  if (cfg.enforceMaxAllowPerDay > 0 && released.filter((t) => t >= dayAgo).length >= cfg.enforceMaxAllowPerDay) {
    return { block: true, why: 'allow-cap-day', release: false };
  }
  void p; void history;
  return { block: false, why: `${r}:released`, release: true };
}

/**
 * 算「该不该醒」。
 * @param {object} ctx
 * @param {boolean} ctx.direct        被直接点名（@/叫到/引用/拍一拍/私聊）
 * @param {boolean} ctx.noteworthy    消息本身值得接（looksNoteworthyMessage 之类）
 * @param {boolean} ctx.owner         这条是主人说的
 * @param {number}  ctx.dayCount      今天已经醒了几次
 * @param {number}  ctx.maxDay        今天最多醒几次（0 = 不限；不限时额度因子不参与打分）
 * @param {number}  ctx.minutesSinceLastWake 距上次唤醒的分钟数
 * @param {number}  ctx.waitStreak    本回合已经连续等待了几次
 * @param {string}  ctx.reason        唤醒原因；定时器类（backlog/replyCheck/proactiveCheck）会给 tick 计 1 分
 */
export function computeWakeScore(ctx = {}, config = {}) {
  const cfg = normalizeWakeRhythm(config);
  const direct = ctx.direct === true ? 1 : 0;
  const noteworthy = ctx.noteworthy === true ? 1 : 0;
  const owner = ctx.owner === true ? 1 : 0;
  const maxDay = num(ctx.maxDay);
  const dayCount = num(ctx.dayCount);
  // 额度因子只在真有额度策略时参与打分。旧版 maxDay=0 时让 quota 恒等于 1，
  // 0.15 的权重就成了每次唤醒的常数抬升：act 占比从 55.8% 虚高到 74.5%，
  // 阈值校准被这项带偏。没有额度策略 = 没有信号，就该贡献 0。
  const quotaActive = maxDay > 0;
  const quota = quotaActive ? clamp(1 - dayCount / maxDay, 0, 1) : 0;
  const gap = clamp(num(ctx.minutesSinceLastWake) / cfg.gapRefMinutes, 0, 1);
  const fatigue = clamp(num(ctx.waitStreak) / 6, 0, 1);

  // 打分统一走 scoreFromInputs，保证「实时算」与「回放重算」是同一套权重语义。
  return scoreFromInputs({
    direct: direct === 1,
    noteworthy: noteworthy === 1,
    owner: owner === 1,
    tick: isTimerWake(ctx.reason),
    quota,
    quotaActive,
    gap,
    fatigue,
  }, config);
}

/**
 * 用**已经归一化**的 inputs 重算 p/verdict —— 影子行里存的就是这些值。
 * 供离线回放（scripts/attend-replay.mjs）校准权重用：同一份历史样本，换参数重算，
 * 不再需要 dayCount/maxDay 这类当时态。与 computeWakeScore 共用同一套权重语义。
 */
export function scoreFromInputs(inputs = {}, config = {}) {
  const cfg = normalizeWakeRhythm(config);
  const src = inputs && typeof inputs === 'object' ? inputs : {};
  // 影子行里 direct/noteworthy/owner 存的是 0/1 数字，内存里是布尔——两种都认。
  const flag = (v) => (v === true || Number(v) === 1 ? 1 : 0);
  const direct = flag(src.direct);
  const noteworthy = flag(src.noteworthy);
  const owner = flag(src.owner);
  const tick = flag(src.tick);
  const quotaActive = src.quotaActive === true || Number(src.quotaActive) === 1;
  const quota = clamp(num(src.quota), 0, 1);
  const gap = clamp(num(src.gap), 0, 1);
  const fatigue = clamp(num(src.fatigue), 0, 1);
  const w = cfg.weights;
  const factors = {
    direct: direct * w.direct,
    noteworthy: noteworthy * w.noteworthy,
    owner: owner * w.owner,
    tick: tick * w.tick,
    quota: quotaActive ? quota * w.quota : 0,
    gap: gap * w.gap,
    fatigue: fatigue * w.fatigue,
  };
  const p = clamp(Object.values(factors).reduce((a, b) => a + b, 0), 0, 1);
  return {
    p: Math.round(p * 1000) / 1000,
    verdict: p >= cfg.actAt ? 'act' : (p < cfg.dropBelow ? 'quiet' : 'maybe'),
    factors: Object.fromEntries(Object.entries(factors).map(([k, v]) => [k, Math.round(v * 1000) / 1000])),
    inputs: { direct, noteworthy, owner, tick, quota: Math.round(quota * 1000) / 1000, quotaActive, gap: Math.round(gap * 1000) / 1000, fatigue: Math.round(fatigue * 1000) / 1000 },
  };
}

/** 影子记录的一行（JSONL）。字段固定，方便后面统计。 */
export function wakeShadowRecord({ key, reason, ctx = {}, score = {}, actual = {} } = {}) {
  return {
    at: new Date().toISOString(),
    key: String(key ?? ''),
    reason: String(reason ?? ''),
    p: score.p,
    verdict: score.verdict,
    factors: score.factors,
    inputs: score.inputs,
    actual: {
      blocked: actual.blocked === true,
      blockReason: String(actual.blockReason ?? ''),
    },
  };
}

// ── 旧名字（src/attend-gate.js 时代）────────────────────────────────────
// 保留一版，让既有代码、测试、影子回放不用同时改；新代码请用 wake* 名字。
export const DEFAULT_ATTEND_GATE = DEFAULT_WAKE_RHYTHM;
export const normalizeAttendGate = normalizeWakeRhythm;
export const decideAttendEnforcement = decideWakeRhythm;
export const computeAttendScore = computeWakeScore;
export const attendShadowRecord = wakeShadowRecord;

// ══════════════════════════════════════════════════════════════════════════
// [localpatch:conversation-end] 收尾判定（2026-12-08 她本人反馈）：
//   「收尾也重：你都说回头见了，我想安静待着还得先干等五分钟；刚才还连着被拒两次」
// 现状：潜水前一律要求观察 5 分钟（bridge 的 recommendedSleepMinMs=300000）。
// 但「对方已经明确收尾」时那 5 分钟纯属干等；「连续被拒」时继续探头也只是打扰。
// 判定住 core（P7），bridge 只执行 observeMs。
// ══════════════════════════════════════════════════════════════════════════

export const DEFAULT_CONVERSATION_END = Object.freeze({
  observeMs: 300000,        // 默认：潜水前观察 5 分钟（保持旧行为）
  observeMsAfterClose: 0,   // 对方明确收尾 → 不必等，可以直接安静
  rejectStreakRest: 2,      // 连续被拒 ≥N 次 → 也允许直接安静，别再探头
});

/** 收尾语：对方把话收了口，接下来不需要她再说。 */
const CLOSE_PATTERNS = Object.freeze([
  [/^(晚安|早点睡|睡了|去睡了|我睡了|睡啦)/, 'goodnight'],
  [/(回头见|回头聊|改天聊|下次聊|明天聊|再聊|以后再聊)/, 'farewell'],
  [/(拜拜|白白|先撤|先走了|我走了|下线了|撤了|溜了)/, 'leave'],
  [/^(先这样|就这样吧|先这么着|不聊了|先不聊了|不说了)/, 'dismiss'],
  [/(先忙|忙去了|去忙了|有事了|先这样哈)/, 'busy'],
]);

/**
 * 识别「对方收尾」。
 * @param {string} text 对方最后一句话
 * @returns {{closed: boolean, kind: string, reason: string}}
 */
export function detectConversationClose(text) {
  const t = String(text ?? '').trim();
  if (!t) return { closed: false, kind: '', reason: 'empty' };
  for (const [re, kind] of CLOSE_PATTERNS) {
    if (re.test(t)) return { closed: true, kind, reason: `close:${kind}` };
  }
  return { closed: false, kind: '', reason: 'open' };
}

/**
 * 判「她现在能不能直接安静」（不用干等观察窗）。
 * @param {object} opts { text, rejectedStreak, config }
 * @returns {{canRest: boolean, observeMs: number, closed: boolean, closeKind: string, reason: string}}
 *   canRest=true 时 observeMs 为 0（可以立即下沉）；
 *   canRest=false 时 observeMs 是仍建议的观察时长。
 */
// [localpatch:rest-observability] T7 验收的数据源：收尾→安静的耗时可观测（2026-12-10）
//
// 她原话：「你都说回头见了，我想安静待着还得先干等五分钟」。
// T7 判据是「说回头见后不必干等观察窗」，但之前没有任何耗时记录 → 无从验证。
// 用法：桥接在「她真的安静下来」那一刻调用，传三个时间点即可。
export const REST_ALERT = Object.freeze({
  slackMs: 120_000,   // 允许超过 observeMs 的宽限（调度抖动不算违规）
  immediateMs: 60_000, // observeMs=0 时，超过这个就算「没立刻安静」
});

/**
 * @param {{closedAt:number, restedAt:number, observeMs?:number, rejectedStreak?:number}} t
 * @returns {{line, violations, over, waitedMs}}
 */
export function restDigest({ closedAt = 0, restedAt = 0, observeMs = 0, rejectedStreak = 0 } = {}, { alert = REST_ALERT } = {}) {
  const cfg = { ...REST_ALERT, ...(alert && typeof alert === 'object' ? alert : {}) };
  const a = Number(closedAt) || 0;
  const b = Number(restedAt) || 0;
  if (!a || !b || b < a) {
    return { line: '[rest] 缺时间点（closedAt/restedAt），这条不计', violations: [], over: false, waitedMs: 0 };
  }
  const waitedMs = b - a;
  const observe = Math.max(0, Number(observeMs) || 0);
  const violations = [];
  if (observe === 0 && waitedMs > Number(cfg.immediateMs)) {
    violations.push(`observeMs=0 却等了 ${Math.round(waitedMs / 1000)}s（收尾后应立刻安静）`);
  }
  if (observe > 0 && waitedMs > observe + Number(cfg.slackMs)) {
    violations.push(`等了 ${Math.round(waitedMs / 1000)}s > observe ${Math.round(observe / 1000)}s + 宽限`);
  }
  const verdict = waitedMs <= Number(cfg.immediateMs) ? 'immediate' : 'waited';
  const over = violations.length > 0;
  return {
    line: `[rest] closed→rest=${waitedMs}ms observeMs=${observe} rejected=${Number(rejectedStreak) || 0} verdict=${verdict}`
      + `${over ? ` ⚠ ${violations.join(', ')}` : ''}`,
    violations,
    over,
    waitedMs,
  };
}

export function judgeRest({ text = '', rejectedStreak = 0, config = {} } = {}) {
  const cfg = { ...DEFAULT_CONVERSATION_END, ...(config && typeof config === 'object' ? config : {}) };
  const close = detectConversationClose(text);
  if (close.closed) {
    return {
      canRest: true,
      observeMs: Math.max(0, Number(cfg.observeMsAfterClose) || 0),
      closed: true,
      closeKind: close.kind,
      reason: close.reason,
    };
  }
  const streak = Math.max(0, Math.floor(Number(rejectedStreak) || 0));
  if (streak >= (Number(cfg.rejectStreakRest) || 2)) {
    return {
      canRest: true,
      observeMs: 0,
      closed: false,
      closeKind: '',
      reason: `rejected-streak:${streak}`,
    };
  }
  return {
    canRest: false,
    observeMs: Math.max(0, Number(cfg.observeMs) || 0),
    closed: false,
    closeKind: '',
    reason: 'observe',
  };
}
