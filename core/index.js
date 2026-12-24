// 架构纪律（P7，2026-12-08 用户拍板）：core 不被插件捆绑——core+src 是一整套行为逻辑，
// 插件只是输入输出的点。判断/阈值/口径/状态机永远住 core：插件需要就加门面出口，
// 不许在插件里复算 core 的口径（diffStageDemotions 式复算是反例，待退役）。
// core/index.js —— 设计稿引擎的唯一对外门面（Stage A 版）
//
// [localpatch:core-extraction] 这一层的意义：把「设计文稿里写明的机制」和「其余（QQ/B站/语音/桌宠/宿主装配）」
// 隔开。判据两条都要满足（v2，用户 m00209/m00213 校正后）：
//   1. 设计文稿明文写了（能对到章节）；
//   2. 打开文件看不到 qq / bili / voice / 群 / 宿主 这类平台或工程概念。
// 由此 core/ 分三层：机制（顶层 19）、待定（顶层 2，[core-pending]）、工程支撑（support/ 6，文稿 0 命中）。
// 机制 19 = 原 16 + [localpatch:three-pillars] 的 recall-purpose / mind-model / stance（设计稿三支柱与价值立场）。
// 上一版的判据是「相对 import 闭包」——那测的是 surfcore 引擎的边界，不是 CoreEcho 的核心，已作废。
//
// Stage A 的口径 = **原样包一层，不改语义**：27 个模块全部以命名空间转发，宿主与插件的行为逐字不变。
// Stage B 收口时才按真实调用面收窄成扁平导出（届时同步更新 scripts/test-core-boundary.mjs 的快照）。
//
// 三条硬约束（写在这里，是因为它们是这层存在的理由）：
//   1. 全部依赖注入（paths / config / now / log），core 内部不读 process.env、不拼 ~/.dsh；
//   2. 跨层只走单实例 —— 模块级状态（memory-card 的 hitCooldownCache 等）被各 import 一份就会分裂；
//      所以所有 specifier 都带同一个 rev，见 scripts/test-core-boundary.mjs §6。
//   3. 不返回裸 record 数组给插件：插件拿 snapshot（冻结副本），写句柄只留在宿主。

const REV = '20261224-v51-correction-note-retry';

import * as memoryCard from './memory-card.js?rev=20261224-v51-correction-note-retry';
import * as correctionState from './correction-state.js?rev=20261224-v51-correction-note-retry';
import * as dayDigest from './day-digest.js?rev=20261224-v51-correction-note-retry';
import * as weightEffects from './weight-effects.js?rev=20261224-v51-correction-note-retry';
import * as forgettingCurve from './forgetting-curve.js?rev=20261224-v51-correction-note-retry';
import * as memoryConsolidation from './memory-consolidation.js?rev=20261224-v51-correction-note-retry';
import * as affect from './affect.js?rev=20261224-v51-correction-note-retry';
import * as moodValence from './mood-valence.js?rev=20261224-v51-correction-note-retry';
import * as liking from './liking.js?rev=20261224-v51-correction-note-retry';
import * as recallSampling from './recall-sampling.js?rev=20261224-v51-correction-note-retry';
import * as recallRerank from './recall-rerank.js?rev=20261224-v51-correction-note-retry';
import * as predictAffect from './predict-affect.js?rev=20261224-v51-correction-note-retry';
import * as vectorMemory from './vector-memory.js?rev=20261224-v51-correction-note-retry';
import * as spontaneity from './spontaneity.js?rev=20261224-v51-correction-note-retry';
import * as associativeNetwork from './associative-network.js?rev=20261224-v51-correction-note-retry';
import * as schema from './schema.js?rev=20261224-v51-correction-note-retry';
import * as metacognition from './metacognition.js?rev=20261224-v51-correction-note-retry';
import * as coreTerminal from './core-terminal.js?rev=20261224-v51-correction-note-retry';
import * as memoryRoute from './memory-route.js?rev=20261224-v51-correction-note-retry';
// [localpatch:three-pillars] 设计稿三支柱 + 立场（v50 §意志/情感/知识 + 价值立场）：
//   recall-purpose = 意志（recall_for 五目的）；mind-model = 三支柱咬合（cognize）；
//   stance = 价值立场（只调制读取，不改记忆事实）。
import * as recallPurpose from './recall-purpose.js?rev=20261224-v51-correction-note-retry';
import * as mindModel from './mind-model.js?rev=20261224-v51-correction-note-retry';
import * as stance from './stance.js?rev=20261224-v51-correction-note-retry';
// [localpatch:timeline] 设计稿 §14 时间链/因果链/预测（2026-12-03 补）：prev/next 时间链表 + caused_by 因果链 + predict 推演。
import * as timeline from './timeline.js?rev=20261224-v51-correction-note-retry';
// [localpatch:wake-rhythm] 设计稿 §12 唤醒节律（2026-12-06 补）：她该不该自己开口的门规。
// 从 src/attend-gate.js 上移——判据属于核心，QQ/B站/桌宠只是「喂上下文 + 执行拦」的载体。
import * as wakeRhythm from './wake-rhythm.js?rev=20261224-v51-correction-note-retry';
import * as safeText from './support/safe-text.js?rev=20261224-v51-correction-note-retry';
import * as venueGate from './support/venue-gate.js?rev=20261224-v51-correction-note-retry';
import * as inboxLock from './support/inbox-lock.js?rev=20261224-v51-correction-note-retry';
// [localpatch:memory-stage] 2026-12-07 记忆分层状态机：感时(staging)→长期(long)→归档，W 与时间线驱动升降。
import * as memoryStage from './memory-stage.js?rev=20261224-v51-correction-note-retry';
// [localpatch:memory-intent] 2026-12-08 记忆操作意图识别：意志反哺的触发端。
import * as memoryIntent from './memory-intent.js?rev=20261224-v51-correction-note-retry';
// [localpatch:skill-panel] 2026-12-08 技能板块：按场景+能力选技能注入（她把知识用起来的地方）。
import * as skillPanel from './skill-panel.js?rev=20261224-v51-correction-note-retry';
// [localpatch:persona-priority] 2026-12-08 撞车让路顺序（从旧人格卡「芯骨叶」接入）。
import * as personaPriority from './persona-priority.js?rev=20261224-v51-correction-note-retry';
// [localpatch:prompt-budget] 2026-12-08 注入预算分配：每块 weight/min/max，全局算账。
import * as promptBudget from './prompt-budget.js?rev=20261224-v51-correction-note-retry';
// [localpatch:self-memory] 2026-12-09 她自己写的记忆层登记（日记/自述/房间笔记）。
import * as selfMemory from './self-memory.js?rev=20261224-v51-correction-note-retry';
// [localpatch:memory-find] 2026-12-09 她「自己翻」的检索判据。
import * as memoryFind from './memory-find.js?rev=20261224-v51-correction-note-retry';
// [localpatch:review-anchor] 2026-12-09 会话整理 + 锚点：整理稿只以标题注入，正文按需打开。
import * as reviewAnchor from './review-anchor.js?rev=20261224-v51-correction-note-retry';
// [localpatch:working-memory] 2026-12-10 工作台：临时状态不落长期库，过期即弃。
import * as workingMemory from './working-memory.js?rev=20261224-v51-correction-note-retry';
import * as privacy from './support/privacy.js';
// [localpatch:review-wiring] 2026-12-02 W3：两个「对话工程」模块从 src/ 实体归位到 core/support/。
//   判据：设计文稿检索「审阅 / 角色卡 / 连续性 / 压缩 / 自述」= 0 命中 → 属工程支撑而非机制；
//   且两者纯函数、零 IO、零平台概念，此前以 4333 B / 3788 B 实体住在 src/ 违反 R1（src 只做 shim）。
//   放在 support/ 而非顶层，是因为机制层不该依赖它们；反过来它们也不许 import 机制层（边界测试 §8a）。
import * as personaReview from './support/persona-review.js?rev=20261224-v51-correction-note-retry';
import * as contextContinuity from './support/context-continuity.js?rev=20261224-v51-correction-note-retry';
// [localpatch:text-repair] 2026-12-08 提示词文本修复（去重复/折标点/截断）。
import * as textRepair from './support/text-repair.js?rev=20261224-v51-correction-note-retry';

export {
  memoryCard,
  correctionState,
  dayDigest,
  weightEffects,
  forgettingCurve,
  memoryConsolidation,
  affect,
  moodValence,
  liking,
  recallSampling,
  recallRerank,
  predictAffect,
  vectorMemory,
  spontaneity,
  associativeNetwork,
  schema,
  metacognition,
  coreTerminal,
  memoryRoute,
  // [localpatch:three-pillars]
  recallPurpose,
  mindModel,
  stance,
  timeline,
  wakeRhythm,
  memoryStage,
  memoryIntent,
  skillPanel,
  personaPriority,
  promptBudget,
  selfMemory,
  memoryFind,
  reviewAnchor,
  workingMemory,
  safeText,
  venueGate,
  inboxLock,
  privacy,
  personaReview,
  contextContinuity,
  textRepair,
};

export const CORE_API_VERSION = '1.0.0';

/** core 里有哪些模块——清单本身是契约（边界测试对账用），按三层顺序排。 */
export const CORE_MODULES = Object.freeze([
  // 设计稿机制 19（16 + 三支柱/立场 3，2026-12-01 [localpatch:three-pillars]）+ 节律 1
  'memory-card', 'correction-state', 'day-digest', 'weight-effects', 'forgetting-curve', 'memory-consolidation',
  'affect', 'mood-valence', 'liking',
  'recall-sampling', 'recall-rerank', 'predict-affect', 'vector-memory',
  'spontaneity', 'associative-network', 'schema', 'metacognition',
  'core-terminal',
  'recall-purpose', 'mind-model', 'stance',
  // [localpatch:timeline] 设计稿 §14 时间/因果/预测
  'timeline',
  // [localpatch:wake-rhythm] 设计稿 §12 唤醒节律（2026-12-06 从 src/attend-gate.js 上移）
  'wake-rhythm',
  // [localpatch:memory-stage] 2026-12-07 记忆分层状态机：感时→长期→归档
  'memory-stage',
  'memory-intent',
  'skill-panel',
  'persona-priority',
  'prompt-budget',
  'self-memory',
  'memory-find',
  'review-anchor',
  'working-memory',
  // 待定 2（判据未定，见 CORE_PENDING）
  'memory-route',
  // 工程支撑 6（文稿 0 命中，住 core/support/）
  //   [localpatch:review-wiring] 2026-12-02 增 persona-review / context-continuity：
  //   两者是对话工程（角色卡审阅、上下文压缩），文稿 0 命中，原住 src/ 实体，现归位 support/。
  'safe-text', 'venue-gate', 'inbox-lock', 'privacy',
  'persona-review', 'context-continuity', 'text-repair',
]);

/**
 * [core-layer] 判据分层（v2，用户 m00209/m00213 校正后）：
 *   - 设计稿机制：文稿里写明了的（按章节对得上）→ 直接住在 core/ 顶层；
 *   - 待定：文稿检索不到明确章节的两个 → 先留在顶层，打 [core-pending]，Stage G 前清零；
 *   - 工程支撑：文稿里 `场地/venue/脱敏/隐私/锁` 全部 0 命中 → core/support/，标注非设计稿同级。
 * 机制层只许 import support/ 这四个（边界测试强制白名单），不许反过来。
 */
// [2026-12-10] recall-eval 已迁 scripts/lib/（测量工具，不是机制），待定区从 2 减到 1。
export const CORE_PENDING = Object.freeze(['memory-route']);
export const CORE_SUPPORT = Object.freeze(['safe-text', 'venue-gate', 'inbox-lock', 'privacy', 'persona-review', 'context-continuity', 'text-repair']);

// ── 记忆引擎 ───────────────────────────────────────────────────────────────
// 用法（宿主侧，唯一写入口）：
//   const engine = createMemoryEngine({ paths: resolveMemoryCardPaths(dir), config, now: () => Date.now() });
//   const card = engine.maintain({ inboxLines, biliEntries });
//   engine.save(card);
// 插件侧只该拿 engine.snapshot(card)，它是一份冻结副本，改不动存储。
export function createMemoryEngine({ paths, config = {}, now = Date.now, log = () => {} } = {}) {
  if (!paths || typeof paths !== 'object' || !paths.dir) {
    throw new TypeError('createMemoryEngine: paths 必须是 resolveMemoryCardPaths() 的返回值');
  }
  const at = () => (typeof now === 'function' ? now() : Number(now) || Date.now());
  const engine = {
    paths,
    config,
    at,
    log,

    /** 读盘（宿主写路径的入口；插件不许用这个）。 */
    load: () => memoryCard.loadMemoryCard(paths),
    createEmpty: () => memoryCard.createEmptyCard(at()),
    /** [localpatch:mood-single-writer] 卡里持久化的 V_cur（at 为空/null = 从没写过，该用先验）。 */
    valence: (card) => moodValence.cardMoodValence(card ?? memoryCard.loadMemoryCard(paths)),
    /** 跑一轮维护：ingest → 归档 → 档位/隔离/情绪淡出/遗忘 → 睡眠巩固 → 写盘。 */
    maintain: ({ inboxLines = [], biliEntries = [], forceDecay = false, fullPaths = null, fullConfig = null, runtimeSharing = {}, moodValence = null } = {}) =>
      memoryCard.maintainMemoryCard({ paths, config, inboxLines, biliEntries, now: at(), forceDecay, fullPaths, fullConfig, runtimeSharing, moodValence }),
    /** 纯渲染 + 写盘（learn:false，不改存储权重）。 */
    save: (card, { runtimeSharing = {}, mood = null } = {}) =>
      memoryCard.saveMemoryCardOutputs(paths, card, config, at(), runtimeSharing, mood),
    /** 渲染一段注入块（默认 learn:false；只有宿主按天结算时才显式传 learn:true）。 */
    renderBlock: (card, options = {}) => memoryCard.renderMemoryCard(card, { config, now: at(), ...options }),
    /** 读最近一次落盘的注入块（不碰存储）。 */
    readBlock: (platform) => memoryCard.readPromptBlock(paths, platform),
    status: (card) => memoryCard.memoryCardStatus(card, config, at()),

    add: (card, input) => memoryCard.addMemoryRecord(card, input, config, at()),
    addManual: (card, input) => memoryCard.addManualMemory(card, input, config, at()),
    importBatch: (card, list) => memoryCard.importMemory(card, list, config, at()),
    touch: (card, text) => memoryCard.touchMemories(card, text, at(), config),
    mark: (card, selector, options) => memoryCard.markMemory(card, selector, options),
    unmark: (card, selector, options) => memoryCard.unmarkMemory(card, selector, options),
    tagged: (card, options) => memoryCard.taggedMemories(card, options),

    /** 给插件/只读消费者的快照：深冻结副本，不含任何写句柄。 */
    snapshot: (card) => deepFreeze(structuredClone(card ?? null)),
  };
  return Object.freeze(engine);
}

// ── 决策脑（CORE 终端） ────────────────────────────────────────────────────
// 只读纯函数：吃一张卡 + 眼前这句话，产出倾向/浮上来的记忆/图式/好感。
export function createDecisionBrain({ card = null, config = {} } = {}) {
  const brain = {
    card,
    config,
    /** 第 1 步到第 5 步：判语气 → 场地闸门 → 图式 → 好感 → 预测与决定。 */
    query: ({ message = '', context = {} } = {}) => coreTerminal.queryCore({ message, context, card, config }),
    /** 把 query 的结果渲染成提示词块（≤2 条浮上来的记忆、≤2 条图式、一条好感）。 */
    promptBlock: (out, options = {}) => coreTerminal.corePromptBlock(out, options),
    /** 影子档审计行（只写日志、不注入）。 */
    shadow: (input = {}) => coreTerminal.coreShadowRecord(input),
  };
  return Object.freeze(brain);
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

// ── Stage B1：宿主的扁平咬合面 ─────────────────────────────────────────────
// 按 plugins/coreecho/lib 的真实调用面，把 6 个被外部引用的核心模块收成扁平导出。
// 宿主/插件只 import core/index.js（门面），不直接指 ../src/X.js（shim）或 ../core/X.js（实体）。
// 具名与上方 22 命名空间转发并存：命名空间是整模块兜底 + createMemoryEngine 内部实现，
// 扁平导出是「按需咬合」的稳定契约面。所有 specifier 同 rev，单实例不分裂。
// （Stage A 的 22 命名空间转发保留在上方，构件下方两个工厂 + 契约常量依旧可用。）

// memory-card（机制）
export {
  DEFAULT_MEMORY_CARD_CONFIG, addManualMemory, appendMemoryInboxEvent, archiveDecayedToFull,
  clearFirstMeeting, compactMemoryCard, createEmptyCard, designateFirstMeeting, fullMemoryCardStatus,
  loadMemoryCard, maintainMemoryCard, markOwnerNotified, memoryCardStatus, mergeMemories,
  normalizeMemoryCardConfig, normalizeCard, readAllFullRecords, recallFullMemory, refreshInitialState,
  renderFullMemoryCard, renderMemoryCard, saveFullMemoryCard, saveMemoryCardOutputs, shouldNotifyOwner,
  collectEmotionJudgeQueue, refineEmotionWeights, refreshAffectWeights, reconsolidateFromHistory,
  // [localpatch:memory-stage-keep] 记忆自主权三操作（keep / letGo / 盘点）与分层结算：
  // 插件侧要在 act 通道与维护里用它们，必须从门面出去（直连 src/memory-*.js 会被
  // test-core-rev-sync 判为跨层裸 import）。
  keepMemoryRecord, letGoMemoryRecord, postponeDemotion, refreshMemoryStages,
  // [localpatch:memory-correction] 第四支笔：纠正（原记录保留 + 正确说法另存一条）
  correctMemoryRecord, listMemoryCorrections,
  // [localpatch:purpose-cooled-link] 3g-3：桥接把「被晾」这一轮沉淀成记忆，要走同一条入库口径
  // （去重/情绪/权重全在 addMemoryRecord 里），不能另造一条写卡捷径。
  addMemoryRecord,
} from './memory-card.js?rev=20261224-v51-correction-note-retry';

// memory-stage（机制）：分层状态机。纯函数，写回由 memory-card 的 refreshMemoryStages 做。
export {
  resolveStage, silenceAgeDays, effectiveAgeDays, silenceLimitDays, settleCardStages,
  demotionNotices, stageInventory, stageOf, replayCeilingFor, normalizeStageConfig,
  // [localpatch:t9-observability] 分层抖动的观测口径（判据在 core，插件/桥接只调一行）。
  stageDigest,
  // [localpatch:t9-ready-wire] 2026-12-11：开发侧加的「真够格晋升的条数」，门面原先没导出、
  //   插件也还没喂 → ready 永远不会出现在日志里（#178 的同一处方：门面 + 调用点两处都要有）。
  countReadyToRise,
  // [localpatch:stage-pending-query] 挂起提议查询（只读，不结算）：桥接攒批唤醒跨 tick 取全清单。
  pendingDemotions,
  DEFAULT_STAGE_CONFIG, MEMORY_STAGES,
} from './memory-stage.js?rev=20261224-v51-correction-note-retry';

// vector-memory（机制）
export {
  DEFAULT_VECTOR_MEMORY_CONFIG, appendVectorRecords, effectiveVectorMemoryConfig, embedTexts,
  loadVectorRecords, mergeVectorRecords, missingForIndex, normalizeVectorMemoryConfig,
  rankVectorMemories, readVectorIndex, readVectorIndexMeta, recordTextHash, recordsFromBiliEntries,
  recordsFromInboxLines, resolveEmbeddingService, resolveVectorMemoryPaths, renderVectorRecallBlock,
  vectorIndexPaths, writeVectorIndex,
} from './vector-memory.js?rev=20261224-v51-correction-note-retry';

// mood-valence（机制）
export {
  readMoodValence, valenceFromMood,
  // [localpatch:emotion-reactivation] 设计稿 v24 回想闭环第④步：回想把当下心境拽一把
  evokedFromRecall, reactivateValence, RHO_V, G_REXP, REACTIVATE_THETA,
  // [localpatch:mood-single-writer] V_cur 的持久化形状：与记忆同存（设计稿 save_state 的口径）
  MOOD_VALENCE_VERSION, emptyMoodValence, normalizeMoodValence, cardMoodValence, applyMoodValence,
} from './mood-valence.js?rev=20261224-v51-correction-note-retry';

// liking（机制）
export { likingIndex, netOf, normalizeLikingConfig } from './liking.js?rev=20261224-v51-correction-note-retry';

// inbox-lock（工程支撑）
export { inboxGenerations, inboxLockPath, withLock } from './support/inbox-lock.js?rev=20261224-v51-correction-note-retry';

// safe-text（工程支撑）
export { sliceHead, wellFormed } from './support/safe-text.js?rev=20261224-v51-correction-note-retry';

export { REV as CORE_REV };
