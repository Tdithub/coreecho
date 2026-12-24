// [localpatch:brainline] 感时记忆流：有状态、落盘的事件账本。
// 设计见 docs/BRAINLINE-SKELETON.md §2。Python v18 §26 SENSORY 的正式落点。
//
// 定位（用户 m01545 定）：事件 → perceive 打标 → **appraise(情绪/情景/好感) → 入脑线** →
//   attention 门控 → 短时记忆（上下文本身，不新建）→ 长期记忆/输出。
// 脑线是「处理后的带权事件流」，~3 天滚动窗口，是 consolidate 的判定源（上下文会被压缩洗掉）。
//
// 硬约束：
//   · 本模块**不解析路径**（宿主层用 activeMemoryPaths 传 file）、**不 import memory-card.js**（?rev= 双实例坑）。
//   · 单一写者：只写自己的 brainline.jsonl；记忆卡/forever 各有各的文件，无字段双写。
//   · 写入前过 assertSafeOutput（第二道闸，防绕过 perceive 直接写）。
//   · 默认 enabled:false —— 先 shadow/离线跑，不接线 bridge（本阶段只落模块 + 测试）。

import fs from 'node:fs';
import { assertSafeOutput, sanitizeText } from '../core/support/privacy.js';
import { textSimilarity } from './associative-network.js?rev=20261224-v51-correction-note-retry';

export const BRAINLINE_VERSION = 1;

export const DEFAULT_BRAINLINE_CONFIG = Object.freeze({
  enabled: false,
  maxAgeMs: 3 * 24 * 3600_000, // ~3 天滚动窗口（用户 m01633 定）
  maxSentences: 50,            // 长内容压缩目标（用户 m01709 定；gist 由后台生成，见骨架 §2.4）
  maxEvents: 2000,             // 条数上限（用户 m01730 定）
  seedMax: 800,
  attnTheta: 0.4,
  maxBytes: 8 * 1024 * 1024,
  // v19 §9 注意门控七因子（§17: W_ATTN_BASE/STREAM/MOOD/CTX/LIKE/THREAT/PRIME）。
  // 威胁/启动按设计文稿取 0.1/0.1（§9 公式 + §17 参数表 + §19 演示 24 均非零）——
  // 旧版曾因「§28 暂缓」置 0，此处以设计文稿为准。旧五因子键名见 WEIGHT_ALIASES（兼容别名）。
  weights: Object.freeze({
    salience: 0.5, // 显著性（自下而上）：perceive 顶层 salience = W_N·novelty+W_S·surprise+W_I·I+W_R·R
    novelty: 0.3,  // 流新异（自下而上）：1 − max cos(event, 流内事件)
    affect: 0.2,   // 情绪共振（自上而下）：V⁺·Vcp + V⁻·Vcn
    context: 0.15, // 情景（自上而下）：cos(event, ctx)
    liking: 0.15,  // 好感（自上而下）：|net_liking(target)|
    threat: 0.1,   // 威胁优先（自下而上）：em.Vn（负效价无条件抓注意）
    priming: 0.1,  // 启动效应（自上而下）：max cos(event, 最近检索记忆)
  }),
});

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);
const round = (v) => Math.round(clamp01(v) * 10000) / 10000;
const KEEP_KEYS = ['v', 'id', 'at', 'ts', 'dir', 'surface', 'kind', 'venue', 'who', 'relation',
  'text', 'gist', 'textDropped', 'e', 'p', 'attn', 'ref'];

// 旧五因子入口 → v19 七因子的键名映射（兼容别名）：老配置/老代码传 base/stream/mood/ctx/like/prime 仍生效。
// threat 新旧同名，无需映射。
const WEIGHT_ALIASES = Object.freeze({
  base: 'salience', stream: 'novelty', mood: 'affect', ctx: 'context', like: 'liking', prime: 'priming',
});

function normalizeConfig(input = {}) {
  const c = input && typeof input === 'object' ? input : {};
  const d = DEFAULT_BRAINLINE_CONFIG;
  const num = (v, fb, min = 0) => (Number.isFinite(Number(v)) && Number(v) >= min ? Number(v) : fb);
  const w = c.weights && typeof c.weights === 'object' ? c.weights : {};
  const weights = {};
  for (const k of Object.keys(d.weights)) weights[k] = clamp01(num(w[k], d.weights[k]));
  // 旧入口兼容：显式传了旧键就覆盖对应新键（旧配置里 threat/prime=0 也能照旧压住）。
  for (const [oldKey, newKey] of Object.entries(WEIGHT_ALIASES)) {
    if (w[oldKey] !== undefined && Number.isFinite(Number(w[oldKey]))) {
      weights[newKey] = clamp01(Number(w[oldKey]));
    }
  }
  // 反向镜像：读 cfg.weights.base/.stream/.mood/.ctx/.like/.prime 的老代码仍拿到同值。
  for (const [oldKey, newKey] of Object.entries(WEIGHT_ALIASES)) weights[oldKey] = weights[newKey];
  return {
    enabled: c.enabled === true,
    maxAgeMs: num(c.maxAgeMs, d.maxAgeMs, 1),
    maxSentences: Math.round(num(c.maxSentences, d.maxSentences, 1)),
    maxEvents: Math.round(num(c.maxEvents, d.maxEvents, 1)),
    seedMax: Math.round(num(c.seedMax, d.seedMax, 1)),
    attnTheta: clamp01(num(c.attnTheta, d.attnTheta)),
    maxBytes: num(c.maxBytes, d.maxBytes, 1),
    weights: Object.freeze(weights),
  };
}

function makeId(ts, seq) {
  return `ev_${ts.toString(36)}${seq.toString(36).padStart(4, '0')}`;
}

/**
 * @param {object} opts
 * @param {string} [opts.file]  落盘路径（宿主从 activeMemoryPaths 解析传入）。不传 = 纯内存（测试/离线用）。
 * @param {function} [opts.log]
 * @param {function} [opts.now]
 * @param {object} [opts.config]
 */
export function createBrainline({ file = '', log = () => {}, now = Date.now, config = {} } = {}) {
  const cfg = normalizeConfig(config);
  let events = load(file, log);
  let seq = events.length;

  // ── 内部：v19 §9 注意门控七因子打分（旧五因子作为 factors 别名保留）────────
  function attention(perceived, ctx) {
    const e = perceived?.emotion ?? {};
    const window = events.slice(-40);
    const text = perceived?.envelope?.text ?? '';

    // 1) salience 显著性：perceive 顶层 salience = W_N·novelty+W_S·surprise+W_I·I+W_R·R（§17 感知参数），直接采用。
    const salience = clamp01(perceived?.salience ?? 0);

    // 2) novelty 流新异：1 − max cos(event, 流内事件)
    let maxSim = 0;
    if (text.trim()) {
      for (const ev of window) {
        const sim = textSimilarity(text, ev.text ?? '');
        if (sim > maxSim) maxSim = sim;
      }
    }
    const novelty = clamp01(1 - maxSim);

    // 3) affect 情绪共振：双效价一致性 V⁺·Vcp + V⁻·Vcn（§7.3/§9）。
    //    V_cur 取 ctx.mood.{Vcp,Vcn}，缺则回退 {Vpos,Vneg}，再缺则从有符号 V 拆。
    const moodIn = ctx?.mood;
    const hasVCur = moodIn && (Number.isFinite(Number(moodIn.Vcp)) ||
      Number.isFinite(Number(moodIn.Vpos)) || Number.isFinite(Number(moodIn.V)));
    const moodV = Number(moodIn?.V);
    const vcp = hasVCur ? clamp01(Number(moodIn.Vcp ?? moodIn.Vpos ?? (moodV > 0 ? moodV : 0))) : 0;
    const vcn = hasVCur ? clamp01(Number(moodIn.Vcn ?? moodIn.Vneg ?? (moodV < 0 ? -moodV : 0))) : 0;
    const vpos = clamp01(e.Vpos ?? 0);
    const vneg = clamp01(e.Vneg ?? 0);
    const affect = hasVCur
      ? clamp01(vpos * vcp + vneg * vcn)
      // 降级：拿不到 V_cur 时用条目自身双效价「自乘」形式 Vpos²+Vneg²（非真实共振，仅作强度近似）
      : clamp01(vpos * vpos + vneg * vneg);

    // 4) context 情景：cos(event.vec, ctx) —— 用 bigram Dice 文本相似度近似 cos。
    //    优先显式 ctx.contextText；否则取同会话/同场地历史事件的 max 相似度；冷启动给中性 0.5。
    const ctxText = typeof ctx?.contextText === 'string' ? ctx.contextText
      : (typeof ctx?.context === 'string' ? ctx.context : '');
    const ckey = perceived?.envelope?.conversationKey ?? ctx?.conversationKey ?? '';
    const venue = perceived?.envelope?.venue ?? ctx?.venue ?? '';
    let contextFactor;
    if (ctxText.trim() && text.trim()) {
      contextFactor = textSimilarity(text, ctxText);
    } else {
      const peers = window.filter((ev) =>
        (ckey && ev.ref?.conversationKey === ckey) || (venue && ev.venue === venue));
      let best = 0;
      if (text.trim()) for (const ev of peers) {
        const sim = textSimilarity(text, ev.text ?? '');
        if (sim > best) best = sim;
      }
      contextFactor = peers.length === 0 ? 0.5 : best;
    }
    contextFactor = clamp01(contextFactor);

    // 5) liking 好感：|net_liking(target)|，入参默认 0（拿不到不猜）
    const net = ctx?.likingNet ?? ctx?.netLiking ?? ctx?.net;
    const liking = Number.isFinite(Number(net)) ? clamp01(Math.abs(Number(net))) : 0;

    // 6) threat 威胁优先：em.Vn（负效价无条件抓注意）
    const threat = vneg;

    // 7) priming 启动效应：max cos(event, 最近检索记忆)。脑线无检索记忆数据通道，
    //    有 ctx.primingTexts/recentRetrievedTexts 入参才算，否则 0（权重保留 0.1）。
    const primingTexts = Array.isArray(ctx?.primingTexts) ? ctx.primingTexts
      : (Array.isArray(ctx?.recentRetrievedTexts) ? ctx.recentRetrievedTexts : []);
    let priming = 0;
    if (text.trim()) for (const rt of primingTexts) {
      const sim = textSimilarity(text, String(rt ?? ''));
      if (sim > priming) priming = sim;
    }
    priming = clamp01(priming);

    // ── 旧五因子兼容别名：保留原算法/语义，供老代码读 factors.mood/ctx/like/base/stream/prime ──
    const legacyMoodV = moodIn ? Number(moodIn.V ?? ((Number(moodIn.Vpos) || 0) - (Number(moodIn.Vneg) || 0))) : NaN;
    const legacyMood = Number.isFinite(legacyMoodV) ? clamp01(1 - Math.abs((Number(e.V) || 0) - legacyMoodV)) : 0;
    const sameCtx = window.some((ev) =>
      (ckey && ev.ref?.conversationKey === ckey) || (venue && ev.venue === venue));
    const legacyCtx = window.length === 0 ? 0.5 : (sameCtx ? 1 : 0.5);
    const relation = perceived?.envelope?.relation ?? ctx?.relation;
    const legacyLike = Number.isInteger(relation) && relation >= 0 && relation <= 4 ? relation / 4 : 0;

    const factors = Object.freeze({
      // v19 七因子（§9）
      salience: round(salience), novelty: round(novelty), affect: round(affect),
      context: round(contextFactor), liking: round(liking), threat: round(threat), priming: round(priming),
      // 旧五因子兼容别名（base/stream/mood/ctx/like 同值或旧算法，prime=priming）
      base: round(salience), stream: round(novelty), mood: round(legacyMood),
      ctx: round(legacyCtx), like: round(legacyLike), prime: round(priming),
    });
    const w = cfg.weights;
    const score = round(
      w.salience * salience + w.novelty * novelty + w.affect * affect +
      w.context * contextFactor + w.liking * liking + w.threat * threat + w.priming * priming
    );
    const actAt = Math.min(1, cfg.attnTheta + 0.15);
    const dropBelow = Math.max(0, cfg.attnTheta - 0.15);
    const verdict = score >= actAt ? 'act' : (score < dropBelow ? 'quiet' : 'maybe');
    return Object.freeze({ p: score, verdict, factors });
  }

  // ── 内部：落盘 ────────────────────────────────────────────────────────────
  function append(record) {
    if (!file) return; // 纯内存模式
    try {
      fs.mkdirSync(dirnameOf(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      log('[brainline] 落盘失败（已忽略，内存态继续）：', err?.message ?? err);
    }
  }

  function writeAll(next) {
    if (!file) return;
    try {
      fs.mkdirSync(dirnameOf(file), { recursive: true });
      const body = next.map((ev) => JSON.stringify(ev)).join('\n');
      fs.writeFileSync(file, body ? `${body}\n` : '', { encoding: 'utf8', mode: 0o600 });
    } catch (err) {
      log('[brainline] 写回失败（已忽略，内存态继续）：', err?.message ?? err);
    }
  }

  function rewrite(next) {
    if (!file) return;
    // 超限才滚动历史（gist 原地回写走 writeAll，不滚动 .1）
    try {
      fs.mkdirSync(dirnameOf(file), { recursive: true });
      try {
        if (fs.existsSync(`${file}.1`)) fs.rmSync(`${file}.1`);
        if (fs.existsSync(file)) fs.renameSync(file, `${file}.1`);
      } catch { /* 归档失败不阻断重写 */ }
    } catch (err) {
      log('[brainline] 归档失败（已忽略）：', err?.message ?? err);
      return;
    }
    writeAll(next);
  }

  function maybeRewrite() {
    const bytes = events.reduce((n, ev) => n + JSON.stringify(ev).length + 1, 0);
    if (events.length > cfg.maxEvents * 2 || bytes > cfg.maxBytes) {
      const kept = pruneList(now());
      rewrite(kept);
    }
  }

  // ── 内部：逐出列表（按 ts 时间窗 → 再按条数，返回新的数组，不改入参） ──────
  function pruneList(nowMs) {
    const t = Number.isFinite(Number(nowMs)) ? Number(nowMs) : now();
    const byTime = events.filter((ev) => t - Number(ev.ts || 0) <= cfg.maxAgeMs);
    byTime.sort((a, b) => Number(a.ts) - Number(b.ts));
    return byTime.length > cfg.maxEvents ? byTime.slice(byTime.length - cfg.maxEvents) : byTime;
  }

  // ── 内部：把一条 perceived/显式事件收敛成落盘记录 ─────────────────────────
  function buildRecord({ envelope, e, factors, dir, ref, text, ts, attnCtx }) {
    let safeText = '';
    let textDropped = '';
    try {
      assertSafeOutput(String(text ?? ''), 'brainline'); // 第二道闸
      const cleaned = sanitizeText(String(text ?? ''), { dropUnsafeLines: true, maxChars: 400 });
      safeText = cleaned.ok ? cleaned.text : '';
      textDropped = cleaned.ok ? '' : (cleaned.reason || 'redacted');
    } catch (err) {
      safeText = '';
      textDropped = err?.code === 'PRIVACY_BLOCKED' ? `privacy-blocked:${(err.hits || []).map((h) => h.kind).join(',')}` : 'unsafe';
    }
    const g = envelope ?? {};
    const emotion = normalizeE(e);
    // 只有 dir==='in' 是 perceive() 真算过的四因子。seed（由 card importance 折算）与 out（由
    // 决策显著性折算）**没有测过**这四项，这里必须写 null 而不是 0——0 的意思变成「测了，结果是
    // 零」，日志读起来会骗人（真实踩过：seed 行 salience:1 而四因子全 0）。null = 未测。
    const measured = dir === 'in';
    const sub = (key) => (measured && Number.isFinite(Number(factors?.[key])) ? round(factors[key]) : null);
    const p = {
      novelty: sub('novelty'), surprise: sub('surprise'),
      intensity: sub('intensity'), relevance: sub('relevance'),
      salience: round(factors?.salience ?? 0),
      source: measured ? 'perceive' : (dir === 'seed' ? 'card-importance' : 'outbound'),
    };
    const perceivedForAttn = { salience: p.salience, emotion, factors: p, envelope: { ...g, text: safeText } };
    const attn = attention(perceivedForAttn, attnCtx ?? {});
    const id = makeId(ts, seq++);
    return Object.freeze({
      v: BRAINLINE_VERSION, id,
      at: new Date(now()).toISOString(), ts, dir,
      surface: g.surface ?? 'ext:unknown', kind: g.kind ?? 'event', venue: g.venue ?? 'private',
      who: g.who ?? '', relation: Number.isInteger(g.relation) ? g.relation : null,
      text: safeText, gist: '', textDropped,
      e: emotion, p, attn,
      ref: { conversationKey: ref?.conversationKey ?? (typeof g.context === 'object' ? g.context.conversationKey : '') ?? '',
        cardId: ref?.cardId ?? '',
        originalAt: typeof ref?.originalAt === 'string' ? ref.originalAt : '' },
    });
  }

  // 只保留 KEEP_KEYS 的字段，防止未来有人塞进写通道
  function cleanRecord(rec) {
    const out = {};
    for (const k of KEEP_KEYS) if (k in rec) out[k] = rec[k];
    return Object.freeze(out);
  }

  return {
    /** 入站：perceive 的产物入流。返回落盘后的记录（含 attn）。disabled 时整条不收。 */
    ingest(perceived, ctx = {}) {
      if (!cfg.enabled) return null;
      const ts = Number.isFinite(Number(perceived?.ts)) ? Number(perceived.ts) : now();
      const env = perceived?.envelope ?? {};
      // ⚠ perceive() 的 salience 在**顶层**，factors 里只有四个子因子。只传 perceived.factors
      // 会让 p.salience 永远是 0 → attention 的 base 因子恒 0（真实数据里抓到的：822 条
      // 的真实入站事件 p.salience 全部 0）。这里把它并回去。
      const factors = { ...(perceived?.factors ?? {}), salience: perceived?.salience };
      const record = buildRecord({
        envelope: env, e: perceived?.emotion, factors,
        dir: 'in', ref: env.ref ?? ctx.ref,
        text: env.text ?? '', ts, attnCtx: ctx,
      });
      const clean = cleanRecord(record);
      events.push(clean);
      append(clean);
      maybeRewrite();
      return clean;
    },

    /** 出站回流：她的回话/动作也是事件（入站与出站同一道流）。 */
    ingestOutbound({ surface, venue, who, text, decision, ts } = {}, ctx = {}) {
      if (!cfg.enabled) return null;
      const at = Number.isFinite(Number(ts)) ? Number(ts) : now();
      const record = buildRecord({
        envelope: { surface, venue, who, kind: 'signal', context: ctx },
        e: ctx?.emotion, factors: { salience: Number.isFinite(Number(decision?.salience)) ? Number(decision.salience) : 0 },
        dir: 'out', ref: ctx?.ref,
        text: typeof text === 'string' ? text : '', ts: at, attnCtx: ctx,
      });
      const clean = cleanRecord({ ...record, ref: { ...record.ref, decision: typeof decision === 'string' ? decision.slice(0, 80) : '' } });
      events.push(clean);
      append(clean);
      maybeRewrite();
      return clean;
    },

    /** seed 导入：从记忆卡单向导入重要记忆当种子（不回写记忆卡，cardId 幂等去重）。 */
    seed({ records } = {}) {
      if (!cfg.enabled || !Array.isArray(records)) return { added: 0, skipped: 0 };
      const existing = new Set(events.filter((ev) => ev.dir === 'seed').map((ev) => ev.ref?.cardId).filter(Boolean));
      const candidates = records
        .filter((r) => r && typeof r === 'object' && (r.pinned === true || r.anchor === true || Number(r.importance) >= 60))
        .sort((a, b) => Number(b.importance || 0) - Number(a.importance || 0))
        .slice(0, cfg.seedMax);
      let added = 0, skipped = 0;
      for (const r of candidates) {
        const id = String(r.id ?? '');
        if (!id || existing.has(id)) { skipped += 1; continue; }
        // 骨架 §2.5：ts = 导入时刻（「此刻被她回想起来」），createdAt 留 ref.originalAt 元数据。
        // 用 createdAt 当 ts 会让三个月前的记忆在 3 天窗口下被立刻逐出，导入等于白导。
        const ts = now();
        const env = { surface: r.platform ?? 'qq', venue: r.private ? 'private' : 'semi-public',
          who: r.conversationKey ?? '', kind: 'event', relation: r.personTier ?? null,
          text: `${r.title ?? ''} ${r.text ?? ''}`.trim() };
        const rec = buildRecord({
          envelope: env,
          e: { Vpos: r.eValencePos, Vneg: r.eValenceNeg, A: r.eArousal, I: r.eIntensity,
            R: r.eRelevance, C: r.eControl, label: r.eLabel, source: 'seed' },
          factors: { salience: clamp01(Number(r.importance) / 100 || 0) },
          dir: 'seed', ref: { cardId: id, conversationKey: r.conversationKey ?? '',
            originalAt: typeof r.createdAt === 'string' ? r.createdAt : '' },
          text: env.text, ts, attnCtx: {},
        });
        const clean = cleanRecord(rec);
        events.push(clean);
        existing.add(id);
        append(clean);
        added += 1;
      }
      if (added) maybeRewrite();
      return { added, skipped };
    },

    /** 读窗口内事件（只读快照，整条 freeze）。 */
    recent({ surface, venue, conversationKey, limit = 20, withinMs } = {}) {
      const t = now();
      const maxWithin = Number.isFinite(Number(withinMs)) && Number(withinMs) > 0 ? Number(withinMs) : Infinity;
      const out = [];
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const ev = events[i];
        if (t - Number(ev.ts || 0) > cfg.maxAgeMs) continue;
        if (Number.isFinite(maxWithin) && t - Number(ev.ts || 0) > maxWithin) continue;
        if (surface && ev.surface !== surface) continue;
        if (venue && ev.venue !== venue) continue;
        if (conversationKey && ev.ref?.conversationKey !== conversationKey) continue;
        out.push(ev);
        if (out.length >= Math.max(1, Math.round(limit))) break;
      }
      return Object.freeze(out);
    },

    /** 统计：条数/时间跨度/丢弃数/场地分布——汇总脚本与门禁用。 */
    stats() {
      const t = now();
      const inWindow = events.filter((ev) => t - Number(ev.ts || 0) <= cfg.maxAgeMs);
      const byVenue = {};
      const byDir = {};
      let dropped = 0;
      for (const ev of inWindow) {
        byVenue[ev.venue] = (byVenue[ev.venue] ?? 0) + 1;
        byDir[ev.dir] = (byDir[ev.dir] ?? 0) + 1;
        if (ev.textDropped) dropped += 1;
      }
      const times = inWindow.map((ev) => Number(ev.ts)).filter(Number.isFinite);
      return Object.freeze({
        version: BRAINLINE_VERSION, enabled: cfg.enabled, file,
        total: events.length, inWindow: inWindow.length,
        spanMs: times.length ? Math.max(...times) - Math.min(...times) : 0,
        dropped, byVenue: Object.freeze(byVenue), byDir: Object.freeze(byDir),
      });
    },

    /** 逐出：超 maxAgeMs 或超 maxEvents 的老事件裁掉。ingest 内部自动调，也可手动。 */
    prune(nowMs) {
      const kept = pruneList(nowMs);
      const removed = events.length - kept.length;
      events = kept;
      if (removed > 0) rewrite(kept);
      return removed;
    },

    /** gist 批量原地回写：{id: gistText}。只改 gist 字段，不滚动历史、不改 ts/e/p/attn。
     *  供异步概括后台用（骨架 §2.4）。返回实际改写条数。 */
    setGists(map = {}) {
      if (!map || typeof map !== 'object') return 0;
      let changed = 0;
      events = events.map((ev) => {
        if (!Object.prototype.hasOwnProperty.call(map, ev.id)) return ev;
        const gist = String(map[ev.id] ?? '').slice(0, 1200);
        if (gist === (ev.gist ?? '')) return ev;
        changed += 1;
        return Object.freeze({ ...ev, gist });
      });
      if (changed) writeAll(events);
      return changed;
    },

    /** 只读配置快照（供测试/诊断；冻结）。 */
    config: () => cfg,
  };
}

// ── 工具 ────────────────────────────────────────────────────────────────────
function dirnameOf(file) {
  const i = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  return i > 0 ? file.slice(0, i) : '.';
}

function load(file, log) {
  if (!file || !fs.existsSync(file)) return [];
  try {
    const text = fs.readFileSync(file, 'utf8');
    const out = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row && typeof row === 'object' && Number.isFinite(Number(row.ts))) out.push(Object.freeze(row));
      } catch { /* 坏行跳过，不让整份文件失效 */ }
    }
    return out;
  } catch (err) {
    log('[brainline] 读盘失败（当作空账本）：', err?.message ?? err);
    return [];
  }
}

function normalizeE(e) {
  const v = e ?? {};
  const num = (x) => clamp01(x);
  // V 有符号（Vpos−Vneg ∈ [−1,1]），不能 clamp01——否则负效价全抹成 0，mood 共振失真。
  const numSigned = (x) => (Number.isFinite(Number(x)) ? Math.min(1, Math.max(-1, Number(x))) : 0);
  const Vpos = num(v.Vpos ?? v.eValencePos ?? 0);
  const Vneg = num(v.Vneg ?? v.eValenceNeg ?? 0);
  return Object.freeze({
    V: numSigned(v.V ?? (Vpos - Vneg)),
    Vpos,
    Vneg,
    A: num(v.A ?? v.eArousal ?? 0),
    I: num(v.I ?? v.eIntensity ?? 0),
    R: num(v.R ?? v.eRelevance ?? 0),
    C: num(v.C ?? v.eControl ?? 1),
    label: typeof v.label === 'string' && v.label ? v.label : (v.eLabel || '中性'),
    source: typeof v.source === 'string' && v.source ? v.source : 'rule',
  });
}
