// [localpatch:brainline-wire] Phase 2 后半：把脑线（感时记忆）接到宿主真实事件流上。
//
// 分工（同 core-service-host.js 的规矩）：
//   · src/perceive.js、src/brainline.js 是纯能力，**不解析路径、不读配置**；
//   · 本模块是宿主适配器：解析当前角色的记忆目录、读配置、把记忆卡的新增记录翻译成
//     脑线事件，再交给 brainline.ingest()。
//
// 接在哪：memory-card 的 onIngested 钩子（事件入库时回调），**不碰 src/bridge.js 主链**。
//   这个钩子曾被拍板退役，但那是作为 **core shadow 观测点**退役的——shadow 要的是
//   「她真的醒来要说话时算一遍」，而脑线要的是**全部事件的账本**（Python v18 §26 的
//   感时记忆流），事件入库正是正确的节拍。两者不冲突，是同一个钩子的两种用途。
//
// 第一版只做「真实事件流上跑起来 + 落盘 + 可查」，**不注入 prompt**。
//   brainline 默认 enabled:false（整条不收），配置打开后才落盘。
//
// 三条硬边界：
//   ① 零行为影响：只在 enabled:true 时写 brainline.jsonl，绝不参与「要不要醒/发什么」；
//   ② 失败即静默：脑线挂了不能把记忆卡整理带崩（外层 try/catch + 只 log 一次）；
//   ③ 不双头写：本模块只写 brainline.jsonl（和 seed 导入），绝不写 memory-card.json。

import fs from 'node:fs';
import path from 'node:path';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { perceive } from '../../../src/perceive.js?rev=20261224-v51-correction-note-retry';
import { createBrainline, DEFAULT_BRAINLINE_CONFIG } from '../../../src/brainline.js?rev=20261224-v51-correction-note-retry';
import { collectGistQueue, createHttpModelCaller, refineGists } from '../../../src/gist.js?rev=20261224-v51-correction-note-retry';

export const BRAINLINE_HOST_VERSION = 1;

/** 脑线配置默认值：enabled:false —— 未拍板点火前整条不收（同 §10 灰度纪律）。 */
export const DEFAULT_BRAINLINE_HOST_CONFIG = Object.freeze({
  enabled: false,
  seedOnStart: true,
});

const SURFACE_MAP = { qq: 'qq', bili: 'bili', pet: 'pet', coopanion: 'pet' };

/** 记忆卡的 platform → 契约 surface；未知的走 ext: 前缀（CORE_SURFACES 允许 ext:xxx）。 */
function toSurface(platform) {
  const p = String(platform ?? '').trim().toLowerCase();
  return SURFACE_MAP[p] ?? (p ? `ext:${p}` : 'ext:unknown');
}

/** 记忆卡记录 → 脑线入站 envelope（不猜：缺字段就留空，交给 perceive/brainline 收敛）。 */
function toRaw(rec) {
  const privateFlag = rec.private === true || String(rec.conversationKey ?? '').startsWith('private:');
  const t = Number(rec.messageTs);
  const createdAt = Date.parse(String(rec.createdAt ?? ''));
  return {
    surface: toSurface(rec.platform),
    kind: 'message',
    venue: privateFlag ? 'private' : 'semi-public',
    who: String(rec.speaker ?? rec.conversationKey ?? ''),
    relation: Number.isInteger(rec.personTier) ? rec.personTier : null,
    text: String(rec.text ?? rec.title ?? ''),
    ts: Number.isFinite(t) && t > 0 ? t : (Number.isFinite(createdAt) && createdAt > 0 ? createdAt : undefined),
    context: { conversationKey: String(rec.conversationKey ?? '') },
  };
}

/**
 * @param {object} opts
 * @param {Function} [opts.log]     宿主 pluginLog
 * @param {Function} [opts.config]  () => brainline 配置（每次现读，切角色/改设置即时生效）
 * @param {Function} [opts.paths]   () => activeMemoryPaths()
 * @param {Function} [opts.now]
 * @param {Function} [opts.gistConfig] () => memoryCard.gist（独立开关，默认关）
 * @param {Function} [opts.callModel]  测试注入；生产不传则按 endpoint 创建 HTTP caller
 * @param {Function} [opts.gistNow]    后台概括的运行时钟（不代替事件的 now）
 */
export function createBrainlineHost({
  log = () => {},
  config = () => DEFAULT_BRAINLINE_HOST_CONFIG,
  gistConfig = () => ({}),
  paths = activeMemoryPaths,
  now = Date.now,
  gistNow = Date.now,
  callModel,
  // [localpatch:v19-alignment] §9 注意门控的七因子需要「历史/心境」侧数据，脑线自己拿不到：
  //   moodContext() → { Vcp, Vcn }（当前心境双效价，§9 affect 因子）
  //   likingContext(who) → 该对象的好感净值 net（§9 liking 因子）
  //   primingTexts() → 最近检索过的记忆文本（§9 priming 因子）
  // 都是可选注入；不传时 attention 走各自的降级路径（不会崩，只是少两个因子）。
  moodContext = null,
  likingContext = null,
  primingTexts = null,
  relationContext = null,
} = {}) {
  let instance = null;
  let currentFile = '';
  let currentEnabled = null;
  let failed = false;
  let seeded = false;
  let gistRunning = null;
  let httpCaller = null;
  let httpCallerKey = '';
  let gistLastRunAt = null;
  const gistState = { scanned: 0, queued: 0, refined: 0, failed: 0, written: 0, lastError: null };

  function readGistCfg() {
    try {
      const raw = gistConfig();
      return raw && typeof raw === 'object' ? raw : {};
    } catch { return {}; }
  }

  function readCfg() {
    let raw = null;
    try { raw = config(); } catch { raw = null; }
    const c = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: c.enabled === true,
      seedOnStart: c.seedOnStart !== false,
      // 其余参数透传给 brainline（它自己收敛/兜底）
      ...c,
    };
  }

  /** 当前角色的脑线文件；没有角色系统时退回 STATE 目录（brainline 自己不解析路径）。 */
  function resolveFile() {
    const p = paths();
    const dir = p?.dir ?? '';
    return dir ? path.join(dir, 'brainline.jsonl') : '';
  }

  /**
   * 懒建 + 切角色重载：文件路径变了就换实例（不同角色不共用一个账本）。
   * **enabled 变了也要重建**——brainline 实例在构造时就把 config 收下了，复用旧实例会出现
   * 「设置里打开了、observe 的闸门也过了，但 ingest 仍按构造时的 enabled:false 返回 null」
   * 的静默失效（例如先打开设置页记忆标签、stats() 顺手建了实例，之后才把配置打开）。
   */
  function ensure() {
    const file = resolveFile();
    if (!file) return null;
    const cfg = readCfg();
    if (instance && currentFile === file && currentEnabled === cfg.enabled) return instance;
    instance = createBrainline({ file, log, now, config: cfg });
    currentFile = file;
    currentEnabled = cfg.enabled;
    seeded = false;
    return instance;
  }

  /** 一次性 seed：从记忆卡重要记录单向导入当种子（cardId 幂等，brainline 内部去重）。 */
  function seedIfNeeded(cardRecords) {
    const cfg = readCfg();
    if (!cfg.enabled || cfg.seedOnStart === false || seeded) return 0;
    const bl = ensure();
    if (!bl) return 0;
    const records = correctionState.currentMemoryRecords(cardRecords);
    // 只导「值得记一辈子的」：置顶 / 锚点 / 高重要度。全量导入等于把全量库搬进脑线。
    const picked = records.filter((r) => r?.pinned === true || r?.anchor === true || Number(r?.importance ?? 0) >= 60);
    if (!picked.length) { seeded = true; return 0; }
    let added = 0;
    try {
      const res = bl.seed({ records: picked });
      added = Number(res?.added ?? 0);
      if (added) log(`[brainline] seed 导入 ${added} 条重要记忆（共候选 ${picked.length} 条）`);
    } catch (error) {
      log('[brainline] seed 导入失败（已忽略）：', String(error?.message ?? error).slice(0, 160));
    }
    seeded = true;
    return added;
  }

  /** inbox 行（桥接写的 JSON）→ 脑线入站 envelope；与 toRaw 同一套映射，只是字段名不同。 */
  function toRawFromInbox(item) {
    const platform = String(item?.platform ?? '').trim().toLowerCase();
    const convKey = String(item?.conversationKey ?? '');
    const privateFlag = item?.private === true || convKey.startsWith('private:');
    const t = Number(item?.messageTs);
    const at = Date.parse(String(item?.at ?? ''));
    return {
      surface: toSurface(platform),
      kind: 'message',
      venue: privateFlag ? 'private' : 'semi-public',
      who: String(item?.sender ?? convKey ?? ''),
      relation: null,
      text: String(item?.text ?? ''),
      ts: Number.isFinite(t) && t > 0 ? t : (Number.isFinite(at) && at > 0 ? at : undefined),
      context: { conversationKey: convKey },
    };
  }

  /**
   * [localpatch:preperceive] §13「感知在记忆写入之前」的前置感知（Option A）：
   * 在 ingest **之前**给一条 inbox 行算 salience（0~1），交给记忆卡的选择性编码闸门。
   *
   * 为什么在这里而不是桥接：salience 要「当前脑线流 + 心境」当上下文，这些只有本进程有；
   * 桥接写 inbox 时脑线还没到（它是**摄取之后**才 observe 的）。所以按「摄取的入口」算，
   * 用上一条留下的流当历史（第一条消息流为空 → novelty=1，符合 §13 的代价）。
   *
   * @returns {number|null} 算不出（脑线关着 / 空文本 / 异常）一律 null → 闸门 fail-open。
   */
  function salienceOf(item) {
    try {
      const cfg = readCfg();
      if (!cfg.enabled) return null;             // 脑线关着：零开销，也就等于不筛
      const raw = toRawFromInbox(item);
      if (!raw.text.trim()) return null;
      const bl = ensure();
      if (!bl) return null;
      const recent = bl.recent({ limit: 40 }) ?? [];
      const recentTexts = recent.map((ev) => String(ev?.text ?? '')).filter(Boolean);
      const lastRetrieved = recent.map((ev) => ev?.e).filter(Boolean);
      let mood = null;
      try { mood = typeof moodContext === 'function' ? (moodContext() ?? null) : null; } catch { mood = null; }
      const perceived = perceive(raw, {
        // 心境只给双效价；I/R 用中性值——前置感知要的是「显著度」，不该被情绪强度放大到失真。
        emotion: { Vpos: Number(mood?.Vcp) || 0, Vneg: Number(mood?.Vcn) || 0, I: 0.5, R: 0.5 },
        history: { recentTexts, lastRetrieved },
        config: cfg,
        now,
      });
      const s = Number(perceived?.salience);
      return Number.isFinite(s) ? s : null;
    } catch (error) {
      log('[brainline] 前置感知失败（已忽略，本条不筛）：', String(error?.message ?? error).slice(0, 160));
      return null;
    }
  }

  /**
   * [localpatch:encode-modulation] 边④「身份 + 好感」前置注入：
   * 在 ingest 之前给一条 inbox 行算 relationTier(0~4) + likingNet(-1~1)，
   * 交给记忆卡的三维编码调制（R↑亲近 / A↑威胁）。与 salienceOf 同模式、fail-open。
   */
  function personOf(item) {
    try {
      const raw = toRawFromInbox(item);
      const who = String(raw?.who ?? '').trim();
      if (!who || !String(raw?.text ?? '').trim()) return null;
      // [localpatch:owner-tier] 主人恒 4：isOwner 直接满档，不查落盘 personTier（points 可能 < 4）。
      // 之前只在 relationContext 里字面 'owner' 分支兜底，但 who 传的是 sender 名字 → 死代码，
      // 主人的消息实际走落盘 points 分档，「恒 4」没生效。
      const relationTier = item?.isOwner === true
        ? 4
        : (typeof relationContext === 'function' ? relationContext(who) : null);
      const likingNet = typeof likingContext === 'function' ? likingContext(who) : null;
      return { relationTier, likingNet };
    } catch (error) {
      log('[brainline] 身份/好感注入失败（已忽略）：', String(error?.message ?? error).slice(0, 160));
      return null;
    }
  }

  /**
   * onIngested 钩子：记忆卡刚摄取进来的新记录 → 脑线事件。
   * 绝不影响记忆卡整理流程（外层已 try/catch，这里再兜一层）。
   */
  function observe(records) {
    if (failed) return 0;
    const cfg = readCfg();
    if (!cfg.enabled) return 0;
    const list = Array.isArray(records) ? records : [];
    if (!list.length) return 0;
    // [localpatch:v19-alignment] 七因子所需的上下文（取一次，整批共用）；任何一项取失败都只是少因子。
    let mood = null;
    try { mood = typeof moodContext === 'function' ? (moodContext() ?? null) : null; } catch { mood = null; }
    let priming = [];
    try {
      const got = typeof primingTexts === 'function' ? primingTexts() : null;
      priming = Array.isArray(got) ? got.filter((t) => typeof t === 'string' && t.trim()).slice(0, 12) : [];
    } catch { priming = []; }
    let ingested = 0;
    try {
      const bl = ensure();
      if (!bl) return 0;
      // 历史给 perceive 算新异度/意外度：脑线最近的文本 + 最近的情绪。
      // 检索回路（recall）还没接通，用「最近事件」当近似——它比空集诚实。
      const recent = bl.recent({ limit: 40 }) ?? [];
      const recentTexts = recent.map((ev) => String(ev?.text ?? '')).filter(Boolean);
      const lastRetrieved = recent.map((ev) => ev?.e).filter(Boolean);
      for (const rec of list) {
        try {
          const raw = toRaw(rec);
          if (!raw.text.trim()) continue;
          const perceived = perceive(raw, {
            emotion: rec,            // 记忆卡字段名与 normalizeEmotion 的长名一致
            history: { recentTexts, lastRetrieved },
            config: cfg,
            now,
          });
          // §9 七因子的三个外部输入：心境（affect）、好感（liking）、启动（priming）。
          let likingNet = null;
          try {
            likingNet = typeof likingContext === 'function' ? likingContext(raw.who) : null;
          } catch { likingNet = null; }
          const saved = bl.ingest(perceived, {
            conversationKey: raw.context.conversationKey,
            venue: raw.venue,
            surface: raw.surface,
            mood,
            likingNet,
            primingTexts: priming,
          });
          if (saved) ingested += 1;
        } catch (error) {
          log('[brainline] 单条入流失败（已跳过）：', String(error?.message ?? error).slice(0, 160));
        }
      }
    } catch (error) {
      failed = true; // 只报一次，别刷屏
      log('[brainline] 脑线入流失败（已停用本次会话的接线）：', String(error?.message ?? error).slice(0, 160));
    }
    return ingested;
  }

  /**
   * gist 后台批处理：只补 gist，不改原文/情绪/注意力，不参与任何行为决定。
   * 重入直接返回当前 Promise，避免模型慢时多个 tick 把同一批事件重复送出去。
   * 回调只在所有异步工作完成后回写，避免旧的、较慢请求覆盖新配置/新角色。
   */
  function runGists() {
    if (gistRunning) return gistRunning;
    gistRunning = (async () => {
      const empty = Object.freeze({ ok: false, enabled: false, running: false, queued: 0, refined: 0, failed: 0, written: 0 });
      if (failed || !readCfg().enabled) return empty;
      const gcfg = readGistCfg();
      if (gcfg.enabled !== true) return empty;
      const bl = ensure();
      if (!bl) return empty;
      const events = bl.recent({ limit: 1000 }) ?? [];
      gistState.scanned = events.length;
      const queue = collectGistQueue(events, gcfg);
      gistState.queued = queue.length;
      if (!queue.length) return Object.freeze({ ok: true, enabled: true, running: false, queued: 0, refined: 0, failed: 0, written: 0 });
      let caller = callModel;
      if (typeof caller !== 'function') {
        const key = JSON.stringify([gcfg.endpoint, gcfg.model, gcfg.timeoutMs]);
        if (!httpCaller || key !== httpCallerKey) {
          httpCaller = createHttpModelCaller(gcfg);
          httpCallerKey = key;
        }
        caller = httpCaller;
      }
      const result = await refineGists(queue, {
        config: gcfg,
        callModel: caller,
        now: gistNow,
        contextFor: (item) => {
          const neighbors = events
            .filter((ev) => ev.id !== item.id && Number(ev.ts) <= Number(item.ts))
            .sort((a, b) => Number(b.ts) - Number(a.ts))
            .slice(0, 3)
            .map((ev) => String(ev.gist || ev.text || '').slice(0, 240))
            .filter(Boolean);
          return { neighbors, situation: `${item.surface || 'unknown'} / ${item.venue || 'unknown'}` };
        },
      });
      // 配置/角色可能已在 await 期间切换；只有仍指向同一账本时才允许回写。
      const written = ensure() === bl ? bl.setGists(result.gists) : 0;
      gistState.refined += result.refined;
      gistState.failed += result.failed;
      gistState.written += written;
      gistState.lastError = null;
      gistLastRunAt = gistNow();
      if (written) log(`[brainline] gist 后台补写 ${written} 条（失败 ${result.failed}）`);
      const { gists, ...counts } = result;
      return Object.freeze({ ok: true, enabled: true, running: false, queued: queue.length, ...counts, written });
    })().catch((error) => {
      gistState.lastError = String(error?.message ?? error).slice(0, 160);
      log('[brainline] gist 后台失败（保留原文，下轮可重试）：', gistState.lastError);
      return Object.freeze({ ok: false, enabled: true, running: false, queued: 0, refined: 0, failed: 0, written: 0, error: gistState.lastError });
    }).finally(() => { gistRunning = null; });
    return gistRunning;
  }

  return Object.freeze({
    version: BRAINLINE_HOST_VERSION,
    /** 记忆卡 onIngested 钩子，返回入流条数。 */
    observe,
    /** [localpatch:preperceive] §13 前置感知：ingest 之前给 inbox 行算 salience（0~1 / null）。 */
    salienceOf,
    /** [localpatch:encode-modulation] 边④ 前置注入：ingest 之前算 relationTier + likingNet。 */
    personOf,
    /** 首次接线时把重要记忆导成种子；宿主启动调一次即可（幂等）。 */
    seed: seedIfNeeded,
    /** 只读状态：给设置页/诊断用。 */
    stats() {
      const gist = () => Object.freeze({
        enabled: readGistCfg().enabled === true,
        running: Boolean(gistRunning), lastRunAt: gistLastRunAt, ...gistState,
      });
      try {
        const bl = ensure();
        if (!bl) return Object.freeze({ version: BRAINLINE_HOST_VERSION, enabled: readCfg().enabled, file: '', stats: null, gist: gist() });
        return Object.freeze({ version: BRAINLINE_HOST_VERSION, enabled: readCfg().enabled, file: currentFile, stats: bl.stats(), gist: gist() });
      } catch (error) {
        return Object.freeze({ version: BRAINLINE_HOST_VERSION, enabled: false, file: '', error: String(error?.message ?? error).slice(0, 160), gist: gist() });
      }
    },
    /** 手动/定时触发一批 gist；默认关时不读事件、不建文件、不发模型请求。 */
    runGists,
    /** 当前脑线文件路径（诊断用，可能是空串=还没有角色）。 */
    file: () => resolveFile(),
  });
}


export { DEFAULT_BRAINLINE_CONFIG };
import { correctionState } from '../../../core/index.js?rev=20261224-v51-correction-note-retry';
