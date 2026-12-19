// [localpatch:core-runtime] 宿主无关运行时（Layer 1.5）—— 把「核心怎么跑起来」从插件壳里抽出来。
//
// 为什么需要这一层（用户 2026-12-01 定）：
//   CoreEcho 的目标形态是**桌面全局助手**，插件只是**临时宿主**。可在那之前，「跑一轮维护」
//   这件事是长在 plugins/coreecho/lib/memory-card.js 里的：它读 readUnified()、读角色目录、
//   写 backupFile()、清 promptCache —— 全是 DSH 插件才知道的东西。于是核心再纯，也搬不走。
//
//   这一层只做组合：**数据放哪（paths）+ 按什么顺序调 core（tick）+ 对外给一张只读脸（decide/status）**。
//   进程/平台/UI 一概不管，所以它可以被三种宿主同时用：
//     · DSH 插件壳（现在）——插件保留 schedule/通知/设置页，维护与决策委托给 runtime；
//     · 桌面托盘/主程序（目标）——直接 createCoreRuntime + startTick()；
//     · 测试/CLI（scripts/test-core-runtime.mjs）——临时目录里跑一轮，证明脱离宿主也能活。
//
// 三条刚性（不可放宽，放宽这层就退化回插件）：
//   1. **只 import core 门面与 src 契约**：不 import src/bridge.js、不 import plugins/**。
//      （test-core-runtime.mjs 用静态扫描钉住这条，不靠人记。）
//   2. **唯一写者**：只有 tick()（及显式 ingest / pin 等动作）写盘；decide/snapshot/render 只读。
//      契约面（service）照旧不含任何写通道。
//   3. **IO 依赖注入**：now / log / readInboxLines / readBiliEntries / refineEmotion 全部可替换，
//      默认值不读环境变量、不联网。桌面宿主与测试用同一份代码，差别只在注入。

import fs from 'node:fs';
import path from 'node:path';

import {
  createMemoryEngine,
  memoryCard,
} from '../core/index.js?rev=20261206-v14';
import { createCoreService } from '../src/core-contract.js?rev=20261206-v14';
// [localpatch:mood-single-writer] 心境邮箱：回合侧（bridge）写、维护侧（这里）取走落盘。
// 放在 src/ 是因为两侧都得能用，而 runtime 的依赖方向是 runtime → src → core，不会反向。
import { noteAffect, takeAffect } from '../src/affect-mailbox.js?rev=20261206-v14';
import { resolveRuntimePaths } from './paths.js';

export const RUNTIME_VERSION = 1;

/** 一次 tick 最多读多少字节收件箱——防止第一天把半年积压的 JSONL 全塞进内存。 */
export const DEFAULT_INBOX_MAX_BYTES = 4 * 1024 * 1024;

/**
 * 三种路径来源，优先级：paths（整份运行时路径表）> memoryPaths（只有记忆卡那一张表）> dataDir。
 *
 * 为什么留 memoryPaths 这个口子：**插件宿主的记忆目录会随角色切换而变**（characters/<id>/memory），
 * 桌面宿主的却是固定目录。让宿主把它已经算好的那张表直接交进来，运行时就不必知道
 * 「角色」这个概念——这正是这层要守的边界：核心不认角色，角色是宿主的事。
 */
function assemblePaths({ dataDir, injectedPaths, memoryPaths }) {
  if (injectedPaths && typeof injectedPaths === 'object') {
    const dir = injectedPaths.memory && injectedPaths.memory.dir;
    if (!dir) throw new TypeError('createCoreRuntime: paths.memory.dir 缺失（请用 resolveRuntimePaths() 的结果或带 dir 的路径表）');
    return injectedPaths;
  }
  const memoryDirRaw = memoryPaths && typeof memoryPaths === 'object' ? String(memoryPaths.dir ?? '').trim() : '';
  if (!String(dataDir ?? '').trim() && !memoryDirRaw) {
    throw new TypeError('createCoreRuntime: 需要 dataDir、paths 或 memoryPaths 之一');
  }
  // 只有记忆表时：root 取它的上一级（<root>/memory → <root>），state 等挂在同一层。
  const rootDir = String(dataDir ?? '').trim() || path.dirname(memoryDirRaw);
  const base = resolveRuntimePaths(rootDir);
  return memoryDirRaw ? { ...base, memoryDir: memoryDirRaw, memory: memoryPaths } : base;
}

/**
 * 建一个运行时。
 *
 * @param {object} opts
 * @param {string} [opts.dataDir]        数据根目录（桌面宿主用这个；与 paths/memoryPaths 三选一）
 * @param {object} [opts.paths]          resolveRuntimePaths() 的整份结果（宿主自己管路径时用）
 * @param {object} [opts.memoryPaths]    只有记忆卡路径表（core 的 resolveMemoryCardPaths 结果；插件宿主随角色切换）
 * @param {object} [opts.config]         { memoryCard?: {}, core?: {}, ... } 合体配置（与 plugins 的 readUnified().config 同形）
 * @param {() => number} [opts.now]
 * @param {(msg: string) => void} [opts.log]
 * @param {boolean} [opts.refineEmotion] 跑不跑「情绪重判」步（要模型；桌面宿主可传 false）
 * @param {object} [opts.runtimeSharing] 运行时共享策略（私聊读群记忆的白/黑名单——宿主策略，核心不自己读）
 * @param {() => (string[]|Promise<string[]>)} [opts.readInboxLines]    默认读 paths.memory.inbox（原始 JSONL 行）
 * @param {() => (object[]|Promise<object[]>)} [opts.readBiliEntries]   默认 []
 * @param {() => (object|null)} [opts.readMood]  读当前心境 V_cur（{V,Vcp,Vcn}）；默认 null = 不参与。
 *   给了才会算「回想再激活」（设计稿 v24 回想闭环第④步）：decide 时把它塞进 envelope.context.mood。
 *   [localpatch:mood-single-writer] 它只是**先验**：卡里有 `moodValence` 时以卡为准（见 currentValence）。
 */
export function createCoreRuntime({
  dataDir = '',
  paths: injectedPaths = null,
  memoryPaths = null,
  config = {},
  now = Date.now,
  log = () => {},
  refineEmotion = true,
  runtimeSharing = {},
  readInboxLines = null,
  readBiliEntries = null,
  readMood = null,
  inboxMaxBytes = DEFAULT_INBOX_MAX_BYTES,
} = {}) {
  const paths = assemblePaths({ dataDir, injectedPaths, memoryPaths });
  const at = () => (typeof now === 'function' ? Number(now()) || Date.now() : Number(now) || Date.now());
  const memoryConfig = () => config.memoryCard ?? {};
  const terminalConfig = () => config.core ?? {};

  const engine = createMemoryEngine({
    paths: paths.memory,
    config: memoryConfig(),
    now: at,
    log,
  });

  /** 只读快照形状 = queryCore 认得的 {records, schemas}（不认识整张卡）。 */
  function readCardSnapshot() {
    const card = memoryCard.loadMemoryCard(paths.memory);
    if (!card) return { records: [], schemas: [] };
    const normalized = memoryCard.normalizeCard(card);
    return { records: normalized.records, schemas: normalized.schemas ?? [] };
  }

  const service = createCoreService({
    readCard: readCardSnapshot,
    readConfig: terminalConfig,
    log,
  });

  /**
   * [localpatch:mood-single-writer] 当前心境 V_cur 的唯一读取入口。
   *
   * 优先级：卡里的 `moodValence`（回想闭环一直在维护的那份）> 宿主注入的 readMood 先验。
   * 为什么要卡优先：mood.json 是「这几天有连续的脾气」的七档拟人状态，会被 decayMood
   * 每 6 小时 −15、跨日 ×0.3 抹平；实测 2026-12-01 那份已经 18 天没动、强度归 0。
   * 拿它当 V_cur = 情绪滤镜 / 闯入 / 再激活三条链一起恒为中性。
   */
  function currentValence() {
    let fromCard = null;
    try { fromCard = engine.valence(); } catch { fromCard = null; }
    if (fromCard) return { V: fromCard.V, Vcp: fromCard.Vcp, Vcn: fromCard.Vcn };
    if (typeof readMood === 'function') {
      try { return readMood() ?? null; } catch { return null; }
    }
    return null;
  }

  /**
   * 收件箱行（**原始 JSONL 字符串**，不是解析后的对象）。
   * 为什么返回字符串：core 的 ingestInboxLines 自己 JSON.parse 每一行、并跳过坏行——
   * 我们这层再转一次对象，等于把「坏行」提前变成异常（2026-12-01 踩过：喂对象进去，
   * 每行都 JSON.parse 失败，于是收件箱明明有内容，卡里一条不剩）。
   */
  async function collectInboxLines() {
    if (typeof readInboxLines === 'function') return (await readInboxLines()) ?? [];
    return readJsonLines(paths.memory.inbox, inboxMaxBytes);
  }

  async function collectBiliEntries() {
    if (typeof readBiliEntries === 'function') return (await readBiliEntries()) ?? [];
    return [];
  }

  let ticking = false;
  let timer = null;

  const runtime = {
    version: RUNTIME_VERSION,
    paths,
    engine,
    service,

    /** 只读：当前卡（深冻结副本；没有卡时返回 null）。 */
    snapshot() {
      const card = memoryCard.loadMemoryCard(paths.memory);
      return card ? engine.snapshot(card) : null;
    },

    /** 只读：卡片状态（字符数/比例/档位）。 */
    status() {
      const card = memoryCard.loadMemoryCard(paths.memory);
      const cfg = memoryConfig();
      return {
        contract: service.terminal.status(),
        card: card ? memoryCard.memoryCardStatus(card, cfg, at()) : null,
      };
    },

    /** 决策：任何表面（QQ/B站/桌宠/桌面）都走这里，只读、无副作用。 */
    decide(envelope) {
      // [localpatch:emotion-reactivation] 宿主要求「回想会把心境拽一把」时，得先把当前心境递进去。
      // 读失败/没有心境就退回 null，终端照旧返回（reactivation 为 null），不抛错。
      const mood = currentValence();
      const env = envelope && typeof envelope === 'object' ? envelope : {};
      const out = mood
        ? (() => {
          const ctx = env.context && typeof env.context === 'object' && !Array.isArray(env.context) ? env.context : {};
          return service.terminal.decide({ ...env, context: { ...ctx, mood } });
        })()
        : service.terminal.decide(envelope);
      // [localpatch:mood-single-writer] 这一轮的余味进了进程内邮箱，等下一次 tick 落盘。
      // 注意这里**不写盘**：decide 是只读面，唯一写 card.moodValence 的是 maintainMemoryCard。
      noteAffect(paths.memory.dir, out?.reactivation ?? null);
      return out;
    },

    /** 只读：渲染一段注入块（platform 决定用哪份模板；不写盘）。 */
    renderBlock({ platform = 'qq', ...options } = {}) {
      const card = memoryCard.loadMemoryCard(paths.memory);
      if (!card) return '';
      return engine.renderBlock(card, { platform, ...options });
    },

    /** 写：收一条事件进收件箱（唯一入口，防止各表面自己拼 JSON 行）。 */
    ingest(event = {}) {
      return memoryCard.appendMemoryInboxEvent(paths.memory, event);
    },

    /**
     * 写：跑一轮维护。顺序与插件壳一致（都调 core 的同一批函数），但**不做**插件专属的事
     * （备份轮转、owner 通知、promptCache、shadow 审计行——那些留给宿主）。
     */
    async tick({ forceDecay = false, mood = null, reviewPages = [] } = {}) {
      if (ticking) return { ok: false, code: 'tick.busy', error: '维护正在跑', hint: '等上一轮结束再调' };
      ticking = true;
      try {
        const startedAt = at();
        // [localpatch:mood-single-writer] 取走邮箱里最新的那份 V_cur（decide 写的），交给维护落盘。
        // 取出即清：这是 only-once 交接；丢了最多「这一轮余味没记上」，不影响卡里那份真相。
        const pendingValence = takeAffect(paths.memory.dir);
        let result;
        try {
          result = memoryCard.maintainMemoryCard({
            paths: paths.memory,
            config: memoryConfig(),
            inboxLines: await collectInboxLines(),
            biliEntries: await collectBiliEntries(),
            // [localpatch:review-anchor-memory] 宿主读到的记忆锚点页：只把标题同步成普通记忆记录。
            reviewPages,
            now: startedAt,
            forceDecay,
            fullPaths: paths.memory,
            fullConfig: memoryConfig(),
            runtimeSharing,
            mood: mood ?? currentValence(),
            moodValence: pendingValence,
          });
        } catch (error) {
          // 主流程失败是真失败（数据目录不可写 / 卡坏了 / 收件箱读不了）——必须带 code 回去。
          return {
            ok: false,
            code: 'tick.maintain-failed',
            error: String(error?.message ?? error),
            hint: '检查数据目录是否可写、记忆卡 JSON 是否损坏（可先备份 memory/memory-card.json）',
          };
        }
        const card = result.card;

        // 下面三步都是 core 的纯函数；顺序不能换：重判 → 重巩固 → 好感重算（三个都改 W，后者吃前者）。
        // 它们的失败**不中断**：价值在权重微调，失败不该让「这一轮摄取」白跑（维护已经落过盘了）。
        // 但错误要带出去（errors），不许静默——AGENTS §1.7「失败可见」。
        const errors = {};
        let refined = 0;
        if (refineEmotion !== false && Array.isArray(result.judgeQueue) && result.judgeQueue.length) {
          try { refined = await memoryCard.refineEmotionWeights(card, result.judgeQueue, memoryConfig(), startedAt); }
          catch (error) { errors.refine = String(error?.message ?? error); }
        }
        let recon = 0;
        try { recon = memoryCard.reconsolidateFromHistory(card, memoryConfig(), startedAt); }
        catch (error) { errors.reconsolidate = String(error?.message ?? error); }
        let affect = 0;
        try { affect = memoryCard.refreshAffectWeights(paths.memory, card, memoryConfig(), startedAt); }
        catch (error) { errors.affect = String(error?.message ?? error); }
        const saved = Boolean(refined || recon || affect);
        if (saved) {
          try { memoryCard.saveMemoryCardOutputs(paths.memory, card, memoryConfig(), startedAt, runtimeSharing, mood); }
          catch (error) { errors.save = String(error?.message ?? error); }
        }
        return {
          ok: true,
          changed: result.changed || refined > 0 || recon > 0 || affect > 0,
          counts: { qq: result.qq, pet: result.pet, bili: result.bili },
          refined,
          reconsolidated: recon,
          affectUpdated: affect,
          errors,
          forgetting: result.forgetting,
          intrusion: result.intrusion,
          // [localpatch:mood-single-writer] 本轮落盘后的 V_cur（null = 从没写过，宿主该用先验）、
          // 以及本轮实际写进去的那份（没写就是 null，便于宿主区分「没交」与「交了没变」）。
          valence: result.valence ?? null,
          valenceWritten: pendingValence,
          status: memoryCard.memoryCardStatus(card, memoryConfig(), startedAt),
          saved,
          // 原始维护结果：宿主还要用它做插件专属的事（shadow 审计行、addedQq 计数、fullStatus）。
          // 只暴露给宿主，不进契约面（service 那边没有这个字段）。
          raw: result,
          card,
        };
      } finally {
        ticking = false;
      }
    },

    /** 自己带表：桌面宿主没有 DSH 的调度器，靠这个跑起床。返回 { stop }。 */
    startTick({ intervalMs = 60 * 1000, onResult = null } = {}) {
      if (timer) return { stop: () => stopTick() };
      timer = setInterval(() => {
        Promise.resolve(runtime.tick()).then((result) => {
          if (typeof onResult === 'function') {
            try { onResult(result); } catch (error) { log(`[core-runtime] onResult 抛错：${error?.message ?? error}`); }
          }
        }).catch((error) => log(`[core-runtime] tick 失败：${error?.message ?? error}`));
      }, Math.max(1000, Number(intervalMs) || 60 * 1000));
      if (typeof timer.unref === 'function') timer.unref();
      return { stop: () => stopTick() };
    },

    /** 收工：停表。数据目录里的东西一概不动（回滚 = 拷回目录）。 */
    close() {
      stopTick();
    },
  };

  function stopTick() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return Object.freeze(runtime);
}

/**
 * 读 JSONL 的尾巴（最多 maxBytes），返回**原始行**（不解析）。
 * 为什么只读尾巴：桌面助手可能关几周再开，收件箱能攒到几十 MB；整份读进来只会把内存打满，
 * 而维护只需要「最近这些事件」——更老的已经在上一轮维护里入过卡了。
 * 为什么不在这里解析：解析与容错归 core 的 ingestInboxLines（它按需丢掉坏行），这层只负责搬运。
 */
function readJsonLines(file, maxBytes) {
  let stat;
  try { stat = fs.statSync(file); } catch { return []; }
  const size = Math.max(0, Number(stat.size) || 0);
  if (!size) return [];
  const start = size > maxBytes ? size - maxBytes : 0;
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  const lines = text.split('\n');
  // 从中间截断时第一行多半是半截 JSON，丢掉它（不然 core 只会把它当坏行跳过一次）。
  if (start > 0 && lines.length) lines.shift();
  return lines.map((line) => line.trim()).filter(Boolean);
}