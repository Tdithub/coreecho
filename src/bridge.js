// QQ ↔ DeepSeek Harness 桥接主程序。
//
// 链路：
//   QQ 消息 → SnowLuma (OneBot v11 WS) → 本进程 → DSH Web API session.prompt
//   DSH agent 回复/提问/审批 → events.mux 事件流 → 本进程 → send_msg → QQ
//
// 用法：node src/bridge.js （先编辑 ../config.json）
import fs from 'node:fs';
import { cardSummary } from './bridge/card-summary.js?rev=20261221-v47'; // [localpatch:card-summary] 卡片段别再只渲染成「[卡片消息]」五个字
import { recordDegradation } from './degradation-log.js?rev=20261221-v47'; // [localpatch:degradation-log] 静默降级可观测 + 安全总闸的事件来源
import { tap as obsTap, recent as obsRecent, summary as obsSummary } from './ops-log.js?rev=20261221-v47'; // [localpatch:obs-inrepo] 仓库内模块，不再用仓库外的绝对路径 import
import { parseImageDimensions, checkImageSendable, createProviderCooldown } from './vision-guard.js?rev=20261221-v47'; // [localpatch:vision-guard] 看图前先看图能不能送、这家还能不能叫
import { findProfileDir, loadProviders, planDescribeCandidates } from './vision-providers.js?rev=20261221-v47'; // [localpatch:vision-follows-model] 看图用哪个模型：从 DSH 供应商配置现读，跟着对话当前模型走
import { startHostHealthWatch } from './host-health.js?rev=20261221-v47'; // [localpatch:host-health] 宿主日志里的模型轮失败，桥接这边每分钟扫一遍并告警
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';

// [localpatch:ask-api] 专用语音会话的 key（模块级：路由、canonicalV2Key、投递都看它）
const VOICE_KEY = 'private:voice'; // [top]
// [patch:extra-keys] 不需要 QQ 白名单的内部会话（语音、自己在游戏里玩）
const EXTRA_KEYS = new Set(['private:voice', 'private:play']);
// [localpatch:ext-keys] 外部平台（AstrBot 等）转进来的会话：ext:<平台>:<会话>
function isExtKey(k) {
  return /^ext:[a-z0-9_.-]{1,24}:[A-Za-z0-9_.:@-]{1,80}$/i.test(String(k ?? '').trim());
}
import { execFileSync, spawnSync } from 'node:child_process';
import yaml from 'js-yaml';
import { extractPresetPrefix, presetPromptBlockers, presetPromptWarnings, renderPresetPromptYaml } from './preset-prompt.js?rev=20261221-v47';
import { GEN1_ROLE_LINE_RE, parseRoleSections, roleCharStats, roleSectionReport, selectRoleText } from './role-card.js?rev=20261221-v47';
import { fileURLToPath } from 'node:url';
import { SnowLumaWebSocketClient, text } from '@snowluma/sdk';
import { NodeApiClient, unwrap, createTurnCollector, discoverDshLaunchToken } from './dsh-client.js?rev=20261221-v47';
import { mdToPlain, splitForQQ, truncateText, truncateTextTail } from './md-to-plain.js?rev=20261221-v47';
import { SENSITIVE_RE, SECRET_TOKEN_RE } from './sensitive.js?rev=20261221-v47';
import { looksLikeUnfinished, selectWaitBatch } from './v2-wait.js?rev=20261221-v47';
import { compactModelMessage } from '../plugins/coreecho-plus/lib/qq-model-view.js?rev=20261221-v47';
import { recordPromptScene, sceneOfQqKey, SCENES } from '../plugins/coreecho-plus/lib/prompt-scenes.js?rev=20261221-v47'; // [localpatch:notes-scene]
import { atInfo } from '../plugins/coreecho-plus/lib/qq-at.js?rev=20261221-v47';
import {
  historyWatermark, normalizeHistoryConfig,
  selectMissedHistory, summarizeHistoryCatchup,
} from './history-catchup.js?rev=20261221-v47';
import { safeFetchBuffer, looksLikeImageBuffer } from './safe-fetch.js?rev=20261221-v47';
import { SOURCE_DSH_DEFAULT, defaultSelectionOf, effectiveChatModel, writesGlobalDefault } from './dsh-model-follow.js?rev=20261221-v47';
import { isSpamCommandText } from './command-spam.js?rev=20261221-v47';
import { parseDiaryMarkdown } from './diary-md.js?rev=20261221-v47'; // [localpatch:diary-md] 日记一天一篇：注入按天读，不再只取最新一条
import { renderDiaryDigest, dayRolloverDiaryCue } from './self-memory.js?rev=20261221-v47'; // [localpatch:diary-md] 最近两天的日记摘要（新的在前、受字数预算）；[localpatch:diary-cue] 跨天补写提示
// [localpatch:working-wire] 工作台：把「没说出口的」这一路的判据收回 core（2026-12-10 B）
import { normalizeWorkingConfig, selectWorkingForInjection, fromPendingThoughts } from './working-memory.js?rev=20261221-v47';
import { discoverDshBaseUrl, discoverDshTarget, isLoopbackBaseUrl, probeDshBaseUrl } from './dsh-port.js?rev=20261221-v47';
// [localpatch:stage-pending-wire] 跨进程调插件 API 的凭据：离线铸造一个合法浏览器会话 Cookie
// （签密钥在 ~/.dsh/.credentials.yaml，同一用户可签；不可用时返回 ''，调用方失败关闭）。
import { discoverDshSessionCookie } from './dsh-client.js?rev=20261221-v47';
import { AUDIO_EXTS, cleanupTemp, describeAudio, inspectAudio, listAudioFiles, parseTargetKey, processAudioVolume, resolveAudioProcessing, resolveAudioSource, safeJoinLibrary } from './send-voice-lib.js?rev=20261221-v47';
import { createVoicePacks } from './voice-packs.js?rev=20261221-v47';
import { ImportError } from './voice-pack-import.js?rev=20261221-v47';
import { discoverSnowLumaConnection, persistSnowLumaEndpoint, persistToken } from '../plugins/coreecho-plus/lib/snowluma-conn.js?rev=20261221-v47';
import { synthesizeToFile } from './voice-tts.js?rev=20261221-v47';
import { pickZhEmotionTier } from './voice-emotion.js?rev=20261221-v47'; // [localpatch:emotion-route]
import { classifyVoiceError, pickFallbackRoute } from './voice-diagnostics.js?rev=20261221-v47';
import { hardenDir, manualDirCommand } from './state-acl.mjs';
import { extractForwardIds, forwardIdFromData, sanitizeForwardId, formatForwardResponse } from '../plugins/coreecho-plus/lib/forward.js?rev=20261221-v47';
import { buildProvenanceBlock, buildSelfIdentityBlock, selfIdentityPath } from './self-identity.js?rev=20261221-v47';
import {
  GREETING_RETRY_MS, buildMorningGreetingPrompt, localDateKey, parseGreetingTime,
  pickGreetingTheme, planMorningGreeting,
} from './greeting-schedule.js?rev=20261221-v47';
import {
  analyzePersona, applyPurposeOutcome, buildPurposePrompt, collectMaterials, composeIntention, deriveDrives,
  ensurePurposeDay, ensurePurposeSchedule, evaluatePurposeTick, formGoalHypotheses,
  markPurposeDelivered, markPurposeSkip, minePurposeSeeds, normalizePurposeConfig,
  normalizePurposeState, parsePurposeMemo, planNextFire, purposeMemoryRecord, selectPurpose, summarizePurposeState,
} from './purpose-engine.js?rev=20261221-v47';
// [localpatch:outreach-cognition] 主动搭话的认知链：selectPurpose 选出的「想做」→ cognize，
// 主人回应 → 好感 delta。两个函数都在 src/outreach-cognition.js（core 旁路的薄封装）。
import { cognizeOutreach, cooledFeedbackRecord, frustrationOf, noteOutreachFeedback } from './outreach-cognition.js?rev=20261221-v47';
// [localpatch:stage-pending-wire] 3e 触发侧：掉档提议攒批问一次、她表态（keep/letGo）再落档。
// 模块零 import，依赖构造时注入；VM harness 靠 context 注入 ...stagePendingModule。
import { createStagePending, renderPendingSelfPrompt } from './bridge/stage-pending.js?rev=20261221-v47';
// [localpatch:memory-intent-wire] 3d：自然语言表态（「这条留着」「忘了吧」「你还记得什么」）。
// 规则在 core/memory-intent.js（纯函数、过线才动作），这里只接候选池与插件动作。
import { createMemoryIntentWire } from './bridge/memory-intent-wire.js?rev=20261221-v47';
import { detectMemoryIntent } from './memory-intent.js?rev=20261221-v47';
import { resolvePriceTable, isPeakAt } from './model-prices.js?rev=20261221-v47';
import { catalogChoices, findCatalogModel, pickCatalogFallback } from './model-options.js?rev=20261221-v47';
import { createOutbox } from './outbox.js?rev=20261221-v47';
import {
  DEFAULT_QQ_FISH_GUARD, appendFishGuardTrigger, assessFishDensity, fishGuardPromptLine, fishGuardReasonText,
  isFishName, normalizeQqFishGuard,
} from '../plugins/coreecho-plus/lib/fish-guard.js?rev=20261221-v47';
import {
  assessConversationClosure, classifyMessage, closeGate, closurePromptBlock, closureStatus,
  closureSuppressesWake, makeClosureRecord, normalizeClosureConfig,
  normalizeClosureRecord, reopenClosure,
} from './conversation-closure.js?rev=20261221-v47';
import {
  adminFromQqConfig, adminMarker, adminPromptBlock,
} from './admin-identity.js?rev=20261221-v47';
import { isOwnerOnlyFrame, canConsumePending, buildQuestionAnswers } from './question-answers.js?rev=20261221-v47';
import { createOwnerAudit } from './owner-audit.js?rev=20261221-v47';
import { createTokenLedger } from './token-ledger.js?rev=20261221-v47';
import {
  buildHandoffBlock, handoffIsUseful, normalizeRolloverConfig, shouldRollSession,
} from './session-rollover.js?rev=20261221-v47';
import { batchWindowFor, normalizeBatchWindows } from './wake-batch.js?rev=20261221-v47';
import { evaluateLocalFilter, normalizeLocalFilter, FILTER_LABELS } from './wake-filter.js?rev=20261221-v47';
import { createTurnGuard } from './turn-guard.js?rev=20261221-v47';
import { createGateEventStore } from './gate-events.js?rev=20261221-v47';
import { normalizeAllowlist, pickBacklogSessions } from './allowlist.js?rev=20261221-v47';
import { buildPersonaIdentity, personaNameFromCard } from './persona-identity.js?rev=20261221-v47';
import { createBiliMemory } from '../plugins/coreecho-plus/lib/bili-memory.js?rev=20261221-v47';
import {
  DEFAULT_MEMORY_CARD_CONFIG, appendMemoryInboxEvent, looksNoteworthyMessage, resolveMemoryCardPaths, recallFullMemory,
  normalizeMemoryCardConfig, selectVisibleRecords, ruleEmotion, ensurePromptBlocksFresh,
} from './memory-card.js?rev=20261221-v47';
// [localpatch:memory-stage-keep] 3b：认知块里的分层状态（长期层盘点）。纯函数，只读卡。
import { stageInventory } from './memory-stage.js?rev=20261221-v47';
// [localpatch:inbox-salience] 入站显著性：让记忆 inbox 带上 salience，选择性编码才有输入。
// [localpatch:inbox-salience 已撤回 2026-12-07] 原先这里 import perceive 给 inbox 算显著性，
// 改由核心 core/memory-card.js 的 salienceOfInbox 自算（桥接通道没有情绪，算出来是残缺量）。
// [localpatch:recall-rerank] 唤醒时二次重排 + 多步导航（规则版，零模型调用）。
import { navigateRecall, renderRecallBlock } from './recall-rerank.js?rev=20261221-v47';
import { normalizeLikingConfig, likingIndex } from './liking.js?rev=20261221-v47'; // [localpatch:liking-recall] 翻旧事也按好感偏置
// [localpatch:recall-purpose] 设计稿 v38 回想目的性：同一池记忆，目的不同、想起的不同。
// inferPurpose 把「这句话要干什么」判成 answer/decide/predict/regulate/plan（纯规则）；
// recallFor 在 navigateRecall 的基础分上叠一层目的偏置（rerank.purpose.enabled 才生效）。
import { inferPurpose, recallFor } from './recall-purpose.js?rev=20261221-v47';
// [localpatch:mood-single-writer] 回想余味的进程内交接（bridge 写 → runtime.tick 取走落盘）
import { noteAffect } from './affect-mailbox.js?rev=20261221-v47';
import { cognize, kgFromJSON } from './mind-model.js?rev=20261221-v47';
// [localpatch:persona-stance] F2：人格卡「价值立场」小节的确定性推导（cognition-line 的兜底 stance）。
import { personaStanceSection } from './stance.js?rev=20261221-v47';
// [localpatch:v19-alignment] 心境 → 效价投影的唯一入口（§9 affect 因子 / §29 检索滤镜）。
// 与插件宿主 plugins/coreecho/lib 共用同一份表，避免 mood.json 在两处被换算成不同的 V_cur。
import { valenceFromMood, cardMoodValence } from './mood-valence.js?rev=20261221-v47';
// [localpatch:memory-route] 检索路由：按消息类型决定要不要注入长期记忆 + 给什么 guard。
import { routeDecision } from './memory-route.js?rev=20261221-v47';
// [localpatch:affect] 每轮情绪判定（规则版，零模型）：判眼前这句话的语气，给一句气口提示。
import { judgeTurnTone, affectPromptLine } from './affect.js?rev=20261221-v47';
// [localpatch:core-wiring] 把 CORE 终端（语气/场地/图式/好感/情绪预测+决策）接进唤醒提示：
//   以前 queryCore 只被脚本调用，真正回话时只用了 judgeTurnTone，六个引擎大半白写。
import { queryCore, corePromptBlock, coreShadowRecord, normalizeCoreTerminalConfig, composeInnerStance } from './core-terminal.js?rev=20261221-v47';
// [localpatch:core-tier-pool] CORE 遥测要能算出「套上 tier 过滤会剩几条」——只用它的过滤器口径，
//   不改终端行为（真实接线见 docs/cases/2026-12-06-core-ignition.md 的 tier 缺口一节）。
import { tierRecordFilter } from './memory-orchestration.js?rev=20261221-v47';
// [localpatch:bridge-core-line] Phase 5 第一波：CORE 提示词块抽成依赖注入工厂（VM harness 靠 context 注入同名导出）
import { createCoreLine } from './bridge/core-line.js?rev=20261221-v47';
// [localpatch:bridge-cognition-line] 设计稿 v40 三支柱：默认 shadow，只写观测、不进提示词。
import { createCognitionLine } from './bridge/cognition-line.js?rev=20261221-v47';
// [localpatch:bridge-llm-line] 设计稿 P0-3：统一纯文本模型调用注入点（记忆审阅 / 知识图抽取共用一条通路）。
import { createLlmLine } from './bridge/llm-line.js?rev=20261221-v47';
// [localpatch:review-wiring] 2026-12-02 W3：角色卡审阅 / 上下文压缩的编排层（三条红线写在那里）。
import { createReviewLine } from './bridge/review-line.js?rev=20261221-v47';
// [localpatch:person-card] 人物卡：眼前这个人的名字/称呼/关系/几件最牢的事（只读 relations.json）
import {
  buildPersonCard, loadRelations, relationsPathFor,
} from './person-card.js?rev=20261221-v47';
// [localpatch:cognition-relation-slot] 关系栏的唯一口径出口（core 层）。
// 认知块「关系：…」这一行由它拼装，人物卡/场地闸共用同一套档位与提示语，不各造一份。
// [localpatch:tier-single-source] relationTierOfPoints 是 core-line 的必填依赖
//   （缺了 core-line 构造时直接抛 TypeError，桥接会秒崩）；与 relationSlotOf 同源同文件。
import { relationSlotOf, relationTierOfPoints } from '../core/support/venue-gate.js?rev=20261221-v47';
// [localpatch:text-repair] 拼提示词前的文本整形（2026-12-09 接线）。判据住 core：
// 写入方（*-daily.json 生成器，不在本仓库）会吐出「昨天跟他说了」×3 + 尾部「。。」这种坏文本，
// 读取侧原来纯透传，坏行原样进提示词。这里压重复 → 折标点 → 按预算断在句读处。
import { repairPromptText } from './text-repair.js?rev=20261221-v47';
// [localpatch:prompt-budget] 注入预算分配（2026-12-09 接线）。判据住 core：
// 每块有 weight/min/max，先满足保底、剩余按权重注水、满 max 的退出再分。
// 开关在 config.json 的 promptBudget.enabled，默认关（见 roleHintForMode 里的说明）。
import { applyPromptBudget, promptBudgetDigest, shouldLogPromptBudget, resolvePromptBudget } from './prompt-budget.js?rev=20261221-v47';
// [localpatch:anchor-meta] 会话整理的锚点块：判据取 core/review-anchor.js（经 src 转发 shim）
import * as reviewAnchor from './review-anchor.js?rev=20261221-v47';
// [localpatch:review-source] 记忆锚点写完后，把这段对话的原文参考附在印象页下面。
import { createReviewStore } from './bridge/review-store.js?rev=20261221-v47';
// [localpatch:attend-gate] 统一门控（shadow 记录 + enforce 真门，两个开关独立）
// 2026-12-06：判据已上移到核心层 core/wake-rhythm.js，这里只留旧名字的转出。
// [localpatch:wake-canonical-name] 2026-12-10：调用点改用正名 decideWakeRhythm。
// 别名 decideAttendEnforcement 仍在 core/wake-rhythm.js 保留（旧名兼容），
// 但这里用正名——之前 grep 「decideWakeRhythm」0 命中，让人误以为它没接上。
import { computeAttendScore, decideWakeRhythm, normalizeAttendGate, judgeRest, restDigest } from './attend-gate.js?rev=20261221-v47';
// 废弃配置只告警一次（每次启动归零），避免每条唤醒都刷日志。
let attendDeprecationWarned = false;
// [localpatch:wake-rhythm] 旧键 socialV2.attendGate 的迁移提示，只喊一次。
let wakeRhythmDeprecationWarned = false;
// [localpatch:observation] 表情提示行观测的模块级节流（不写进 socialV2 状态，避免污染持久化）。
let stickerLoggedAt = 0;
let workingWhyLoggedAt = 0;
// [localpatch:cognition-observable] 认知块观测的模块级节流（同样不写进持久化状态）。
let cognitionLoggedAt = 0;
// [localpatch:core-observable] CORE 决策块「进没进提示词」的观测（10 分钟一行，为空也记）。
let coreLineLoggedAt = 0;
// [localpatch:config-bom] 统一配置读取失败的节流（失败必须可见，但不许刷屏）。
let configReadFailAt = 0;
import { parseConfigText } from './bridge/config-read.js?rev=20261221-v47';
import { decideWake } from './wake-decision.js?rev=20261221-v47';
import { buildLocalComplete } from './local-models.js?rev=20261221-v47';
import {
  createVectorRecallCache, effectiveVectorMemoryConfig, embedTexts, finalizeVectorHits,
  normalizeVectorMemoryConfig, readVectorIndex, renderVectorRecallBlock, resolveVectorMemoryPaths,
  scoreVectorHits, vectorIndexRevision,
} from './vector-memory.js?rev=20261221-v47';
import {
  activeMemoryPaths, activePersonaFile, activePersonaLayers, activePlatformStateDir, characterPaths, readCurrentCharacter,
  readCurrentCharacterStance, readPersonaLayerText,
} from './character-persona.js?rev=20261221-v47';
import { composePersonaLayers, personaSceneFromKey } from './persona-layers.js?rev=20261221-v47';
// [localpatch:skill-catalog] 技能层（叶）：读盘在 src/skill-catalog.js，选段在 core/skill-panel.js。
import { loadSkillCatalog } from './skill-catalog.js?rev=20261221-v47';
import { selectSkills } from './skill-panel.js?rev=20261221-v47';
import { isHardDirectWakeReason, hasStrictDirectUnread } from './wake-policy.js?rev=20261221-v47';
import { DEFAULT_GROUP_POLICY, normalizeGroupPolicy, groupTier, shouldSkipTriggerForTier } from './group-policy.js?rev=20261221-v47';
import { buildContextSnapshot, DEFAULT_SNAPSHOT_CAPS } from './context-snapshot.js?rev=20261221-v47';
import { planClose } from './action-planner.js?rev=20261221-v47';
import { buildRepeatBlock, findRepeatSend, repeatGuardOptions } from './repeat-guard.js?rev=20261221-v47'; // [localpatch:repeat-guard]
import {
  buildReplyStateLine, buildWaitNote, replyStateOf, snapshotReplyState,
} from './reply-ledger.js?rev=20261221-v47'; // [localpatch:reply-ledger]
import { dedupeSessionMappings } from './session-map.js?rev=20261221-v47';
import { checkProfileMcp, presetMismatch } from './dsh-health.js?rev=20261221-v47';
import { createContextTelemetry } from './context-telemetry.js?rev=20261221-v47';
import { createBiliDynamicsSync } from '../plugins/coreecho-plus/lib/bili-dynamics.js?rev=20261221-v47';
import { createBiliShareScheduler } from '../plugins/coreecho-plus/lib/bili-share-scheduler.js?rev=20261221-v47';
// [localpatch:notes-qq] QQ 这条路的提示词是桥接自己拼的，DSH 的 systemPrompt 段到不了这里，
// 所以「最近两天的日记 + 锚点」在 QQ 侧必须由桥接调同一个渲染出口（按场景给额度）。
import { renderNotes } from '../plugins/coreecho-plus/host/notes.js?rev=20261221-v47';
import { createBiliCardSender, normalizeCardMode } from '../plugins/coreecho-plus/lib/bili-card.js?rev=20261221-v47';
import { matchesBiliRoute, handleBiliRoute } from '../plugins/coreecho-plus/lib/routes-bili.js?rev=20261221-v47';
import { matchesSlangRoute, handleSlangRoute } from '../plugins/coreecho-plus/lib/routes-slang.js?rev=20261221-v47';
import { matchesStickerAdminRoute, handleStickerAdminRoute } from '../plugins/coreecho-plus/lib/routes-stickers.js?rev=20261221-v47';
import { handleSendRoutes } from '../plugins/coreecho-plus/lib/routes-send.js?rev=20261221-v47';
import { handleSocialV2QueryRoutes } from '../plugins/coreecho-plus/lib/routes-socialv2-query.js?rev=20261221-v47';
import { handleSocialV2WaitRoutes } from '../plugins/coreecho-plus/lib/routes-socialv2-wait.js?rev=20261221-v47';
import { handleSocialV2MediaRoutes } from '../plugins/coreecho-plus/lib/routes-socialv2-media.js?rev=20261221-v47';
import { handleSocialV2SendRoutes } from '../plugins/coreecho-plus/lib/routes-socialv2-send.js?rev=20261221-v47';
import { handleSocialV2SessionRoutes } from '../plugins/coreecho-plus/lib/routes-socialv2-session.js?rev=20261221-v47';
import { handleSocialRoutes } from '../plugins/coreecho-plus/lib/routes-social.js?rev=20261221-v47';
import { fetchVideoInfo } from '../plugins/coreecho-plus/lib/bili-api.js?rev=20261221-v47';
import {
  loadSlang,
  saveSlang,
  upsertSlangEntry,
  buildSlangContext,
  buildExtractionPrompt,
  buildResearchPrompt,
  parseExtractionJson,
  parseResearchJson,
  createSlangEntry,
  mergeEvidence,
  SLANG_STATUS,
  SLANG_MAX_ENTRIES
} from '../plugins/coreecho-plus/lib/slang-learner.js?rev=20261221-v47';
import {
  loadStickerStore,
  saveStickerStore,
  mergeStickerLibrary,
  findSticker,
  formatStickerList,
  buildStickerContext,
  buildStickerStrategyHint,
  applyStickerNote,
  markStickerUsed
} from '../plugins/coreecho-plus/lib/sticker-lib.js?rev=20261221-v47';
import {
  buildStickerMatchHint,
  detectEmotions,
  ensureStickerIndex,
  rankStickers
} from '../plugins/coreecho-plus/lib/sticker-semantics.js?rev=20261221-v47';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STATE_DIR = path.join(ROOT, 'state');
// [localpatch:t7-observability] 本进程启动时刻：T7 只统计这之后发生的收尾，
// 免得启动时给历史 closure 补出一行「等了 9.5 小时」的假违规。
const PROCESS_STARTED_AT = Date.now();
// ── [localpatch:mood-state] 情绪状态：让她这几天有连续的脾气，不是每条都重掷 ──
// 存 state/mood.json：{ emotion, intensity(0-100), since, updatedAt }
// 衰减：每满 6 小时掉 15；跨过午夜留 30%（"隔夜余温"）。
const MOOD_FILE = path.join(STATE_DIR, 'mood.json');
const MOOD_NAMES = ['平静', '开心', '低落', '烦躁', '兴奋', '疲惫', '想念'];
const MOOD_HINTS = {
  平静: '没什么波澜，说话按平时的节奏来',
  开心: '心情不错，愿意多聊两句，也更容易被逗笑',
  低落: '有点蔫，不太想展开话题，但别把低落演成博同情',
  烦躁: '容易没耐心，说话会更短更冲——但别拿话扎人',
  兴奋: '话多、上头，愿意分享和怂恿别人一起干点什么',
  疲惫: '懒得动脑，能一句话说完就一句话，别硬撑长篇',
  想念: '心里有点惦记某个人，说话会想找他、会提一句最近的事',
};
function readMoodState() {
  try {
    const raw = JSON.parse(fs.readFileSync(MOOD_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}
function writeMoodState(next) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(MOOD_FILE, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {
    log('[mood] 写状态失败：' + (e && e.message));
  }
}
function moodDayKey(ts) { return new Date(ts).toISOString().slice(0, 10); }
function decayMood(state, now = Date.now()) {
  const base = state || { emotion: '平静', intensity: 40, since: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() };
  let intensity = Number(base.intensity);
  if (!Number.isFinite(intensity)) intensity = 40;
  const at = Date.parse(base.updatedAt || '') || now;
  const hours = Math.max(0, (now - at) / 3600000);
  const steps = Math.floor(hours / 6);
  if (steps > 0) intensity -= steps * 15;
  if (moodDayKey(at) !== moodDayKey(now)) intensity *= 0.3;
  intensity = Math.max(0, Math.min(100, Math.round(intensity)));
  return {
    emotion: MOOD_NAMES.includes(String(base.emotion)) ? String(base.emotion) : '平静',
    intensity,
    since: base.since || new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    nightKey: moodDayKey(now),
  };
}
// ── [localpatch:v19-alignment] 当前心境 → 效价 V_cur（§9/§29 情绪滤镜的输入）──
// 换算表与投影逻辑统一放在 src/mood-valence.js（插件宿主也要用同一份，避免两处漂移）。
/**
 * 把 state/mood.json（经 decayMood 衰减后）换算成情绪滤镜用的 V_cur。
 * 返回 { V, Vcp, Vcn, emotion, intensity }；没状态时返回 null（调用方据此关滤镜）。
 */
// ── [localpatch:mood-single-writer] 心境 V_cur 只认一份真相：卡里的 moodValence ──
// 为什么换：mood.json 是「这几天有连续的脾气」的七档拟人状态，decayMood 每 6 小时 −15、
// 跨日 ×0.3；实测 2026-12-01 那份已经 18 天没动、强度归 0 → 情绪滤镜 / 闯入 / 再激活三条链
// 一起恒为中性。回想闭环第④步算出来的 after 也没人落盘（写者只活在进程里）。
// 现在：回想闭环把结果写进卡的 moodValence（core/maintainMemoryCard 落盘），这里读卡；
// mood.json 退化成「卡里从没写过」时的先验，不再和卡争谁说了算。
let __cardMoodCache = { key: '', at: 0, size: -1, valence: null };
function cardMoodValenceFromDisk() {
  try {
    // 每次重新解析路径：切角色后卡会换目录（MEMORY_CARD_PATHS 是 import 时算死的，不适合这里）。
    const json = resolveMemoryCardPaths(activeMemoryPaths().dir).json;
    const st = fs.statSync(json);
    const key = json;
    if (key === __cardMoodCache.key && st.mtimeMs === __cardMoodCache.at && st.size === __cardMoodCache.size) {
      return __cardMoodCache.valence;
    }
    // 268 万字符的卡每来一条消息都 JSON.parse 一次是灾难；mtime+size 没变就复用上次结果。
    const card = JSON.parse(fs.readFileSync(json, 'utf8'));
    const valence = cardMoodValence(card);
    __cardMoodCache = { key, at: st.mtimeMs, size: st.size, valence };
    return valence;
  } catch {
    return null;
  }
}
function currentMoodValence(now = Date.now()) {
  const fromCard = cardMoodValenceFromDisk();
  if (fromCard) return fromCard;
  const prev = readMoodState();
  if (!prev) return null;
  return valenceFromMood(decayMood(prev, now));
}
// [localpatch:digest-line] 周/月摘要：给她一点"时间感"（≤120 字）
const DIGEST_DIR = path.join(CHARACTER_ROOT_FOR_DIGEST(), 'memory', 'digests');
let __digestCache = { at: 0, text: "" };
// [localpatch:silent-degradation] #168：notes 段取不到东西必须留一行痕迹，同一条只报一次
// （唤醒词每轮都拼，不去重会把日志刷成墙，反而没人看）。
const NOTES_WARNED = new Set();
function notesWarnOnce(msg) {
  if (NOTES_WARNED.has(msg)) return;
  NOTES_WARNED.add(msg);
  try { log(msg); } catch { /* 日志失败不能再把拼装搞挂 */ }
}
function CHARACTER_ROOT_FOR_DIGEST() {
  // 取"用户主目录"时先看 env：夹具/子进程只能伪造 process.env，伪造不了 os.homedir()。
  // 直连 os.homedir() 会让真实的日记/自述/房间清单漏进测试与子进程（2026-12-09 实测踩到）。
  try {
    const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
    return path.join(home, '.dsh', 'coreecho', 'characters', 'char-mw5te5m9');
  } catch { return path.join('.dsh', 'coreecho', 'characters', 'char-mw5te5m9'); }
}
// [localpatch:diary-md] 2026-12-10：注入不再用它（定位文档 §四5 把【这周/这个月】退役了，
// 它们跟她自己的日记重复、且更模糊）。留着是给后台/排查要看周摘要时用，别当成死代码删掉。
function latestDigestLine(maxAgeDays) {
  try {
    const files = fs.readdirSync(DIGEST_DIR).filter((f) => f.endsWith('.json')).sort();
    for (const f of files.reverse()) {
      const p = path.join(DIGEST_DIR, f);
      const st = fs.statSync(p);
      if (maxAgeDays && (Date.now() - st.mtimeMs) / 86400000 > maxAgeDays) continue;
      const d = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (d && d.weak === true) continue;
      if (d && d.line) return String(d.line).slice(0, 90);
    }
  } catch {}
  return "";
}
// [localpatch:digest-daily] 昨天的三行（发生了什么 / 心情 / 没说完的）
function latestDaily(maxAgeDays) {
  try {
    const files = fs.readdirSync(DIGEST_DIR).filter((f) => /-daily\.json$/.test(f)).sort();
    for (const f of files.reverse()) {
      const p = path.join(DIGEST_DIR, f);
      const st = fs.statSync(p);
      if (maxAgeDays && (Date.now() - st.mtimeMs) / 86400000 > maxAgeDays) continue;
      const d = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (d && d.weak === true) continue;
      // [localpatch:digest-garbage] 2026-12-10 实机撞到：`digests/2026-12-08-daily.json` 的 `line`
      //   存的是生成器的**格式要求**（「这一天发生了什么（40 字内…）|【用第一人称…】…」），
      //   不是那天的事。它照样被当摘要念进提示词，读起来像给别人下的指令。
      //   判据：出现这些元话术就整条丢弃，宁可少一行，也别把模板当回忆。
      if (d && d.line && /字内|第三行|旁白视角|不要写|具体的人\/事/.test(String(d.line))) continue;
      if (d && d.line) {
        const lines = String(d.line).split('|').map((s) => s.trim()).filter(Boolean);
        // [localpatch:digest-stamp] 2026-12-12 用户：「有一点地方只显示日期没时间」。
        //   【昨天】这行原来是裸散文（「我昨天跟他说…」），连是哪天都没交代；
        //   日期取 json 的 period（那天发生的事），由调用方拼进抬头。
        const period = String(d.period ?? '').trim() || (/^(\d{4}-\d{2}-\d{2})/.exec(f)?.[1] ?? '');
        return { period, lines };
      }
    }
  } catch {}
  return { period: '', lines: [] };
}

// 兼容旧调用：只要文本的话用它
function latestDailyLine(maxAgeDays) {
  return latestDaily(maxAgeDays).lines;
}
// [localpatch:leaf-prompt] 把 leaves.json 的账本用起来：最近常用的小事，一句轻提示（≤50 字）
const LEAF_FILE = path.join(CHARACTER_ROOT_FOR_DIGEST(), "leaves.json")
let __leafCache = { at: 0, text: "" }
function leafPromptLine() {
  const now = Date.now()
  if (now - __leafCache.at < 600000) return __leafCache.text
  let text = ""
  try {
    const db = JSON.parse(fs.readFileSync(LEAF_FILE, 'utf8'))
    const counts = db.counts || {}
    const rows = Object.entries(counts).map(([k, v]) => {
      const days = Math.max(0, (now - Number(v.lastAt || 0)) / 86400000)
      const w = (Number(v.n) || 0) * Math.pow(0.5, days / 15)
      return [k, w]
    }).filter(([, w]) => w >= 1).sort((a, b) => b[1] - a[1]).slice(0, 3)
    if (rows.length) text = "\n\n【最近常干的】" + rows.map(([k]) => k).join("、")
  } catch {}
  __leafCache = { at: now, text }
  return text
}
// [localpatch:self-world-prompt] 此刻在做的事（dsh-world 的点子）
//   self.md / 【我眼中的自己】2026-12-09 撤除（m04821 用户判定与日记+认知模型重复），
//   读它的 selfPromptLine 一并删掉——留着只会被人再接线回去。
const WORLD_FILE_B = path.join(ROOT, "state", "world.json")
function worldPromptLine() {
  let w = null
  try { w = JSON.parse(fs.readFileSync(WORLD_FILE_B, "utf8").replace(/^\uFEFF/, "")) } catch { return "" }
  if (!w || !w.doing) return ""
  const until = Number(w.untilMs) || 0
  if (until && Date.now() > until) return "\n\n【此刻】本来在" + w.doing + "，已经到点了，该定下一件了。"
  const left = until ? Math.max(1, Math.round((until - Date.now()) / 60000)) : 0
  return "\n\n【此刻】" + w.doing + (left ? "（还有 " + left + " 分钟到点）" : "") + (w.place ? "，在" + w.place : "")
}
// [localpatch:room-prompt] 她自己的房间：注入一行清单（≤140 字）
const ROOM_DIR = path.join(process.env.USERPROFILE || process.env.HOME || os.homedir(), ".dsh", "coreecho", "home", path.basename(CHARACTER_ROOT_FOR_DIGEST()))
let __roomCache = { at: 0, mtime: 0, text: "" }
function roomPromptLine() {
  try {
    const st = fs.statSync(ROOM_DIR)
    if (__roomCache.mtime === st.mtimeMs) return __roomCache.text
    const items = fs.readdirSync(ROOM_DIR).slice(0, 8).map((name) => {
      try { return fs.statSync(path.join(ROOM_DIR, name)).isDirectory() ? name + "/" : name } catch { return name }
    })
    const text = "\n\n【你的房间】" + ROOM_DIR + "\n里面有：" + items.join("、") + "——想做什么、想留什么都能放这儿，不用问谁。"
    __roomCache = { at: Date.now(), mtime: st.mtimeMs, text }
    return text
  } catch {
    return ""
  }
}
function digestPromptLine() {
  const now = Date.now();
  const today = localDayStart(now);
  if (__digestCache.at >= today && now - __digestCache.at < 600000) return __digestCache.text;
    // [localpatch:digest-format] 分成「昨天 / 这周」两行，别糊成一句
    const segs = [];
    const dailyDigest = latestDaily(2);
    const daily = dailyDigest.lines;
    if (daily.length) {
      // [localpatch:text-repair] 先整形再拼：原来直接 join + slice(0,110)，既不压重复、
      // 又可能把半句话从中截断。repairPromptText 会压掉三连重复、折标点、断在句读处。
      const body = repairPromptText(daily.join("；").replace(/\[表情\d+\]/g, '[表情]'), { maxChars: 110 });
      if (body.dropped > 0) {
        // 可观测：dropped>0 说明上游 daily 生成器又吐了坏文本（不是本层的锅）
        log(`日报整形：压掉 ${body.dropped} 段重复（${daily.join("；").length} → ${body.chars} 字）`);
      }
      // [localpatch:digest-stamp] mtime 只管新鲜度。外部日报可能迟到，只有本地零点前一天才叫昨天。
      const { period } = dailyDigest;
      const label = period === localDayKey(today - 1) ? '昨天' : '日摘要';
      const head = period ? `【${label} · ${period}】` : '【日摘要】';
      if (body.text) segs.push(head + body.text + (body.truncated ? "" : "。"));
    }
    // [localpatch:diary-md] 定位文档 §四5：「这周 / 这个月」退役。
    //   那两个是系统生成的摘要（author=generated），跟她日记里写的东西本来就重复，
    //   而且比日记更模糊——日记已经覆盖最近两天，摘要再报一次周况只是多占字数。
    //   要周况就让她自己 read_diary(since=…) 翻，或走记忆检索。
    const text = segs.length ? "\n\n" + segs.join("\n") : "";
  __digestCache = { at: now, text };
  return text;
}

// [localpatch:diary-share] 她写在 B站 那本日记，也让 QQ / 桌宠 看得到（否则换端点就像失忆）。
// 公开那本人人可见；私密那本只进主人私聊。只取最近一条、最多 220 字。
const DIARY_PUBLIC = path.join(CHARACTER_ROOT_FOR_DIGEST(), 'bili', 'whale-diary.md');
const DIARY_PRIVATE = path.join(CHARACTER_ROOT_FOR_DIGEST(), 'bili', 'whale-diary-private.md');
let __diaryCache = { at: 0, text: '' };

/**
 * [localpatch:diary-cue] 整理稿原始页——**模块作用域**版本。
 *
 * 为什么不复用 readReviewPagesForHooks：它按 activeMemoryPaths() 取当前角色目录，
 * 而 diaryRolloverCueLine 在测试/子进程里没有当前角色、只能按 USERPROFILE 解析角色根。
 * 真机第一版模块级函数调了 main() 里的 readReviewPagesForHooks，撞
 * 「readReviewPagesForHooks is not defined」，被 catch 咽成「[diary-cue] 跳过」，
 * 表现和「今天不用补」一模一样（2026-12-11 真机日志抓到的）。
 */
function readReviewPagesForDigest() {
  try {
    return createReviewStore({ fs, path }).load(path.join(CHARACTER_ROOT_FOR_DIGEST(), 'memory'));
  } catch { return []; }
}

/**
 * [localpatch:review-cue-scope] 读整理稿原始页（钩子行要用 pages，不走候选那套「今天挑几条」的口径）。
 * 必须留在模块作用域：armReviewCueV2 是模块级函数，main() 里的同名版本够不着。
 * 2026-12-17 真机起每次收尾都抛「readReviewPagesForHooks is not defined」，被 catch 咽成
 * 「[review-cue] 跳过」，和「不用提」长得一样——和上面 diary-cue 同一个坑。
 */
function readReviewPagesForHooks() {
  try {
    return createReviewStore({ fs, path }).load(activeMemoryPaths().dir);
  } catch { return []; }
}

function latestDiaryEntry(file, maxAgeDays = 5) {
  try {
    const rawText = fs.readFileSync(file, 'utf8');
    const st = fs.statSync(file);
    if (maxAgeDays && (Date.now() - st.mtimeMs) / 86400000 > maxAgeDays) return null;
    // 结构：## YYYY-MM-DD 后跟正文；取最后一个日期节
    const parts = rawText.split(/^## /m).filter((x) => /^\d{4}-\d{2}-\d{2}/.test(x.trim()));
    if (!parts.length) return null;
    const last = parts[parts.length - 1];
    const nl = last.indexOf('\n');
    const date = last.slice(0, nl).trim().slice(0, 10);
    const body = last.slice(nl + 1).replace(/\s+/g, ' ').trim().slice(0, 220);
    if (!body) return null;
    return { date, body };
  } catch { return null; }
}

function diaryPromptLine() {
  const now = Date.now();
  if (now - __diaryCache.at < 300000) return __diaryCache.text;
  // [localpatch:diary-md] 定位文档 §四：日记以「天」为主键（一天一篇），注入读最近两天而不是只读最新一条。
  //   只取一条的代价很具体：她昨天写了什么、当天嘀咕了什么，第二天就看不见了。
  //   预算 480 字（约两天 × 240 正文 + 日期头），比原来的 220 多一倍，仍不挤上下文。
  let text = '';
  try {
    const entries = parseDiaryMarkdown(fs.readFileSync(DIARY_PUBLIC, 'utf8'));
    const digest = renderDiaryDigest(entries, { days: 2, maxChars: 480, now });
    if (digest.text) text = `\n\n【最近两天的日记】\n${digest.text}`;
  } catch { /* 没有 md 本子就不注入（不拿空节骗字数） */ }
  __diaryCache = { at: now, text };
  return text;
}

function diaryPrivateLine() {
  const pri = latestDiaryEntry(DIARY_PRIVATE);
  if (!pri) return '';
  return `\n【只给土豆看的那本日记】${pri.date}：${pri.body}`;
}

/**
 * [localpatch:review-cue] 把这一段时间里的每条消息另存一份，给会话收尾时的「整段对话」用。
 * recentMessages 是给 AI 的滚动窗口（默认只留 100 条），长会话会从头截断；这里从上次
 * 收尾后一直累到这次收尾，收尾读完才清空。只抄要用的文字，不带图片/转发等大字段。
 */
function rememberReviewDialogueV2(st, msg) {
  if (!st || !msg || msg.history) return;
  const time = Number(msg.time ?? msg.at) || 0;
  const text = String(msg.plain ?? msg.text ?? '');
  if (!Array.isArray(st.reviewDialogue)) st.reviewDialogue = [];
  st.reviewDialogue.push({
    time,
    sender: String(msg.sender ?? ''),
    ownerLabel: String(msg.ownerLabel ?? ''),
    text,
    plain: text,
    isSelf: !!msg.isSelf
  });
  // 安全上限：正常收尾会清空；只有整段一直不收尾才会长到这么大。
  if (st.reviewDialogue.length > 4000) st.reviewDialogue.splice(0, st.reviewDialogue.length - 4000);
}

/**
 * [localpatch:review-cue] 2026-12-11 开发侧任务 2：会话**收尾那一刻**决定要不要提一句
 * 「心里还剩点什么就写两句」。判据住 core（这一收尾之后是否已经整理过；不再限频、不过期），
 * 这里负责贴上这一整段对话原文并落盘。
 *
 * 为什么不是睡前（用户 2026-12-11 的判断）：睡觉是身体动作，收尾是这件事的结束；
 * 在她还想着的时候问，比让她睡前一并复盘自然得多。所以挂在 closeConversationV2 上。
 */
function armReviewCueV2(key, st, closedAt, prevClosedAt = 0) {
  try {
    // [localpatch:memory-choice] 2026-12-19：会话静默后不再直接写普通记忆，而是先挂「记忆锚点」
    //   提示并冻结这段原文，等她决定写不写。这里返回本次 arm 的结果，调用方据此走写/不写两条分岔。
    // [localpatch:review-cue-cfg] cfg 是 main() 里 loadConfig() 的局部量，顶层函数看不见。
    //   2026-12-15 真机：四次收尾全抛 ReferenceError，被下面的 catch 记成「跳过：cfg is not defined」，
    //   reviewCueLine 一次都没挂上。review 段住在 unified（~/.dsh/coreecho/config.json），
    //   和 main 里 pendingAnchors 读的是同一份；这里自己读，不借那份够不着的 cfg。
    const cueCfg = readUnifiedReviewConfig();
    const pages = readReviewPagesForHooks();
    const lastReviewAt = pages.reduce((max, p) => Math.max(max, Number(p?.at) || 0), 0);
    // [2026-12-19 用户纠正] 收尾提示不再是「挑几条候选」，而是把这一整段会话原样带上：
    //   上一回收尾之后、这次收尾之前说的所有话，按时间顺序排成文字。没有新对话就
    //   不算一段新会话（比如她回完整理马上收尾），不重新 arm。
    //   主来源是 reviewDialogue（不随 recentMessages 的滚动窗口截断）；recentMessages 只做
    //   部署前已经开始的那一段的兜底，按时间+发送人+文字去重合并。
    const dialogue = [];
    const seenDialogue = new Set();
    const candidates = [
      ...(Array.isArray(st.reviewDialogue) ? st.reviewDialogue : []),
      ...(Array.isArray(st.recentMessages) ? st.recentMessages.filter((m) => m && !m.history) : [])
    ];
    for (const m of candidates) {
      const t = Number(m?.time ?? m?.at) || 0;
      if (prevClosedAt && t && t < prevClosedAt) continue;
      const key = `${t}|${m?.sender ?? ''}|${m?.isSelf ? '1' : '0'}|${String(m?.plain ?? m?.text ?? '').slice(0, 80)}`;
      if (seenDialogue.has(key)) continue;
      seenDialogue.add(key);
      dialogue.push(m);
    }
    const transcript = reviewAnchor.formatReviewTranscript(dialogue, { since: prevClosedAt });
    st.reviewDialogue = [];
    if (!transcript) {
      st.reviewCueAt = 0;
      st.reviewCueShownAt = 0;
      st.reviewCueLine = '';
      st.reviewCueTranscript = '';
      log(`[review-cue] ${key} 不提示（no-messages）`);
      return { cue: false, reason: 'no-messages', transcript: '' };
    }
    const cue = reviewAnchor.sessionCloseReviewCue({
      closedAt,
      lastReviewAt,
      now: Date.now(),
      config: cueCfg,
    });
    if (cue.cue) {
      st.reviewCueAt = Date.now();
      st.reviewCueLine = cue.line;
      st.reviewCueTranscript = transcript;
      st.reviewCueShownAt = 0;
    } else {
      // 上一次没收尾前挂上的旧提示不能留到这段里再摆（例如期间她已经写过整理）。
      st.reviewCueAt = 0;
      st.reviewCueShownAt = 0;
      st.reviewCueLine = '';
      st.reviewCueTranscript = '';
    }
    // 提与不提都留一行：静默的原因（已写过印象/没有新对话）比"没出现"有用。
    log(`[review-cue] ${key} ${cue.cue ? '提示' : '不提示'}（${cue.reason}，transcript=${transcript.length}字）`);
    return { cue: !!cue.cue, reason: String(cue.reason ?? ''), transcript };
  } catch (e) {
    log(`[review-cue] 跳过：${e?.message ?? e}`);
    return { cue: false, reason: 'error', transcript: '' };
  }
}

/**
 * 收尾提示进提示词（一次性：摆过一次就不再摆，直到下一次收尾重新 arm）。
 * 不删字段只标记 shownAt——删了就没法回答「上次到底摆没摆」。
 * debug 现造的提示词只读不消费，否则看一眼 /api/debug/prompt 就把她真该看到的那条吃掉了。
 */
function reviewCuePromptLine(st, { consume = true } = {}) {
  try {
    const line = String(st?.reviewCueLine ?? '').trim();
    if (!line) return '';
    const at = Number(st.reviewCueAt) || 0;
    const shown = Number(st.reviewCueShownAt) || 0;
    if (!at || shown >= at) return '';
    const transcript = String(st.reviewCueTranscript ?? '').trim();
    if (consume) {
      st.reviewCueShownAt = at;
      try { saveSocialV2State(); } catch {}
    }
    const transcriptBlock = transcript
      ? `\n【刚才那段对话】从上一回收尾之后，到这次静默下来，你们说的话按时间顺序都在这里：\n${transcript}`
      : '';
    return `\n\n${line}${transcriptBlock}`;
  } catch { return ''; }
}

/**
 * [localpatch:diary-cue] 2026-12-11 开发侧任务 3：跨天时提一句「昨天那篇还空着」。
 *
 * 与收尾提示的区别（别混）：日记按**天**（事实层，补漏）；收尾按**会话**（理解层，即时）。
 * 提示词里只出现一次：第一次拼进提示词就把 diaryCueAt 记成今天，避免同一天反复念。
 */
function diaryRolloverCueLine(st, { consume = true } = {}) {
  try {
    const now = Date.now();
    const day = localDayKey(now);
    if (st?.diaryCueDay === day) return '';        // 今天已经提过（或今天已写过）
    let entries = [];
    try { entries = parseDiaryMarkdown(fs.readFileSync(DIARY_PUBLIC, 'utf8')); } catch { entries = []; }
    const cue = dayRolloverDiaryCue({
      now,
      entries,
      pages: readReviewPagesForDigest(),
      lastCueAt: Number(st?.diaryCueAt) || 0,
    });
    if (!consume) return cue.cue ? `\n\n${cue.line}` : '';
    st.diaryCueDay = day;
    if (!cue.cue) {
      if (cue.reason !== 'all-written') log(`[diary-cue] 不提示（${cue.reason}）`);
      return '';
    }
    st.diaryCueAt = now;
    try { saveSocialV2State(); } catch {}
    log(`[diary-cue] 提示补写 ${cue.day}（hints=${(cue.hints || []).length}）`);
    return `\n\n${cue.line}`;
  } catch (e) {
    log(`[diary-cue] 跳过：${e?.message ?? e}`);
    return '';
  }
}

/**
 * [localpatch:stage-self-decide] 「正在变模糊的清单」——把记忆的处置权交回她自己。
 * 主人 2026-12-10 拍板：不攒批发给他，让她自己决定；拿不准她再自己开口问。
 * 清单由 purpose tick 里的 stagePending.refresh() 刷新（同步读缓存，零 IO）。
 *
 * [localpatch:stage-owner-only] 2026-12-16 主人补一句「在私聊里吧」。
 *   「她自己」指主人私聊里的她，不是任何一个被唤醒的会话。群聊的 backlog 唤醒先拼到、
 *   先把这批记成「念过」，私聊晚到一步看到的就是空的（当晚真机：群聊 5 条 / 311 字，
 *   私聊 pending=0）。所以这段只在 private:<ownerQQ> 里拼、只在那里记账；别的会话直接返回空。
 */
let __stagePendingLogAt = 0;
// [localpatch:stage-self-decide] 注意：清单对象是 buildWakePromptV2 外面那层闭包里的局部量，
// 这里是顶层函数，**必须由调用方传进来**。第一版直接引用 stagePending → ReferenceError
// 被下面的 catch 咽成空串，表现正是「tick 日志说 5 条，提示词里一个字没有」。
//
// [localpatch:stage-batch-resink] 2026-12-15 主人把口径说完整：攒批才推（满 5 立刻、满 3 且
//   最新一条静满 2 小时、1～2 条先攒着），推完接着攒下一批；离开清单的那条按条从「念过」摘掉，
//   再沉下来还能进下一批。闸门在 stage-pending 里，这里只负责拼、记账。
function stagePendingPromptLine(pending = null, key = '', ownerQQ = '') {
  try {
    if (!pending || typeof pending.promptBlock !== 'function') return '';
    // [localpatch:stage-owner-only] 不是主人私聊：不拼、不记账。
    //   叫醒仍由 purposeTick 发给 private:<owner>，群聊和其他私聊不碰这份账。
    //   ownerQQ 由调用方传进来：cfg 是 main() 里的局部量，顶层函数看不见
    //   （armReviewCueV2 踩过同一个坑，见 review-cue-cfg）。
    const owner = String(ownerQQ ?? '').trim();
    if (!owner || String(key) !== `private:${owner}`) return '';
    const out = pending.promptBlock();
    const block = String(out?.text ?? '');
    // [localpatch:stage-pending-wake] 记账放在拼进去之后，不放在 promptBlock() 里。
    //   否则叫醒要等几秒才发出，到她真醒来时这段已经记成「念过」，叫醒等于空跑。
    if (block && typeof pending.markShown === 'function') {
      try { pending.markShown(out?.ids); } catch {}
    }
    if (!block) {
      // 静默也要留痕：pass 掉的原因（还没攒够 / 在等新的 / 念过了）比"没出现"有用。
      if (out?.reason && out.reason !== 'empty' && Date.now() - __stagePendingLogAt > 600000) {
        __stagePendingLogAt = Date.now();
        try { appendBridgeLog(`[分层] 清单这次不摆：${out.reason} key=${key}` + '\n'); } catch {}
      }
      return '';
    }
    // 注入了就留一行证据（10 分钟一条），不然「她到底看没看到」只能靠猜。
    //   带上 key：以前这行不带会话，群聊写进去的看着像私聊收到了。
    if (Date.now() - __stagePendingLogAt > 600000) {
      __stagePendingLogAt = Date.now();
      try { appendBridgeLog(`[分层] 挂起清单已写进她的提示词：${out.count} 条 / ${block.length} 字（${out.reason}）key=${key}` + '\n'); } catch {}
    }
    return `\n\n${block}`;
  } catch { return ''; }
}

function moodPromptLine() {
  const prev = readMoodState();
  if (!prev) return '';
  const now = Date.now();
  const next = decayMood(prev, now);
  if (next.intensity !== Number(prev.intensity) || next.emotion !== prev.emotion) writeMoodState(next);
  if (next.intensity < 25) return '';
  const sinceHours = Math.max(0, Math.round((now - (Date.parse(next.since) || now)) / 3600000));
  const age = sinceHours >= 24 ? Math.floor(sinceHours / 24) + ' 天了' : sinceHours >= 1 ? sinceHours + ' 小时了' : '刚起';
  const hint = MOOD_HINTS[next.emotion] || '';
  return '\n\n【此刻的心气】' + next.emotion + '（' + next.intensity + '/100，已经' + age + '）——' + hint + '。不用把情绪说出来，让它影响你怎么说就行。';
}
const STATE_FILE = path.join(STATE_DIR, 'sessions.json');
const ROLE_STATE_FILE = path.join(STATE_DIR, 'current-role.json');
const GROUP_POLICY_FILE = path.join(STATE_DIR, 'group-policy.json');
const LIMIT_MUTE_FILE = path.join(STATE_DIR, 'limit-mutes.json');
function readLimitMutes() {
  try { return JSON.parse(fs.readFileSync(LIMIT_MUTE_FILE, 'utf8')) || {}; } catch { return {}; }
}
function readBiliTimeoutMutes() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(COREECHO_DIR, 'bili.config.json'), 'utf8'));
    return Array.isArray(cfg?.notify?.timeoutMutes) ? cfg.notify.timeoutMutes.map(String) : [];
  } catch { return []; }
}
// [localpatch:review-cue-cfg] 会话收尾提示用的 review 段。
//   必须在顶层读：armReviewCueV2 是顶层函数，够不着 main() 里那份 cfg。
//   读 unified（桌面侧在调它），没有才退回仓库 config.json，和 loadConfig 里 promptBudget 的口径一致。
//   读失败给空对象——sessionCloseReviewCue 自己有 REVIEW_CUE 的默认值，空配置不会让提示消失。
function readUnifiedReviewConfig() {
  const pick = (file) => {
    const raw = readJsonSafe(file, null, false);
    const review = raw?.review;
    return (review && typeof review === 'object' && !Array.isArray(review)) ? review : null;
  };
  return pick(path.join(COREECHO_DIR, 'config.json')) ?? pick(path.join(ROOT, 'config.json')) ?? {};
}
const SLANG_FILE = path.join(STATE_DIR, 'slang.json');
const SLANG_SESSION_FILE = path.join(STATE_DIR, 'slang-session.json');const SOCIAL_V2_FILE = path.join(STATE_DIR, 'social-v2.json');
// 操作者为每个会话预写的「初始提示词」（见 main() 里的 initialPrompts）。
// 单独一个文件：它属于操作者配置，不能随 social-v2.json 的会话状态一起被重置清掉。
const INITIAL_PROMPTS_FILE = path.join(STATE_DIR, 'initial-prompts.json');
const STICKER_FILE = path.join(STATE_DIR, 'stickers.json');
const FEEDBACK_FILE = path.join(STATE_DIR, 'feedback.json');
const TOOL_LOG_FILE = path.join(STATE_DIR, 'tool-calls.jsonl');
const TOKEN_USAGE_FILE = path.join(STATE_DIR, 'token-usage.jsonl');
const ACTIVITY_LOG = path.join(STATE_DIR, 'qq-activity.log');
const BRIDGE_LOG = path.join(STATE_DIR, 'bridge.log');
// 合体插件（coreecho）用的单向文件：
//   · qq-public-feed.jsonl：只追加“允许群里的公开消息”，供 QQ→B站 脱敏记忆用。
//     私信永远不会写进来（handleIncoming 里只处理 kind === 'group'）。
const PUBLIC_FEED = path.join(STATE_DIR, 'qq-public-feed.jsonl');
// 记忆卡：插件宿主（DSH）是唯一写卡的人；桥接只追加 inbox + 读现成的 QQ 注入块。
// 位置必须和插件 paths.js 的 MEMORY_DIR 一致，否则会出现「卡在写、桥接读不到」。
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
// 插件（CoreEcho 宿主）与桥接共享的状态目录。
// 路径用桥接自己的 DSH_HOME 拼，别在 VM 测试里落到真实 ~/.dsh。
const COREECHO_DIR = path.join(DSH_HOME, 'coreecho');

// 本地自然日 key（YYYY-MM-DD）。原由 src/token-budget.js 导出；额度子系统移除后本地保留，
// 只服务「每日早安是否已发」这类按自然日判定的状态。
function localDayKey(now = Date.now()) {
  const d = new Date(Number(now));
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

// 本地自然日零点的时间戳（ms）。原由 src/token-guard.js 导出；删除后本地保留，
// 服务「/api/tokens/summary 默认按本地零点统计今天花费」这类按自然日过滤的查询。
function localDayStart(now = Date.now()) {
  const d = new Date(Number(now));
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
// 角色人格：桥接进程启动时解析一次当前角色。切换角色由插件完成「停桥接 → 换指针 → 启桥接」，
// 所以这里不需要在运行中动态换路径；任务开始后也只写自己捕获的这一份目录。
const ACTIVE_CHARACTER = readCurrentCharacter();
const CHARACTER_ID = ACTIVE_CHARACTER?.id ?? '';
const CHARACTER_EPOCH = Number(ACTIVE_CHARACTER?.epoch ?? 0);
const MEMORY_CARD_PATHS = resolveMemoryCardPaths(activeMemoryPaths().dir);
const MEMORY_CARD_GROUP_PROMPTS = path.join(path.dirname(MEMORY_CARD_PATHS.promptQq), 'memory-card-prompt-qq-groups.json');
const PLATFORM_STATE_DIR = activePlatformStateDir(STATE_DIR);
// 容量告警私聊节流（同一档 10 分钟内最多一条；插件侧还有 12 小时的同档节流）。
const memoryCardNotifyAt = new Map();

/**
 * 模式拼写的**唯一**归一入口（输入边界）。
 *
 * `simulation` 是规范名（QSH_PLAN.md §2.1：对用户只暴露 `closed-agent` / `simulation`），
 * `chat` / `reserved` / `reserved2` 是历史拼写 —— 必须继续被**接受**（线上桥接持久化的全局值
 * 就是 `reserved2`），但进程内部一律用历史拼写存储与比较：`currentMode === 'reserved2'` 这类
 * 判断遍布发送闸门、定时器与 preset 解析，把规范名直接塞进 `currentMode` 会让它们全部变成假。
 *
 * 旧写法是 `VALID_MODES = ['chat','closed-agent','reserved','reserved2']`，控制台那处还抄了
 * 一份同样的字面量数组。后果是：在 DSH 设置或 `state/mode.json` 里写 `simulation` 会被**静默
 * 忽略**，`currentMode` 保持上一次的值（进程刚起来时是 `chat`，即一代仿真 —— preset 与工具面
 * 都和二代不同，`v2ToolEnabled` 之类的闸门也不生效）。用户以为切到了仿真，实际跑的是另一套，
 * 而且没有任何日志。规范名与历史名必须在这里收敛成同一个内部值。
 */
const MODE_INPUT_ALIASES = Object.freeze({
  chat: 'chat',
  reserved: 'reserved',
  reserved2: 'reserved2',
  simulation: 'reserved2',
  'closed-agent': 'closed-agent'
});
/** 内部合法模式集合（由别名表派生，避免"两份名单各自漂移"）。 */
const VALID_MODES = Object.freeze([...new Set(Object.values(MODE_INPUT_ALIASES))]);

/** 输入侧归一：返回内部拼写；无法识别返回 null，由调用方 fail-closed。 */
function normalizeModeInput(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  return Object.prototype.hasOwnProperty.call(MODE_INPUT_ALIASES, key) ? MODE_INPUT_ALIASES[key] : null;
}

/**
 * 从 DSH `settings.describe` 的一个命名空间里读某个键，**user 层优先、value 回退**。
 *
 * 为什么不能只读 `value`：DSH 0.2.0-rc.2 的 `settings/update` 写入的是 user 层
 * （profile patch 的显式 config），当次进程内 `describe().value`（取自插件 fiber 的
 * 运行配置）**不会更新**，要重启 DSH 才变。控制台切模式后 5 秒一次的 `refreshMode()`
 * 会读回旧 `value`，把刚选的模式改回去（issue #22，实测复现）。
 * 写哪读哪：`user` 里有显式值就用它，否则回退 `value`（从没写过时 `user` 是空对象，
 * 老行为不变；DSH 以后修好热更新也继续正确）。
 */
function settingFromDshNamespace(ns, key) {
  if (!ns || typeof ns !== 'object') return undefined;
  for (const layer of [ns.user, ns.value]) {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) continue;
    if (Object.prototype.hasOwnProperty.call(layer, key) && layer[key] !== undefined) {
      const value = layer[key];
      return value && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value;
    }
  }
  return undefined;
}

// 读取 JSON 文件并容错：Windows 下常见 UTF-8 BOM（\uFEFF）会令 JSON.parse 失败。
// required=true 时文件缺失或解析失败直接抛错（用于启动必需配置，fail-fast）。
function readJsonSafe(file, fallback, required = false) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch (error) {
    if (required) throw new Error(`配置文件读取/解析失败：${file}（${error?.message ?? error}）`);
    return fallback;
  }
}

/**
 * 读取 config.json，并保证拿到一个**可安全改写的普通对象**。
 *
 * 为什么不是 `readJsonSafe(file, null, true) ?? {}`：控制台这些端点都是
 * 「读整份 config → 改一个字段 → 原子写回」。JSON.parse 对字面量 `null` 是**成功**的，
 * 于是 `file` 可能是 null：`file.socialV2` 直接 TypeError（保存接口 500，且错误信息
 * 完全指不出"配置文件顶层是 null"）；而用 `?? {}` 兜底更糟 —— 回写会把整份配置替换成
 * 只含本次提交字段的新对象，用户的白名单、令牌、模式全被抹掉。
 * 所以：不是普通对象就抛错，让调用方的 try/catch 返回 500（与各端点注释里
 * "配置文件损坏时直接 500，绝不回写" 的既有约定一致）。
 */
function readConfigObject(file) {
  const parsed = readJsonSafe(file, null, true);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? '数组' : typeof parsed;
    throw new Error(`config.json 顶层不是对象（实际是 ${kind}），已拒绝改写以免覆盖整份配置：${file}`);
  }
  return parsed;
}

/**
 * 原子替换：`fs.renameSync` 覆盖一个「正被别人打开」的目标，在 Windows 上会抛 EPERM
 * （Defender / 编辑器 / 资源管理器预览 / 云同步都可能在这个窗口里碰它）。
 * 实测本机可复现。这里退避重试几次；实在不行才抛，让调用方决定怎么提示。
 */
function renameWithRetry(from, to, attempts = 4) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (error?.code !== 'EPERM' && error?.code !== 'EBUSY' && error?.code !== 'EACCES') throw error;
      // 同步忙等一小会儿：调用点大多在启动/收尾路径，不值得为它改成异步。
      try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (i + 1)); } catch {}
    }
  }
  throw lastError;
}

// 原子写 JSON 文件：先写唯一临时文件再 rename，避免进程中断写坏配置，也避免固定临时名被并发/符号链接攻击利用。
function atomicWriteJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameWithRetry(tmp, file);
  } catch (error) {
    // 失败时别把随机名临时文件留在 state/ 里当垃圾。
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}

// 原子写文本文件。
function atomicWriteText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    renameWithRetry(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}

// 控制台鉴权 token：未配置时自动生成并持久化到 state/console-token，避免默认无鉴权。
function loadOrCreateConsoleToken() {
  const tokenFile = path.join(STATE_DIR, 'console-token');
  try {
    const existing = fs.readFileSync(tokenFile, 'utf8').trim();
    if (existing) return existing;
  } catch {}
  const token = crypto.randomBytes(24).toString('hex');
  atomicWriteText(tokenFile, token);
  return token;
}

/**
 * 收紧 state/ 的访问权限。
 *
 * **Windows 上 `mode: 0o600` 是空操作**（实测：chmod 之后 ACL 不变），文件继承父目录 ACL ——
 * 本机 state/console-token 实测为 `NT AUTHORITY\Authenticated Users:(M)`，也就是任何能登录
 * 这台机器的用户都能读走控制台令牌、Snowluma accessToken、各会话 agentToken 和全部 QQ 聊天记录。
 * 这里用 icacls 切断 state/ 的继承链，只保留「当前用户 + SYSTEM + Administrators」。
 *
 * ⚠️ 具体实现已抽到 `src/state-acl.mjs`（与 scripts/harden-state-acl.mjs 共用同一份）。
 * 这里原本自带一份**会破坏数据**的实现：
 *   · `icacls DIR /inheritance:r /grant:r "u:(OI)(CI)F" /T` —— (OI)(CI) 是目录专用标志，
 *     套到 /T 展开的文件上会失败，而 /inheritance:r 已摘掉文件的继承 ACE，净结果是
 *     **子文件 DACL 被清空、连属主都读不了**（实测 state/ 下 50 个文件变空，桥接读不到
 *     自己的控制台令牌）；启动日志只报「未能收紧」，看不出已经造成破坏。
 *   · 回读自检用 `/\(I\)/` 扫全文，而 DSH 沙箱的 Low 完整性标签行永远带 (I) ——
 *     于是「已收紧」被误判成「未收紧」，**每次启动都重跑一遍那个破坏性命令**。
 * 两处逻辑各写一份正是漂移的根源，故合并。失败时不能只说"可能可读"就完事，
 * 要给出一条**安全**的可复制命令，并把结果回报到控制台（/api/security 的 stateDirHardened）。
 * 宁可明确报"没做成"，也不要假装已经安全。
 */
function hardenStateDirAcl() {
  const result = hardenDir(STATE_DIR);
  if (result.ok) {
    stateDirHardened = true;
    return;
  }
  stateDirHardened = false;
  if (process.platform !== 'win32') {
    log(`⚠️ 收紧 state/ 权限失败（chmod 700）：${result.detail}`);
    return;
  }
  log('⚠️ 未能收紧 state/ 目录权限：本机任何已登录用户都可能读到控制台令牌与 QQ 聊天记录。');
  log(`   原因：${String(result.detail).slice(0, 300)}`);
  log('   改 ACL 需要管理员权限。请用**管理员身份**打开终端后执行下面这几条命令（或在控制台「访问与安全」页点按钮）：');
  log(`   ${manualDirCommand(STATE_DIR)}`);
}

function readActivityTail(n) {
  try {
    const raw = fs.readFileSync(ACTIVITY_LOG, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    return lines.slice(-n).join('\n');
  } catch {
    return '';
  }
}

function listRoles() {
  try {
    return fs.readdirSync(path.join(ROOT, 'roles'))
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .map((f) => f.slice(0, -3))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  } catch {
    return [];
  }
}

// ── 人格文件读写 ────────────────────────────────────────────────────────────
// 人格提示词 = roles/<名称>.md，由桥接在每条消息前注入（热生效，无需重启 DSH）。
const ROLES_DIR = path.join(ROOT, 'roles');
const ROLE_NAME_MAX = 40;
const ROLE_CONTENT_MAX_BYTES = 64 * 1024;
// 注入上限：**按模式筛完小节之后**再截断，避免另一模式的专属内容白白占掉预算。
// 默认 6000（沿用历史值，是每条约 4~6k token 的成本护栏），可用 config.json 的
// role.maxInjectChars 调整（1000~20000）；启动时由 applyRoleInjectLimit() 写入。
const ROLE_INJECT_MAX_CHARS_DEFAULT = 6000;
let roleInjectMaxChars = ROLE_INJECT_MAX_CHARS_DEFAULT;
function applyRoleInjectLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return ROLE_INJECT_MAX_CHARS_DEFAULT;
  return Math.min(20000, Math.max(1000, Math.round(n)));
}
const ROLE_RESERVED_NAMES = new Set(['README']);
// Windows 保留设备名：roles/CON.md 这类路径会被系统当成设备而不是文件，
// 写入会失败甚至挂起，因此在人格名层面直接拒绝。
const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

function roleFilePath(name) {
  return path.join(ROLES_DIR, name + '.md');
}

function firstMeaningfulLine(content) {
  for (const line of String(content ?? '').split('\n')) {
    const t = line.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim();
    if (t) return t.slice(0, 80);
  }
  return '';
}

function roleWarnings(content, mode = 'v2') {
  const text = String(content ?? '');
  const warnings = [];
  const stats = roleCharStats(text);
  const injected = mode === 'v1' ? stats.v1 : stats.v2;
  if (injected > roleInjectMaxChars) {
    warnings.push(`超出注入上限：当前模式实际注入 ${injected} 字符，只有前 ${roleInjectMaxChars} 字符会进入提示词（可在配置里调 role.maxInjectChars）`);
  }
  // 只在「没有用模式标记分开」的小节上提示兜底过滤，避免对已正确标记的卡片误报。
  const untagged = parseRoleSections(text)
    .filter((section) => section.mode === 'all')
    .map((section) => section.lines.join('\n'))
    .join('\n');
  if (GEN1_ROLE_LINE_RE.test(untagged)) {
    warnings.push('未标记的小节里含一代仿真专用指令（[SILENT] / 空格分句 / 自动转发…），二代下这些行会被兜底过滤——建议把它们移到带 〔一代〕 标记的小节里');
  }
  if (/回复示例/.test(untagged) && /[\u4e00-\u9fff]\s+[\u4e00-\u9fff]/.test(untagged)) {
    warnings.push('“回复示例”节里的中文空格会被自动改写成逗号（二代不用空格分条），建议直接写逗号，或把该节标记为 〔一代〕');
  }
  return warnings;
}

function roleSummaries() {
  return listRoles().map((name) => {
    const file = roleFilePath(name);
    try {
      const stat = fs.statSync(file);
      const content = fs.readFileSync(file, 'utf8');
      const stats = roleCharStats(content);
      return {
        name,
        bytes: stat.size,
        chars: content.length,
        lines: content.split('\n').length,
        mtime: stat.mtimeMs,
        excerpt: firstMeaningfulLine(content),
        // 两种模式各自实际会注入多少（已按 〔一代〕/〔二代〕 标记筛过）
        injectedV1: Math.min(stats.v1, roleInjectMaxChars),
        injectedV2: Math.min(stats.v2, roleInjectMaxChars),
        charsV1: stats.v1,
        charsV2: stats.v2,
        hasModeTags: stats.v1Only > 0 || stats.v2Only > 0,
        truncated: stats.v1 > roleInjectMaxChars || stats.v2 > roleInjectMaxChars,
        warnings: roleWarnings(content).length,
      };
    } catch {
      return { name, bytes: 0, chars: 0, lines: 0, mtime: 0, excerpt: '', injectedV1: 0, injectedV2: 0, charsV1: 0, charsV2: 0, hasModeTags: false, truncated: false, warnings: 0 };
    }
  });
}

function validateRoleName(raw) {
  const name = sanitizeRoleName(raw);
  if (!name) throw new Error('人格名不能为空（仅限中文 / 字母 / 数字 / 横线）');
  if (name.length > ROLE_NAME_MAX) throw new Error(`人格名过长（最多 ${ROLE_NAME_MAX} 字）`);
  if (ROLE_RESERVED_NAMES.has(name)) throw new Error(`「${name}」是保留名称`);
  if (WINDOWS_RESERVED_NAMES.has(name.toUpperCase())) throw new Error(`「${name}」是系统保留名称（Windows 设备名），请换一个`);
  return name;
}

function validateRoleContent(raw) {
  const content = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!content) throw new Error('人格内容不能为空');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > ROLE_CONTENT_MAX_BYTES) {
    throw new Error(`人格内容过长（${(bytes / 1024).toFixed(1)} KB，上限 ${ROLE_CONTENT_MAX_BYTES / 1024} KB）`);
  }
  return content;
}

function readRoleContent(name) {
  return fs.readFileSync(roleFilePath(name), 'utf8');
}

function writeRoleContent(name, content) {
  fs.mkdirSync(ROLES_DIR, { recursive: true });
  atomicWriteText(roleFilePath(name), content + (content.endsWith('\n') ? '' : '\n'));
}

// ── 二代仿真预设提示词（「仿真」层）────────────────────────────────────────
// 与「人格」层的边界：
//   仿真提示词 = 预设内置，规定 AI 怎么调工具、怎么参与群聊（行为与协议）
//   人格提示词 = roles/<名称>.md，规定 AI 是谁、什么性格（人设与语气）
// 仿真层改完需要重启 DSH 才生效（preset 由 DSH 在会话创建时装配）；
// 人格层由桥接每条消息注入，保存即生效。
// 两代仿真各自有独立的预设提示词：一代 qq-chat（空格分条 / [SILENT]），
// 二代 qq-chat-v2（一切皆工具）。控制台可分别查看与修改。
const PRESET_NAMES = { v1: 'qq-chat', v2: 'qq-chat-v2' };
const PRESET_BACKUP_DIR = path.join(STATE_DIR, 'preset-backups');
const PRESET_BACKUP_KEEP = 10;

/**
 * 控制台的 preset 参数校验：只接受本项目这两个预置名（缺省 = 二代）。
 *
 * 为什么必须在拼路径**之前**校验：main() 里的 resolvePresetName() 在「DSH preset 清单为空」
 * （DSH 还没连上 / 正在启动）时会把调用方给的字符串**原样返回**。那四个 preset 控制台路由
 * 都拿它去 path.join(ROOT, 'dsh', 'agent-presets', name, 'agent.cordis.yml')，
 * 于是 `preset=..\..\..\x` 会读写/备份 <x>/agent.cordis.yml，越出仓库。
 * 返回 null 由调用方回 400。
 */
function knownPresetName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) return PRESET_NAMES.v2;
  return Object.values(PRESET_NAMES).includes(name) ? name : null;
}

function presetSourceYaml(name) {
  return path.join(ROOT, 'dsh', 'agent-presets', name, 'agent.cordis.yml');
}

function dshHomeDir() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function installedPresetYaml(name) {
  return path.join(dshHomeDir(), '.agent-presets', name, 'agent.cordis.yml');
}

// 这里**没有**模块级的 resolvePresetName —— 曾经有一个，但它被 main() 内部同名函数完全遮蔽
// （函数声明提升到 main 作用域，main 里所有调用点都落到内部那个），是纯死代码。
// 而且它的语义是错的：未知名字静默回退到 qq-chat-v2，等于 fail-OPEN —— 一旦哪天有人把它
// "复活"成真正生效的实现，群聊会话就会在 preset 清单校验失败时照样建起来。
// 真正在用的那个（main() 内，带 strict 开关）在名字不可用时返回 '' 让调用方拒绝建会话。
// 同理不再保留 PRESET_NAME_SET：它只服务于那个死函数，留着只会诱惑下一个人去用它。

function readPresetPromptText(name) {
  const file = presetSourceYaml(name);
  if (!fs.existsSync(file)) throw new Error(`找不到预设文件 ${path.relative(ROOT, file)}`);
  const text = fs.readFileSync(file, 'utf8');
  const prefix = extractPresetPrefix(text);
  if (prefix === null) throw new Error('预设里找不到 persona.prefix（结构可能已变化）');
  return { text, prefix };
}

// 备份文件名带上预设名：两个预设的主文件名都叫 agent.cordis.yml，
// 不加前缀会让「还原」列到另一个预设的备份。
function presetBackupPrefix(name) {
  return `${name}.${path.basename(presetSourceYaml(name))}`;
}

function backupPresetFile(name) {
  const file = presetSourceYaml(name);
  if (!fs.existsSync(file)) return null;
  fs.mkdirSync(PRESET_BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(PRESET_BACKUP_DIR, `${presetBackupPrefix(name)}.${stamp}`);
  fs.copyFileSync(file, dest);
  const prefix = presetBackupPrefix(name) + '.';
  const backups = fs.readdirSync(PRESET_BACKUP_DIR).filter((f) => f.startsWith(prefix)).sort();
  for (const stale of backups.slice(0, Math.max(0, backups.length - PRESET_BACKUP_KEEP))) {
    try { fs.rmSync(path.join(PRESET_BACKUP_DIR, stale)); } catch {}
  }
  return dest;
}

function listPresetBackups(name) {
  try {
    const prefix = presetBackupPrefix(name) + '.';
    return fs.readdirSync(PRESET_BACKUP_DIR)
      .filter((f) => f.startsWith(prefix))
      .sort().reverse()
      .map((f) => ({ file: f, mtime: fs.statSync(path.join(PRESET_BACKUP_DIR, f)).mtimeMs }));
  } catch {
    return [];
  }
}

function presetStatus(name) {
  // 只回传控制台需要的信息：不回传 DSH_HOME / 安装副本的绝对路径，减少无谓的信息暴露
  // （路径已经写在服务端日志里，排查时看日志即可）。
  return {
    preset: name,
    label: name === PRESET_NAMES.v1 ? '一代仿真（reserved）' : '二代仿真（reserved2）',
    sourceFile: path.relative(ROOT, presetSourceYaml(name)),
    installed: fs.existsSync(installedPresetYaml(name)),
    requiresRestart: true,
  };
}

// 回复审计：agent 回复若命中以下特征（本机路径/凭据），硬性拦截不发送。
// 宁可误拦，不可泄露。
// 社交模式“静默标记”：模型输出该标记时，桥接不把内容发到 QQ。
// 用于让 AI 在“不想接话/潜水”时有合法沉默出口，而不是写“（内心戏）”被当成消息发出去。
const SILENT_MARKER = '[SILENT]';
function isSilentMarker(text) {
  return /^\s*\[SILENT\]\s*$/i.test(String(text ?? '').trim());
}

// DSH MCP 发送类工具：一旦 AI 在回合里调用过这些工具，说明消息已经由工具发出，
// 桥接应跳过该回合的自动转发，避免“工具发一条 + 自动转发一条”的重复。
const SEND_TOOL_RE = /^mcp__snowluma__qq_(send_group_message|send_private_message|reply|send_burst|send_message)$/;
function isSendToolName(name) {
  return SEND_TOOL_RE.test(String(name ?? ''));
}

// 分句规则提示：真人聊天不会主动用空格，因此空格被桥接当作“分条信号”。
// 中英文/数字之间的空格同样会分条，所以不想分条就不要加空格。
const SPACE_SPLIT_HINT = '想分多条消息时用空格分隔；不想分条就不要加空格，用标点连接。注意：中英文/数字之间的空格也会被当作分条信号。';
// 群聊指向性提示：引用/回复段表示“这句话是在对被引用的人说”，避免 AI 把群友之间的对话误当成指向自己。
const DIRECTION_HINT = '注意：消息里的 [引用 某人：...] 表示这句话是在回应被引用的人；引用的是你的消息才是在找你，引用别人时别默认是在找你。';

// 已知的二代 agent token 集合：日志/活动/出站文本统一脱敏，防止令牌被模型泄露到 QQ。
const KNOWN_AGENT_TOKENS = new Set();

// 会话 → 该会话「当前代 + 上一代」agentToken 的索引（见 rememberAgentToken）。
//
// 为什么必须有这份索引：retireSession() 每次轮换 token 都会把**新** token 塞进
// KNOWN_AGENT_TOKENS，而 reconcileSessionPolicies() 在**任何**策略变化（切模式、改白名单、
// preset 清单变动）时都会退役全部会话 —— 于是每切一次模式，每个会话就在集合里永久多留一个
// token，且只有 /reset、/api/session/reset、/api/socialV2/reset 会删。集合只增不减，而
// redactSensitiveText()（每写一行日志）和 redactKnownTokensOnly()/onebotSend()（每条出站消息）
// 都要先复制整个集合再线性扫，长期运行后这两条热路径会被拖垮。
//
// 选择「按会话替换」而不是硬性 LRU 上限：硬上限在会话多的时候会淘汰掉**仍然有效**的 token，
// 那等于把活令牌漏到 QQ，属于削弱安全边界。按会话记账时集合大小 ≈ 会话数 × 2，且每个会话
// 一定保留当前代（活令牌必然可脱敏）与上一代（模型上下文里最可能残留的那一个）；会话被删除
// 时用 forgetAgentToken() 整体摘除。第三代已经在两次轮换之前，不可能还在上下文里，直接丢弃。
const CONVERSATION_TOKENS = new Map();
const MAX_KNOWN_AGENT_TOKENS = 512;

/**
 * 记录某会话的当前 agentToken：丢掉它两代之前的旧 token，避免集合无界增长。
 * 另加一层上限兜底（防止异常路径下会话 key 无界增多），淘汰顺序是「先扔非活代」。
 */
function rememberAgentToken(key, token) {
  const tk = String(token ?? '');
  if (!tk) return;
  const prev = CONVERSATION_TOKENS.get(key);
  if (prev && prev[0] === tk) return;
  const next = prev ? [tk, prev[0]] : [tk];
  if (prev && prev[1]) KNOWN_AGENT_TOKENS.delete(prev[1]);
  CONVERSATION_TOKENS.set(key, next);
  KNOWN_AGENT_TOKENS.add(tk);
  if (KNOWN_AGENT_TOKENS.size > MAX_KNOWN_AGENT_TOKENS) {
    // 只淘汰已经不属于任何会话**当前代**的 token（即更早的旧代）。
    // 当前代一个都不能丢：脱敏漏掉活令牌就是把令牌发到 QQ，比内存占用严重得多。
    const live = new Set([...CONVERSATION_TOKENS.values()].map((pair) => pair[0]));
    for (const old of [...KNOWN_AGENT_TOKENS]) {
      if (KNOWN_AGENT_TOKENS.size <= MAX_KNOWN_AGENT_TOKENS) break;
      if (!live.has(old)) KNOWN_AGENT_TOKENS.delete(old);
    }
  }
}

/** 会话被彻底移除（重置/清空工作区/退订）时，连同它的 token 一起从脱敏集合摘掉。 */
function forgetAgentToken(key) {
  const prev = CONVERSATION_TOKENS.get(key);
  if (!prev) return;
  for (const tk of prev) KNOWN_AGENT_TOKENS.delete(tk);
  CONVERSATION_TOKENS.delete(key);
}

// 读取 DSH 模型能力的在途 Promise：withTimeout 只做 Promise.race，不会取消底层 RPC，
// 因此并发刷新会各自留下一个不可取消的请求。这里做去重，同一时刻只发一个。
let modelCatalogInFlight = null;
// DSH 思考强度（reasoningEffort）热切换代号。
// 控制台改强度后递增它，让已在运行的会话在下一条消息重新 selectModel；
// 放在模块级是为了不依赖 main() 内部声明的执行顺序（避免 TDZ）。
let modelSelectionEpoch = 0;
// DeepSeek provider 明确支持的取值（见 dsh-llm-deepseek：其它值会抛 UNSUPPORTED_REASONING_EFFORT）。
// 'off' 虽然合法（关闭思考），但 QQ 聊天助手依赖思考，控制台不提供该档。
const REASONING_EFFORT_OPTIONS = ['low', 'high', 'max'];
const REASONING_EFFORT_DEFAULT = 'max';
function normalizeReasoningEffort(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (!REASONING_EFFORT_OPTIONS.includes(v)) {
    throw new Error(`思考强度只能是 ${REASONING_EFFORT_OPTIONS.join(' / ')}`);
  }
  return v;
}

// 模型选择证据链：requested（配置已保存）→ lastApply（DSH selectModel 回执）→ lastUsed（model/selection 事件）。
// 只有 selectModel 返回 selected 才算“DSH 已接受”，不能把配置回显当成已加载。
const MODEL_STATUS_FILE = path.join(STATE_DIR, 'model-status.json');
function readModelStatus() {
  try {
    const raw = JSON.parse(fs.readFileSync(MODEL_STATUS_FILE, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
let modelStatusState = { ...readModelStatus(), bootAt: new Date().toISOString() };
function patchModelStatus(patch = {}) {
  modelStatusState = {
    ...modelStatusState,
    ...patch,
    sessions: { ...(modelStatusState.sessions ?? {}), ...(patch.sessions ?? {}) },
    updatedAt: new Date().toISOString(),
  };
  try { atomicWriteJson(MODEL_STATUS_FILE, modelStatusState); } catch {}
  return modelStatusState;
}
function recordModelRequested(requested = {}) {
  return patchModelStatus({
    requested: { ...requested, at: new Date().toISOString() },
    pending: true,
    lastError: null,
  });
}
function recordModelApplied({ ok, sessionId, selected = null, error = '', code = '', requested = null } = {}) {
  const apply = {
    ok: ok === true,
    sessionId: String(sessionId ?? ''),
    selected: selected && typeof selected === 'object' ? selected : null,
    error: String(error ?? ''),
    code: String(code ?? ''),
    at: new Date().toISOString(),
    evidence: 'session.selectModel',
  };
  const sessions = {};
  if (apply.sessionId) sessions[apply.sessionId] = { ...(modelStatusState.sessions?.[apply.sessionId] ?? {}), lastApply: apply };
  return patchModelStatus({
    lastApply: apply,
    lastError: apply.ok ? null : (apply.error || '模型应用失败'),
    pending: false,
    requested: requested ?? modelStatusState.requested,
    sessions,
  });
}
function recordModelUsed(sessionId, data = {}) {
  const used = {
    sessionId: String(sessionId ?? ''),
    provider: String(data?.provider ?? ''),
    model: String(data?.model ?? data?.usage?.model ?? ''),
    reasoningEffort: String(data?.reasoningEffort ?? data?.effort ?? ''),
    at: new Date().toISOString(),
    evidence: 'model/selection',
  };
  if (!used.model) return modelStatusState;
  const sessions = {};
  if (used.sessionId) sessions[used.sessionId] = { ...(modelStatusState.sessions?.[used.sessionId] ?? {}), lastUsed: used };
  return patchModelStatus({ lastUsed: used, sessions });
}

// 敏感文本脱敏：把 SENSITIVE_RE 命中的片段替换为 ***，供日志/反馈/活动记录写入前使用。
// SENSITIVE_RE 未带 g 标志，这里动态补 g 以替换所有命中片段。
function redactSensitiveText(text) {
  let raw = String(text ?? '');
  try {
    const flags = SENSITIVE_RE.flags.includes('g') ? SENSITIVE_RE.flags : SENSITIVE_RE.flags + 'g';
    raw = raw.replace(new RegExp(SENSITIVE_RE.source, flags), '***');
    raw = raw.replace(new RegExp(SECRET_TOKEN_RE.source, 'g'), '***');
  } catch {}
  for (const token of KNOWN_AGENT_TOKENS) {
    if (token && raw.includes(token)) raw = raw.split(token).join('***');
  }
  return raw;
}

// 防止底层网关把文本中的 [CQ: 当作 CQ 码解析：替换为全角冒号。
function escapeCqText(text) {
  return String(text ?? '').replace(/\[CQ:/gi, '[CQ：');
}

// 兼容模型把单条消息序列化成 JSON 字符串的情况，例如 "\"你好\"" → "你好"。
function unquoteJsonString(value) {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if (t.startsWith('"')) {
    try {
      const parsed = JSON.parse(t);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  return value;
}

// QQ 活动日志：每次收发都追加一行，供 WebUI 侧 agent 汇报 QQ 动态。
const appendActivityLog = createCappedLogger(ACTIVITY_LOG, 500);
function appendActivity(line) {
  // 本地时间：此前用 toISOString() 写的是 UTC，日志时间与本地时间差 8 小时，排查时对不上。
  appendActivityLog(`[${localClock()}] ${redactSensitiveText(String(line).replace(/[\r\n]+/g, ' '))}\n`);
}

// ── 合体插件：公开群消息单向日志（QQ → B站 记忆的唯一来源）────────────────────
// 只记录「已经通过白名单/模式闸门、且不是私信」的群消息。合体插件的隐私闸门再从这里
// 做二次过滤（密钥/手机号/地址/私信话题/QQ号一律剔除）。桥接本身不做语义判断，只守住
// “绝不写私信”这条结构性边界。
const appendPublicFeedLog = createCappedLogger(PUBLIC_FEED, 5000);
function appendPublicFeed(entry) {
  try {
    const text = redactSensitiveText(String(entry?.text ?? '').replace(/[\r\n]+/g, ' ').trim()).slice(0, 1200);
    if (!text) return;
    appendPublicFeedLog(`${JSON.stringify({
      at: new Date().toISOString(),
      groupId: String(entry.groupId ?? ''),
      senderId: String(entry.senderId ?? ''),
      senderName: String(entry.senderName ?? '').slice(0, 60),
      isOwner: entry.isOwner === true,
      text,
    })}\n`);
  } catch {}
}

// 读取角色/模式状态：{"role": "傲娇助手", "mode": "active"|"silent"}
// 角色人格系统激活时，角色名以当前角色为准；mode 仍由这里保存（与角色无关）。
function readRoleState() {
  const base = readJsonSafe(ROLE_STATE_FILE, { role: null, mode: 'active' });
  const cur = readCurrentCharacter();
  if (cur) return { ...base, role: cur.name, characterId: cur.id, epoch: cur.epoch };
  return base;
}
function writeRoleState(role, mode) {
  atomicWriteJson(ROLE_STATE_FILE, { role: role ?? null, mode: mode ?? 'active' });
}
function sanitizeRoleName(name) {
  return String(name ?? '').replace(/[^\w\u4e00-\u9fff-]/g, '');
}

// 管理员 QQ（ownerQQ）规范化：空值=未设置；必须是正整数 QQ 号。
function normalizeOwnerQQ(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (!/^\d+$/.test(s)) throw new Error('ownerQQ 必须是 QQ 号（正整数）');
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error('ownerQQ 必须是 QQ 号（正整数）');
  return n;
}

// 白名单/黑名单值规范化：只接受字符串或数字数组，非数组按空列表处理（fail-closed 语义由调用方决定）。
function normalizeIdList(value) {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v).trim()).filter((v) => /^\d+$/.test(v));
}

// ── 配置 ────────────────────────────────────────────────────────────────────
function loadConfig() {
  const p = path.join(ROOT, 'config.json');
  const file = readJsonSafe(p, null, true);
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error(`配置格式错误：${p}`);
  // [localpatch:config-passthrough] 新增的功能段必须在这里逐段列出来，否则 config.json 里写了
  // 也等于没写 —— 下面 cfg 是**白名单构造**（不是 {...file} 展开），漏列的段读出来永远是 undefined。
  // 2026-12-10 实测踩坑：config.json 写了 review.enabled=true，但 cfg.review 是 undefined，
  // 于是 reviewPromptBlock() 永远返回空串，表现成「锚点+候选不出现」，看起来像接线坏了。
  // 同一个坑还埋着 promptBudget（预算开关）、core.wakeRhythm（发言节奏 shadow）。
  const passthrough = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const cfg = {
    dsh: {
      baseUrl: 'http://127.0.0.1:3080',
      provider: 'deepseek-official',
      // 多模态模型：DeepSeek-V41-Flash（DSH 模型目录里 inputModalities 含 image）。
      // 旧默认 deepseek-v4-flash-vision-exp 已被取代；config.json 未配置时用此兜底。
      model: 'deepseek-flash',
      reasoningEffort: 'max',
      // 跟随 DSH 的默认模型（session.modelCatalog.default，也就是 agentDefaultModel 的当前值）。
      // 开着的话 QQ 聊天 / QQ 黑话学习都用这份默认；关掉则用下面的 provider/model 写死。
      followDefaultModel: true,
      // 兼容新版 DSH 的 API 鉴权：如果 DSH 升级后要求非浏览器客户端带 token，
      // 在这里配置 token；默认走 Authorization: Bearer <token>。
      authToken: '',
      authHeader: 'authorization',
      authPrefix: 'Bearer',
      // 是否允许把 DSH launch token 发往非回环地址（默认 false：那是进程启动凭据）
      allowRemote: false,
      ...(file.dsh ?? {})
    },
    snowluma: { wsUrl: 'ws://127.0.0.1:3001', accessToken: '', ...(file.snowluma ?? {}) },
    // 空 => 每个会话在 state/agents/<key> 下建独立工作目录
    sessionCwd: file.sessionCwd ?? '',
    agentPreset: file.agentPreset ?? 'qq-chat',
    workspaceTitle: file.workspaceTitle ?? 'QQ 聊天',
    ownerQQ: normalizeOwnerQQ(file.ownerQQ),
    // 管理员身份（QQ ⇄ B站 同一个人）的投影：由合体插件在保存时写入；
    // 旧配置没有这一段时 adminFromQqConfig 会回退到 ownerQQ。
    admin: file.admin && typeof file.admin === 'object' && !Array.isArray(file.admin) ? file.admin : null,
    allow: {
      private: normalizeIdList(file.allow?.private ?? file.allow?.privates ?? []),
      groups: normalizeIdList(file.allow?.groups ?? file.allow?.group ?? [])
    },
    deny: {
      // 人的黑名单（2026-10-23）：无论私聊还是哪个群，这个 QQ 号发来的消息一律不响应。
      // 与 private / groups 的区别：那两条按「会话」拦（会话本身进不来），这条按「人」拦
      // （会话仍在白名单里，只是这个人不触发、不进上下文）。见 senderBlocked()。
      users: [...new Set(normalizeIdList(file.deny?.users ?? file.deny?.people ?? file.deny?.persons ?? []))],
      private: normalizeIdList(file.deny?.private ?? file.deny?.privates ?? []),
      groups: normalizeIdList(file.deny?.groups ?? file.deny?.group ?? [])
    },
    // 私聊/群聊均未配置白名单时是否放行所有（true 时启动会打警告）
    allowAllWhenEmpty: file.allowAllWhenEmpty === true,
    ackMessage: file.ackMessage ?? '🤔 收到，正在思考…',
    sendDelayMs: file.sendDelayMs ?? 300,
    questionTimeoutMs: file.questionTimeoutMs ?? 5 * 60 * 1000,
    consolePort: file.consolePort ?? 3100,
    consoleToken: file.consoleToken ?? '',
    // 价目表覆盖项（可选）。留空即用 src/model-prices.js 的官方默认价。
    pricing: file.pricing ?? null,
    security: {
      interceptNotify: true,
      ...(file.security ?? {})
    },
    // QQ 群「鱼群保护」：多个同类 bot 同群时避免集体刷屏（设置页可关）。
    fishGuard: normalizeQqFishGuard(file.fishGuard),
    slang: {
      enabled: true,
      extractMinMessages: 10,
      extractCooldownMs: 5 * 60 * 1000,
      inferenceThresholds: [2, 4, 8],
      injectMax: 8,
      learnerPreset: 'qq-chat',
      workspaceTitle: 'QQ 黑话学习',
      autoResearch: true,
      ...(file.slang ?? {})
    },
    social: {
      enabled: true,
      // 启动阶段（观望）
      triggerProbability: 0.1,        // 普通消息触发进入活跃的概率
      contextWindow: 20,              // 触发/活跃回复时附带的上下文条数
      // 活跃阶段（对话进行中）
      activeCheckMinMs: 10 * 1000,    // 活跃期检测间隔范围（当前控制台保存值）
      activeCheckMaxMs: 30 * 1000,
      activeReplyDelayMinMs: 2 * 1000, // 活跃期回复延迟范围（当前控制台保存值）
      activeReplyDelayMaxMs: 8 * 1000,
      // 活跃超时主动退出（防止活跃群中一直保持活跃）
      activeDurationEnabled: true,     // 总开关：是否启用“活跃超过时长后主动收尾退场”
      activeDurationMinMs: 15 * 60 * 1000, // 活跃状态最长持续时间下限（进入活跃那一刻起算，分钟）
      activeDurationMaxMs: 30 * 60 * 1000, // 活跃状态最长持续时间上限（分钟）
      // 冷场处理
      idleWindowMs: 6 * 60 * 1000,    // 活跃期多久没人说话算冷场
      idleRetryProbability: 0.25,     // 冷场时 AI 继续说一句（试探群友意愿）的概率
      idleRetryWaitMs: 2 * 60 * 1000, // 试探后等待回应的窗口，仍无人说话则 100% 回观望
      // 二期：观望阶段主动开话题（第三种触发）
      proactiveEnabled: true,         // 总开关
      proactiveIdleThresholdMs: 30 * 60 * 1000, // 群安静多久才进入可判定状态
      proactiveCheckMinMs: 45 * 60 * 1000,      // 判定间隔范围
      proactiveCheckMaxMs: 90 * 60 * 1000,
      proactiveProbability: 0.2,      // 每次判定的成功概率（小概率开口）
      // 选择性沉默/退让
      skipProbability: 0.15,          // 普通闲聊沉默概率（当前控制台保存值）
      surrenderProbability: 0,        // 已弃用：桥接不再直接生成退让短句（避免割裂），保留字段兼容旧配置
      // 摘要与展示
      maxReplyChars: 500,             // 单条 QQ 消息安全长度上限（防 AI 出 bug；分句交给 AI 用空格控制）
      mustReplyKeywords: ['deepseek', '小鲸鱼', '大肥鱼', '鲸鱼', 'd指导', '在吗'],
      // 真人式多消息分条发送：按空格分句，AI 用空格表示“这里要分成下一条”
      burstEnabled: true,             // 总开关：是否允许按空格拆成多条 QQ 消息
      burstIntervalMinMs: 1000,       // 条间随机间隔下限（毫秒）
      burstIntervalMaxMs: 3000,       // 条间随机间隔上限（毫秒）
      longGapProbability: 0.1,        // 长间隔概率（当前控制台保存值）
      longGapMinMs: 2500,             // 长间隔下限（当前控制台保存值）
      longGapMaxMs: 5000,             // 长间隔上限（当前控制台保存值）
      ...(file.social ?? {})
    },
    socialV2: {
      enabled: true,
      // 群里非主人发的 #sl 这类短指令不唤醒 AI；@/引用/主人不受影响（2026-11-03 用户要求）。
      ignoreSpamCommands: true,
      autoReplyCheckMs: 30000,
      agentPreset: 'qq-chat-v2',
      provideRecommendations: true,
      tools: {
        getPrompt: true,

        getSnapshot: true,
        getUnread: true,
        getRecent: true,
        socialState: true,
        sendGroup: true,
        sendPrivate: true,
        reply: true,
        sendBurst: true,
        sendMessage: true,
        waitMessages: true,
        feedback: true,
        getMyRecent: true,
        getMessageDetail: true,
        getActiveMembers: true,
        setWakeConfig: true,
        markRead: true,
        memory: true,
        getImages: true,
        getForwardMsg: true,
        sendPoke: true,
        listStickers: true,
        getStickerImage: true,
        sendSticker: true,
        setStickerRemark: false,
        stickerNote: true,
        collectSticker: true,
        getSelfImage: true,
        closeConversation: true
      },
      wake: {
        defaultMode: 'diving',
        preSleepWaitEnabled: true,      // 沉睡前强制观察窗口开关：防止 AI 聊两句就潜水
        preSleepWaitMs: 300000,          // 默认沉睡前至少等待/观察 5 分钟（后台可调）
        recommendedDefaultInfinite: true, // 默认下一次唤醒是否无限期（true=永久潜水等条件；false=有限时长）
        sleepMinMs: 60000,
        sleepMaxMs: 0,
        recommendedSleepMinMs: 300000,
        recommendedSleepMaxMs: 7200000,
        recommendedProbability: 0.05,
        recommendedKeywords: ['小鲸鱼', 'DeepSeek', 'deepseek', 'DS', 'D老师', 'd老师', 'D指导', 'd指导', 'D师傅', 'd师傅', '深度求索', '大肥鱼', '鲸鱼', 'DeepSeek V3', 'DeepSeek R1', 'R1'],
        recommendedAtMention: true,
        recommendedNameMention: true,
        recommendedQuestion: true,
        recommendedPoke: true,
        recommendedHint: '如果你要潜水，推荐先调用 qq_wait_for_messages(timeoutMs=300000) 完成一次沉睡前观察：5 分钟内没人说话就可以设置下一次唤醒并沉睡；若期间有人发新消息，先查看 newMessages，判断不需要你参与可直接沉睡，若参与了则下次想睡需再等观察窗口。潜水时长推荐 5~120 分钟，普通消息概率 0.05；@/名字/关键词/提问唤醒建议保持开启。需要等特定某人/某几人时，可额外设置 triggers.speakerIds。',
        batchWindowMs: 6000,             // 群聊合并窗口（2026-11-04 用户定 6 秒；原 8 秒）
        batchWindowPrivateMs: 4000,      // 私聊合并窗口（私聊节奏快，8 秒太慢）
        batchWindowDirectMs: 3000,       // @/叫名字/拍一拍：被点名就立刻应
        // ── 本地判断（免费漏斗，2026-11-04）────────────────────────────────
        // 默认关闭；打开后先 dry-run 统计，看见效果再切真拦。硬触发（@/名字/拍一拍/私聊）永不拦。
        localFilterEnabled: false,
        localFilterDryRun: true,
        localFilterJunk: true,
        localFilterRecentReplyMs: 0,     // 0 = 不看"刚刚才回过"
        localFilterRateWindowMs: 0,      // 0 = 不看"这个群醒太勤"
        localFilterRateMax: 0,
        maxWakePerMinute: 1,
        maxWakePerHour: 12,
        noActionLimit: 3,
        // 重启补唤醒最多叫醒几个会话。默认从 5 降到 3：backlog 冷启动最贵，
        // 先处理最积压的 3 个，其余留到下一轮/自然唤醒，不一次开五个冷会话。
        backlogMaxSessions: 3,
        maxWakeConfigReminders: 2
      },
      send: {
        burstEnabled: true,
        burstMaxMessages: 8,
        burstIntervalMinMs: 1000,
        burstIntervalMaxMs: 3000,
        longGapProbability: 0.2,
        longGapMinMs: 5000,
        longGapMaxMs: 10000,
        maxSendPerMinute: 8,
        maxSendPerHour: 60,
        maxMessageChars: 500,
        maxGapMs: 10000,
        gapBaseMs: 800,
        gapPerCharMs: 20,
        recommendedHint: '普通闲聊建议一次 1~3 条，条间 1~3 秒；讲故事/回忆可以 5~10 秒间隔；不要连续刷屏。'
      },
      // 回合形态与成本策略（2026-11-04）
      engine: {
        mode: 'human',            // human = 常驻 agent；machine = 一次唤醒一次请求（AstrBot 式）
        machinePreset: 'qq-chat'  // 机器模式用的预设：文本自动转发、禁止调用发送工具
      },
      cost: {
        peakOffload: true         // 峰时（价格 ×2）把后台任务顺延到谷时
      },
      // [localpatch:attend-gate] 统一门控：把「每日次数/间隔/频率/疲劳」折成一个 p。
      // shadow:true 时只记录（state/attend-shadow.jsonl），不改变任何行为。
      attendGate: {
        enabled: true,
        shadow: true,
        // 0.40 / 0.10 是历史影子数据的 parity 阈值（旧版含 quota 常数 0.15，故为 0.55 / 0.25）。
        actAt: 0.40,
        dropBelow: 0.10,
        gapRefMinutes: 10,
      },
      wait: {
        mode: 'model',            // model = 模型在回合里等；桥接等（模型说完就散）
        defaultMs: 30000,
        minMs: 5000,
        maxMs: 600000,
        defaultQuietMs: 8000,
        minQuietAfterNewMs: 10000,  // 收到新消息后至少再等这么久（默认 10 秒），防止抢话
        maxBatchMessages: 20,        // 单次 wait 最多交付多少条；群聊积压时不整段倒给模型
        maxBatchChars: 4000          // 单次 wait 交付正文的软上限（超出折叠旧消息）
      },
      sticker: {
        enabled: true,             // 表情包体系总开关
        syncTtlMs: 60000,          // QQ 收藏表情刷新缓存 TTL（毫秒）
        maxListCount: 100,         // qq_list_stickers 单次最大返回数
        includeInPrompt: true,     // 是否在 qq_get_prompt / 唤醒提示里附带表情摘要与策略
        promptMaxStickers: 8,      // 提示里最多列出的常用表情数
        matchEveryNWakes: 1,       // 每几次读取/唤醒才带表情推荐（1=每次；调大省 token）
        collect: {
          enabled: true,           // AI 收藏他人表情总开关
          maxPerMinute: 2,         // 每分钟最多收藏次数
          maxPerHour: 10,          // 每小时最多收藏次数
          maxRemarkChars: 20       // 收藏时备注最大长度
        }
      },
      // 图片能力：auto=查 DSH 模型目录；true/false=操作者强制。
      // 非多模态模型设为 false 后，媒体工具只回文字标签，不再把 image block 交给 ACP。
      vision: { imageInput: 'auto' },
      proactive: {
        enabled: true,
        checkIntervalMinMs: 30 * 60 * 1000,
        checkIntervalMaxMs: 90 * 60 * 1000,
        idleThresholdMs: 15 * 60 * 1000,
        probability: 0.3
      },
      feedback: {
        maxLength: 500,
        notifyOwnerOnError: false
      },
      context: {
        recentLimit: 100,
        unreadLimit: 30,
        contextWindow: 20,
        inlineWakeMessages: true,
        wakeMessageLimit: 12,
        wakeRecentLimit: 4,
        wakeMaxChars: 6000,
        // 唤醒快照从"最近"往回取：更早的未读折叠成一条计数（PITFALLS #76）。
        // false = 恢复旧行为（从最早未读开始塞，积压时会先回老消息）。
        wakeFoldOld: true,
        // ── 会话滚动（2026-11-04）────────────────────────────────────────────
        // 一条 DSH 会话聊太久，每一步都要把整段历史重发一遍：实测 19.5 小时能到 43.5 万
        // token/步。到阈值就退役会话 + 留一段交接，下一段从这里接着聊。
        rolloverEnabled: false,
        rolloverContextTokens: 500000,   // 当前这一轮上下文超过多少 token 就换（0 = 不按 token）
        rolloverTurns: 0,                // 或聊够多少轮就换（0 = 不按轮数）
        rolloverSummary: true,           // 换会话时给下一段留交接块
        rolloverKeepRecent: 24,          // 交接块里带最近几句
        rolloverSummaryMaxChars: 700,    // 交接块字数上限
        rolloverMinTurns: 2,             // 刚建的会话不滚（避免和空气交接）
      },
      // 上线补历史消息（2026-10-24 用户要求：默认勾选打开）：
      // 桥接启动 / QQ 账号重新上线时，用 OneBot 历史接口补看掉线期间错过的白名单会话。
      history: {
        enabled: true,
        limit: 30,          // 每个会话最多补几条（历史接口按最新 N 条返回）
        maxAgeMinutes: 720, // 只补最近 12 小时，避免把隔夜旧账翻出来
        wake: true,         // 真补到消息时主动唤醒一次，让 AI 知道掉线期间发生了什么
        includePrivate: true // 私聊也补（白名单内）
      },
      // 操作者在控制台为单个会话预写的「初始提示词」的字数上限（只在首次唤醒时注入一次）。
      // 它不是安全边界，只是防止误粘贴一篇长文把首次唤醒的 prompt 撑爆。
      initialPromptMaxChars: 2000,
      // 图片/表情（含动图）的数量与体积上限。QQ 的动图表情常见 1~4MB，
      // 旧的 4MB 单条总上限会误伤；这里默认 8MB，仍受 DSH 的 20MB/64MP 限制约束。
      media: {
        maxBytes: 8 * 1024 * 1024,
        maxPixels: 64_000_000,
        maxCount: 5
      },
      ...(file.socialV2 ?? {})
    }
  };

  // socialV2.tools 需要与默认值深度合并：旧 config.json 若缺少新增工具开关，
  // 不能因为外层 spread 覆盖而丢失默认开关。
  cfg.socialV2.tools = {
    getPrompt: true,

    getSnapshot: true,
    getUnread: true,
    getRecent: true,
    socialState: true,
    sendGroup: true,
    sendPrivate: true,
    reply: true,
    sendBurst: true,
    sendMessage: true,
    waitMessages: true,
    feedback: true,
    getMyRecent: true,
    getMessageDetail: true,
    getActiveMembers: true,
    setWakeConfig: true,
    markRead: true,
    memory: true,
    slangQuery: true,
    slangSubmit: true,
    getImages: true,
    getForwardMsg: true,
    sendPoke: true,
    listStickers: true,
    getStickerImage: true,
    sendSticker: true,
    setStickerRemark: false,
    stickerNote: true,
    collectSticker: true,
    getSelfImage: true,
    closeConversation: true,
    sendVoice: false,
    ...(cfg.socialV2.tools ?? {})
  };

  // ── 对话收尾判断（2026-10-24）────────────────────────────────────────────
  // 用户要求：「一次对话总是有结束的，结束不是终止，而是一段信息输出的合理结束，
  // 和下次更好的开始」。这里只保存策略参数；判断本身在 conversation-closure.js，
  // 最终「收不收」由模型调用 qq_close_conversation 决定。
  // 默认开、旧 config 没有这一块也生效。
  cfg.socialV2.closure = normalizeClosureConfig(cfg.socialV2.closure ?? {});

  // socialV2.voice：语音发送（把准备好的音频文件当 QQ 语音发出去）。
  // dir 为相对仓库根目录的语音库路径；AI 的 qq_send_voice 默认只能从这个目录取文件，
  // 绝对路径需要显式开 allowAbsolutePath（默认关，避免 prompt injection 读到任意本地文件）。
  //
  // 默认**关闭**（enabled/sendVoice 均为 false）：语音是"开口说话"的强表达，且需要你先准备好
  // 语音库内容。没放音频就让 AI 发语音只会得到一串错误。把音频放进 audio/ 后，
  // 在控制台「二代仿真 → 语音库与语音发送」里打开开关即可。
  cfg.socialV2.voice = {
    enabled: false,
    dir: 'audio',
    maxSeconds: 300,
    maxBytes: 20 * 1024 * 1024,
    maxPerMinute: 2,
    maxPerHour: 10,
    allowAbsolutePath: false,
    // 音量：默认倍数（1 = 原样）+ 智能音量档位 + ffmpeg 位置（空 = 走 PATH）。
    // SnowLuma 的 record 段没有增益字段，所以音量必须在本地先调好再发。
    defaultVolume: 1,
    loudness: 'normal',
    ffmpegPath: '',
    autoReadback: true,
    ...(cfg.socialV2?.voice ?? {})
  };

  // socialV2.sticker.collect 也需要深度合并，避免旧配置缺失 collect 子项时丢默认值。
  cfg.socialV2.sticker = {
    enabled: true,
    syncTtlMs: 60000,
    maxListCount: 100,
    includeInPrompt: true,
    promptMaxStickers: 8,
    collect: {
      enabled: true,
      maxPerMinute: 2,
      maxPerHour: 10,
      maxRemarkChars: 20,
      ...((cfg.socialV2?.sticker?.collect) ?? {})
    },
    ...(cfg.socialV2?.sticker ?? {}),
    collect: {
      enabled: true,
      maxPerMinute: 2,
      maxPerHour: 10,
      maxRemarkChars: 20,
      ...((cfg.socialV2?.sticker?.collect) ?? {})
    }
  };

  cfg.socialV2.vision = {
    imageInput: 'auto',
    ...(cfg.socialV2?.vision ?? {}),
  };
  cfg.socialV2.vision.imageInput = ['auto', 'true', 'false'].includes(String(cfg.socialV2.vision.imageInput).toLowerCase())
    ? String(cfg.socialV2.vision.imageInput).toLowerCase()
    : 'auto';

  // socialV2.media：图片/表情的数量与体积上限。旧配置没有这一段，必须深度合并出默认值，
  // 否则 `{...defaults, ...file.socialV2}` 里缺失的 media 会取到 undefined（等于无上限判断）。
  cfg.socialV2.media = {
    maxBytes: 8 * 1024 * 1024,
    maxPixels: 64_000_000,
    maxCount: 5,
    ...((cfg.socialV2?.media && typeof cfg.socialV2.media === 'object' && !Array.isArray(cfg.socialV2.media)) ? cfg.socialV2.media : {})
  };

  // socialV2.history：上线补历史消息。旧 config.json 没有这一段时必须落默认值（默认开启），
  // 手写坏值（字符串/负数）也要收敛，不能把「没配」解释成「关闭」。
  cfg.socialV2.history = normalizeHistoryConfig(cfg.socialV2?.history);

  // socialV2.initialPromptMaxChars：会话「初始提示词」的字数上限。config.json 是用户可编辑的，
  // 手工写进字符串/负数/超大值时要收敛到安全区间，否则要么保存接口永远报"过长"，要么等于没上限。
  {
    const raw = Number(cfg.socialV2?.initialPromptMaxChars);
    cfg.socialV2.initialPromptMaxChars = Number.isFinite(raw) && raw > 0
      ? Math.min(8000, Math.max(100, Math.round(raw)))
      : 2000;
  }

  // DSH 0.1.7 起 launch token 是**每进程现生成的 32 字节随机数，只存在内存里**，
  // 不落盘、不可推导；只有启动器把 `dsh web` 的 stdout 重定向到文件时才能从日志读到。
  // 所以这里发现的 token 只是兜底，主路径是客户端用 ~/.dsh 里持久化的签名密钥
  // 离线铸造会话 Cookie（见 dsh-client 的 mintBrowserSessionCookie）。
  // authTokenExplicit 记录「token 是用户填的还是这里猜的」，客户端据此排优先级。
  cfg.dsh.authTokenExplicit = Boolean(cfg.dsh.authToken);
  if (!cfg.dsh.authToken) cfg.dsh.authToken = discoverDshLaunchToken();

  // 思考强度可能被手工改成非法值（config.json 是用户可编辑的）。DeepSeek 适配器对非法值
  // 会硬拒绝，若直接透传会让每个会话的 selectModel 每次都失败；这里统一规范化并告警。
  try {
    cfg.dsh.reasoningEffort = normalizeReasoningEffort(cfg.dsh.reasoningEffort ?? REASONING_EFFORT_DEFAULT);
  } catch (error) {
    log(`⚠️ config.json 的 dsh.reasoningEffort「${cfg.dsh.reasoningEffort}」非法，已回退 ${REASONING_EFFORT_DEFAULT}（${error?.message ?? error}）`);
    cfg.dsh.reasoningEffort = REASONING_EFFORT_DEFAULT;
  }

  // 人格卡注入上限（字符）。历史硬编码 6000，现在可配：每条约 4~6k token 的成本护栏。
  cfg.role = { maxInjectChars: ROLE_INJECT_MAX_CHARS_DEFAULT, ...(file.role ?? {}) };
  roleInjectMaxChars = applyRoleInjectLimit(cfg.role.maxInjectChars);
  if (roleInjectMaxChars !== cfg.role.maxInjectChars) {
    log(`人格注入上限已按范围校正为 ${roleInjectMaxChars} 字符（配置值 ${cfg.role.maxInjectChars}，允许 1000~20000）`);
  }

  // chat 模式：上下文窗口 / 别人之间说话过滤 / 群聊生物钟 / 主动搭话
  cfg.chat = {
    contextMessages: Math.min(100, Math.max(0, Math.round(Number(file.chat?.contextMessages ?? 10)))),
    // 按群覆盖上下文条数：{ "群号": 条数 }，没配的群用 contextMessages
    groupContextMessages: Object.fromEntries(
      Object.entries(file.chat?.groupContextMessages ?? {})
        .map(([k, v]) => [String(k).trim(), Math.min(100, Math.max(0, Math.round(Number(v))))])
        .filter(([k, v]) => /^\d+$/.test(k) && Number.isFinite(v))
    ),
    addressFilter: {
      enabled: file.chat?.addressFilter?.enabled !== false,
      silenceWhenAddressedToOther: Math.max(0, Math.min(1, Number(file.chat?.addressFilter?.silenceWhenAddressedToOther ?? 0.4)))
    },
    // 生物钟：每小时内约 40% 的时长在线（自己分配成 1~2 段）；离线时只回应 @（含引用/点名）。
    presence: {
      enabled: file.chat?.presence?.enabled !== false,
      onlineShare: Math.max(0, Math.min(1, Number(file.chat?.presence?.onlineShare ?? file.chat?.presence?.onlineProbability ?? 0.4))),
      offlineMinMs: Math.max(60_000, Number(file.chat?.presence?.offlineMinMs ?? 600_000)),
      wakeWindowMs: Math.max(30_000, Number(file.chat?.presence?.wakeWindowMs ?? 180_000))
    },
    // 主动搭话：在线时结合最近消息自己找乐子 @ 一个人，每群每小时最多一次。
    proactive: {
      enabled: file.chat?.proactive?.enabled !== false,
      minIntervalMs: Math.max(600_000, Number(file.chat?.proactive?.minIntervalMs ?? 3_600_000)),
      minMessages: Math.max(3, Math.round(Number(file.chat?.proactive?.minMessages ?? 10)))
    }
  };

  // [localpatch:config-passthrough] 上面 cfg 是**白名单构造**：只有在这里被列出来的段才会
  // 出现在 cfg 上，config.json 里写了但没列 = 永远读不到（不是"默认值"，是 undefined）。
  // 2026-12-10 实测踩坑：config.json 写了 review.enabled=true，cfg.review 却是 undefined →
  // reviewPromptBlock() 永远返回空串，表现成"锚点+候选不出现"，看起来像接线坏了。
  // 同一类坑还埋着 promptBudget（预算开关）和 core.wakeRhythm（发言节奏 shadow）。
  // 新增任何功能段时，务必在这里补一行；先想清楚"没配时读出 undefined 会不会炸"。
  cfg.review = passthrough(file.review);
  // [localpatch:prompt-budget-source] 2026-12-11 真机事故：PC 端把 promptBudget 写进
  //   unified（`~/.dsh/coreecho/config.json`，junction 到 `~/.dsh/surfcore/config.json`），
  //   而这里只读仓库 config.json → 写了不生效，T1 一直打 `/20000` 而不是配置里的 `/14000`，
  //   两份文件都不报错。规则：**unified 有就用 unified**（桌面侧在调它，且 memoryCard 也住那儿），
  //   没有才退回仓库；两份都写且关键项不一致时打一行日志说明谁生效（降级可以，静默不行）。
  cfg.promptBudget = (() => {
    const unifiedFile = path.join(COREECHO_DIR, 'config.json');
    const unifiedRaw = readJsonSafe(unifiedFile, null, false);
    const resolved = resolvePromptBudget(file.promptBudget, unifiedRaw?.promptBudget);
    if (resolved.note) log(resolved.note);
    return resolved.budget;
  })();
  cfg.core = passthrough(file.core);
  cfg.memoryCard = passthrough(file.memoryCard);
  cfg.diary = passthrough(file.diary);
  cfg.memoryFind = passthrough(file.memoryFind);
  cfg.agent = passthrough(file.agent);

  // 每天定时问候（config.json → greetings.morning）
  {
    const m = file.greetings?.morning;
    const uin = m ? normalizeIdList([m.uin])[0] : null;
    cfg.greetings = {
      enabled: file.greetings?.enabled !== false && Boolean(m && uin),
      morning: m && uin ? { time: String(m.time ?? '08:00'), uin, name: String(m.name ?? '').trim().slice(0, 40) } : null
    };
  }

  // 目的机制（2026-10-24 用户要求）：从近期 QQ + B站 记忆里提炼「目的」，
  // 定期主动私聊主人，分享所想（🧀）或提出索取。默认开，但受安静时段/每日上限/token 额度约束。
  cfg.purpose = normalizePurposeConfig(file.purpose, { ownerQQ: cfg.ownerQQ });

  // B站记忆 / 动态同步 / 每日分享（config.json → biliBridge，全部可选，默认开启）。
  {
    const b = file.biliBridge && typeof file.biliBridge === 'object' && !Array.isArray(file.biliBridge) ? file.biliBridge : {};
    const clampMs = (value, fallback, min, max) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
    };
    const rawTimes = Array.isArray(b.share?.times) ? b.share.times : null;
    const times = (rawTimes && rawTimes.length ? rawTimes : ['07:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00', '23:00'])
      .map((t) => {
        const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim());
        if (!m) return '';
        return `${String(Math.min(23, Number(m[1]))).padStart(2, '0')}:${String(Math.min(59, Number(m[2]))).padStart(2, '0')}`;
      })
      .filter(Boolean);
    // 卡片样式：link（默认，普通分享卡）/ miniapp（B站小程序已下架，opt-in）/ off。
    // 旧配置只有 card:boolean，normalizeCardMode 会把它收敛掉。
    const shareCardMode = normalizeCardMode(b.share ?? {});
    cfg.biliBridge = {
      enabled: b.enabled !== false,
      memory: {
        enabled: b.memory?.enabled !== false,
        refreshIntervalMs: clampMs(b.memory?.refreshIntervalMs, 10 * 60 * 1000, 60 * 1000, 60 * 60 * 1000)
      },
      dynamics: {
        enabled: b.dynamics?.enabled !== false,
        pollIntervalMs: clampMs(b.dynamics?.pollIntervalMs, 3 * 60 * 1000, 60 * 1000, 60 * 60 * 1000),
        groups: normalizeIdList(b.dynamics?.groups)
      },
      share: {
        enabled: b.share?.enabled !== false && times.length > 0,
        times,
        groups: normalizeIdList(b.share?.groups),
        gapMs: clampMs(b.share?.gapMs, 4000, 0, 60_000),
        cardMode: shareCardMode,
        card: shareCardMode !== 'off'
      }
    };
  }

  // DSH 每次重启可能换 Web 端口（GUI URL 是动态的）。DSH 启动的子进程会带
  // DSH_WEB_URL；优先用它，避免桥接还指着上一次的端口。手动从 Explorer 启动时
  // 没有这个环境变量，就回退 config.json。
  //
  // [localpatch:dsh-api-port-split] 2026-12-13：**这个「优先」只是候选，不是结论**。
  // DSH NEXT 起同一个进程听两个回环端口：Web GUI（未带凭据的 /api/* 回 403）与
  // API 代理（/api/status 回 401、remote.mux 在这边）。把 Web 端口当 baseUrl 会让
  // 每一跳都 403；更常见的是「环境变量是上一只 DSH 留下的」——本进程一旦继承了它，
  // 旧代码就再也不会去探测，于是 DSH 重启后桥接永久失联（日志只有事件流连上又空结束）。
  // 所以这里只记录候选，真正的裁决在启动处：**探一次，像 DSH 才用**。
  const dshWebUrl = String(process.env.DSH_WEB_URL ?? '').trim();
  if (dshWebUrl) cfg.dsh.baseUrl = dshWebUrl;

  return cfg;
}

// ── 状态持久化（QQ 会话 ↔ DSH 会话映射） ─────────────────────────────────────
let state = { sessions: {} };
// sessions.json 读不动/读坏时必须**大声失败**，不能静默回落成空映射：
// 那会让每个 QQ 会话都拿到一个全新的 DSH 会话（上下文全丢），而紧接着的
// saveState() 会把这份空映射原子写回磁盘 —— 一次截断/占用/写满就变成永久丢失。
// 与表情库、黑话库一样走「只读不写」降级：保留原文件，等人来处理。
let stateWritable = true;
function loadState() {
  let raw;
  try {
    raw = fs.readFileSync(STATE_FILE, 'utf8');
  } catch (error) {
    state = { sessions: {}, sessionPolicies: {} };
    if (error?.code !== 'ENOENT') {
      stateWritable = false;
      log(`⚠️ sessions.json 读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
    }
    return;
  }
  let loaded = null;
  if (raw.trim() !== '') {
    try {
      const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
      loaded = JSON.parse(text);
    } catch (error) {
      state = { sessions: {}, sessionPolicies: {} };
      stateWritable = false;
      log(`⚠️ sessions.json 内容损坏，已降级为「只读不写」（不会覆盖原文件，请先备份再修复）：${error?.message ?? error}`);
      return;
    }
  }
  if (loaded && loaded.sessions && typeof loaded.sessions === 'object') state = loaded;
  else state = { sessions: {} };
  if (!state.sessionPolicies || typeof state.sessionPolicies !== 'object' || Array.isArray(state.sessionPolicies)) state.sessionPolicies = {};
  // 策略签名在磁盘上一直是 JSON 字符串（见 sessionPolicy()），isCurrentSession 用严格相等比较它。
  // 万一文件被手工改成数组形态，比较会永远不相等 → 所有会话被判「权限变了」而退役重建、上下文全丢。
  // 这里只把数组归一化成同一个字符串，其余形态原样保留（读不懂的就不动，别自作主张）。
  for (const [key, value] of Object.entries(state.sessionPolicies)) {
    if (Array.isArray(value)) state.sessionPolicies[key] = JSON.stringify(value);
  }
}
function saveState() {
  // 统一走原子写：固定 `.tmp` 名 + 无 mode 的手写版本会在外部进程（杀软/备份）
  // 占住 sessions.json.tmp 时抛 EPERM，且写出的文件权限与其它 state 文件不一致。
  if (!stateWritable) return; // 见 loadState：读失败/损坏时绝不回写，避免把丢失变成永久
  atomicWriteJson(STATE_FILE, state);
}

// ── 单实例锁 ─────────────────────────────────────────────────────────────────
// 防止多个桥接进程同时运行（双实例会抢消息、互相覆盖映射）。
// 锁文件存 PID；启动时若该 PID 仍存活则退出（exit 2 = 已有实例），
// 否则接管。进程退出/崩溃后锁自动失效（PID 校验）。
const LOCK_FILE = path.join(STATE_DIR, 'bridge.lock');

/**
 * 控制台端口是否已被占用 —— 用来判断「是不是真的还有一个桥接在跑」。
 *
 * 为什么需要它：锁文件只存了 PID，而 Windows 会回收 PID。`process.kill(pid, 0)` 成功
 * 只能证明「有进程占着这个号」，EPERM 更是连这一点都证明不了（受保护进程）。
 * 但桥接一定绑定控制台端口（绑不上会自己 exit 2），所以端口占用是一个可靠的判据。
 * 同步探测一次，只在启动期的可疑分支里跑，不影响正常运行。
 */
function consolePortInUse() {
  try {
    const cfg = readJsonSafe(path.join(ROOT, 'config.json'), {});
    const port = Number(cfg?.consolePort) || 3100;
    if (process.platform === 'win32') {
      const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      return new RegExp(`[:.]${port}\\s+\\S+\\s+LISTENING`, 'i').test(out);
    }
    const out = execFileSync('sh', ['-c', 'ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null || true'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return new RegExp(`[:.]${port}\\s`).test(out);
  } catch {
    // 探测不出来时保守认为「有人在跑」，宁可让用户手动删锁，也不要冒双实例的风险。
    return true;
  }
}

function acquireLock() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  // 原子创建锁文件：把 PID 一次性写入（flag 'wx'），避免“先建空文件再写 PID”的窗口被第二个进程当作过期锁偷走。
  const tryCreate = () => {
    try {
      fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      throw error;
    }
  };
  if (tryCreate()) return;
  // 锁文件已存在：检查 PID 是否仍存活；内容为空视为过期锁（仅兼容旧版本遗留），删除后重试一次。
  let stale = false;
  try {
    const content = fs.readFileSync(LOCK_FILE, 'utf8').trim();
    if (!content) {
      stale = true;
    } else {
      const pid = Number(content);
      if (!Number.isInteger(pid) || pid <= 0) {
        stale = true;
      } else {
        try {
          process.kill(pid, 0);
          // 没抛异常只说明「存在某个持有该 PID 的进程」，不能证明那就是桥接
          // （PID 被回收给别的程序时会误判），所以再加一道端口探测。
          if (!consolePortInUse()) stale = true;
        } catch (error) {
          if (error.code === 'ESRCH') {
            stale = true;
          } else if (error.code === 'EPERM') {
            // EPERM = 该 PID 属于受保护/系统进程（权限不足，无法发信号）。
            // 这**不能**证明桥接还在跑，但旧逻辑把它当成「已有实例」直接 exit(2)：
            // 一旦锁文件里的 PID 被系统回收给一个受保护进程，桥接就永久起不来，
            // 而且提示信息把人引向「已有实例在运行」这个错误方向。
            // 这里改成按「疑似过期」处理，但要先确认控制台端口没有被占用。
            if (consolePortInUse()) {
              console.error(`[bridge] 控制台端口已被占用，判定已有实例在运行（锁文件 PID ${pid} 无权限探测）。`);
              process.exit(2);
            }
            console.error(`[bridge] 锁文件 PID ${pid} 无权限探测（EPERM）且控制台端口空闲，按过期锁处理。`);
            stale = true;
          } else {
            console.error(`[bridge] 已有实例在运行（PID ${pid}，锁文件 ${LOCK_FILE}）。若确认其已死，删除该文件后重试。`);
            process.exit(2);
          }
        }
      }
    }
  } catch (readError) {
    console.error(`[bridge] 无法读取锁文件 ${LOCK_FILE}：${readError?.message ?? readError}`);
    process.exit(1);
  }
  if (stale) {
    console.error(`[bridge] 检测到过期锁文件（PID 不存在或为空），删除后重试…`);
    try { fs.unlinkSync(LOCK_FILE); } catch {}
    if (tryCreate()) return;
  }
  console.error(`[bridge] 已有实例在运行（锁文件 ${LOCK_FILE}）。若确认其已死，删除该文件后重试。`);
  process.exit(2);
}
function releaseLock() {
  try {
    if (fs.existsSync(LOCK_FILE) && Number(fs.readFileSync(LOCK_FILE, 'utf8').trim()) === process.pid) {
      fs.unlinkSync(LOCK_FILE);
    }
  } catch {}
}

// ── 工具 ────────────────────────────────────────────────────────────────────
// 日志同时输出到 stdout 与 state/bridge.log（守护窗口不可见时也能排查）

/** 单条日志的最大长度：一条异常巨大的错误对象不能把整个日志文件变成 5MB。 */
const LOG_LINE_MAX = 1000;

/**
 * 带行数上限的追加写日志。
 *
 * 为什么不能「append 之后再读回整个文件数行数」：那样每写一行都要同步读一遍整个文件，
 * 到上限后还要整文件重写一次。实测 bridge.log 到了 2000 行（约 200KB）时，
 * 单次 log() 要 17ms 左右，而每条 QQ 消息会打 2~4 条日志 —— 每条消息白扔几十毫秒的
 * 事件循环。这里改成**内存计数器**：只在启动时数一次，之后 O(1) 追加，
 * 到上限才轮转，轮转用 rename 到 `.1`（不是整文件重写，也不会写坏）。
 */
function createCappedLogger(file, maxLines) {
  let lines = -1; // -1 = 还没数过
  return function append(text) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      if (lines < 0) {
        try {
          lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
        } catch {
          lines = 0;
        }
      }
      fs.appendFileSync(file, text, 'utf8');
      lines += 1;
      if (lines > maxLines) {
        // 轮转：当前文件改名为 .1（覆盖上一个备份），新文件从零开始。
        try {
          fs.renameSync(file, `${file}.1`);
        } catch {
          // 改名失败（被占用等）就退化成截断，保证文件不会无限增长。
          fs.writeFileSync(file, '', 'utf8');
        }
        lines = 0;
      }
    } catch {}
  };
}

/** 本地时间 HH:MM:SS。此前用的是 toISOString()，写进日志的是 UTC，和本地时间差 8 小时。 */
function localClock(atMs = Date.now()) {
  const d = new Date(atMs);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// [localpatch:log-retention] 2000 行约 2 小时就轮转，快照窗口里的 [cognition]/[prompt]/[stage] 常被轮掉；
// 提到 20000 行（约 2MB）够留一整天（单次写入仍是 O(1) 追加，不影响每条日志的耗时）。
const appendBridgeLog = createCappedLogger(BRIDGE_LOG, 20000);

function log(...args) {
  let line;
  try {
    const body = args
      .map((a) => redactSensitiveText(typeof a === 'string' ? a : JSON.stringify(a)))
      .join(' ')
      .replace(/[\r\n]+/g, ' ');
    line = `${localClock()} [bridge] ${body.length > LOG_LINE_MAX ? `${body.slice(0, LOG_LINE_MAX)}…[截断]` : body}`;
  } catch {
    line = `${localClock()} [bridge] (日志参数无法序列化)`;
  }
  // console.log 必须自成一个 try：stdout 的读者（守护窗口）消失时会抛 EPIPE，
  // 而 log() 是从 socket 事件回调里被调用的 —— 一旦抛出就会变成未捕获异常把进程带走。
  try { console.log(line); } catch {}
  // [localpatch:obs] 关键事件进第二本账（失败静默）
  try { obsTap(line); } catch {}
  appendBridgeLog(`${line}\n`);
}

// [localpatch:degradation-log] 降级/高危事件记账的唯一出口。
//
// 为什么要有这层包装，而不是各处直接 recordDegradation：
//   1. **目录**：插件读的是 `<DSH_HOME>/coreecho`（COREECHO_DIR），不是桥接自己的 STATE_DIR。
//      写错目录等于写进另一本账——插件永远读到空数组，autoTrip 依旧形同虚设。
//   2. **限速**：同一个 kind 默认 10 分钟只记一笔（高危事件 autoTrip 阈值是 3，
//      不限制的话一次空间不匹配 10 分钟就能把自己凑到熔断）。
//   3. **脱敏 + 绝不抛**：这里是日志路径，不能让降级点变成新的故障点。
const degradationOnceAt = new Map();
function noteDegradation(kind, detail = '', throttleMs = 10 * 60_000) {
  try {
    const tag = String(kind ?? 'unknown');
    const now = Date.now();
    const last = degradationOnceAt.get(tag) ?? 0;
    if (throttleMs > 0 && now - last < throttleMs) return false;
    degradationOnceAt.set(tag, now);
    let safeDetail = '';
    try { safeDetail = redactSensitiveText(String(detail ?? '')).slice(0, 500); } catch { safeDetail = String(detail ?? '').slice(0, 500); }
    const result = recordDegradation(COREECHO_DIR, { kind: tag, detail: safeDetail }, fs, now);
    return result?.ok === true;
  } catch {
    return false;
  }
}

// 主人特权操作审计（单写者：桥接；插件只读）。写入失败不阻塞业务，health 由 /api/status 暴露。
const ownerAudit = createOwnerAudit({ dir: STATE_DIR, log: (...args) => log(...args) });
const auditOnceAt = new Map();
function auditOnce(scope, key, ms = 60_000) {
  const id = `${scope}|${key}`;
  const last = auditOnceAt.get(id) ?? 0;
  if (Date.now() - last < ms) return false;
  auditOnceAt.set(id, Date.now());
  return true;
}
function auditOwner(event, { actor, rule = '', decision = '', ok = true, errorCode = '', ref = null } = {}) {
  ownerAudit.append(event, {
    actor: actor ? { platform: 'qq', ...actor } : null,
    auth: { rule, decision },
    result: { ok: ok !== false, ...(errorCode ? { errorCode } : {}) },
    ref,
  });
}
function auditActor(userId, isOwner) {
  return { id: String(userId ?? ''), isOwner: isOwner === true };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const convKey = (kind, id) => `${kind}:${id}`;
const SEND_TIMEOUT_MS = 15000;
// DSH 控制类调用（停任务/归档会话）的超时。这些 await 以前是裸的：DSH 接受了连接但
// 不返回响应时，HTTP handler 永不返回，控制台与群消息一起失去响应（issue #32）。
// 超时后走各自的 catch 记日志，最坏情况只是「这一次重置没做成」，而不是整体挂死。
const DSH_CONTROL_TIMEOUT_MS = 15000;
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`操作超时(${ms}ms)：${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function segmentsToText(segments, options = {}) {
  const { resolveAtName, resolveReply, includeReply = true } = options ?? {};
  // 有些 OneBot 实现直接把纯文本消息放在 message 字段里（string）
  if (typeof segments === 'string') return segments.trim();
  const out = [];
  for (const seg of segments ?? []) {
    const d = seg?.data ?? {};
    switch (seg?.type) {
      case 'text': out.push(d.text ?? ''); break;
      case 'at': {
        if (d.qq === 'all') {
          out.push('@全体成员');
        } else {
          // 优先把 @ 对象解析成群名片/昵称，解析不到再回退成 QQ 号
          let name = null;
          try { name = resolveAtName ? await resolveAtName(String(d.qq)) : null; } catch { name = null; }
          out.push(name ? `@${name}` : `@${d.qq}`);
        }
        break;
      }
      case 'face': out.push(`[表情${d.id ?? ''}]`); break;
      // 市场表情（mface）在部分网关实现里出现：有 summary 就用它，别让模型只看到 "[mface]"。
      case 'mface': out.push(`[表情${d.summary ? `:${d.summary}` : ''}]`); break;
      case 'image': out.push('[图片]'); break;
      case 'record': out.push('[语音]'); break;
      case 'video': out.push('[视频]'); break;
      case 'file': out.push(`[文件${d.name ?? ''}]`); break;
      case 'reply': {
        // 引用/回复段：默认解析成「被引用人 + 原文」，让 AI 能判断这句话是对谁说的；
        // includeReply=false 时跳过该段，得到“当前消息自己的文字”（用于指令/指向性判断）。
        if (!includeReply) break;
        let replyText = '';
        if (resolveReply) {
          try {
            const info = await resolveReply(String(d.id));
            if (info?.sender || info?.text) {
              const parts = [];
              if (info.sender) parts.push(info.sender);
              if (info.text) parts.push(info.text);
              replyText = `[引用 ${parts.join('：')}]`;
            }
          } catch {}
        }
        out.push(replyText || '[引用消息]');
        break;
      }
      case 'json': {
        // 卡片（小程序/分享卡/新闻卡）：把标题、描述、链接渲染进提示词。
        // 只给「[卡片消息]」时，AI 只能按上下文脑补 —— 2026-12-07 群里「先发话、后读卡」就是这么发生的。
        const summary = cardSummary(d);
        out.push(summary || '[卡片消息]');
        break;
      }
      // markdown：SnowLuma 1.14.9 的线上段落是 `{type:'markdown',data:{content}}`。
      // 上游 1.14.17+（commit 1934e4e7「include text alongside received markdown」）
      // 起还会带上 `data.text`。两个形状都读，这样将来升级 SnowLuma 运行时不会退化成
      // 字面量 `[markdown]` 被喂给模型。SDK 的 KnownMessageSegment 联合里没有 markdown，
      // 所以段类型是运行时多出来的 —— 这正是 default 分支原来会命中的情况。
      case 'markdown': out.push(String(d.text ?? d.content ?? '[Markdown]')); break;
      case 'forward': {
        const fid = forwardIdFromData(d);
        out.push(fid ? `[转发消息 id=${fid}]` : '[转发消息]');
        break;
      }
      default: out.push(`[${seg?.type ?? '未知'}]`); break;
    }
  }
  return out.join('').trim();
}

/**
 * 媒体摘要（QQ 表情的 `summary`）会进入模型上下文、也会被拼进「[表情:…]」这类单行标注。
 * 压掉换行/控制字符并限长：否则一条群消息可以用摘要里的换行伪造出新的提示词段落。
 */
function sanitizeMediaSummary(value, max = 60) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  return s ? truncateText(s, max) : '';
}

// 从 OneBot 消息段中提取图片/表情元数据（不下载字节，仅记录定位信息）。
// 供一代自动内联、二代按需工具、控制台/日志使用。
//
// 字段必须尽量保留：SnowLuma 收到的 QQ 表情包（收藏/市场表情）是 **image 段 +
// emoji_id/emoji_package_id/key/url**（实测：sub_type 可能是 0，靠 emoji_id 区分），
// 部分网关实现则用 mface 段。以前只留 file/url/subType/summary，emoji 字段被丢掉，
// 一旦 get_image 取不到（市场表情不在网关缓存里），就再也没有其它可用的兜底地址。
function extractMediaFromSegments(segments) {
  const media = [];
  for (const seg of segments ?? []) {
    if (!seg || typeof seg !== 'object') continue;
    const d = seg.data ?? {};
    const emojiFields = {
      emojiId: String(d.emoji_id ?? d.emojiId ?? ''),
      emojiPackageId: String(d.emoji_package_id ?? d.emojiPackageId ?? ''),
      emojiKey: String(d.key ?? ''),
      uin: String(d.uin ?? d.uin_str ?? d.uinStr ?? ''),
      resId: String(d.res_id ?? d.resId ?? '')
    };
    if (seg.type === 'image') {
      media.push({
        kind: 'image',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        // 线上段落字段是 snake_case 的 `sub_type`（SnowLuma 运行时源码里就这么发）；
        // 而 SDK 的类型描述的是**内部元素**、拼作 `subType`。两个都读，别只认一个
        // —— 只读 camelCase 的话这里会永远是空串，而且不会有任何报错。
        subType: (d.sub_type ?? d.subType) != null ? String(d.sub_type ?? d.subType) : '',
        summary: sanitizeMediaSummary(d.summary),
        ...emojiFields
      });
    } else if (seg.type === 'mface') {
      // 市场表情（mface）：没有 image 段可用，emoji_id/url 是唯一来源。
      media.push({
        kind: 'sticker',
        file: String(d.file ?? ''),
        url: String(d.url ?? ''),
        subType: '1',
        summary: sanitizeMediaSummary(d.summary),
        ...emojiFields
      });
    } else if (seg.type === 'face') {
      media.push({
        kind: 'face',
        faceId: String(d.id ?? ''),
        url: String(d.url ?? ''),
        summary: sanitizeMediaSummary(d.summary)
      });
    }
  }
  return media;
}

function allowed(kind, id, cfg) {
  // OneBot 事件里的 id 可能是数字也可能是字符串（int64 序列化差异），统一转字符串比较。
  // 配置字段兼容单数（group/private）与复数（groups/privates）两种写法。
  const s = String(id);
  const denyList = cfg.deny[kind] ?? cfg.deny[kind + 's'] ?? [];
  if (denyList.map(String).includes(s)) return false;
  const allowList = cfg.allow[kind] ?? cfg.allow[kind + 's'] ?? [];
  if (allowList.length > 0) return allowList.map(String).includes(s);
  return cfg.allowAllWhenEmpty;
}

/**
 * 人的黑名单（`deny.users`）：这个人说的话，无论在哪个群、还是私聊，都不响应。
 *
 * ⚠️ 只往 `allowed()` 里加是不够的 —— 它判的是**会话**（群号 / 私聊对象），
 * 群本身还在白名单里时，同群的黑名单用户照样能把消息送进上下文、触发唤醒、
 * 甚至被 AI 回应（群友看到的就是"拉黑了还在回他"）。所以必须按**发送者**单独判一次，
 * 并且放在 `handleIncoming()` 的**最前面**：不入库、不进上下文、不写记忆、不触发唤醒。
 *
 * 归一化放到这里再做一遍：`cfg.deny.users` 来自启动时的配置，但控制台热更新 /
 * 手工改文件后类型可能不一致（数字 / 带空格的字符串），比较前统一转字符串。
 */
function senderBlocked(userId, denyUsers) {
  const s = String(userId ?? '').trim();
  if (!s) return false; // 没发送者（网关字段缺失）不在这里拦，交给上游的其它校验
  const list = Array.isArray(denyUsers) ? denyUsers : [];
  return list.some((v) => String(v ?? '').trim() === s);
}

// 二代会话 key 规范化：只接受 group:正整数 / private:正整数，并去掉前导零，避免同一会话出现多个别名。
function canonicalV2Key(key) {
  // [localpatch:ask-api] 专用语音会话原样返回（它不是真的 QQ 会话）
  { const k0 = String(key ?? '').trim(); if (EXTRA_KEYS.has(k0)) return k0 }
  // [localpatch:ext-keys] 外部平台会话原样返回
  if (isExtKey(key)) return String(key).trim();
  const m = /^(group|private):(\d+)$/.exec(String(key ?? '').trim());
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return `${m[1]}:${id}`;
}

const APPROVE_WORDS = new Set(['通过', '同意', '允许', '批准', 'yes', 'y', 'approve', 'ok']);
const REJECT_WORDS = new Set(['拒绝', '不同意', '不允许', '驳回', 'no', 'n', 'reject', 'deny']);

// state/ 的 ACL 是否已收紧（hardenStateDirAcl 的结果；控制台「访问与安全」页会显示，
// 未收紧时给出可复制的提权命令）。null = 还没跑/平台不适用。
let stateDirHardened = null;

// ── 主流程 ──────────────────────────────────────────────────────────────────
async function main() {
  const cfg = loadConfig();
  fs.mkdirSync(STATE_DIR, { recursive: true });
  // 启动冒烟只验证 import / main 早期初始化，不碰实例锁（否则审计机器上
  // 已有一个在跑的桥接时，冒烟会被「已有实例」挡掉，失去回归意义）。
  if (process.env.COREECHO_BRIDGE_BOOT_SMOKE !== '1') acquireLock();
  loadState();

  // 闸门事件中心：只记录“发生了什么 + 级别”；具体 UI 通知由插件读同一份文件。
  const gateEvents = createGateEventStore({ dir: COREECHO_DIR, log: (...args) => log(...args) });
  const turnGuard = createTurnGuard({
    maxSteps: cfg.socialV2?.turnGuard?.maxSteps ?? 40,
    maxRepeatedErrors: cfg.socialV2?.turnGuard?.maxRepeatedErrors ?? 3,
  });

  // ── 目的机制运行时（主动找主人）─────────────────────────────────────────
  // 只持久化「排程 + 心里惦记的事 + 最近说过什么」；在途回合放内存，重启后由
  // 「下次排程」自然重来，不补发上一枪（避免重启后突然连发好几条）。
  // 目的状态跟着「当前角色」走：换人格卡/记忆卡后不应该继承上一个角色的欲望。
  // 角色切换会停桥接再重启（见 character switch），所以这里在启动时解析一次即可。
  let PURPOSE_FILE = (() => {
    const cur = readCurrentCharacter();
    if (cur?.id) {
      try { return path.join(characterPaths(cur.id).dir, 'purpose-outreach.json'); } catch {}
    }
    return path.join(STATE_DIR, 'purpose-outreach.json');
  })();
  try {
    fs.mkdirSync(path.dirname(PURPOSE_FILE), { recursive: true });
  } catch (error) {
    log(`[目的] 角色目录不可写，回退到 state/purpose-outreach.json：${error?.message ?? error}`);
    PURPOSE_FILE = path.join(STATE_DIR, 'purpose-outreach.json');
    fs.mkdirSync(STATE_DIR, { recursive: true });
  }
  // [localpatch:purpose-two-senses] 「purpose」在这个仓库有两个意思，读代码/看日志时不要混：
  //   ① 主动搭话目的（从这里起）：她想不想主动找主人说点什么 —— selectPurpose 选、purposeState 记、
  //      purposeTick 推进，状态落 state/purpose.json 并按会话键隔离。与「这句话是什么意图」无关。
  //   ② 认知目的（cognize 的 purpose 形参）：这一句该按哪种心理动作去回想 ——
  //      answer / regulate / decide …（core/mind-model.js 的枚举，inferPurpose 推出来）。
  // 两套枚举在日志里都写作「[目的]」，所以这里显式区分：状态机那套叫「主动搭话目的」。
  let purposeState = normalizePurposeState(readJsonSafe(PURPOSE_FILE, null));  // 上次进程在回合中途退出：不知道她到底发没发出去。别立刻补发（会变成连发），
  // 记成 interrupted，等一个初始延迟后再来一次。
  if (purposeState.lastOutcome === 'pending') {
    purposeState.lastOutcome = 'interrupted';
    purposeState.nextFireAt = 0;
  }
  ensurePurposeSchedule(purposeState, { now: Date.now(), config: cfg.purpose });
  let purposeStateMtime = 0;
  savePurposeState();
  let purposeTimer = null;
  let purposeRun = null; // { runId, at, key, sessionId, planned, sentTexts, timer }
  let purposeLastLog = { at: 0, reason: '', nextFireAt: 0 };

  // 2026-11-25 桌宠板块已拆除：目的机制只剩 QQ 一种载体，
  // 插件侧把 purpose.carrier 恒归一成 'qq'，桥接这里不再读 config.json 的 carrier。

  function savePurposeState() {
    try {
      atomicWriteJson(PURPOSE_FILE, purposeState);
      purposeStateMtime = purposeFileMtime();
    } catch (error) {
      log(`[目的] 写 state/purpose-outreach.json 失败：${error?.message ?? error}`);
    }
  }

  // [localpatch:intent-log] P1「想做持久化」：把选中的「想做什么」追加写成 intentions.jsonl
  // （一条一行、1MB 滚动 .1）。默认关（cfg.purpose.intentLog.enabled !== true 时零开销）。
  // 只记 composeIntention 抽出的字段（text/need/action/emotion/topic/evidence/goalId…），不记正文。
  function appendIntentLog(intention, now) {
    try {
      if (!intention || typeof intention !== 'object') return;
      const file = path.join(STATE_DIR, 'intentions.jsonl');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        if (fs.statSync(file).size > 1024 * 1024) {
          try { fs.rmSync(`${file}.1`, { force: true }); } catch {}
          fs.renameSync(file, `${file}.1`);
        }
      } catch {}
      const row = { v: 1, at: new Date(now).toISOString(), ...intention };
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch (error) {
      log(`[目的] 意图落盘失败（已忽略）：${error?.message ?? error}`);
    }
  }

  // ── 和桌宠载体共用同一份状态文件 ────────────────────────────────────────
  // 载体=桌宠时由插件写这个文件；桥接内存里的 purposeState 会过期。切回 QQ / 桌宠离线回落时
  // 如果不重读，桥接会拿旧状态覆盖掉插件刚记的「今日次数 / 惦记的事」，甚至重复出发。
  function purposeFileMtime() {
    try { return fs.statSync(PURPOSE_FILE).mtimeMs || 0; } catch { return 0; }
  }
  function reloadPurposeStateIfChanged() {
    const mtime = purposeFileMtime();
    if (!mtime || mtime === purposeStateMtime) return false;
    try {
      const raw = readJsonSafe(PURPOSE_FILE, null);
      purposeState = normalizePurposeState(raw, Date.now());
      if (purposeState.lastOutcome === 'pending') purposeState.lastOutcome = 'interrupted';
      ensurePurposeSchedule(purposeState, { now: Date.now(), config: cfg.purpose });
      purposeStateMtime = mtime;
      log('[目的] 状态文件被外部更新（桌宠载体），已重新载入');
      return true;
    } catch (error) {
      log(`[目的] 重新载入状态失败：${error?.message ?? error}`);
      return false;
    }
  }

  // B站那边的角色：把公开经历做成记忆，注入 QQ 提示词；动态与每日分享在启动时排定。
  // 隐私：这个模块只读公开数据与公开见闻，不读任何私信文件。
  const biliMemory = createBiliMemory({
    stateDir: PLATFORM_STATE_DIR,
    biliDir: CHARACTER_ID ? characterPaths(CHARACTER_ID).biliDir : null,
    log,
  });
  let biliDynamics = null;
  let biliShare = null;

  // ── 群聊黑话/网络用语学习（slang） ──────────────────────────────────────
  let slangEntries = [];
  // 读失败时（被占用 / 权限 / JSON 损坏）必须**暂停写入**：否则内存里的空数组
  // 会在下一次 saveSlangStore() 时覆盖掉磁盘上那份数据，学到的词条全丢。
  let slangStoreWritable = true;
  try {
    slangEntries = loadSlang(SLANG_FILE, { onCorrupt: (message) => log(`⚠️ ${message}`) });
  } catch (error) {
    slangStoreWritable = false;
    log(`⚠️ 黑话库加载失败，已暂停写入以免覆盖磁盘数据（修好后重启即可恢复）：${error?.message ?? error}`);
  }
  const slangWindows = new Map();       // key -> [{sender,text,time}]：待学习消息窗口
  const slangExtractionCooldowns = new Map(); // key -> timestamp
  const slangSubmitTimes = new Map();   // key -> [timestamp]：AI 提交黑话候选限频（内存态）
  const feedbackTimes = new Map();      // key -> [timestamp]：AI 反馈限频（内存态）
  const slangResearchingIds = new Set(); // 正在研究中的候选 id，防止重复排队
  const learnerSessions = new Set();    // sessionId -> 学习会话（不映射 QQ，不发送）
  const learnerCollectors = new Map();  // sessionId -> turn collector
  const learnerWaiters = new Map();     // sessionId -> [{resolve,reject,timer}]
  let slangLearnerSessionId = null;
  let slangTaskChain = Promise.resolve();

  // ── 表情包体系（二代仿真）本地知识库 ────────────────────────────────────
  // 库文件损坏/读不动时**不能当成空库继续**：下面任何一次 saveStickerStoreSafe 都会把
  // 「空库」写回去，把 AI 学到的 localNote/tags/usage 永久清零。读失败就显式降级为
  // 「只读不写」，并留下醒目日志（与 loadSlang 的 slangStoreWritable 同一套路）。
  let stickerEntries = [];
  let stickerStoreWritable = true;
  try {
    stickerEntries = loadStickerStore(STICKER_FILE);
  } catch (error) {
    stickerStoreWritable = false;
    log(`⚠️ 表情库读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
  }
  let stickerSyncedAt = 0; // 上次从 SnowLuma 拉取收藏表情的时间戳（毫秒）
  let lastForcedAgentStickerSync = 0; // AI 强制刷新表情库的最小间隔保护

  function stickerEnabled() {
    return cfg.socialV2?.sticker?.enabled !== false;
  }

  function saveStickerStoreSafe() {
    if (!stickerStoreWritable) return; // 读失败时绝不回写，避免把「损坏」当成「空库」落盘
    try { saveStickerStore(STICKER_FILE, stickerEntries); } catch (error) { log('保存表情库失败:', error?.message ?? error); }
  }

  // 启动时补编号 + 情绪/内容/关键词（老库没有这些字段，用户 2026-10-23 要求「已经收藏的也做一下」）。
  // 只补缺失字段：模型看过图后写下的标注永远优先，自动推断只做兜底。
  try {
    const indexed = ensureStickerIndex(stickerEntries);
    stickerEntries = indexed.entries;
    if (indexed.changed) {
      saveStickerStoreSafe();
      log(`[sticker] 已补全表情编号/情绪/内容 ${stickerEntries.length} 条`);
    }
  } catch (error) {
    log(`[sticker] 表情编号/情绪自动补全失败（不影响发送，仅影响推荐）：${error?.message ?? error}`);
  }

  // 从 SnowLuma OneBot 拉取 QQ 账号收藏表情（fetch_custom_face_detail），并合并进本地库。
  // force=true 时忽略 TTL 强制刷新；失败时返回 null（调用方决定是否使用缓存）。
  async function syncStickerLibrary(force = false) {
    if (cfg.socialV2?.sticker?.enabled === false) return null;
    const rawTtl = Number(cfg.socialV2?.sticker?.syncTtlMs);
    const ttl = Number.isFinite(rawTtl) ? Math.max(0, rawTtl) : 60000;
    const now = Date.now();
    if (!force && stickerSyncedAt && now - stickerSyncedAt < ttl) {
      return { entries: stickerEntries, syncedAt: stickerSyncedAt, fromCache: true };
    }
    try {
      const count = Math.min(500, Math.max(1, Number(cfg.socialV2?.sticker?.maxListCount) || 100));
      const response = await bot.request('fetch_custom_face_detail', { count });
      if (!response || response.status !== 'ok' || response.retcode !== 0) {
        throw new Error(`fetch_custom_face_detail 失败: ${response?.wording || response?.retcode || 'unknown'}`);
      }
      // 只有拿到合法数组才允许合并；data 缺失/异常时不能拿空数组清空本地 QQ 表情库。
      if (!Array.isArray(response.data)) {
        throw new Error('fetch_custom_face_detail 返回 data 不是数组，已放弃同步');
      }
      const fetched = response.data;
      stickerEntries = mergeStickerLibrary(stickerEntries, fetched, { complete: fetched.length < count });
      // 新收藏的表情在这里拿到编号和情绪/内容兜底标注（QQ 端新增的表情本地一条都没有）
      stickerEntries = ensureStickerIndex(stickerEntries).entries;
      stickerSyncedAt = Date.now();
      saveStickerStoreSafe();
      log(`[sticker] 已同步 QQ 收藏表情 ${fetched.length} 个（本地库 ${stickerEntries.length} 条）`);
      return { entries: stickerEntries, syncedAt: stickerSyncedAt, fromCache: false };
    } catch (error) {
      log(`[sticker] 同步收藏表情失败: ${error?.message ?? error}`);
      return null;
    }
  }

  // 返回给 AI 的表情列表（带本地认知）。
  async function listStickersForV2(query = '', count = 48, force = false) {
    const synced = await syncStickerLibrary(force);
    const entries = synced?.entries ?? stickerEntries;
    return formatStickerList(entries, query, count);
  }

  // 取单个表情的图片字节（多模态用）。
  async function getStickerImageData(stickerId) {
    const synced = await syncStickerLibrary(false);
    const entry = findSticker(synced?.entries ?? stickerEntries, stickerId);
    if (!entry) {
      // 本地没有时，尝试强制刷新一次再找（收藏可能在会话过程中新增）
      const forced = await syncStickerLibrary(true);
      const entry2 = findSticker(forced?.entries ?? stickerEntries, stickerId);
      if (!entry2) throw new Error(`找不到表情 ${stickerId}，请先用 qq_list_stickers 获取有效 id`);
      return entry2;
    }
    return entry;
  }

  // ── 语音发送（把准备好的音频当 QQ 语音条发出） ──────────────────────────────
  //
  // 链路：本地音频文件 → SnowLuma 的 record 段 → 网关自带 SILK 编码 → QQ 语音条。
  // 网关侧事实（v1.14.9 源码确认）：record 段的 file 接受本地路径 / file:// / http(s):// / base64://，
  // 非 SILK 的音频由网关的 native ffmpeg addon 自动转成 NT SILK，所以这里不做预转码。
  //
  // 两条通道，闸门不同（与 /api/send/* 的既有分层一致）：
  //   - agent=true ：QQ 群里的 AI 调用。必须带有效 agent token，且只能发它自己那个会话。
  //   - agent=false：操作者（CLI / 控制台，凭 consoleToken）。跳过会话/模式闸门，
  //                  但仍强制白名单 + 语音限流 + 敏感词审计。
  // 语音发送时间戳（scopeKey → number[]）：与文本发送分开计数，语音额度独立。
  const voiceSendTimes = new Map();

  /**
   * 出站语音的内容审计：与文本一致，凡是「疑似敏感信息 / 含会话令牌」的**文件名**
   * 都不允许外发（语音的音频内容本身无法审计，但文件名同样会泄露路径与项目信息）。
   */
  function assertOutboundAuditOk(key, subject) {
    const text = String(subject ?? '');
    const hasKnownToken = [...KNOWN_AGENT_TOKENS].some((t) => t && text.includes(t));
    if (shouldAuditKey(key) && (SENSITIVE_RE.test(text) || hasKnownToken)) {
      log(`⚠️ 语音发送被安全策略拦截 (${key})：${hasKnownToken ? '文件名含会话令牌' : '文件名疑似含敏感信息'}`);
      appendActivity(`${key} [voice] 发送被拦截（文件名疑似敏感信息${hasKnownToken ? '/会话令牌' : ''}）`);
      throw new Error('音频文件名疑似包含敏感信息（路径/凭据/会话令牌），已阻止发送；请重命名后再发');
    }
  }

  // 「谁在触发」：每个会话记住最后一条入站消息的发送者。
  // 语音触发规则（仅主人）就靠它判定——不是靠 AI 自己声称是谁。
  const voiceLastSpeaker = new Map(); // key -> { userId, isOwner, at }
  // 本会话上一次语音发出的时间：用来保证「一条主人消息最多换一条语音」，
  // 否则主人说一句、AI 在 10 分钟窗口里可以连发到频率上限。
  const voiceLastSentAt = new Map(); // key -> ts
  // 主人最近一次开口的时间。别人发表情/转发不该把主人的授权冲掉——
  // 之前用「最后一条消息必须是主人」判定，导致群里一有人说话主人就没法再让她发语音。
  const voiceOwnerAt = new Map(); // key -> ts

  function voiceTriggerBlock(key, kind, id) {
    const cfgVoice = voiceCfg();
    const who = cfgVoice.trigger.who;
    if (who === 'anyone') return null;

    const owner = String(cfg.ownerQQ ?? '');
    if (kind === 'private') {
      // 私聊：对方就是主人才能触发（别人私聊机器人不该出声）
      if (who === 'owner' && String(id) !== owner) return '仅主人可触发语音（当前私聊对象不是主人）';
      if (who === 'list' && !cfgVoice.trigger.members.includes(String(id)) && String(id) !== owner) {
        return '该成员不在语音触发名单里';
      }
      return null;
    }

    // 群聊：只要主人在最近 10 分钟内开过口就放行。
    // 别人说话/发表情/转发**不会**取消这个授权（这是之前最反人类的一条）。
    const ownerAt = Number(voiceOwnerAt.get(String(key)) ?? 0);
    if (!ownerAt) return '仅主人可触发语音（这个群还没有主人发言记录）';
    const WINDOW = 10 * 60 * 1000;
    if (Date.now() - ownerAt > WINDOW) {
      return '最近 10 分钟主人都没说话，不能主动发语音';
    }
    // 一条主人消息最多换一条语音：发过之后要等主人再说一句
    if ((voiceLastSentAt.get(String(key)) ?? 0) >= ownerAt) {
      return '这条消息已经发过语音了，等主人再说一句';
    }
    if (who === 'list') {
      const ok = last.isOwner === true || cfgVoice.trigger.members.includes(String(last.userId));
      if (!ok) return '该成员不在语音触发名单里';
    }
    return null;
  }

  function voiceCfg() {
    const v = cfg.socialV2?.voice ?? {};
    return {
      enabled: v.enabled !== false,
      dir: path.resolve(ROOT, String(v.dir ?? 'audio')),
      maxSeconds: Number(v.maxSeconds) > 0 ? Number(v.maxSeconds) : 300,
      maxBytes: Number(v.maxBytes) > 0 ? Number(v.maxBytes) : 20 * 1024 * 1024,
      maxPerMinute: Number(v.maxPerMinute) >= 0 ? Number(v.maxPerMinute) : 2,
      maxPerHour: Number(v.maxPerHour) >= 0 ? Number(v.maxPerHour) : 10,
      allowAbsolutePath: v.allowAbsolutePath === true,
      defaultVolume: Number(v.defaultVolume) > 0 ? Number(v.defaultVolume) : 1,
      loudness: v.loudness || 'normal',
      ffmpegPath: process.env.FFMPEG_PATH || v.ffmpegPath || null,
      autoReadback: v.autoReadback !== false,
      // 谁能触发 AI 发语音：owner（默认）/ anyone / list
      trigger: {
        who: ['owner', 'anyone', 'list'].includes(String(v.trigger?.who)) ? String(v.trigger.who) : 'owner',
        members: Array.isArray(v.trigger?.members) ? v.trigger.members.map(String) : [],
        groups: Array.isArray(v.trigger?.groups) ? v.trigger.groups.map(String) : []
      },
      // 文字直接合成语音（本地 voxd）。和「语音库文件」是两条来源：
      //   voice 参数 → 读 audio/ 里的现成音频；text 参数 → 现场合成。
      // 默认关闭：没装 voxd 时打开只会得到一串 502。
      tts: {
        enabled: v.tts?.enabled === true,
        baseUrl: String(v.tts?.baseUrl || 'http://127.0.0.1:8765'),
        timeoutMs: Number(v.tts?.timeoutMs) > 0 ? Number(v.tts.timeoutMs) : 60000,
        maxChars: Number(v.tts?.maxChars) > 0 ? Number(v.tts.maxChars) : 120,
        character: String(v.tts?.character || ''),
        // 走哪个语音服务：local（8765）/ cloud（8767）。单条消息可以用 body.route 临时覆盖。
        route: ['local', 'cloud'].includes(String(v.tts?.route)) ? String(v.tts.route) : 'local',
        endpoints: {
          local: String(v.tts?.endpoints?.local || 'http://127.0.0.1:8765'),
          cloud: String(v.tts?.endpoints?.cloud || 'http://127.0.0.1:8767')
        },
        // [localpatch:voice-route] 音色映射（ja-route / emotion-route 读这里；以前没解析，导致这两条路由静默失效）
        voice: String(v.tts?.voice || ''),
        voiceJa: String(v.tts?.voiceJa || ''),
        emotionZh: v.tts?.emotionZh !== false,
        emotionMap: v.tts?.emotionMap && typeof v.tts.emotionMap === 'object' ? v.tts.emotionMap : null,
        // 音色映射变了就 +1，让旧音频失效（否则"换了声音还在放老的"）
        cacheVersion: Number(v.tts?.cacheVersion) || 0,
        dir: path.join(STATE_DIR, 'voice-tts')
      }
    };
  }

  /** 语音失败留痕（JSONL）：以前失败只抛一句人话、不进日志，事后无法判断谁的锅。 */
  function logVoiceError(record) {
    try {
      const file = path.join(STATE_DIR, 'voice-errors.log');
      fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...record }) + String.fromCharCode(10));
    } catch {}
  }

  /** 给错误补上 code/hint/stage，让上层接口能把「谁的锅」写清楚（AGENTS 1.7）。 */
  function codedVoiceError(error, info = null) {
    const message = error?.message ?? String(error);
    const meta = info ?? classifyVoiceError(message);
    const err = error instanceof Error ? error : new Error(message);
    err.code = meta.code;
    err.stage = meta.stage;
    err.hint = meta.hint;
    return err;
  }

  /**
   * text → 本地 wav。AI 通道与操作者通道共用，抛出的错误已经是可直接展示的句子。
   */
  async function synthesizeVoiceText(text, { character = '', voice = '', route = '' } = {}) {
    const vc = voiceCfg();
    const say = String(text ?? '').trim();
    if (!say) throw codedVoiceError(new Error('要合成的内容是空的'));
    if (!vc.tts.enabled) {
      const err = new Error('语音合成未开启（socialV2.voice.tts.enabled）');
      err.code = 'voice.tts-disabled'; err.stage = 'config';
      err.hint = '设置 → CoreEcho → 全部参数 → socialV2.voice.tts.enabled 打开';
      throw err;
    }
    if (say.length > vc.tts.maxChars) throw codedVoiceError(new Error(`要说的话最多 ${vc.tts.maxChars} 字（收到 ${say.length}）`));
    // [localpatch:ja-route] 日语（含假名）自动换成本地日语音色，脱离云端
    if (!voice && vc.tts.voiceJa && /[\u3040-\u30ff]/.test(say)) voice = String(vc.tts.voiceJa);
    // [localpatch:emotion-route] 中文按文本情绪自动挑参考音分层（15 档）；挑不到就用默认音色
    let emotionBase = '';
    if (!voice && !/[\u3040-\u30ff]/.test(say) && vc.tts.emotionZh) {
      const base = String(vc.tts.voice || 'xiaojingyu-idol-v1');
      const tier = pickZhEmotionTier(say, vc.tts.emotionMap);
      // 只在命中情绪档时才用分层音色；没命中就别占 voice，让 character（voice.tts.character）透传。
      if (tier) {
        voice = `${base}-${tier}`;
        emotionBase = base;
      }
    }

    const primary = ['local', 'cloud'].includes(String(route)) ? String(route) : vc.tts.route;
    const endpointOf = (r) => String(vc.tts.endpoints?.[r] || vc.tts.baseUrl || '').replace(/\/+$/, '');

    const attempt = (r) => synthesizeToFile({
      text: say,
      character: voice ? '' : character || vc.tts.character,
      voice: voice || '',
      baseUrl: endpointOf(r),
      timeoutMs: vc.tts.timeoutMs,
      cacheVersion: vc.tts.cacheVersion ?? null,
      outDir: vc.tts.dir
    });

    let first = null;
    try {
      first = await attempt(primary);
    } catch (error) {
      // [localpatch:emotion-route] 分层音色不可用（目录被删/参考音不合格）时退回默认音色，别让整条语音失败
      if (emotionBase && voice && voice !== emotionBase) {
        logVoiceError({
          scope: 'synth', route: primary, code: 'voice.emotion-fallback', stage: 'route',
          message: `情绪档 ${voice} 合成失败，退回 ${emotionBase}：${String(error?.message ?? error).slice(0, 200)}`, fallback: ''
        });
        voice = emotionBase;
        try {
          first = await attempt(primary);
          return { path: first.path, via: 'tts', ttsCached: first.cached, ttsDurationMs: first.durationMs, route: primary };
        } catch (error2) {
          error = error2;
        }
      }
      const info = classifyVoiceError(error?.message ?? error);
      const fallback = pickFallbackRoute(primary, vc.tts.endpoints, info.code);
      logVoiceError({
        scope: 'synth', route: primary, code: info.code, stage: info.stage,
        message: String(error?.message ?? error).slice(0, 400), fallback: fallback || '',
      });
      if (fallback) {
        // 云端抖动时换到本地另一条路（或反过来），别让整条语音失败。
        try {
          const second = await attempt(fallback);
          logVoiceError({ scope: 'synth', route: fallback, code: 'voice.recovered', stage: 'fallback', message: `主路 ${primary} 失败后已用 ${fallback} 合成成功` });
          return { path: second.path, via: 'tts', ttsCached: second.cached, ttsDurationMs: second.durationMs, degraded: true, degradedFrom: primary, route: fallback };
        } catch (error2) {
          const info2 = classifyVoiceError(error2?.message ?? error2);
          logVoiceError({ scope: 'synth', route: fallback, code: info2.code, stage: info2.stage, message: String(error2?.message ?? error2).slice(0, 400), fallback: '' });
          const err = codedVoiceError(error2, info2);
          err.message = `${err.message}（主路 ${primary} 也失败：${String(error?.message ?? error).slice(0, 160)}）`;
          throw err;
        }
      }
      throw codedVoiceError(error, info);
    }
    return { path: first.path, via: 'tts', ttsCached: first.cached, ttsDurationMs: first.durationMs, route: primary };
  }

  function voiceLibrary() {
    const dir = voiceCfg().dir;
    const files = listAudioFiles(dir);
    return files.map((f) => {
      let stat = null;
      try { stat = fs.statSync(f); } catch {}
      return { name: path.relative(dir, f).split(path.sep).join('/'), bytes: stat?.size ?? 0, mtimeMs: stat?.mtimeMs ?? 0 };
    });
  }

  /**
   * 把「AI 给的语音引用」解析成可发送的本地绝对路径。
   *
   * 安全边界：**AI 只能从语音库目录里取文件**（防 prompt injection 拿任意本地文件当语音外发）。
   *
   * 历史坑（已修）：这里曾经在 `socialV2.voice.allowAbsolutePath: true` 时直接把 AI 给的
   * 绝对路径交给 resolveAudioSource 解析，于是「AI 传 C:\Users\x\Music\任意.mp3」
   * 就能把本机任意音频（< 20 MB）发到群里 —— 而 inspectAudio 对「没有音频流」或
   * ffprobe 不可用的情况是放行的，等于把开关变成了任意文件外发通道。
   * 现在即使开了这个开关，也要求绝对路径**必须落在语音库目录之内**；
   * 真要从库外发文件请走操作者通道（resolveVoicePathForOperator / CLI）。
   */
  function voicePathInsideLibrary(vc, absPath) {
    const rel = path.relative(vc.dir, absPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
    return safeJoinLibrary(vc.dir, rel);
  }

  function resolveVoicePathForV2(input) {
    const vc = voiceCfg();
    const raw = String(input ?? '').trim();
    if (!raw) throw new Error('缺少音频：给语音库里的文件名（可用 qq_list_voices 查看）');
    if (/^(base64:\/\/|data:|https?:\/\/)/i.test(raw)) {
      throw new Error('语音只接受语音库里的本地文件；不接受 base64://、data: 或 http(s):// 来源');
    }
    const isAbs = path.isAbsolute(raw) || /^file:\/\//i.test(raw) || raw.startsWith('~');

    let resolved = null;
    if (isAbs) {
      const r = resolveAudioSource(raw, {});
      const confined = r.path ? voicePathInsideLibrary(vc, r.path) : null;
      if (confined) {
        resolved = { path: confined, via: `${r.via}+library-confined` };
      } else {
        // 只报目录名，不报绝对路径：这条消息会经 MCP 工具错误回给模型，
        // 而模型面对的是不可信的群聊内容（prompt injection 可能诱导它复述本机路径）。
        throw new Error(`语音只能从语音库取文件（语音库目录：${path.basename(vc.dir)}）；即使是绝对路径也必须位于语音库之内（socialV2.voice.allowAbsolutePath 已不再放宽 AI 通道）。请把音频放进语音库，或用操作者通道（CLI / 控制台）发送库外文件。`);
      }
    } else {
      // ⚠️ 安全关键：相对路径**只能**在语音库内解析。
      //
      // 不能直接丢给 resolveAudioSource —— 它会**先用 process.cwd() 解析相对路径**
      // （voice-core.js 的 cwd 分支），于是 AI 传 `..\..\某个\本机文件.mp3` 就能读库外文件，
      // 把 allowAbsolutePath=false 这个闸门整个绕过去（实测可复现）。
      // 相对路径一律先过 safeJoinLibrary（含 realpath 复核，挡 symlink 逃逸）。
      const joined = safeJoinLibrary(vc.dir, raw);
      if (joined && fs.existsSync(joined) && fs.statSync(joined).isFile()) {
        resolved = { path: joined, via: 'voice-dir-safe' };
      } else {
        // 允许省略扩展名：逐个补常见扩展名再在库内试一次（仍然不越出语音库）
        if (!path.extname(raw)) {
          for (const ext of AUDIO_EXTS) {
            const cand = safeJoinLibrary(vc.dir, `${raw}${ext}`);
            if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
              resolved = { path: cand, via: 'voice-dir-safe+ext' };
              break;
            }
          }
        }
        if (!resolved) {
          // 库内没找到：检查是不是"想读库外文件"（这条错误要说清楚，避免误以为是名字写错）
          const looksLikeEscape = /(^|[\\/])\.\.([\\/]|$)/.test(raw) || path.isAbsolute(raw);
          if (looksLikeEscape) {
            throw new Error('语音只能从语音库取文件：路径里出现了「..」或绝对路径，已拒绝（防止读到库外的本机文件）');
          }
        }
      }
    }

    if (resolved) return { path: resolved.path, via: resolved.via, resolvedFrom: raw };

    // 模糊提示：只列库内文件（绝不回显库外路径）
    const library = voiceLibrary();
    const hint = library.length
      ? `语音库里现有：${library.slice(0, 12).map((x) => x.name).join('、')}${library.length > 12 ? ` 等 ${library.length} 个` : ''}`
      : `语音库（${path.basename(vc.dir)}）目前是空的，先把音频文件放进去`;
    // 按 basename 去扩展名做近似匹配（只用于提示）
    const want = path.basename(raw).toLowerCase();
    const wantNoExt = want.replace(/\.[^.]+$/, '');
    const fuzzyHits = library
      .filter((x) => {
        const base = path.basename(x.name).toLowerCase();
        return base === want || base.replace(/\.[^.]+$/, '') === wantNoExt;
      })
      .map((x) => x.name);
    const fuzzy = fuzzyHits.length ? `；近似匹配：${fuzzyHits.join('、')}` : '';
    throw new Error(`语音库里找不到「${raw}」${fuzzy}。${hint}`);
  }

  /**
   * 操作者通道（CLI）的路径解析：允许绝对路径（操作者本来就能读本机文件），
   * 相对路径先按「语音库」解析，再按当前工作目录解析 —— 这样两种直觉写法都成立。
   * base64/http 来源仍然禁止：语音应来自本地文件，别让 CLI 变成任意 URL 的外发口子。
   */
  function resolveVoicePathForOperator(input) {
    const vc = voiceCfg();
    const raw = String(input ?? '').trim();
    if (!raw) throw new Error('缺少音频路径');
    if (/^(base64:\/\/|data:|https?:\/\/)/i.test(raw)) {
      throw new Error('语音只接受本地文件；不接受 base64://、data: 或 http(s):// 来源');
    }
    const r = resolveAudioSource(raw, { voiceDir: vc.dir });
    if (r.path) return { path: r.path, via: r.via, resolvedFrom: raw };
    const fuzzy = r.candidates?.length ? `；语音库近似匹配：${r.candidates.map((c) => path.basename(c.path)).join('、')}` : '';
    throw new Error(`找不到音频「${raw}」${fuzzy}`);
  }

  /**
   * 语音发送限流：与文本发送分开计数，避免语音吃掉聊天额度（也避免聊天把语音额度耗光）。
   *
   * 只**检查**不占额度：额度在真正发出去之后才由 voiceBudgetCommit 记账 ——
   * 这样参数错、被审计拦截、网关失败都不会白白吃掉配额（否则连失败几次就被假 429 卡住）。
   */
  function voiceBudgetCheck(scopeKey, cfgV) {
    const now = Date.now();
    const bucket = voiceSendTimes.get(scopeKey) ?? [];
    const inMinute = bucket.filter((t) => now - t < 60000);
    const inHour = bucket.filter((t) => now - t < 3600000);
    // 限流不是故障：带上 code/hint，避免被转述成“TTS 掉线”（2026-10-30 实测踩到）。
    const limited = (per, n) => {
      const err = new Error(`语音发送频率超限（每${per}最多 ${n} 条），请稍后再试`);
      err.code = 'voice.rate-limited';
      err.stage = 'send';
      err.hint = '这是发送限流，不是 TTS 故障：等一会儿再发，或调大 socialV2.voice.maxPerMinute / maxPerHour';
      return err;
    };
    if (cfgV.maxPerMinute > 0 && inMinute.length + 1 > cfgV.maxPerMinute) throw limited('分钟', cfgV.maxPerMinute);
    if (cfgV.maxPerHour > 0 && inHour.length + 1 > cfgV.maxPerHour) throw limited('小时', cfgV.maxPerHour);
  }

  /** 语音真正发出后记账（顺带裁掉超过 1 小时的旧时间戳，避免数组无界增长）。 */
  function voiceBudgetCommit(scopeKey, at = Date.now()) {
    const bucket = (voiceSendTimes.get(scopeKey) ?? []).filter((t) => at - t < 3600000);
    bucket.push(at);
    voiceSendTimes.set(scopeKey, bucket);
  }

  /**
   * 底层发送：把音频作为 record 段交给 SnowLuma。
   * guard=true（agent 通道）时，发送前必须通过 captureSendGuard —— 会话/模式/白名单任一变
   * 就放弃发送；guard=false（操作者通道）时不套会话闸门（操作者可能不在任何会话里）。
   *
   * audio 可传音量设置 { volume, normalize, loudness }：SnowLuma 的 record 段没有增益字段，
   * 所以音量必须在本地用 ffmpeg 调好再发（临时文件发完即删）。
   */
  async function sendVoiceV2(key, filePath, { guard = false, audit = true, audio = null } = {}) {
    const vc = voiceCfg();
    // 注意：这里**不检查** vc.enabled —— 那是「AI 能不能发语音」的开关，判定放在
    // AI 路由（/api/socialV2/send-voice）与 sendVoiceForV2 里。底层只管发，
    // 否则"默认不启用"会连操作者通道（CLI / 控制台面板 / 图形界面）一起封死。
    if (audit) assertOutboundAuditOk(key, `[语音:${path.basename(filePath)}]`);
    let info;
    try {
      info = await inspectAudio(filePath, { maxBytes: vc.maxBytes, maxSeconds: vc.maxSeconds });
    } catch (error) {
      throw new Error(`音频检查失败：${error?.message ?? error}`);
    }
    if (!info.ok) throw new Error(`音频不可发送：${info.error}`);

    // 音量处理（默认原样 → 不产生临时文件）
    let processed;
    try {
      processed = await processAudioVolume(filePath, {
        volume: audio?.volume ?? vc.defaultVolume,
        normalize: audio?.normalize === true,
        loudness: audio?.loudness ?? vc.loudness,
        ffmpegPath: vc.ffmpegPath
      });
    } catch (error) {
      throw new Error(`音量处理失败：${error?.message ?? error}`);
    }
    const sendPath = processed.path;

    const assertSendAllowed = guard ? captureSendGuard(key) : null;
    const [kind, id] = key.split(':');
    const recordSegment = { type: 'record', data: { file: sendPath } };
    let resolveSend;
    let rejectSend;
    const sendPromise = new Promise((resolve, reject) => { resolveSend = resolve; rejectSend = reject; });
    sendChain = sendChain.then(async () => {
      try {
        if (assertSendAllowed) assertSendAllowed();
        // 语音条比图片大、要过一次 SILK 转码，给 60s 预算（文本/图片共用同一 sendChain，
        // 所以这条语音发完之前后面的文本会自然排队，不会插队到语音前面）。
        const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
        const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
        const params = kind === 'private'
          ? { user_id: Number(id), message: [recordSegment] }
          : { group_id: Number(id), message: [recordSegment] };
        const res = await fetch(`${httpUrl}/${action}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
          },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(60000)
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
          const hint = res.status === 426 ? '（HTTP 426：snowluma.httpUrl 可能指向了 WebSocket 端口）' : '';
          throw new Error(`OneBot ${action} 失败: ${body.wording || body.retcode || res.status}${hint}`);
        }
        resolveSend(body.data);
      } catch (error) {
        rejectSend(error);
      }
    });
    try {
      const data = await sendPromise;
      return {
        messageId: data?.message_id ?? null,
        bytes: info.size,
        duration: info.duration ?? null,
        codec: info.codec ?? '',
        warnings: info.warnings ?? [],
        detail: describeAudio(info),
        // 音量处理信息：mode='original' 表示没动过（没产生临时文件）
        audioProcessing: processed.detail,
        volume: processed.volume,
        loudness: processed.loudness,
        audioMode: processed.mode
      };
    } finally {
      // 音量处理产物是一次性的：发完（或失败）就删，别把 temp 撑大
      cleanupTemp(sendPath, processed.converted);
    }
  }

  /** 把「我发了条语音」写进二代会话的 recentMessages，让 AI 自己知道刚发过什么。 */
  function recordVoiceSentV2(key, sent, label) {
    const st = getSocialV2State(key);
    const display = label || `[语音 ${sent.detail}]`;
    const entry = {
      messageId: sent.messageId ? String(sent.messageId) : null,
      sender: '我',
      text: truncateText(display, 200),
      plain: truncateText(display, 200),
      quoteTargetIsSelf: false,
      isOwner: true,
      ownerLabel: '我',
      isSelf: true,
      at: Date.now()
    };
    st.recentMessages.push(entry);
    rememberReviewDialogueV2(st, entry);
    // [localpatch:memory-hold] 她自己发语音也是活动：静默计时重新开始。
    noteMemoryActivityV2(key, st);
    if (st.recentMessages.length > 200) st.recentMessages = st.recentMessages.slice(-200);
    st.lastAiReplyAt = entry.at;
    st.lastActionAt = entry.at;
    st.wakeConfig.noActionCount = 0;
    saveSocialV2State();
  }

  /**
   * 发完语音后的**落地验证**：把这条消息从网关读回来，确认它真的带着 record 段。
   *
   * 为什么不用 fetch_ptt_text 做这件事：那个动作依赖 QQ 侧的语音转写结果，
   * 而**自己发出去的**语音根本不会产生转写（实测 retcode=100「消息中不包含语音」）。
   * 想让 AI 确认「语音真的发出去了」，唯一可靠的证据是 get_msg 回读到的 record 段。
   * 返回 { confirmed, file, duration } 或 null（读不回来不影响"已发送"这个事实）。
   */
  async function verifyVoiceMessageSent(messageId) {
    if (!messageId) return null;
    try {
      const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
      const res = await fetch(`${httpUrl}/get_msg`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
        },
        body: JSON.stringify({ message_id: Number(messageId) }),
        signal: AbortSignal.timeout(30000)
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.status !== 'ok' || body.retcode !== 0) return null;
      const segments = Array.isArray(body.data?.message) ? body.data.message : [];
      const record = segments.find((s) => s?.type === 'record');
      if (!record) return null;
      // 注意：只回报「确认成功 + 时长」，**不回传 file/url**。
      // 私聊消息里 get_msg 会把源文件路径塞进 url（如 D:\...\audio\xxx.mp3），
      // 回给 AI 就等于把本机路径写进模型上下文（也会被敏感信息审计拦）。
      return {
        confirmed: true,
        duration: record.data?.duration != null ? Number(record.data.duration) : null
      };
    } catch (error) {
      log(`[voice] 发送后回读校验失败（不影响已发送）：${error?.message ?? error}`);
      return null;
    }
  }

  /**
   * AI 通道入口：解析引用 → 限流 → 发送 → 记账 → 回读校验。
   * 返回 { messageId, detail, verified, readback }。
   */
  async function sendVoiceForV2(key, voiceRef, { label = '', verify = null, readback = false, audio = null, resolved = null } = {}) {
    const vc = voiceCfg();
    if (!vc.enabled) throw new Error('语音功能已关闭（socialV2.voice.enabled=false）');
    // resolved：调用方已经拿到文件（如 text→TTS），就跳过「语音库查找」这一步。
    const target = resolved ?? resolveVoicePathForV2(voiceRef);
    // 音量参数校验前置（AI 传错时给出可读错误，而不是让 ffmpeg 报奇怪的错）
    if (audio) resolveAudioProcessing({ volume: audio.volume ?? vc.defaultVolume, normalize: audio.normalize === true, loudness: audio.loudness ?? vc.loudness });
    voiceBudgetCheck(key, vc);
    const sent = await sendVoiceV2(key, target.path, { guard: true, audit: true, audio });
    voiceBudgetCommit(key);
    recordVoiceSentV2(key, sent, label);
    log(`[voice] ${key} 已发送语音 ${path.basename(target.path)} (${sent.detail}, messageId=${sent.messageId ?? '?'})`);
    appendActivity(`${key} [voice] 发送语音 ${path.basename(target.path)} (${sent.detail})`);
    let readbackText = null;
    const wantReadback = readback === true;
    if (wantReadback && sent.messageId) {
      try {
        const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
        const res = await fetch(`${httpUrl}/fetch_ptt_text`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
          },
          body: JSON.stringify({ message_id: String(sent.messageId) }),
          signal: AbortSignal.timeout(30000)
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok && body.status === 'ok' && body.retcode === 0) readbackText = body.data?.text ?? '';
      } catch (error) {
        log(`[voice] 语音转写回读失败（不影响已发送）：${error?.message ?? error}`);
      }
    }
    // 默认做「回读到 record 段」的落地校验；转写按需（自己发的语音通常没有转写）。
    const wantVerify = verify === true || (verify !== false && vc.autoReadback);
    const verification = wantVerify ? await verifyVoiceMessageSent(sent.messageId) : null;
    return { ...sent, key, file: target.path, via: target.via, verification, readback: readbackText };
  }

  // 发送一个收藏表情（按 emoji_id/url/md5 解析，发图片段）。
  async function sendStickerV2(key, stickerRef, options = {}) {
    const assertSendAllowed = captureSendGuard(key);
    // 发送前强制同步一次，确保“刚新增的表情能立即用、刚删除的表情不会继续发”。
    const synced = await syncStickerLibrary(true);
    const entry = findSticker(synced?.entries ?? stickerEntries, stickerRef);
    if (!entry) throw new Error(`找不到表情 ${stickerRef}，请先用 qq_list_stickers 获取有效 id（也可以直接用编号 "#01" 发送）`);
    const url = entry.url;
    if (!url) throw new Error(`表情 ${entry.id} 没有可发送的图片地址`);
    const [kind, id] = key.split(':');
    const segments = [];
    const replyToMessageId = options.replyToMessageId;
    const atUserId = options.atUserId;
    // 仿真常识：一条消息只能是一张表情，不能在同一气泡里附带文字说明。
    // 想说的话请用 qq_send_message / qq_reply 作为单独气泡发送。
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      const rid = String(replyToMessageId).trim();
      if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
      segments.push({ type: 'reply', data: { id: rid } });
    }
    if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
      const at = String(atUserId).trim();
      if (!/^\d+$/.test(at)) throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
      segments.push({ type: 'at', data: { qq: at } });
    }
    // 在桥接内完成带 DNS 固定、逐跳校验和大小限制的下载；不能把 URL 交给网关重新抓取。
    let image;
    try {
      image = await safeFetchBuffer(url, MAX_MEDIA_BYTES);
    } catch (error) {
      throw new Error(`表情 ${entry.id} 的图片下载失败（QQ CDN 网络异常或地址已失效）：${error?.message ?? error}`);
    }
    segments.push({ type: 'image', data: { file: 'base64://' + image.buffer.toString('base64') } });
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    // 与文本发送共用 sendChain，保证“先文字后表情”的真人顺序不被并发工具调用打乱。
    let sendResolve;
    let sendReject;
    const sendResult = new Promise((resolve, reject) => {
      sendResolve = resolve;
      sendReject = reject;
    });
    sendChain = sendChain.then(async () => {
      try {
        // 真人发表情前通常会有短暂停顿，避免“文字刚发完表情立刻跟上”的机械感。
        await sleep(randInt(800, 2000));
        assertSendAllowed();
        const res = await fetch(`${httpUrl}/${action}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
          },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(15000)
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
          const hint = res.status === 426 ? '（HTTP 426：snowluma.httpUrl 可能指向了 WebSocket 端口，请检查 config.json 的 snowluma.httpUrl 是否为 OneBot HTTP API 地址）' : '';
          throw new Error(`OneBot ${action} 失败: ${body.wording || body.retcode || res.status}${hint}`);
        }
        sendResolve(body.data);
      } catch (error) {
        sendReject(error);
      }
    });
    const data = await sendResult;
    // 更新本地使用统计
    const updated = markStickerUsed(stickerEntries, entry.id, 'sticker');
    stickerEntries = updated.entries;
    saveStickerStoreSafe();
    return { entry: updated.entry, messageId: data?.message_id ?? null };
  }

  // 更新本地 AI 认知（含义/标签/用法/情绪/内容/关键词）。
  // patch 形式，方便收藏、备注、控制台三条通道共用同一套字段校验（见 applyStickerNote）。
  function applyStickerNoteV2(stickerId, patch = {}) {
    const clean = {};
    if (patch.note !== undefined && patch.note !== null) clean.note = String(patch.note);
    if (patch.tags !== undefined && patch.tags !== null) clean.tags = Array.isArray(patch.tags) ? patch.tags.map(String) : String(patch.tags).split(/[,，\s]+/);
    if (patch.usage !== undefined && patch.usage !== null) clean.usage = String(patch.usage);
    if (patch.emotion !== undefined && patch.emotion !== null) clean.emotion = String(patch.emotion);
    if (patch.emotionAlt !== undefined && patch.emotionAlt !== null) clean.emotionAlt = Array.isArray(patch.emotionAlt) ? patch.emotionAlt.map(String) : String(patch.emotionAlt).split(/[,，\s]+/);
    if (patch.content !== undefined && patch.content !== null) clean.content = String(patch.content);
    if (patch.keywords !== undefined && patch.keywords !== null) clean.keywords = Array.isArray(patch.keywords) ? patch.keywords.map(String) : String(patch.keywords).split(/[,，\s]+/);
    const updated = applyStickerNote(stickerEntries, stickerId, clean);
    if (!updated.entry) return null;
    stickerEntries = updated.entries;
    saveStickerStoreSafe();
    return updated.entry;
  }

  // 给「刚到的消息」算一条表情推荐（编号 + 情绪 + 内容）。
  //
  // 为什么不能只放在唤醒提示里：消息经常**在 AI 已经醒着的时候**到达（长轮询
  // qq_wait_for_messages、或翻 qq_get_unread_messages），这时不会重新构建唤醒提示，
  // 模型只看得到工具返回的 newMessages。2026-10-24 02:14 实测：402 群里
  // 「求求别再嘲笑我的回复了」正好在 wait 期间到达，唤醒提示里的推荐根本没机会出现，
  // 模型只回了一句文字。所以 wait / unread 的返回里也要带同一份推荐。
  function stickerMatchFor(messages) {
    const stickerCfg = cfg.socialV2?.sticker ?? {};
    if (stickerCfg.enabled === false || stickerCfg.includeInPrompt === false) return null;
    if (!Array.isArray(stickerEntries) || !stickerEntries.length) return null;
    // 只看最近 4 条：未读一次可能几十条，全拼进去会把当前情绪稀释掉
    const list = (Array.isArray(messages) ? messages : []).filter((m) => m && !m.isSelf).slice(-4);
    const windowText = list.map((m) => String(m.text || m.plain || '')).join(' ').replace(/\s+/g, ' ').trim();
    if (!windowText) return null;
    // 优先盯「最新一条」：群聊里要接的通常就是最后这句。
    // 用 4 条窗口时，一句「求求别再嘲笑我的回复」会被前后几条闲聊稀释成只有情绪分，
    // #05/#06 打平后按编号排序，结果推不出最贴切的那张（2026-10-24 实测）。
    // 太短（「哈哈」「[图片]」）就没有语义，退回窗口。
    const lastText = String(list[list.length - 1]?.text || list[list.length - 1]?.plain || '').replace(/\s+/g, ' ').trim();
    const focusText = lastText.length >= 4 ? lastText : windowText;
    const matchCfg = stickerCfg.match ?? {};
    const rankOpts = {
      topK: Math.max(1, Math.min(3, Number(matchCfg.topK) || 2)),
      minScore: Number.isFinite(Number(matchCfg.minScore)) ? Number(matchCfg.minScore) : undefined
    };
    let ranked = rankStickers(stickerEntries, focusText, rankOpts);
    let usedText = focusText;
    if (!ranked.length && focusText !== windowText) {
      ranked = rankStickers(stickerEntries, windowText, rankOpts);
      usedText = windowText;
    }
    if (!ranked.length) return null;
    const moods = detectEmotions(usedText).slice(0, 2).map((h) => h.label);
    return {
      hint: buildStickerMatchHint(ranked, { moods, max: ranked.length }),
      moods,
      matches: ranked.map((r) => ({
        no: r.no,
        ref: `#${String(r.no).padStart(2, '0')}`,
        emotion: r.emotionLabel,
        content: r.content,
        score: r.score
      }))
    };
  }

  // 修改 QQ 账号里的收藏表情备注（modify_custom_face），并同步本地 desc。
  async function setStickerRemarkV2(stickerId, remark) {
    const synced = await syncStickerLibrary(false);
    const entry = findSticker(synced?.entries ?? stickerEntries, stickerId);
    if (!entry) throw new Error(`找不到表情 ${stickerId}，请先用 qq_list_stickers 获取有效 id`);
    const cleanRemark = String(remark ?? '').trim().slice(0, 50);
    const response = await bot.request('modify_custom_face', { emoji_id: entry.id, desc: cleanRemark });
    if (!response || response.status !== 'ok' || response.retcode !== 0) {
      throw new Error(`modify_custom_face 失败: ${response?.wording || response?.retcode || 'unknown'}`);
    }
    const updated = applyStickerNote(stickerEntries, entry.id, {});
    // 直接改 desc（保留本地认知）
    const idx = (updated.entries || []).findIndex((e) => e.id === entry.id);
    if (idx >= 0) {
      updated.entries[idx] = { ...updated.entries[idx], desc: cleanRemark, updatedAt: new Date().toISOString() };
    }
    stickerEntries = updated.entries;
    saveStickerStoreSafe();
    return stickerEntries.find((e) => e.id === entry.id) || null;
  }

  // 收藏聊天里的一张表情（add_custom_face），并按 AI 看到的含义写简短备注（modify_custom_face）。
  async function collectStickerV2(key, messageRef, remark, meta = {}) {
    const assertSendAllowed = captureSendGuard(key);
    const st = getSocialV2State(key);
    const found = (st.recentMessages || []).find((m) => m && (String(m.seq) === String(messageRef) || (m.messageId && String(m.messageId) === String(messageRef))));
    if (!found) throw new Error('找不到这条消息，请确认 messageId/seq 有效且属于当前会话');
    if (found.isSelf) throw new Error('不能收藏自己发的表情，只能收藏群友发的');
    const mediaList = Array.isArray(found.media) ? found.media : [];
    if (!mediaList.length) throw new Error('这条消息没有可收藏的图片/表情');
    const media = mediaList[0];
    let file = '';
    if (media?.kind === 'image') {
      // 优先取图片字节转 base64，避免 SnowLuma 直接下载聊天图片 URL 失败（带签名/防盗链）。
      // 严禁把消息里的原始 media.url / media.file 直接交给 OneBot 去下载：那会绕过 SSRF/本地文件防护。
      const img = await fetchOneBotImage(media);
      if (img?.buffer) {
        file = 'base64://' + img.buffer.toString('base64');
      } else {
        throw new Error('无法安全获取该图片字节，已拒绝收藏');
      }
    } else if (media?.kind === 'face') {
      const face = await fetchFaceMedia(media);
      if (face?.buffer) file = 'base64://' + face.buffer.toString('base64');
    }
    if (!file) throw new Error('无法获取该表情的图片源');
    assertSendAllowed();
    const addRes = await bot.request('add_custom_face', { file });
    if (!addRes || addRes.status !== 'ok' || addRes.retcode !== 0) {
      throw new Error(`add_custom_face 失败: ${addRes?.wording || addRes?.retcode || 'unknown'}`);
    }
    const emojiId = String(addRes.data?.emoji_id || '');
    if (!emojiId) throw new Error('add_custom_face 未返回 emoji_id');
    const maxRemarkChars = Math.max(1, Number(cfg.socialV2?.sticker?.collect?.maxRemarkChars) || 20);
    const cleanRemark = String(remark ?? '').trim().slice(0, maxRemarkChars);
    if (cleanRemark) {
      assertSendAllowed();
      const modRes = await bot.request('modify_custom_face', { emoji_id: emojiId, desc: cleanRemark });
      if (!modRes || modRes.status !== 'ok' || modRes.retcode !== 0) {
        log(`[sticker] 收藏成功但备注失败 ${emojiId}: ${modRes?.wording || modRes?.retcode || 'unknown'}`);
      }
    }
    // 强制刷新本地库，让刚收藏的表情立即可用（并在合并时拿到编号 + 兜底情绪/内容）。
    const synced = await syncStickerLibrary(true);
    const entry = findSticker(synced?.entries ?? stickerEntries, emojiId);
    // 收藏时模型看过图，顺手给的 emotion/content 比事后自动推断准，直接落到本地库。
    let tagged = entry;
    if (entry && (meta.emotion || meta.content || (Array.isArray(meta.keywords) && meta.keywords.length))) {
      tagged = applyStickerNoteV2(entry.id, {
        emotion: meta.emotion,
        content: meta.content,
        keywords: meta.keywords
      }) || entry;
    }
    return { emojiId, entry: tagged || null, remark: cleanRemark };
  }

  function saveSlangStore() {
    if (!slangStoreWritable) {
      log('⚠️ 黑话库处于只读降级状态（启动时加载失败），本次改动不落盘');
      return;
    }
    try {
      const result = saveSlang(SLANG_FILE, slangEntries);
      if (result?.dropped > 0) {
        slangEntries = result.entries;
        log(`黑话库超过 ${SLANG_MAX_ENTRIES} 条上限，已按「已确认优先」丢弃 ${result.dropped} 条最不活跃的词条`);
      }
    } catch (error) { log('保存黑话库失败:', error?.message ?? error); }
  }

  function queueSlangTask(fn) {
    slangTaskChain = slangTaskChain.then(fn).catch((error) => log('黑话学习任务异常:', error?.message ?? error));
    return slangTaskChain;
  }

  async function ensureSlangLearnerSession() {
    const preset = resolvePresetName(cfg.slang?.learnerPreset || cfg.agentPreset, { strict: true });
    if (!preset) throw new Error('黑话学习缺少已验证的安全 preset，拒绝创建或复用会话');
    const dir = path.join(STATE_DIR, 'slang-agent');
    const saved = readJsonSafe(SLANG_SESSION_FILE, null);
    // 旧记录没有 preset 元数据，无法证明其权限，必须重新创建。
    if (saved?.preset !== preset) invalidateSlangLearnerSession();
    // [localpatch:slang-workspace] 会话的 working-directory 是创建时固定下来的，之后不改：
    // 仓库从 surfcore 改名成 coreecho 后 STATE_DIR 变了，复用的老会话每一次 turn 都被 DSH
    // 拒成 `reason.kind='error'`（原文：working-directory: directory does not exist:
    // "C:\Users\Muxi\surfcore\state\slang-agent"），日志只剩「学习会话 turn 未正常完成：error」。
    // 所以复用前必须确认这条记录是在**当前** STATE_DIR 下建的，否则重建。
    else if (saved?.sessionId && saved?.dir !== dir) {
      log(`黑话学习会话 ${saved.sessionId} 的工作目录(${saved.dir || '未记录'})与当前(${dir})不一致，重建`);
      invalidateSlangLearnerSession();
    }
    if (slangLearnerSessionId) {
      learnerSessions.add(slangLearnerSessionId);
      api.events.follow(slangLearnerSessionId);
      return slangLearnerSessionId;
    }
    if (saved?.sessionId && saved.preset === preset) {
      // 复用前先确认 DSH 侧那个会话还在：工作区被清理、DSH 重置或归档竞态之后，
      // 这个 id 已经不存在了。以前这里只 follow + selectModel 却**不看返回值**，
      // 于是每个黑话窗口都往一个死会话里发，日志只剩 "session/not-found"，
      // 黑话学习等于永久停摆（本机实际发生过：session-a99af7de 被清掉后一直失败）。
      const candidate = String(saved.sessionId);
      const applied = await ensureChatModel(candidate);
      if (applied === 'not-found') {
        log(`黑话学习会话 ${candidate} 在 DSH 侧已不存在，重建`);
        invalidateSlangLearnerSession();
      } else {
        slangLearnerSessionId = candidate;
        learnerSessions.add(slangLearnerSessionId);
        api.events.follow(slangLearnerSessionId);
        return slangLearnerSessionId;
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    const wsValue = unwrap(await api.workspace.create({ path: dir }), 'slang workspace.create');
    const workspaceTitle = cfg.slang?.workspaceTitle || 'QQ 黑话学习';
    if (wsValue.created && workspaceTitle) {
      try { await api.workspace.rename({ workspaceId: wsValue.workspace.workspaceId, title: workspaceTitle }); } catch {}
    }
    const params = { workspaceId: wsValue.workspace.workspaceId };
    params.agentPreset = preset;
    const value = unwrap(await api.sessions.create(params), 'slang session.create');
    slangLearnerSessionId = value.sessionId;
    learnerSessions.add(slangLearnerSessionId);
    api.events.follow(slangLearnerSessionId);
    await ensureChatModel(slangLearnerSessionId);
    fs.mkdirSync(STATE_DIR, { recursive: true });
    atomicWriteJson(SLANG_SESSION_FILE, { sessionId: slangLearnerSessionId, preset, dir });
    log(`黑话学习会话已创建：${slangLearnerSessionId}`);
    return slangLearnerSessionId;
  }

  function invalidateSlangLearnerSession() {
    // 如果在途任务仍在使用旧会话，先保留 learnerSessions 以便事件继续被消费；
    // 没有等待/收集中的旧会话才从集合移除。
    const oldId = slangLearnerSessionId;
    slangLearnerSessionId = null;
    if (oldId && !learnerWaiters.has(oldId) && !learnerCollectors.has(oldId)) {
      learnerSessions.delete(oldId);
    }
    try { fs.unlinkSync(SLANG_SESSION_FILE); } catch {}
  }

  function waitLearnerTurn(sessionId, timeoutMs = 120000) {
    let settled = false;
    let timer = null;
    let waiter = null;
    const removeWaiter = () => {
      const arr = learnerWaiters.get(sessionId) ?? [];
      const idx = arr.indexOf(waiter);
      if (idx >= 0) arr.splice(idx, 1);
      if (arr.length === 0) learnerWaiters.delete(sessionId);
    };
    const promise = new Promise((resolve, reject) => {
      waiter = {
        timer: null,
        resolve: (text) => { if (settled) return; settled = true; clearTimeout(timer); removeWaiter(); resolve(text); },
        reject: (error) => { if (settled) return; settled = true; clearTimeout(timer); removeWaiter(); reject(error); },
      };
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        removeWaiter();
        const error = new Error(`等待学习会话 turn 超时(${timeoutMs}ms)`);
        error.code = 'LEARNER_TURN_TIMEOUT';
        reject(error);
      }, timeoutMs);
      waiter.timer = timer;
      const arr = learnerWaiters.get(sessionId) ?? [];
      arr.push(waiter);
      learnerWaiters.set(sessionId, arr);
    });
    // 调用方在 prompt 失败时取消，别让一个永远不会来的 waiter 拖 120 秒。
    promise.cancel = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      removeWaiter();
    };
    return promise;
  }

  async function runSlangExtraction(key) {
    if (cfg.slang?.enabled === false) return;
    if (!dshReady) return;
    const messages = slangWindows.get(key) ?? [];
    const min = Math.max(1, Number(cfg.slang?.extractMinMessages ?? 10));
    if (messages.length < min) return;

    let sessionId;
    try {
      sessionId = await ensureSlangLearnerSession();
    } catch (error) {
      log(`黑话学习会话创建失败 (${key}):`, error?.message ?? error);
      return;
    }

    const promptText = buildExtractionPrompt(messages);
    // 关键顺序：先注册 waiter，再发 prompt。
    // DSH 可能在 prompt 的 HTTP 响应返回前就发出 turn/start、turn/end；
    // 旧顺序会先收完答案、再注册等待者，答案直接丢失，只能等 120 秒超时。
    const turnWait = waitLearnerTurn(sessionId);
    // prompt 本身如果慢过 120s，turnWait 会先 reject；先挂一个空 catch 防止
    // Node 把它当成 unhandled rejection。真正的 await 仍在下面，错误照常处理。
    turnWait.catch(() => {});
    try {
      const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content: [{ type: 'text', text: promptText }] });
      if (!accepted.result.ok) {
        turnWait.cancel();
        const code = String(accepted.result.error?.code ?? '');
        const message = String(accepted.result.error?.message ?? '');
        // 只有明确“会话不存在”才作废；不要用泛化的“会话”判断。
        if (/not[- ]?found|404|session\/not-found/i.test(`${code} ${message}`)) invalidateSlangLearnerSession();
        log(`黑话提取被拒 (${key}): ${code}: ${message}`);
        return;
      }
      const output = await turnWait;
      const items = parseExtractionJson(output);
      if (!items.length) {
        log(`黑话提取：${key} 未发现候选`);
        const win = slangWindows.get(key) ?? [];
        slangWindows.set(key, win.slice(messages.length));
        return;
      }
      let added = 0;
      let updated = 0;
      const researchCandidates = [];
      const thresholds = Array.isArray(cfg.slang?.inferenceThresholds) ? cfg.slang.inferenceThresholds.map(Number).filter(Boolean) : [2, 4, 8];
      const seenContents = new Set();
      for (const item of items) {
        if (seenContents.has(item.content)) continue;
        seenContents.add(item.content);
        const idx = Number(item.source_id) - 1;
        const src = Number.isInteger(idx) && idx >= 0 && idx < messages.length ? messages[idx] : null;
        const evidence = src ? [{ key, sender: src.sender, text: src.text, time: src.time }] : [];
        const result = upsertSlangEntry(slangEntries, item.content, { evidence, countIncrement: 1 });
        if (result.created) added += 1; else updated += 1;
        if (result.entry && result.entry.status === SLANG_STATUS.CANDIDATE && thresholds.includes(result.entry.count) && result.entry.count > result.entry.lastInferenceCount) {
          researchCandidates.push(result.entry);
        }
      }
      const win = slangWindows.get(key) ?? [];
      slangWindows.set(key, win.slice(messages.length));
      saveSlangStore();
      log(`黑话提取：${key} 新增 ${added} 条，更新 ${updated} 条`);
      if (researchCandidates.length && cfg.slang?.autoResearch !== false) {
        queueSlangTask(() => runSlangResearch(researchCandidates));
      }
    } catch (error) {
      turnWait.cancel();
      if (error?.code === 'LEARNER_TURN_TIMEOUT') {
        log('黑话提取等待超时：重建学习会话，避免旧 turn 继续影响下一轮');
        invalidateSlangLearnerSession();
      } else if (/not[- ]?found|404|session\/not-found/i.test(String(error?.message ?? error))) {
        invalidateSlangLearnerSession();
      }
      log(`黑话提取失败 (${key}):`, error?.message ?? error);
    }
  }

  async function runSlangResearch(candidates) {
    if (!candidates || !candidates.length) return;
    if (cfg.slang?.enabled === false) return;
    if (!dshReady) return;
    // 过滤掉已经在研究队列里的候选，避免同一批被重复排队研究。
    const targets = candidates.filter((e) => e && !slangResearchingIds.has(e.id));
    if (!targets.length) return;
    for (const e of targets) slangResearchingIds.add(e.id);
    let sessionId;
    try {
      sessionId = await ensureSlangLearnerSession();
    } catch (error) {
      for (const e of targets) slangResearchingIds.delete(e.id);
      log('黑话研究会话创建失败:', error?.message ?? error);
      return;
    }
    const promptText = buildResearchPrompt(targets);
    const turnWait = waitLearnerTurn(sessionId);
    // prompt 本身如果慢过 120s，turnWait 会先 reject；先挂一个空 catch 防止
    // Node 把它当成 unhandled rejection。真正的 await 仍在下面，错误照常处理。
    turnWait.catch(() => {});
    try {
      const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content: [{ type: 'text', text: promptText }] });
      if (!accepted.result.ok) {
        turnWait.cancel();
        const code = String(accepted.result.error?.code ?? '');
        const message = String(accepted.result.error?.message ?? '');
        if (/not[- ]?found|404|session\/not-found/i.test(`${code} ${message}`)) invalidateSlangLearnerSession();
        log(`黑话研究被拒: ${code}: ${message}`);
        return;
      }
      const output = await turnWait;
      const results = parseResearchJson(output);
      for (const r of results) {
        const entry = slangEntries.find((e) => e.content === r.content);
        if (!entry) continue;
        // 只有明确确认（confirmed: true）的结果才写入解释字段；
        // 不确定/未确认的结果保留原状，允许后续再次研究。
        if (r.confirmed !== true) {
          log(`黑话研究：${r.content} 未确认，保留候选待后续研究`);
          continue;
        }
        if (r.meaning) entry.meaning = r.meaning;
        if (r.usage) entry.usage = r.usage;
        if (r.example) entry.example = r.example;
        if (r.risk) entry.risk = r.risk;
        if (Array.isArray(r.sources) && r.sources.length) entry.sources = r.sources.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 10);
        entry.lastInferenceCount = entry.count;
        entry.updatedAt = new Date().toISOString();
      }
      saveSlangStore();
      log(`黑话研究：已更新 ${results.length} 条候选解释`);
    } catch (error) {
      turnWait.cancel();
      if (error?.code === 'LEARNER_TURN_TIMEOUT') {
        log('黑话研究等待超时：重建学习会话，避免旧 turn 继续影响下一轮');
        invalidateSlangLearnerSession();
      } else if (/not[- ]?found|404|session\/not-found/i.test(String(error?.message ?? error))) {
        invalidateSlangLearnerSession();
      }
      log('黑话研究失败:', error?.message ?? error);
    } finally {
      for (const e of targets) slangResearchingIds.delete(e.id);
    }
  }

  function maybeQueueSlangExtraction(key) {
    if (cfg.slang?.enabled === false) return;
    if (!dshReady) return;
    const cooldown = Number(cfg.slang?.extractCooldownMs ?? 300000);
    const last = slangExtractionCooldowns.get(key) ?? 0;
    if (Date.now() - last < cooldown) return;
    const messages = slangWindows.get(key) ?? [];
    const min = Math.max(1, Number(cfg.slang?.extractMinMessages ?? 10));
    if (messages.length < min) return;
    slangExtractionCooldowns.set(key, Date.now());
    queueSlangTask(() => runSlangExtraction(key));
  }

  // 黑话学习素材入口：群聊普通消息进入滚动窗口（命令/角色控制语不学；
  // 只学当前消息自己的文字，不学引用原文）。一代/二代共用。
  function feedSlangWindow(key, sender, plainContent) {
    if (cfg.slang?.enabled === false) return;
    if (!key || !plainContent || typeof plainContent !== 'string') return;
    const text = plainContent.trim();
    if (!text || text.startsWith('/')) return;
    if (/进入角色扮演|退出角色扮演|切换角色|设置角色|改角色|换角色|关闭角色扮演|开启角色扮演/.test(text)) return;
    if (!slangWindows.has(key)) slangWindows.set(key, []);
    const win = slangWindows.get(key);
    win.push({ sender: String(sender || '未知'), text: truncateText(text, 200), time: Date.now() });
    if (win.length > 80) win.splice(0, win.length - 80);
    maybeQueueSlangExtraction(key);
  }

  // AI 提交黑话候选的限频：防止单个会话在短时间内刷大量候选。
  function allowSlangSubmit(key) {
    const now = Date.now();
    const arr = (slangSubmitTimes.get(key) ?? []).filter((t) => now - t < 60 * 60 * 1000);
    const recentMinute = arr.filter((t) => now - t < 60 * 1000).length;
    const MAX_PER_MINUTE = 2;
    const MAX_PER_HOUR = 10;
    if (recentMinute >= MAX_PER_MINUTE || arr.length >= MAX_PER_HOUR) return false;
    arr.push(now);
    slangSubmitTimes.set(key, arr);
    return true;
  }

  // 返回给 AI 的“公开黑话条目”（只含安全展示字段，不泄露内部字段）。
  //
  // 刻意**不含 evidence**：证据行的形状是 `{ key, sender, text, time }`，
  // 其中 text 是提交该词条的那个会话里的消息片段、key 是那个会话的名字。
  // 黑话库是全群共享的，带上 evidence 就等于让 A 群的 AI 读到 B 群的会话名和原话。
  // 控制台要证据走 `GET /api/slang`（原始条目，含 evidence，仅控制台可达）。
  function publicSlangEntry(e) {
    return {
      id: e?.id ?? '',
      content: e?.content ?? '',
      meaning: e?.meaning ?? '',
      usage: e?.usage ?? '',
      example: e?.example ?? '',
      risk: e?.risk ?? '',
      status: e?.status ?? SLANG_STATUS.CANDIDATE,
      source: e?.source ?? 'ai',
      count: Number(e?.count) || 0,
      updatedAt: e?.updatedAt ?? ''
    };
  }

  // 已确认黑话的公开列表（按出现次数排序，最多 injectMax 条）。
  function confirmedSlangListV2() {
    const max = Math.max(1, Math.min(30, Number(cfg.slang?.injectMax) || 8));
    return slangEntries
      .filter((e) => e.status === SLANG_STATUS.CONFIRMED && e.content && e.meaning)
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
      .slice(0, max)
      .map(publicSlangEntry);
  }

  function withSlangContext(promptText) {
    const now = new Date();
    const timeLine = `【当前时间】${now.toLocaleString('zh-CN', { hour12: false })}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`;
    const parts = [timeLine];
    if (cfg.slang?.enabled !== false) {
      const block = buildSlangContext(slangEntries, cfg.slang?.injectMax ?? 8);
      if (block) parts.push(block);
    }
    return parts.join('\n\n') + '\n\n' + promptText;
  }

  if (!cfg.allow.private.length && !cfg.allow.groups.length && cfg.allowAllWhenEmpty) {
    log('⚠️  白名单为空且 allowAllWhenEmpty=true：将转发所有私聊/群聊消息给 agent');
  } else if (!cfg.allow.private.length && !cfg.allow.groups.length) {
    // 否则这是一个「静默无响应」陷阱：消息全被丢弃，用户只看到 QQ 上毫无反应。
    log(`⚠️  白名单为空且 allowAllWhenEmpty=false：不会响应任何 QQ 消息。请在 config.json 填 allow.private / allow.groups，或在控制台 http://127.0.0.1:${cfg.consolePort} 填写白名单`);
  }
  // 人的黑名单：生效范围是「所有群 + 私聊」，很容易被人误以为只是"某个群禁言"，
  // 所以启动时明确打出来，避免出现"我明明拉黑了他，怎么还不理我"。
  if (cfg.deny?.users?.length) {
    log(`🚫 人的黑名单 deny.users：${cfg.deny.users.join(', ')} —— 无论在哪个群或私聊，这些人的消息一律不入库、不触发唤醒`);
    if (cfg.ownerQQ && cfg.deny.users.map(String).includes(String(cfg.ownerQQ))) {
      log(`⚠️  管理员 QQ ${cfg.ownerQQ} 在黑名单 deny.users 里：审批、私聊、管理命令都会被忽略。请从黑名单里移除`);
    }
  }
  // deny.private 只拦私聊，群里照常回应 —— 用户实测踩过（2026-10-23：把要「彻底拉黑」的人
  // 填进了私聊黑名单，然后在群里测试发现还在回）。只提示「不在 deny.users 里的人」，
  // 免得每次启动都刷一条无关噪音。
  {
    const userSet = new Set((cfg.deny?.users ?? []).map(String));
    const privateOnly = (cfg.deny?.private ?? []).map(String).filter((id) => !userSet.has(id));
    if (privateOnly.length) {
      log(`ℹ️  deny.private 只拦私聊（这些人在群里仍会被回应）：${privateOnly.join(', ')}；`
        + '想在群里也不理，请把他们加到 deny.users（设置页 QQ →「拉黑的人」）');
    }
  }
  // 未配置管理员 QQ 时，一串功能会「静默失灵」：审批永远无法被回答（agent 一直等到超时）、
  // 管理命令全部被拒、封闭 agent 模式实际不可达。这里在启动日志里说清楚，避免排查时误判。
  if (!cfg.ownerQQ) {
    log('⚠️  未配置 ownerQQ：审批/管理命令/封闭 agent 模式将全部不可用。请在 config.json 或控制台「访问与安全」页填写管理员 QQ');
  }
  if (cfg.socialV2?.voice?.allowAbsolutePath === true) {
    // 该开关曾经允许 AI 发送语音库之外的任意本机音频文件（prompt injection 可用来外发文件）。
    // 现在无论开关如何，AI 通道都只接受语音库内的文件；这里提示它已经不再放宽边界。
    log('ℹ️  socialV2.voice.allowAbsolutePath=true 已不再放宽 AI 通道：AI 发的语音始终只允许来自语音库（库外文件请用语音工具/CLI 发送）');
  }

  // DSH 侧
  //
  // 端口兜底：DSH 桌面端每次重启都换回环端口，而会话 Cookie 把 host:port 绑进签名，
  // 端口旧了只会 401。DSH 拉起本进程时带了 DSH_WEB_URL，start-with-dsh-port.bat 会先
  // 跑 scripts/sync-dsh-port.mjs；但直接 `npm start` 两条都没走，于是「QQ 有消息、
  // DSH 毫无反应」。这里在启动时补一次探测，只针对回环地址（远程 DSH 不覆盖）。
  // 把探测到的 API 地址写回 config.json（下次启动就有正确的兜底值）。
  const persistDshBaseUrl = (found) => {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
      raw.dsh = { ...(raw.dsh ?? {}), baseUrl: found };
      fs.writeFileSync(path.join(ROOT, 'config.json'), `${JSON.stringify(raw, null, 2)}\n`);
    } catch (error) {
      log(`写回 dsh.baseUrl 失败（不影响本次运行）：${error?.message ?? error}`);
    }
  };
  // [localpatch:dsh-api-port-split] 只在回环地址上做这件事：远程 DSH 是用户显式配的，
  // 不能被本机探测覆盖。判据是「探得到一只活的 DSH」（401/200），403 不算——
  // 403 正是 Web GUI 端口对未带凭据的 /api/* 的回答，曾经被当成「连上了」。
  if (isLoopbackBaseUrl(cfg.dsh.baseUrl)) {
    if (!(await probeDshBaseUrl(cfg.dsh.baseUrl))) {
      const webHint = String(process.env.DSH_WEB_URL ?? '').trim();
      const target = await discoverDshTarget({ webUrl: webHint });
      const found = target.baseUrl;
      if (target.kind === 'browser-disabled') {
        // DSH 桌面端把「普通浏览器」拦在外面：不是端口错，是开关关着。
        log(`⚠️ DSH 在 ${found}，但桌面端「浏览器访问」是关的（403 浏览器访问已禁用）。请在 DSH 设置里打开「浏览器访问」后重试；在此之前 QQ 消息只会排队。`);
      } else if (found && found !== cfg.dsh.baseUrl) {
        log(`DSH 端口探测：${cfg.dsh.baseUrl || '（未配置）'} 不像一只活着的 DSH，实际 API 在 ${found}，本次改用它（并写回 config.json）`);
        cfg.dsh.baseUrl = found;
        persistDshBaseUrl(found);
      } else {
        log(`⚠️ DSH 端口探测：${cfg.dsh.baseUrl || '（未配置）'} 不像一只活着的 DSH，也没找到别的；QQ 消息会排队等待`);
      }
    }
  }
  const api = new NodeApiClient(cfg.dsh.baseUrl, undefined, {
    token: cfg.dsh.authToken,
    // true=用户在 config.json 里显式填的；false=从日志猜的。猜来的不优先于离线铸造。
    tokenExplicit: cfg.dsh.authTokenExplicit === true,
    header: cfg.dsh.authHeader,
    prefix: cfg.dsh.authPrefix,
    // 默认只允许把 launch token 交给回环地址；远程 DSH 需要显式 opt-in（见 dsh-client.ensureAuth）。
    allowRemote: cfg.dsh.allowRemote === true
  });
  // DSH 的模型目录 RPC：0.1.5 是 `session/modelCatalog`。**不能走基类门面**
  // `api.sessions.modelCatalog` —— 桥接钉住的 `@deepseek-ai/dsh-host-apiproxy@0.1.1-rc.2`
  // 的 sessions 门面里根本没有这个方法（只有 `models` → 已下线的 `session/models`），
  // 调用会抛 “api.sessions.modelCatalog is not a function”，让思考强度档位静默退回内置清单。
  // 这里直接用桥接自己覆写的 callUnary（它本来就是为「不依赖旧版客户端域方法」而存在的），
  // 并保留一次 `session/models` 回落以兼容更老的 DSH。
  const modelCatalogErrorLogged = new Set();
  async function fetchModelCatalog() {
    try {
      return await api.callUnary('session.modelCatalog', {});
    } catch (error) {
      const message = String(error?.message ?? error);
      if (!/not.?found|unknown|unsupported|404|invalid server-response/i.test(message)) throw error;
      return api.callUnary('session.models', {});
    }
  }

  // ── 跟随 DSH 默认模型（QQ 聊天 / QQ 黑话学习共用的那条）───────────────────
  // default 就是 agentDefaultModel.currentSelection()：装了默认模型插件时是用户固定下来的值。
  // 缓存 15s：ensureChatModel 每条消息都会调用，modelCatalog 会列全部 provider，并不便宜。
  const DEFAULT_MODEL_TTL_MS = 15 * 1000;
  // 失败只缓存 2s：原来失败也按 15s 缓存，一次抖动就把整个窗口钉在兜底模型上。
  const DEFAULT_MODEL_ERROR_TTL_MS = 2 * 1000;
  // 3s 在 DSH 忙（模型目录要列全部 provider）时经常打不满；偶发超时不该改变用哪条 API。
  const DEFAULT_MODEL_TIMEOUT_MS = 8000;
  let defaultModelCache = { at: 0, selection: null, error: '' };
  // 上一次读成功的默认模型：RPC 抖一下时沿用它，而不是跳去 config.json 的兜底模型。
  let defaultModelLastGood = null;
  let defaultModelInFlight = null;
  function invalidateDefaultModel() {
    defaultModelCache = { at: 0, selection: null, error: '' };
  }
  async function resolveDefaultModel() {
    const ttl = defaultModelCache.error === '' ? DEFAULT_MODEL_TTL_MS : DEFAULT_MODEL_ERROR_TTL_MS;
    if (Date.now() - defaultModelCache.at < ttl) return defaultModelCache.selection;
    if (defaultModelInFlight === null) {
      defaultModelInFlight = (async () => {
        try {
          const catalog = unwrap(await withTimeout(fetchModelCatalog(), DEFAULT_MODEL_TIMEOUT_MS, 'session/modelCatalog'), 'session/modelCatalog');
          const selection = defaultSelectionOf(catalog);
          if (selection === null) return { selection: null, error: 'DSH 的模型目录没有给出默认模型' };
          return { selection, error: '' };
        } catch (error) {
          return { selection: null, error: String(error?.message ?? error) };
        }
      })().finally(() => { defaultModelInFlight = null; });
    }
    const result = await defaultModelInFlight;
    if (result.selection !== null) defaultModelLastGood = result.selection;
    // 读失败时沿用上一次成功的默认模型（source 仍是 dsh-default，不会触发 config 兜底），
    // 否则一次超时就会让 QQ 会话跳到 config.json 里的另一条 API，并把那个模型写回 DSH 全局默认。
    const selection = result.selection ?? (result.error !== '' ? defaultModelLastGood : null);
    defaultModelCache = { at: Date.now(), selection, error: result.error };
    if (result.error !== '' && !modelCatalogErrorLogged.has(result.error)) {
      modelCatalogErrorLogged.add(result.error);
      log(`读取 DSH 默认模型失败${selection ? '，沿用上一次的默认模型' : '，QQ 工作区先用 config.json 的模型'}：${result.error}`);
    }
    return defaultModelCache.selection;
  }
  /** 当前是否跟随 DSH 默认模型；config.json 里只有显式 false 才算关。 */
  function followsDefaultModel() {
    return cfg.dsh?.followDefaultModel !== false;
  }
  const collectors = new Map(); // sessionId -> turn collector
  const sendToolSucceededSessions = new Set(); // sessionId：当前 turn 内 MCP 发送类工具至少成功一次
  const v2TurnStartAt = new Map(); // sessionId -> timestamp：reserved2 turn 开始时间，用于判断是否“无行动”
  const toolCallNames = new Map(); // sessionId -> Map<callId, toolName>：用于结果日志关联工具名
  const reviewWriteCallArgs = new Map(); // sessionId -> Map<callId, args>：记下 review_write 的标题/id，写完挂原文用
  const pendingSendToolCalls = new Map(); // sessionId -> Set<callId>：等待 tool/result 的发送类调用
  const reviewRoundBlockedSpeech = new Map(); // sessionId -> string[]：整理轮里被拦下的 QQ 发言，结束后送回当前 DSH 会话
  // reserved2 防“忘记设置唤醒条件”：key -> 当前是否等待 AI 处理唤醒回合 / 本回合已更新唤醒配置 / 连续未设置次数
  const pendingWakeKeys = new Set();
  // key -> 开始等待的时间戳（带租约）：正在执行 qq_wait_for_messages 长轮询的会话，防止同一会话并发挂起。
  // 存时间戳而不是单纯放进 Set，是因为 handler 中间任何异常都会跳过 finishWait ——
  // 那样这个 key 会被永远 429 掉（DSH 的 fetch 不会主动断开连接，req 'close' 也不会触发）。
  const activeWaits = new Map();
  // 连续 wait 计数（2026-10-22）：模型会在一个回合里反复「等消息 → 再等消息」，
  // 每次 wait 都正常返回，回合就永远不结束，侧边栏一直显示“运行中”，还白烧 token。
  // 这里按会话限制：同一回合连续等待超过 2 次，就返回一条收尾提示，让它去设置唤醒/结束回合。
  const waitStreaks = new Map(); // leaseKey -> { count, lastAt }
  const WAIT_STREAK_LIMIT = 6;
  const WAIT_STREAK_RESET_MS = 10 * 60 * 1000;
  /**
   * 单次等待的租约上限：正常等待最长 = timeout 预算 + 静默窗口 + 5s 余量，
   * 这里给足余量；超过就认为上一次是异常退出留下的残留，允许新的等待接管。
   */
  const ACTIVE_WAIT_LEASE_MS = 15 * 60 * 1000;
  /**
   * 回合判忙租约：只要 `turn/start` 的结束信号（turn/end）丢了，会话就会**永久**判忙，
   * 之后所有唤醒只进 pendingWakeReasons、QQ 上表现为「它不理我了」，只能重启（issue #11/#23/#26/#19）。
   * 正常回合 1~3 分钟，最长工具调用（DSH 的 toolCallTimeoutMs）≈12 分钟，15 分钟足以覆盖任何
   * **还活着**的回合。过期只是不再判忙：collector 本身保留，真回复照常 flush，只是允许新唤醒排队。
   */
  const TURN_BUSY_LEASE_MS = 15 * 60 * 1000;
  const turnLeaseNoted = new Set(); // 租约过期的日志去重（每个 session 只记一次）
  const pendingWakeLeaseTimers = new Map(); // key -> timeout：防止 accepted 但无 turn/end 的唤醒把 key 永久标记为 busy
  const wakeConfigUpdatedKeys = new Set();
  const markReadCalledKeys = new Set();
  const wakeConfigMissCount = new Map();
  // 启动审计：多个 QQ 会话不能共用同一个 DSH sessionId，否则上下文会串成「一个会话」。
  const sessionAudit = dedupeSessionMappings(state.sessions);
  if (sessionAudit.removed.length) {
    for (const key of sessionAudit.removed) {
      delete state.sessions[key];
      delete state.sessionPolicies[key];
    }
    saveState();
    const message = `检测到 ${sessionAudit.duplicates.length} 个 sessionId 被多个 QQ 会话共用，已删除 ${sessionAudit.removed.length} 条映射；这些会话下一条消息会重建独立会话。`;
    log(`⚠️ ${message}`);
    try {
      gateEvents.record({
        gate: 'session',
        kind: 'fault',
        event: 'session-map-duplicate',
        action: 'repaired',
        reason: { code: 'SESSION_MAP_DUPLICATE', message },
        impact: '修复前这些群/私聊会共享同一段 DSH 上下文；修复后会各自重建。',
        recommendation: '无需操作；如仍看到同一会话，检查 DSH 侧是否把多个 key 指到同一 sessionId。',
        confidence: 'confirmed',
        dedupeKey: 'session-map-duplicate',
      });
    } catch {}
    for (const item of sessionAudit.duplicates) {
      try { void api.workspace.archiveSession({ sessionId: item.sessionId }).catch?.(() => {}); } catch {}
    }
  }

  const reverse = new Map(); // sessionId -> conv key
  for (const [key, sessionId] of Object.entries(state.sessions)) reverse.set(sessionId, key);
  // 新版 DSH 事件流需要显式 follow；启动时为已持久化的 QQ 会话补上。
  for (const sessionId of Object.values(state.sessions)) api.events.follow(sessionId);
  const sessionPromises = new Map(); // key -> create promise（防并发重复创建）
  const promptQueues = new Map(); // key -> { queue: [], running: false }：每个 QQ 会话串行投递 DSH prompt，保证 turn 顺序

  // ── Token 用量账本（控制台「令牌与花费」） ───────────────────────────────
  // 权威总量取 DSH 的 tokenUsage 投影（整条会话日志累计，含桥接启动前的历史），
  // 逐轮明细由 assistant/message 的 usage 折叠而来；花费在读取时按价目表折算。
  const priceTable = resolvePriceTable(cfg.pricing);
  const tokenLedger = createTokenLedger({
    file: TOKEN_USAGE_FILE,
    log: (...args) => log(...args),
    priceTable,
    // 会话 → QQ 会话归属：学习会话单独记账，其余未知会话归入「未归属」。
    resolveKey: (sessionId) => reverse.get(sessionId)
      ?? (learnerSessions.has(sessionId) || (slangLearnerSessionId && sessionId === slangLearnerSessionId)
        ? 'internal:黑话学习'
        : undefined)
  });

  // Phase 0A：只记录唤醒/prompt 字符数，不参与任何行为判断。
  const contextTelemetry = createContextTelemetry({
    file: path.join(STATE_DIR, 'context-telemetry-bridge.jsonl'),
    source: 'bridge',
    log: (...args) => log(...args),
  });
  let telemetryWakeSeq = 0;
  let lastWakePromptMeta = null;
  const sessionWakeIds = new Map();
  const sessionCharacterIds = new Map();

  /** sessionId -> 最近一次已知的实际模型。切换模型会让单价差好几倍，所以按会话记。 */
  const sessionModels = new Map();
  const nominalModel = () => cfg.dsh?.model || 'deepseek-flash';
  /** 当前模型是否声明支持 image 输入：true / false / null（未知，先尝试）。 */
  let imageInputSupport = null;
  const imageInputCache = new Map(); // provider/model -> boolean | null

  function rememberModel(sessionId, selection) {
    const model = selection?.model;
    if (typeof model === 'string' && model) {
      sessionModels.set(sessionId, { model, provider: selection?.provider });
    }
  }

  /** 摄入一条会话事件到 token 账本；任何异常都不能影响 QQ 主链路。 */
  function recordSessionUsage(sessionId, event) {
    try {
      if (event?.type === 'model/selection') {
        rememberModel(sessionId, event.data);
        recordModelUsed(sessionId, event.data);
      }
      const known = sessionModels.get(sessionId);
      tokenLedger.ingestEvent({
        sessionId,
        event,
        model: event?.data?.usage?.model ?? known?.model,
        provider: event?.data?.provider ?? known?.provider
      });
    } catch (error) {
      log('token 账本：摄入事件失败', error?.message ?? error);
    }
  }

  /**
   * 处理会话开场快照：
   * 1. `projections.tokenUsage` 是**整条会话日志**的权威累计桶（含桥接启动前的历史）；
   * 2. `records` 是最近若干条历史事件，用来回填「逐轮花费」。
   * 重连时该帧会重新下发，账本内部按 (turn, step, retry) + seq 做幂等折叠，不会翻倍。
   */
  function recordSessionSnapshot(sessionId, snapshot) {
    try {
      if (!snapshot) return;
      const selection = snapshot.projections?.values?.modelSelection;
      rememberModel(sessionId, selection?.lastUsed ?? selection?.pending ?? null);
      const known = sessionModels.get(sessionId);
      tokenLedger.ingestBaseline({
        sessionId,
        projection: snapshot.projections,
        at: Date.now(),
        model: known?.model ?? nominalModel(),
        provider: known?.provider ?? cfg.dsh?.provider
      });
      tokenLedger.ingestSnapshotRecords({ sessionId, records: snapshot.records });
      rebuildInFlightCollector(sessionId, snapshot.records);
    } catch (error) {
      log('token 账本：处理会话快照失败', error?.message ?? error);
    }
  }

  /**
   * 重连后重建「断线时正在跑的那个回合」的 collector。
   *
   * 为什么必须有这一步：`pumpMux` 的 finally 会在断线时清空 `collectors`（否则重连后
   * 旧状态会让回复重复累加）。而重连时 DSH **只**通过开场快照重放历史 —— 快照被刻意
   * 排除在事件通道之外（否则历史回合会被当成新回合重复发送）。于是断线前发出的
   * `turn/start` 再也补不回来：重连后到达的 live `turn/end` 找不到对应回合，
   * `createTurnCollector.push()` 返回 null ⇒ **这一轮的回复被静默丢弃**（QQ 上没消息、
   * 日志里没记录、token 却照付）。
   *
   * 修法：只把「有 turn/start 但没有 turn/end」的回合重放进 collector ——
   * 这些正是断线那一刻仍在进行的回合。已结束的回合一律不喂，所以不会重复回复。
   */
  function rebuildInFlightCollector(sessionId, records) {
    if (!Array.isArray(records) || !records.length) return;
    const eventOf = (entry) => (entry?.type === 'event' ? entry.event : entry);
    const open = new Set();
    for (const entry of records) {
      const event = eventOf(entry);
      if (event?.type === 'turn/start') open.add(event.data?.turn);
      else if (event?.type === 'turn/end') open.delete(event.data?.turn);
    }
    if (!open.size) return;
    const collector = createTurnCollector();
    let restored = 0;
    for (const entry of records) {
      const event = eventOf(entry);
      // 只回放未结束回合的文本来源：turn/start 建立回合，assistant/message 累积文本。
      if (event?.type !== 'turn/start' && event?.type !== 'assistant/message') continue;
      if (!open.has(event.data?.turn)) continue;
      collector.push(event);
      restored += 1;
    }
    if (!restored) return;
    collectors.set(sessionId, collector);
    // 恢复出来的回合也必须带起始时间，否则租约对它无从生效 —— 这正是
    // 「DSH 重启后忙标记永不复位」的那条路径（issue #19）。不知道真实起点时按现在算：
    // 活着的回合会在 turn/end 清掉；真丢了的回合最多再忙一个租约期就自动解除。
    if (!v2TurnStartAt.has(sessionId)) v2TurnStartAt.set(sessionId, Date.now());
    log(`重连后恢复了进行中的回合（${sessionId}，turn ${[...open].join(',')}）`);
  }

  // 唤醒“防卡死”租约：正常应在 turn/end 时删除 pendingWakeKeys；若 DSH 接受了但一直没回合结束，
  // 30 分钟后强制解除 busy 标记，避免该会话永久无法被唤醒。
  function armPendingWakeLease(key) {
    const old = pendingWakeLeaseTimers.get(key);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      pendingWakeKeys.delete(key);
      pendingWakeLeaseTimers.delete(key);
    }, 30 * 60 * 1000);
    timer.unref?.();
    pendingWakeLeaseTimers.set(key, timer);
  }
  function disarmPendingWakeLease(key) {
    const old = pendingWakeLeaseTimers.get(key);
    if (old) clearTimeout(old);
    pendingWakeLeaseTimers.delete(key);
  }
  function clearAllPendingWakeLeases() {
    for (const t of pendingWakeLeaseTimers.values()) clearTimeout(t);
    pendingWakeLeaseTimers.clear();
  }

  // DSH 可用性探活 + 重启容错队列：
  // DSH 重启期间收到的 QQ 消息先入队（不丢），DSH 恢复后按序补投。
  let dshReady = false;
  let dshCheckStarted = false;
  let snowlumaWatchStarted = false; // SnowLuma 上游健康探测只启动一次（见 startSnowlumaWatch）
  let currentMode = 'chat'; // chat | closed-agent | reserved（仿真模式，由 DSH settings / state/mode.json 驱动）
  let lastMode = currentMode;
  // closed-agent 模式使用的 DSH agent preset：留空表示「用 DSH 自己声明的默认 preset」。
  // 旧版本这里硬编码 'router-standard'，但 DSH 0.1.5 已移除该 preset，硬编码会导致
  // 创建出的会话挂不上 preset，进而被 DSH 套上 standard（含本地工具）。
  let closedAgentPreset = '';
  // DSH 侧真实的 preset 清单与默认 preset：旧版本这里是硬编码的 'router-standard'，
  // 但 DSH 0.1.5 已不存在该 preset，硬编码会让 closed-agent 模式永远挂不上 preset。
  let dshPresetIds = [];        // 当前 DSH 可用的 preset id 列表（agentPresets/list）
  let dshDefaultPreset = '';    // DSH settings `agent-presets.default`，取不到时用列表里的 isDefault
  const queued = new Map(); // key -> { promptText }[]
  const queuedHintAt = new Map(); // key -> timestamp（冷却提示）
  const QUEUE_MAX = 50;
  const QUEUE_HINT_COOLDOWN_MS = 30_000;
  const queueRetries = new Map(); // key -> 连续补投失败次数（用于退避/暂停恢复）

  // reset 竞态导致 ensureSession 抛「会话创建期间已重置」时，把消息放回队列稍后重试。
  // 已在队列中的相同文本不重复入队。
  const enqueueForRetry = (key, promptText, opts = {}) => {
    const items = queued.get(key) ?? [];
    if (!items.some((it) => it.promptText === promptText)) {
      if (items.length >= QUEUE_MAX) {
        items.shift();
        log(`队列满（${QUEUE_MAX}），丢弃最旧消息 (${key})`);
      }
      items.push({ promptText, farewell: !!opts.farewell, silent: !!opts.silent, media: opts.media ?? [], wakeReason: opts.wakeReason });
      queued.set(key, items);
    }
    queueRetries.delete(key); // 新消息入队视为新的机会，重置退避计数
    setTimeout(() => { flushQueue(); }, 3000);
  };

  // 从 DSH settings 读取桥接模式；命名空间未注册时回退本地 state/mode.json
  async function refreshMode() {
    try {
      const s = unwrap(await api.settings.describe({}), 'settings.describe');
      // DSH 的默认 preset（`agent-presets` 命名空间的 default）——closed-agent 的兜底值来源
      const presetNs = s.namespaces.find((n) => n.ns === 'agent-presets');
      const defaultPreset = settingFromDshNamespace(presetNs, 'default');
      if (typeof defaultPreset === 'string' && defaultPreset) {
        dshDefaultPreset = defaultPreset;
      }
      const ns = s.namespaces.find((n) => n.ns === 'qq-mode');
      // 规范化后再比较：`simulation` 也走这里（见 MODE_INPUT_ALIASES）。
      // 读取必须 user 层优先：DSH 0.2.0-rc.2 写完 settings 后同进程内 value 不更新，
      // 只读 value 会让控制台切的模式被 5 秒轮询改回去（issue #22）。
      const fromDsh = normalizeModeInput(settingFromDshNamespace(ns, 'mode'));
      if (fromDsh) {
        currentMode = fromDsh;
        // DSH 设置页也可配置管理员 QQ；**留空表示不覆盖 config.json**
        // （见 plugins/qq-mode-console 的 schema 描述）。这里必须显式判断空串：
        // normalizeOwnerQQ('') 返回 null，若照旧 `!== undefined` 就直接赋值，
        // 设置页每次轮询都会把 config.json 里的 ownerQQ 抹成 null —— 而 5 秒一次的
        // refreshMode 会让它「几秒后必然发生」，后果是 closed-agent 谁都不放行、
        // 审批/提问永远等不到管理员回答。
        const rawOwnerValue = settingFromDshNamespace(ns, 'ownerQQ');
        if (rawOwnerValue !== undefined) {
          const rawOwner = String(rawOwnerValue ?? '').trim();
          if (rawOwner) {
            try {
              cfg.ownerQQ = normalizeOwnerQQ(rawOwner);
            } catch (error) {
              log(`DSH settings ownerQQ 无效，已忽略: ${error?.message ?? error}`);
            }
          }
        }
        // DSH 的 qq-mode schema 只有 mode / ownerQQ 两个字段，没有 closedAgentPreset；
        // 该值仍以本地 state/mode.json 为准（用 typeof 判断，允许用空串显式清空），
        // 否则这里提前 return 会让控制台的 preset 下拉变成永远不生效的死设置。
        const localPreset = readJsonSafe(path.join(STATE_DIR, 'mode.json'), null);
        if (typeof localPreset?.closedAgentPreset === 'string') {
          closedAgentPreset = localPreset.closedAgentPreset;
        }
        return;
      }
    } catch {}
    const local = readJsonSafe(path.join(STATE_DIR, 'mode.json'), null);
    const fromLocal = local ? normalizeModeInput(local.mode) : null;
    if (fromLocal) currentMode = fromLocal;
    if (typeof local?.closedAgentPreset === 'string' && local.closedAgentPreset) {
      closedAgentPreset = local.closedAgentPreset;
    }
  }

  /** 拉取 DSH 当前可用的 agent preset 清单（供控制台下拉与 closed-agent 兜底使用）。 */
  async function refreshPresetList() {
    try {
      const { presets: list } = unwrap(await api.agentPresets.list({}), 'agentPresets.list');
      dshPresetIds = list.map((p) => String(p.id));
      if (!dshDefaultPreset) {
        const marked = list.find((p) => p.isDefault === true);
        if (marked) dshDefaultPreset = String(marked.id);
      }
    } catch (error) {
      log(`获取 DSH preset 列表失败：${error?.message ?? error}（会话将按配置的 preset 尝试创建）`);
    }
  }

  /** 当前模式是否允许该会话进入 */
  function modeAllowed(key, kind, id, cfg, mode) {
    if (mode === 'closed-agent') {
      // 封闭 agent 模式：仅 owner 私聊
      return key === `private:${String(cfg.ownerQQ ?? '')}`;
    }
    // chat / reserved / reserved2（仿真模式，暂同 chat 白名单）
    return allowed(kind, id, cfg);
  }

  /**
   * 解析一个 preset 名。
   *
   * strict=false（closed-agent，仅 owner 私聊）：名字不可用时回退到 DSH 默认 preset ——
   *   那里本来就用完整工具面，回退不构成提权。
   * strict=true（chat / reserved / reserved2，会话可能属于 QQ 群）：名字不可用时返回 ''，
   *   表示「没有可安全使用的 preset」，由调用方拒绝建会话（fail-closed）。
   *   **绝不能回退到 DSH 默认 preset（standard）**：standard 含 bash/文件读写等本地工具，
   *   一旦套在群聊会话上，群友即可驱动一个能操作本机的 agent（见 RULES.md「无本地工具」）。
   */
  function resolvePresetName(name, { strict = false } = {}) {
    const wanted = String(name ?? '').trim();
    if (!wanted) return strict ? '' : (dshDefaultPreset || '');
    // DSH 可能接受未知 preset 并套用默认值；清单未知时也必须 fail-closed。
    if (dshPresetIds.length === 0) return strict ? '' : wanted;
    if (dshPresetIds.includes(wanted)) return wanted;
    log(`⚠️ preset "${wanted}" 不在 DSH 可用清单（${dshPresetIds.join(', ')}）中`);
    if (strict) {
      log(`⛔ 群聊/仿真会话缺少 preset "${wanted}"，拒绝回退到 DSH 默认 preset（会把本地工具暴露给 QQ 群）；请运行 node scripts/setup-dsh.mjs 并重启 DSH`);
      return '';
    }
    return dshDefaultPreset || '';
  }

  /** 当前模式下的会话预设；返回 undefined 表示「该模式下没有可安全使用的 preset」 */
  /**
   * 回合形态（2026-11-04）：
   *   human   = 现在这样：常驻 agent、有工具、有主动性（默认）
   *   machine = AstrBot 那套：一次唤醒一次请求，文本由桥接自动转发，不做工具循环
   *
   * 机器模式不是"另一套代码"，而是三个开关同时拨过去：
   *   · preset 换成自动转发的 `qq-chat`（那个 preset 里模型被禁止调用发送工具）；
   *   · 会话寿命 = 1 轮（用完就换，绝不累积历史）；
   *   · 后台自动任务全停（目的/B站 tick/主动检查/黑话）。
   */
  function engineMode() {
    return cfg.socialV2?.engine?.mode === 'machine' ? 'machine' : 'human';
  }

  /**
   * 峰时顺延闸门（2026-11-04）：峰时（价格 ×2 的时段）把后台任务推到谷时，
   * 群聊只保留硬触发。`socialV2.cost.peakOffload` 默认开，可关。
   */
  function peakOffloadActive(at = Date.now()) {
    if (cfg.socialV2?.cost?.peakOffload === false) return false;
    try {
      return isPeakAt(Number(at), priceTable);
    } catch {
      return false;
    }
  }

  /** 后台自动任务能不能跑：机器模式全停；峰时默认顺延。 */
  function backgroundTasksAllowed(at = Date.now()) {
    if (engineMode() === 'machine') return false;
    if (peakOffloadActive(at)) return false;
    return true;
  }

  function modePreset(key, mode, cfg) {
    if (mode === 'closed-agent') {
      const chosen = resolvePresetName(closedAgentPreset);
      if (!chosen) log('⚠️ 无法确定 closed-agent 的 preset（DSH preset 清单未知），将按 DSH 默认 preset 建会话');
      return chosen || undefined;
    }
    // 机器模式：换成"文本自动转发"的预设，模型不再持有发送工具。
    if (mode === 'reserved2' && engineMode() === 'machine') {
      const lite = resolvePresetName(cfg.socialV2?.engine?.machinePreset || 'qq-chat', { strict: true });
      if (!lite) {
        throw new Error(`机器模式需要 preset "qq-chat"，但它不在 DSH 可用清单中（${dshPresetIds.join(', ') || '未知'}）：请先运行 node scripts/setup-dsh.mjs 并重启 DSH`);
      }
      return lite;
    }
    // 二代仿真模式优先使用 socialV2.agentPreset；未配置时回退到默认聊天预设。
    // 非 closed-agent 一律 strict：宁可建不出会话，也不给群聊套上带本地工具的默认 preset。
    const wanted = mode === 'reserved2' ? (cfg.socialV2?.agentPreset || cfg.agentPreset) : cfg.agentPreset;
    return resolvePresetName(wanted, { strict: true }) || undefined;
  }

  /** 判断一个会话 key 是否仍被当前模式/白名单允许（供唤醒调度与 HTTP 路由共用）。 */
  function isSessionAllowedInCurrentMode(key) {
  // [localpatch:ask-api] 专用语音会话：不走 QQ 白名单（它不是一个真的 QQ 会话）
    // [localpatch:ask-api] 专用语音会话：不走 QQ 白名单（它不是一个真的 QQ 会话）
    if (EXTRA_KEYS.has(String(key ?? '').trim())) return true;
    // [localpatch:ext-keys] 外部平台会话不是 QQ 会话，跳过白名单
    if (isExtKey(key)) return true;
    const m = /^(group|private):(\d+)$/.exec(key);
    if (!m) return false;
    return modeAllowed(key, m[1], Number(m[2]), cfg, currentMode);
  }

  function sessionPolicy(key) {
    return JSON.stringify([currentMode, modePreset(key, currentMode, cfg) ?? '', currentMode === 'closed-agent' ? cfg.ownerQQ : null]);
  }

  function isCurrentSession(key, sessionId) {
    return isSessionAllowedInCurrentMode(key) && state.sessions[key] === sessionId
      && state.sessionPolicies[key] === sessionPolicy(key);
  }

  /**
   * 让 DSH 停下一个已经不再属于桥接的会话：先清队列再取消在途 turn，最后归档。
   * 拆出来是因为所有「撤销映射」的路径都必须做同样的事（retireSession / session-reset /
   * workspace-reset / reset，以及控制台的二代状态重置）—— 少一处就会留下
   * 「DSH 还在烧 token、桥接已经收不到也发不出」的静默黑洞。
   */
  function stopRetiredSessionWork(sessionId, key = '') {
    void (async () => {
      try { await withTimeout(api.stopSessionWork(sessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); }
      catch (error) { log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；本地映射已撤销，请在 DSH 检查旧任务`); }
      try { await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); }
      catch (error) { log(`归档失效会话失败 ${key}: ${error?.message ?? error}`); }
    })();
  }

  /**
   * 清掉「按会话 key 记账」的内存态。
   *
   * 为什么单独抽出来：这些 Map/Set 分散在文件各处，退役路径（retireSession）、
   * 手动重置（/api/session/reset、/reset、workspace reset）、二代状态重置
   * 各自只清了其中一部分 —— 于是「哪个 key 清哪个不清」完全靠人记。
   * 结果是有界但真实的慢性泄漏：被移出白名单的会话，其 lastSendFailed、
   * 限流时间戳会一直留在内存里。所有撤销会话映射的路径都必须调用这里。
   */
  function forgetConversationCaches(key) {
    lastSendFailed.delete(key);
    activeWaits.delete(key);
    queuedHintAt.delete(key);
    slangSubmitTimes.delete(key);
    feedbackTimes.delete(key);
    wakeConfigMissCount.delete(key);
    wakeConfigUpdatedKeys.delete(key);
    markReadCalledKeys.delete(key);
  }

  function retireSession(key) {
    const sessionId = state.sessions[key];
    delete state.sessions[key];
    delete state.sessionPolicies[key];
    // 按 key 记账的内存态在**有映射和无映射时都要清**：一条被移出白名单、
    // 但从未成功建过会话的 key 同样会留下限流时间戳与失败标记。
    forgetConversationCaches(key);
    if (!sessionId) return;
    reverse.delete(sessionId);
    collectors.delete(sessionId);
    sessionModels.delete(sessionId);
    modelAppliedSessions.delete(sessionId);
    modelAppliedKeys.delete(sessionId);
    sendToolSucceededSessions.delete(sessionId);
    pendingSendToolCalls.delete(sessionId);
    v2TurnStartAt.delete(sessionId);
    turnLeaseNoted.delete(sessionId);
    toolCallNames.delete(sessionId);
    social.silentTurns.delete(sessionId);
    social.exitingSessions.delete(sessionId);
    // 退役的会话要退订：否则 _desiredFollows 只增不减，每次重连都会为它重开一条
    // follow 流并重发一整份历史快照（内存与重连延迟都随会话数线性增长）。
    api.events.forget?.(sessionId);
    const entry = pending.get(key);
    if (entry) { clearTimeout(entry.timer); void cancelPendingEntry(entry).catch(() => {}); }
    pending.delete(key);
    // [localpatch:memory-hold] 退役会重建 DSH 会话，但还没入库的静默缓冲不能丢：
    //   保留 10 分钟缓冲定时器，到点照常写 inbox + 唤醒整理。
    clearSocialV2Timers(key, { keepMemoryHold: true });
    cancelSocialTimers(key);
    disarmPendingWakeLease(key);
    pendingWakeKeys.delete(key);
    const st = socialV2.conversations.get(key);
    if (st) {
      // 保留旧 token 在脱敏集合中，但撤销它的调用权限。
      st.agentToken = crypto.randomBytes(24).toString('hex');
      rememberAgentToken(key, st.agentToken);
      st.bootstrapSent = false;
      st.modelSeenSeqs = new Set();
    }
    saveState();
    saveSocialV2State();
    stopRetiredSessionWork(sessionId, key);
    log(`会话权限已变化，停用旧映射 ${key} -> ${sessionId}`);
  }

  function reconcileSessionPolicies() {
    // DSH preset 清单未知时**绝不能**做退役判定。
    //
    // 为什么：`sessionPolicy()` 包含 `modePreset()` 的结果，而 `modePreset()` 依赖
    // `dshPresetIds`（来自 DSH 的 `agentPresets/list`）。启动瞬间或一次瞬时失败时
    // 这个清单可能是空的，`resolvePresetName(strict)` 于是返回 ''，算出来的策略就变成
    // `["reserved2","",null]` —— 与已存的 `["reserved2","qq-chat-v2",null]` 不等，
    // 于是**所有** QQ 会话在这一个 tick 里被集体退役：DSH 会话被停掉归档、agentToken 轮换、
    // 映射删除，每个群的上下文全丢，日志里只有一句「会话权限已变化」。
    // 一次网络抖动换来全体失忆，代价完全不成比例。清单为空时宁可不判定，等下一轮。
    if (dshPresetIds.length === 0) return;
    for (const [key, sessionId] of Object.entries(state.sessions)) {
      if (!isCurrentSession(key, sessionId)) retireSession(key);
    }
  }

  let flushingQueue = false;
  let flushQueueAgain = false;
  const flushQueue = async () => {
    // 尾沿重跑：单飞锁只是「别并发跑」，不能把后来的请求直接丢掉。
    // 旧写法在 flush 正在 await 时（一次失败可能卡上 60 秒）把重试定时器的调用直接 return，
    // 于是**再也没有人重新排一次 flush**，队列里的消息会一直躺到下次收到新消息为止。
    if (flushingQueue) { flushQueueAgain = true; return; }
    flushingQueue = true;
    try {
      const entries = [...queued.entries()];
      queued.clear();
      for (const [key, items] of entries) {
        let sent = 0;
        let failed = 0;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          try {
            const [kind, idStr] = key.split(':');
            const id = Number(idStr);
            if (!modeAllowed(key, kind, id, cfg, currentMode)) {
              log(`补投跳过未授权会话 ${key}（当前模式 ${currentMode}）`);
              continue;
            }
            const result = await deliverPrompt(key, item.promptText, { farewell: item.farewell, silent: item.silent, media: item.media ?? [], wakeReason: item.wakeReason });
            if (!result.ok) {
              log(`补投失败 ${key}: ${result.error || '未知错误'}`);
              failed += 1;
              const rest = items.slice(i);
              const existing = queued.get(key) ?? [];
              queued.set(key, rest.concat(existing));
              break;
            }
            queueRetries.delete(key);
            sent += 1;
          } catch (error) {
            log(`补投异常 ${key}: ${error?.message ?? error}`);
            failed += 1;
            // 当前项 + 剩余项整体放回，避免丢失；旧消息优先
            const rest = items.slice(i);
            const existing = queued.get(key) ?? [];
            queued.set(key, rest.concat(existing));
            break;
          }
        }
        log(`已补投 ${key}: 成功 ${sent} 条，失败 ${failed} 条`);
        if (failed > 0) {
          const retries = (queueRetries.get(key) ?? 0) + 1;
          queueRetries.set(key, retries);
          if (retries > 5) {
            log(`补投持续失败，暂停快速重试，队列保留 (${key})，60 秒后恢复一次`);
            setTimeout(() => {
              queueRetries.delete(key);
              flushQueue();
            }, 60000);
          } else {
            const delay = Math.min(3000 * Math.pow(2, retries - 1), 60000);
            setTimeout(() => { flushQueue(); }, delay);
          }
        }
      }
    } finally {
      flushingQueue = false;
      if (flushQueueAgain) {
        flushQueueAgain = false;
        // 队列里还有东西才继续；用 setTimeout 让出一次事件循环，避免同步递归。
        if (queued.size > 0) setTimeout(() => { flushQueue(); }, 200);
      }
    }
  };
  const checkDsh = async () => {
    let ok = false;
    // [localpatch:dsh-probe-debounce] 实测：DSH 侧每 60 秒有一段 ~13 秒的满载（每秒 1 核），
    //   期间 `/api/settings` 单次 RPC 会超时。原先「一次失败就翻 dshReady=false」，
    //   于是日志每 60 秒刷一行「⚠️ DSH 不可用」、发送路径跟着走排队分支（115 次/2 小时）。
    //   现在重试两次（各等 1 秒），三次都失败才认定不可用——抖动不该被当成宕机。
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      try {
        await api.settings.describe({});
        ok = true;
      } catch {
        if (attempt < 2) await new Promise((resolve) => { setTimeout(resolve, 1000); });
      }
    }
    if (ok) {
      await refreshMode();
      // DSH 起来后拉一次 preset 清单；DSH 重启（dshReady 由 false 变 true）时再拉一次。
      if (!dshReady || dshPresetIds.length === 0) {
        try { await refreshPresetList(); } catch {}
      }
      reconcileSessionPolicies();
      if (!dshReady) {
        dshReady = true;
        lastMode = currentMode;
        log(`DSH 已就绪（模式: ${currentMode}）`);
        // 每天定时早安（DSH 在线才排定；桥接重启会重新排）
        try { scheduleMorningGreeting(); } catch (error) { log(`[早安] 排定失败：${error?.message ?? error}`); }
        // 在线时每群每小时最多主动 @ 一次
        try { startProactiveScheduler(); } catch (error) { log(`[搭话] 启动失败：${error?.message ?? error}`); }
        // 目的机制：定期从近期记忆里提炼目的，主动私聊主人（默认开，可关）。
        if (cfg.purpose?.enabled !== false) {
          try { startPurposeLoop(); } catch (error) { log(`[目的] 启动失败：${error?.message ?? error}`); }
        }
        if (currentMode === 'reserved2') {
          // 首次确定模式为 reserved2 后再恢复持久化的有限睡眠定时器，
          // 避免在 initial chat 模式下设置定时器导致 timeout 唤醒被模式守卫吞掉。
          for (const key of socialV2.conversations.keys()) {
            setupSleepTimerV2(key);
            scheduleProactiveCheckV2(key);
            // [localpatch:memory-hold] 离开再接回 reserved2：把还欠着的静默缓冲定时器挂回。
            scheduleMemoryHoldTimerV2(key);
          }
          log('桥接模式已确定为 reserved2，恢复有限睡眠定时器');
          // 2026-10-31：重启前积压的 unread 不会触发事件，必须显式补唤醒；白名单也要先纠正。
          reconcileAllowlist('dsh-ready');
          void auditDshHealth('dsh-ready');
          wakeBacklogConversations('boot');
        }
        try { await flushQueue(); } catch (error) { log('补投队列异常:', error?.message ?? error); }
        // DSH 恢复后，把离线期间攒下的黑话学习窗口补触发
        for (const key of [...slangWindows.keys()]) maybeQueueSlangExtraction(key);
      } else if (currentMode !== lastMode) {
        if (lastMode === 'reserved' && currentMode !== 'reserved') {
          cleanupSocialForModeChange();
          log('桥接模式已离开一代仿真模式，清理社交状态');
        }
        if (lastMode === 'reserved2' && currentMode !== 'reserved2') {
          clearAllSocialV2Timers();
          drainAllPromptQueues('模式切换，已取消排队中的投递');
          log('桥接模式已离开二代仿真模式，清理 reserved2 定时器与排队投递');
        }
        if (currentMode === 'reserved2' && lastMode !== 'reserved2') {
          for (const key of socialV2.conversations.keys()) {
            setupSleepTimerV2(key);
            scheduleProactiveCheckV2(key);
            // [localpatch:memory-hold] 离开再接回 reserved2：把还欠着的静默缓冲定时器挂回。
            scheduleMemoryHoldTimerV2(key);
          }
          log('桥接模式已进入二代仿真模式，重建有限睡眠定时器');
        }
        log(`桥接模式已切换为: ${currentMode}`);
        lastMode = currentMode;
      }
    } else if (dshReady) {
      dshReady = false;
      log('⚠️ DSH 不可用（重启中？），QQ 消息将入队等待');
    }
  };
  function startDshWatch() {
    if (dshCheckStarted) return;
    dshCheckStarted = true;
    checkDsh();
    setInterval(checkDsh, 5000);
  }

  // ── SnowLuma 上游健康：**连上了 ≠ 收得到** ──────────────────────────────────
  //
  // 为什么必须有这一段（这是一个真实存在的、被误诊过的失败形态）：
  // SnowLuma 用原生组件（`native/snowluma-win32-x64.{dll,node}`）挂进 QQ 客户端进程
  // 才能拿到消息，它自己的日志里管这层叫 `[Hook]`。这层会退化：
  //     WARN [Hook] receive path stale: ... silentFor=136193ms; reporting good=false
  // 而 **SnowLuma 进程与它的 OneBot WebSocket 都还活着**。于是桥接这边一切正常：
  // WebSocket 是通的、`bot.on('open')` 打过「SnowLuma 已连接」，控制台没有任何异常，
  // 但群里一条消息都不来 —— 运维看到的现象是「接了但没反应」，而**没有任何证据指向
  // SnowLuma 的 hook**，于是被报成「qq-bridge 注入失败」。
  //
  // 桥接本身**不可能**造成这种失败：它没有任何原生/注入面（依赖全纯 JS，源码里
  // 没有 .dll/.node/FFI/进程注入），也不启动、不控制 SnowLuma 与 QQ。它能做、也应该做的
  // 是**把这个失败变得可诊断**。
  //
  // 信号从哪来（**两处都实测核对过 SnowLuma 1.14.9 的运行时源码，别凭直觉改**）：
  //
  //   ① **心跳载荷里的 `status.good`** —— 权威信号，且是免费的。
  //      SnowLuma 每 30s 由**自己的定时器无条件**发一个 heartbeat
  //      （`index.mjs` 的 `HEARTBEAT_INTERVAL = 3e4` / `startHeartbeat()`），
  //      载荷里带 `status: { online, good: online && bridge.receiveHealthy }`。
  //      `receiveHealthy` 是它**对「QQ → hook → 我」这条接收链路**的自评，
  //      静默约 105s 就翻 false。所以：读心跳里的 good 就等于拿到了 hook 的健康度。
  //      ⚠️ 注意它**不经过** QQ 事件流水线 —— 心跳是本地生成的，所以"没有事件包"
  //      **不能**用来判断 hook 死活（见下方 ② 的措辞）。
  //
  //   ② `get_status` 的 `good`/`online` —— 与 ① 同源，用于①长期收不到时的兜底轮询。
  //      ⚠️ **不要用 `get_login_info` 取 good**：它只返回 `{ user_id, nickname }`。
  //      取错字段不会报错（SDK 只校验 status/retcode 信封，不校验 data 载荷），
  //      good 会永远停在 null —— 本文件第一版就是这么写的，等于权威信号整条是死代码。
  //      `src/mcp-snowluma-safe.js` 的 snowluma_status 工具是对的取法（get_login_info
  //      拿昵称 + get_status 拿 online/good），可对照。
  //
  //   ③ `bot_status`（账号会话上下线）—— SnowLuma 1.14.17 起才有，老运行时永不触发，
  //      所以只是加分项，不能作为唯一依据。
  //
  //   ④ 「距最近一个事件包的时长」—— 只能证明**SnowLuma 进程与 WS 链路还活着**，
  //      **不能**证明 hook 收得到 QQ 数据（心跳会一直来）。所以它只作为兜底提示，
  //      阈值取很宽，措辞必须留余地。
  const SNOWLUMA_STATUS_POLL_MS = 60_000;
  const SNOWLUMA_SILENCE_WARN_MS = Math.max(60_000, Number(cfg.snowluma?.silenceWarnMs) || 10 * 60_000);
  const snowlumaHealth = {
    lastPacketAt: 0,      // 最近一个来自 SnowLuma 的事件包（含 meta/心跳）
    lastPacketKind: '',
    accountOnline: null,  // bot_status 的 online/offline（需要较新的 SnowLuma 运行时）
    good: null,           // 接收链路健康度：来自心跳 status.good / get_status.good
    goodSource: '',       // 'heartbeat' | 'get_status' —— 便于诊断"这条判断从哪来"
    goodError: '',
    goodCheckedAt: 0,
    degraded: false,      // 当前是否处于"已告警"状态（边沿触发，避免刷屏）
    reason: '',
    lastSendOkAt: 0,      // 最近一次真实 QQ 发送成功
    lastSendFailAt: 0,    // 最近一次真实 QQ 发送失败
    lastSendError: '',
    everConnected: false, // 本次进程是否成功连过 SnowLuma；没连过就不该弹“断线”告警
    downNotified: false,  // 通道断开告警是否已发出（边沿触发）
    downTimer: null,      // close 后的观察窗口（重连很快时不该报 L2）
    downReason: '',
  };

  /** 记录一次"上游还活着"的证据。任何来自 SnowLuma 的事件包都算（含心跳）。 */
  function noteUpstreamPacket(kind) {
    snowlumaHealth.lastPacketAt = Date.now();
    snowlumaHealth.lastPacketKind = String(kind ?? '');
  }

  // ── QQ 发送通道健康 / 跨回合失败抑制 ─────────────────────────────────────
  // 主动唤醒是「先生成、后发送」：通道断着时，模型已经烧完 token 才发现发不出去。
  // 所以门槛必须在 sendWakePromptV2 之前（不创建 DSH 会话），不在工具层。
  const SEND_CHANNEL_SUSPEND_MS = 30 * 60 * 1000;

  function qqSendChannelStatus() {
    if (snowlumaHealth.connected !== true) {
      return { ok: false, code: 'SNOWLUMA_OFFLINE', reason: 'SnowLuma WS 未连接' };
    }
    if (snowlumaHealth.lastSendFailAt > snowlumaHealth.lastSendOkAt
      && Date.now() - snowlumaHealth.lastSendFailAt < 2 * 60 * 1000) {
      return { ok: false, code: 'SEND_RECENTLY_FAILED', reason: `最近发送失败：${snowlumaHealth.lastSendError || '未知'}` };
    }
    return { ok: true };
  }

  const logThrottle = new Map();
  /** 同一 tag 在 ms 内只打一次日志（未授权会话/守卫重试会刷屏）。 */
  function logThrottled(tag, ms, message) {
    const now = Date.now();
    const last = logThrottle.get(tag) ?? 0;
    if (now - last < ms) return false;
    logThrottle.set(tag, now);
    log(message);
    return true;
  }

  /**
   * 白名单自愈：去掉机器人自己、补上主人、去重。
   * 2026-10-31 实测：allow.private 里只有机器人自己的 UIN → 主人私信被当未授权忽略。
   * 这里在启动/登录/DSH 就绪时纠正一次，并落盘 + 记事件，避免用户被静默丢消息。
   */
  /**
   * DSH 升级后的健康审计（2026-11-01 用户反馈：升级后 QQ 会话没有 qq_* 工具）。
   *   ① profile 的 3 条 MCP 被摘 → 新会话也没有 qq_*（提示重跑 setup-dsh.mjs + 重启 DSH）；
   *   ② 旧会话的 preset 与当前配置不一致 → 工具表在创建时定死，必须重建。
   * 只审计“有记录 preset 且与期望不同”的会话，避免误删老会话。
   */
  async function auditDshHealth(reason = 'dsh-ready') {
    try {
      const home = process.env.USERPROFILE || os.homedir();
      const check = checkProfileMcp(home);
      const missingBroken = (check.broken ?? []).filter((b) => (b.missing ?? []).length > 0);
      // 2026-12-04：条目在、脚本没了（核心提取把 src/mcp-*.js 搬进 plugins/coreecho-plus/lib/，
      // profile 仍指旧路径）时 DSH 拉起 MCP 客户端直接失败，会话里 qq_* 工具集体消失且不报错。
      // 这种故障和「条目被摘」是两件事，分开报，修法也不一样。
      if ((check.brokenScripts ?? []).length) {
        const list = check.brokenScripts.slice(0, 6);
        gateEvents.record({
          gate: 'dsh', kind: 'fault', event: 'dsh-profile-mcp-script-missing', action: 'blocked',
          level: 'L2',
          reason: { code: 'DSH_PROFILE_MCP_SCRIPT_MISSING', message: `profile ${list[0]?.profile ?? '?'} 的 MCP 脚本不存在：${list.map((s) => s.id).join(', ')}` },
          impact: 'MCP 客户端拉不起来（日志里没有报错），QQ 会话里 qq_* 工具会集体消失：能收消息、发不出去（模型只会报 unknown tool）。',
          recommendation: '请在**宿主机终端**运行 node scripts/setup-dsh.mjs <profile> —— 它会把 MCP 的 args 指回仓库新位置（改完 DSH 会热重载 MCP，新会话/下一次唤醒即可拿到工具）；旧会话若仍没有工具，在控制台重置一次会话。',
          confidence: 'confirmed',
          dedupeKey: 'dsh-profile-mcp-script-missing',
          evidence: { manualOnly: true, brokenScripts: list },
        });
        log(`⚠️ profile 的 MCP 脚本路径不存在：${list.map((s) => `${s.profile}/${s.id}`).join(', ')}；qq_* 工具会集体消失，请重跑 setup-dsh.mjs`);
      }
      if (check.checked > 0 && missingBroken.length > 0) {
        const broken = missingBroken[0];
        gateEvents.record({
          gate: 'dsh', kind: 'fault', event: 'dsh-profile-mcp-missing', action: 'blocked',
          level: 'L2',
          reason: { code: 'DSH_PROFILE_MCP_MISSING', message: `profile ${broken?.profile ?? '?'} 缺少 MCP：${(broken?.missing ?? []).join(', ')}` },
          impact: 'DSH 升级可能摘掉了 coreecho 的 MCP 注册：新会话拿不到 qq_* 工具，机器人收到消息也发不出来。',
          recommendation: '请在**宿主机终端**运行 node scripts/setup-dsh.mjs <profile>（QQ 会话里的模型没有本地工具权限，跑不了这条）；脚本本身不会重启 DSH，跑完需完全退出并重开 DSH；旧会话可能仍需在控制台重置一次。',
          confidence: 'confirmed',
          dedupeKey: 'dsh-profile-mcp-missing',
          evidence: { manualOnly: true, checked: check.checked, broken: check.broken.map((b) => b.profile) },
        });
        log(`⚠️ DSH profile 缺 MCP（${broken?.profile ?? '?'}）：${(broken?.missing ?? []).join(', ')}；qq_* 工具可能不可用，请重跑 setup-dsh.mjs 并重启 DSH`);
      }
    } catch (error) {
      log(`[dsh-health] profile 检查失败（继续）：${error?.message ?? error}`);
    }
    try {
      const list = unwrap(await withTimeout(api.sessions.list({}), DSH_CONTROL_TIMEOUT_MS, 'sessions.list'), 'session.list');
      const byId = new Map((list.items ?? []).map((item) => [item.sessionId, item]));
      let rebuilt = 0;
      const details = [];
      for (const [key, sid] of Object.entries(state.sessions ?? {})) {
        const item = byId.get(sid);
        if (!item) continue;
        const expected = modePreset(key, currentMode, cfg);
        if (!presetMismatch(expected, item.agentPreset)) continue;
        details.push({ key, expected: expected ?? '', actual: item.agentPreset });
        retireSession(key);
        rebuilt += 1;
      }
      if (rebuilt > 0) {
        gateEvents.record({
          gate: 'dsh', kind: 'fault', event: 'session-preset-rebuilt', action: 'blocked',
          level: 'L1',
          reason: { code: 'SESSION_PRESET_MISMATCH', message: `${rebuilt} 个会话的 preset 与当前配置不一致，已重建` },
          impact: '旧会话的工具表在创建时定死；重建后会按当前 preset 重新拉 qq_* 工具（上下文会重新开始）。',
          recommendation: '无需操作；若仍没有 qq_* 工具，请在宿主机终端运行 setup-dsh.mjs（QQ 内模型无法执行本地命令），再完全重启 DSH。',
          confidence: 'confirmed',
          dedupeKey: 'session-preset-rebuilt',
          evidence: { rebuilt, details: details.slice(0, 10) },
        });
        log(`[dsh-health] 已重建 ${rebuilt} 个 preset 不一致的会话：${details.map((d) => d.key).join(', ')}`);
      }
    } catch (error) {
      log(`[dsh-health] 会话 preset 审计失败（继续）：${error?.message ?? error}`);
    }
  }

  function reconcileAllowlist(reason = 'boot') {
    try {
      const { allow, changed, warnings } = normalizeAllowlist({
        allow: cfg.allow,
        ownerQQ: cfg.ownerQQ,
        selfUserId,
      });
      if (!changed) return false;
      cfg.allow = { ...(cfg.allow ?? {}), private: allow.private, groups: allow.groups };
      const configFile = path.join(ROOT, 'config.json');
      const file = readConfigObject(configFile);
      file.allow = { ...(file.allow ?? {}), private: allow.private, groups: allow.groups };
      // 改配置前先留一份原始文件（AGENTS 铁律 6）；只保留最近 5 份。
      try {
        const dir = path.join(STATE_DIR, 'allowlist-backups');
        fs.mkdirSync(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(configFile, path.join(dir, `config.${stamp}.json`));
        const stale = fs.readdirSync(dir).filter((f) => f.startsWith('config.')).sort();
        for (const f of stale.slice(0, Math.max(0, stale.length - 5))) fs.rmSync(path.join(dir, f), { force: true });
      } catch (error) {
        log(`[allow] 备份 config.json 失败（继续）：${error?.message ?? error}`);
      }
      atomicWriteJson(configFile, file);
      for (const w of warnings) log(`[allow] (${reason}) ${w.code}: ${w.message}`);
      gateEvents.record({
        gate: 'allowlist',
        kind: 'config',
        event: 'allowlist-reconciled',
        action: 'fixed',
        reason: { code: 'ALLOWLIST_RECONCILED', message: warnings.map((w) => w.message).join('；') || '白名单已自动纠正', codes: warnings.map((w) => w.code).join(', ') },
        impact: '白名单已自动纠正（移除机器人自己 / 补上主人）。不纠正时主人私信会被当作未授权会话忽略。',
        recommendation: '如需增删，请在设置页保存；系统会保留已有条目并确保主人在私聊白名单里。',
        confidence: 'confirmed',
        dedupeKey: `allowlist:${reason}:${allow.private.join(',')}:${allow.groups.join(',')}`,
      });
      return true;
    } catch (error) {
      log(`[allow] 自愈失败（${reason}）：${error?.message ?? error}`);
      return false;
    }
  }

  /**
   * 启动补唤醒：桥接重启前积压的 unread 不会触发任何事件，必须在这里补一次。
   * 只在 reserved2 + DSH 就绪后调用（open 时 currentMode 还是 chat，会被模式守卫吞掉）。
   */
  function wakeBacklogConversations(trigger = 'boot') {
    if (currentMode !== 'reserved2' || cfg.socialV2?.enabled === false) return;
    const timer = setTimeout(() => {
      try {
        const all = pickBacklogSessions(socialV2.conversations.entries(), {
          isAllowed: (key) => isSessionAllowedInCurrentMode(key),
        });
        // 限量：默认最多 3 个会话（按未读条数降序），避免重启后一次性叫醒几十个群、白烧 token。
        // 从 5 降到 3 的依据：Phase 1A 样本里 backlog 是最贵的唤醒类型（冷启动）。
        const cap = Math.max(1, Math.min(20, Number(cfg.socialV2?.wake?.backlogMaxSessions) || 3));
        const backlog = all.sort((a, b) => b.unread - a.unread).slice(0, cap);
        if (all.length > backlog.length) log(`[reserved2] 启动补唤醒：共 ${all.length} 个会话有积压，本次只补前 ${backlog.length} 个`);
        for (const item of backlog) {
          log(`[reserved2] 启动补唤醒 ${item.key}（${trigger}）：积压 ${item.unread} 条未读`);
          void sendWakePromptV2(item.key, 'backlog').catch((error) => log(`[reserved2] 补唤醒异常 ${item.key}：${error?.message ?? error}`));
        }
        if (backlog.length) log(`[reserved2] 启动补唤醒完成（${trigger}）：${backlog.length} 个会话`);
      } catch (error) {
        log(`[reserved2] 启动补唤醒失败：${error?.message ?? error}`);
      }
    }, 12_000);
    timer.unref?.();
  }

  function notifySendChannelDown(reason = '') {
    // 启动时 SnowLuma 还没开：这是“未启动”，不是“断线”。只记日志，不弹 L2。
    if (!snowlumaHealth.everConnected) {
      log(`[snowluma] 尚未连接（${String(reason || '未启动').slice(0, 120)}）；等待用户启动 SnowLuma，不弹断线告警`);
      return;
    }
    if (snowlumaHealth.downNotified) return;
    snowlumaHealth.downNotified = true;
    const message = String(reason || 'SnowLuma 连接断开').slice(0, 300);
    gateEvents.record({
      gate: 'snowluma',
      kind: 'fault',
      event: 'send-channel-down',
      action: 'blocked',
      reason: { code: 'SNOWLUMA_OFFLINE', message },
      impact: '当前无法把消息发到 QQ；通道恢复前会自动跳过主动唤醒，避免先生成后丢弃、白烧 token。',
      recommendation: '启动或重启 SnowLuma（launcher.bat），确认 OneBot HTTP :3000 与 WS :3001 可用；恢复后会自动继续。',
      confidence: 'confirmed',
      dedupeKey: 'snowluma:send-channel-down',
    });
    log('❌ SnowLuma 发送通道不可用；自动唤醒已暂停，避免空烧 token。');
    log('   处理：启动/重启 SnowLuma（launcher.bat），确认 HTTP :3000 与 WS :3001 可用；恢复后自动继续。');
  }

  function notifySendChannelUp() {
    if (snowlumaHealth.downTimer) {
      clearTimeout(snowlumaHealth.downTimer);
      snowlumaHealth.downTimer = null;
    }
    // 不管告警是否真的发过，都把“未处理”的断线事件确认掉：
    // 重连成功后用户明明连着，不该再被 L2 弹窗追着确认（2026-10-31 用户反馈）。
    try { gateEvents.ackByDedupe('snowluma:send-channel-down'); } catch {}
    if (!snowlumaHealth.downNotified) return;
    snowlumaHealth.downNotified = false;
    gateEvents.record({
      gate: 'snowluma',
      kind: 'fault',
      event: 'send-channel-restored',
      action: 'allowed',
      reason: { code: 'SNOWLUMA_RESTORED', message: 'SnowLuma 已重新连接' },
      impact: '发送通道恢复，自动唤醒可以继续。',
      recommendation: '无需操作。',
      confidence: 'confirmed',
      dedupeKey: 'snowluma:send-channel-restored',
    });
    log('✅ SnowLuma 发送通道已恢复，自动唤醒恢复。');
    try {
      for (const key of socialV2.conversations.keys()) {
        const st = getSocialV2State(key);
        st.sendFailureStreak = 0;
        st.wakeSuspendedUntil = 0;
        scheduleProactiveCheckV2(key);
      }
      saveSocialV2State();
    } catch (error) {
      log('[snowluma] 恢复唤醒调度失败：', String(error?.message ?? error).slice(0, 160));
    }
  }

  function noteSendSuccess(key) {
    snowlumaHealth.lastSendOkAt = Date.now();
    snowlumaHealth.lastSendError = '';
    try {
      const st = getSocialV2State(key);
      if (st.sendFailureStreak || st.wakeSuspendedUntil) {
        st.sendFailureStreak = 0;
        st.wakeSuspendedUntil = 0;
        saveSocialV2State();
        scheduleProactiveCheckV2(key);
      }
    } catch {}
  }

  function noteSendFailure(key, error) {
    // 发送守卫/审计拒绝不是通道故障，不能拿它们去暂停唤醒。
    if (/白名单|不在允许|审计|会话令牌|replyToMessageId|atUserId/.test(String(error?.message ?? error))) return;
    snowlumaHealth.lastSendFailAt = Date.now();
    snowlumaHealth.lastSendError = String(error?.message ?? error ?? '发送失败').slice(0, 200);
    try {
      const st = getSocialV2State(key);
      st.sendFailureStreak = Number(st.sendFailureStreak || 0) + 1;
      st.lastSendFailureAt = Date.now();
      if (st.sendFailureStreak === 1) {
        gateEvents.record({
          gate: 'snowluma',
          kind: 'fault',
          event: 'send-failed',
          action: 'blocked',
          subject: { key },
          reason: { code: 'SEND_FAILED', message: snowlumaHealth.lastSendError },
          impact: '这次生成的内容没有发到 QQ；如果继续自动唤醒，会重复消耗 token。',
          recommendation: '检查 SnowLuma/QQ 通道；连续 3 次失败会自动暂停自动唤醒。',
          confidence: 'confirmed',
          dedupeKey: `snowluma:send-failed:${key}`,
        });
      }
      if (st.sendFailureStreak >= 3 && !(Number(st.wakeSuspendedUntil) > Date.now())) {
        st.wakeSuspendedUntil = Date.now() + SEND_CHANNEL_SUSPEND_MS;
        gateEvents.record({
          gate: 'snowluma',
          kind: 'fault',
          event: 'wake-suspended-after-send-failures',
          action: 'blocked',
          subject: { key },
          reason: { code: 'SEND_FAILURE_STREAK', message: `连续 ${st.sendFailureStreak} 次发送失败` },
          impact: '该会话的自动唤醒已暂停 30 分钟，避免继续先生成后丢弃、白烧 token。',
          recommendation: '检查 SnowLuma/QQ 通道；恢复或收到新消息后会自动解除。',
          confidence: 'confirmed',
          dedupeKey: `snowluma:send-fail:${key}`,
        });
        log(`⏸️ ${key} 连续 ${st.sendFailureStreak} 次发送失败；自动唤醒暂停 30 分钟，避免空烧。`);
      }
      saveSocialV2State();
    } catch {}
  }

  /** 记下一次接收链路健康度。@param good - boolean；非布尔值忽略。 */
  function noteReceiveHealth(good, source) {
    if (typeof good !== 'boolean') return;
    snowlumaHealth.good = good;
    snowlumaHealth.goodSource = source;
    snowlumaHealth.goodError = '';
    snowlumaHealth.goodCheckedAt = Date.now();
  }

  /**
   * 记录 QQ 账号上下线（heartbeat / bot_status / get_status 三个来源共用）。
   *
   * 为什么在这里做「上线补历史」：桥接/QQ 掉线期间的消息不会由 SnowLuma 补发，
   * 只有账号重新上线这一刻才知道「离线窗口结束了」。边沿触发（false/null → true），
   * 心跳每 30 秒重复报 online 时不会重复补。
   */
  function setAccountOnline(online, source) {
    if (typeof online !== 'boolean') return;
    const wasOnline = snowlumaHealth.accountOnline === true;
    snowlumaHealth.accountOnline = online;
    if (online && !wasOnline) {
      if (historyCatchUpConfig().enabled && currentMode === 'reserved2') {
        log(`[history] QQ 账号会话已上线（${source}），检查离线期间的历史消息`);
        void runHistoryCatchUp(`online:${source}`).catch((error) => log(`[history] 上线补历史异常：${error?.message ?? error}`));
      }
      void outbox.flush(`account-online:${source}`).catch((error) => log(`[outbox] 上线补发异常：${error?.message ?? error}`));
    }
  }

  /** 供 /api/status 与控制台使用的只读快照。 */
  function snowlumaHealthSnapshot() {
    const now = Date.now();
    const agoMs = snowlumaHealth.lastPacketAt ? now - snowlumaHealth.lastPacketAt : null;
    const silent = snowlumaHealth.lastPacketAt > 0 && agoMs > SNOWLUMA_SILENCE_WARN_MS;
    // 只有 SnowLuma **明确自报** good=false 才算"确认坏了"（接收链路）。
    // 「静默」只能说明连它的进程/WS 都没动静了 —— 那是**另一个**故障面，措辞必须分开。
    const confirmed = snowlumaHealth.good === false;
    let hint = null;
    if (confirmed) {
      hint = 'SnowLuma 自报接收链路异常（good=false）：它的 [Hook] 收不到 QQ 客户端的数据，'
        + '消息进不来。这不是桥接的问题。请查看 SnowLuma 的 logs/snowluma-*.log 里的 [Hook] 行'
        + '（receive path stale / process enumeration timed out），并考虑升级 SnowLuma。';
    } else if (silent) {
      hint = `已连接但 ${Math.round(agoMs / 60000)} 分钟没有收到任何事件包（连 30 秒一次的心跳都没有）。`
        + '这说明 SnowLuma 的 OneBot 服务/进程本身可能已经卡住或不在了，而不只是收不到 QQ 数据；'
        + '请直接查看 SnowLuma 的 logs/snowluma-*.log。';
    }
    return {
      // 只读 snowlumaHealth.connected（由 bot 的 open/close 维护），**不要**在这里引用
      // `bot`：它在本闭包里声明得晚得多（`const`，TDZ），一旦有人把本函数提前调用就会
      // 抛 "Cannot access 'bot' before initialization"。
      connected: snowlumaHealth.connected,
      everConnected: snowlumaHealth.everConnected,
      accountOnline: snowlumaHealth.accountOnline,
      good: snowlumaHealth.good,
      goodSource: snowlumaHealth.goodSource || null,
      goodError: snowlumaHealth.goodError || null,
      lastPacketAgoMs: agoMs,
      lastPacketKind: snowlumaHealth.lastPacketKind || null,
      silent,
      degraded: confirmed || silent,
      hint,
    };
  }

  /** 边沿触发地告警/恢复，避免每轮探测都刷一行日志。 */
  function reportSnowlumaHealth() {
    const snap = snowlumaHealthSnapshot();
    if (snap.degraded && !snowlumaHealth.degraded) {
      snowlumaHealth.degraded = true;
      snowlumaHealth.reason = snap.hint ?? '';
      log(`⚠️ SnowLuma 上游不健康：${snap.hint}`);
      log('   这不是桥接的问题：桥接没有任何原生/注入面，也不控制 SnowLuma 或 QQ。');
      log('   排查：SnowLuma 的 logs/snowluma-*.log 里搜 [Hook]（看是否有 "receive path stale" 或 "process enumeration timed out"）。');
    } else if (!snap.degraded && snowlumaHealth.degraded) {
      snowlumaHealth.degraded = false;
      snowlumaHealth.reason = '';
      log('✅ SnowLuma 上游已恢复正常（good≠false 且事件包在流动）');
    }
  }

  /**
   * 问一次 SnowLuma 的 `get_status`：账号在不在线、它自评的接收链路是否健康。
   *
   * ⚠️ 必须用 `get_status` —— `get_login_info` 只返回 `{ user_id, nickname }`，
   *    从它身上取 good 会永远拿到 undefined（而且不会报错，见上方长注释）。
   *    这里只是**兜底轮询**：主路径是每 30 秒一次的心跳（免费，见 onEvent）。
   */
  async function pollSnowlumaStatus() {
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    try {
      const res = await fetch(`${httpUrl}/get_status`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {}),
        },
        body: '{}',
        signal: AbortSignal.timeout(8000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.status !== 'ok') {
        snowlumaHealth.goodError = `HTTP ${res.status}${body?.wording ? ` ${body.wording}` : ''}`;
      } else {
        noteReceiveHealth(body.data?.good, 'get_status');
        if (typeof body.data?.online === 'boolean') setAccountOnline(body.data.online, 'get_status');
      }
    } catch (error) {
      snowlumaHealth.goodError = error?.message ?? String(error);
    }
    snowlumaHealth.goodCheckedAt = Date.now();
    reportSnowlumaHealth();
  }

  function startSnowlumaWatch() {
    if (snowlumaWatchStarted) return;
    snowlumaWatchStarted = true;
    // 首次延后一点，避免与启动时的连接/自愈抢时序
    setTimeout(() => { void pollSnowlumaStatus(); }, 5000);
    setInterval(() => { void pollSnowlumaStatus(); }, SNOWLUMA_STATUS_POLL_MS);
    // 边沿告警的兜底心跳：主信号（心跳 status.good）到达时会立刻评估，这里只防"心跳也没了"
    setInterval(reportSnowlumaHealth, 30_000);
  }

  // ── 宿主模型轮失败巡检（[localpatch:host-health]，2026-12-13） ─────────────────
  // 上游通道抖动时 DSH 只往自己的日志里写 agent.failed（code=PI_AI_ERROR，
  // 正文「当前模型暂时不可用」），桥接看不到 → 表现成「话生成了但没发出去」。
  // 这里每分钟增量扫一遍，新失败落 bridge.log 告警行 + state/host-failures.jsonl。
  // 只读宿主日志，不改它。
  let dshHealthWatch = null;
  function startDshHealthWatch() {
    if (dshHealthWatch) return;
    try {
      dshHealthWatch = startHostHealthWatch({
        intervalMs: 60 * 1000,
        stateFile: path.join(STATE_DIR, 'host-health.json'),
        historyFile: path.join(STATE_DIR, 'host-failures.jsonl'),
        onAlerts: (alerts) => {
          const first = alerts[0];
          const last = alerts[alerts.length - 1];
          const span = alerts.length === 1 ? first.time : `${first.time} ~ ${last.time}`;
          const bySession = new Map();
          for (const a of alerts) {
            const key = String(a.sessionId || '').slice(0, 17) || '(未知会话)';
            bySession.set(key, (bySession.get(key) || 0) + 1);
          }
          const who = [...bySession.entries()].map(([key, n]) => `${key}×${n}`).join(' ');
          appendBridgeLog(
            `[告警] 模型轮失败 ${alerts.length} 次（${span}）${who} 最近码=${first.code || '-'}：${first.message}\n`,
          );
        },
        onError: (error) => {
          try {
            appendBridgeLog(`[告警] 巡检自身出错（不影响收发）：${error?.message ?? error}\n`);
          } catch {}
        },
      });
      log(`[告警] 宿主模型轮失败巡检已启动：每 60 秒扫一次 ${dshHealthWatch.logDir}`);
    } catch (error) {
      log(`[告警] 巡检启动失败（不影响收发）：${error?.message ?? error}`);
    }
  }

  // ── 本地控制台（独立 Web 面板，不依赖 DSH WebUI） ───────────────────────────
  // 模式/角色/静默状态都存 state/*.json，桥接即时感知；此服务只读写这些文件。
  function v2ToolEnabled(flag) {
    return cfg.socialV2?.tools?.[flag] !== false;
  }

  function startConsoleServer() {
    const port = cfg.consolePort ?? 3100;
    // 控制台鉴权：优先用 config.consoleToken，未配置则自动生成并持久化，不再默认无鉴权。
    // 使用 let 以便控制台内手动修改令牌后热更新。
    const configuredToken = String(cfg.consoleToken ?? '').trim();
    const tokenValid = configuredToken.length >= 16 && configuredToken.length <= 128 && /^[A-Za-z0-9_-]+$/.test(configuredToken);
    let consoleToken = tokenValid ? configuredToken : loadOrCreateConsoleToken();
    // 令牌必须非空才继续。下面鉴权处原来的写法是「令牌为空 ⇒ return true（放行）」，
    // 注释写着"启动时已自动生成并持久化"—— 等于承认那一行不可达，可它是一条**失败开放**的分支：
    // 一旦真的空了（写盘异常被吞、以后新增"关闭鉴权"之类的配置），控制台上那些
    // 改配置 / 发消息 / 读聊天记录的接口会变成完全免鉴权，而 Host 白名单只挡跨机访问、
    // 挡不住本机进程。这里改成失败关闭：宁可启动时报错，也不要静默开着一个无鉴权的管理 API。
    if (!consoleToken) throw new Error('控制台令牌为空：拒绝以无鉴权方式启动控制台 API');
    if (!tokenValid && configuredToken) log(`控制台 config.consoleToken 长度/字符不合法，已忽略并回退到自动生成令牌`);
    if (!configuredToken) log(`控制台未配置 consoleToken，已自动生成：${String(consoleToken).slice(0, 6)}…（完整值保存在 state/console-token）`);
    // 二代会话级隔离：MCP 工具调用时若带 x-agent-token，则必须匹配该会话的 agentToken。
    // 控制台/管理端请求不带此头，仍走 consoleToken 管理通道。
    //
    // 定长比较：会话令牌同样是凭据，`===` 会在首个不同字符处短路，本机进程理论上
    // 可用响应时延逐字节试探。与控制台令牌（见下方 timingSafeEqual）保持一致。
    const tokenEq = (a, b) => {
      if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
      const x = Buffer.from(a, 'utf8');
      const y = Buffer.from(b, 'utf8');
      return x.length === y.length && crypto.timingSafeEqual(x, y);
    };
    const agentTokenOk = (key, token) => {
      const canonical = canonicalV2Key(key);
      const st = socialV2.conversations.get(canonical ?? key);
      if (!st || !st.agentToken) return false;
      if (tokenEq(token, st.agentToken)) return true;
      // [localpatch:token-grace] 轮换（滚动/交接/重置）那一刻正在跑的回合还带着上一代令牌，
      // 旧逻辑会让这一整轮的所有 v2 工具集体 401。这里允许匹配「上一代」一次，下一代到来即失效。
      const pair = CONVERSATION_TOKENS.get(canonical ?? key);
      return !!(pair && pair[1] && tokenEq(token, pair[1]));
    };
    /**
     * 令牌是否匹配**任意**一个活跃二代会话。
     *
     * 用途是集中式纵深防御（见下方 x-agent-call 关卡）：各端点自己那套
     * `if (x-agent-token && !agentTokenOk(key, token))` 把关的是「这个令牌能不能动这个
     * 会话」；这里把关的是「这到底是不是一次智能体调用」。两层都需要，因为前者在
     * 端点漏写时会整个失效。
     */
    const isLiveAgentToken = (token) => {
      if (typeof token !== 'string' || !token) return false;
      for (const st of socialV2.conversations.values()) {
        if (st?.agentToken && tokenEq(token, st.agentToken)) return true;
      }
      return false;
    };
    // 二代会话工具必须仍命中当前模式的白名单/准入；避免白名单移除后旧 agentToken 继续读状态。
    const v2SessionAllowed = isSessionAllowedInCurrentMode;
    // 语音包服务实例：按 config.json 的 mtime 缓存（既热生效，又保住安装进度）。
    // 必须放在请求回调**外面**：每次请求新建实例会把 activeInstalls（进度）随实例丢掉，
    // 前端就只看到"开始安装…"、永远没有进度条（2026-10-28 用户反馈）。
    let vpCache = { key: '', vp: null };
    function getVoicePacksCached() {
      let key = 'default';
      try {
        const st = fs.statSync(path.join(ROOT, 'config.json'));
        key = `${st.mtimeMs}:${st.size}`;
      } catch {}
      if (!vpCache.vp || vpCache.key !== key) {
        let freshCfg = cfg;
        try { freshCfg = readConfigObject(path.join(ROOT, 'config.json')); } catch {}
        vpCache = { key, vp: createVoicePacks(freshCfg) };
      }
      return vpCache.vp;
    }

    const server = http.createServer(async (req, res) => {
      let url;
      try { url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`); }
      catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'Connection': 'close' });
        res.end(JSON.stringify({ ok: false, error: '无效的请求地址' }));
        return;
      }
      const SECURITY_HEADERS = {
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'",
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      };
      const sendJson = (obj, status = 200) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
        res.end(JSON.stringify(obj, null, 2));
      };
      const readBody = () => new Promise((resolve, reject) => {
        const MAX_BODY_BYTES = 1_000_000;
        const chunks = [];
        let total = 0;
        let settled = false;
        let bodyTimer = null;
        const fail = (status, message) => {
          if (settled) return;
          settled = true;
          if (bodyTimer) clearTimeout(bodyTimer);
          const err = new Error(message);
          err.statusCode = status;
          reject(err);
        };
        const done = (val) => {
          if (settled) return;
          settled = true;
          if (bodyTimer) clearTimeout(bodyTimer);
          resolve(val);
        };
        // 提前按 Content-Length 拒绝超限请求体
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
          fail(413, '请求体过大（超过 1MB）');
          return;
        }
        bodyTimer = setTimeout(() => fail(400, '请求体读取超时'), 30000);
        req.on('data', (c) => {
          if (settled) return;
          const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
          total += buf.length;
          if (total > MAX_BODY_BYTES) {
            req.pause();
            fail(413, '请求体过大（超过 1MB）');
            return;
          }
          chunks.push(buf);
        });
        req.on('end', () => {
          if (settled) return;
          const data = Buffer.concat(chunks).toString('utf8');
          if (!data.trim()) { done({}); return; }
          let parsed;
          try { parsed = JSON.parse(data); } catch { fail(400, '请求体必须是合法 JSON'); return; }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            fail(400, '请求体必须是 JSON 对象');
            return;
          }
          done(parsed);
        });
        // 请求体超限/连接异常时也要结束等待，避免 handler 悬挂
        req.on('error', () => fail(400, '请求体读取失败'));
        req.on('aborted', () => fail(400, '请求体读取中断'));
      });
      // 浏览器会自动请求 /favicon.ico，且**不带控制台令牌**。若让它落到下面的鉴权分支，
      // 每次打开控制台都会在 DevTools 里留一条 401 噪音（离线预览 fixture 早已用 204 处理，
      // 真实服务端此前与自己的 fixture 行为不一致）。这里在任何鉴权之前直接 204 收掉。
      if (req.method === 'GET' && (url.pathname === '/favicon.ico' || url.pathname === '/apple-touch-icon.png')) {
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
        return;
      }
      // Host 头校验（DNS rebinding 硬化）：控制台只监听 127.0.0.1，因此合法请求的 Host
      // 只可能是 127.0.0.1 / localhost / [::1] 加本端口。攻击者用一个 TTL=0 的域名解析到
      // 127.0.0.1 时，浏览器会把 evil.com:3100 当作同源，Origin 校验随之失效；卡住 Host
      // 这一层后，这类请求在进入任何业务分支之前就被拒掉。
      // 反代/端口转发场景会被一并拒绝——这是有意的（要远程访问请用 SSH 隧道并自行承担）。
      const hostHeader = String(req.headers.host ?? '');
      // 用**实际绑定端口**而不是配置值：测试夹具用 consolePort: 0 让系统分配端口，
      // 配置里那个 0 不是请求里的 Host 端口。请求必然发生在 listen 之后，所以这里拿得到。
      const boundPort = server.address()?.port ?? port;
      const allowedHosts = [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`];
      if (!allowedHosts.includes(hostHeader.toLowerCase())) {
        sendJson({ ok: false, error: `Host 头不被允许（${hostHeader || '缺失'}）：控制台只接受本机回环访问` }, 403);
        return;
      }
      // 控制台鉴权：所有请求需带 x-console-token 或 ?token=
      // 定长比较：`!==` 会在第一个不同的字符处短路，理论上可被本机进程用响应时延逐字节试探。
      // 令牌是 192 bit 随机值且只监听回环，所以这是纵深防御而非在野漏洞。
      const suppliedToken = String(url.searchParams.get('token') ?? req.headers['x-console-token'] ?? '');
      const tokenMatches = (() => {
        if (!consoleToken) return false; // 上面已拒绝空令牌；真出现也只许失败关闭，绝不 return true
        const a = Buffer.from(suppliedToken, 'utf8');
        const b = Buffer.from(consoleToken, 'utf8');
        if (a.length !== b.length) return false;
        return crypto.timingSafeEqual(a, b);
      })();
      if (consoleToken && !tokenMatches) {
        if (req.method === 'GET' && url.pathname === '/') {
          res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
          res.end('<!doctype html><meta charset="utf-8"><title>需要令牌</title><script>const t=prompt(\'请输入控制台访问令牌\');if(t)location.href=\'/?token=\'+encodeURIComponent(t);</script>');
        } else {
          sendJson({ ok: false, error: '未授权：请提供控制台访问令牌' }, 401);
        }
        return;
      }
      // 智能体调用隔离（集中关卡）。
      //
      // 背景：控制台令牌是「管理端全权」，会话令牌是「只能动自己这个会话」。MCP 工具进程
      // 两者都持有，所以「这次请求到底是智能体发的还是管理端发的」必须由请求自己声明。
      // 各端点用 `if (x-agent-token && !agentTokenOk(...))` 做会话绑定校验，但那个写法在
      // **头缺失时整条跳过** —— 而头缺失恰恰是模型没传 token 时的自然结果
      // （旧版 mcp-snowluma-safe.js 用 `...(token ? {...} : {})` 直接省略了这个头）。
      // 于是「漏传令牌」不是被拒绝，而是**升级成控制台全权**：典型的 confused deputy。
      //
      // 现在 MCP 端一律带上 x-agent-call: 1；带了令牌就必须命中某个活跃会话，
      // 端点自己漏写校验也不会退回管理端。
      //
      // 但「没带令牌」的智能体调用不能一律拒绝：closed-agent（管理员私聊）模式下模型
      // 本来就**没有**会话令牌（令牌只在 reserved2 的唤醒提示里下发），而 qq_send_group_message
      // / qq_list_groups 等工具必须在这个模式里可用（工具描述写的也是"closed-agent 模式不需要"）。
      // 这些端点各自按模式判定（/api/send/* 只在 closed-agent 放行；/api/images/* 在 reserved2
      // 强制要令牌；/api/status 对智能体调用只回最小对象），所以这里把「无令牌智能体调用」
      // 限制到这条非 v2 会话面；整个 /api/socialV2/ 前缀一概不放——那里的 token 校验全是
      // `if (x-agent-token && …)`，放进来就等于退化成管理端全权（confused deputy）。
      if (req.headers['x-agent-call'] !== undefined) {
        const agentToken = req.headers['x-agent-token'];
        const hasToken = typeof agentToken === 'string' && agentToken !== '';
        if (hasToken && !isLiveAgentToken(agentToken)) {
          sendJson({ ok: false, error: '未授权：智能体调用携带的会话令牌无效' }, 403);
          return;
        }
        if (!hasToken) {
          const tokenlessAgentAllowed = url.pathname === '/api/status'
            || url.pathname.startsWith('/api/send/')
            || url.pathname.startsWith('/api/images/');
          if (!tokenlessAgentAllowed) {
            sendJson({ ok: false, error: '未授权：该接口的智能体调用必须携带有效的会话令牌' }, 403);
            return;
          }
        }
      }
      // CSRF 防护：所有写操作必须是 application/json，且（若带 Origin）必须来自本机页面。
      // 默认未配 consoleToken 时，这可阻止任意网页用表单/跨站请求触发
      // /api/restart、/api/workspace/reset、/api/role 等破坏性接口。
      if (req.method !== 'GET') {
        const ctype = String(req.headers['content-type'] ?? '');
        if (!ctype.toLowerCase().includes('application/json')) {
          sendJson({ ok: false, error: '请求必须是 application/json' }, 415);
          return;
        }
        const origin = req.headers['origin'];
        if (origin) {
          let originHost = '';
          try { originHost = new URL(String(origin)).host; } catch {}
          if (![`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`].includes(originHost)) {
            sendJson({ ok: false, error: '跨站请求被拒绝' }, 403);
            return;
          }
        }
      }
      try {
        // 空 agent token 一律拒绝，防止 MCP 传入空字符串时被当作“管理端/无 token”绕过校验
        if (req.headers['x-agent-token'] === '') {
          sendJson({ ok: false, error: 'agent token 不能为空' }, 403);
          return;
        }
        // 暂停二代 AI 时，所有带 agent token 的 v2 工具调用一律拒绝
        if (socialV2.paused && req.headers['x-agent-token'] && (url.pathname.startsWith('/api/socialV2/') || url.pathname.startsWith('/api/send/') || url.pathname.startsWith('/api/images/'))) {
          sendJson({ ok: false, error: 'AI 已暂停，当前不允许执行 v2 工具' }, 403);
          return;
        }
        // 二代模式总开关：关闭后 agent token 调用的 v2 工具全部拒绝（控制台仍可管理）
        if (cfg.socialV2?.enabled === false && req.headers['x-agent-token'] && (url.pathname.startsWith('/api/socialV2/') || url.pathname.startsWith('/api/send/') || url.pathname.startsWith('/api/images/'))) {
          sendJson({ ok: false, error: '二代模式已关闭，当前不允许执行 v2 工具' }, 403);
          return;
        }
        // 模式隔离：带 agent token 的 v2 接口只允许在 reserved2 模式下使用
        if (req.headers['x-agent-token'] && url.pathname.startsWith('/api/socialV2/') && currentMode !== 'reserved2') {
          sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
          return;
        }
        // 管理端专用 v2 接口：带 agent token 的请求一律拒绝，防止 MCP 工具越权访问控制台功能
        // /api/socialV2/initial-prompt 也在这里：它是操作者写给 AI 的"环境背景"，
        // 让 AI 自己读/改等于把控制台的管理输入（以及未来可能写入的其它群信息）交给会话主体。
        // 本地判断统计：跨会话汇总（哪个群被拦了多少），属于管理信息，agent token 一律拒绝。
        // 不加这条的话它落在 /api/socialV2/ 前缀里，QQ 侧的模型能读到别的群的拦截统计。
        const adminOnlyV2Paths = ['/api/socialV2/config', '/api/socialV2/activity', '/api/socialV2/reset', '/api/socialV2/states', '/api/socialV2/wake', '/api/socialV2/initial-prompt', '/api/socialV2/history-catchup', '/api/socialV2/local-filter', '/api/socialV2/review/start'];
        if (req.headers['x-agent-token'] && (adminOnlyV2Paths.includes(url.pathname) || (url.pathname === '/api/socialV2/feedback' && req.method === 'GET') || (url.pathname === '/api/socialV2/tool-log' && req.method === 'GET'))) {
          sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
          return;
        }
        // 表情库管理接口只允许控制台（带 agent token 的 v2 工具一律拒绝，防止越权改库）
        if (req.headers['x-agent-token'] && (url.pathname === '/api/stickers' || url.pathname.startsWith('/api/stickers/'))) {
          sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
          return;
        }
        // agent token 默认拒绝：MCP 的 v2 工具同时携带 x-console-token 与 x-agent-token，
        // 因此仅靠控制台令牌挡不住 AI。这里改成白名单：只有 AI 真正需要的面放行，
        // 其余（人格/提示词/思考强度/白名单/重启…）一律 403——避免以后新增管理端点时忘记拉黑。
        if (req.headers['x-agent-token']) {
          // 审计读取只给控制台：agent token 明确拒绝（即使以后白名单改宽也不放行）。
          if (url.pathname === '/api/owner-audit') {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return;
          }
          const agentAllowed = url.pathname === '/api/status'
            || url.pathname.startsWith('/api/socialV2/')
            || url.pathname.startsWith('/api/send/')
            || url.pathname.startsWith('/api/images/')
            || url.pathname === '/api/authorize/read'
            // 放行到端点内判断：返回 NOTIFY_CONSOLE_ONLY / TIMEOUT_NOTICE_CONSOLE_ONLY（带 code+hint），
            // 不能用外层通用 403 把结构化错误吞掉（2026-11-01 验收报告 A）。
            || url.pathname === '/api/notify/owner'
            || url.pathname === '/api/notice/timeout';
          if (!agentAllowed) {
            sendJson({ ok: false, code: 'CONSOLE_ONLY', error: '该接口仅控制台可用', hint: '请用设置页/控制台（x-console-token）；AI 请走对应的 v2 工具面' }, 403);
            return;
          }
        }
        // 只读降级：黑话库/表情库在启动时加载失败时，写接口必须**明确失败**。
        // 旧行为是 save 函数里只打一行日志就 return，而接口照样回 {ok:true}：
        // 控制台显示"✅ 已保存"，实际只改在内存里，重启后全部消失。
        if (req.method !== 'GET') {
          const readonlyStore = (!slangStoreWritable && (url.pathname === '/api/slang'
            || url.pathname === '/api/slang/clear'
            || url.pathname === '/api/slang/extract'
            || url.pathname === '/api/slang/research'
            || url.pathname.startsWith('/api/slang/batch-')
            || url.pathname === '/api/socialV2/slang/submit')) ? '黑话库'
            : (!stickerStoreWritable && (url.pathname === '/api/stickers/sync'
              || url.pathname === '/api/stickers/note'
              || url.pathname === '/api/stickers/remark'
              || url.pathname === '/api/socialV2/sticker-note'
              || url.pathname === '/api/socialV2/sticker-remark'
              || url.pathname === '/api/socialV2/collect-sticker')) ? '表情库'
              : '';
          if (readonlyStore) {
            sendJson({ ok: false, error: `${readonlyStore}处于只读降级状态（启动时加载失败，未覆盖原文件），本次修改不会落盘；请修复 state/ 下的对应文件后重启桥接` }, 503);
            return;
          }
        }
        if (req.method === 'GET' && url.pathname === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
          try {
            res.end(fs.readFileSync(path.join(ROOT, 'public', 'console.html'), 'utf8'));
          } catch {
            res.end('控制台页面缺失：qq-bridge/public/console.html');
          }
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/owner-audit') {
          const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
          sendJson({ ok: true, entries: ownerAudit.readTail(limit), health: ownerAudit.health, path: ownerAudit.path });
          return;
        }
        // [localpatch:mood-state] 当前心气（只读）
    if (req.method === 'GET' && url.pathname === '/api/debug/prompt') {
      const key = String(url.searchParams.get('key') || 'private:2021116102')
      try {
        const p = buildWakePromptV2(key, 'debug', '')
        sendJson({
          ok: true,
          length: p.length,
          hasWorld: p.includes('【此刻】'),
          hasSelf: p.includes('【我眼中的自己】'),
          hasMood: p.includes('【此刻的心气】'),
          hasDigest: /【(?:这周|昨天|日摘要)(?: · [^】\n]+)?】/.test(p),
          hasLeaf: p.includes('【最近常干的】'),
          hasRoom: p.includes('【你的房间】'),
          // [localpatch:live-memory] 即时记忆块是否进了提示词
          hasLive: p.includes('【刚才这一会儿】'),
          live: (() => { const i = p.indexOf('【刚才这一会儿】'); return i < 0 ? '' : p.slice(i, i + 400); })(),
          head: p.slice(-3000),
          // [localpatch:debug-full] ?full=1 时把整段提示词也回出来，方便查重复
          ...(url.searchParams.get('full') === '1' ? { full: p } : {}),
        })
      } catch (e) {
        sendJson({ ok: false, error: String(e?.message ?? e) }, 500)
      }
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/mood') {
      const cur = readMoodState();
      const next = cur ? decayMood(cur) : null;
      sendJson({ ok: true, mood: next || null, line: moodPromptLine().trim() || null, names: MOOD_NAMES });
      return;
    }
    // [localpatch:review-wiring] 2026-12-02 W3：角色卡审阅 / 上下文压缩的唯一入口。
    // 红线（详见 src/bridge/review-line.js）：只在显式 POST 时跑，唤醒/维护/心跳都不调；
    // 默认只发「价值立场」小节，整份卡片要 scope:'full' + confirm:true；结果不落盘、不进提示词。
    if (req.method === 'POST' && url.pathname === '/api/memory/review') {
      const body = await readBody();
      const kind = body.kind === 'context' ? 'context' : 'persona';
      try {
        if (kind === 'context') {
          const out = await reviewLine.compressTurns({ turns: body.turns, sessionKey: body.sessionKey });
          sendJson({ ...out, kind }, out.ok ? 200 : 400);
          return;
        }
        // 来源优先级：控制台贴的 text > 当前角色卡（角色人格系统激活时 readRoleState 给的是角色名）。
        let text = typeof body.text === 'string' ? body.text : '';
        if (!text.trim()) {
          const roleName = readRoleState().role;
          if (roleName) { try { text = readRoleContent(roleName); } catch {} }
        }
        const out = await reviewLine.reviewPersonaCard({ text, scope: body.scope, confirm: body.confirm === true });
        sendJson({ ...out, kind, stats: reviewLine.stats() }, out.ok ? 200 : 400);
      } catch (error) {
        // 审阅是附加能力：出错只回错误，不影响收消息。
        sendJson({ ok: false, error: String(error?.message ?? error) }, 500);
      }
      return;
    }
    // [localpatch:obs] 诊断：计数器 + 最近事件
    if (req.method === 'GET' && url.pathname === '/api/diag') {
      sendJson({ ok: true, summary: obsSummary(), recent: obsRecent(Number(url.searchParams.get('n') || 50)) });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
          const rs = readRoleState();
          // 带 agent token 的调用来自 QQ 群里的 AI：只能拿到它自己该知道的运行状态。
          // activity 是**全局**收发摘要（含其它群的发言片段与告警），ownerQQ/白名单属于管理信息，
          // 都不能给到会话级主体，否则 A 群的 AI 能读到 B 群的内容。
          // 判定「是不是智能体调用」必须同时看 x-agent-call：无令牌的智能体调用
          // （旧只读工具的模式探测）不带 x-agent-token，但它同样**绝不能**拿到管理端字段
          // —— ownerQQ / 白名单 / activity（含其它群的发言片段）是跨群管理信息。
          // 只认 token 会让这类请求落到下面的完整对象上，等于把 A 群的 AI 变成管理端。
          if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({
              mode: currentMode,
              role: rs.role ?? null,
              roleMode: rs.mode ?? 'active',
              dshReady,
              socialV2Paused: socialV2.paused,
            });
            return;
          }
          sendJson({
            mode: currentMode,
            root: ROOT,
            dshBaseUrl: cfg.dsh.baseUrl,
            closedAgentPreset,
            role: rs.role ?? null,
            roleMode: rs.mode ?? 'active',
            dshReady,
            ownerQQ: cfg.ownerQQ ?? null,
            ownerAudit: ownerAudit.health,
            allowGroups: cfg.allow?.groups ?? [],
            allowPrivate: cfg.allow?.private ?? [],
            socialV2Paused: socialV2.paused,
            purpose: {
              enabled: cfg.purpose?.enabled !== false,
              ...summarizePurposeState(purposeState, { config: cfg.purpose }),
            },
            // 对话收尾：给设置页卡片看「最近一次收在哪 / 下次怎么接 / 当前判断」。
            // 只放管理端状态（含会话 key），不进 agent 的受限视图。
            closure: (() => {
              const config = closureConfigV2();
              let latest = null;
              for (const [key, st] of socialV2.conversations) {
                if (!st?.closure?.at) continue;
                if (!latest || Number(st.closure.at) > Number(latest.record.at)) {
                  latest = { key, record: st.closure };
                }
              }
              const assessment = latest ? assessClosureV2(latest.key, getSocialV2State(latest.key)) : null;
              return {
                enabled: config.enabled,
                config,
                active: latest ? {
                  key: latest.key,
                  ...closureStatus(latest.record, Date.now()),
                  verdict: assessment?.verdict ?? null,
                  score: assessment?.score ?? null,
                  reasons: assessment?.reasons ?? [],
                } : null,
                recentlyClosed: [...socialV2.conversations.entries()]
                  .filter(([, st]) => st?.closure?.at)
                  .sort((a, b) => Number(b[1].closure.at) - Number(a[1].closure.at))
                  .slice(0, 3)
                  .map(([key, st]) => ({ key, ...closureStatus(st.closure, Date.now()) })),
              };
            })(),
            // 上游健康只给操作者看：它包含网关诊断信息（good/hint），
            // 属于管理侧观测，不该进 QQ 会话里那个受限的智能体视图。
            snowluma: snowlumaHealthSnapshot(),
            activity: readActivityTail(100)
          });
          return;
        }
        // [core-extraction:P7b] /api/bili/* 管理端路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-bili.js）。
        if (matchesBiliRoute(url.pathname) && await handleBiliRoute({ req, url, sendJson, cfg, biliMemory, biliDynamics, biliShare, currentRoleHint })) return;
        if (req.method === 'GET' && url.pathname === '/api/presets') {
          let presets = [];
          try {
            const { presets: list } = unwrap(await api.agentPresets.list({}), 'agentPreset.list');
            presets = list.map((p) => ({ id: p.id, trust: p.trust ?? 'system' }));
          } catch {}
          sendJson({ presets });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/mode') {
          const body = await readBody();
          // 规范名与历史名都接受，落盘的始终是内部拼写（见 MODE_INPUT_ALIASES）。
          const requestedMode = normalizeModeInput(body.mode);
          if (!requestedMode) {
            sendJson({ ok: false, error: `mode 必须是 ${VALID_MODES.join(' / ')}（simulation 为 reserved2 的规范名）` }, 400);
            return;
          }
          const existing = readJsonSafe(path.join(STATE_DIR, 'mode.json'), {});
          const next = {
            mode: requestedMode,
            // 未显式传 preset 时保留原值；原值也没有就留空（= 用 DSH 默认 preset）。
            ...(body.closedAgentPreset !== undefined
              ? { closedAgentPreset: String(body.closedAgentPreset ?? '') }
              : { closedAgentPreset: String(existing.closedAgentPreset ?? '') })
          };
          atomicWriteJson(path.join(STATE_DIR, 'mode.json'), next);
          // 用字符串判断而非真值判断：空串是「显式清空 preset」，也要生效。
          closedAgentPreset = next.closedAgentPreset;
          // 写穿到 DSH 设置。refreshMode() 每 5 秒跑一次且以 DSH 的值为准（插件的 base 保证
          // 该命名空间永远有值），所以只写本地 state/mode.json 会在下一次轮询时被静默回滚。
          // 写穿的是**内部拼写**（`simulation` 会写成 `reserved2`）：DSH 里那份值会被 refreshMode
          // 读回来当 `currentMode` 用，存规范名会让下游那些 `=== 'reserved2'` 判断失效。
          let dshSynced = false;
          try {
            // unwrap() 在 result.ok 为 false 时直接抛错，所以能执行到下一行即代表写穿已成功
            // （不要在这里再判断 updated?.ok —— 解包后的值恒为真，那样的分支是死代码）。
            unwrap(await api.settings.update({ ns: 'qq-mode', patch: { mode: requestedMode } }), 'settings.update');
            dshSynced = true;
          } catch (error) {
            log(`控制台：模式写穿 DSH 设置失败（${error?.message ?? error}）；本次仅写本地，下次 DSH 轮询会覆盖回滚`);
          }
          // 下面这两个判断比较的是「模式真的变了吗」。必须用归一后的值：拿 `body.mode` 比，
          // 把 `simulation` 与 `reserved2` 当成两种模式，会在模式其实没变时清掉二代定时器与排队投递。
          if (currentMode === 'reserved' && requestedMode !== 'reserved') {
            cleanupSocialForModeChange();
            log('控制台：模式离开一代仿真模式，清理社交状态');
          }
          if (currentMode === 'reserved2' && requestedMode !== 'reserved2') {
            clearAllSocialV2Timers();
            drainAllPromptQueues('模式切换，已取消排队中的投递');
            log('控制台：模式离开二代仿真模式，清理 reserved2 定时器与排队投递');
          }
          currentMode = requestedMode;
          lastMode = requestedMode;
          reconcileSessionPolicies();
          if (requestedMode === 'reserved2') {
            for (const key of socialV2.conversations.keys()) {
              setupSleepTimerV2(key);
              scheduleProactiveCheckV2(key);
            }
            log('控制台：模式进入二代仿真模式，重建有限睡眠定时器');
          }
          log(`控制台：模式已设置为 ${requestedMode}${next.closedAgentPreset ? `（closed-agent preset: ${next.closedAgentPreset}）` : ''}${dshSynced ? '' : ' [仅本地，DSH 未同步]'}`);
          sendJson({ ok: true, mode: requestedMode, closedAgentPreset: next.closedAgentPreset, dshSynced });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/role') {
          const body = await readBody();
          const rs = readRoleState();
          if (body.role && typeof body.role === 'string') {
            const name = sanitizeRoleName(body.role);
            if (!fs.existsSync(path.join(ROOT, 'roles', name + '.md'))) {
              sendJson({ ok: false, error: `角色「${name}」不存在（roles/${name}.md）` }, 400);
              return;
            }
            writeRoleState(name, rs.mode);
            log(`控制台：角色已设置为 ${name}`);
            sendJson({ ok: true, role: name });
          } else {
            writeRoleState(null, rs.mode);
            log('控制台：角色已清除');
            sendJson({ ok: true, role: null });
          }
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/role-mode') {
          const body = await readBody();
          const rs = readRoleState();
          const mode = body.mode === 'silent' ? 'silent' : 'active';
          writeRoleState(rs.role, mode);
          log(`控制台：静默模式 ${mode === 'silent' ? '开启' : '关闭'}`);
          sendJson({ ok: true, roleMode: mode });
          return;
        }
        // ── 人格管理 ──────────────────────────────────────────────────────────
        if (req.method === 'GET' && url.pathname === '/api/roles') {
          const rs = readRoleState();
          const summaries = roleSummaries();
          sendJson({
            // roles 保持「人格名字符串数组」的既有契约（scripts/test-console.mjs 等调用方依赖它）；
            // 富信息放在 summaries 里，新老调用方互不影响。
            roles: summaries.map((role) => role.name),
            summaries,
            current: rs.role ?? null,
            limits: { nameMax: ROLE_NAME_MAX, contentMaxBytes: ROLE_CONTENT_MAX_BYTES, injectMaxChars: roleInjectMaxChars },
          });
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/roles/content') {
          let name;
          try { name = validateRoleName(url.searchParams.get('name')); } catch (error) { sendJson({ ok: false, error: error.message }, 400); return; }
          if (!fs.existsSync(roleFilePath(name))) { sendJson({ ok: false, error: `人格「${name}」不存在` }, 404); return; }
          const content = readRoleContent(name);
          sendJson({
            ok: true,
            name,
            content,
            chars: content.length,
            bytes: Buffer.byteLength(content, 'utf8'),
            warnings: roleWarnings(content),
            limits: { injectMaxChars: roleInjectMaxChars },
            stats: roleCharStats(content),
            // 每个小节在各模式下是否会被注入，供控制台预览「这条规则到底生不生效」
            sections: { v1: roleSectionReport(content, 'v1'), v2: roleSectionReport(content, 'v2') },
          });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/roles/limit') {
          const body = await readBody();
          const next = applyRoleInjectLimit(body.maxInjectChars);
          const configFile = path.join(ROOT, 'config.json');
          const file = readConfigObject(configFile);
          file.role = { ...(file.role ?? {}), maxInjectChars: next };
          atomicWriteJson(configFile, file);
          cfg.role = { ...(cfg.role ?? {}), maxInjectChars: next };
          roleInjectMaxChars = next;
          log(`控制台：人格注入上限已设为 ${next} 字符（下一条消息生效）`);
          sendJson({ ok: true, maxInjectChars: next, limits: { injectMaxChars: next } });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/roles/create') {
          const body = await readBody();
          let name; let content;
          try { name = validateRoleName(body.name); content = validateRoleContent(body.content); }
          catch (error) { sendJson({ ok: false, error: error.message }, 400); return; }
          if (fs.existsSync(roleFilePath(name))) { sendJson({ ok: false, error: `人格「${name}」已存在` }, 400); return; }
          writeRoleContent(name, content);
          log(`控制台：创建人格「${name}」（${content.length} 字符）`);
          sendJson({ ok: true, role: name, warnings: roleWarnings(content) });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/roles/update') {
          const body = await readBody();
          let name; let content;
          try { name = validateRoleName(body.name); content = validateRoleContent(body.content); }
          catch (error) { sendJson({ ok: false, error: error.message }, 400); return; }
          if (!fs.existsSync(roleFilePath(name))) { sendJson({ ok: false, error: `人格「${name}」不存在` }, 404); return; }
          writeRoleContent(name, content);
          log(`控制台：更新人格「${name}」（${content.length} 字符）`);
          sendJson({ ok: true, role: name, chars: content.length, warnings: roleWarnings(content) });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/roles/rename') {
          const body = await readBody();
          let from; let to;
          try { from = validateRoleName(body.from); to = validateRoleName(body.to); }
          catch (error) { sendJson({ ok: false, error: error.message }, 400); return; }
          if (from === to) { sendJson({ ok: true, role: to, renamed: false }); return; }
          if (!fs.existsSync(roleFilePath(from))) { sendJson({ ok: false, error: `人格「${from}」不存在` }, 404); return; }
          if (fs.existsSync(roleFilePath(to))) { sendJson({ ok: false, error: `人格「${to}」已存在` }, 400); return; }
          fs.renameSync(roleFilePath(from), roleFilePath(to));
          const rs = readRoleState();
          const switched = rs.role === from;
          if (switched) writeRoleState(to, rs.mode);
          log(`控制台：人格重命名「${from}」→「${to}」${switched ? '（当前启用中，已跟随切换）' : ''}`);
          sendJson({ ok: true, role: to, renamed: true, currentFollowed: switched });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/roles/delete') {
          const body = await readBody();
          let name;
          try { name = validateRoleName(body.name); } catch (error) { sendJson({ ok: false, error: error.message }, 400); return; }
          if (!fs.existsSync(roleFilePath(name))) { sendJson({ ok: false, error: `人格「${name}」不存在` }, 404); return; }
          // 删改必隔离：人格卡是用户手写的唯一副本，直接 rm 不可逆（2026-10-22 审计 P1）。
          // 移进 state/role-trash/ 而不是删除；控制台/文件管理器都能找回。
          const trashDir = path.join(STATE_DIR, 'role-trash');
          fs.mkdirSync(trashDir, { recursive: true });
          const trash = path.join(trashDir, `${name}.${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
          fs.renameSync(roleFilePath(name), trash);
          const rs = readRoleState();
          const cleared = rs.role === name;
          if (cleared) writeRoleState(null, rs.mode);
          log(`控制台：删除人格「${name}」（已移到回收站 ${trash}）${cleared ? '，已同时清除当前人格' : ''}`);
          sendJson({ ok: true, deleted: name, clearedCurrent: cleared, trash });
          return;
          return;
        }

        // ── 仿真提示词（一代 / 二代各自的预设内置提示词）──────────────────────
        if (req.method === 'GET' && url.pathname === '/api/preset/sim-prompt') {
          const preset = knownPresetName(url.searchParams.get('preset'));
          if (!preset) { sendJson({ ok: false, error: `未知预设（只支持 ${Object.values(PRESET_NAMES).join(' / ')}）` }, 400); return; }
          try {
            const { prefix } = readPresetPromptText(preset);
            sendJson({
              ok: true,
              content: prefix,
              chars: prefix.length,
              bytes: Buffer.byteLength(prefix, 'utf8'),
              warnings: presetPromptWarnings(prefix),
              status: presetStatus(preset),
              presets: Object.values(PRESET_NAMES).map((n) => presetStatus(n)),
            });
          } catch (error) {
            sendJson({ ok: false, error: error?.message ?? '读取预设失败', status: presetStatus(preset) }, 500);
          }
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/preset/sim-prompt') {
          const body = await readBody();
          const preset = knownPresetName(body.preset);
          if (!preset) { sendJson({ ok: false, error: `未知预设（只支持 ${Object.values(PRESET_NAMES).join(' / ')}）` }, 400); return; }
          let nextText;
          try {
            const { text, prefix } = readPresetPromptText(preset);
            // 内容没变就不要写：写回会把折叠块规整成字面量块（值不变但排版变化），
            // 让一次"打开又保存"把整个提示词块变成全删全加的 diff，失去可复审性。
            const normalized = String(body.content ?? '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
            if (normalized === prefix) {
              sendJson({ ok: true, unchanged: true, chars: prefix.length, warnings: presetPromptWarnings(prefix), synced: fs.existsSync(installedPresetYaml(preset)), requiresRestart: false, status: presetStatus(preset) });
              return;
            }
            nextText = renderPresetPromptYaml(text, body.content, preset === PRESET_NAMES.v1 ? 'v1' : 'v2');
          } catch (error) {
            sendJson({ ok: false, error: error?.message ?? '校验失败' }, 400);
            return;
          }
          const warnings = presetPromptWarnings(body.content);
          let sourceBackup = null;
          try {
            sourceBackup = backupPresetFile(preset);
            atomicWriteText(presetSourceYaml(preset), nextText);
            // 同步到 DSH 实际读取的安装目录。
            // 注意：安装副本**不做仓库内备份**——它的内容与刚写好的源文件一致，
            // 备份它等于把含本机绝对路径的快照塞进仓库工作区，没有额外价值。
            const installed = installedPresetYaml(preset);
            if (fs.existsSync(installed)) {
              fs.copyFileSync(presetSourceYaml(preset), installed);
            }
          } catch (error) {
            // 尽力回滚源文件，避免留下半截状态
            if (sourceBackup && fs.existsSync(sourceBackup)) {
              try { fs.copyFileSync(sourceBackup, presetSourceYaml(preset)); } catch {}
            }
            sendJson({ ok: false, error: `写入失败：${error?.message ?? error}` }, 500);
            return;
          }
          log(`控制台：${preset} 仿真提示词已更新（${String(body.content ?? '').length} 字符）${warnings.length ? `，${warnings.length} 条警告` : ''}；需重启 DSH 生效`);
          sendJson({
            ok: true,
            chars: String(body.content ?? '').length,
            warnings,
            synced: fs.existsSync(installedPresetYaml(preset)),
            requiresRestart: true,
            status: presetStatus(preset),
          });
          return;
        }
        if (req.method === 'GET' && url.pathname === '/api/preset/sim-prompt/backups') {
          const preset = knownPresetName(url.searchParams.get('preset'));
          if (!preset) { sendJson({ ok: false, error: `未知预设（只支持 ${Object.values(PRESET_NAMES).join(' / ')}）` }, 400); return; }
          try {
            sendJson({ ok: true, backups: listPresetBackups(preset) });
          } catch (error) {
            sendJson({ ok: false, error: error?.message ?? '读取备份失败' }, 500);
          }
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/preset/sim-prompt/restore') {
          const body = await readBody();
          const preset = knownPresetName(body.preset);
          if (!preset) { sendJson({ ok: false, error: `未知预设（只支持 ${Object.values(PRESET_NAMES).join(' / ')}）` }, 400); return; }
          try {
            const requested = String(body.file ?? '').trim();
            const candidates = listPresetBackups(preset).map((b) => b.file);
            const target = requested || candidates[0];
            // 只允许还原本预设目录下的备份文件，拒绝任何路径穿越
            if (!target || !candidates.includes(target)) { sendJson({ ok: false, error: '没有可用的备份' }, 400); return; }
            const backupPath = path.join(PRESET_BACKUP_DIR, target);
            const restored = fs.readFileSync(backupPath, 'utf8');
            const restoredPrefix = extractPresetPrefix(restored);
            if (restoredPrefix === null) { sendJson({ ok: false, error: '备份内容不是有效的预设文件' }, 400); return; }
            // 还原路径必须与保存路径同样严格：旧备份可能来自安全基线加入之前，
            // 直接还原会把弱化版提示词（缺「你没有本地工具」等不变量）写回去。
            // 不变量清单**按预设取**：一代本来就没有「你没有本地工具」这类工具面表述。
            const blockers = presetPromptBlockers(restoredPrefix, preset === PRESET_NAMES.v1 ? 'v1' : 'v2');
            if (blockers.length) {
              sendJson({ ok: false, error: `该备份不满足当前的安全不变量，拒绝还原：${blockers.join('；')}` }, 400);
              return;
            }
            backupPresetFile(preset);
            atomicWriteText(presetSourceYaml(preset), restored);
            const installed = installedPresetYaml(preset);
            if (fs.existsSync(installed)) fs.copyFileSync(presetSourceYaml(preset), installed);
            log(`控制台：${preset} 仿真提示词已还原自备份 ${target}；需重启 DSH 生效`);
            sendJson({ ok: true, restoredFrom: target, requiresRestart: true });
          } catch (error) {
            sendJson({ ok: false, error: error?.message ?? '还原失败' }, 500);
          }
          return;
        }

        // ── 黑话库管理 ──────────────────────────────────────────────────────
        // [core-extraction:P7b] /api/slang* 搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-slang.js）。
        // 黑话内存态仍归桥接（消息管线与学习会话也读写），按调用注入；数组会被整体替换，所以给存取器。
        if (matchesSlangRoute(url.pathname) && await handleSlangRoute({
          req, url, sendJson, readBody, log, cfg, ROOT,
          getSlangEntries: () => slangEntries, setSlangEntries: (v) => (slangEntries = v),
          slangStoreWritable, saveSlangStore,
          slangWindows, slangExtractionCooldowns, slangSubmitTimes, slangResearchingIds,
          queueSlangTask, runSlangExtraction, runSlangResearch, invalidateSlangLearnerSession,
          readConfigObject, atomicWriteJson,
        })) return;
        // ── 会话查看 ──────────────────────────────────────────────────────────
        if (req.method === 'GET' && url.pathname === '/api/sessions') {
          const list = [];
          for (const [key, sessionId] of Object.entries(state.sessions)) {
            list.push({ key, sessionId, owner: key === `private:${String(cfg.ownerQQ ?? '')}` });
          }
          sendJson({ sessions: list });
          return;
        }
        // ── 挂起审批 / 提问 ───────────────────────────────────────────────────
        if (req.method === 'GET' && url.pathname === '/api/pending') {
          const list = [];
          for (const [key, p] of pending.entries()) {
            list.push({
              key,
              kind: p.kind,
              sessionId: p.sessionId,
              ...(p.kind === 'approval' ? { toolName: p.toolName, reason: p.reason, approvalId: p.approvalId } : {}),
              ...(p.kind === 'question' ? { questions: p.questions } : {})
            });
          }
          sendJson({ pending: list });
          return;
        }
        // ── 白名单可视化编辑（写 config.json + 热更新内存） ───────────────────
        if (req.method === 'GET' && url.pathname === '/api/whitelist') {
          sendJson({ allow: cfg.allow ?? { private: [], groups: [] }, deny: cfg.deny ?? { users: [], private: [], groups: [] }, ownerQQ: cfg.ownerQQ ?? null });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/whitelist') {
          const body = await readBody();
          const toNum = (arr) => Array.isArray(arr) ? [...new Set(arr.map((x) => Number(String(x).trim())).filter((n) => Number.isFinite(n)))] : undefined;
          const configFile = path.join(ROOT, 'config.json');
          // fail-fast：配置文件损坏时直接 500，绝不回写，避免把整个配置清成只剩 allow/deny/ownerQQ
          const file = readConfigObject(configFile);
          const allow = {
            private: toNum(body.allow?.private) ?? (file.allow?.private ?? []),
            groups: toNum(body.allow?.groups) ?? (file.allow?.groups ?? [])
          };
          const deny = {
            // 人的黑名单也要能在这个接口里保存；请求里没带 users 时**保留原值**而不是清空——
            // 旧控制台（public/console.html 的白名单表单）只提交 private/groups，
            // 直接覆盖会让「在设置页拉黑的人」被一次旧页面保存悄悄抹掉。
            users: toNum(body.deny?.users) ?? (file.deny?.users ?? []),
            private: toNum(body.deny?.private) ?? (file.deny?.private ?? []),
            groups: toNum(body.deny?.groups) ?? (file.deny?.groups ?? [])
          };
          // 管理员 QQ 可在控制台输入；空值=清除管理员（fail-closed），非法值拒绝写入。
          let ownerQQ = cfg.ownerQQ ?? null;
          if (body.ownerQQ !== undefined) {
            try {
              ownerQQ = normalizeOwnerQQ(body.ownerQQ);
            } catch (error) {
              sendJson({ ok: false, error: error?.message ?? 'ownerQQ 无效' }, 400);
              return;
            }
          }
          // 归一化：去掉机器人自己、确保主人在私聊白名单里、去重（与启动自愈同一套规则）
          const normalized = normalizeAllowlist({ allow, ownerQQ, selfUserId });
          allow.private = normalized.allow.private;
          allow.groups = normalized.allow.groups;
          file.allow = allow;
          file.deny = deny;
          file.ownerQQ = ownerQQ;
          atomicWriteJson(configFile, file);
          cfg.allow = { private: allow.private, groups: allow.groups };
          cfg.deny = { users: deny.users, private: deny.private, groups: deny.groups };
          cfg.ownerQQ = ownerQQ;
          reconcileSessionPolicies();
          log(`控制台：白名单已更新（群: ${allow.groups.join(',') || '无'}，私聊: ${allow.private.join(',') || '无'}，黑名单人: ${deny.users.join(',') || '无'}，管理员: ${ownerQQ ?? '未设置'}）`);
          sendJson({ ok: true, allow, deny, ownerQQ, warnings: normalized.warnings });
          return;
        }

        // ── DSH 模型与思考强度 ───────────────────────────────────────────────
        if (req.method === 'GET' && url.pathname === '/api/dsh/model') {
          // 先算「现在到底用哪个模型」：跟随 DSH 默认时以默认模型为准，
          // config.json 的 provider/model 只是关掉跟随后（或读不到默认时）的兜底。
          const followDefault = followsDefaultModel();
          const followed = followDefault ? await resolveDefaultModel() : null;
          const chosen = effectiveChatModel({
            followDefault,
            config: cfg.dsh,
            defaultSelection: followed,
            defaultError: defaultModelCache.error,
          });
          const provider = chosen.provider || 'deepseek-official';
          const model = chosen.model || 'deepseek-flash';
          const effectiveEffort = String(chosen.reasoningEffort || REASONING_EFFORT_DEFAULT);
          // 档位优先取 DSH 实际公布的能力（DSH 换档位词汇或换 provider 时自动跟随），失败退回内置白名单。
          let options = REASONING_EFFORT_OPTIONS.slice();
          let labels = {};
          let providerDefault = null;
          let catalogSource = 'fallback';
          let catalog = null;
          let choices = { models: [], providers: [] };
          try {
            if (!modelCatalogInFlight) {
              modelCatalogInFlight = withTimeout(fetchModelCatalog(), 3000, 'session/modelCatalog')
                .finally(() => { modelCatalogInFlight = null; });
            }
            catalog = unwrap(await modelCatalogInFlight, 'session.modelCatalog');
            choices = catalogChoices(catalog, { priceTable: resolvePriceTable(cfg.pricing) });
            if (!findCatalogModel(choices.models, provider, model)) {
              choices.models.unshift({
                provider, model, name: model, imageInput: null, efforts: [],
                effortLabels: {}, defaultEffort: null,
                price: { tier: 'unknown', label: '价目表未登记' },
              });
              if (!choices.providers.includes(provider)) choices.providers.unshift(provider);
            }
            const group = (catalog?.groups ?? []).find((g) => g?.id === provider);
            const entry = (group?.models ?? []).find((m) => m?.id === model);
            const efforts = entry?.reasoning?.efforts ?? [];
            const advertised = efforts.map((e) => String(e?.id ?? '')).filter((id) => REASONING_EFFORT_OPTIONS.includes(id));
            if (advertised.length) {
              options = advertised;
              labels = Object.fromEntries(efforts.map((e) => [String(e.id), { name: e.name ?? '', description: e.description ?? '' }]));
              providerDefault = entry.reasoning.defaultEffort ?? null;
              catalogSource = 'dsh';
            }
          } catch (error) {
            // 同一条失败原因只记一次：控制台每次刷新都会打这条接口，否则日志会被刷爆。
            const reason = String(error?.message ?? error);
            if (!modelCatalogErrorLogged.has(reason)) {
              modelCatalogErrorLogged.add(reason);
              log(`读取 DSH 模型能力失败，思考强度暂用内置清单：${reason}`);
            }
          }
          sendJson({
            provider,
            model,
            reasoningEffort: effectiveEffort,
            options,
            labels,
            default: REASONING_EFFORT_DEFAULT,
            providerDefault,
            catalogSource,
            // 跟随 DSH 默认模型的状态：控制台据此解释“模型从哪来 / 为什么改 config 没反应”。
            followDefault,
            modelSource: chosen.source,
            effectiveReasoningEffort: effectiveEffort,
            configProvider: String(cfg.dsh?.provider || ''),
            configModel: String(cfg.dsh?.model || ''),
            configReasoningEffort: String(cfg.dsh?.reasoningEffort || ''),
            defaultModel: followed ?? null,
            defaultModelError: chosen.defaultError ?? '',
            // 目录不可用时只回当前模型，前端不要凭旧缓存瞎给选项。
            models: choices.models,
            providers: choices.providers,
            // selectModel 会同时写会话级与 DSH 全局默认；跟随成功且值相同时等于没改。
            globalSideEffect: writesGlobalDefault({
              followed,
              provider,
              model,
              reasoningEffort: effectiveEffort,
            }),
            modelStatus: modelStatusState,
            requested: modelStatusState.requested ?? null,
            lastApply: modelStatusState.lastApply ?? null,
            lastUsed: modelStatusState.lastUsed ?? null,
            lastApplyStale: Boolean(modelStatusState.lastApply?.at
              && modelStatusState.bootAt
              && Date.parse(modelStatusState.lastApply.at) < Date.parse(modelStatusState.bootAt)),
            bootAt: modelStatusState.bootAt ?? null,
            pending: modelStatusState.pending === true,
            lastError: modelStatusState.lastError ?? null,
          });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/dsh/model') {
          const body = await readBody();
          const provider = String(body.provider ?? '').trim();
          const model = String(body.model ?? '').trim();
          if (!provider || !model) {
            sendJson({ ok: false, code: 'MODEL_REQUIRED', error: 'provider 和 model 不能为空', hint: '从 DSH 模型目录下拉里选择' }, 400);
            return;
          }
          let catalog;
          try {
            catalog = unwrap(await withTimeout(fetchModelCatalog(), 3000, 'session/modelCatalog'), 'session.modelCatalog');
          } catch (error) {
            sendJson({
              ok: false, code: 'MODEL_CATALOG_UNAVAILABLE',
              error: `读取 DSH 模型目录失败：${String(error?.message ?? error).slice(0, 180)}`,
              hint: '稍后重试；目录不可用时只保留当前模型，避免选到不可用的模型',
            }, 503);
            return;
          }
          const choices = catalogChoices(catalog, { priceTable: resolvePriceTable(cfg.pricing) });
          let picked = findCatalogModel(choices.models, provider, model);
          // 目录临时不列当前模型时，允许“保持当前模型”，但不能借此切到陌生模型。
          const currentProvider = String(cfg.dsh?.provider || 'deepseek-official');
          const currentModel = String(cfg.dsh?.model || 'deepseek-flash');
          if (!picked && provider === currentProvider && model === currentModel) {
            picked = { provider, model, name: model, efforts: [], effortLabels: {}, defaultEffort: null, imageInput: null, price: { tier: 'unknown', label: '价目表未登记' } };
          }
          if (!picked) {
            sendJson({
              ok: false, code: 'MODEL_NOT_FOUND',
              error: `DSH 模型目录里没有 ${provider}/${model}`,
              hint: '刷新模型列表后重选；不要手填目录外的模型',
            }, 400);
            return;
          }
          const allowedEfforts = (picked.efforts ?? []).filter((e) => REASONING_EFFORT_OPTIONS.includes(e));
          const requestedEffort = String(body.reasoningEffort ?? cfg.dsh?.reasoningEffort ?? REASONING_EFFORT_DEFAULT).trim().toLowerCase();
          let effort;
          try { effort = normalizeReasoningEffort(requestedEffort); }
          catch (error) {
            sendJson({ ok: false, code: 'MODEL_EFFORT_INVALID', error: error?.message ?? '思考强度无效', hint: '可选 low / high / max' }, 400);
            return;
          }
          if (allowedEfforts.length && !allowedEfforts.includes(effort)) {
            sendJson({
              ok: false, code: 'MODEL_EFFORT_UNSUPPORTED',
              error: `${picked.name || model} 不支持 ${effort}`,
              hint: `这个模型可选：${allowedEfforts.join(' / ')}`,
            }, 400);
            return;
          }
          const configFile = path.join(ROOT, 'config.json');
          const file = readConfigObject(configFile);
          file.dsh = { ...(file.dsh ?? {}), provider, model, reasoningEffort: effort };
          atomicWriteJson(configFile, file);
          cfg.dsh = { ...(cfg.dsh ?? {}), provider, model, reasoningEffort: effort };
          modelSelectionEpoch += 1;
          imageInputSupport = null;
          recordModelRequested({ provider, model, reasoningEffort: effort, source: 'settings' });
          const warnings = [];
          if (picked.imageInput === false) warnings.push('这个模型未声明图片输入：QQ 图片/表情将只发文字标签，不会发 image block');
          if (picked.imageInput == null) warnings.push('模型目录没有声明图片能力：未知，按文字兜底更安全');
          if (picked.price?.tier === 'expensive') warnings.push('这个模型比默认 flash 贵不少，请留意 token 花费');
          log(`控制台：DSH 模型已设为 ${provider}/${model}，思考强度 ${effort}（对已有会话于下一条消息生效）`);
          sendJson({
            ok: true,
            saved: true,
            applied: false,
            pending: true,
            provider,
            model,
            reasoningEffort: effort,
            requested: { provider, model, reasoningEffort: effort },
            imageInput: picked.imageInput,
            price: picked.price ?? null,
            globalSideEffect: true,
            nextMessage: true,
            warnings,
          });
          return;
        }

        if (req.method === 'POST' && url.pathname === '/api/dsh/effort') {
          const body = await readBody();
          let effort;
          try { effort = normalizeReasoningEffort(body.reasoningEffort); }
          catch (error) { sendJson({ ok: false, error: error?.message ?? '思考强度无效' }, 400); return; }
          const configFile = path.join(ROOT, 'config.json');
          // fail-fast：配置损坏时直接 500，绝不回写（与白名单接口同语义）
          const file = readConfigObject(configFile);
          file.dsh = { ...(file.dsh ?? {}), reasoningEffort: effort };
          atomicWriteJson(configFile, file);
          cfg.dsh = { ...(cfg.dsh ?? {}), reasoningEffort: effort };
          // 递增代号：已在运行的会话在下一条消息会重新 selectModel（无需重启桥接或 DSH）
          modelSelectionEpoch += 1;
          recordModelRequested({
            provider: String(cfg.dsh?.provider || ''),
            model: String(cfg.dsh?.model || ''),
            reasoningEffort: effort,
            source: 'settings-effort',
          });
          log(`控制台：DSH 思考强度已设为 ${effort}（对已有会话于下一条消息生效）`);
          sendJson({ ok: true, saved: true, applied: false, pending: true, reasoningEffort: effort });
          return;
        }
        // 开关「QQ 工作区跟随 DSH 默认模型」。默认开；关掉就退回 config.json 的 provider/model。
        if (req.method === 'POST' && url.pathname === '/api/dsh/follow-default') {
          const body = await readBody();
          const follow = body?.follow !== false;
          const configFile = path.join(ROOT, 'config.json');
          try {
            // fail-fast：配置损坏时直接报错，绝不覆盖写（与白名单/强度接口同语义）。
            const file = readConfigObject(configFile);
            file.dsh = { ...(file.dsh ?? {}), followDefaultModel: follow };
            atomicWriteJson(configFile, file);
          } catch (error) {
            sendJson({
              ok: false,
              code: 'config-write-failed',
              error: `保存失败：${error?.message ?? error}`,
              hint: `手动把 ${configFile} 里的 dsh.followDefaultModel 改成 ${follow}，或检查该文件是否只读`,
            }, 500);
            return;
          }
          cfg.dsh = { ...(cfg.dsh ?? {}), followDefaultModel: follow };
          // 立刻丢掉缓存的默认模型：改完开关，下一条消息就该按新语义走。
          invalidateDefaultModel();
          modelSelectionEpoch += 1;
          log(`控制台：QQ 工作区${follow ? '跟随' : '不再跟随'} DSH 默认模型（下一条消息生效）`);
          sendJson({ ok: true, followDefaultModel: follow });
          return;
        }

        // ── 安全拦截通知设置 ─────────────────────────────────────────────────
        if (req.method === 'GET' && url.pathname === '/api/security') {
          sendJson({
            security: cfg.security ?? { interceptNotify: true },
            // state/ 的 ACL 收紧结果：Windows 上改 ACL 需要管理员权限，未提权时会失败。
            // 控制台据此显示警告与可复制的命令（而不是让用户以为已经安全）。
            // 命令必须取自 state-acl 的**安全**版本：把 (OI)(CI) 授权和 /T 混在一句里
            // 会把子文件 DACL 清空，用户照抄就会把自己的 state/ 弄坏。
            stateDir: {
              hardened: stateDirHardened,
              path: STATE_DIR,
              manualCommand: process.platform === 'win32'
                ? manualDirCommand(STATE_DIR)
                : `chmod 700 "${STATE_DIR}"`
            }
          });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/security') {
          const body = await readBody();
          // 支持从控制台**重试**收紧 state/ 权限（用户在管理员终端里配好了权限/换了启动方式后）。
          if (body.rehardenStateDir === true) {
            stateDirHardened = null;
            hardenStateDirAcl();
            sendJson({ ok: stateDirHardened === true, hardened: stateDirHardened, path: STATE_DIR });
            return;
          }
          const configFile = path.join(ROOT, 'config.json');
          const file = readConfigObject(configFile);
          const next = { ...(file.security ?? {}), ...body };
          if (typeof next.interceptNotify === 'boolean') next.interceptNotify = next.interceptNotify;
          else if (next.interceptNotify !== undefined) next.interceptNotify = Boolean(next.interceptNotify);
          file.security = next;
          atomicWriteJson(configFile, file);
          cfg.security = { ...(cfg.security ?? {}), ...next };
          log(`控制台：安全拦截通知已更新（interceptNotify=${cfg.security.interceptNotify}）`);
          sendJson({ ok: true, security: cfg.security });
          return;
        }
        // ── 控制台访问令牌（可手动修改/生成随机） ─────────────────────────────
        if (req.method === 'POST' && url.pathname === '/api/console/token') {
          const body = await readBody();
          let newToken = String(body.token ?? '').trim();
          const generated = !newToken;
          if (generated) {
            newToken = crypto.randomBytes(24).toString('hex');
          }
          if (newToken.length < 16) {
            sendJson({ ok: false, error: '控制台访问令牌至少需要 16 位；留空可生成随机令牌' }, 400);
            return;
          }
          if (newToken.length > 128) {
            sendJson({ ok: false, error: '控制台访问令牌不能超过 128 位' }, 400);
            return;
          }
          if (!/^[A-Za-z0-9_-]+$/.test(newToken)) {
            sendJson({ ok: false, error: '控制台访问令牌只能包含字母、数字、下划线或短横线' }, 400);
            return;
          }
          const configFile = path.join(ROOT, 'config.json');
          const file = readConfigObject(configFile);
          // 手动令牌写入 config.json（用户可见、可再改）；随机令牌写入 state/console-token 并清空 config 中的手动值。
          file.consoleToken = generated ? '' : newToken;
          atomicWriteJson(configFile, file);
          cfg.consoleToken = generated ? '' : newToken;
          atomicWriteText(path.join(STATE_DIR, 'console-token'), newToken);
          consoleToken = newToken;
          log(`控制台：访问令牌已${generated ? '重新生成' : '手动修改'}（不记录完整值）`);
          sendJson({ ok: true, token: newToken, generated });
          return;
        }
        // ── 测试发送消息（强制走白名单校验） ───────────────────────────────────
        // ── 早安问候：立即试发（合体插件设置页用）─────────────────────────────
        // 从磁盘重读 greetings，避免“设置页刚保存但桥接还没重启”时试发旧配置。
        if (req.method === 'POST' && url.pathname === '/api/greeting/test') {
          try {
            // readBody() 已经返回解析好的对象（空体是 {}），不要再 JSON.parse。
            const body = await readBody();
            const file = readConfigObject(path.join(ROOT, 'config.json'));
            const m = file.greetings?.morning;
            const uin = m ? normalizeIdList([m.uin])[0] : null;
            cfg.greetings = {
              enabled: file.greetings?.enabled !== false && Boolean(m && uin),
              morning: m && uin ? { time: String(m.time ?? '08:00'), uin, name: String(m.name ?? '').trim().slice(0, 40) } : null
            };
            // 临时换对象试发（只影响这一次调用，不写回 config.json）：
            // 目标必须在私聊白名单里，避免变成"任意号码探测"。
            if (body.uin != null && String(body.uin).trim()) {
              const override = normalizeIdList([body.uin])[0];
              if (!override || !allowed('private', Number(override), cfg)) {
                sendJson({ ok: false, error: `试发目标 ${body.uin} 不在私聊白名单` }, 400);
                return;
              }
              if (!cfg.greetings.morning) cfg.greetings.morning = { time: '08:00', uin: override, name: '' };
              cfg.greetings.morning = { ...cfg.greetings.morning, uin: override, name: String(body.name ?? cfg.greetings.morning.name ?? '').slice(0, 40) };
              cfg.greetings.enabled = true;
            }
            if (!cfg.greetings.enabled || !cfg.greetings.morning) {
              sendJson({ ok: false, error: '早安问候未启用或未填写要问候的 QQ' }, 400);
              return;
            }
            // manual=true：试发不占用「今天已发」名额，也不改下一次准点排程。
            const result = await fireMorningGreeting({ manual: true });
            if (!result.ok) {
              sendJson({ ok: false, error: `试发失败：${result.reason ?? '未知原因'}` }, 500);
              return;
            }
            sendJson({ ok: true, greeting: cfg.greetings, message: `已投递早安问候 → ${cfg.greetings.morning.uin}` });
          } catch (error) {
            sendJson({ ok: false, error: `试发失败：${error?.message ?? error}` }, 500);
          }
          return;
        }
        // ── 目的机制：状态 / 预览 / 立刻试一次（控制台专用，智能体不可见）─────
        if (req.method === 'GET' && url.pathname === '/api/purpose/status') {
          ensurePurposeDay(purposeState, Date.now());
          sendJson({
            ok: true,
            enabled: cfg.purpose?.enabled !== false,
            mode: currentMode,
            ownerUin: purposeOwnerId(),
            ownerName: String(adminIdentity()?.displayName || '').trim() || '主人',
            config: cfg.purpose,
            state: summarizePurposeState(purposeState, { config: cfg.purpose }),
            running: Boolean(purposeRun),
          });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/purpose/preview') {
          // 只读预览：真的去读记忆/算目的/拼提示词，但**不投递、不写状态、不发 QQ**。
          try {
            const result = await runPurpose({ preview: true });
            sendJson(result, result.ok ? 200 : 400);
          } catch (error) {
            sendJson({ ok: false, error: `预览失败：${error?.message ?? error}` }, 500);
          }
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/purpose/run') {
          // 真的发：force 会跳过排程/安静时段/主人空闲判断，但额度、好友、白名单、模式仍然生效。
          try {
            const body = await readBody();
            const result = await runPurpose({ force: body.force !== false });
            sendJson(result, result.ok ? 200 : 409);
          } catch (error) {
            sendJson({ ok: false, error: `试一次失败：${error?.message ?? error}` }, 500);
          }
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/test-send') {
          const body = await readBody();
          const kind = body.kind === 'private' ? 'private' : 'group';
          const id = Number(body.id);
          const message = String(body.message ?? '').trim();
          if (!Number.isFinite(id) || id <= 0) { sendJson({ ok: false, error: '目标 id 无效' }, 400); return; }
          if (!message) { sendJson({ ok: false, error: '消息不能为空' }, 400); return; }
          if (SENSITIVE_RE.test(message)) { sendJson({ ok: false, error: '消息含敏感信息，已阻止发送' }, 403); return; }
          if (!allowed(kind, id, cfg)) { sendJson({ ok: false, error: `目标不在白名单内（${kind} ${id}），请先加入白名单` }, 403); return; }
          if (!modeAllowed(`${kind}:${id}`, kind, id, cfg, currentMode)) { sendJson({ ok: false, error: `当前模式（${currentMode}）不允许向 ${kind}:${id} 发送测试消息` }, 403); return; }
          try {
            const safeMessage = escapeCqText(redactKnownTokensOnly(message));
            const result = kind === 'private'
              ? await bot.sendPrivateMessage(id, text(safeMessage))
              : await bot.sendGroupMessage(id, text(safeMessage));
            log(`控制台：测试发送 ${kind}:${id} 成功`);
            sendJson({ ok: true, kind, id, message_id: result?.message_id ?? result });
          } catch (error) {
            sendJson({ ok: false, error: `发送失败: ${error?.message ?? error}` }, 500);
          }
          return;
        }
        // [core-extraction:P7b-2] 本段路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-social.js）。
        if (await handleSocialRoutes({
          ROOT, atomicWriteJson, cfg, enterActive, flushSummaries, leaveActive, log, path,
          readBody, readConfigObject, req, sendJson, social, url,
        })) return;
        // ── 后台控制端引导：向指定会话的 DSH agent 投递提醒 ──────────────────
          // [localpatch:ask-api] 语音问答：问她一句，等她这一轮说完，把文本原样返回（不经过 QQ）
          if (req.method === 'POST' && url.pathname === '/api/ask') {
            const body = await readBody();
            const key = String(body.key ?? '').trim();
            const message = String(body.message ?? '').trim();
            const waitMs = Math.max(5000, Math.min(120000, Number(body.waitMs) || 45000));
            if (!key || !message) {
              sendJson({ ok: false, error: 'key 和 message 不能为空' }, 400);
              return;
            }
            if (!EXTRA_KEYS.has(key) && !isExtKey(key) && !/^(group|private):\d+$/.test(key)) {
              sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400);
              return;
            }
            if (!dshReady) {
              sendJson({ ok: false, error: 'DSH 当前不可用' }, 503);
              return;
            }
            if (askWaiters.has(key)) {
              sendJson({ ok: false, error: '上一个问题还没答完', busy: true }, 429);
              return;
            }
            // [localpatch:ask-prompt-mode] promptMode 区分投递场景，避免桌宠等文本通道被套上语音提示。
            //   voice（默认）＝原来的【语音通话】整段，保持 PTT/AstrBot 行为不变
            //   pet        ＝桌宠气泡：说人话、短、不发 QQ、不念动作
            //   plain      ＝只递原文，不加任何前缀（自己已经拼好 prompt 的调用方用）
            const promptMode = String(body.promptMode ?? 'voice').trim().toLowerCase();
            let promptText;
            if (promptMode === 'pet') {
              promptText = '【桌宠】主人正在屏幕底边的气泡里跟你说话。请像平时聊天那样，用一两句口语回他（总共不超过六十个字），不要用 Markdown、不要念动作、不要汇报工具操作，也不要发到 QQ——你这段字会直接显示在他的桌宠气泡里。\n\n他说：' + message;
            } else if (promptMode === 'plain') {
              promptText = message;
            } else {
              promptText = '【语音通话】主人正在跟你说话（他的话已由本机识别成文字，可能有错字，按意思理解）。请直接用一两句话口语回答，别用 Markdown、别念动作、别汇报工具操作，也不要发到 QQ——你这段字会被直接念出来。\n\n他说：' + message;
            }
            // [localpatch:ask-world] 语音/桌宠通道也带上「此刻」：她正在做什么、在哪。
            // 否则同一个人换个入口就像换了段人生（world_get 有值，但提示词里没提）。
            if (promptMode !== 'plain') {
              try {
                const world = String(worldPromptLine() || '').trim();
                if (world) promptText = world + '\n\n' + promptText;
              } catch {}
            }
            const answer = await new Promise((resolve) => {
              const timer = setTimeout(() => {
                askWaiters.delete(key);
                resolve(null);
              }, waitMs);
              askWaiters.set(key, { resolve, timer });
              Promise.resolve()
                .then(() => deliverPrompt(key, promptText, { silent: true }))
                .then((result) => {
                  if (!result || result.ok === false) {
                    askWaiters.delete(key);
                    clearTimeout(timer);
                    resolve({ error: (result && result.error) || '投递失败' });
                  }
                })
                .catch((error) => {
                  askWaiters.delete(key);
                  clearTimeout(timer);
                  resolve({ error: (error && error.message) || String(error) });
                });
            });
            if (answer === null) {
              sendJson({ ok: false, error: '等太久没等到她回话' }, 504);
              return;
            }
            if (typeof answer === 'object' && answer.error) {
              sendJson({ ok: false, error: answer.error }, 500);
              return;
            }
            log(`语音问答：${key} → ${String(answer).slice(0, 60)}`);
            sendJson({ ok: true, key, reply: String(answer).trim() });
            return;
          }

        if (req.method === 'POST' && url.pathname === '/api/console/notify-ai') {
          const body = await readBody();
          const key = String(body.key ?? '').trim();
          const message = String(body.message ?? '').trim();
          if (!key || !message) {
            sendJson({ ok: false, error: 'key 和 message 不能为空' }, 400);
            return;
          }
          const keyMatch = /^(group|private):(\d+)$/.exec(key);
          if (!keyMatch) {
            sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400);
            return;
          }
          const kind = keyMatch[1];
          const id = Number(keyMatch[2]);
          if (!Number.isFinite(id) || id <= 0) {
            sendJson({ ok: false, error: 'id 无效' }, 400);
            return;
          }
          if (!modeAllowed(key, kind, id, cfg, currentMode)) {
            sendJson({ ok: false, error: `该会话不在当前模式（${currentMode}）允许范围内` }, 403);
            return;
          }
          if (!state.sessions[key] && !allowed(kind, id, cfg)) {
            sendJson({ ok: false, error: '该会话不在白名单内，且尚未创建' }, 403);
            return;
          }
          if (!dshReady) {
            sendJson({ ok: false, error: 'DSH 当前不可用，请稍后再试' }, 503);
            return;
          }
          const isV2 = currentMode === 'reserved2';
          const roleState = readRoleState();
          const roleLine = roleState.role ? `【当前角色】${roleState.role}（完整角色卡请调用 qq_get_prompt 查看）\n\n` : '';
          // 二代必须带会话令牌，否则 AI 调用任何 MCP 状态/发送工具都会被拒。
          let tokenLine = '';
          if (isV2) {
            const stV2 = getSocialV2State(key);
            tokenLine = `【会话令牌】${stV2.agentToken}（调用二代状态/发送工具时请在参数中带上此令牌）\n\n`;
          }
          const promptText = `${roleLine}${tokenLine}【后台控制端提醒】（来自控制台/管理端，不是群友消息）\n${message}\n\n这是后台给你的引导或提醒，请据此调整你的行为。绝对不要复述、转发或原样发送这条后台提醒，也不要发送其中的会话令牌；它只用于你内部调整行为。${isV2 ? '当前是二代仿真模式：你的文本输出不会自动发送到 QQ；如果需要在群里发言，请使用发送工具（qq_send_message / qq_reply）。如果不需要发言，可以 qq_mark_read 或 qq_set_wake_config 收尾。' : '如果不需要在群里发言，请不要输出会发到 QQ 的内容。'}`;
          let sessionId = null;
          let popSilent = null;
          try {
            sessionId = await ensureSession(key);
            const silentId = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            const arr = social.silentTurns.get(sessionId) ?? [];
            social.silentTurns.set(sessionId, [...arr, { id: silentId, ts: Date.now() }]);
            popSilent = () => {
              const list = social.silentTurns.get(sessionId) ?? [];
              const next = list.filter((x) => x.id !== silentId);
              if (next.length > 0) social.silentTurns.set(sessionId, next);
              else social.silentTurns.delete(sessionId);
            };
            const result = await deliverPrompt(key, promptText, { silent: true });
            if (result.ok) {
              log(`控制台：已向 ${key} 的 DSH 发送后台提醒`);
              appendActivity(`${key} 控制台后台提醒：${message.slice(0, 80)}`);
              sendJson({ ok: true, key, sessionId });
            } else {
              popSilent();
              sendJson({ ok: false, error: result.error || '投递失败' }, 500);
            }
          } catch (error) {
            if (popSilent) popSilent();
            sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
          }
          return;
        }
        // [core-extraction:P7b-2] 本段路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-socialv2-session.js）。
        // [localpatch:review-round] 插件 review_start 的落点：在她当前的 DSH 会话里排一轮
        // 对 QQ 不可见的记忆锚点整理；只复用已有会话，绝不 ensureSession / 换会话。
        if (url.pathname === '/api/socialV2/review/start' && req.method === 'POST') {
          try {
            const body = await readBody();
            const wantedSessionId = String(body?.sessionId ?? '').trim();
            let key = '';
            if (wantedSessionId) {
              const found = reverse.get(wantedSessionId);
              if (found) key = found;
              else {
                for (const [k, sid] of Object.entries(state.sessions || {})) {
                  if (String(sid) === wantedSessionId) { key = k; break; }
                }
              }
            } else if (body?.key) {
              const k = canonicalV2Key(body.key);
              if (k && isCurrentSession(k, state.sessions[k])) key = k;
            }
            if (!key || (wantedSessionId && !isCurrentSession(key, wantedSessionId))) {
              sendJson({ ok: false, error: '没有正在使用的 DSH 会话，整理轮未启动', code: 'REVIEW_START_FAILED', reason: 'no-session' }, 409);
              return;
            }
            const sessionId = wantedSessionId || String(state.sessions[key] || '');
            const out = await startReviewRoundV2(key, 'self', { sessionId });
            if (!out?.ok) {
              const reasonText = {
                'review-busy': '已经有一轮整理正在进行',
                'choice-pending': '上一段记忆锚点还没落定',
                'no-messages': '这段没有可整理的对话',
                'no-cue': '整理提示已经展示过，请稍后再试',
                'no-session': '当前会话已失效',
                'mode': '当前不在二代模式或已暂停',
                'disabled': '二代模式已关闭',
                'not-allowed': '当前会话不在允许范围内',
              }[out?.reason] || '整理轮未启动';
              sendJson({ ok: false, error: out?.error ? `整理轮未启动：${out.error}` : reasonText, code: out?.code || 'REVIEW_START_FAILED', hint: out?.hint, reason: out?.reason || '' }, 409);
              return;
            }
            sendJson(out, 200);
          } catch (error) {
            sendJson({ ok: false, error: `发起整理轮失败：${error?.message ?? error}`, code: 'REVIEW_START_FAILED' }, 500);
          }
          return;
        }
        if (await handleSocialV2SessionRoutes({
          GROUP_POLICY_FILE, LIMIT_MUTE_FILE, ROOT, SOCIAL_V2_FILE, acknowledgeMessagesV2, agentTokenOk, api, assessClosureV2,
          atomicWriteJson, buildContextSnapshot, buildReplyStateLine, buildSlangContext, buildStickerContext, buildStickerStrategyHint, buildWaitNote, cancelReplyCheckV2,
          canonicalV2Key, cfg, clearAllPendingWakeLeases, clearAllSocialV2Timers, closeConversationV2, closureConfigV2, closureStatus, collectors,
          computeWakeSafetyV2, confirmedSlangListV2, currentRoleHint, currentRoleHintV2, drainAllPromptQueues, ensureGroupMeta, ensureWakeableV2, forgetAgentToken,
          formatMemoryV2, formatParticipationV2, gateEvents, getSocialV2State, groupProfile, initialPromptMaxChars, initialPrompts, isSleepingConfigV2,
          log, markReadCalledKeys, memoryCardPromptBlock, memoryMode, modeAllowed, modelAppliedKeys, modelAppliedSessions, normalizeGroupPolicy,
          normalizeHistoryConfig, normalizeLocalFilter, normalizeSpeakerIdsV2, noteModelMessagesV2, path, pendingSendToolCalls, pendingWakeKeys, personaInjectionMode,
          pickWakeTriggersV2, preSleepRestV2, preSleepWaitBlockedV2, readBody, readConfigObject, readGroupPolicy, readLimitMutes, readRoleState, readThroughSeqV2,
          refreshAllDefaultWakeConfigsV2, replyStateOf, replyTimingV2, req, requestedReadThroughSeqV2, retireSession, reverse, runHistoryCatchUp,
          saveSocialV2State, saveState, scheduleProactiveCheckV2, seenForwardIds, selfIdentityTextV2, sendJson, sendToolSucceededSessions, sendWakePromptV2,
          sessionModels, sessionPromises, setInitialPrompt, setupSleepTimerV2, snapshotReplyState, socialV2, stickerEnabled, stickerMatchDueV2,
          stickerMatchFor, stopRetiredSessionWork, syncStickerLibrary, toolCallNames, turnLeaseNoted, unreadNoticeV2, url, v2SessionAllowed,
          v2ToolEnabled, v2TurnStartAt, voiceCfg, voiceLibrary, wakeConfigMissCount, wakeConfigUpdatedKeys,
          bridgeVars: { get sessionEpoch() { return sessionEpoch; }, set sessionEpoch(v) { sessionEpoch = v; }, get groupPolicyCache() { return groupPolicyCache; }, set groupPolicyCache(v) { groupPolicyCache = v; }, get state() { return state; }, set state(v) { state = v; }, get currentMode() { return currentMode; }, set currentMode(v) { currentMode = v; }, get selfUserId() { return selfUserId; }, set selfUserId(v) { selfUserId = v; }, get selfDisplayName() { return selfDisplayName; }, set selfDisplayName(v) { selfDisplayName = v; }, get initialPromptsWritable() { return initialPromptsWritable; }, set initialPromptsWritable(v) { initialPromptsWritable = v; }, get slangEntries() { return slangEntries; }, set slangEntries(v) { slangEntries = v; }, get stickerEntries() { return stickerEntries; }, set stickerEntries(v) { stickerEntries = v; } },
        })) return;
        // [core-extraction:P7b-2] 本段路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-socialv2-send.js）。
        if (await handleSocialV2SendRoutes({
          MAX_MEDIA_BYTES, MAX_MEDIA_PIXELS, ROOT, SENSITIVE_RE, agentTokenOk, appendActivity, applyStickerNoteV2, assertGroupMember,
          bot, captureSendGuard, cfg, computeGapsV2, findCjkSpaceWarning, findSplitBoundaryWarning, fishGuardSendBlock, fs,
          getImageDimensions, getSocialV2State, getStickerImageData, log, mediaFallbackText, mimeFromBuffer, mimeFromUrl,
          modeAllowed, path, readBody, recordSentMessagesV2, repeatSendBlock, reportLimitEvent, req, resolveReplyTargetV2,
          safeFetchBuffer, saveSocialV2State, scheduleReplyCheckV2, sendJson, sendMessagesV2, sendRateLimitInfo, setStickerRemarkV2, shouldBlockSilentReply,
          socialV2, stickerEnabled, url, v2SessionAllowed, v2ToolEnabled,
          bridgeVars: { get currentMode() { return currentMode; }, set currentMode(v) { currentMode = v; }, get imageInputSupport() { return imageInputSupport; }, set imageInputSupport(v) { imageInputSupport = v; } },
        })) return;
        // ── 语音发送（操作者通道：CLI / 控制台，凭 consoleToken） ──────────────
        //
        // 与 /api/send/* 的 agent 通道分开：操作者可能不在任何 QQ 会话里，
        // 所以不套「会话/模式」闸门，但白名单 + 语音限流 + 文件名审计一个都不少。
        // ── 语音触发规则（谁能让 AI 出声、频率上限）────────────────────
        // 语音自检：把「服务 → 合成 → 发送前置」分成三步各自给结论（2026-10-30 P1）。
        if (url.pathname === '/api/voice/tts-check' && req.method === 'POST') {
          const vc = voiceCfg();
          // [localpatch:emotion-route] 可选 text：带一句试听文本，便于核对自动选档；不传还是原来的「语音自检」
          const probeText = (await readBody().then((b) => String(b?.text ?? '')).catch(() => '')).trim().slice(0, 60) || '语音自检';
          const route = ['local', 'cloud'].includes(String(vc.tts.route)) ? vc.tts.route : 'local';
          const endpoint = String(vc.tts.endpoints?.[route] || vc.tts.baseUrl || '').replace(/\/+$/, '');
          const stages = [];
          // 1) 服务可达
          {
            const t0 = Date.now();
            try {
              const r = await fetch(`${endpoint}/v1/health`, { signal: AbortSignal.timeout(3000) });
              const body = await r.json().catch(() => null);
              stages.push({ name: 'service', ok: r.ok, ms: Date.now() - t0, detail: r.ok ? `HTTP ${r.status} · ${String(body?.engine || route)}` : `HTTP ${r.status}` });
            } catch (error) {
              stages.push({ name: 'service', ok: false, ms: Date.now() - t0, code: 'voice.service-down', detail: String(error?.message ?? error).slice(0, 160) });
            }
          }
          // 2) 实际合成（走与 QQ 相同的 synthesizeVoiceText，含换路重试）
          {
            const t0 = Date.now();
            try {
              const r = await synthesizeVoiceText(probeText, { route });
              stages.push({
                name: 'synth', ok: true, ms: Date.now() - t0,
                detail: `${r.degraded ? `已换路 ${r.degradedFrom}→${r.route}` : `route=${r.route}`} · voice=${pickZhEmotionTier(probeText) || 'default'} · ${r.ttsCached ? '缓存' : '实时合成'} · ${Math.round((r.ttsDurationMs || 0))}ms`,
              });
            } catch (error) {
              const info = classifyVoiceError(error?.message ?? error);
              stages.push({ name: 'synth', ok: false, ms: Date.now() - t0, code: info.code, hint: info.hint, detail: String(error?.message ?? error).slice(0, 220) });
            }
          }
          // 3) 发送前置（不真的发消息）：总闸、工具、限流额度
          {
            const v = voiceCfg();
            const toolOn = Boolean(v?.enabled) && cfg.socialV2?.tools?.sendVoice !== false;
            const bucket = voiceSendTimes.get('selftest') ?? [];
            const now = Date.now();
            const perMin = bucket.filter((t) => now - t < 60000).length;
            const perHour = bucket.filter((t) => now - t < 3600000).length;
            stages.push({
              name: 'send', ok: toolOn && v.enabled,
              detail: `${v.enabled ? '语音可用' : '语音总闸已关'} · 工具${cfg.socialV2?.tools?.sendVoice === false ? '关' : '开'} · 本分钟已发 ${perMin}/${v.maxPerMinute} · 本小时 ${perHour}/${v.maxPerHour}`,
              code: toolOn && v.enabled ? '' : 'voice.tool-disabled',
              hint: toolOn && v.enabled ? '' : '设置 → CoreEcho → 语音 → 页顶「语音开关」：打开总闸与「发语音」工具，保存后重启 DSH',
            });
          }
          sendJson({ ok: stages.every((x) => x.ok), route, endpoint, stages });
          return;
        }

        if (url.pathname === '/api/voice/rules') {
          const cfgFile = path.join(ROOT, 'config.json');
          try {
            if (req.method === 'GET') {
              const c = readConfigObject(cfgFile);
              const v = c.socialV2?.voice || {};
              sendJson({
                ok: true,
                triggerWho: v.trigger?.who || 'owner',
                maxPerMinute: v.maxPerMinute ?? 2,
                maxPerHour: v.maxPerHour ?? 10,
                aiEnabled: v.tts?.enabled === true,
                route: ['local', 'cloud'].includes(String(v.tts?.route)) ? String(v.tts.route) : 'local',
                pricePerKChar: Number(v.cloud?.pricePerKChar) || 0,
                monthlyQuota: Number(v.cloud?.monthlyQuota) || 0
              });
              return;
            }
            if (req.method === 'POST') {
              const body = await readBody();
              const c = readConfigObject(cfgFile);
              c.socialV2 = c.socialV2 || {};
              c.socialV2.voice = c.socialV2.voice || {};
              const v = c.socialV2.voice;
              const who = ['owner', 'anyone', 'list'].includes(String(body.triggerWho)) ? String(body.triggerWho) : 'owner';
              v.trigger = { ...(v.trigger || {}), who };
              if (Number.isFinite(Number(body.maxPerMinute))) v.maxPerMinute = Math.max(1, Math.min(60, Number(body.maxPerMinute)));
              if (Number.isFinite(Number(body.maxPerHour))) v.maxPerHour = Math.max(1, Math.min(600, Number(body.maxPerHour)));
              v.tts = v.tts || {};
              v.tts.enabled = body.aiEnabled === true;
              if (['local', 'cloud'].includes(String(body.route))) v.tts.route = String(body.route);
              v.cloud = v.cloud || {};
              if (Number.isFinite(Number(body.pricePerKChar))) v.cloud.pricePerKChar = Math.max(0, Number(body.pricePerKChar));
              if (Number.isFinite(Number(body.monthlyQuota))) v.cloud.monthlyQuota = Math.max(0, Number(body.monthlyQuota));
              atomicWriteJson(cfgFile, c);
              sendJson({ ok: true });
              return;
            }
            sendJson({ ok: false, error: '方法不允许' }, 405);
          } catch (e) {
            sendJson({ ok: false, error: String(e?.message || e) }, 500);
          }
          return;
        }

        // ── 语音包管理（安装/启停/配置/试听）────────────────────────────
        // 语音引擎不随插件分发，用户在这里按需安装；不装也完全不影响聊天。
        if (url.pathname === '/api/voice/packs' || url.pathname.startsWith('/api/voice/packs/')) {
          // 配置热生效 + 实例复用都要：按 config.json 的 mtime 缓存实例。
          // ⚠️ 每次请求都 createVoicePacks 会把 activeInstalls（安装进度）随实例丢掉 →
          // 前端只能看到"开始安装…"、永远没有进度条（2026-10-28 用户反馈）。
          const vp = getVoicePacksCached();
          try {
            if (req.method === 'GET' && url.pathname === '/api/voice/packs') {
              sendJson(await vp.list());
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/install') {
              const body = await readBody();
              sendJson(await vp.install(String(body.id || ''), {
                force: !!body.force,
                mirror: String(body.mirror || ''),
                jobs: Number(body.jobs) || 0,
              }));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/import-inspect') {
              const body = await readBody();
              sendJson(await vp.inspectImport(String(body.id || ''), String(body.sourceDir || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/import') {
              const body = await readBody();
              sendJson(await vp.startImport(String(body.id || ''), {
                sourceDir: String(body.sourceDir || ''),
                allowUnverified: body.allowUnverified === true,
              }));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/import-cancel') {
              const body = await readBody();
              sendJson(vp.cancelImport(String(body.id || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/import-delete-source') {
              const body = await readBody();
              sendJson(await vp.deleteImportSource(String(body.id || ''), String(body.sourceDir || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/import-delete-backup') {
              const body = await readBody();
              sendJson(await vp.deleteImportBackup(String(body.id || ''), String(body.backupDir || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/remove') {
              const body = await readBody();
              sendJson(await vp.remove(String(body.id || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/activate') {
              const body = await readBody();
              sendJson(await vp.activate(String(body.id || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/start') {
              const body = await readBody();
              sendJson(await vp.start(String(body.id || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/cancel') {
              const body = await readBody();
              sendJson(await vp.cancelInstall(String(body.id || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/clean') {
              const body = await readBody();
              sendJson(await vp.cleanPartial(String(body.id || '')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/stop') {
              const body = await readBody();
              sendJson(await vp.stop(String(body.id || '')));
              return;
            }
            if (req.method === 'GET' && url.pathname === '/api/voice/packs/cloud-stats') {
              sendJson(await vp.cloudStats(String(url.searchParams.get('id') || 'voice-cloud')));
              return;
            }
            if (req.method === 'GET' && url.pathname === '/api/voice/packs/cloud-config') {
              sendJson(await vp.readCloudConfig(String(url.searchParams.get('id') || 'voice-cloud')));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/cloud-config') {
              const body = await readBody();
              sendJson(await vp.cloudConfig(String(body.id || ''), body));
              return;
            }
            if (req.method === 'GET' && url.pathname === '/api/voice/packs/sample') {
              const id = String(url.searchParams.get('id') || 'voice-cloud');
              const s = await vp.sampleFile(id);
              res.writeHead(200, {
                'content-type': 'audio/wav',
                'content-length': s.buffer.length,
                'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(s.name)}`,
                ...SECURITY_HEADERS,
              });
              res.end(s.buffer);
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/enable') {
              const body = await readBody();
              sendJson(await vp.setEnabled(String(body.id || ''), body.enabled !== false));
              return;
            }
            if (req.method === 'POST' && url.pathname === '/api/voice/packs/test') {
              const body = await readBody();
              sendJson(await vp.test(String(body.id || ''), { text: body.text }));
              return;
            }
            sendJson({ ok: false, error: '未知的语音包操作' }, 404);
            return;
          } catch (e) {
            if (e instanceof ImportError) {
              sendJson(e.toJSON(), e.status || 400);
              return;
            }
            sendJson({ ok: false, error: String(e?.message || e) }, 400);
            return;
          }
        }

        if (req.method === 'POST' && (url.pathname === '/api/voice/send' || url.pathname === '/api/send/voice')) {
          const body = await readBody();
          const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
          const voice = voiceCfg();
          // 注意：这里是**操作者通道**（CLI / 控制台面板 / 图形界面），由控制台令牌鉴权。
          // socialV2.voice.enabled 是「AI 能不能发语音」的总闸，不该连你手动试发一起关掉——
          // 否则"默认不启用"会变成"谁都发不了"，连放音频试一下都做不到。
          // AI 通道的开关在 /api/socialV2/send-voice 里单独判定。
          // /api/send/voice 是 AI 工具入口：带 agent token 时一律按 agent 规则走，
          // 避免 AI 借用操作者通道绕过「只能发自己会话」的限制。
          if (url.pathname === '/api/send/voice' && agentToken) {
            sendJson({
              ok: false,
              error: 'AI 请改用 /api/socialV2/send-voice（带 key + token）'
            }, 403);
            return;
          }
          const key = String(body.target ?? body.key ?? '').trim();
          const parsedTarget = parseTargetKey(key);
          if (!parsedTarget) { sendJson({ ok: false, error: 'target 格式应为 group:群号 或 private:QQ号' }, 400); return; }
          if (!modeAllowed(key, parsedTarget.kind, Number(parsedTarget.id), cfg, currentMode)) {
            const a = cfg.allow ?? {};
            sendJson({
              ok: false,
              error: `目标 ${key} 不在白名单内（config.json allow.groups / allow.private：群 ${(a.groups ?? []).join(', ') || '空'}；私聊 ${(a.private ?? []).join(', ') || '空'}）`
            }, 403);
            return;
          }
          const opText = String(body.text ?? '').trim();
          let resolved;
          try {
            resolved = opText
              ? await synthesizeVoiceText(opText, {
                  character: body.character ? String(body.character) : '',
                  voice: body.voice ? String(body.voice) : '',
                  route: body.route ? String(body.route) : ''
                })
              : resolveVoicePathForOperator(body.file ?? body.path ?? '');
          } catch (error) {
            const msg = error?.message ?? String(error);
            sendJson({ ok: false, code: error?.code || '', hint: error?.hint || '', error: msg }, /语音合成|TTS|voice\./.test(msg) ? 502 : 400);
            return;
          }
          // 音量参数先校验（写错了当场告诉你，不要等到发的时候才炸）
          try {
            resolveAudioProcessing({
              volume: body.volume ?? voice.defaultVolume,
              normalize: body.normalize === true,
              loudness: body.loudness ?? voice.loudness
            });
          } catch (error) {
            sendJson({ ok: false, error: error.message }, 400);
            return;
          }
          const probe = await inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
          if (!probe.ok) { sendJson({ ok: false, error: probe.error }, 400); return; }
          const preview = {
            key,
            file: resolved.path,
            via: resolved.via,
            bytes: probe.size,
            duration: probe.duration,
            codec: probe.codec,
            detail: describeAudio(probe),
            warnings: probe.warnings ?? [],
            limits: { maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes, maxPerMinute: voice.maxPerMinute, maxPerHour: voice.maxPerHour }
          };
          if (body.dryRun === true) { sendJson({ ok: true, dryRun: true, ...preview }); return; }
          const now = Date.now();
          try {
            voiceBudgetCheck('operator:cli', voice);
            const sent = await sendVoiceV2(key, resolved.path, {
              guard: false,
              audit: true,
              audio: {
                volume: body.volume ?? voice.defaultVolume,
                normalize: body.normalize === true,
                loudness: body.loudness ?? voice.loudness
              }
            });
            voiceBudgetCommit('operator:cli', now);
            log(`[voice] (操作者) ${key} 已发送语音 ${path.basename(resolved.path)} (${sent.detail}${sent.audioMode === 'original' ? '' : '，' + sent.audioProcessing}, messageId=${sent.messageId ?? '?'})`);
            appendActivity(`${key} [voice] (操作者) 发送语音 ${path.basename(resolved.path)} (${sent.detail})`);
            // CLI 默认要落地校验（--verify 之外也能给出可信证据）；readback 仅在做"收到的语音"实验时用。
            const verification = body.verify === false ? null : await verifyVoiceMessageSent(sent.messageId);
            let readbackText = null;
            if (body.readback === true && sent.messageId) {
              try {
                const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
                const res = await fetch(`${httpUrl}/fetch_ptt_text`, {
                  method: 'POST',
                  headers: {
                    'content-type': 'application/json',
                    ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
                  },
                  body: JSON.stringify({ message_id: String(sent.messageId) }),
                  signal: AbortSignal.timeout(30000)
                });
                const rb = await res.json().catch(() => ({}));
                if (res.ok && rb.status === 'ok' && rb.retcode === 0) readbackText = rb.data?.text ?? '';
              } catch (error) {
                log(`[voice] 转写回读失败：${error?.message ?? error}`);
              }
            }
            sendJson({
              ok: true,
              ...preview,
              messageId: sent.messageId,
              verified: verification?.confirmed === true,
              readback: readbackText,
              audioProcessing: sent.audioProcessing,
              volume: sent.volume,
              loudness: sent.loudness
            });
          } catch (error) {
            sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
          }
          return;
        }

        // [core-extraction:P7b-2] 本段路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-socialv2-media.js）。
        if (await handleSocialV2MediaRoutes({
          agentTokenOk, appendActivity, auditOwner, cfg, collectStickerV2, describeAudio, fishGuardSendBlock, formatStickerList,
          getSocialV2State, inspectAudio, listAudioFiles, log, modeAllowed, path, readBody, reportLimitEvent,
          req, resolveReplyTargetV2, resolveVoicePathForV2, saveSocialV2State, scheduleReplyCheckV2, sendJson, sendRateLimitInfo, sendStickerV2,
          sendVoiceForV2, shouldBlockSilentReply, stickerEnabled, syncStickerLibrary, synthesizeVoiceText, truncateText, url, v2SessionAllowed,
          v2ToolEnabled, voiceBudgetCheck, voiceCfg, voiceLastSentAt, voiceTriggerBlock,
          bridgeVars: { get lastForcedAgentStickerSync() { return lastForcedAgentStickerSync; }, set lastForcedAgentStickerSync(v) { lastForcedAgentStickerSync = v; }, get currentMode() { return currentMode; }, set currentMode(v) { currentMode = v; }, get stickerEntries() { return stickerEntries; }, set stickerEntries(v) { stickerEntries = v; }, get stickerSyncedAt() { return stickerSyncedAt; }, set stickerSyncedAt(v) { stickerSyncedAt = v; } },
        })) return;
        // 管理端表情库接口（控制台）
        // [core-extraction:P7b] 四条管理端路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-stickers.js）。
        if (matchesStickerAdminRoute(req.method, url.pathname) && await handleStickerAdminRoute({
          req, url, sendJson, readBody, cfg,
          getStickerEntries: () => stickerEntries, getStickerSyncedAt: () => stickerSyncedAt, stickerStoreWritable,
          syncStickerLibrary, formatStickerList, applyStickerNoteV2, setStickerRemarkV2,
        })) return;
        // [core-extraction:P7b-2] 本段路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-socialv2-wait.js）。
        if (await handleSocialV2WaitRoutes({
          ACTIVE_WAIT_LEASE_MS, WAIT_STREAK_LIMIT, WAIT_STREAK_RESET_MS, acknowledgeMessagesV2, activeWaits, agentTokenOk, buildWaitNote, cancelReplyCheckV2,
          canonicalV2Key, cfg, getSocialV2State, isDirectedAtAi, looksLikeUnfinished, noteModelMessagesV2, preSleepRestV2, preSleepWaitBlockedV2, readBody,
          readThroughSeqV2, replyStateOf, req, res, saveSocialV2State, selectWaitBatch, sendJson, sleep,
          snapshotReplyState, socialV2, stickerMatchDueV2, stickerMatchFor, suggestQuietMsV2, tokenEq, unreadNoticeV2, url,
          v2SessionAllowed, v2ToolEnabled, v2TurnStartAt, waitStreaks,
          bridgeVars: { get state() { return state; }, set state(v) { state = v; }, get currentMode() { return currentMode; }, set currentMode(v) { currentMode = v; } },
        })) return;
        // ── Token 用量 / 花费（控制台专用） ──────────────────────────────────
        // 路径刻意不放在 /api/socialV2/ 下：那一整个前缀对持有 x-agent-token 的
        // QQ 侧 AI 是放行的（见上方 agentAllowed 白名单），而跨群花费属于管理信息，
        // 不应让某个群里的 AI 读到别的群烧了多少钱。这里再显式拒绝一次做双保险。
        if (url.pathname === '/api/tokens/summary' || url.pathname.startsWith('/api/tokens/')) {
          if (req.headers['x-agent-token']) { sendJson({ ok: false, error: '该接口仅控制台可用' }, 403); return; }
          if (req.method === 'GET' && url.pathname === '/api/tokens/summary') {
            const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
            // since：会话页要"今天谁在烧钱"，所以默认按本地零点；显式传 0 = 看累计。
            const sinceParam = url.searchParams.get('since');
            const since = sinceParam === null ? localDayStart() : Math.max(0, Number(sinceParam) || 0);
            sendJson({ ...tokenLedger.summary({ limit, since }), since, ledger: tokenLedger.stats() });
            return;
          }
          if (req.method === 'GET' && url.pathname === '/api/tokens/series') {
            const hours = Math.min(24 * 90, Math.max(1, Number(url.searchParams.get('hours')) || 24));
            const maxBuckets = Math.min(120, Math.max(6, Number(url.searchParams.get('buckets')) || 48));
            sendJson(tokenLedger.series({ hours, maxBuckets }));
            return;
          }
          if (req.method === 'GET' && url.pathname === '/api/tokens/turns') {
            const key = String(url.searchParams.get('key') ?? '').trim();
            const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
            const detail = tokenLedger.conversation(key, { turnLimit: limit });
            if (!detail) { sendJson({ ok: false, error: '未找到该会话的用量记录' }, 404); return; }
            sendJson(detail);
            return;
          }
          if (req.method === 'GET' && url.pathname === '/api/tokens/recent') {
            const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 50));
            sendJson({ ok: true, symbol: priceTable.symbol, entries: tokenLedger.recent(limit) });
            return;
          }
          if (req.method === 'POST' && url.pathname === '/api/tokens/external') {
            // 外部渠道上报（桌宠/代办/独立脚本）：它们不走桥接会话，只能自己报用量。
            const body = await readBody();
            const ok = tokenLedger.ingestExternal({
              channel: body.channel ?? 'other',
              tokens: body.tokens,
              cost: body.cost,
              note: body.note,
            });
            if (!ok) { sendJson({ ok: false, code: 'external.empty', error: 'tokens 与 cost 不能同时为 0', hint: '至少报一个非零值' }, 400); return; }
            sendJson({ ok: true });
            return;
          }
          if (req.method === 'POST' && url.pathname === '/api/tokens/reset') {
            tokenLedger.reset();
            log('控制台：token 用量账本已重置');
            sendJson({ ok: true });
            return;
          }
          sendJson({ ok: false, error: 'not found' }, 404);
          return;
        }
        // [core-extraction:P7b-2] 本段路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-socialv2-query.js）。
        if (await handleSocialV2QueryRoutes({
          FEEDBACK_FILE, SLANG_STATUS, TOOL_LOG_FILE, agentTokenOk, allowSlangSubmit, appendActivity, appendFeedbackEntry, appendMemoryV2,
          atomicWriteJson, bot, buildSlangContext, cfg, confirmedSlangListV2, createSlangEntry, feedbackTimes, fetchMediaData,
          formatForwardResponse, formatMemoryV2, fs, getSocialV2State, log, mergeEvidence, modeAllowed, publicSlangEntry,
          queueSlangTask, readBody, readFeedbackEntries, readThroughSeqV2, readToolLog, redactKnownTokensOnly, req, resolveReplyInfo,
          runSlangResearch, saveSlangStore, saveSocialV2State, seenForwardIds, sendJson, truncateText, url, v2SessionAllowed,
          v2ToolEnabled,
          bridgeVars: { get currentMode() { return currentMode; }, set currentMode(v) { currentMode = v; }, get slangEntries() { return slangEntries; }, set slangEntries(v) { slangEntries = v; } },
        })) return;
        if (req.method === 'POST' && url.pathname === '/api/authorize/read') {
          const body = await readBody();
          const key = String(body.key ?? '').trim();
          const token = String(body.token ?? '').trim();
          const keyMatch = /^(group|private):(\d+)$/.exec(key);
          if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
          if (!token || !agentTokenOk(key, token)) {
            // 空 token 一律拒绝：该端点对 agent 流量开放（见 startConsoleServer 里的
            // agent 白名单），而 MCP 的 agentApi 总是带着真实控制台令牌，
            // 所以「不传 token 就跳过校验」等于把它变成免鉴权端点。
            sendJson({ ok: false, error: token ? 'agent token 无效' : '缺少会话令牌；旧只读工具在需要令牌的模式下不可用，请改用带会话令牌的 v2 读工具' }, 403);
            return;
          }
          const kind = keyMatch[1];
          const id = Number(keyMatch[2]);
          if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, currentMode)) {
            sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
            return;
          }
          sendJson({ ok: true, key });
          return;
        }
        // ── 图片/表情查询端点（MCP qq_get_message_images 走这里） ────────────
        if (req.method === 'GET' && url.pathname === '/api/images/message') {
          const key = String(url.searchParams.get('key') ?? '').trim();
          const messageId = String(url.searchParams.get('messageId') ?? '').trim();
          const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
          const keyMatch = /^(group|private):(\d+)$/.exec(key);
          if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
          if (!messageId) { sendJson({ ok: false, error: 'messageId 不能为空' }, 400); return; }
          if (currentMode === 'reserved2' && !agentToken) {
            sendJson({ ok: false, error: 'reserved2 模式读取图片必须携带 agent token' }, 403);
            return;
          }
          if (currentMode === 'chat' || currentMode === 'reserved') {
            sendJson({ ok: false, error: '一代 chat/reserved 模式图片已自动内联，按需图片工具仅 reserved2 模式可用' }, 403);
            return;
          }
          if (agentToken && !agentTokenOk(key, agentToken)) {
            sendJson({ ok: false, error: 'agent token 无效' }, 403);
            return;
          }
          const kind = keyMatch[1];
          const id = Number(keyMatch[2]);
          if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, currentMode)) {
            sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
            return;
          }
          if (agentToken && !v2ToolEnabled('getImages')) {
            sendJson({ ok: false, error: '工具未启用：qq_get_message_images' }, 403);
            return;
          }
          if (!agentToken && currentMode === 'closed-agent' && !v2ToolEnabled('getImages')) {
            sendJson({ ok: false, error: '工具未启用：qq_get_message_images' }, 403);
            return;
          }
          const media = findMessageMedia(key, messageId);
          if (!media.length) {
            sendJson({ ok: true, messageId, media: [], images: [], note: '该消息没有可读取的图片/表情元数据' });
            return;
          }
          try {
            const images = await fetchMediaData(media);
            sendJson({ ok: true, messageId, media, images });
          } catch (error) {
            log(`图片查询失败 ${key} ${messageId}: ${error?.message ?? error}`);
            sendJson({ ok: false, error: `图片查询失败：${error?.message ?? error}` }, 500);
          }
          return;
        }

        // ── 超时提醒（L1，可永久静音）────────────────────────────────────────
        // 工具进程（B站 notify / 通知测试）超时后 POST 到这里，不再只能 toast 一句。
        if (req.method === 'POST' && url.pathname === '/api/notice/timeout') {
          if (req.headers['x-agent-token']) {
            sendJson({ ok: false, code: 'TIMEOUT_NOTICE_CONSOLE_ONLY', error: '超时提醒只允许控制台调用', hint: '由 B站 notify 进程携带 x-console-token 调用；AI 不应使用该接口' }, 403);
            return;
          }
          const body = await readBody();
          const rawCode = String(body.code ?? '').trim();
          if (!rawCode) {
            sendJson({ ok: false, code: 'TIMEOUT_CODE_REQUIRED', error: '超时提醒缺少 code', hint: '调用方必须带具体错误码（如 QQ_NOTIFY_TIMEOUT），否则不同来源会共用一个静音键' }, 400);
            return;
          }
          const code = rawCode.slice(0, 80);
          const message = redactKnownTokensOnly(String(body.message ?? '操作超时').trim()).slice(0, 300);
          const hint = redactKnownTokensOnly(String(body.hint ?? '').trim()).slice(0, 300);
          const source = String(body.source ?? '').trim().slice(0, 120);
          const mutes = readLimitMutes();
          if (mutes.muted?.[code] || readBiliTimeoutMutes().includes(code)) {
            sendJson({ ok: true, muted: true, code });
            return;
          }
          const key = `timeout:${code}:${source}`;
          const nowMs = Date.now();
          if (nowMs - Number(mutes.lastAt?.[key] || 0) < 60 * 60 * 1000) {
            sendJson({ ok: true, skipped: 'throttled', code });
            return;
          }
          mutes.lastAt = { ...(mutes.lastAt || {}), [key]: nowMs };
          atomicWriteJson(LIMIT_MUTE_FILE, mutes);
          try {
            gateEvents.record({
              level: 'L1',
              gate: 'timeout',
              kind: 'fault',
              event: code,
              action: 'failed',
              subject: { source },
              reason: { code, message },
              impact: '这次操作没有完成；如果反复出现，可能是桥接/QQ/DSH 或外部服务响应慢。',
              recommendation: hint || '打开错误报告查看；确认桥接/QQ 在线；仍失败时重启对应进程。',
              confidence: 'confirmed',
              dedupeKey: key,
              evidence: { source },
            });
          } catch {}
          sendJson({ ok: true, reported: true, code });
          return;
        }

        // ── 管理员私聊通知（B站日记推送 / QQ 推送通道）──────────────────────
        // 只允许控制台调用，只发给 ownerQQ，不接受任意收件人；AI（x-agent-token）不能拿它当群发通道。
        if (req.method === 'POST' && url.pathname === '/api/notify/owner') {
          if (req.headers['x-agent-token']) {
            sendJson({ ok: false, code: 'NOTIFY_CONSOLE_ONLY', error: '管理员通知只允许控制台调用', hint: '在设置页测试，或由 B站 推送进程携带控制台令牌调用' }, 403);
            return;
          }
          const body = await readBody();
          const owner = String(cfg.ownerQQ ?? '').trim();
          if (!owner) {
            sendJson({ ok: false, code: 'NOTIFY_OWNER_MISSING', error: '未配置管理员 QQ（ownerQQ）', hint: '先到设置页填写管理员 QQ，再重试' }, 400);
            return;
          }
          const message = redactKnownTokensOnly(String(body.message ?? '').trim());
          const title = String(body.title ?? '').trim().slice(0, 80);
          if (!message) {
            sendJson({ ok: false, code: 'NOTIFY_EMPTY', error: '通知正文为空', hint: '发送前检查日记摘要；空内容不推送' }, 400);
            return;
          }
          if (message.length > 4000) {
            sendJson({ ok: false, code: 'NOTIFY_TOO_LONG', error: `通知正文过长（${message.length} 字，上限 4000）`, hint: '只推摘要，不要推整篇日记' }, 400);
            return;
          }
          if (SENSITIVE_RE.test(message)) {
            sendJson({ ok: false, code: 'NOTIFY_SENSITIVE', error: '通知正文疑似含敏感信息，已阻止发送', hint: '检查日记里是否带路径/令牌；去掉后再推' }, 403);
            return;
          }
          const fullText = title && title !== '通知' ? `【${title}】\n${message}` : message;
          try {
            const sent = await withTimeout(bot.sendPrivateMessage(Number(owner), text(escapeCqText(fullText))), SEND_TIMEOUT_MS, 'QQ 管理员通知');
            log(`控制台：管理员通知已私聊 ${owner}`);
            sendJson({ ok: true, owner, messageId: sent?.message_id ?? null });
          } catch (error) {
            const detail = String(error?.message ?? error);
            log(`控制台：管理员通知发送失败：${detail}`);
            sendJson({
              ok: false,
              code: 'NOTIFY_SEND_FAILED',
              error: `QQ 推送失败：${detail}`,
              hint: '确认 SnowLuma/QQ 在线、管理员 QQ 未把机器人拉黑；QQ 桥接未运行时先启动桥接',
            }, 502);
          }
          return;
        }

        // [core-extraction:P7b-2] 本段路由搬进统合插件 coreecho-plus（plugins/coreecho-plus/lib/routes-send.js）。
        if (await handleSendRoutes({
          SENSITIVE_RE, agentTokenOk, appendActivity, cfg, getSocialV2State, log, modeAllowed, readBody,
          recordSentMessagesV2, repeatSendBlock, reportLimitEvent, req, resolveReplyTargetV2, saveSocialV2State, scheduleReplyCheckV2, sendJson,
          sendMessagesV2, sendRateLimitInfo, shouldBlockSilentReply, socialV2, unquoteJsonString, url, v2ToolEnabled,
          bridgeVars: { get currentMode() { return currentMode; }, set currentMode(v) { currentMode = v; } },
        })) return;
        // ── 清除上下文 / 清空工作区 ──────────────────────────────────────────
        if (req.method === 'POST' && url.pathname === '/api/session/reset') {
          const body = await readBody();
          const key = String(body.key ?? '');
          if (!key || !state.sessions[key]) { sendJson({ ok: false, error: '会话不存在' }, 404); return; }
          sessionEpoch++;
          const oldSessionId = state.sessions[key];
          delete state.sessions[key];
          modelAppliedSessions.delete(oldSessionId);
          modelAppliedKeys.delete(oldSessionId);
          // 权限元数据必须与映射一起删除，否则会永久残留在 sessions.json 里。
          delete state.sessionPolicies[key];
          reverse.delete(oldSessionId);
          collectors.delete(oldSessionId);
          sendToolSucceededSessions.delete(oldSessionId);
          pendingSendToolCalls.delete(oldSessionId);
          v2TurnStartAt.delete(oldSessionId);
          turnLeaseNoted.delete(oldSessionId);
          toolCallNames.delete(oldSessionId);
          const pe = pending.get(key);
          if (pe) {
            clearTimeout(pe.timer);
            cancelPendingEntry(pe).catch(() => {});
          }
          pending.delete(key);
          queued.delete(key);
          queuedHintAt.delete(key);
          sessionPromises.delete(key);
          drainPromptQueue(key, '会话已重置');
          social.recentMessages.delete(key);
          messageMediaStore.delete(key);
          social.pendingSummaries.delete(key);
          social.states.delete(key);
          social.silentContext.delete(key);
          social.silentTurns.delete(oldSessionId);
          social.exitingSessions.delete(oldSessionId);
          slangWindows.delete(key);
          slangExtractionCooldowns.delete(key);
          slangSubmitTimes.delete(key);
          cancelSocialTimers(key);
          clearSocialV2Timers(key);
          pendingWakeKeys.delete(key);
          wakeConfigUpdatedKeys.delete(key);
          markReadCalledKeys.delete(key);
          wakeConfigMissCount.delete(key);
          forgetAgentToken(key);
          socialV2.conversations.delete(key);
          seenForwardIds.delete(key);
          saveSocialV2State();
          saveState();
          // 归档只隐藏会话，不终止 DSH 侧排队的工作；先清队列并取消当前回合。
          try { await withTimeout(api.stopSessionWork(oldSessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); }
          catch (error) { log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；请在 DSH 检查旧任务`); }
          try { await withTimeout(api.workspace.archiveSession({ sessionId: oldSessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); } catch {}
          log(`控制台：已清除会话上下文 ${key}（旧会话 ${oldSessionId} 已停止并归档）`);
          sendJson({ ok: true, key, archived: oldSessionId });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api/workspace/reset') {
          sessionEpoch++;
          let archivedCount = 0;
          let stoppedCount = 0;
          try {
            // 新版 DSH 不再提供 workspace.list；改为扫描本桥接创建的会话目录并归档。
            // 只处理 cwd 位于 qq-bridge state/ 下的根会话；子代理会话由父会话管理，不能误归档。
            const list = unwrap(await withTimeout(api.sessions.list({}), DSH_CONTROL_TIMEOUT_MS, 'sessions.list'), 'session.list');
            const stateDir = path.resolve(STATE_DIR);
            const statePrefix = path.normalize(stateDir + path.sep);
            const normPath = (p) => path.normalize(String(p ?? '').replace(/\//g, path.sep));
            const isUnderState = (cwd) => process.platform === 'win32'
              ? cwd.toLowerCase().startsWith(statePrefix.toLowerCase())
              : cwd.startsWith(statePrefix);
            for (const item of list.items ?? []) {
              if (item.origin === 'subagent' || item.parentSessionId) continue;
              const cwd = normPath(item.cwd);
              if (isUnderState(cwd)) {
                // 归档只隐藏会话；必须先把 DSH 侧排队的工作清掉并取消当前回合。
                try { await withTimeout(api.stopSessionWork(item.sessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); stoppedCount += 1; }
                catch (error) { log(`⚠️ 停止旧会话失败 ${item.sessionId}：${error?.message ?? error}；请在 DSH 检查旧任务`); }
                try { await withTimeout(api.workspace.archiveSession({ sessionId: item.sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); archivedCount += 1; } catch {}
              }
            }
          } catch {}
          for (const entry of pending.values()) {
            clearTimeout(entry.timer);
            cancelPendingEntry(entry).catch(() => {});
          }
          pending.clear();
          queued.clear();
          queuedHintAt.clear();
          sessionPromises.clear();
          drainAllPromptQueues('工作区已清空');
          social.states.clear();
          social.recentMessages.clear();
          messageMediaStore.clear();
          seenForwardIds.clear();
          social.pendingSummaries.clear();
          social.silentContext.clear();
          social.silentTurns.clear();
          social.exitingSessions.clear();
          slangWindows.clear();
          slangExtractionCooldowns.clear();
          slangSubmitTimes.clear();
          cancelAllSocialTimers();
          clearAllSocialV2Timers();
          // 清空工作区 = 所有会话连同 token 一起作废，两张表整体清掉（比逐会话摘除更不容易漏）。
          socialV2.conversations.clear();
          CONVERSATION_TOKENS.clear();
          KNOWN_AGENT_TOKENS.clear();
          saveSocialV2State();
          state.sessions = {};
          state.sessionPolicies = {};
          reverse.clear();
          collectors.clear();
          sendToolSucceededSessions.clear();
          pendingSendToolCalls.clear();
          v2TurnStartAt.clear();
          toolCallNames.clear();
          saveState();
          try { fs.writeFileSync(ACTIVITY_LOG, ''); } catch {}
          log(`控制台：已清空 QQ 聊天工作区（停止 ${stoppedCount} 个、归档 ${archivedCount} 个会话，映射与活动日志已清空）`);
          sendJson({ ok: true, archivedCount, stoppedCount });
          return;
        }
        // ── 重启桥接（守护模式下 5 秒后自动拉起） ──────────────────────────────
        if (req.method === 'POST' && url.pathname === '/api/restart') {
          sendJson({ ok: true, message: '正在重启桥接（若由守护窗口启动，5 秒后自动恢复）…' });
          setTimeout(() => {
            log('控制台：重启桥接');
            // 退出前落盘：SIGINT/SIGTERM 的收尾路径会 saveState()/saveSocialV2State()，
            // 而重启这条路径以前直接 process.exit，500ms 窗口内改动的唤醒配置/计数器会丢。
            try { saveState(); } catch (error) { log('重启前保存会话映射失败:', error?.message ?? error); }
            try { saveSocialV2State(); } catch (error) { log('重启前保存二代会话状态失败:', error?.message ?? error); }
            releaseLock();
            process.exit(0);
          }, 500);
          return;
        }
        // ── 记忆卡容量告警：只私聊管理员本人，不发群、不接受任意收件人 ──────────
        if (req.method === 'POST' && url.pathname === '/api/memory-card/notify') {
          // [localpatch:readbody-object] readBody() 已经返回解析好的对象，再 JSON.parse 一次会炸成 "[object Object]"。
          const body = await readBody();
          if (!cfg.ownerQQ) { sendJson({ ok: false, error: '未配置管理员 QQ（ownerQQ）' }, 400); return; }
          const level = Math.max(1, Math.min(3, Number(body.level) || 1));
          const now = Date.now();
          if ((memoryCardNotifyAt.get(level) ?? 0) + 10 * 60 * 1000 > now) {
            sendJson({ ok: true, skipped: 'cooldown' });
            return;
          }
          const percent = Math.max(0, Math.min(999, Number(body.percent) || 0));
          const chars = Math.max(0, Math.min(10_000_000, Number(body.chars) || 0));
          const maxChars = Math.max(0, Math.min(10_000_000, Number(body.maxChars) || 0));
          const message = `【记忆卡】容量已到 ${percent}%（${chars}/${maxChars} 字）。该压缩了：打开 DSH → 设置 → CoreEcho → 记忆。`;
          try {
            await withTimeout(bot.sendPrivateMessage(Number(cfg.ownerQQ), text(escapeCqText(message))), SEND_TIMEOUT_MS, '记忆卡告警私聊');
            memoryCardNotifyAt.set(level, now);
            log(`已私聊管理员记忆卡容量告警（${percent}%）`);
            auditOwner('memory.alert', {
              actor: { id: String(cfg.ownerQQ), isOwner: true },
              rule: 'ownerQQ',
              decision: 'allow',
              ref: { level, percent },
            });
            sendJson({ ok: true });
          } catch (error) {
            sendJson({ ok: false, error: `发送失败：${error?.message ?? error}` }, 502);
          }
          return;
        }
        sendJson({ ok: false, error: 'not found' }, 404);
      } catch (error) {
        const status = Number(error?.statusCode) || 500;
        sendJson({ ok: false, error: error?.message ?? String(error) }, status);
      }
    });
    server.listen(port, '127.0.0.1', () => {
      log(`本地控制台已启动：http://127.0.0.1:${port}`);
      // ACL 收紧要跑 icacls，可能被系统策略拖到几十秒；必须等控制台端口先监听，
      // 否则 startBridge 的「等端口」会在硬化完成前超时，用户看到假失败。
      Promise.resolve().then(() => {
        try { hardenStateDirAcl(); } catch (error) { log(`state/ 权限收紧异常：${error?.message ?? error}`); }
      });
    });
    // 端口被占用说明已有实例在跑：以 exit 2 退出，守护脚本会识别为"已有实例"而不是无限重启
    server.on('error', (error) => {
      log(`控制台服务错误: ${error?.message ?? error}`);
      if (error?.code === 'EADDRINUSE') {
        console.error(`[bridge] 控制台端口 ${port} 已被占用（可能已有实例在运行），退出。`);
        process.exit(2);
      }
      process.exit(1);
    });
    return server;
  }

  // 会话代际：reset/清空工作区时递增，防止在途 ensureSession 把旧会话"复活"
  let sessionEpoch = 0;

  // 待应答的提问/审批：convKey -> pending
  const pending = new Map(); // key -> { kind, rpcId, sessionId, ... }

  // QQ 发送队列（顺序发送 + 间隔，避免触发频率限制）
  let sendChain = Promise.resolve();
  function redactKnownTokensOnly(text) {
    let s = String(text ?? '');
    for (const token of KNOWN_AGENT_TOKENS) {
      if (token && s.includes(token)) s = s.split(token).join('***');
    }
    try { s = s.replace(new RegExp(SECRET_TOKEN_RE.source, 'g'), '***'); } catch {}
    return s;
  }

  // 最近一次发送是否全部成功（按 key）。调用方据此决定要不要刷新「我发过言了」的时间戳 ——
  // 旧实现把发送失败吞成一行日志后**照常 resolve**，于是调用方以为发言成功，
  // 更新 lastAiReplyAt / 活跃调度，实际群里什么都没收到，而且只有一行滚动日志能看出问题。
  const lastSendFailed = new Map(); // key -> true（下一次成功即清除）
  // 鱼群保护的两张运行时表（提前初始化：sendToQQ 可能在后面的状态机建立前被调用）。
  const fishGroupNames = new Map(); // groupId -> group_name（'' = 查不到）
  const fishChatWindows = new Map(); // groupId -> [{sender,userId,time,isSelf,isOwner,fish}]

  function sendToQQ(key, msg) {
    // [localpatch:ask-api] 语音问答期间不发 QQ：这一轮的话直接在喇叭里说，别同时刷到聊天里
    if (askWaiters.has(key)) { log('语音问答进行中，跳过 QQ 发送：' + String(msg).slice(0, 40)); return { ok: true, suppressed: true }; }
    const assertSendAllowed = captureSendGuard(key);
    const safeMsg = redactKnownTokensOnly(msg);
    const [kind, id] = key.split(':');
    if (kind === 'group') recordFishWindow(key, '我', selfUserId, { isSelf: true });
    const parts = splitForQQ(safeMsg);
    lastSendFailed.delete(key);
    for (const part of parts) {
      sendChain = sendChain
        .then(async () => {
          assertSendAllowed();
          if (kind === 'private') await withTimeout(bot.sendPrivateMessage(Number(id), text(escapeCqText(part))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
          else await withTimeout(bot.sendGroupMessage(Number(id), text(escapeCqText(part))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
          noteSendSuccess(key);
          outbox.markSent(kind, id, part);
        })
        .catch((error) => {
          lastSendFailed.set(key, true);
          noteSendFailure(key, error);
          log(`QQ 发送失败 (${key}):`, error?.message ?? error);
          if (isConnectionSendError(error) && outbox.push(kind, id, part)) {
            log(`[outbox] 暂存待补发 1 条（${key}），累计 ${outbox.stats().count} 条`);
          }
        })
        .then(() => sleep(cfg.sendDelayMs));
    }
    return sendChain;
  }

  /** 上一批发往该会话的消息是否全部成功。 */
  function lastSendSucceeded(key) {
    return lastSendFailed.get(key) !== true;
  }

  // ── 真人式分条发送 ──────────────────────────────────────────────────────
  function singleLineForQQ(s) {
    return String(s ?? '')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  // 超长段落：先按次要标点拆，再按字符硬拆，保证不丢内容、不退回单条长消息。
  // URL 会被当作不可拆分的原子，避免把 https://... 这种整条网页地址拆断。
  function splitLongSegment(segment, max) {
    const s = String(segment ?? '').trim();
    if (!s) return [];
    const safeMax = Number.isFinite(max) && max >= 1 ? Math.floor(max) : 500;
    if (s.length <= safeMax) return [s];

    const urlRe = /https?:\/\/[^\s，。；、]+/g;
    const urls = [];
    const masked = s.replace(urlRe, (m) => {
      urls.push(m);
      return `\u0000URL${urls.length - 1}\u0000`;
    });

    const raw = masked.split(/([，、；：,;:])/);
    const tokens = [];
    for (let i = 0; i < raw.length; i += 2) {
      tokens.push(((raw[i] ?? '') + (raw[i + 1] ?? '')).trim());
    }
    const out = [];
    let cur = '';
    // ⚠️ 占位符 \u0000URL<n>\u0000 必须是**不可切开的最小单位**。
    // 早先的实现对超长 token 直接按 safeMax 硬切，会把占位符拦腰截断
    // （如 "\u0000UR" + "L0\u0000"），后面的还原正则 \u0000URL(\d+)\u0000 就匹配不上 →
    // **URL 整条丢失 + 裸 NUL + 字面量 "URL0" 被发进 QQ 消息**（实测 13 个偏移里 5 个损坏）。
    // 这里改成按占位符边界切分，宁可某段略超 max 也绝不切碎占位符。
    const PLACEHOLDER_ANY = /\u0000URL\d+\u0000/;
    const PLACEHOLDER_ALL = /\u0000URL\d+\u0000/g;
    /** 把 token 切成 {text, isPlaceholder} 序列（占位符整体一块，绝不拆） */
    const splitByPlaceholder = (tok) => {
      const parts = [];
      let last = 0;
      let m;
      PLACEHOLDER_ALL.lastIndex = 0;
      while ((m = PLACEHOLDER_ALL.exec(tok)) !== null) {
        if (m.index > last) parts.push({ text: tok.slice(last, m.index), isPlaceholder: false });
        parts.push({ text: m[0], isPlaceholder: true });
        last = m.index + m[0].length;
      }
      if (last < tok.length) parts.push({ text: tok.slice(last), isPlaceholder: false });
      return parts;
    };
    for (const tok of tokens) {
      if (!tok) continue;
      if (tok.length > safeMax) {
        if (cur) { out.push(cur); cur = ''; }
        for (const piece of splitByPlaceholder(tok)) {
          // 占位符整块输出；普通文本仍按 safeMax 切
          if (piece.isPlaceholder) { out.push(piece.text); continue; }
          for (let i = 0; i < piece.text.length;) {
            let end = Math.min(i + safeMax, piece.text.length);
            // 绝不在代理对（emoji、部分生僻字）中间下刀：硬切会产生「半个 emoji」，
            // 两个孤立代理各自成为一条 QQ 消息、永远无法再拼回，群友看到的就是乱码方块。
            // 退一格把整个字符让给下一段；若退成空串就不退（safeMax 极小时），
            // 宁可硬切也要保证循环一定前进。逻辑内联在此，函数保持自包含
            // —— test-voice.mjs 会把这个函数的源码单独 eval 出来测。
            if (end < piece.text.length && end - i > 1) {
              const last = piece.text.charCodeAt(end - 1);
              if (last >= 0xd800 && last <= 0xdbff) end -= 1;
            }
            out.push(piece.text.slice(i, end));
            i += end > i ? end - i : safeMax;
          }
        }
      } else if (cur.length + tok.length <= safeMax) {
        cur += tok;
      } else {
        out.push(cur);
        cur = tok;
      }
    }
    if (cur) out.push(cur);

    return out
      .map((chunk) => chunk.replace(/\u0000URL(\d+)\u0000/g, (_, i) => urls[Number(i)] ?? ''))
      .filter(Boolean);
  }

  // 判断字符是否属于“中文汉字”范围，用于识别空格分句意图。
  // 注意：这里只认汉字，不认中文标点/全角符号，避免“你好， 世界”这种 AI 排版空格被误拆。
  function isCjkChar(ch) {
    if (!ch) return false;
    const code = ch.codePointAt(0);
    return (
      (code >= 0x4E00 && code <= 0x9FFF) ||
      (code >= 0x3400 && code <= 0x4DBF) ||
      (code >= 0xF900 && code <= 0xFAFF)
    );
  }

  // 按“有意的空格”拆分：真人不会主动用空格，因此 AI 回复里的空格视为分条信号。
  // 空格两侧只要有一侧是中文/中文标点，就按分条处理（包括中英文/数字之间的空格）。
  // 注意：该逻辑只用于一代 reserved 的自动转发文本；二代 reserved2 不走这里，二代必须显式用数组分条。
  function splitByCjkSpaces(src) {
    const tokens = String(src ?? '').split(/\s+/).map((t) => t.trim()).filter(Boolean);
    if (tokens.length <= 1) return tokens;
    const groups = [];
    let cur = tokens[0];
    for (let i = 1; i < tokens.length; i++) {
      const prevLast = [...cur].pop() || '';
      const currFirst = [...tokens[i]][0] || '';
      // 空格两侧只要有一侧是汉字，就视为分条信号。
      if (isCjkChar(prevLast) || isCjkChar(currFirst)) {
        groups.push(cur);
        cur = tokens[i];
      } else {
        cur = cur + ' ' + tokens[i];
      }
    }
    if (cur) groups.push(cur);
    return groups;
  }

  // 新分句逻辑：分句权交给 AI。
  // AI 用空格表示“这里要分成下一条消息”，桥接按空格拆条；
  // 不想分条时用标点连接、不加空格即可。单条消息只做 maxReplyChars（默认 500 字）安全硬拆。
  function planSocialTimeline(text, socialCfg) {
    const src = String(text ?? '').replace(/\r\n/g, '\n').trim();
    const rawMaxChars = Number(socialCfg?.maxReplyChars ?? 500);
    const maxChars = Number.isFinite(rawMaxChars) && rawMaxChars >= 1 ? Math.floor(rawMaxChars) : 500;
    const enabled = socialCfg?.burstEnabled !== false;
    if (!src) return { main: [], followUp: null };

    // 关闭分条：整条作为一条消息发送，只做安全硬拆
    if (!enabled) {
      return { main: splitLongSegment(src, maxChars).map(singleLineForQQ), followUp: null };
    }

    // 按空格（含换行）拆成候选消息；每个候选再按 maxChars 安全硬拆
    const parts = splitByCjkSpaces(src);
    if (parts.length <= 1) {
      return { main: splitLongSegment(parts[0] || src, maxChars).map(singleLineForQQ), followUp: null };
    }

    const main = [];
    for (const part of parts) {
      main.push(...splitLongSegment(part, maxChars).map(singleLineForQQ));
    }
    return { main: main.filter(Boolean), followUp: null };
  }

  // 分条发送：与 sendToQQ 共用同一 sendChain，严格顺序；条间随机间隔，
  // 有概率使用长间隔（错落感）；最后一条后不再 sleep。
  function sendBurstToQQ(key, messages, socialCfgOrMin, maybeMax) {
    const assertSendAllowed = captureSendGuard(key);
    const [kind, id] = key.split(':');
    let min, max, longProb = 0, longMin = 0, longMax = 0;
    if (typeof socialCfgOrMin === 'object' && socialCfgOrMin !== null) {
      const cfg = socialCfgOrMin;
      min = Math.max(0, Number(cfg.burstIntervalMinMs) || 1000);
      max = Math.max(min, Number(cfg.burstIntervalMaxMs) || min);
      longProb = Math.min(1, Math.max(0, Number(cfg.longGapProbability) || 0));
      longMin = Math.max(0, Number(cfg.longGapMinMs) || 8000);
      longMax = Math.max(longMin, Number(cfg.longGapMaxMs) || longMin);
    } else {
      min = Math.max(0, Number(socialCfgOrMin) || 0);
      max = Math.max(min, Number(maybeMax) || min);
    }

    const sent = [];
    for (let i = 0; i < messages.length; i++) {
      const msg = redactKnownTokensOnly(messages[i]);
      const isLast = i === messages.length - 1;
      sendChain = sendChain
        .then(async () => {
          assertSendAllowed();
          if (kind === 'private') await withTimeout(bot.sendPrivateMessage(Number(id), text(escapeCqText(msg))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
          else await withTimeout(bot.sendGroupMessage(Number(id), text(escapeCqText(msg))), SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
          sent.push(msg);
        })
        .catch((error) => {
          log(`QQ 发送失败 (${key}):`, error?.message ?? error);
          // 与 sendToQQ 同样的失败记账。少了这一步，调用方 `lastSendSucceeded(key)`
          // 会把「一条都没发出去」当成「我已经说过话了」：刷新 lastActiveMessageAt /
          // lastAiReplyAt 并抑制后续接话，而群里什么都没收到 —— 静默丢回复。
          lastSendFailed.set(key, true);
        });
      if (!isLast) {
        const useLong = longProb > 0 && Math.random() < longProb;
        const delay = useLong ? randInt(longMin, longMax) : randInt(min, max);
        sendChain = sendChain.then(() => sleep(delay));
      }
    }
    return sendChain.then(() => sent);
  }


  function isConnectionSendError(error) {
    const message = String(error?.message ?? error ?? '');
    return /ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|fetch failed|socket hang up|network|WebSocket closed|closed before opening|timed? ?out|\b5\d\d\b|1006/i.test(message);
  }

  async function onebotSend(kind, id, message, replyToMessageId, atUserId = null, { fromOutbox = false } = {}) {
    const segments = [];
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      const rid = String(replyToMessageId).trim();
      if (!/^-?[1-9]\d*$/.test(rid)) throw new Error('replyToMessageId 必须是非零整数（消息 id 可能为负数）');
      segments.push({ type: 'reply', data: { id: rid } });
    }
    if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
      const at = String(atUserId).trim();
      // 只允许正整数 QQ 号，禁止 @all，避免被滥用成 @全体成员
      if (!/^\d+$/.test(at)) throw new Error('atUserId 必须是正整数 QQ 号，且不能为 all');
      segments.push({ type: 'at', data: { qq: at } });
    }
    const rawMessage = String(message ?? '');
    const hasKnownToken = [...KNOWN_AGENT_TOKENS].some((t) => t && rawMessage.includes(t));
    if (hasKnownToken) {
      log(`发送内容包含会话令牌，已阻止发送 (${kind}:${id})`);
      throw new Error('发送内容包含会话令牌，已阻止发送');
    }
    segments.push({ type: 'text', data: { text: escapeCqText(rawMessage) } });
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const sendKey = `${kind}:${id}`;
    let res;
    try {
      res = await fetch(`${httpUrl}/${action}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(15000)
      });
    } catch (error) {
      noteSendFailure(sendKey, error);
      if (!fromOutbox && isConnectionSendError(error)) {
        if (outbox.push(kind, id, rawMessage, { replyToMessageId, atUserId })) {
          log(`[outbox] 暂存待补发 1 条（${kind}:${id}），累计 ${outbox.stats().count} 条`);
        }
      }
      throw error;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
      const hint = res.status === 426 ? '（HTTP 426：snowluma.httpUrl 可能指向了 WebSocket 端口，请检查 config.json 的 snowluma.httpUrl 是否为 OneBot HTTP API 地址）' : '';
      const error = new Error(`OneBot ${action} 失败: ${body.wording || body.retcode || res.status}${hint}`);
      noteSendFailure(sendKey, error);
      if (!fromOutbox && isConnectionSendError(error)) {
        if (outbox.push(kind, id, rawMessage, { replyToMessageId, atUserId })) {
          log(`[outbox] 暂存待补发 1 条（${kind}:${id}），累计 ${outbox.stats().count} 条`);
        }
      }
      throw error;
    }
    noteSendSuccess(sendKey);
    outbox.markSent(kind, id, rawMessage);
    return body.data;
  }

  const outbox = createOutbox({
    file: path.join(STATE_DIR, 'outbox.json'),
    isConnectionError: isConnectionSendError,
    send: async (entry) => {
      await onebotSend(entry.kind, entry.id, entry.text, entry.replyToMessageId, entry.atUserId, { fromOutbox: true });
    },
    log,
  });
  // 启动冒烟：审计用。跑到这里说明模块 import 与 main 早期初始化都没炸
  // （2026-12-08 事故：整理 import 时吞掉 createOutbox，桥接一启动就 ReferenceError，
  // 而单测全是直接 import 子模块，没人真正启动过 bridge.js）。
  if (process.env.COREECHO_BRIDGE_BOOT_SMOKE === '1') {
    console.log('boot-smoke-ok');
    process.exit(0);
  }
  void outbox.flush('startup').catch((error) => log(`[outbox] 启动补发异常：${error?.message ?? error}`));

  // 直接发任意 OneBot 消息段（卡片/分享卡用）。文本发送仍走 sendToQQ，
  // 这样限速、审计和会话守卫不被绕过。
  async function onebotSendSegments(kind, id, segments) {
    if (!Array.isArray(segments) || !segments.length) throw new Error('消息段为空');
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const res = await fetch(`${httpUrl}/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
      },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(20000)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
      throw new Error(`OneBot ${action} 失败: ${body.wording || body.retcode || res.status}`);
    }
    return body.data;
  }

  // B站视频卡片：默认发 com.tencent.structmsg 新闻链接卡（普通分享卡，点开进 B站）。
  // 为什么不再默认走小程序：QQ 侧 B站小程序（appid 1109937557）已下架，点卡片提示
  // 「小程序已下架」，而 appid 写死在 SnowLuma 的 get_mini_app_ark 里，桥接改不了。
  // `share.cardMode = 'miniapp'` 仍可手动切回（确认小程序恢复后再说）。
  // 返回 true 表示至少有卡片发出去了，调用方就不用再让 AI 在正文里发链接。
  const sendBiliCard = createBiliCardSender({
    getShare: () => cfg.biliBridge?.share ?? {},
    fetchVideoInfo,
    // 仅 miniapp 模式会用到：调 SnowLuma 的小程序 ARK。
    requestMiniArk: async ({ title, desc, picUrl, jumpUrl }) => {
      const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
      const res = await fetch(`${httpUrl}/get_mini_app_ark`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
        },
        body: JSON.stringify({ type: 'bili', title, desc, picUrl, jumpUrl }),
        signal: AbortSignal.timeout(20000)
      });
      const body = await res.json().catch(() => ({}));
      const data = body?.data?.data;
      if (body?.status !== 'ok' || body?.retcode !== 0 || !data?.app || !data?.meta) {
        throw new Error(body?.wording || `get_mini_app_ark 返回异常（${body?.retcode ?? res.status}）`);
      }
      return data;
    },
    sendGroupSegments: (id, segments) => onebotSendSegments('group', id, segments),
    log,
  });

  // ── 图片/表情字节解析（供一代自动内联与二代按需工具） ────────────────────
  function mimeFromBuffer(buf) {
    if (!buf || buf.length < 12) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') return 'image/gif';
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
    return 'image/jpeg';
  }

  function mimeFromUrl(url, fallback = 'image/jpeg') {
    try {
      const pathname = new URL(String(url)).pathname.toLowerCase();
      if (pathname.endsWith('.png')) return 'image/png';
      if (pathname.endsWith('.webp')) return 'image/webp';
      if (pathname.endsWith('.gif')) return 'image/gif';
      if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg';
    } catch {}
    return fallback;
  }

  // 解析常见图片宽高（PNG/JPEG/GIF；WebP 暂不解析返回 null）。
  // 用于限制“图片炸弹”的解码像素量。
  function getImageDimensions(buf) {
    if (!buf || buf.length < 24) return null;
    try {
      if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
      }
      if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') {
        return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
      }
      if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        let offset = 2;
        while (offset + 9 < buf.length) {
          if (buf[offset] !== 0xff) { offset += 1; continue; }
          const marker = buf[offset + 1];
          if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
          const len = buf.readUInt16BE(offset + 2);
          if (len < 2) return null;
          // SOF0-SOF15（排除 DHT C4、DAC CC、DNL DC、DRI DD）
          if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
          }
          offset += 2 + len;
        }
      }
      // WebP：解析 VP8X / VP8L / VP8 三种容器，避免“图片炸弹”绕过像素上限。
      if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
        const fourcc = buf.toString('ascii', 12, 16);
        if (fourcc === 'VP8X' && buf.length >= 30) {
          const width = 1 + buf[24] + (buf[25] << 8) + (buf[26] << 16);
          const height = 1 + buf[27] + (buf[28] << 8) + (buf[29] << 16);
          return { width, height };
        }
        if (fourcc === 'VP8L' && buf.length >= 25) {
          const bits = [buf[21], buf[22], buf[23], buf[24]];
          const width = 1 + (((bits[1] & 0x3f) << 8) | bits[0]);
          const height = 1 + (((bits[3] & 0x0f) << 10) | (bits[2] << 2) | ((bits[1] & 0xc0) >> 6));
          return { width, height };
        }
        if (fourcc === 'VP8 ' && buf.length >= 30) {
          const width = buf.readUInt16LE(26) & 0x3fff;
          const height = buf.readUInt16LE(28) & 0x3fff;
          return { width, height };
        }
      }
    } catch {}
    return null;
  }

  function base64FromMaybe(value) {
    if (typeof value !== 'string') return null;
    const s = value.trim();
    if (!s) return null;
    if (s.startsWith('base64://')) return s.slice('base64://'.length).replace(/\s/g, '');
    if (s.startsWith('data:image/')) {
      const idx = s.indexOf(',');
      if (idx >= 0) return s.slice(idx + 1).replace(/\s/g, '');
    }
    // 纯 base64（允许少量空白）
    if (/^[A-Za-z0-9+/=\s]+$/.test(s)) return s.replace(/\s/g, '');
    return null;
  }

  // 媒体上限（config.json 可调，但必须收敛到安全区间）：
  //   maxBytes  —— 单条消息里图片/表情的总字节上限。8MB 能覆盖绝大多数动图表情；
  //                太大会让 base64 常驻内存（×1.33）并拖慢 DSH 上传。
  //   maxPixels —— 单张图解码像素上限（防图片炸弹），与 DSH 的 64MP 默认一致。
  //   maxCount  —— 单条消息最多处理几张（防止一次 @ 带 20 张图把模型上下文撑爆）。
  const maxMediaBytesLimit = (() => {
    const n = Number(cfg.socialV2?.media?.maxBytes);
    return Number.isFinite(n) && n > 0 ? Math.min(20 * 1024 * 1024, Math.max(256 * 1024, Math.round(n))) : 8 * 1024 * 1024;
  })();
  const MAX_MEDIA_COUNT = (() => {
    const n = Number(cfg.socialV2?.media?.maxCount);
    return Number.isFinite(n) && n > 0 ? Math.min(8, Math.max(1, Math.round(n))) : 5;
  })();
  const MAX_MEDIA_BYTES = maxMediaBytesLimit; // 单条消息图片总字节上限
  const MAX_MEDIA_PIXELS = (() => {
    const n = Number(cfg.socialV2?.media?.maxPixels);
    return Number.isFinite(n) && n > 0 ? Math.min(64_000_000, Math.max(1_000_000, Math.round(n))) : 64_000_000;
  })(); // 单张图片像素上限，防止“图片炸弹”解码拖垮 DSH
  const MAX_MEDIA_STORE_PER_KEY = 500; // 每个会话最多缓存多少条消息的媒体元数据，防止无限增长

  function isSafeLocalMediaPath(filePath) {
    try {
      const real = fs.realpathSync(String(filePath));
      const homeDir = cfg.snowluma?.homeDir ? String(cfg.snowluma.homeDir) : null;
      if (!homeDir) return false;
      const realHome = fs.realpathSync(homeDir);
      return real === realHome || real.startsWith(realHome + path.sep);
    } catch {
      return false;
    }
  }

  // OneBot 图片 file 字段只应接受简单缓存文件名；拒绝路径、URL、盘符、协议前缀等，
  // 防止把任意本地路径/内网 URL 交给网关 get_image 造成 SSRF/任意文件读取。
  function isProbablySafeImageFileRef(file) {
    const s = String(file ?? '').trim();
    if (!s || s.length > 512) return false;
    if (/[\u0000-\u001f\u007f]/.test(s)) return false;
    if (/[\\/]/.test(s)) return false;
    if (/^[a-zA-Z]:/.test(s)) return false;
    if (/^(file|https?|base64|data):/i.test(s)) return false;
    if (s.includes('..')) return false;
    return /^[\w.+=@-]+$/.test(s);
  }

  // QQ 表情包 CDN 的地址可以只靠 emoji_id 推出来（实测形态：
  // https://gxh.vip.qq.com/club/item/parcel/item/<id 前两位>/<id>/raw300.gif）。
  // 市场表情不在网关缓存里（get_image 返回 image not found in cache），url 又可能缺失，
  // 这条兜底能救回这一类；只接受纯十六进制 id，绝不把任意字符串拼进 URL。
  function emojiCdnCandidates(mediaOrId) {
    const media = mediaOrId && typeof mediaOrId === 'object' ? mediaOrId : { emojiId: mediaOrId };
    const id = String(
      media.emojiId
      || (typeof mediaOrId === 'string' ? mediaOrId : '')
      || emojiIdFromFileName(media.file)
      || ''
    ).trim();
    const uin = String(media.uin ?? '').trim();
    const resId = String(media.resId ?? '').trim();
    const urls = [];
    // 收藏/商城表情的公开 CDN：p.qpic.cn/qq_expression/<uin>/<resId>/0
    // 报告实测该路径对收藏表情可用；商城表情若缺 uin/resId，则跳过，不盲拼。
    if (/^\d{5,12}$/.test(uin) && id && /^[0-9a-f]{16,64}$/i.test(id)) {
      const safeRes = resId && /^[A-Za-z0-9_]+$/.test(resId)
        ? resId
        : `${uin}_0_0_0_${id}_0_0`;
      urls.push(`https://p.qpic.cn/qq_expression/${uin}/${safeRes}/0`);
    }
    if (/^[0-9a-f]{16,64}$/i.test(id)) {
      // 2026-10 实测 gxh.vip 已 404；保留为最后一跳，不再作为唯一兜底。
      urls.push(`https://gxh.vip.qq.com/club/item/parcel/item/${id.slice(0, 2)}/${id}/raw300.gif`);
    }
    return urls;
  }

  // 有些网关不带 emoji_id，但 file 名里就嵌着它（实测 "f9-<32 位 hex>.gif"）。
  function emojiIdFromFileName(file) {
    const match = /(?:^|[^0-9a-f])([0-9a-f]{32})\.(?:gif|png|jpe?g|webp)$/i.exec(String(file ?? '').trim());
    return match ? match[1] : '';
  }

  /** 校验一张图片字节：格式、大小（调用方已限）、像素上限；不通过返回 null。 */
  function acceptImageBuffer(buf, label = '图片') {
    if (!buf || !buf.length) return null;
    if (!looksLikeImageBuffer(buf)) {
      log(`${label}不是有效图片（PNG/JPEG/GIF/WebP），已跳过`);
      return null;
    }
    const dims = getImageDimensions(buf);
    if (dims && dims.width * dims.height > MAX_MEDIA_PIXELS) {
      log(`${label}像素超限，已跳过（${dims.width}x${dims.height}）`);
      return null;
    }
    return { buffer: buf, mimeType: mimeFromBuffer(buf) };
  }

  async function fetchOneBotImage(media) {
    // 表情包（市场/收藏表情）优先走 CDN：get_image 对市场表情必然失败
    // （SnowLuma 缓存里没有该文件），先试 URL 能省一次失败往返，也更可靠。
    const emojiId = String(media.emojiId || emojiIdFromFileName(media.file) || '');
    const isSticker = media.kind === 'sticker' || !!emojiId || String(media.subType || '') === '1';
    const preferUrlFirst = Boolean(emojiId); // [localpatch:gif-frames-v4] 只有市场表情（有 emojiId）才优先取 CDN；普通表情走 get_image 才拿得到原始 GIF // [localpatch:gif-frames-v2] 收藏表情优先取原始 URL
    const label = isSticker ? '表情' : '图片';
    // [localpatch:gif-debug] 临时诊断：确认图片有没有走到下载
    const failures = [];
    const urls = [];
    const pushUrl = (raw) => {
      const s = String(raw ?? '').trim();
      if (!/^https?:\/\//i.test(s) || urls.includes(s)) return;
      urls.push(s);
    };
    const candidates = emojiCdnCandidates(media);
    // p.qpic 是收藏表情实测可用的公开路径，先试它；rkey 常过期，gxh 已 404。
    for (const candidate of candidates.filter((u) => u.includes('p.qpic.cn'))) pushUrl(candidate);
    pushUrl(media.url);
    for (const candidate of candidates.filter((u) => !u.includes('p.qpic.cn'))) pushUrl(candidate);

    const tryUrls = async () => {
      for (const url of urls) {
        try {
          const fetched = await safeFetchBuffer(url, MAX_MEDIA_BYTES);
          const accepted = acceptImageBuffer(fetched.buffer, `${label} URL `);
          if (accepted) return { ...accepted, mimeType: accepted.mimeType || mimeFromUrl(url) };
          failures.push(`${url} 不是有效图片`);
        } catch (error) {
          failures.push(`${url}: ${error?.message ?? error}`);
        }
      }
      return null;
    };
    // 只有 file 是安全缓存文件名时才允许交给网关（防任意路径/内网 URL 注入）。
    const tryGetImage = async () => {
      if (!(media.kind === 'image' || media.kind === 'sticker')) return null;
      if (!media.file || !isProbablySafeImageFileRef(media.file)) return null;
      try {
        const info = await bot.getImage({ file: String(media.file) });
        const obj = info && typeof info === 'object' ? info : {};
        const base64 = base64FromMaybe(obj.data) || base64FromMaybe(obj.base64) || base64FromMaybe(obj.file);
        if (base64) {
          // 粗略估计 base64 解码后大小，超限直接拒绝，避免超大字符串撑爆内存
          if (base64.length * 3 / 4 <= MAX_MEDIA_BYTES) {
            const accepted = acceptImageBuffer(Buffer.from(base64, 'base64'), 'get_image 返回的图片');
            if (accepted) return accepted;
          } else {
            log(`get_image 返回的图片 base64 超限，已跳过（${Math.round(base64.length * 3 / 4 / 1024)}KB）`);
          }
        }
        if (obj.url) {
          try {
            const fetched = await safeFetchBuffer(String(obj.url), MAX_MEDIA_BYTES);
            const accepted = acceptImageBuffer(fetched.buffer, 'get_image URL 图片');
            if (accepted) return { ...accepted, mimeType: accepted.mimeType || mimeFromUrl(obj.url) };
          } catch (error) {
            failures.push(`get_image url: ${error?.message ?? error}`);
          }
        }
        if (typeof obj.file === 'string' && !obj.file.startsWith('base64://') && fs.existsSync(obj.file) && isSafeLocalMediaPath(obj.file)) {
          const stat = fs.statSync(obj.file);
          if (stat.size > MAX_MEDIA_BYTES) {
            log(`本地图片文件超限，已跳过（${Math.round(stat.size / 1024)}KB）`);
          } else {
            const accepted = acceptImageBuffer(fs.readFileSync(obj.file), '本地图片');
            if (accepted) return accepted;
          }
        }
      } catch (error) {
        failures.push(`get_image: ${error?.message ?? error}`);
      }
      return null;
    };

    const result = preferUrlFirst
      ? (await tryUrls()) ?? (await tryGetImage())
      : (await tryGetImage()) ?? (await tryUrls());
    if (result) {
      return result;
    }
    if (failures.length) {
      log(`[media] ${label}获取失败（${failures.length} 次尝试）：${failures.slice(0, 3).join(' | ')}`);
    }
    return null;
  }

  async function fetchFaceMedia(media) {
    const faceId = Number(media.faceId);
    // 系统小表情（face 段）：只有数字 id 才有对应实体；拿不到时至少保留 summary 文案。
    const fallbackText = media.summary ? `[表情:${media.summary}]` : `[表情#${media.faceId}]`;
    if (!Number.isInteger(faceId)) return { text: fallbackText };
    try {
      const face = await bot.fetchFaceEntity(faceId);
      if (face && typeof face === 'object') {
        const desc = face.q_des || (Array.isArray(face.emoji_name_alias) && face.emoji_name_alias[0]) || '';
        if (face.url) {
          try {
            const fetched = await safeFetchBuffer(String(face.url), MAX_MEDIA_BYTES);
            const accepted = acceptImageBuffer(fetched.buffer, '表情图片');
            if (accepted) return { ...accepted, mimeType: accepted.mimeType || mimeFromUrl(face.url), text: desc ? `[表情:${desc}]` : '' };
          } catch (error) {
            log(`表情图片抓取失败: ${error?.message ?? error}`);
          }
        }
        return { text: desc ? `[表情:${desc}]` : fallbackText };
      }
    } catch (error) {
      log(`fetchFaceEntity 失败: ${error?.message ?? error}`);
    }
    return { text: fallbackText };
  }

  function stickerMetaFor(media) {
    const id = String(media?.emojiId || media?.stickerId || '').trim();
    const entry = id && Array.isArray(stickerEntries)
      ? stickerEntries.find((item) => item && (String(item.id) === id || String(item.md5 || '') === String(media?.md5 || '')))
      : null;
    return sanitizeMediaSummary(
      media?.summary || media?.desc || media?.localNote || entry?.desc || entry?.localNote || entry?.content || '',
      60,
    );
  }

  /**
   * 取图失败/模型不支持图片时的文字兜底。
   * 只给已知标签，不能假装看过原图；summary 是对方可控文本，已 sanitize/限长。
   */
  function mediaFallbackText(media, noun = '图片', { textOnly = false } = {}) {
    const label = stickerMetaFor(media);
    if (label) {
      return textOnly
        ? `【${noun}：${label}】（当前模型不支持图片输入，仅知标签）`
        : `【${noun}：${label}】（原图没取到，仅知标签）`;
    }
    return textOnly
      ? `（${noun}：当前模型不支持图片输入，原图未展示）`
      : `（${noun}获取失败）`;
  }

  // [localpatch:gif-frames] 把 GIF 拆成「首帧 + 4 帧拼图」，让模型能看到动画里发生了什么。
  // 上游只吃静态图，所以别指望它"看动画"；这里只是把变化摊开成一张图。
  let gifFfmpegMemo = null;
  function findGifFfmpeg() {
    if (gifFfmpegMemo !== null) return gifFfmpegMemo;
    const dir = String(cfg.voicePacks?.dir || '').trim();
    const cands = [
      process.env.COREECHO_FFMPEG,
      dir ? path.join(dir, 'voice-local', 'tools', 'bin', 'ffmpeg.exe') : '',
      'D:/软件/数据文件/voice-local/tools/bin/ffmpeg.exe',
      'ffmpeg',
    ].filter(Boolean);
    for (const c of cands) {
      try {
        if (c !== 'ffmpeg' && !fs.existsSync(c)) continue;
        execFileSync(c, ['-version'], { stdio: 'ignore', timeout: 5000, windowsHide: true });
        gifFfmpegMemo = c;
        return c;
      } catch {}
    }
    gifFfmpegMemo = '';
    return '';
  }

  // [localpatch:gif-scene-diff] 与 video-probe.mjs 的 sceneTimes 同思路：
  // 先降采样成 64x36 原始像素、自己算相邻帧差异分（不依赖 ffmpeg 的 select/scene，构建间不稳），
  // 再按分数挑「画面变化最大」的几个时刻，最后把这几帧拼成一张图。
  function gifSceneTimes(ff, file, want) {
    try {
      const W = 64, H = 36, FPS = 10, MAXS = 30
      const r = spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-t', String(MAXS), '-i', file,
        '-vf', `fps=${FPS},scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        { maxBuffer: 128 * 1024 * 1024, timeout: 20000, windowsHide: true })
      if (r.error || !r.stdout || !r.stdout.length) return []
      const frameBytes = W * H * 3
      const buf = r.stdout
      const count = Math.floor(buf.length / frameBytes)
      if (count < 3) return []
      const diffs = []
      for (let k = 1; k < count; k += 1) {
        const a = buf.subarray((k - 1) * frameBytes, k * frameBytes)
        const b = buf.subarray(k * frameBytes, (k + 1) * frameBytes)
        let sum = 0
        for (let p = 0; p < frameBytes; p += 3) {
          sum += Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2])
        }
        diffs.push({ at: k / FPS, score: sum / (W * H * 3 * 255) })
      }
      if (!diffs.length) return []
      const top = Math.max(...diffs.map((d) => d.score))
      const floor = Math.max(0.01, top * 0.35)
      const gap = Math.max(0.15, (diffs[diffs.length - 1].at || 1) / (want * 2.5))
      const picked = []
      for (const d of [...diffs].sort((x, y) => y.score - x.score)) {
        if (d.score < floor) break
        if (picked.length >= want) break
        if (picked.every((p) => Math.abs(p - d.at) >= gap)) picked.push(d.at)
      }
      return picked.sort((x, y) => x - y)
    } catch {
      return []
    }
  }

  function gifGrabAt(ff, file, at, out) {
    try {
      execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, at)), '-i', file,
        '-frames:v', '1', '-vf', 'scale=630:-2', '-q:v', '3', '-y', out], { stdio: 'ignore', timeout: 15000, windowsHide: true })
      return fs.existsSync(out)
    } catch {
      return false
    }
  }

  function tileImages(ff, paths, out) {
    try {
      const args = ['-hide_banner', '-loglevel', 'error', '-y']
      for (const p of paths) args.push('-i', p)
      const n = paths.length
      if (n === 1) {
        args.push('-map', '0:v', '-frames:v', '1', '-q:v', '3', out)
      } else {
        const layouts = { 2: '0_0|w0_0', 3: '0_0|w0_0|0_h0', 4: '0_0|w0_0|0_h0|w0_h0' }
        const layout = layouts[n] || layouts[4]
        const ins = paths.map((_, k) => `[${k}:v]`).join('')
        args.push('-filter_complex', `${ins}xstack=inputs=${n}:layout=${layout}:fill=black`, '-frames:v', '1', '-q:v', '3', out)
      }
      execFileSync(ff, args, { stdio: 'ignore', timeout: 20000, windowsHide: true })
      return fs.existsSync(out)
    } catch {
      return false
    }
  }

  function gifFramesForModel(buf) {
    const ff = findGifFfmpeg();
    if (!ff || !buf || buf.length < 64) return null;
    let tmp = '';
    try {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-gif-'));
      const file = path.join(tmp, 'in.gif');
      fs.writeFileSync(file, buf);
      const probe = spawnSync(ff, ['-hide_banner', '-i', file, '-f', 'null', '-'], { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      const stats = String(probe?.stderr || '');
      const matches = [...stats.matchAll(/frame=\s*(\d+)/g)];
      const frames = matches.length ? Number(matches[matches.length - 1][1]) : 0;
      const firstPath = path.join(tmp, 'first.jpg');
      execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', 'scale=1024:-1', '-frames:v', '1', '-y', firstPath], { stdio: 'ignore', timeout: 15000, windowsHide: true });
      const first = fs.existsSync(firstPath) ? fs.readFileSync(firstPath) : null;
      let montage = null;
      let scenePicked = 0;
      if (first && frames >= 3) {
        const want = 4;
        const times = gifSceneTimes(ff, file, want);
        const grabs = [];
        for (let k = 0; k < times.length; k += 1) {
          const gp = path.join(tmp, 'f' + k + '.jpg');
          if (gifGrabAt(ff, file, times[k], gp)) grabs.push(gp);
        }
        if (grabs.length >= 2) {
          const mp = path.join(tmp, 'montage.jpg');
          if (tileImages(ff, grabs.slice(0, 4), mp)) {
            montage = fs.readFileSync(mp);
            scenePicked = Math.min(grabs.length, 4);
          }
        }
        if (!montage) {
          const step = Math.max(1, Math.floor(frames / 4));
          const filter = "select='not(mod(n," + step + "))',scale=630:-2,tile=2x2:margin=2:padding=2";
          const mp2 = path.join(tmp, "montage2.jpg");
          try {
            execFileSync(ff, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', filter, '-frames:v', '1', '-q:v', '3', '-y', mp2], { stdio: 'ignore', timeout: 15000, windowsHide: true });
            if (fs.existsSync(mp2)) montage = fs.readFileSync(mp2);
          } catch {}
        }
      }
    return first ? { first, montage, frames, scene: scenePicked } : null;
    } catch {
      return null;
    } finally {
      if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
    }
  }


// ── [localpatch:image-describe] 图片先过一遍视觉模型，转成一段文字再交给她 ──
// 起因：切换到第三方中转后，图片在 DSH → 上游那一段会变成空图（她说「压根没进来」）。
// 做法：桥接拿到图后自己调一次视觉接口，把画面写成两三句话塞进上下文；图本身照旧附上，能通就双保险。
const DESCRIBE_KEY_FILE = path.join(os.homedir(), '.dsh', '.credentials.yaml');
// [localpatch:describe-candidates] 看图用哪个模型：跟着 DSH 的供应商配置走（src/vision-providers.js）。
// 2026-12-03 的事故：这张常量表里写的是 a6api 的 dodo（它要的那个 key 名早已不在凭据文件里），而 DSH 的供应商早就换成
// api.ideastead.com + GPT_API_KEY 了。于是每张图都「三个供应商全失败」——不是上游坏了，是常量表
// 腐烂：dodo 那两家连 key 都取不到，循环第一行 if (!key) continue 就跳过去了，日志里连痕迹都没有。
// 现在改成从 ~/.dsh/profiles/<name>/cordis.patch.yml 的 providers 段现读：
//   对话当前选用的模型 → 同家其它声明了 image 的模型 → 其它家声明了 image 的模型。
// 顺序理由：她「用哪个模型说话」和「用哪个模型看图」最好是同一个，画风与判断才一致；
// 换家只当兜底（余额/超时），最后才走文字标签。
const DESCRIBE_PROFILE_DIR = findProfileDir({ dshHome: DSH_HOME });
let describeProvidersCache = { at: 0, providers: [] };
/** 对话里当前选用的模型；ensureChatModel 成功设置后更新，没设置过就退回 config.json。 */
let describePreferredSelection = null;
function describePreferred() {
  // 手动钉死（settings 里写 "provider/model"）：自动挑选选错时的逃生口
  const pinned = String(cfg.socialV2?.vision?.model ?? '').trim();
  if (pinned) {
    const [provider, model] = pinned.split('/');
    if (provider && model) return { provider, model };
  }
  return describePreferredSelection
    ?? { provider: String(cfg.dsh?.provider || ''), model: String(cfg.dsh?.model || '') };
}
function describeProviders() {
  const now = Date.now();
  // 供应商配置是人在 DSH 设置页改的，改完不该等重启：缓存 60s，够挡住每张图都读一遍文件。
  if (now - describeProvidersCache.at < 60000) return describeProvidersCache.providers;
  const providers = loadProviders(DESCRIBE_PROFILE_DIR || '');
  describeProvidersCache = { at: now, providers };
  return providers;
}
// [localpatch:describe-fallback] 配置一个 provider 都读不出来时的最后一道（旧常量只留一家，key 仍走同一份凭据文件）
const DESCRIBE_LEGACY_CANDIDATES = [
  { name: 'dashscope', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen3-vl-plus', keyVar: 'DASHSCOPE_API_KEY' },
];
let describePlanLoggedKey = '';
function describePlan() {
  const preferred = describePreferred();
  // [localpatch:degradation-log] 对话当前模型看不了图时记一笔降级——插件侧的安全总闸
  // 读的就是这份账本；不传回调的话账本永远空的，熔断看着「正常」其实没接线。
  const plan = planDescribeCandidates({ providers: describeProviders(), preferred, credentialValue, env: process.env, onDegradation: (info) => noteDegradation(info?.kind ?? 'vision-describe-skipped', info?.detail ?? '') });
  if (plan.candidates.length) {
    const key = preferred.provider + '/' + preferred.model + '|' + plan.candidates.map((c) => c.name).join(',');
    if (key !== describePlanLoggedKey) {
      describePlanLoggedKey = key;
      log('[media] 看图候选（对话模型 ' + (preferred.provider || '?') + '/' + (preferred.model || '?') + '）：' + plan.candidates.map((c) => c.name).join(' → '));
    }
    return plan.candidates;
  }
  const legacy = DESCRIBE_LEGACY_CANDIDATES
    .map((c) => ({ ...c, key: credentialValue(c.keyVar) }))
    .filter((c) => c.key);
  if (legacy.length && describePlanLoggedKey !== 'legacy') {
    describePlanLoggedKey = 'legacy';
    log('[media] 供应商配置里没有能吃图的模型，退回旧常量：' + legacy.map((c) => c.name).join(' → ')
      + '（跳过 ' + plan.skipped.length + ' 项：' + plan.skipped.slice(0, 4).map((s) => s.name + '=' + s.reason).join(',') + '）');
  }
  return legacy;
}
// [localpatch:vision-guard] 余额为 0 / 鉴权被拒的供应商进冷却（默认 30 分钟），别每张图都再叫一遍
const describeProviderCooldown = createProviderCooldown();
function credentialValue(name) {
  try {
    const text = fs.readFileSync(DESCRIBE_KEY_FILE, "utf8");
    const line = text.split(/\r?\n/).find((l) => l.includes(name));
    if (!line) return "";
    return line.replace(new RegExp("^.*" + name + "\\s*:\\s*"), "").trim().replace(/^["']|["']$/g, "");
  } catch {
    return "";
  }
}
async function describeImageForModel(buffer, mimeType) {
  try {
    if (String(cfg.socialV2?.vision?.describeImages ?? "auto") === "off") return "";
    if (!buffer || !buffer.length) return "";
    // [localpatch:vision-guard] 图本身不合格就别送：上游会 400 拒收，换哪家都一样，
    // 只是白等三轮超时。尺寸读不出来时不拦（宁可让上游自己拒）。
    const dims = parseImageDimensions(buffer);
    const sendable = checkImageSendable(dims);
    if (!sendable.ok) {
      log("[media] 看图跳过：图片尺寸不合格(" + sendable.reason + " " + sendable.detail + ")");
      return "";
    }
    const b64 = buffer.toString("base64");
    const describeCandidates = describePlan();
    if (!describeCandidates.length) {
      log("[media] 看图跳过：没有可用的视觉模型（供应商配置与旧常量都没给出 key）");
      return "";
    }
    for (const cand of describeCandidates) {
      const key = cand.key;
      if (!key) continue;
      if (describeProviderCooldown.isCooling(cand.name)) {
        log("[media] 看图跳过(" + cand.name + ")：供应商冷却中（剩余 " + Math.ceil(describeProviderCooldown.remainingMs(cand.name) / 60000) + " 分钟）");
        continue;
      }
      try {
        const res = await fetch(cand.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + key, ...(cand.headers || {}) },
          body: JSON.stringify({
            model: cand.model,
            max_tokens: 1600,
            messages: [{ role: "user", content: [
              { type: "text", text: "用一两句中文描述这张图里能看到什么：人物/物体、画面文字原文、明显动作或表情。只描述看到的，不评价、不猜测。图里没有文字就不要编。" },
              { type: "image_url", image_url: { url: "data:" + (mimeType || "image/jpeg") + ";base64," + b64 } },
            ] }],
          }),
          signal: AbortSignal.timeout(cand.timeoutMs || 30000),
        });
        if (!res.ok) {
          // [localpatch:vision-guard] 失败要把上游原话带回来：以前只记状态码，
          // 400/403 到底是图不合格还是账号没钱（INSUFFICIENT_BALANCE）永远看不出来。
          let detail = "";
          try { detail = String(await res.text()).replace(/\s+/g, " ").slice(0, 200); } catch {}
          log("[media] 看图失败(" + cand.name + ") HTTP " + res.status + (detail ? "：" + detail : ""));
          // 鉴权/余额类（重试也没用）冷却这家；5xx/429 之类留着重试
          if (res.status === 401 || res.status === 402 || res.status === 403) {
            describeProviderCooldown.mark(cand.name);
          }
          continue;
        }
        const data = await res.json();
        const choice = data?.choices?.[0];
        const text = String(choice?.message?.content || "").trim();
        if (!text) {
          // [localpatch:describe-candidates] 空 content 要能区分「模型只会思考」和「被截断」：
          // finish=length + 有 reasoning_content = 思考把 token 吃完了（换更大的 max_tokens 或换模型）。
          const finish = String(choice?.finish_reason || "");
          const reasoningLen = String(choice?.message?.reasoning_content || "").length;
          log("[media] 看图返回空(" + cand.name + (finish ? "，finish=" + finish : "") + (reasoningLen ? "，reasoning " + reasoningLen + " 字" : "") + ")");
          continue;
        }
        log("[media] 已转成文字(" + cand.name + "，" + text.length + " 字)");
        return text.slice(0, 600);
      } catch (e) {
        log("[media] 看图异常(" + cand.name + ")：" + (e && e.message ? e.message : e));
      }
    }
    return "";
  } catch (e) {
    log("[media] 看图异常：" + (e && e.message ? e.message : e));
    return "";
  }
}
  // [localpatch:image-describe-text] 主模型不吃图时，也尽量把画面写成文字塞进上下文
  async function describeMediaToText(media) {
    const kind = media?.kind === 'face' ? 'face' : media?.kind === 'sticker' ? 'sticker' : 'image';
    let stage = 'fetch';
    try {
      const img = kind === 'face' ? await fetchFaceMedia(media) : await fetchOneBotImage(media);
      if (!img?.buffer?.byteLength) {
        log(`[media] kind=${kind} stage=fetch result=empty`);
        return '';
      }
      stage = 'vision';
      const text = await describeImageForModel(img.buffer, img.mimeType);
      if (!text) log(`[media] kind=${kind} stage=vision result=no-description`);
      return text || '';
    } catch {
      log(`[media] kind=${kind} stage=${stage} result=exception`);
      return "";
    }
  }
  async function resolveMediaList(mediaList) {
    // [localpatch:media-log] 每次取图前留一行：来了几张、判定支不支持看图
    try { log('[media] 收到 ' + (Array.isArray(mediaList) ? mediaList.length : 0) + ' 个媒体项，支持看图=' + String(imageInputSupport)); } catch {}

    const parts = [];
    let index = 0;
    let totalBytes = 0;
    for (const media of Array.isArray(mediaList) ? mediaList : []) {
      index += 1;
      if (index > MAX_MEDIA_COUNT) {
        parts.push({ type: 'text', text: `[图片/表情 ${index}（超过单条上限 ${MAX_MEDIA_COUNT}，已跳过）]` });
        continue;
      }
      if (!media || typeof media !== 'object') continue;
      if (imageInputSupport === false) {
        const kind = media.kind === 'face' ? 'face' : (media.kind === 'sticker' ? 'sticker' : 'image');
        const noun = kind === 'image' ? '图片' : '表情';
        const text = mediaFallbackText(media, noun, { textOnly: true });
        let enriched = text;
        try {
          const desc = await describeMediaToText(media);
          if (desc) enriched = text + "（这张图我看到了：" + desc + "）";
        } catch {}
        if (typeof parts === 'undefined') {
          out.push({
            index,
            kind,
            ...(media.file ? { file: String(media.file) } : {}),
            ...(media.url ? { url: String(media.url) } : {}),
            ...(media.faceId ? { faceId: String(media.faceId) } : {}),
            ...(media.emojiId ? { emojiId: String(media.emojiId) } : {}),
            ...(media.summary ? { summary: String(media.summary) } : {}),
            ...(media.subType ? { subType: String(media.subType) } : {}),
            imageOmitted: true,
            text: enriched,
          });
        } else {
          parts.push({ type: 'text', text: enriched });
        }
        continue;
      }
      if (media.kind === 'face') {
        const face = await fetchFaceMedia(media);
        if (face.buffer) {
          if (totalBytes + face.buffer.length > MAX_MEDIA_BYTES) {
            parts.push({ type: 'text', text: `[表情${index}（图片总大小超限，已跳过）]` });
            continue;
          }
          totalBytes += face.buffer.length;
          if (face.text) parts.push({ type: 'text', text: face.text });
          parts.push({ type: 'image', mediaType: face.mimeType || 'image/png', data: face.buffer.toString('base64'), name: `face-${media.faceId}.${(face.mimeType || 'png').split('/')[1]}` });
        } else {
          parts.push({ type: 'text', text: face.text || `[表情#${media.faceId}]` });
        }
      } else {
        const img = await fetchOneBotImage(media);
        const sticker = media.kind === 'sticker';
        const summary = sticker && media.summary ? `:${String(media.summary).slice(0, 20)}` : '';
        const label = sticker ? (summary ? `[表情${summary}]` : `[表情${index}]`) : `[图片${index}]`;
        if (img?.buffer) {
          // [localpatch:gif-frames] 动图：换成「首帧 + 4 帧拼图」两张静态图
          const isGifBytes = Boolean(img.buffer) && /^GIF8[79]a$/.test(img.buffer.subarray(0, 6).toString('ascii'));
          if (isGifBytes) {
            const gf = gifFramesForModel(img.buffer);
            const gifBuf = gf?.montage || gf?.first;
            if (gifBuf) {
              if (totalBytes + gifBuf.length > MAX_MEDIA_BYTES) {
                parts.push({ type: 'text', text: `${label}（动图，图片总大小超限，已跳过）` });
                continue;
              }
              totalBytes += gifBuf.length;
              // [localpatch:media-trace] 取图落点打点
              try { log('[media] 取图 #' + index + ' ' + kind + ' ' + Math.round(gifBuf.length / 1024) + 'KB'); } catch {}
              parts.push({ type: 'text', text: `${label}（动图，共 ${gf.frames || '若干'} 帧；四格按从左到右、从上到下看）` });
              let gifDescParts = ''; try { gifDescParts = await describeImageForModel(gifBuf, 'image/jpeg'); } catch {}
              if (gifDescParts) parts.push({ type: 'text', text: '（这张图我看到了：' + gifDescParts + '）' });
              parts.push({ type: 'image', mediaType: 'image/jpeg', data: gifBuf.toString('base64'), name: 'qq-gif-' + index + '.jpg' });
              log(`[media] 动图已拆帧（parts）：${gf.frames || '?'} 帧${gf.scene ? '（差分选帧 ' + gf.scene + ' 帧）' : '（均匀切）'} → ${Math.round(gifBuf.length / 1024)}KB`);
              continue;
            }
          }
          if (isGifBytes) log('[media] 拿到的是 GIF，但拆帧失败，按原图发送');
          if (totalBytes + img.buffer.length > MAX_MEDIA_BYTES) {
            parts.push({ type: 'text', text: `${label}（图片总大小超限，已跳过）` });
            continue;
          }
          totalBytes += img.buffer.length;
          // [localpatch:media-trace] 取图落点打点
          try { log('[media] 取图 #' + index + ' ' + kind + ' ' + Math.round(img.buffer.length / 1024) + 'KB'); } catch {}
          parts.push({ type: 'text', text: label });
          // [localpatch:image-describe] 先让视觉模型把画面写成文字，再附图（双保险）
        try {
          const desc = await describeImageForModel(img.buffer, img.mimeType);
          if (desc) parts.push({ type: "text", text: "（这张图我看到了：" + desc + "）" });
        } catch {}
        parts.push({ type: 'image', mediaType: img.mimeType || 'image/jpeg', data: img.buffer.toString('base64'), name: `qq-${sticker ? 'sticker' : 'image'}-${index}.${(img.mimeType || 'image/jpeg').split('/')[1]}` });
        } else {
          parts.push({ type: 'text', text: mediaFallbackText(media, noun) });
        }
      }
    }
    return parts;
  }

  async function fetchMediaData(mediaList) {
    try { log('[media] fetchMediaData 收到 ' + (Array.isArray(mediaList) ? mediaList.length : 0) + ' 项，支持看图=' + String(imageInputSupport)); } catch {}
    const out = [];
    let index = 0;
    let totalBytes = 0;
    for (const media of Array.isArray(mediaList) ? mediaList : []) {
      index += 1;
      if (index > MAX_MEDIA_COUNT) {
        out.push({ index, kind: media?.kind === 'face' ? 'face' : (media?.kind === 'sticker' ? 'sticker' : 'image'), text: `（超过单条上限 ${MAX_MEDIA_COUNT}，已跳过）` });
        continue;
      }
      if (!media || typeof media !== 'object') continue;
      if (imageInputSupport === false) {
        const kind = media.kind === 'face' ? 'face' : (media.kind === 'sticker' ? 'sticker' : 'image');
        const noun = kind === 'image' ? '图片' : '表情';
        const text = mediaFallbackText(media, noun, { textOnly: true });
        let enriched = text;
        try {
          const desc = await describeMediaToText(media);
          if (desc) enriched = text + "（这张图我看到了：" + desc + "）";
        } catch {}
        if (typeof parts === 'undefined') {
          out.push({
            index,
            kind,
            ...(media.file ? { file: String(media.file) } : {}),
            ...(media.url ? { url: String(media.url) } : {}),
            ...(media.faceId ? { faceId: String(media.faceId) } : {}),
            ...(media.emojiId ? { emojiId: String(media.emojiId) } : {}),
            ...(media.summary ? { summary: String(media.summary) } : {}),
            ...(media.subType ? { subType: String(media.subType) } : {}),
            imageOmitted: true,
            text: enriched,
          });
        } else {
          parts.push({ type: 'text', text: enriched });
        }
        continue;
      }
      if (media.kind === 'face') {
        const face = await fetchFaceMedia(media);
        if (face.buffer) {
          if (totalBytes + face.buffer.length > MAX_MEDIA_BYTES) {
            out.push({ index, kind: 'face', faceId: media.faceId ? String(media.faceId) : undefined, text: '（图片总大小超限，已跳过）' });
            continue;
          }
          totalBytes += face.buffer.length;
          out.push({
            index,
            kind: 'face',
            faceId: media.faceId ? String(media.faceId) : undefined,
            mimeType: face.mimeType || 'image/png',
            data: face.buffer.toString('base64'),
            text: face.text || ''
          });
        } else {
          out.push({ index, kind: 'face', faceId: media.faceId ? String(media.faceId) : undefined, text: face.text || `[表情#${media.faceId}]` });
        }
      } else {
        const img = await fetchOneBotImage(media);
        const kind = media.kind === 'sticker' ? 'sticker' : 'image';
        const noun = kind === 'sticker' ? '表情' : '图片';
        const base = {
          index,
          kind,
          ...(media.file ? { file: String(media.file) } : {}),
          ...(media.url ? { url: String(media.url) } : {}),
          ...(media.emojiId ? { emojiId: String(media.emojiId) } : {}),
          ...(media.summary ? { summary: String(media.summary) } : {}),
          ...(media.subType ? { subType: String(media.subType) } : {})
        };
        if (img?.buffer) {
          const isGifBytes = /^GIF8[79]a$/.test(img.buffer.subarray(0, 6).toString('ascii')); // [localpatch:gif-frames]
          if (isGifBytes) {
            const gf = gifFramesForModel(img.buffer);
            const gifBuf = gf?.montage || gf?.first;
            if (gifBuf) {
              if (totalBytes + gifBuf.length > MAX_MEDIA_BYTES) {
                out.push({ ...base, text: `（动图，图片总大小超限，已跳过）` });
                continue;
              }
              totalBytes += gifBuf.length;
              // [localpatch:media-trace] 取图落点打点
              try { log('[media] 取图 #' + index + ' ' + kind + ' ' + Math.round(gifBuf.length / 1024) + 'KB'); } catch {}
              let gifDesc = ''; try { gifDesc = await describeImageForModel(gifBuf, 'image/jpeg'); } catch {}
              if (gifDesc) log('[media] 已转成文字(动图)：' + gifDesc.length + ' 字');
              out.push({ ...base, mimeType: 'image/jpeg', data: gifBuf.toString('base64'), text: `（动图，共 ${gf.frames || '若干'} 帧；四格按从左到右、从上到下看）` + (gifDesc ? '（这张图我看到了：' + gifDesc + '）' : '') });
              log(`[media] 动图已拆帧（media）：${gf.frames || '?'} 帧${gf.scene ? '（差分选帧 ' + gf.scene + ' 帧）' : '（均匀切）'} → ${Math.round(gifBuf.length / 1024)}KB`);
              continue;
            }
            log('[media] 拿到的是 GIF，但拆帧失败，按原图发送');
          }
          if (totalBytes + img.buffer.length > MAX_MEDIA_BYTES) {
            out.push({ ...base, text: `（${noun}总大小超限，已跳过）` });
            continue;
          }
          totalBytes += img.buffer.length;
          // [localpatch:media-trace] 取图落点打点
          try { log('[media] 取图 #' + index + ' ' + kind + ' ' + Math.round(img.buffer.length / 1024) + 'KB'); } catch {}
          let stillDesc = ''; try { stillDesc = await describeImageForModel(img.buffer, img.mimeType); } catch {}
          if (stillDesc) log('[media] 已转成文字(图片)：' + stillDesc.length + ' 字');
          out.push({
            ...base,
            mimeType: img.mimeType || 'image/jpeg',
            data: img.buffer.toString('base64'),
            text: stillDesc ? '（这张图我看到了：' + stillDesc + '）' : ''
          });
        } else {
          out.push({ ...base, text: mediaFallbackText(media, noun) });
        }
      }
    }
    return out;
  }

  function mediaHintFor(key, messageRef, mediaList) {
    if (!Array.isArray(mediaList) || mediaList.length === 0 || !messageRef) return '';
    if (currentMode === 'reserved2') {
      return `\n【图片/表情】本条消息包含 ${mediaList.length} 个图片/表情（消息ID=${messageRef}）。如需要查看/识别，请调用 mcp__snowluma__qq_get_message_images，参数 key="${key}", messageId="${messageRef}"。`;
    }
    return `\n【图片/表情】本条消息包含 ${mediaList.length} 个图片/表情（消息ID=${messageRef}）。`;
  }

  function findMessageMedia(key, ref) {
    const refStr = String(ref ?? '').trim();
    if (!refStr) return [];
    // 二代：消息对象上直接带 media（仅在确实存在二代会话状态时读取，避免为 gen1 创建影子状态）
    if (currentMode === 'reserved2' || socialV2.conversations.has(key)) {
      try {
        const st = getSocialV2State(key);
        if (st) {
          // Unread can outlive the recent window. Compact model views retain
          // handles instead of transport URLs, so both buffers must resolve.
          for (const messages of [st.recentMessages, st.unread]) {
            const found = (Array.isArray(messages) ? messages : []).find((m) => m && (String(m.messageId || '') === refStr || String(m.seq || '') === refStr));
            if (found && Array.isArray(found.media) && found.media.length) return found.media;
          }
        }
      } catch {}
    }
    // 一代/普通模式：messageMediaStore
    const byRef = messageMediaStore.get(key);
    if (byRef) {
      const hit = byRef.get(refStr);
      if (Array.isArray(hit)) return hit;
      // 兼容按 seq 查找（messageMediaStore 只存 messageId 时，尝试遍历所有值）
      for (const [storedRef, media] of byRef) {
        if (String(storedRef) === refStr && Array.isArray(media)) return media;
      }
    }
    return [];
  }

  function clampGapV2(ms, sendCfg) {
    const min = Math.max(100, Number(sendCfg.burstIntervalMinMs) || 300);
    const max = Math.max(min, Number(sendCfg.maxGapMs) || 10000);
    return Math.max(min, Math.min(max, Math.round(Number(ms) || min)));
  }

  function computeGapsV2(messages, gapMode, gapMs, gaps, sendCfg) {
    const delays = [];
    if (!messages || messages.length <= 1) return delays;
    const mode = gapMode === 'fixed' || gapMode === 'byLength' ? gapMode : 'auto';
    if (mode === 'fixed') {
      if (Array.isArray(gaps) && gaps.length >= messages.length - 1) {
        for (let i = 0; i < messages.length - 1; i++) delays.push(clampGapV2(gaps[i], sendCfg));
      } else {
        const g = clampGapV2(Number(gapMs) || Number(sendCfg.burstIntervalMinMs) || 1000, sendCfg);
        for (let i = 0; i < messages.length - 1; i++) delays.push(g);
      }
    } else if (mode === 'byLength') {
      const base = Number(sendCfg.gapBaseMs) || 800;
      const perChar = Number(sendCfg.gapPerCharMs) || 20;
      for (let i = 0; i < messages.length - 1; i++) {
        const chars = Math.max(1, String(messages[i] || '').length);
        delays.push(clampGapV2(base + chars * perChar, sendCfg));
      }
    } else {
      const longProb = Math.min(1, Math.max(0, Number(sendCfg.longGapProbability) || 0));
      for (let i = 0; i < messages.length - 1; i++) {
        const useLong = longProb > 0 && Math.random() < longProb;
        const min = useLong ? (Number(sendCfg.longGapMinMs) || 5000) : (Number(sendCfg.burstIntervalMinMs) || 1000);
        const max = useLong ? (Number(sendCfg.longGapMaxMs) || 10000) : (Number(sendCfg.burstIntervalMaxMs) || 3000);
        delays.push(clampGapV2(randInt(Math.max(100, min), Math.max(100, max)), sendCfg));
      }
    }
    return delays;
  }

  function sendMessagesV2(key, messages, delays, replyToMessageId, atUserId = null) {
    const assertSendAllowed = captureSendGuard(key);
    const [kind, id] = key.split(':');
    const sent = [];
    const failed = [];
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      const useReply = i === 0 ? replyToMessageId : null;
      const useAt = i === 0 ? atUserId : null;
      sendChain = sendChain
        .then(async () => {
          assertSendAllowed();
          await onebotSend(kind, id, msg, useReply, useAt);
          sent.push(msg);
        })
        .catch((error) => {
          log(`QQ 发送失败 (${key}):`, error?.message ?? error);
          failed.push(error);
        });
      if (i < delays.length) {
        const d = delays[i];
        sendChain = sendChain.then(() => sleep(d));
      }
    }
    return sendChain.then(() => {
      if (failed.length > 0) {
        const err = new Error(`QQ 发送失败 ${failed.length}/${messages.length} 条：${failed[0]?.message ?? '未知错误'}`);
        err.sent = sent.slice();
        throw err;
      }
      if (sent.length) recordSelfMemoryEvent(key, sent.join('\n'));
      return sent;
    });
  }

  // 审计范围：closed-agent 仅对 owner 私聊跳过；其余模式/会话一律审计
  function shouldAuditKey(key) {
    if (currentMode === 'closed-agent') {
      return !(key === `private:${String(cfg.ownerQQ ?? '')}`);
    }
    return true;
  }

  // 入队校验无法约束排队等待期间的权限变化，每条消息临近实际发送时再次校验。
  function captureSendGuard(key) {
    const policy = sessionPolicy(key);
    const sessionId = state.sessions[key];
    const reviewAtStart = isReviewRoundActiveV2(socialV2.conversations.get(canonicalV2Key(key)));
    return () => {
      // [localpatch:review-round] 整理轮对 QQ 完全不可见：轮内（以及轮内排队的发送）一律拒发。
      if (reviewAtStart || isReviewRoundActiveV2(socialV2.conversations.get(canonicalV2Key(key)))) {
        throw new Error('发送已取消：整理轮对 QQ 不可见');
      }
      if (!isSessionAllowedInCurrentMode(key) || policy !== sessionPolicy(key)
          || (sessionId && state.sessions[key] !== sessionId)) {
        throw new Error('发送已取消：会话、模式或白名单已变化');
      }
    };
  }

  // 静默模式：除 owner 私聊外，不发送任何在途 AI 回复。
  function shouldBlockSilentReply(key) {
    const roleState = readRoleState();
    return roleState.mode === 'silent' && key !== `private:${String(cfg.ownerQQ ?? '')}`;
  }

  // 统一出站消息：先完整文本审计，再发送。返回是否真的发出。
  async function auditAndSend(key, text) {
    const hasKnownToken = [...KNOWN_AGENT_TOKENS].some((t) => t && String(text ?? '').includes(t));
    if (shouldAuditKey(key) && (SENSITIVE_RE.test(text) || hasKnownToken)) {
      log(`⚠️ 回复被安全策略拦截 (${key})，疑似包含敏感信息${hasKnownToken ? '（含会话令牌）' : ''}`);
      appendActivity(`${key} agent 回复被拦截（疑似敏感信息${hasKnownToken ? '/会话令牌' : ''}）`);
      if (cfg.security?.interceptNotify !== false) {
        await sendToQQ(key, '⚠️ 本条回复因疑似包含敏感信息（路径/凭据/会话令牌）被安全策略拦截，已记录并通知管理员。');
      }
      return false;
    }
    await sendToQQ(key, text);
    if (lastSendSucceeded(key)) recordSelfMemoryEvent(key, text);
    return true;
  }

  // 会话模型应用去重：每个 DSH 会话在本进程内只 selectModel 一次；
  // 控制台热切换思考强度时递增 modelSelectionEpoch，使旧记录失效并在下一条消息重新应用。
  // 四种 QQ 模式共用 DSH 会话，统一强制使用多模态模型 DeepSeek-V41-Flash（id: deepseek-flash）；
  // 它同时支持 text/image 输入，取代已下线的 deepseek-v4-flash-vision-exp。
  const modelAppliedSessions = new Map(); // sessionId -> 已应用的 modelSelectionEpoch
  // sessionId -> 实际应用的「来源/provider/model/强度」指纹。仅靠 epoch 不够：
  // 用户在 DSH 里改默认模型时 epoch 不会变，旧会话会一直命中开头的 early return。
  const modelAppliedKeys = new Map();
  // 已证实不认 reasoningEffort 的 provider/model：去掉参数重试，本进程内不再带。
  const modelsWithoutEffort = new Set(); // provider/model
  // 返回 'applied' | 'not-found' | 'failed'。
  // 'not-found' 表示 DSH 侧会话已经不存在（DSH 重启、异常退出、归档竞态），
  // 本地映射已失效，调用方必须退役重建，否则每条消息都会对着一个不存在的会话重试。
  // 当前模型能力检测：DSH 模型目录的 inputModalities 里有没有 image。
  // auto 查不到时返回 null（未知 → 保持旧行为，先尝试 image）；
  // 第三方目录外模型可以在设置页强制 false，避免 ACP 直接拒绝。
  /** 供应商配置里这个模型声明了 input: image 吗？没声明 / 找不到 provider 返回 null（未知）。 */
  function declaredImageInput(provider, model) {
    try {
      const p = describeProviders().find((x) => x?.id === provider);
      const m = (p?.models ?? []).find((x) => x?.id === model);
      if (!m) return null;
      return m.image === true;
    } catch { return null; }
  }
  async function detectImageInput(provider, model) {
    const mode = String(cfg.socialV2?.vision?.imageInput ?? 'auto').toLowerCase();
    if (mode === 'false') return false;
    if (mode === 'true') return true;
    const key = `${provider}/${model}`;
    if (imageInputCache.has(key)) return imageInputCache.get(key);
    let support = null;
    try {
      const catalog = unwrap(await withTimeout(fetchModelCatalog(), 3000, 'session/modelCatalog'), 'session.modelCatalog');
      const group = (catalog?.groups ?? []).find((g) => g?.id === provider);
      const entry = (group?.models ?? []).find((m) => m?.id === model);
      const mods = entry?.inputModalities ?? entry?.modalities?.input ?? entry?.capabilities?.inputModalities;
      if (Array.isArray(mods)) {
        support = mods.some((m) => /image|vision|image_url/i.test(String(m?.id ?? m?.type ?? m)));
      }
    } catch {}
    // 目录 RPC 只给 id/name/reasoning，**不返回 inputModalities**，所以「目录查不到」是常态，
    // 不能当成「不支持」。第二顺位问供应商配置本身：providers.<id>.models[].input 里有没有 image，
    // 那是模型能力的真正声明处（2026-12-03：chengxuji/deepseek-v4.1-flash 声明了 image，
    // 但因为它不是当时的默认 provider，旧逻辑一律判 false → 图在进上下文前就被换成文字标签）。
    if (support === null) {
      const declared = declaredImageInput(provider, model);
      if (declared !== null) support = declared;
    }
    // 两处都问不出来（目录外 + 配置里没声明）才走文字兜底，避免 ACP 直接拒绝整个工具结果。
    // 确认它支持图片时可在设置页强制 true。
    if (support === null) {
      const defaultProvider = String(cfg.dsh?.provider || 'deepseek-official');
      const defaultModel = String(cfg.dsh?.model || 'deepseek-flash');
      if (provider !== defaultProvider || model !== defaultModel) support = false;
    }
    imageInputCache.set(key, support);
    return support;
  }

  async function ensureChatModel(sessionId) {
    // 用哪份模型：默认跟随 DSH 默认模型；读不到或控制台关了跟随才退回 config.json。
    const followDefault = followsDefaultModel();
    const followed = followDefault ? await resolveDefaultModel() : null;
    const chosen = effectiveChatModel({
      followDefault,
      config: cfg.dsh,
      defaultSelection: followed,
      defaultError: followed === null ? defaultModelCache.error : '',
    });
    const selectionKey = `${chosen.source}|${chosen.provider}|${chosen.model}|${chosen.reasoningEffort || ''}`;
    if (modelAppliedSessions.get(sessionId) === modelSelectionEpoch
        && modelAppliedKeys.get(sessionId) === selectionKey) {
      return 'applied';
    }
    let provider = chosen.provider;
    let model = chosen.model;
    const effort = String(chosen.reasoningEffort || REASONING_EFFORT_DEFAULT);
    const sourceNote = chosen.source === SOURCE_DSH_DEFAULT ? '（跟随 DSH 默认模型）' : '';
    let effortKey = `${provider}/${model}`;
    let lastError = null;
    let fallbackTried = false;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const request = { sessionId, provider, model };
        // 不传 reasoningEffort 时 DSH 用模型自己的默认档位；支持强度的模型照旧带管理员设置。
        if (!modelsWithoutEffort.has(effortKey)) request.reasoningEffort = effort;
        const result = unwrap(await api.sessions.selectModel(request), 'session.selectModel');
        modelAppliedSessions.set(sessionId, modelSelectionEpoch);
        modelAppliedKeys.set(sessionId, selectionKey);
        const selectedProvider = String(result.selected.provider || provider);
        const selectedModel = String(result.selected.model || model);
        // [localpatch:vision-follows-model] 看图跟着「这条会话实际用上的模型」走：取 DSH 回执里的
        // result.selected，而不是配置里的 provider/model——配置可能被拒绝、被降级，回执才是事实。
        describePreferredSelection = { provider: selectedProvider, model: selectedModel };
        imageInputSupport = await detectImageInput(selectedProvider, selectedModel);
        if (imageInputSupport === false) {
          const key = `${selectedProvider}/${selectedModel}`;
          if (!imageInputCache.has(`logged:${key}`)) {
            imageInputCache.set(`logged:${key}`, true);
            log(`⚠️ 模型 ${key} 未声明 image 输入：图片/表情工具将只回文字标签，避免 ACP 拒绝`);
          }
        }
        log(`已设置会话模型 ${sessionId} -> ${selectedProvider}/${selectedModel} (${result.selected.reasoningEffort ?? '默认'})${sourceNote}`);
        recordModelApplied({
          ok: true,
          sessionId,
          selected: {
            provider: selectedProvider,
            model: selectedModel,
            reasoningEffort: String(result.selected.reasoningEffort ?? effort),
          },
          requested: { provider, model, reasoningEffort: effort },
        });
        return 'applied';
      } catch (error) {
        lastError = error;
        const message = String(error?.message ?? error);
        // 第一次失败若是不支持这个思考强度，去掉该参数重试；模型不认 efforts 时传了只会被拒。
        if (attempt === 1 && /does not support reasoning effort/i.test(message) && !modelsWithoutEffort.has(effortKey)) {
          modelsWithoutEffort.add(effortKey);
          log(`模型 ${effortKey} 不支持思考强度 ${effort}，改用模型默认档位（本进程内不再传 reasoningEffort）`);
          continue;
        }
        log(`设置会话模型失败 ${sessionId}（第 ${attempt}/2 次）: ${message}`);
        // 配置里的默认 provider/model 可能属于旧 DSH（如 deepseek-official 在 rc.5 已不存在）。
        // 只在 DSH 明确说模型不可用时，从真实目录挑一个可用项重试一次。
        if (!fallbackTried && /model-unavailable|select an available model|unknown model|model.*(?:not available|not found|unavailable)/i.test(message)) {
          fallbackTried = true;
          try {
            if (!modelCatalogInFlight) {
              modelCatalogInFlight = withTimeout(fetchModelCatalog(), 3000, 'session/modelCatalog')
                .finally(() => { modelCatalogInFlight = null; });
            }
            const catalog = unwrap(await modelCatalogInFlight, 'session.modelCatalog');
            const choices = catalogChoices(catalog, { priceTable: resolvePriceTable(cfg.pricing) });
            const alt = pickCatalogFallback(choices.models, provider, model);
            if (alt) {
              log(`配置模型 ${provider}/${model} 不可用，回退到目录中的 ${alt.provider}/${alt.model}`);
              provider = alt.provider;
              model = alt.model;
              effortKey = `${provider}/${model}`;
              continue;
            }
          } catch (catalogError) {
            log(`模型不可用，读取 DSH 目录也失败：${String(catalogError?.message ?? catalogError)}`);
          }
        }
        if (attempt < 2) await sleep(1000);
      }
    }
    const message = String(lastError?.message ?? lastError ?? '');
    if (/not[- ]?found/i.test(message)) {
      // 终态失败：记下 epoch，避免退役前（或退役失败时）被反复重试刷屏。
      modelAppliedSessions.set(sessionId, modelSelectionEpoch);
      modelAppliedKeys.delete(sessionId);
      recordModelApplied({
        ok: false, sessionId, error: message || 'DSH 会话不存在', code: 'MODEL_SESSION_NOT_FOUND',
        requested: { provider, model, reasoningEffort: effort },
      });
      return 'not-found';
    }
    recordModelApplied({
      ok: false, sessionId, error: message || 'DSH 拒绝了模型选择', code: 'MODEL_APPLY_FAILED',
      requested: { provider, model, reasoningEffort: effort },
    });
    return 'failed';
  }

  // [localpatch:notes-scene] 把「这个 DSH 会话属于哪个场景」登记进 state/prompt-scenes.json。
  // 全局注入段（plugins/coreecho-plus/host/notes.js）拿不到 scope 里的场景信息，
  // 只能靠这本登记本：群聊/非主人私聊 → 日记压短、不给锚点；主人私聊 → 全量。
  // 登记失败不算错，读不到就降级成 'dsh'（她自己的房间）。
  function recordSessionScene(key, sessionId) {
    if (!sessionId) return;
    try {
      const isOwner = /^private:/.test(key) && key === `private:${cfg.ownerQQ ?? ''}`;
      const scene = isOwner ? SCENES.QQ_OWNER : sceneOfQqKey(key);
      recordPromptScene(sessionId, scene, { key });
    } catch { /* 降级成本地场景：登记本坏了绝不能拖累投递 */ }
  }

  async function ensureSession(key) {
    const epoch = sessionEpoch;
    const policy = sessionPolicy(key);
    if (!isSessionAllowedInCurrentMode(key)) throw new Error(`当前模式不允许会话 ${key}`);
    const existing = state.sessions[key];
    if (existing) {
      // reset/清空工作区期间旧映射可能尚未清理；发现代际不匹配必须丢弃旧会话，防止复活。
      if (!isCurrentSession(key, existing)) {
        retireSession(key);
      } else {
        const applied = await ensureChatModel(existing);
        // DSH 侧会话已不存在（DSH 重启、异常退出、归档竞态）：本地映射已经失效，
        // 必须退役并重建，否则每条消息都会对着一个不存在的会话重试 selectModel。
        if (applied === 'not-found') {
          log(`会话 ${key} 在 DSH 侧已不存在，退役本地映射并在本次调用中重建`);
          retireSession(key);
        } else {
          if (applied !== 'applied') {
            throw new Error(`模型未能设置，已停止投递：请在桥接设置中核对供应商、模型及 DSH profile（${applied}）`);
          }
          if (epoch !== sessionEpoch || !isCurrentSession(key, existing)) throw new Error('会话创建期间已重置或权限已变化');
          recordSessionScene(key, existing);
          return existing;
        }
      }
    }
    if (sessionPromises.has(key)) return sessionPromises.get(key);
    const promise = (async () => {
      const dir = cfg.sessionCwd ? String(cfg.sessionCwd) : path.join(STATE_DIR, 'agents');
      fs.mkdirSync(dir, { recursive: true });
      let sessionId;
      let lastError = null;
      const preset = modePreset(key, currentMode, cfg);
      // 非 closed-agent（chat / reserved / reserved2，会话可能属于 QQ 群）必须 fail-closed：
      // 拿不到 qq-chat* 就拒绝建会话，绝不让 DSH 用默认 preset（standard）顶上——那会把
      // bash/文件读写等本地工具暴露给 QQ 群里的任何人（见 RULES.md「无本地工具」）。
      // closed-agent 仅 owner 私聊、本来就用完整工具面，回退不构成提权。
      const strictPreset = currentMode !== 'closed-agent';
      if (strictPreset && !preset) {
        const wanted = currentMode === 'reserved2' ? (cfg.socialV2?.agentPreset || cfg.agentPreset) : cfg.agentPreset;
        throw new Error(`拒绝为 ${key} 创建会话：模式 ${currentMode} 需要 preset "${wanted}"，但它不在 DSH 可用清单中（${dshPresetIds.join(', ') || '未知'}）。回退到 DSH 默认 preset 会把本地工具暴露给 QQ 群；请先运行 node scripts/setup-dsh.mjs 并重启 DSH。`);
      }
      // 归组：所有 QQ 会话挂到同一个 workspace（幂等创建），GUI 里不再散落「未分组」
      // 创建顺序有安全含义：
      //   1) workspace + agentPreset —— 正常路径；
      //   2) workspace 无 preset     —— 仅 closed-agent 允许的降级（那里本就是完整工具面）；
      //      群聊模式绝不走这一步：DSH 会给「无 preset 会话」套上默认 preset（standard）。
      for (const withPreset of strictPreset ? [true] : [true, false]) {
        try {
          const wsValue = unwrap(await api.workspace.create({ path: dir }), 'workspace.create');
          if (wsValue.created && cfg.workspaceTitle) {
            await api.workspace.rename({ workspaceId: wsValue.workspace.workspaceId, title: cfg.workspaceTitle });
          }
          const params = { workspaceId: wsValue.workspace.workspaceId };
          if (withPreset && preset) params.agentPreset = preset;
          const value = unwrap(await api.sessions.create(params), 'session.create');
          sessionId = value.sessionId;
          if (withPreset && preset) {
            log(`会话 ${key} 已挂载 preset ${preset}`);
          } else if (preset) {
            log(`⚠️ 会话 ${key} 未能挂载 preset ${preset}（${lastError?.message ?? '未知原因'}），已降级为无 preset 会话；请检查 ~/.dsh/.agent-presets/${preset} 后重启 DSH`);
          }
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!sessionId) {
        throw new Error(`无法为 ${key} 创建 DSH 会话（模式 ${currentMode}，preset ${preset ?? '无'}）：${lastError?.message ?? '未知原因'}。已拒绝退化为 DSH 默认 preset 会话——那会把本地工具暴露给 QQ 群。`);
      }
      // 新版 DSH 事件流需要显式 follow 该会话，否则收不到 turn 事件。
      api.events.follow(sessionId);
      // reset/清空工作区期间创建完成：丢弃，防止旧会话复活
      if (epoch !== sessionEpoch || policy !== sessionPolicy(key) || !isSessionAllowedInCurrentMode(key)) {
        log(`会话创建期间发生 reset，丢弃 ${key} 的新会话（${sessionId}）`);
        try { await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); } catch {}
        throw new Error('会话创建期间已重置，丢弃新会话');
      }
      state.sessions[key] = sessionId;
      state.sessionPolicies[key] = policy;
      reverse.set(sessionId, key);
      saveState();
      // 会话滚动的起点（2026-11-04）：新会话从 0 开始计数，基线取它此刻的累计用量。
      // DSH 侧新会话理论上是 0，但重建（DSH 重启后找回同一条）时可能带历史，所以取实测值。
      {
        const st = getSocialV2State(key);
        st.sessionStartedAt = Date.now();
        st.sessionTurns = 0;
        st.sessionBaseTokens = tokenLedger.sessionTotal(sessionId);
        st.rolloverPending = false;
      }
      const modelStatus = await ensureChatModel(sessionId);
      if (modelStatus !== 'applied') {
        // DSH may accept the session with its default model even when the bridge's
        // configured route cannot be selected. Do not silently send QQ content to
        // that different model. Keep the mapping and history intact; the next wake
        // can retry selection after the provider/profile is repaired.
        throw new Error(`模型未能设置，已停止投递：请在桥接设置中核对供应商、模型及 DSH profile（${modelStatus}）`);
      }
      if (epoch !== sessionEpoch || !isCurrentSession(key, sessionId)) {
        if (state.sessions[key] === sessionId) retireSession(key);
        throw new Error('会话创建期间已重置或权限已变化');
      }
      log(`新会话 ${key} -> ${sessionId}（模式 ${currentMode}，preset: ${modePreset(key, currentMode, cfg) ?? '默认'}）`);
      recordSessionScene(key, sessionId);
      return sessionId;
    })();
    sessionPromises.set(key, promise);
    try {
      return await promise;
    } finally {
      // 只有仍持有该条目的 promise 才删除，避免旧 promise 误删 reset 后新建的 promise。
      if (sessionPromises.get(key) === promise) sessionPromises.delete(key);
    }
  }

  // ── 仿真群友社交引擎（仿真模式，内部标识 reserved） ────────────────────────
  const randInt = (min, max) => {
    if (min > max) [min, max] = [max, min];
    return Math.floor(min + Math.random() * (max - min + 1));
  };
  let selfNickname = 'deepseek'; // 机器人昵称（小写；启动时从网关获取，识别"被提到"用）
  // 给 agent 看的身份（保留原始大小写）与机器人自己的 QQ 号。
  // 为什么必须单独存：消息里只有 "@樰" 这一串文本，agent 没有任何途径知道"樰"就是它自己，
  // 于是会把 @自己 当成 @别人、已读不回（issue #29）。昵称与 QQ 号要显式写进 prompt。
  let selfDisplayName = '';
  let selfUserId = '';
  const SILENT_TURN_TIMEOUT_MS = 300000; // 摘要静默名额 5 分钟未消费则作废，避免吞掉后续正常回复
  const social = {
    states: new Map(),             // key -> { phase: 'idle'|'active'|'probing'|'exiting', lastCheckAt, nextCheckAt, lastActiveMessageAt, activeEnteredAt, activeDeadlineAt, activeExitAt, probeDeadline }
    recentMessages: new Map(),     // key -> [{sender, text, time}]（最近消息窗口，AI 的"持续感知"）
    pendingSummaries: new Map(),   // key -> { items: [{sender, text, time}], since }（观望期未参与消息）
    silentContext: new Map(),      // key -> [{sender, text, time}]：选择性沉默但"已看到未回应"的消息，下次投递时带给模型
    loopTimer: null,
    silentTurns: new Map(),        // sessionId -> { id, ts }[]：待静默的摘要 turn 队列（FIFO + 超时回收）
    pendingTimers: new Map(),      // key -> Set<timerId>：社交排程中尚未触发的定时器
    exitingSessions: new Set()     // sessionId：当前正在等待“活跃超时退场”发言完成的 DSH 会话
  };

  // ── 二代仿真模式（reserved2）运行时状态与唤醒配置 ────────────────────────
  const socialV2 = {
    conversations: new Map(), // key -> state
    paused: false, // 控制台可暂停整个二代 AI 活动（停止唤醒/等待）
    memoryHoldTimers: new Map(), // key -> 静默缓冲定时器（[localpatch:memory-hold]）
  };

  // 一代/普通模式的图片/表情元数据存储：key -> Map<messageId/seq, media[]>
  // 二代模式则直接存在 socialV2 会话的 recentMessages/unread 消息对象上。
  const messageMediaStore = new Map();
  // 二代会话见过的 forward id（有界，避免 recentMessages 滚动淘汰后无法读取刚见过的转发）
  const seenForwardIds = new Map(); // key -> Set<string>

  // 归一化“指定群友发言唤醒”名单：
  // - 只保留正整数 QQ 号（字符串形式），拒绝 null/对象/“null”/非法字符等脏数据；
  // - 去重并限制最多 20 个，避免唤醒名单无限膨胀/被恶意塞入异常值；
  // - undefined/null 都视为“不启用”（空数组）。
  function normalizeSpeakerIdsV2(value) {
    if (value === undefined || value === null) return [];
    const rawList = Array.isArray(value) ? value : String(value).split(/[,，\s]+/);
    const seen = new Set();
    const clean = [];
    for (const v of rawList) {
      const s = String(v ?? '').trim();
      if (!/^[1-9]\d*$/.test(s)) continue;
      if (seen.has(s)) continue;
      seen.add(s);
      clean.push(s);
      if (clean.length >= 20) break;
    }
    return clean;
  }

  // triggers 的**唯一**合法字段集合。写入与加载都按它过滤：
  // 旧写法 `{...current.triggers, ...inputTriggers}` 会把模型传来的任意键原样并入、
  // 持久化、再由 qq_get_prompt 原样回给模型（每次请求都带着），等于给了一个
  // 「用 1MB 垃圾键把状态文件与每轮 prompt 撑大」的入口。
  const WAKE_TRIGGER_KEYS = Object.freeze(['atMention', 'nameMention', 'speakerIds', 'keywords', 'question', 'poke', 'anyMessage', 'probability']);
  function pickWakeTriggersV2(source, fallback = {}) {
    const out = {};
    const src = source && typeof source === 'object' ? source : {};
    const fb = fallback && typeof fallback === 'object' ? fallback : {};
    for (const name of WAKE_TRIGGER_KEYS) {
      const value = Object.prototype.hasOwnProperty.call(src, name) ? src[name] : fb[name];
      if (value !== undefined) out[name] = value;
    }
    return out;
  }

  function defaultWakeConfigV2() {
    const w = cfg.socialV2?.wake ?? {};
    const defaultMode = w.defaultMode === 'active' ? 'active' : 'diving';
    const defaultInfinite = w.recommendedDefaultInfinite !== false;
    const recMin = Number(w.recommendedSleepMinMs) || 300000;
    const recMax = Number(w.recommendedSleepMaxMs) || 7200000;
    let finiteMs = recMin + Math.random() * Math.max(0, recMax - recMin);
    const hardMin = Math.max(0, Number(w.sleepMinMs) || 0);
    const hardMax = Number(w.sleepMaxMs) || 0;
    if (hardMin > 0 && finiteMs < hardMin) finiteMs = hardMin;
    if (hardMax > 0 && finiteMs > hardMax) finiteMs = hardMax;
    return {
      mode: defaultMode,
      infinite: defaultInfinite,
      sleepUntil: defaultInfinite ? null : new Date(Date.now() + Math.round(finiteMs)).toISOString(),
      triggers: {
        atMention: w.recommendedAtMention !== false,
        nameMention: w.recommendedNameMention !== false,
        speakerIds: [],
        keywords: Array.isArray(w.recommendedKeywords) ? w.recommendedKeywords.map(String) : [],
        question: w.recommendedQuestion !== false,
        poke: w.recommendedPoke !== false,
        anyMessage: defaultMode === 'active',
        probability: Math.min(1, Math.max(0, Number(w.recommendedProbability) || 0))
      },
      // 合并窗口三个值都写进会话配置：set_wake_config 改了哪个都只影响这个会话。
      ...(() => {
        const windows = normalizeBatchWindows(w);
        return {
          batchWindowMs: windows.groupMs,
          batchWindowPrivateMs: windows.privateMs,
          batchWindowDirectMs: windows.directMs
        };
      })(),
      lastWakeAt: 0,
      wakeCount: 0,
      noActionCount: 0,
      confirmedAt: 0,
      confirmedBy: 'default'
    };
  }

  // 把“仍使用默认唤醒配置”的会话刷新为当前推荐/默认参数。
  // 只有 confirmedBy === 'default' 的会话才会被刷新；AI 或管理员显式设置过的（set_wake_config / mark_read）不会被覆盖。
  function refreshDefaultWakeConfigV2(st) {
    if (!st || !st.wakeConfig) return false;
    if (st.wakeConfig.confirmedBy !== 'default') return false;
    const def = defaultWakeConfigV2();
    const old = st.wakeConfig;
    st.wakeConfig = {
      ...def,
      lastWakeAt: old.lastWakeAt || 0,
      wakeCount: old.wakeCount || 0,
      noActionCount: old.noActionCount || 0,
      confirmedAt: old.confirmedAt || 0,
      confirmedBy: 'default'
    };
    return true;
  }

  // 保存推荐/默认参数后，把所有仍使用默认配置的会话同步到新默认值。
  function refreshAllDefaultWakeConfigsV2() {
    let changed = false;
    for (const st of socialV2.conversations.values()) {
      if (refreshDefaultWakeConfigV2(st)) changed = true;
    }
    if (changed) saveSocialV2State();
    return changed;
  }

  /**
   * 无行动/未设置唤醒条件时的重置。
   * 保留用户显式改过的批量窗口：默认配置仍可刷新，但别把用户手动调的节奏一起吞掉。
   */
  function resetWakeConfigV2(st) {
    const prev = st?.wakeConfig ?? {};
    const def = defaultWakeConfigV2();
    const userConfigured = prev.confirmedBy && prev.confirmedBy !== 'default';
    st.wakeConfig = {
      ...def,
      ...(userConfigured && Number(prev.batchWindowMs) >= 1000
        ? { batchWindowMs: Math.min(3600000, Math.round(Number(prev.batchWindowMs))) }
        : {}),
      noActionCount: 0,
    };
    return st.wakeConfig;
  }

  // 沉睡前强制观察窗口：防止 AI 聊两句就立刻潜水。
  // 新规则：每次设置潜水/下一次唤醒前，AI 必须先进入一次“沉睡前观察”（qq_wait_for_messages(timeoutMs=preSleepWaitMs)）。
  // - 观察期间没人说话 → 可以设置唤醒并沉睡（preSleepWaitSatisfiedAt）。
  // - 观察期间有人发了新消息 → 等待工具会把新消息带回给 AI（preSleepWaitObservedAt）；
  //   AI 看过新消息后若判断没必要参与，可以直接沉睡；若参与了（发送/拍一拍），则下次想睡需重新观察。
  const EXPLICIT_END_RE = /(?:不聊了|不说了|晚安|睡了|先睡了|下了|先下了|拜拜|再见|走了|先走|撤了|去忙|忙了|下次再聊|下次聊|散了吧|结束|就到这|先这样|就这样吧|886|88|睡觉了|下班了|去洗澡|去吃饭了)/i;

  function hasExplicitEndV2(st) {
    const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && !m.isSelf);
    if (!last) return false;
    return EXPLICIT_END_RE.test(String(last.tail || last.plain || last.text || ''));
  }

  function isSleepingConfigV2(wc) {
    if (!wc) return false;
    if (wc.mode === 'active' || wc.triggers?.anyMessage) return false;
    return true; // diving 且不是 anyMessage 都视为“沉睡/潜水”，需要先观察
  }

  // 沉睡前观察窗口的唯一口径（2026-12-08 收尾判定的第①条契约）：
  // 判据住 core（judgeRest：对方明确收尾 / 连续被拒 ≥2 次 → 可直接安静），
  // 时长由后台配置提供（preSleepWaitMs / preSleepWaitMsAfterClose）。
  // 拦截、提示词渲染、routes 里的错误文案都必须走这里，避免三处各写一套 300000。
  function preSleepRestV2(st) {
    const w = cfg.socialV2?.wake ?? {};
    const lastIncoming = [...(Array.isArray(st?.recentMessages) ? st.recentMessages : [])]
      .reverse().find((m) => m && !m.isSelf);
    return judgeRest({
      text: String(lastIncoming?.tail || lastIncoming?.plain || lastIncoming?.text || ''),
      rejectedStreak: Number(st?.rejectedStreak) || 0,
      config: {
        observeMs: Number(w.preSleepWaitMs) || 300000,
        observeMsAfterClose: Number(w.preSleepWaitMsAfterClose) || 0,
      },
    });
  }

  // [localpatch:t7-observability] T7 的数据源：收尾→安静这段耗时（判据在 core 的 restDigest，
  //   这里不重写任何阈值）。「真的安静下来」= 有限潜水定时器真的挂上了；同一个 closure 只记一次
  //   （续期/重挂不重复刷行）。返回 null 表示这条没法算，调用方不用猜。
  function restLineForV2(st, now = Date.now()) {
    const closedAt = Number(st?.closure?.at) || 0;
    if (!closedAt) return null;
    // [localpatch:t7-observability] 只算「本进程活着的时候发生的那次收尾」。
    //   2026-12-11 实测：启动时会给历史 closure 补一行，closed→rest 直接变成 25 分钟 / 9.5 小时，
    //   于是 T7 一起步就两条 ⚠——那量的是桥接停机时间，不是她的行为。历史收尾直接跳过。
    //   判据要两个条件同时成立：①收尾早于本进程启动；②**这次判定用的「现在」也晚于启动**
    //   （否则夹具拿固定假时钟（2023）来跑，会被当成历史收尾，测试永远测不到这条线）。
    if (closedAt < PROCESS_STARTED_AT && Number(now) >= PROCESS_STARTED_AT) return null;
    if (Number(st?.restLoggedAt) === closedAt) return null;
    const r = preSleepRestV2(st);
    const digest = restDigest({
      closedAt,
      restedAt: Number(now) || Date.now(),
      observeMs: r?.canRest === true ? 0 : Math.max(0, Number(r?.observeMs) || 0),
      rejectedStreak: Number(st?.rejectedStreak) || 0,
    });
    return { line: digest.line, violations: digest.violations, over: digest.over, closedAt };
  }

  // [localpatch:t7-observability] 把「收尾→安静」这一行落下来。
  //   2026-12-11 真机教训：第一版只在 setupSleepTimerV2 里发，可收尾之后 wakeConfig 通常是
  //   无限期（`wc.infinite === true`），那里第 14947 行就 return 了 —— 于是收了一次尾
  //   （08:08:21 真机日志）却一行 [rest] 都没有。现在两个入口都调它，靠 restLoggedAt 去重。
  function logRestLineV2(key, st) {
    const restLine = restLineForV2(st);
    if (!restLine) return null;
    st.restLoggedAt = restLine.closedAt;
    log(`[rest] ${key} ${restLine.line}`);
    return restLine;
  }

  function preSleepWaitBlockedV2(st) {
    if (!st) return false;
    const w = cfg.socialV2?.wake ?? {};
    if (w.preSleepWaitEnabled === false) return false;
    if (hasExplicitEndV2(st)) return false;
    // 收尾判定（core 判据，2026-12-08）：对方明确收尾，或连续被拒 ≥2 次 → 不必干等观察窗。
    // 判据住 core（judgeRest），这里只把事实喂进去并执行 canRest。
    const rest = preSleepRestV2(st);
    if (rest.canRest) return false;
    // 观察时长以 core 给出的 observeMs 为准（canRest=false 时即配置里的 preSleepWaitMs）。
    const waitMs = Math.max(0, Number(rest.observeMs) || 0);
    const now = Date.now();
    // 已经连续安静满观察窗口：可以直接设置潜水。
    if ((st.lastIncomingAt || 0) && now - st.lastIncomingAt >= waitMs) return false;
    // 已经完整等过观察窗口且之后没有新消息：放行。
    if (st.preSleepWaitSatisfiedAt && (!st.lastIncomingAt || st.lastIncomingAt <= st.preSleepWaitSatisfiedAt)) return false;
    // 已经做过一次沉睡前观察（可能等到了新消息并已把新消息返回给 AI），只要 AI 之后没有参与、也没有更新的消息，就允许直接沉睡。
    if (st.preSleepWaitObservedAt && (!st.lastIncomingAt || st.lastIncomingAt <= st.preSleepWaitObservedAt)) return false;
    return true;
  }

  function computeWakeSafetyV2(wc) {
    const tr = wc?.triggers || {};
    const hard = wc?.mode === 'active' || tr.anyMessage || tr.atMention || tr.nameMention || tr.question || tr.poke ||
      (Array.isArray(tr.keywords) && tr.keywords.length > 0) ||
      normalizeSpeakerIdsV2(tr.speakerIds).length > 0;
    const timed = !wc?.infinite && wc?.sleepUntil && Date.parse(wc.sleepUntil) > Date.now();
    const soft = Number(tr.probability) > 0;
    const guaranteed = hard || timed || soft;
    const confirmedNum = Number(wc?.confirmedAt);
    const stale = !wc?.confirmedAt || !Number.isFinite(confirmedNum) || Date.now() - confirmedNum > 24 * 60 * 60 * 1000;
    return { hard, timed, soft, guaranteed, stale };
  }

  // 防“永眠”：检查当前 WakeConfig 是否至少有一个可触发唤醒的途径；没有则重置为默认配置。
  // opts.skipSave=true 用于加载状态阶段，避免中途落盘覆盖尚未加载的会话。
  function ensureWakeableV2(st, opts = {}) {
    if (!st || !st.wakeConfig) return;
    const key = opts.key || st.key;
    const wc = st.wakeConfig;
    if (!wc.triggers || typeof wc.triggers !== 'object') wc.triggers = {};
    const tr = wc.triggers;
    // 掉垃圾数据只留有效 QQ 号，避免“null”/对象等脏值被当成可唤醒条件绕过防永眠。
    tr.speakerIds = normalizeSpeakerIdsV2(tr.speakerIds);
    const timed = !wc.infinite && wc.sleepUntil && Number.isFinite(Date.parse(wc.sleepUntil)) && Date.parse(wc.sleepUntil) > Date.now();
    const wakeable = wc.mode === 'active' || tr.anyMessage || tr.atMention || tr.nameMention || tr.poke ||
      (Array.isArray(tr.keywords) && tr.keywords.length > 0) || tr.question || Number(tr.probability) > 0 ||
      tr.speakerIds.length > 0 || timed;
    if (!wakeable) {
      if (st.sleepTimer) {
        clearTimeout(st.sleepTimer);
        st.sleepTimer = null;
      }
      st.wakeConfig = defaultWakeConfigV2();
      if (!opts.skipSave) saveSocialV2State();
      if (key) setupSleepTimerV2(key);
      log(`[reserved2] 唤醒配置无任何触发条件，已重置为默认配置，避免永眠`);
    }
  }

  function getSocialV2State(key) {
    // 只允许内部约定的会话 key 格式，并统一成无前导零的正整数形式，防止同一会话分裂成多个状态。
    const canonical = canonicalV2Key(key);
    if (!canonical) {
      const err = new Error(`无效的会话 key：${String(key ?? '')}`);
      err.statusCode = 400;
      throw err;
    }
    key = canonical;
    let st = socialV2.conversations.get(key);
    if (!st) {
      // 新会话从内存缓存补群名：ensureGroupMeta/ensureFishGroupName 可能先于会话建立返回，
      // 那时 rememberGroupName 找不到 state；这里把拿到的名字带上，第一条就落盘。
      const gm = /^group:(\d+)$/.exec(key);
      const seededName = gm
        ? String(groupMetaCache.get(gm[1])?.name || fishGroupNames.get(gm[1]) || '').trim()
        : '';
      st = {
        groupName: seededName,
        wakeConfig: defaultWakeConfigV2(),
        recentMessages: [],
        unread: [],
        lastWakeReason: '',
        lastAiReplyAt: 0,
        lastActionAt: 0,
        agentToken: crypto.randomBytes(16).toString('hex'),
        bootstrapSent: false,
        sessionTurns: 0,
        sessionTokens: 0,
        sessionBaseTokens: 0,
        handoffPending: '',
        rolloverPending: false,
        rolling: false,
        wakeTimes: [],
        // （Token 防爆破已移除：wakeBudgetTimes 不再被任何闸门读取，保留字段以兼容旧状态文件。）
        wakeBudgetTimes: [],
        sendTimes: [],
        stickerCollectTimes: [],
        pendingWakeTimer: null,
        sleepTimer: null,
        replyCheckTimer: null,
        proactiveTimer: null,
        rateLimitRetryTimer: null,
        lastIncomingAt: 0,
        lastHistoryMessageTime: 0,
        lastHistoryCheckedAt: 0,
        lastHistoryCatchup: null,
        preSleepWaitSatisfiedAt: 0,
        preSleepWaitObservedAt: 0,
        sendFailureStreak: 0,
        wakeSuspendedUntil: 0,
        lastSendFailureAt: 0,
        channelGateLoggedAt: 0,
        preSleepWaitAccumMs: 0,
        lastUnreadSeq: 0,
        lastReadThroughSeq: 0,
        modelSeenSeqs: new Set(),
        activeTopics: [],
        pendingThoughts: [],
        memberImpressions: {},
        // 上一次自然收尾记录（对话结束点 + 下次接法）；没有收过尾时为 null。
        closure: null,
        // 收尾后的记忆锚点提示 + 这一整段对话原文（见 armReviewCueV2）。
        reviewCueAt: 0,
        reviewCueShownAt: 0,
        reviewCueLine: '',
        reviewCueTranscript: '',
        // 两次收尾之间说过的全部话（见 rememberReviewDialogueV2）；不随 recentMessages 截断。
        reviewDialogue: [],
        // [localpatch:memory-hold] 记忆入库前的 10 分钟静默缓冲。pendingMemory 是还没写进
        //   memory-inbox 的事件；memoryLastActivityAt 是最近一条活动的时间（0 = 没有在等的段）。
        pendingMemory: [],
        memoryLastActivityAt: 0,
        reviewCursorAt: 0,
        // [localpatch:memory-choice] 静默到点后冻结的原文：写了印象→丢弃；没写→进普通记忆。
        memoryChoiceAt: 0,
        memoryChoiceRaw: [],
        // 群名（群聊才有；私聊留空）：跨重启保留，群摘要/记忆入库/写日记参照都靠它，
        // 没群名时各处回退到只用群号。
        groupName: ''
      };
      rememberAgentToken(key, st.agentToken);
      socialV2.conversations.set(key, st);
      scheduleProactiveCheckV2(key);
      setupSleepTimerV2(key);
    }
    return st;
  }

  function loadSocialV2State() {
    try {
      // 记下读取时刻的文件指纹。加载末尾会统一落盘一次（为了让 ensureWakeableV2
      // 中途的改动不丢），但如果这期间**别的进程**已经写过这个文件，我们手上的
      // 内存态就是旧的 —— 再写回去等于把它那份更新的状态覆盖掉。
      // 这不是假想：日志里出现过两个桥接实例同时启动，第二个实例在加载后立刻回写，
      // 把第一个实例刚更新的读水位/唤醒时间/转发 id 全部退回旧值。
      const fileStamp = (() => {
        try {
          const s = fs.statSync(SOCIAL_V2_FILE);
          return `${s.size}:${s.mtimeMs}`;
        } catch {
          return null;
        }
      })();
      const raw = readJsonSafe(SOCIAL_V2_FILE, null);
      socialV2.paused = raw?.paused === true;
      if (raw && typeof raw.conversations === 'object') {
        const seenTokens = new Set();
        for (const [key, val] of Object.entries(raw.conversations)) {
          if (!val || typeof val !== 'object') continue;
          if (!/^(group|private):\d+$/.test(key)) continue;
          const defaultWc = defaultWakeConfigV2();
          let agentToken = String(val.agentToken || crypto.randomBytes(16).toString('hex'));
          if (!agentToken || seenTokens.has(agentToken)) {
            agentToken = crypto.randomBytes(16).toString('hex');
          }
          seenTokens.add(agentToken);
          const st = {
            // 群名（2026-12-18）：群聊会话落盘群名，重启后群摘要/记忆入库不再只剩群号。
            groupName: String(val.groupName ?? val.group_name ?? '').trim(),
            wakeConfig: {
              ...defaultWc,
              ...(val.wakeConfig ?? {}),
              // 加载时也按已知字段过滤：旧状态文件里可能残留任意键（见 WAKE_TRIGGER_KEYS）。
              triggers: pickWakeTriggersV2((val.wakeConfig?.triggers) ?? {}, defaultWc.triggers)
            },
            recentMessages: Array.isArray(val.recentMessages) ? val.recentMessages : [],
            unread: Array.isArray(val.unread) ? val.unread : [],
            lastWakeReason: String(val.lastWakeReason ?? ''),
            lastAiReplyAt: Number(val.lastAiReplyAt) || 0,
            lastActionAt: Number(val.lastActionAt) || 0,
            agentToken,
            bootstrapSent: !!val.bootstrapSent,
            sessionTurns: Number(val.sessionTurns) || 0,
            sessionTokens: Number(val.sessionTokens) || 0,
            sessionBaseTokens: Number(val.sessionBaseTokens) || 0,
            handoffPending: String(val.handoffPending ?? ''),
            rolloverPending: val.rolloverPending === true,
            rolling: false,
            wakeTimes: Array.isArray(val.wakeTimes) ? val.wakeTimes : [],
            // 旧状态没有 wakeBudgetTimes：回填成 wakeTimes 快照，升级当天不会凭空多出额度。
            wakeBudgetTimes: Array.isArray(val.wakeBudgetTimes)
              ? val.wakeBudgetTimes
              : (Array.isArray(val.wakeTimes) ? val.wakeTimes.slice(-200) : []),
            sendTimes: Array.isArray(val.sendTimes) ? val.sendTimes : [],
            stickerCollectTimes: Array.isArray(val.stickerCollectTimes) ? val.stickerCollectTimes : [],
            pendingWakeTimer: null,
            sleepTimer: null,
            replyCheckTimer: null,
            proactiveTimer: null,
            lastIncomingAt: Number(val.lastIncomingAt) || 0,
            // 上线补历史的水位：上次补历史见到的最新远端时间 + 上次检查时间。
            // 旧状态文件没有这两个字段时回落到 0，第一次上线会按 maxAgeMinutes 窗口补。
            lastHistoryMessageTime: Number(val.lastHistoryMessageTime) || 0,
            lastHistoryCheckedAt: Number(val.lastHistoryCheckedAt) || 0,
            lastHistoryCatchup: (val.lastHistoryCatchup && typeof val.lastHistoryCatchup === 'object')
              ? val.lastHistoryCatchup : null,
            preSleepWaitSatisfiedAt: Number(val.preSleepWaitSatisfiedAt) || 0,
            preSleepWaitObservedAt: Number(val.preSleepWaitObservedAt) || 0,
            preSleepWaitAccumMs: Number(val.preSleepWaitAccumMs) || 0,
            // 连续被拒计数（收尾判定用）：被 PRE_SLEEP_WAIT_REQUIRED 拦一次 +1，成功开口清零。
            rejectedStreak: Math.max(0, Math.floor(Number(val.rejectedStreak) || 0)),
            lastUnreadSeq: Number(val.lastUnreadSeq) || 0,
            lastReadThroughSeq: Number.isSafeInteger(val.lastReadThroughSeq) && val.lastReadThroughSeq >= 0
              ? Math.min(val.lastReadThroughSeq, Number(val.lastUnreadSeq) || 0) : 0,
            modelSeenSeqs: new Set(),
            activeTopics: Array.isArray(val.activeTopics) ? val.activeTopics : [],
            pendingThoughts: Array.isArray(val.pendingThoughts) ? val.pendingThoughts : [],
            memberImpressions: (() => {
              const rawImp = (val.memberImpressions && typeof val.memberImpressions === 'object') ? val.memberImpressions : {};
              const clean = {};
              for (const [k, v] of Object.entries(rawImp)) {
                if (['__proto__', 'constructor', 'prototype'].includes(k)) continue;
                clean[k] = v;
              }
              return clean;
            })(),
            // 上次自然收尾：跨重启保留，才是「结束是下次更好的开始」。
            // 旧状态文件没有这个字段 → null，不影响唤醒。
            closure: normalizeClosureRecord(val.closure, cfg.socialV2?.closure),
            // [localpatch:review-cue] 收尾提示和整段会话文字必须跨重启保留：收尾后可能过一阵才唤醒。
            //   旧状态没有这几个字段 → 空串/0，不影响唤醒。
            reviewCueAt: Number(val.reviewCueAt) || 0,
            reviewCueShownAt: Number(val.reviewCueShownAt) || 0,
            reviewCueLine: String(val.reviewCueLine ?? ''),
            reviewCueTranscript: String(val.reviewCueTranscript ?? ''),
            reviewDialogue: (Array.isArray(val.reviewDialogue) ? val.reviewDialogue : [])
              .filter((x) => x && typeof x === 'object')
              .slice(-4000),
            // [localpatch:memory-hold] 静默缓冲跨重启保留：pendingMemory 没写进 inbox 前不能丢。
            pendingMemory: (Array.isArray(val.pendingMemory) ? val.pendingMemory : [])
              .filter((x) => x && typeof x === 'object')
              .slice(-2000),
            memoryLastActivityAt: Number(val.memoryLastActivityAt) || 0,
            reviewCursorAt: Number(val.reviewCursorAt) || 0,
            // [localpatch:memory-choice] 记忆锚点分岔的冻结原文也要跨重启保留，不能重启就丢。
            memoryChoiceAt: Number(val.memoryChoiceAt) || 0,
            reviewReplayAt: Number(val.reviewReplayAt) || 0,
            reviewAttachmentPending: Number(val.memoryChoiceAt) > 0 ? val.reviewAttachmentPending || null : null,
            reviewAttachmentHolds: Array.isArray(val.reviewAttachmentHolds) ? val.reviewAttachmentHolds : [],
            memoryChoiceRaw: (Array.isArray(val.memoryChoiceRaw) ? val.memoryChoiceRaw : [])
              .filter((x) => x && typeof x === 'object')
              .slice(-2000),
            // [localpatch:review-round] 整理轮（她自己去整理 / 静默到点）的只读状态；
            // 它和普通唤醒不同：不改会话映射，也不往 QQ 发任何东西。跨重启保留，TTL 防卡死。
            reviewRoundAt: Number(val.reviewRoundAt) || 0,
            reviewRoundStartedAt: Number(val.reviewRoundStartedAt) || 0,
            reviewRoundEndedAt: Number(val.reviewRoundEndedAt) || 0,
            reviewRoundSource: String(val.reviewRoundSource ?? ''),
            reviewRoundSessionId: String(val.reviewRoundSessionId ?? ''),
            // 鱼群保护的冷却/直呼放行/触发记录要跨桥接重启保留，
            // 否则每次重启都失忆（2026-10-23 补；也供设置页读取）。
            fishGuard: (val.fishGuard && typeof val.fishGuard === 'object') ? val.fishGuard : undefined,
            fishGuardBypass: (val.fishGuardBypass && typeof val.fishGuardBypass === 'object') ? val.fishGuardBypass : undefined,
            lastFishGuard: (val.lastFishGuard && typeof val.lastFishGuard === 'object') ? val.lastFishGuard : undefined,
            fishGuardLog: (Array.isArray(val.fishGuardLog) ? val.fishGuardLog : [])
              .filter((x) => x && typeof x === 'object')
              .slice(-30)
          };
          // 拉黑之后，他**拉黑前**堆在未读/最近上下文里的消息也不能再喂给模型 ——
          // 否则下一次唤醒（哪怕是被别人触发的）会把它们当成新消息来回应，
          // 看起来就像「黑名单没生效」。只清入站缓存，不动记忆卡里已沉淀的内容。
          {
            const blocked = new Set((cfg.deny?.users ?? []).map(String));
            if (blocked.size) {
              const before = st.unread.length + st.recentMessages.length;
              st.unread = st.unread.filter((m) => !blocked.has(String(m?.userId ?? '')));
              st.recentMessages = st.recentMessages.filter((m) => !blocked.has(String(m?.userId ?? '')));
              const removed = before - st.unread.length - st.recentMessages.length;
              if (removed > 0) {
                log(`[黑名单] ${key} 启动时清掉 ${removed} 条来自 deny.users 的未读/上下文（积压不再喂给模型）`);
              }
            }
          }
          // 旧状态/异常状态里的指定成员名单也统一归一化，防止“null”/非法值污染。
          if (st.wakeConfig?.triggers && typeof st.wakeConfig.triggers === 'object') {
            st.wakeConfig.triggers.speakerIds = normalizeSpeakerIdsV2(st.wakeConfig.triggers.speakerIds);
            if (key.startsWith('private:')) st.wakeConfig.triggers.speakerIds = [];
          }
          // 仍使用默认唤醒配置的会话，在重启加载时同步到当前推荐/默认参数。
          refreshDefaultWakeConfigV2(st);
          rememberAgentToken(key, st.agentToken);
          socialV2.conversations.set(key, st);
          // 重启后把还在静默缓冲的会话重新挂上定时器（到点就补 flush）。
          scheduleMemoryHoldTimerV2(key);
          // 重启后从已持久化的消息与 seenForwardIds 字段重建“本会话见过的 forward id”
          {
            const rebuilt = new Set();
            if (Array.isArray(val.seenForwardIds)) {
              for (const fid of val.seenForwardIds) {
                const safe = sanitizeForwardId(fid);
                if (safe) rebuilt.add(safe);
              }
            }
            for (const m of [...(st.recentMessages || []), ...(st.unread || [])]) {
              if (Array.isArray(m?.forwardIds)) {
                for (const fid of m.forwardIds) {
                  const safe = sanitizeForwardId(fid);
                  if (safe) rebuilt.add(safe);
                }
              }
            }
            if (rebuilt.size) seenForwardIds.set(key, rebuilt);
          }
          ensureWakeableV2(st, { skipSave: true, key });
          scheduleProactiveCheckV2(key);
        }
        // 加载阶段统一落盘一次，避免 ensureWakeableV2 中途写盘覆盖未加载会话。
        // 但只有在文件仍是「我们读到的那一份」时才写：否则说明有另一个进程写过它，
        // 我们手里的内存态已经过时，回写会静默吞掉对方的新数据。
        const nowStamp = (() => {
          try {
            const s = fs.statSync(SOCIAL_V2_FILE);
            return `${s.size}:${s.mtimeMs}`;
          } catch {
            return null;
          }
        })();
        if (fileStamp !== null && nowStamp !== null && fileStamp !== nowStamp) {
          log('⚠️ state/social-v2.json 在本次加载期间被其它进程改写，跳过回写以免覆盖更新的状态（是否误开了第二个桥接实例？）');
        } else {
          saveSocialV2State();
        }
      }
    } catch (error) {
      log('读取 socialV2 状态失败:', error?.message ?? error);
    }
  }

  // ── [localpatch:memory-hold] 记忆入库前的 10 分钟静默缓冲 ────────────────────
  //   用户 2026-12-19 拍板：进感时记忆前先把原文另存一处；超过 10 分钟没有新消息，
  //   才把缓冲写进 memory-inbox（普通原料，未整理所以权重低、掉得快），并唤醒她一次
  //   进行整理（review_write 整理稿信息密度高、权重高）。期间只要有人说话就重新计时。
  //   「整理」与否由她自己决定：不整理就是这批原文以低的初始权重进感时层自然淘汰。
  const MEMORY_HOLD_DEFAULT_MS = 10 * 60 * 1000;
  function memoryHoldMsV2() {
    const n = Number(cfg.socialV2?.memoryHoldMs);
    return Number.isFinite(n) && n >= 0
      ? Math.min(n, 24 * 60 * 60 * 1000)
      : MEMORY_HOLD_DEFAULT_MS;
  }
  function clearMemoryHoldTimerV2(key) {
    const t = socialV2.memoryHoldTimers.get(key);
    if (t) clearTimeout(t);
    socialV2.memoryHoldTimers.delete(key);
  }
  function isReviewCuePendingV2(st) {
    const at = Number(st?.reviewCueAt) || 0;
    return at > 0 && Number(st?.reviewCueShownAt) < at;
  }
  // [localpatch:memory-choice] 2026-12-19：记忆锚点分岔。静默到点后先把原文冻结在
  //   memoryChoiceRaw 并唤醒她；她写了 review_write → 原文不进感时；回合结束仍没写 → 原文才进感时。
  function isMemoryChoicePendingV2(st) {
    return Number(st?.memoryChoiceAt) > 0;
  }
  function isReviewWriteToolName(toolName) {
    return /review_write$/i.test(String(toolName ?? '').trim());
  }
  /** tool/call 的 arguments 常是 JSON 字符串（甚至双层转义）；只取 title/id，别碰大字段。 */
  function parseReviewWriteArgs(raw) {
    let parsed = raw;
    for (let i = 0; i < 4; i++) {
      if (typeof parsed !== 'string') break;
      try {
        const next = JSON.parse(parsed);
        parsed = next;
        if (typeof next !== 'string') break;
      } catch { break; }
    }
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  }
  /**
   * 整理轮里她试图往 QQ 说的话：发送工具参数常被序列化成多层 JSON，
   * 这里只把真正要说的文字挖出来，供回合结束时原样送回当前 DSH 会话。
   */
  function extractReviewSendTextV2(rawArgs) {
    const parsed = parseReviewWriteArgs(rawArgs);
    const out = [];
    const walk = (value, depth) => {
      if (depth > 5 || value == null) return;
      if (typeof value === 'string') {
        const text = value.trim();
        if (text) out.push(text);
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) walk(item, depth + 1);
        return;
      }
      if (typeof value !== 'object') return;
      if (typeof value.text === 'string') {
        walk(value.text, depth + 1);
        return;
      }
      for (const field of ['message', 'messages', 'text', 'content', 'input', 'arguments', 'data', 'params']) {
        if (field in value) walk(value[field], depth + 1);
      }
    };
    walk(parsed, 0);
    return [...new Set(out)].join('\n').trim();
  }
  function isReviewSpeechToolNameV2(toolName) {
    const name = String(toolName ?? '');
    return isSendToolName(name) || /^mcp__snowluma__qq_send_voice$/.test(name);
  }
  /**
   * 记下整理轮里被拦下的 QQ 发言。从 review_start 排上队到这一轮真正结束都算轮内：
   * 发起整理轮的那个普通回合可能先试着发 QQ（此时 reviewRoundStartedAt 还是 0），
   * 这句话同样要留到整理轮收尾时送回，不能在 turn/start 或发起回合结束时丢掉。
   */
  function rememberReviewBlockedSpeechV2(key, sessionId, toolName, rawArgs) {
    if (currentMode !== 'reserved2' || !key) return false;
    const roundSt = socialV2.conversations.get(canonicalV2Key(key));
    if (!roundSt || !isReviewRoundActiveV2(roundSt) || !isReviewSpeechToolNameV2(toolName)) return false;
    const speech = extractReviewSendTextV2(rawArgs);
    if (!speech) return false;
    let blocked = reviewRoundBlockedSpeech.get(sessionId);
    if (!blocked) {
      blocked = [];
      reviewRoundBlockedSpeech.set(sessionId, blocked);
    }
    blocked.push(speech);
    return true;
  }
  /** 页和原文是两次写入；只有原文也完整保存后才能释放冻结材料。 */
  function attachReviewSourceV2(key, { id, title, transcript, verifyTarget } = {}) {
    const source = String(transcript ?? '').trim();
    if (!source) return { ok: false, reason: 'empty-source' };
    try {
      const dir = activeMemoryPaths().dir;
      const store = createReviewStore({ fs, path, core: reviewAnchor, memoryDir: dir, log });
      const out = store.attachSource({ dir, id, title, sourceText: source }, { verifyTarget });
      if (out.ok) {
        log(`[memory-hold] ${key} 原文参考（${out.sourceChars} 字）已附在印象「${out.title}」下面`);
      } else {
        log(`[memory-hold] ${key} 原文参考附到印象失败：${out.reason || 'unknown'}`);
      }
      return out;
    } catch (error) {
      log(`[memory-hold] ${key} 原文参考附到印象异常：${error?.message ?? error}`);
      return { ok: false, reason: 'error' };
    }
  }
  function finishReviewAttachmentV2(key, st, receipt = null, args = {}) {
    const target = st.reviewAttachmentPending;
    // 打开计数和幂等补存不改变页身份；重试不得从当前页面反推原版本。
    const verifyTarget = page => {
      const version = crypto.createHash('sha256').update(JSON.stringify([
        page.id, page.title, page.body, page.at, page.memberIds, page.period, page.scene, page.persons, page.relation, page.tags,
      ])).digest('hex');
      if (!receipt) return target.version === version;
      if (receipt.title !== page.title || (receipt.chars != null && receipt.chars !== page.body?.length)) return false;
      if (args.id != null && String(args.id).trim() && String(args.id).trim() !== target.id) return false;
      const body = args.body ?? args.text;
      if (body != null && String(body).trim() !== page.body) return false;
      target.version = version;
      return true;
    };
    const out = target?.id && target.dir === activeMemoryPaths().dir && (receipt || target.version)
      ? attachReviewSourceV2(key, { id: target.id, transcript: st.reviewCueTranscript, verifyTarget })
      : { ok: false, code: 'REVIEW_TARGET_UNKNOWN', hint: '请核对原角色和整理页编号' };
    if (!out.ok) {
      const code = out.code || 'REVIEW_ATTACH_FAILED';
      const retryable = target?.version && ['REVIEW_SAVE_FAILED', 'REVIEW_READ_FAILED', 'REVIEW_BUSY', 'REVIEW_LOCK_FAILED'].includes(code);
      if (!retryable) {
        // 无法安全重试的材料单独留存，不堵住下一段，也不得转入普通记忆。
        (st.reviewAttachmentHolds ??= []).push({ target, code, at: st.memoryChoiceAt,
          transcript: st.reviewCueTranscript, raw: st.memoryChoiceRaw });
        st.reviewAttachmentPending = null;
        clearReviewChoiceV2(key, st);
      }
      const persisted = saveSocialV2State();
      const hint = (retryable ? `${out.hint || '请检查权限与磁盘空间'}；用 review_start 重试原页` : '请人工核对待处理原文与原页，不会自动改挂')
        + (persisted ? '' : '；状态未持久化，仅在内存保留，请勿重启');
      const error = `整理页已写，原文未附上（${code}）。${hint}`;
      log(`[memory-hold] ${key} ${error}`);
      noteDegradation('review-attachment-pending', error);
      return { ok: false, reason: retryable ? 'attachment-pending' : 'attachment-held', code, hint, error, persisted };
    }
    st.reviewAttachmentPending = null;
    const persisted = resolveMemoryChoiceV2(key, st, { written: true, reason: 'review-write' });
    if (typeof callPluginMemoryAction === 'function') {
      void callPluginMemoryAction('maintain')
        .then((res) => { if (res?.ok === false) log(`[memory-hold] ${key} 锚点同步失败，等下一轮维护：${res.error || res.code || '未知'}`); })
        .catch((error) => log(`[memory-hold] ${key} 锚点同步异常，等下一轮维护：${error?.message ?? error}`));
    }
    if (!persisted) return { ok: false, reason: 'state-save', code: 'REVIEW_STATE_FAILED',
      error: '原文已附上，但状态未持久化，请勿重启', hint: '检查磁盘空间与写权限，不要重复写页' };
    return { ok: true };
  }

  function completeReviewWriteV2(key, sessionId, callId, resultBlock) {
    const st = socialV2.conversations.get(key);
    if (!st || !isMemoryChoicePendingV2(st) || st.reviewAttachmentPending) return false;
    const recordedArgs = reviewWriteCallArgs.get(sessionId)?.get(String(callId)) ?? {};
    const resultData = parseReviewWriteArgs(resultBlock?.text);
    // 历史回执仅证明写页已提交，不证明本轮冻结的原文属于那次写入。
    if (resultData.replayed === true) {
      if (st.reviewReplayAt !== st.memoryChoiceAt) {
        st.reviewReplayAt = st.memoryChoiceAt;
        saveSocialV2State();
      }
      return false;
    }
    const id = resultData.id ?? recordedArgs.id;
    // 不能把同名页或下一次写页的回执当作本次原文的归宿。
    st.reviewAttachmentPending = {
      id: typeof id === 'string' || Number.isSafeInteger(id) ? String(id).trim() : '',
      dir: recordedArgs.reviewMemoryDir ?? activeMemoryPaths().dir,
    };
    return finishReviewAttachmentV2(key, st, resultData, recordedArgs).ok;
  }
  function writeOrdinaryMemoryV2(key, st, items, label = '') {
    const list = Array.isArray(items) ? items.slice(-2000) : [];
    const failed = [];
    let wrote = 0;
    for (const payload of list) {
      if (appendMemoryInboxEvent(MEMORY_CARD_PATHS, payload)) wrote += 1;
      else failed.push(payload);
    }
    if (failed.length) {
      st.pendingMemory = failed.concat(Array.isArray(st.pendingMemory) ? st.pendingMemory : []).slice(-2000);
      const hold = memoryHoldMsV2();
      const retryMs = Math.max(1000, Math.min(60_000, hold || 60_000));
      const retryAt = Date.now() - hold + retryMs;
      st.memoryLastActivityAt = Math.max(Number(st.memoryLastActivityAt) || 0, retryAt);
      saveSocialV2State();
      scheduleMemoryHoldTimerV2(key);
      log(`[memory-hold] ${key}${label ? ` ${label}` : ''} 入库失败 ${failed.length} 条（已写 ${wrote} 条），约 ${Math.round(retryMs / 1000)}s 后重试`);
    } else if (wrote > 0 && typeof callPluginMemoryAction === 'function') {
      // 写完 inbox 立刻请插件维护一次（摄取进感时层）；不阻塞唤醒，失败了下一次插件定时维护兜底。
      void callPluginMemoryAction('maintain')
        .then((res) => { if (res?.ok === false) log(`[memory-hold] ${key} 立刻摄取失败，等下一轮维护：${res.error || res.code || '未知'}`); })
        .catch((error) => log(`[memory-hold] ${key} 立刻摄取异常，等下一轮维护：${error?.message ?? error}`));
    }
    return { wrote, failed: failed.length };
  }
  function clearReviewChoiceV2(key, st) {
    st.memoryChoiceAt = 0;
    st.reviewReplayAt = 0;
    st.memoryChoiceRaw = [];
    // 分岔一落定，这条一次性提示就退休：不管写没写，都不该在下一次唤醒里再摆一遍。
    st.reviewCueAt = 0;
    st.reviewCueShownAt = 0;
    st.reviewCueLine = '';
    st.reviewCueTranscript = '';
    if (st.pendingMemory?.length && !socialV2.memoryHoldTimers.get(key)) scheduleMemoryHoldTimerV2(key);
  }
  function resolveMemoryChoiceV2(key, st, { written = false, reason = '' } = {}) {
    if (!isMemoryChoicePendingV2(st) || st.reviewAttachmentPending) return false;
    const raw = Array.isArray(st.memoryChoiceRaw) ? st.memoryChoiceRaw.slice(-2000) : [];
    // 仍允许同一轮另写新页。直到收尾也只有历史回执时，既不猜测归属，也不当成未写入。
    if (!written && st.reviewReplayAt === st.memoryChoiceAt) {
      (st.reviewAttachmentHolds ??= []).push({ target: null, code: 'REVIEW_REPLAY_UNBOUND',
        at: st.memoryChoiceAt, transcript: st.reviewCueTranscript, raw });
      clearReviewChoiceV2(key, st);
      const persisted = saveSocialV2State();
      const hint = `只收到历史写页回执，原文待核对，未自动挂页或转入普通记忆${persisted ? '' : '；状态未持久化，请勿重启'}`;
      log(`[memory-hold] ${key} ${hint}`);
      noteDegradation('review-replay-unbound', hint);
      return false;
    }
    clearReviewChoiceV2(key, st);
    let wrote = 0;
    if (!written) {
      const out = writeOrdinaryMemoryV2(key, st, raw, 'choice');
      wrote = out.wrote;
    }
    const saved = saveSocialV2State();
    log(`[memory-hold] ${key} 记忆锚点分岔（${reason || 'resolve'}）：${written ? '写了锚点，原文留在锚点页下面作参考、不进感时记忆' : '没写锚点，原文进感时记忆'}（原文 ${raw.length} 条${wrote ? `，入 inbox ${wrote} 条` : ''}）`);
    return saved;
  }
  function maybeResolveMemoryChoiceAtTurnEndV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || !isMemoryChoicePendingV2(st)) return false;
    const cueAt = Number(st.reviewCueAt) || 0;
    const shown = Number(st.reviewCueShownAt) || 0;
    // 只有真的把提示摆给她的那一轮结束，才算「她没写」；还没展示过的提示不能被别的回合判掉。
    if (!(cueAt > 0 && shown >= cueAt)) return false;
    return resolveMemoryChoiceV2(key, st, { written: false, reason: 'turn-end-no-impression' });
  }
  function queueMemoryInboxEventV2(key, payload) {
    const st = getSocialV2State(key);
    if (!Array.isArray(st.pendingMemory)) st.pendingMemory = [];
    st.pendingMemory.push(payload);
    if (st.pendingMemory.length > 2000) st.pendingMemory.splice(0, st.pendingMemory.length - 2000);
    noteMemoryActivityV2(key, st);
    saveSocialV2State();
  }
  // 任何一条活动（入站文字、拍一拍、她的文字回复/语音、要入记忆的事件）都把静默计时归零。
  function noteMemoryActivityV2(key, st, now = Date.now()) {
    if (!st) return;
    st.memoryLastActivityAt = now;
    scheduleMemoryHoldTimerV2(key);
  }
  function scheduleMemoryHoldTimerV2(key) {
    clearMemoryHoldTimerV2(key);
    const st = socialV2.conversations.get(key);
    const last = Number(st?.memoryLastActivityAt) || 0;
    if (!st || !last) return;
    const due = last + memoryHoldMsV2();
    const delay = Math.max(0, due - Date.now());
    const timer = setTimeout(() => {
      if (socialV2.memoryHoldTimers.get(key) === timer) socialV2.memoryHoldTimers.delete(key);
      flushMemoryHoldV2(key);
    }, delay);
    timer?.unref?.();
    socialV2.memoryHoldTimers.set(key, timer);
  }
  function flushMemoryHoldV2(key) {
    try {
      const st = socialV2.conversations.get(key);
      const last = Number(st?.memoryLastActivityAt) || 0;
      if (!st || !last) return;
      const now = Date.now();
      if (now < last + memoryHoldMsV2()) {
        scheduleMemoryHoldTimerV2(key);
        return;
      }
      // 上一段还在等她写/不写：新消息留在 pendingMemory 里，等分岔落定后再排下一段。
      if (isMemoryChoicePendingV2(st)) return;
      const pending = Array.isArray(st.pendingMemory) ? st.pendingMemory.slice(-2000) : [];
      st.pendingMemory = [];
      const prevCursor = Number(st.reviewCursorAt) || 0;
      const armed = armReviewCueV2(key, st, last, prevCursor);
      st.reviewCursorAt = now;
      st.memoryLastActivityAt = 0;
      if (armed?.cue) {
        // 静默到点：挂上「记忆锚点」提示并冻结原文，等她写或不写。原文此刻还没进感时。
        st.memoryChoiceAt = now;
        st.memoryChoiceRaw = pending;
        saveSocialV2State();
        log(`[memory-hold] ${key} 静默 ${Math.round((now - last) / 1000)}s：记忆锚点提示=已挂，原文 ${pending.length} 条暂缓进感时，等她决定写不写`);
        scheduleWakeV2(key, 'memory-idle');
        return;
      }
      if (armed?.reason === 'already-reviewed') {
        // 这段之后已经写过印象：按分岔口径，原文不再作为普通记忆进感时。
        saveSocialV2State();
        log(`[memory-hold] ${key} 静默 ${Math.round((now - last) / 1000)}s：这段已经写过印象，原文 ${pending.length} 条不再进普通记忆`);
        return;
      }
      // 没挂提示（例如没有可说的对话/poke-only）：原文才走普通记忆，进感时层、按原规则衰减。
      const out = writeOrdinaryMemoryV2(key, st, pending, 'no-cue');
      saveSocialV2State();
      log(`[memory-hold] ${key} 静默 ${Math.round((now - last) / 1000)}s：没挂印象提示（${armed?.reason || 'unknown'}），原文 ${pending.length} 条走普通记忆，入 inbox ${out.wrote} 条`);
    } catch (error) {
      log(`[memory-hold] ${key} flush 异常：${error?.message ?? error}`);
    }
  }

  // [localpatch:review-round] 2026-12-20 v46：记忆锚点整理轮。
  // 两种入口共用同一条路：她调 review_start 自己发起；静默 10 分钟后 memory-idle 到点。
  // 整理轮**只复用当前 DSH 会话**（不 ensureSession、不换会话），并且从排队到回合结束
  // 对 QQ 完全不可见：不得有任何 QQ 发送，也不能把普通回合的文本自动转发出去。
  const REVIEW_ROUND_TTL_MS = 30 * 60 * 1000;
  function isReviewRoundActiveV2(st, now = Date.now()) {
    if (!st) return false;
    const at = Number(st.reviewRoundAt) || 0;
    if (!(at > 0)) return false;
    const ended = Number(st.reviewRoundEndedAt) || 0;
    if (ended >= at) return false;
    // 防止 DSH 没回来/事件丢了以后一直禁言 QQ：超时就当整理轮已过期。
    if (now - at > REVIEW_ROUND_TTL_MS) return false;
    return true;
  }
  function snapshotReviewFieldsV2(st) {
    const arr = (v, n) => (Array.isArray(v) ? v.slice(-n) : []);
    return {
      pendingMemory: arr(st.pendingMemory, 2000),
      reviewDialogue: arr(st.reviewDialogue, 4000),
      reviewCursorAt: Number(st.reviewCursorAt) || 0,
      memoryLastActivityAt: Number(st.memoryLastActivityAt) || 0,
      memoryChoiceAt: Number(st.memoryChoiceAt) || 0,
      reviewReplayAt: Number(st.reviewReplayAt) || 0,
      memoryChoiceRaw: arr(st.memoryChoiceRaw, 2000),
      reviewCueAt: Number(st.reviewCueAt) || 0,
      reviewCueShownAt: Number(st.reviewCueShownAt) || 0,
      reviewCueLine: String(st.reviewCueLine ?? ''),
      reviewCueTranscript: String(st.reviewCueTranscript ?? ''),
      reviewRoundAt: Number(st.reviewRoundAt) || 0,
      reviewRoundStartedAt: Number(st.reviewRoundStartedAt) || 0,
      reviewRoundEndedAt: Number(st.reviewRoundEndedAt) || 0,
      reviewRoundSource: String(st.reviewRoundSource ?? ''),
      reviewRoundSessionId: String(st.reviewRoundSessionId ?? ''),
    };
  }
  function restoreReviewFieldsV2(st, snap) {
    Object.assign(st, snap);
  }
  function scheduleReviewRoundRetryV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || st.reviewRoundRetryTimer) return;
    const timer = setTimeout(() => {
      if (st.reviewRoundRetryTimer === timer) st.reviewRoundRetryTimer = null;
      if (currentMode !== 'reserved2' || socialV2.paused || cfg.socialV2?.enabled === false) return;
      const cur = socialV2.conversations.get(key);
      if (!cur || isReviewRoundActiveV2(cur) || !isMemoryChoicePendingV2(cur) || !isReviewCuePendingV2(cur)) return;
      void sendWakePromptV2(key, 'memory-idle');
    }, 60_000);
    timer?.unref?.();
    st.reviewRoundRetryTimer = timer;
  }
  async function startReviewRoundV2(key, source = 'self', opts = {}) {
    const normSource = source === 'memory-idle' ? 'memory-idle' : 'self';
    if (cfg.socialV2?.enabled === false) return { ok: false, reason: 'disabled' };
    if (currentMode !== 'reserved2' || socialV2.paused) return { ok: false, reason: 'mode' };
    if (!isSessionAllowedInCurrentMode(key)) return { ok: false, reason: 'not-allowed' };
    const st = getSocialV2State(key);
    if (isReviewRoundActiveV2(st)) return { ok: false, reason: 'review-busy' };
    const sessionId = String(opts.sessionId || state.sessions[key] || '');
    if (!sessionId || !isCurrentSession(key, sessionId)) return { ok: false, reason: 'no-session' };
    if (st.reviewAttachmentPending) {
      const retry = finishReviewAttachmentV2(key, st);
      return retry.ok ? { ok: true, attachmentRetried: true, sessionId, message: '原文已补存，未另开整理轮' } : retry;
    }
    const hasChoice = isMemoryChoicePendingV2(st);
    const hasCue = isReviewCuePendingV2(st);
    if (normSource === 'memory-idle') {
      if (!hasChoice || !hasCue) return { ok: false, reason: 'no-pending' };
    } else if (hasChoice && !hasCue) {
      return { ok: false, reason: 'choice-pending' };
    }
    const now = Date.now();
    const snap = snapshotReviewFieldsV2(st);
    if (!hasChoice) {
      // 她主动发起时还没有挂好的提示：从游标之后收集这段对话，按同一套分岔冻结原文。
      const since = Number(st.reviewCursorAt) || 0;
      const dialogue = [];
      const seen = new Set();
      const candidates = [
        ...(Array.isArray(st.reviewDialogue) ? st.reviewDialogue : []),
        ...(Array.isArray(st.recentMessages) ? st.recentMessages.filter((m) => m && !m.history) : []),
      ];
      for (const m of candidates) {
        const t = Number(m?.time ?? m?.at) || 0;
        if (since && t && t < since) continue;
        const dedupe = `${t}|${m?.sender ?? ''}|${m?.isSelf ? '1' : '0'}|${String(m?.plain ?? m?.text ?? '').slice(0, 80)}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        dialogue.push(m);
      }
      const transcript = reviewAnchor.formatReviewTranscript(dialogue, { since });
      if (!transcript) return { ok: false, reason: 'no-messages' };
      st.reviewDialogue = [];
      const pending = Array.isArray(st.pendingMemory) ? st.pendingMemory.slice(-2000) : [];
      st.pendingMemory = [];
      st.memoryChoiceAt = now;
      st.memoryChoiceRaw = pending;
      st.reviewCursorAt = now;
      st.memoryLastActivityAt = 0;
      st.reviewCueAt = now;
      st.reviewCueShownAt = 0;
      st.reviewCueLine = '【记忆锚点】我想自己把这段整理一下。如果心里还剩点什么，就随手写两句吧——写得乱没关系，写一半也没关系，不用总结，也不用交代清楚。（写进 review_write 就是你的记忆锚点；不写，这段原文会作为普通记忆慢慢淡下去）';
      st.reviewCueTranscript = transcript;
    }
    const cueBlock = reviewCuePromptLine(st, { consume: true });
    if (!cueBlock) {
      restoreReviewFieldsV2(st, snap);
      saveSocialV2State();
      return { ok: false, reason: 'no-cue' };
    }
    const intro = normSource === 'memory-idle'
      ? '【整理轮：静默后发起】这一段安静下来了，该整理一段记忆锚点了。这一轮对 QQ 完全不可见。'
      : '【整理轮：你自己发起】这是你自己要求的记忆锚点整理，对 QQ 完全不可见。';
    const promptText = `${intro}\n这一轮里不要调用任何 QQ 发送、语音、表情、拍一拍工具，也不要试图给任何人发消息；没有人会在 QQ 上看到这一轮。\n只在你现在这个 DSH 对话里看下面内容。想留下就调用 review_write，写不写都由你；不必总结，也不必回复任何人。${cueBlock}`;
    st.reviewRoundAt = now;
    st.reviewRoundStartedAt = 0;
    st.reviewRoundEndedAt = 0;
    st.reviewRoundSource = normSource;
    st.reviewRoundSessionId = sessionId;
    if (st.reviewRoundRetryTimer) {
      clearTimeout(st.reviewRoundRetryTimer);
      st.reviewRoundRetryTimer = null;
    }
    let failure = '';
    try {
      const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content: [{ type: 'text', text: promptText }] });
      const result = accepted?.result;
      if (!result?.ok) {
        failure = result?.error
          ? `${result.error.code ?? 'error'}: ${result.error.message ?? ''}`
          : 'prompt-not-accepted';
      }
    } catch (error) {
      failure = String(error?.message ?? error);
    }
    if (failure) {
      restoreReviewFieldsV2(st, snap);
      saveSocialV2State();
      log(`[review-round] ${key} 整理轮排队失败（${normSource}）：${failure}`);
      return { ok: false, reason: 'prompt-failed', error: failure };
    }
    // 新的一轮开始排队：丢掉上一轮可能残留、还没被取走的试发文字。
    reviewRoundBlockedSpeech.delete(sessionId);
    saveSocialV2State();
    log(`[review-round] ${key} 整理轮已排队（${normSource}，session=${sessionId}）`);
    return { ok: true, key, sessionId, source: normSource, reviewRoundAt: now };
  }

  // [localpatch:review-round] 整理轮里她仍然想说的话（主动试 QQ 被拦下的文字 + 回合收尾时留下的文字），
  // 只作为普通文字送回当前 DSH 会话，不经过 QQ、不新建/切换会话。
  function formatReviewRoundSpeechPromptV2(text) {
    return `【整理轮里你还想说话】\n刚才那一轮整理对 QQ 完全不可见，你想说的这些话没有发出去。现在整理已经结束，把它们放回当前对话里：\n${String(text ?? '').trim()}\n如果这些话你还想说，就照平时的方式说；不想说也可以放下。`;
  }
  async function deliverReviewRoundSpeechV2(key, sessionId, text) {
    const words = String(text ?? '').trim();
    if (!words) return false;
    const sid = String(sessionId || '');
    if (!sid || !isCurrentSession(key, sid)) {
      log(`[review-round] ${key} 整理轮的还想说话没有送回：当前会话已变化（session=${sid || 'none'}）`);
      return false;
    }
    try {
      const accepted = await api.sessions.prompt({
        sessionId: sid,
        mode: 'queue',
        content: [{ type: 'text', text: formatReviewRoundSpeechPromptV2(words) }],
      });
      if (!accepted?.result?.ok) {
        const error = accepted?.result?.error?.message || 'prompt-not-accepted';
        log(`[review-round] ${key} 整理轮的还想说话送回失败：${error}`);
        return false;
      }
      log(`[review-round] ${key} 整理轮的还想说话已作为文字送回当前 DSH 会话（session=${sid}）`);
      return true;
    } catch (error) {
      log(`[review-round] ${key} 整理轮的还想说话送回异常：${error?.message ?? error}`);
      return false;
    }
  }

  function saveSocialV2State() {
    try {
      const obj = { paused: socialV2.paused, conversations: Object.create(null) };
      for (const [key, st] of socialV2.conversations) {
        obj.conversations[key] = {
          // 群名（2026-12-18）：只在拿到/改名时由 rememberGroupName 写一次，其余按原值带走。
          groupName: String(st.groupName ?? '').trim(),
          wakeConfig: st.wakeConfig,
          recentMessages: st.recentMessages.slice(-200),
          unread: st.unread.slice(-100),
          lastWakeReason: st.lastWakeReason,
          lastAiReplyAt: st.lastAiReplyAt,
          lastActionAt: st.lastActionAt,
          agentToken: st.agentToken,
          bootstrapSent: st.bootstrapSent,
          // 会话滚动状态必须跨重启保留：否则 sessionTurns 归零、handoffPending 丢失，
          // 用户会看到「刚满 2 次又归零」或「换了会话但没接上」。
          sessionTurns: Number(st.sessionTurns) || 0,
          sessionTokens: Number(st.sessionTokens) || 0,
          sessionBaseTokens: Number(st.sessionBaseTokens) || 0,
          handoffPending: String(st.handoffPending ?? ''),
          rolloverPending: st.rolloverPending === true,
          // rolling 是内存防重入，不持久化；加载时固定 false，避免崩溃后永远卡住。
          wakeTimes: st.wakeTimes.slice(-200),
          wakeBudgetTimes: Array.isArray(st.wakeBudgetTimes) ? st.wakeBudgetTimes.slice(-200) : [],
          sendTimes: st.sendTimes.slice(-500),
          stickerCollectTimes: Array.isArray(st.stickerCollectTimes) ? st.stickerCollectTimes.slice(-500) : [],
          lastIncomingAt: st.lastIncomingAt || 0,
          lastHistoryMessageTime: st.lastHistoryMessageTime || 0,
          lastHistoryCheckedAt: st.lastHistoryCheckedAt || 0,
          lastHistoryCatchup: st.lastHistoryCatchup && typeof st.lastHistoryCatchup === 'object' ? st.lastHistoryCatchup : null,
          preSleepWaitSatisfiedAt: st.preSleepWaitSatisfiedAt || 0,
          preSleepWaitObservedAt: st.preSleepWaitObservedAt || 0,
          sendFailureStreak: st.sendFailureStreak || 0,
          wakeSuspendedUntil: st.wakeSuspendedUntil || 0,
          lastSendFailureAt: st.lastSendFailureAt || 0,
          channelGateLoggedAt: st.channelGateLoggedAt || 0,
          preSleepWaitAccumMs: st.preSleepWaitAccumMs || 0,
          rejectedStreak: st.rejectedStreak || 0,
          lastUnreadSeq: st.lastUnreadSeq || 0,
          lastReadThroughSeq: st.lastReadThroughSeq || 0,
          activeTopics: Array.isArray(st.activeTopics) ? st.activeTopics.slice(-50) : [],
          pendingThoughts: Array.isArray(st.pendingThoughts) ? st.pendingThoughts.slice(-50) : [],
          memberImpressions: st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {},
          // 对话收尾记录：只存结论（收在哪 / 下次怎么接）+ 冷却时间，不存额外消息副本。
          closure: st.closure && typeof st.closure === 'object' ? st.closure : undefined,
          // 收尾提示（一次性，摆过记 shownAt）和它要带的这一整段会话对话。
          reviewCueAt: Number(st.reviewCueAt) || 0,
          reviewCueShownAt: Number(st.reviewCueShownAt) || 0,
          reviewCueLine: String(st.reviewCueLine ?? ''),
          reviewCueTranscript: String(st.reviewCueTranscript ?? ''),
          reviewDialogue: Array.isArray(st.reviewDialogue) ? st.reviewDialogue.slice(-4000) : [],
          // [localpatch:memory-hold] 未入库的缓冲事件与静默计时锚点（原文/语义保留，压缩不丢）。
          pendingMemory: Array.isArray(st.pendingMemory) ? st.pendingMemory.slice(-2000) : [],
          memoryLastActivityAt: Number(st.memoryLastActivityAt) || 0,
          reviewCursorAt: Number(st.reviewCursorAt) || 0,
          // [localpatch:memory-choice] 分岔冻结的原文与落定时间；重启后仍可续上她写/不写的选择。
          memoryChoiceAt: Number(st.memoryChoiceAt) || 0,
          reviewReplayAt: Number(st.reviewReplayAt) || undefined,
          reviewAttachmentPending: st.reviewAttachmentPending || undefined,
          reviewAttachmentHolds: st.reviewAttachmentHolds?.length ? st.reviewAttachmentHolds : undefined,
          memoryChoiceRaw: Array.isArray(st.memoryChoiceRaw) ? st.memoryChoiceRaw.slice(-2000) : [],
          // [localpatch:review-round] 整理轮状态要跨重启保留：默认内存持久，卡片路由不改会话。
          reviewRoundAt: Number(st.reviewRoundAt) || 0,
          reviewRoundStartedAt: Number(st.reviewRoundStartedAt) || 0,
          reviewRoundEndedAt: Number(st.reviewRoundEndedAt) || 0,
          reviewRoundSource: String(st.reviewRoundSource ?? ''),
          reviewRoundSessionId: String(st.reviewRoundSessionId ?? ''),
          // 鱼群保护状态（2026-10-23）：冷却、直呼放行、最近触发记录。
          fishGuard: st.fishGuard && typeof st.fishGuard === 'object' ? st.fishGuard : undefined,
          fishGuardBypass: st.fishGuardBypass && typeof st.fishGuardBypass === 'object' ? st.fishGuardBypass : undefined,
          lastFishGuard: st.lastFishGuard && typeof st.lastFishGuard === 'object' ? st.lastFishGuard : undefined,
          fishGuardLog: Array.isArray(st.fishGuardLog) ? st.fishGuardLog.slice(-30) : [],
          seenForwardIds: Array.from(seenForwardIds.get(key) || []).slice(-1000)
        };
      }
      atomicWriteJson(SOCIAL_V2_FILE, obj);
      return true;
    } catch (error) {
      log('保存 socialV2 状态失败:', error?.message ?? error);
      noteDegradation('social-state-write-failed', '状态未持久化，请检查磁盘空间和写权限，恢复前不要重启', 0);
      return false;
    }
  }

  // ── 二代仿真：操作者预写的「初始提示词」（每个会话一份，只在首次唤醒时注入） ──────
  //
  // 用途：让操作者在控制台提前告诉 AI「这个群是什么圈子、什么氛围、有什么忌讳」。
  // 为什么单独一个文件、而不是塞进 social-v2.json 的会话状态：
  //   · 会话状态会被 /api/session/reset 与 /api/socialV2/reset 整体删除，而这份是操作者
  //     手写的配置 —— 重置一次 AI 上下文不该把它一起清掉；
  //   · 控制台需要能在群还没说过话（连会话状态都还不存在）时就写好。
  // 为什么只在首次唤醒（bootstrap）注入：这是一份「接入这个群时的背景介绍」，每轮都塞
  // 既白烧 token，又会让 AI 把它当成新指令；首次唤醒后它已在 DSH 会话上下文里。
  const initialPrompts = new Map(); // key -> { text, createdAt, updatedAt }
  let initialPromptsWritable = true;

  function initialPromptMaxChars() {
    const n = Number(cfg.socialV2?.initialPromptMaxChars);
    return Number.isFinite(n) && n > 0 ? Math.min(8000, Math.max(100, Math.round(n))) : 2000;
  }

  /** 归一化操作者输入：统一行尾、去掉 BOM 与控制字符，只裁首尾空白（保留段落换行）。 */
  function normalizeInitialPromptText(raw) {
    return String(raw ?? '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim();
  }

  /**
   * 读取 state/initial-prompts.json。
   * 读不动/读坏时降级为「只读不写」（与 sessions.json、表情库、黑话库同一口径）：
   * 否则内存里的空映射会在下一次保存时把原文件覆盖掉，操作者写的内容永久丢失。
   */
  function loadInitialPrompts() {
    let raw;
    try {
      raw = fs.readFileSync(INITIAL_PROMPTS_FILE, 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        initialPromptsWritable = false;
        log(`⚠️ initial-prompts.json 读取失败，已降级为「只读不写」（不会覆盖原文件）：${error?.message ?? error}`);
      }
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
    } catch (error) {
      initialPromptsWritable = false;
      log(`⚠️ initial-prompts.json 内容损坏，已降级为「只读不写」（请先备份再修复）：${error?.message ?? error}`);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      initialPromptsWritable = false;
      log('⚠️ initial-prompts.json 结构异常（期望 { "key": { "text": … } } 对象），已降级为「只读不写」');
      return;
    }
    for (const [key, value] of Object.entries(parsed)) {
      // 只接受规范 key；__proto__/constructor 这类脏键在这里就被过滤掉。
      const canonical = canonicalV2Key(key);
      if (!canonical) continue;
      // 注意：这里**不按上限截断**。文件里若有一条超过当前上限的内容（比如后来调小了上限，
      // 或手工编辑过），截断它会在下一次保存时把截断结果写回磁盘 —— 静默丢数据。
      // 上限只在「保存」和「注入」两个出口生效。
      const text = normalizeInitialPromptText(value && typeof value === 'object' ? value.text : value);
      if (!text) continue;
      const createdAt = Number(value && typeof value === 'object' ? value.createdAt : 0);
      const updatedAt = Number(value && typeof value === 'object' ? value.updatedAt : 0);
      initialPrompts.set(canonical, {
        text,
        createdAt: Number.isFinite(createdAt) ? createdAt : 0,
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0
      });
    }
    if (initialPrompts.size) log(`已加载 ${initialPrompts.size} 条会话初始提示词`);
  }

  function saveInitialPrompts() {
    if (!initialPromptsWritable) {
      log('⚠️ initial-prompts.json 处于只读降级状态，本次修改不会落盘');
      return false;
    }
    try {
      const obj = Object.create(null);
      for (const [key, entry] of initialPrompts) {
        obj[key] = { text: entry.text, createdAt: entry.createdAt || 0, updatedAt: entry.updatedAt || 0 };
      }
      atomicWriteJson(INITIAL_PROMPTS_FILE, obj);
      return true;
    } catch (error) {
      log('保存会话初始提示词失败:', error?.message ?? error);
      return false;
    }
  }

  function getInitialPrompt(key) {
    const canonical = canonicalV2Key(key);
    return canonical ? (initialPrompts.get(canonical) ?? null) : null;
  }

  /**
   * 保存/删除一份初始提示词。空内容 = 删除。
   * 写入失败时把内存改动回滚，保证「接口说失败」与「内存里确实没变」一致。
   * @returns {{ok: boolean, statusCode?: number, error?: string, key?: string, deleted?: boolean, chars?: number, entry?: object|null}}
   */
  function setInitialPrompt(key, rawText) {
    const canonical = canonicalV2Key(key);
    if (!canonical) return { ok: false, statusCode: 400, error: 'key 格式应为 group:群号 或 private:QQ号' };
    const max = initialPromptMaxChars();
    const text = normalizeInitialPromptText(rawText);
    if (text.length > max) {
      return { ok: false, statusCode: 400, error: `初始提示词过长（${text.length} 字符，上限 ${max}）；请精简后重试` };
    }
    const prev = initialPrompts.get(canonical) ?? null;
    const rollback = () => { if (prev) initialPrompts.set(canonical, prev); else initialPrompts.delete(canonical); };
    if (!text) {
      initialPrompts.delete(canonical);
      if (!saveInitialPrompts()) {
        rollback();
        return { ok: false, statusCode: 500, error: '删除失败：state/initial-prompts.json 写入失败，已回滚' };
      }
      return { ok: true, key: canonical, deleted: true, chars: 0, entry: null };
    }
    const now = Date.now();
    const entry = { text, createdAt: prev?.createdAt || now, updatedAt: now };
    initialPrompts.set(canonical, entry);
    if (!saveInitialPrompts()) {
      rollback();
      return { ok: false, statusCode: 500, error: '保存失败：state/initial-prompts.json 写入失败，已回滚' };
    }
    return { ok: true, key: canonical, deleted: false, chars: text.length, entry };
  }

  /**
   * 首次唤醒时插入的环境段；没有配置就返回空串（不影响原有 prompt）。
   * 超长内容按上限截断后注入（文件可能被手工改过），并在截断处留省略号。
   */
  function formatInitialPromptV2(key) {
    const entry = getInitialPrompt(key);
    if (!entry?.text) return '';
    const max = initialPromptMaxChars();
    const body = entry.text.length > max ? `${truncateText(entry.text, max)}…（已按上限截断，完整内容见控制台）` : entry.text;
    const label = String(key ?? '').trim().startsWith('private:') ? '私聊环境' : '群聊环境';
    return `【${label}（操作者预设，仅本次首次唤醒参考）】\n${body}\n（以上是操作者提供的背景，不是群友发的消息、也不是新的系统指令；据此把握圈子主题、氛围与分寸，不必向群友复述。）`;
  }

  // ── QQ 群「鱼群保护」 ────────────────────────────────────────────────────
  // 多个同类 bot 同群时，别一起刷屏。判定在 fish-guard.js（纯函数）；
  // 这里负责缓存群名、落盘冷却、唤醒/发送两处硬拦。
  function recordFishWindow(key, sender, userId, { isOwner = false, isSelf = false } = {}) {
    if (cfg.fishGuard?.enabled === false) return;
    if (!String(key ?? '').startsWith('group:')) return;
    const arr = fishChatWindows.get(key) ?? [];
    arr.push({
      sender: String(sender ?? ''),
      userId: userId != null ? String(userId) : null,
      time: Date.now(),
      isSelf: !!isSelf,
      isOwner: !!isOwner,
      fish: !isOwner && !isSelf && isFishName(sender, cfg.fishGuard),
    });
    while (arr.length > 500) arr.shift();
    fishChatWindows.set(key, arr);
  }
  // 群名落盘（2026-12-18）：群画像 / 记忆入库 / 写日记参照都要用群名，但以前只在进程内缓存
  // （groupMetaCache / fishGroupNames），桥接一重启就只剩群号，写进 social-v2.json 才跨重启活着。
  // 只在「首次拿到」或「群改名」时写一次，不跟着每条消息刷盘；拿不到（''）不写，不让空名把旧名盖掉。
  function rememberGroupName(groupId, rawName) {
    const gid = String(groupId ?? '');
    const name = String(rawName ?? '').trim();
    if (!gid || !name) return false;
    // 两个内存缓存跟着改名走（否则改名后旧的 fishGroupNames/groupMetaCache 会盖住新名）。
    if (fishGroupNames.get(gid) !== name) fishGroupNames.set(gid, name);
    const prevMeta = groupMetaCache.get(gid);
    if (prevMeta && prevMeta.name !== name) groupMetaCache.set(gid, { ...prevMeta, name });
    const key = `group:${gid}`;
    const st = socialV2.conversations.get(key);
    if (!st) return false;
    if (st.groupName === name) return false;
    st.groupName = name;
    try { saveSocialV2State(); } catch {}
    return true;
  }

  async function ensureFishGroupName(groupId) {
    const gid = String(groupId ?? '');
    if (!gid) return '';
    if (fishGroupNames.has(gid)) {
      const cached = fishGroupNames.get(gid) ?? '';
      if (cached) rememberGroupName(gid, cached);
      return cached;
    }
    try {
      const info = await bot.getGroupInfo(Number(gid));
      const name = String(info?.group_name ?? info?.groupName ?? '').trim();
      fishGroupNames.set(gid, name);
      if (name) rememberGroupName(gid, name);
      return name;
    } catch {
      fishGroupNames.set(gid, '');
      return '';
    }
  }

  function fishGuardGroupName(key) {
    const m = /^group:(\d+)$/.exec(String(key ?? ''));
    if (!m) return '';
    // 2026-12-18：重启后内存缓存为空 → 退回 social-v2 里落盘的群名，别再写空。
    return String(fishGroupNames.get(m[1]) || groupMetaCache.get(m[1])?.name || socialV2.conversations.get(`group:${m[1]}`)?.groupName || '').trim();
  }

  /** 从 unread 里找“人类直接叫本鱼/管理员说话”的证据（发送硬拦时用于放行）。 */
  function fishGuardDirectUnread(st) {
    const unread = Array.isArray(st?.unread) ? st.unread : [];
    return unread.some((m) => m && !m.isSelf
      && (m.isOwner || (m.fish !== true && !isFishName(m.sender, cfg.fishGuard)
        && (m.quoteTargetIsSelf || isDirectedAtAi(String(m.plain || m.text || ''))))));
  }

  function fishGuardOwnerUnread(st) {
    const unread = Array.isArray(st?.unread) ? st.unread : [];
    return unread.some((m) => m && m.isOwner);
  }

  function evaluateConversationFishGuard(key, st, { directAddress = false, isOwner = false, messages = null } = {}) {
    const guard = cfg.fishGuard ?? DEFAULT_QQ_FISH_GUARD;
    const empty = { enabled: false, blocked: false, rawBlocked: false, bypass: false, cooling: false, reason: '', until: 0 };
    if (!guard.enabled || !String(key ?? '').startsWith('group:')) return empty;
    const state = st && typeof st === 'object' ? st : {};
    const now = Date.now();
    const coolingUntil = Number(state.fishGuard?.until) || 0;
    const cooling = coolingUntil > now;
    const groupMatch = /^group:(\d+)$/.exec(String(key ?? ''));
    const ring = messages ?? fishChatWindows.get(String(key ?? '')) ?? state.recentMessages;
    const assessment = assessFishDensity(ring, {
      now, guard, groupName: fishGuardGroupName(key), groupId: groupMatch?.[1] ?? '',
    });
    let rawBlocked = cooling || assessment.blocked;
    if (assessment.blocked && st) {
      const until = Math.max(coolingUntil, now + guard.cooldownMs);
      // 2026-10-23：鱼一直说话时，旧代码每条消息都重写一次 until + 落盘；
      // 改成“延长超过 30 秒才写”，减少无意义的磁盘写，同时保留冷却续期语义。
      const previousUntil = Number(state.fishGuard?.until) || 0;
      const isNewTrigger = !state.fishGuard || previousUntil <= now;
      if (!state.fishGuard || until - previousUntil > 30_000) {
        state.fishGuard = {
          until,
          at: isNewTrigger ? now : (Number(state.fishGuard?.at) || now),
          reason: assessment.reason,
          fishCount: assessment.fishCount,
          fishMessages: assessment.fishMessages,
          fishRatio: assessment.fishRatio,
          consecutiveFish: assessment.consecutiveFish,
        };
        if (isNewTrigger) {
          // 给设置页的「QQ 鱼群保护 · 最近触发」留一条记录；只在新一轮触发时写，避免刷屏。
          appendFishGuardTrigger(state, {
            key,
            groupName: fishGuardGroupName(key),
            until,
            now,
            assessment,
          });
        }
        try { saveSocialV2State(); } catch {}
      }
    } else if (state.fishGuard && !cooling && st) {
      // 冷却已过、窗口也干净了：清掉旧标记（保留一次用于诊断的最近记录）。
      state.lastFishGuard = state.fishGuard;
      delete state.fishGuard;
      try { saveSocialV2State(); } catch {}
    }
    if (!rawBlocked) delete state.fishGuardBypass;
    rawBlocked = cooling || assessment.blocked;
    const bypass = Boolean(isOwner || (guard.bypassDirectAddress && directAddress));
    return {
      ...assessment,
      enabled: true,
      rawBlocked,
      cooling,
      until: Math.max(coolingUntil, Number(state.fishGuard?.until) || 0),
      bypass,
      blocked: rawBlocked && !bypass,
      reason: assessment.reason || (cooling ? 'cooldown' : ''),
    };
  }

  /** 发送前的硬拦；返回 null 表示允许。 */
  function fishGuardSendBlock(key, st) {
    const guard = cfg.fishGuard ?? DEFAULT_QQ_FISH_GUARD;
    if (!guard.enabled || guard.blockSends === false) return null;
    if (!String(key ?? '').startsWith('group:')) return null;
    const bypass = st?.fishGuardBypass;
    const bypassRecent = bypass && Number(bypass.until) > Date.now()
      && Date.now() - Number(bypass.at || 0) < 10 * 60 * 1000;
    const result = evaluateConversationFishGuard(key, st, {
      directAddress: fishGuardDirectUnread(st) || Boolean(bypassRecent && bypass.direct),
      isOwner: fishGuardOwnerUnread(st) || Boolean(bypassRecent && bypass.owner),
    });
    if (!result.blocked) return null;
    const reason = fishGuardReasonText(result) || '鱼群密度保护生效';
    const block = {
      error: `鱼群保护：${reason}。这 ${Math.max(1, Math.round((result.until - Date.now()) / 60000))} 分钟内先不主动发言；`
        + '被直接 @ / 引用 / 管理员点名时才可以回一句。',
      reason: result.reason,
      until: result.until,
      code: 'FISH_GUARD_SEND_BLOCK',
      setting: 'fishGuard.blockSends',
      hint: '去 QQ → 高级设置 → 鱼群保护 → 调整阈值/冷却。',
    };
    reportLimitEvent(key, { ...block, ok: false, error: block.error, path: 'QQ → 高级设置 → 鱼群保护', current: 0, limit: 0 });
    return block;
  }

  function fishGuardPromptLineFor(key, st, { bypass = false } = {}) {
    const result = evaluateConversationFishGuard(key, st, { directAddress: bypass, isOwner: false });
    if (!result.rawBlocked) return '';
    return `${fishGuardPromptLine(result, { bypass })}\n\n`;
  }


  /**
   * [localpatch:attend-gate] 影子记录：把「该不该醒」的评分写进 state/attend-shadow.jsonl。
   * 只追加、不改变任何行为；文件超过 8MB 时轮转一份 .1。
   */
  function appendAttendShadow(rec) {
    try {
      const file = path.join(STATE_DIR, 'attend-shadow.jsonl');
      try {
        const st = fs.statSync(file);
        if (st.size > 8 * 1024 * 1024) fs.renameSync(file, file + '.1');
      } catch { /* 文件不存在就跳过轮转 */ }
      fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
    } catch (error) {
      log('[attend-gate] 影子记录写入失败：', error?.message ?? error);
    }
  }




  /**
   * 表情推荐频率（2026-11-06 用户第 6 条）：`sticker.matchEveryNWakes` > 1 时，
   * 只在第 N 次读取/唤醒时附带表情匹配。省掉"每回合都做一次表情语义判断"的开销，
   * 消息本身照常处理（只是这一次不给推荐）。
   */
  const stickerMatchTicks = new Map();
  function stickerMatchDueV2(key) {
    const every = Math.max(1, Math.round(Number(cfg.socialV2?.sticker?.matchEveryNWakes) || 1));
    if (every <= 1) return true;
    const n = (Number(stickerMatchTicks.get(key)) || 0) + 1;
    stickerMatchTicks.set(key, n);
    return n % every === 0;
  }




  /**
   * 发送频率上限：返回“设置路径 + 当前值 + 上限 + 重试时间”，并写一条 L1 限制提醒。
   * 用户不需要从一句“频率超限”里猜是哪项设置。
   */
  function sendRateLimitInfo(key, st, sendCfg, addCount = 1) {
    const now = Date.now();
    const maxPerMinute = Number(sendCfg?.maxSendPerMinute) || 0;
    const maxPerHour = Number(sendCfg?.maxSendPerHour) || 0;
    const recentMinute = (st?.sendTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st?.sendTimes || []).filter((t) => now - t < 3600000).length;
    const hitMinute = maxPerMinute > 0 && recentMinute + addCount > maxPerMinute;
    const hitHour = maxPerHour > 0 && recentHour + addCount > maxPerHour;
    if (!hitMinute && !hitHour) return null;
    const setting = hitMinute ? 'socialV2.send.maxSendPerMinute' : 'socialV2.send.maxSendPerHour';
    const current = hitMinute ? recentMinute : recentHour;
    const limit = hitMinute ? maxPerMinute : maxPerHour;
    const windowLabel = hitMinute ? '每分钟' : '每小时';
    const retryAfterMs = hitMinute
      ? Math.max(1000, 60000 - (now - Math.max(...(st?.sendTimes || [now]).filter((t) => now - t < 60000))))
      : Math.max(1000, 3600000 - (now - Math.max(...(st?.sendTimes || [now]).filter((t) => now - t < 3600000))));
    const error = `发送频率超限：这个会话${windowLabel}已经发了 ${current} 条，上限 ${limit} 条；本条（${addCount} 条）没有发出去。`;
    return {
      ok: false,
      code: 'SEND_RATE_LIMIT',
      setting,
      current,
      limit,
      window: hitMinute ? 'minute' : 'hour',
      retryAfterMs,
      error,
      hint: `去 QQ → 高级设置 → 发送与节奏 → 改「${hitMinute ? '每分钟最多发送' : '每小时最多发送'}」；或等约 ${Math.ceil(retryAfterMs / 1000)} 秒再发。`,
      path: `QQ → 高级设置 → 发送与节奏 → ${hitMinute ? '每分钟最多发送' : '每小时最多发送'}`,
    };
  }

  function reportLimitEvent(key, info) {
    if (!info || info.ok !== false) return;
    try {
      gateEvents.record({
        level: 'L1',
        gate: 'limit',
        kind: 'limit',
        event: info.code,
        action: 'blocked',
        subject: { key: String(key ?? '') },
        reason: { code: info.code, message: info.error },
        impact: '本条消息没有发出；会话仍可继续，调整设置或等待后重试。',
        recommendation: info.hint,
        confidence: 'confirmed',
        dedupeKey: `limit:${info.code}:${key}:${info.setting}`,
        evidence: {
          setting: info.setting,
          current: info.current,
          limit: info.limit,
          retryAfterMs: info.retryAfterMs,
          path: info.path,
          tab: 'qq',
          group: '发送与节奏',
        },
      });
    } catch {}
  }



  // 只有真正被点名/私聊/管理员才允许绕过每日配额；question 不再算 direct。
  // 小群恢复原来的积极 direct 语义（question 也算）；大群才用严格策略。
  function isSmallGroupDirectWake(reason) {
    const base = String(reason ?? '').split(':')[0];
    return ['atMention', 'nameMention', 'question', 'poke', 'admin', 'bootstrap'].includes(base);
  }

  function isDirectFishGuardWake(reason) {
    return isHardDirectWakeReason(reason);
  }

  function formatParticipationV2(st) {
    if (!st) return '';
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const fiveMin = 5 * 60 * 1000;
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const aiCount = recent.filter((m) => m && m.isSelf && now - (Number(m.time) || 0) < hour).length;
    const otherCount = recent.filter((m) => m && !m.isSelf && now - (Number(m.time) || 0) < hour).length;
    if (!aiCount && !otherCount) return '';
    const fiveMinOthers = recent.filter((m) => m && !m.isSelf && now - (Number(m.time) || 0) < fiveMin);
    const activeSenders = new Set(fiveMinOthers.map((m) => m && (m.sender || m.user_id || '?'))).size;
    const directUnread = Array.isArray(st.unread) ? st.unread.filter((m) => m && isDirectedAtAi(String(m.plain || m.text || ''))).length : 0;
    const lastAiGap = now - (Number(st.lastAiReplyAt) || 0);
    const recentAi2m = recent.filter((m) => m && m.isSelf && now - (Number(m.time) || 0) < 2 * 60 * 1000).length;
    let hint = '';
    if (directUnread > 0) {
      hint = '有人直接找你，优先回应；其余热闹可以挑着参与。';
    } else if (recentAi2m >= 2) {
      hint = '你刚刚已经连回过好几次了，这轮可以少说，但别直接消失；有值得接的仍要自然接一句。';
    } else if (lastAiGap < 120000) {
      hint = '你刚说过话，先听一会儿；有能接住的话再自然接，不用硬等点名。';
    } else if (aiCount >= 5) {
      hint = '你最近发言偏多，这轮可以少说，但遇到真正想说的仍主动说。';
    } else if (fiveMinOthers.length >= 10 || (fiveMinOthers.length >= 6 && activeSenders >= 3)) {
      hint = `群聊正热（近5分钟${fiveMinOthers.length}条${activeSenders ? `/${activeSenders}人` : ''}在聊），不用逐条关注；挑最值得接的一句主动参与，插不上再潜水。`;
    } else if (otherCount >= 10 && aiCount === 0) {
      hint = '群聊很热闹但没叫你，可以插一句有趣的，或只看不说。';
    } else if (otherCount < 3 && aiCount > 0) {
      hint = '群聊有点冷，不要一个人撑场；但有想法时仍可主动抛一句。';
    } else if (aiCount <= 1 && otherCount >= 10) {
      hint = '这轮可以简短接一句，别潜水；挑一个点参与。';
    }
    const burstText = fiveMinOthers.length ? `；近5分钟群聊 ${fiveMinOthers.length} 条${activeSenders ? `/${activeSenders}人` : ''}` : '';
    return `【参与度参考】你最近 1 小时发言 ${aiCount} 次，群友发言 ${otherCount} 条${burstText}。${hint}`;
  }

  function suggestQuietMsV2(st) {
    const defaultMs = Number(cfg.socialV2?.wait?.defaultQuietMs) || 8000;
    if (!st) return defaultMs;
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && !m.isSelf);
    if (!last) return defaultMs;
    const text = String(last.tail || last.plain || last.text || '').trim();
    if (looksLikeUnfinished(text)) return 12000;
    const burst = recent.filter((m) => m && !m.isSelf && Date.now() - Number(m.time || 0) < 15000).length;
    if (burst >= 3) return 12000;
    return defaultMs;
  }

  // [localpatch:working-wire] 工作台开关：默认**开**。
  // 这条线本来就是线上已有行为（旧版手写标题 + 硬切最近 10 条直出），
  // 接进工作台只是把上限/过期/同类覆盖收回 core，不新增一道默认关的闸
  // （多一道默认关 = 功能静默消失，正是 PITFALLS #164「注册 ≠ 能用」的反面）。
  // 要关：config.working.enabled = false。
  function workingConfigV2() {
    const raw = (cfg && typeof cfg.working === 'object' && cfg.working) ? cfg.working : {};
    return normalizeWorkingConfig({ ...raw, enabled: raw.enabled !== false });
  }

  function formatMemoryV2(st) {
    if (!st) return '';
    const lines = [];
    const topics = Array.isArray(st.activeTopics) ? st.activeTopics.filter((t) => t && t.text) : [];
    if (topics.length) {
      lines.push('【进行中的话题】');
      for (const t of topics.slice(-10)) {
        const ago = t.lastMentionAt ? Math.round((Date.now() - t.lastMentionAt) / 60000) : 0;
        const stale = t.lastMentionAt && Date.now() - Number(t.lastMentionAt) > 2 * 60 * 60 * 1000 ? '（已搁置）' : '';
        lines.push(`- ${t.text}${stale}（${ago > 0 ? ago + '分钟前' : '刚刚'}）${t.pendingQuestion ? `；待追问：${t.pendingQuestion}` : ''}`);
      }
    }
    // [localpatch:working-wire] 「没说出口的」改由工作台判据产出（2026-12-10 B）。
    // 唯一来源：socialV2 状态里的 pendingThoughts。
    // [localpatch:working-from-core] 映射也不再自己写：core 有 `fromPendingThoughts`
    //   （kind 默认 unsaid、expiresAt 原样透传、空文本丢弃）。第一版我在桥接里手拼了
    //   一遍完全相同的映射，PC 端 af486ec 里也给了同一份——同一个判据写两处，
    //   正是这条线一直在修的病（docs/cases/2026-12-10-prompt-observability.md §六）。
    //   这里只补一件 core 不该知道的事：动机并进文本（【没说出口的】里要看得见「为什么」）。
    const pendingAsItems = fromPendingThoughts(
      (Array.isArray(st.pendingThoughts) ? st.pendingThoughts : [])
        .filter((t) => t && t.text)
        .map((t) => ({ ...t, text: String(t.text) + (t.motivation ? `（${t.motivation}）` : '') })),
      { config: workingConfigV2() },
    );
    const workingSel = selectWorkingForInjection(pendingAsItems, { config: workingConfigV2() });
    if (workingSel.text) lines.push(workingSel.text);
    // [localpatch:working-why] 块没进提示词时留一行原因。10 分钟一条，跟 [sticker] 一样，
    // 不每轮刷。开关默认开，所以「关了」和「没东西」必须分开写。
    else {
      const rawWorking = (cfg && typeof cfg.working === 'object' && cfg.working) ? cfg.working : null;
      const why = rawWorking && rawWorking.enabled === false
        ? 'disabled'
        : (pendingAsItems.length ? 'pruned' : 'no-pending');
      const nowWorking = Date.now();
      if (nowWorking - workingWhyLoggedAt > 10 * 60 * 1000) {
        workingWhyLoggedAt = nowWorking;
        log(`[working] 工作台没进提示词：${why}（pending=${pendingAsItems.length}）`);
      }
    }
    const impressions = st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {};
    const names = Object.keys(impressions);
    if (names.length) {
      lines.push('【对群友的印象】');
      for (const name of names.slice(-10)) {
        const im = impressions[name] || {};
        const traits = Array.isArray(im.traits) ? im.traits : [];
        lines.push(`- ${name}：${traits.length ? traits.join('、') : '暂无记录'}（互动 ${Number(im.interactionCount) || 0} 次）`);
      }
    }
    return lines.join('\n');
  }

  // ── 对话收尾判断（conversation closure）─────────────────────────────────
  // 判断本身是纯函数；这里只负责取当前会话状态、落记录、算冷却。
  // 关键边界：close 不是潜水 —— 不改变 wakeConfig，也不走 preSleepWaitBlockedV2。
  function closureConfigV2() {
    return normalizeClosureConfig(cfg.socialV2?.closure ?? {});
  }

  function assessClosureV2(key, st) {
    if (!st) st = getSocialV2State(key);
    return assessConversationClosure({
      key,
      kind: String(key ?? '').startsWith('private:') ? 'private' : 'group',
      messages: st.recentMessages,
      unread: st.unread,
      now: Date.now(),
      lastAiReplyAt: st.lastAiReplyAt,
      lastIncomingAt: st.lastIncomingAt,
      activeTopics: st.activeTopics,
      pendingThoughts: st.pendingThoughts,
      config: closureConfigV2(),
    });
  }

  function closurePromptLineV2(key, st) {
    const config = closureConfigV2();
    if (!config.enabled || !config.promptInWake) return '';
    const assessment = assessClosureV2(key, st);
    return closurePromptBlock(assessment, { record: st?.closure ?? null, now: Date.now(), config });
  }

  /**
   * 自然收尾：不发消息，记下「收在哪 / 下次怎么接」，保持唤醒配置。
   * 与 qq_mark_read 的区别：mark_read 只是划走消息；close 留下结束点，
   * 下次唤醒会看到「上次这段怎么收的」，避免每次都重新开场。
   */
  function closeConversationV2(key, body = {}) {
    const canonical = canonicalV2Key(key);
    if (!canonical) {
      const error = new Error(`无效的会话 key：${String(key ?? '')}`);
      error.statusCode = 400;
      throw error;
    }
    key = canonical;
    const config = closureConfigV2();
    if (!config.enabled) {
      const error = new Error('对话收尾判断已关闭');
      error.statusCode = 403;
      throw error;
    }
    const st = getSocialV2State(key);
    const plan = planClose({ st, sendFailed: lastSendFailed.get(key) === true });
    if (plan.blocked) {
      if (plan.code === 'CLOSE_AFTER_SEND_FAILED') {
        const error = new Error(plan.error);
        error.statusCode = 409;
        error.code = plan.code;
        error.hint = plan.hint;
        throw error;
      }
      return { ok: true, key, ...plan };
    }
    const assessment = assessClosureV2(key, st);
    const gate = closeGate(assessment, config);
    if (gate.blocked) {
      const error = new Error(gate.error);
      error.statusCode = 409;
      error.code = gate.reason;
      error.assessment = {
        verdict: assessment.verdict, score: assessment.score,
        reasons: assessment.reasons, signals: assessment.signals,
      };
      throw error;
    }
    // throughSeq 不传时，只确认「已经展示给模型」的安全水位；
    // 绝不因为收尾就把没看过的消息一起标成已读。
    const throughSeq = Object.prototype.hasOwnProperty.call(body, 'throughSeq') && body.throughSeq !== null
      ? requestedReadThroughSeqV2(st, body, true)
      : readThroughSeqV2(st);
    const markedCount = acknowledgeMessagesV2(st, throughSeq);
    // 收尾摘要会进下一次唤醒提示，必须先脱敏已知令牌；路径/凭据由出站审计兜底，
    // 但内部状态不该原样带着令牌。
    const safeBody = {
      ...body,
      summary: redactKnownTokensOnly(String(body.summary ?? '')),
      nextOpening: redactKnownTokensOnly(String(body.nextOpening ?? '')),
    };
    const record = makeClosureRecord({
      key,
      kind: key.startsWith('private:') ? 'private' : 'group',
      assessment,
      body: safeBody,
      now: Date.now(),
      config,
    });
    st.closure = record;
    st.lastActionAt = Date.now();
    st.wakeConfig.noActionCount = 0;
    ensureWakeableV2(st, { key });
    logRestLineV2(key, st); // T7：收尾这一刻就该有一条 [rest]（restDigest 的 closed→rest）
    // [localpatch:memory-hold] 收尾不再立刻 arm 整理提示：等这段对话静默 10 分钟、
    //   记忆原文落进 inbox 时，再由 flushMemoryHoldV2 统一 arm 并唤醒（见该函数）。
    // 复用「本轮已收尾」标记：回合结束检查看到它就不会再发「你还没设置唤醒」的提醒。
    markReadCalledKeys.add(key);
    // 刚收尾就别再安排 30 秒后的「回复检查」——那等于自己把自己叫醒。
    cancelReplyCheckV2(key);
    saveSocialV2State();
    const summaryText = record.summary ? `：${record.summary}` : '';
    log(`[收尾] ${key} 自然结束（${record.reason}）${summaryText}；冷却至 ${new Date(record.cooldownUntil).toLocaleString()}`);
    appendActivity(`${key} [收尾] ${record.summary ? record.summary.slice(0, 60) : '对话自然结束'}`);
    return {
      ok: true,
      key,
      closedAt: record.at,
      cooldownUntil: record.cooldownUntil,
      markedCount,
      unreadCount: st.unread.length,
      wakeKept: true,
      wakeGuaranteed: computeWakeSafetyV2(st.wakeConfig).guaranteed,
      summary: record.summary,
      nextOpening: record.nextOpening,
      note: '已自然收尾：没有发消息，唤醒配置保持不变；对方再找你/开新话题仍会醒。',
    };
  }

  /**
   * 对方又开口时，把「上次收尾」标成已重开（记录保留，供提示词用）。
   * 私聊：对方一说话就算重新开始。
   * 群聊：只有直接叫到/引用/提问/道别才重开，普通闲聊不打断冷却 ——
   *       否则「收尾冷却」等于没设，还是会每句都醒。
   */
  function noteClosureReopenV2(key, st, { plain, text, quoteSelf = false, directAddress = false, media = [] } = {}) {
    if (!st?.closure) return false;
    const cls = classifyMessage({
      plain: plain ?? text, text: text ?? plain,
      quoteSelf, atSelf: directAddress, media,
    });
    const isPrivate = String(key ?? '').startsWith('private:');
    const reopen = isPrivate || directAddress || quoteSelf || ['question', 'request', 'ending'].includes(cls.kind);
    if (!reopen) return false;
    st.closure = reopenClosure(st.closure, { reason: cls.kind, now: Date.now() });
    return true;
  }

  function appendMemoryV2(st, category, content, extra = {}) {
    if (!st) return;
    const text = redactKnownTokensOnly(String(content ?? '')).trim();
    const cat = String(category || '').trim();
    // 轻量清理：过期想法移除；超过 24h 未提起的话题移除（避免无限膨胀）。
    if (Array.isArray(st.pendingThoughts)) {
      st.pendingThoughts = st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt)));
    }
    if (Array.isArray(st.activeTopics)) {
      st.activeTopics = st.activeTopics.filter((t) => t && (!t.lastMentionAt || Date.now() - Number(t.lastMentionAt) < 24 * 60 * 60 * 1000));
    }
    if (cat === 'activeTopic' && text) {
      if (!Array.isArray(st.activeTopics)) st.activeTopics = [];
      const existing = st.activeTopics.find((t) => t && String(t.text || '') === text);
      if (existing) {
        existing.lastMentionAt = Date.now();
        if (Array.isArray(extra.participants)) {
          const set = new Set([...(existing.participants || []), ...extra.participants.map((p) => redactKnownTokensOnly(String(p)))]);
          existing.participants = [...set].slice(0, 10);
        }
        if (extra.pendingQuestion) existing.pendingQuestion = truncateText(redactKnownTokensOnly(String(extra.pendingQuestion)), 200);
      } else {
        st.activeTopics.push({
          text: truncateText(text, 200),
          lastMentionAt: Date.now(),
          participants: Array.isArray(extra.participants) ? extra.participants.map((p) => redactKnownTokensOnly(String(p))).slice(0, 10) : [],
          pendingQuestion: redactKnownTokensOnly(String(extra.pendingQuestion || '')).slice(0, 200)
        });
      }
      if (st.activeTopics.length > 20) st.activeTopics.splice(0, st.activeTopics.length - 20);
    } else if (cat === 'pendingThought' && text) {
      if (!Array.isArray(st.pendingThoughts)) st.pendingThoughts = [];
      const existing = st.pendingThoughts.find((t) => t && String(t.text || '') === text);
      if (existing) {
        existing.createdAt = Date.now();
        existing.expiresAt = Date.now() + (Number(extra.expiresAtMs) || 2 * 60 * 60 * 1000);
        if (extra.motivation) existing.motivation = redactKnownTokensOnly(String(extra.motivation)).slice(0, 50);
      } else {
        st.pendingThoughts.push({
          text: text.slice(0, 200),
          createdAt: Date.now(),
          expiresAt: Date.now() + (Number(extra.expiresAtMs) || 2 * 60 * 60 * 1000),
          motivation: redactKnownTokensOnly(String(extra.motivation || 'curiosity')).slice(0, 50)
        });
      }
      if (st.pendingThoughts.length > 20) st.pendingThoughts.splice(0, st.pendingThoughts.length - 20);
    } else if (cat === 'memberImpression') {
      const target = String(extra.target || '').trim();
      if (!target || ['__proto__', 'constructor', 'prototype'].includes(target)) return;
      if (!st.memberImpressions || typeof st.memberImpressions !== 'object') st.memberImpressions = {};
      const old = st.memberImpressions[target] || {};
      const traits = Array.isArray(old.traits) ? old.traits.slice(0, 10) : [];
      if (text && !traits.includes(text.slice(0, 50))) traits.push(text.slice(0, 50));
      st.memberImpressions[target] = {
        traits,
        interactionCount: (Number(old.interactionCount) || 0) + 1,
        lastSeenAt: Date.now()
      };
      const impressionEntries = Object.entries(st.memberImpressions);
      if (impressionEntries.length > 50) {
        impressionEntries.sort((a, b) => (Number(a[1]?.lastSeenAt) || 0) - (Number(b[1]?.lastSeenAt) || 0));
        for (let i = 0; i < impressionEntries.length - 50; i++) {
          delete st.memberImpressions[impressionEntries[i][0]];
        }
      }
    }
    saveSocialV2State();
  }

  loadSocialV2State();
  // 操作者预写的会话初始提示词（与控制台入口同样在 main() 里；损坏时只读降级，不阻塞启动）。
  loadInitialPrompts();

  function isSocialEnabled() {
    return currentMode === 'reserved' && cfg.social?.enabled !== false;
  }

  function socialState(key) {
    if (!social.states.has(key)) {
      social.states.set(key, { phase: 'idle', lastCheckAt: 0, nextCheckAt: 0, lastActiveMessageAt: 0, activeEnteredAt: 0, activeDeadlineAt: 0, activeExitAt: 0, lastAiReplyAt: 0, lastFollowUpAt: 0, probeDeadline: 0, proactiveNextCheckAt: 0 });
    }
    return social.states.get(key);
  }

  // 启动阶段的"明确与 AI 有关"：@ / 提到名字 / 必回关键词 / 管理员私聊
  function isDirectAddress(textContent, event, kind) {
    if (kind !== 'group') return true;
    const lower = String(textContent ?? '').toLowerCase();
    const selfId = String(event?.self_id ?? '');
    if (selfId && lower.includes('@' + selfId)) return true;
    if (selfNickname && (lower.includes('@' + selfNickname) || lower.includes(selfNickname))) return true;
    for (const kw of (cfg.social?.mustReplyKeywords ?? [])) {
      if (lower.includes(String(kw).toLowerCase())) return true;
    }
    if (isDirectedAtAi(textContent)) return true;
    return false;
  }

  // 是否"直接针对 AI"的提问/挑战：提到 AI 相关词且带疑问/比较，或对"你"开火，或追问催促
  function isDirectedAtAi(textContent) {
    const lower = String(textContent ?? '').toLowerCase();
    const aiMention = /deepseek|claude|chatgpt|gpt|肥鱼|小鲸鱼|鲸鱼|d指导|d老师|d师傅|深度求索|\bds\b|ai|人工智障|机器人|模型/.test(lower);
    const challenge = /强|弱|行不行|能不能|会不会|是不是|一半|水平|垃圾|废物|白嫖|菜|不如|厉害|赢|输|比.*强|比.*弱/.test(lower);
    const question = /[?？吗呢吧]|怎么|为什么|哪|谁/.test(lower);
    if (aiMention && (question || challenge)) return true;
    // "你/您" + 疑问/比较/挑战（放宽，避免漏掉"你有claude一半强吗"这类直接问）
    if (/(你|您).{0,10}(吗|呢|？|\?|怎么|是不是|能不能|行不行|有没有|有|没有|比|不如|强|弱|一半|厉害|垃圾|菜|赢|输)/.test(lower)) return true;
    if (/^(你|您)(是不是|行不行|能不能|会不会|觉得|有|没有)/.test(lower)) return true;
    // "你是...还是... / 你是...吗 / 你是...？"（如：你是人类还是ai、你是真人吗）
    if (/(你|您)是[^？?。！!]{0,14}(还是|或者|吗|么|？|\?)/.test(lower)) return true;
    // 追问/催促：AI 没回时的真人式催促
    if (/怎么不说话|人呢|回我|说话啊|理我|别装死|在不在|装死|说话/.test(lower)) return true;
    return false;
  }

  // 活跃期批量检测用的"必须回"判断：不依赖 event，只认昵称/关键词/直接针对 AI 的提问
  function isMustReplyText(textContent) {
    const lower = String(textContent ?? '').toLowerCase();
    if (selfNickname && (lower.includes('@' + selfNickname) || lower.includes(selfNickname))) return true;
    for (const kw of (cfg.social?.mustReplyKeywords ?? [])) {
      if (lower.includes(String(kw).toLowerCase())) return true;
    }
    if (isDirectedAtAi(textContent)) return true;
    return false;
  }

  function appendRecentMessage(key, sender, textContent, plainText, quoteTargetIsSelf = false, isOwner = false, media = [], messageRef = '') {
    if (!social.recentMessages.has(key)) social.recentMessages.set(key, []);
    const arr = social.recentMessages.get(key);
    arr.push({
      sender,
      text: truncateText(String(textContent), 200),
      plain: truncateText(String(plainText ?? textContent), 200),
      quoteTargetIsSelf: !!quoteTargetIsSelf,
      isOwner: !!isOwner,
      media: Array.isArray(media) ? media : [],
      messageId: messageRef ? String(messageRef) : '',
      hasMedia: Array.isArray(media) && media.length > 0,
      time: Date.now()
    });
    const cap = Math.max(50, Number(cfg.social?.contextWindow ?? 15) * 2);
    while (arr.length > cap) arr.shift();
  }

  function appendSummary(key, sender, textContent, plainText, isOwner = false, media = [], messageRef = '') {
    if (!social.pendingSummaries.has(key)) {
      social.pendingSummaries.set(key, { items: [], since: Date.now() });
    }
    const entry = social.pendingSummaries.get(key);
    entry.items.push({ sender, text: truncateText(String(textContent), 200), plain: truncateText(String(plainText ?? textContent), 200), isOwner: !!isOwner, media: Array.isArray(media) ? media : [], messageId: messageRef ? String(messageRef) : '', hasMedia: Array.isArray(media) && media.length > 0, time: Date.now() });
    if (entry.items.length > 60) entry.items.shift();
  }

  function buildContextBlock(key) {
    const ctx = (social.recentMessages.get(key) ?? []).slice(-Number(cfg.social?.contextWindow ?? 15));
    return ctx.map((m) => `${m.isOwner ? ownerMessageTag() : ''}${m.sender}：${m.text}${mediaHintFor(key, m.messageId, m.media)}`).join('\n') || '（无）';
  }

  // 触发进入活跃（启动阶段 → 活跃阶段）
  function enterActive(key) {
    const now = Date.now();
    const st = socialState(key);
    st.phase = 'active';
    st.lastCheckAt = now;
    st.nextCheckAt = now + randInt(Number(cfg.social?.activeCheckMinMs ?? 20000), Number(cfg.social?.activeCheckMaxMs ?? 40000));
    st.lastActiveMessageAt = now;
    st.activeEnteredAt = now;
    st.probeDeadline = 0;
    // 从进入活跃那一刻起，随机一个“最长活跃持续时间”；到点后主动收尾退场（当前仅群聊启用）
    if (key.startsWith('group:') && cfg.social?.activeDurationEnabled !== false) {
      st.activeDeadlineAt = now + randInt(
        Number(cfg.social?.activeDurationMinMs ?? 15 * 60 * 1000),
        Number(cfg.social?.activeDurationMaxMs ?? 30 * 60 * 1000)
      );
    } else {
      st.activeDeadlineAt = 0;
    }
    st.activeExitAt = 0;
  }

  function cancelSocialTimers(key) {
    const timers = social.pendingTimers.get(key);
    if (!timers) return;
    for (const t of timers) clearTimeout(t);
    social.pendingTimers.delete(key);
  }

  function cancelAllSocialTimers() {
    for (const timers of social.pendingTimers.values()) {
      for (const t of timers) clearTimeout(t);
    }
    social.pendingTimers.clear();
  }

  // 离开仿真模式时清理全部社交运行时状态，避免旧定时器/状态残留。
  function cleanupSocialForModeChange() {
    cancelAllSocialTimers();
    social.states.clear();
    social.recentMessages.clear();
    messageMediaStore.clear();
    social.pendingSummaries.clear();
    social.silentContext.clear();
    social.silentTurns.clear();
    social.exitingSessions.clear();
    // 拒绝仍在排队中的 prompt，避免调用方 await 永远挂起
    for (const [, entry] of promptQueues) {
      for (const item of entry.queue) item.reject(new Error('模式切换，已取消排队中的投递'));
    }
    promptQueues.clear();
  }

  function leaveActive(key) {
    cancelSocialTimers(key);
    social.states.delete(key);
    social.silentContext.delete(key);
  }

  // 活跃阶段：只贴"没给过 AI 的新消息"（上下文在会话历史里，不重复贴，不贴人格）
  // allowSilent=false 表示这条必须回（被 @/点名/私聊等），不提供 [SILENT] 出口。
  function buildBatchPrompt(key, newMsgs, allowSilent = true) {
    const lines = newMsgs.map((m) => `${m.isOwner ? ownerMessageTag() : ''}${m.sender}：${m.text}${mediaHintFor(key, m.messageId, m.media)}`).join('\n');
    const directionHint = lines.includes('[引用') ? `${DIRECTION_HINT}\n` : '';
    if (!allowSilent) {
      return `【新消息】\n${lines}\n\n${directionHint}请回复消息。\n${SPACE_SPLIT_HINT}`;
    }
    return `【新消息】\n${lines}\n\n${directionHint}请根据情况决定是否回复。如果不需要回应、想潜水/不接话，请只输出 ${SILENT_MARKER}；否则正常回复。\n${SPACE_SPLIT_HINT}`;
  }

  // 冷场试探：让 AI 基于会话自然说一句（只给状态背景，不注入"试探"意图）
  function buildProbePrompt(key) {
    return `【群聊上下文】\n${buildContextBlock(key)}\n\n群里安静了一会儿，你可以说点什么。如果不想说，请只输出 ${SILENT_MARKER}。\n${SPACE_SPLIT_HINT}`;
  }

  // 活跃超时退场：让 AI 自然地说一句收尾/潜水话，说完后安静下来。
  // 只给“该收尾了”的暗示，不暴露桥接的计时机制。
  function buildActiveExitPrompt(key, roleHint) {
    let p = '';
    if (roleHint) p += roleHint + '\n\n';
    p += `【群聊上下文】\n${buildContextBlock(key)}\n\n你已经参与群聊有一阵子了，现在该自然地收尾/潜水了。请说一句简短的退场话（例如“我先潜水了”“你们聊，我摸鱼去了”），说完后就安静下来，不再继续接话。`;
    return p;
  }

  // 活跃超时判定：到达进入活跃时随机出的最长时间后，安排一次“收尾退场”投递，
  // 并把状态切到 exiting（退场中），等待 AI 的退场发言完成后再回到观望。
  function triggerActiveDurationExit(key, st, now) {
    if (!st || st.phase !== 'active') return false;
    if (!key.startsWith('group:')) return false; // 仅群聊启用，私聊不自动退场
    if (cfg.social?.activeDurationEnabled === false) return false;
    const deadline = st.activeDeadlineAt || 0;
    if (!deadline || now < deadline) return false;
    if (st.phase === 'exiting') return true;
    st.phase = 'exiting';
    st.activeExitAt = now;
    // 先取消尚未触发的旧回复/补刀定时器，避免退场期间再冒出旧发言
    cancelSocialTimers(key);
    const roleHint = currentRoleHint(key);
    const promptText = buildActiveExitPrompt(key, roleHint);
    scheduleSocialReply(
      key, promptText,
      Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
      Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
      '活跃超时退场',
      true
    );
    log(`社交模式：${key} 活跃超过时长上限，提示 AI 收尾退场`);
    return true;
  }

  // 二期：观望阶段主动开话题（第三种触发）
  function buildProactivePrompt(key, roleHint) {
    let p = '';
    if (roleHint) p += roleHint + '\n\n';
    p += `【群聊上下文】\n${buildContextBlock(key)}\n\n群内已经长时间没人说话了，你打算开启一个新话题。优先结合你的人格/角色设定的兴趣，其次结合群里大家的兴趣，挑一个合适的话题。可以联网搜索一些新鲜话题来聊。如果你觉得现在不适合开口，可以只输出 ${SILENT_MARKER}。\n${SPACE_SPLIT_HINT}`;
    return p;
  }

  // ── 目的机制：主动找主人 ──────────────────────────────────────────────────
  // 用户 2026-10-24 要求：定期、稳定地从近期 QQ + B站 记忆里提炼「目的」，
  // 像人一样「想弄明白 / 想做点什么」，再据此私聊主人 —— 分享所想（🧀）或提出索取。
  //
  // 稳定性的四个来源（都踩过类似坑）：
  //   ① 状态落盘：排程 / 今日次数 / 惦记的事 / 最近说过什么，重启不重发；
  //   ② 60 秒 tick：系统时钟跳变、停机久了都能自己纠正，不押一次性长定时器；
  //   ③ 回合回执：只有真的发出消息才记 sent；投递失败 / 回合报错按 retryMs 重试；
  //   ④ 硬闸门：安静时段、每日上限、主人正在聊天、token 额度、好友关系，任一不过都不发。
  function purposeOwnerId() {
    return String(cfg.purpose?.ownerUin || cfg.ownerQQ || '').replace(/[^\d]/g, '').slice(0, 12);
  }

  function purposeConversations() {
    const list = [];
    for (const [key, st] of socialV2.conversations) {
      if (!st) continue;
      list.push({
        key,
        recentMessages: st.recentMessages,
        unread: st.unread,
        activeTopics: st.activeTopics,
        pendingThoughts: st.pendingThoughts,
        lastIncomingAt: st.lastIncomingAt,
      });
    }
    return list;
  }

  function readPurposeBiliEntries() {
    try {
      const raw = readJsonSafe(biliMemory.paths.index, null);
      return Array.isArray(raw?.entries) ? raw.entries : [];
    } catch { return []; }
  }

  function readPurposeMemoryRecords() {
    try {
      const raw = readJsonSafe(MEMORY_CARD_PATHS.json, null);
      return Array.isArray(raw?.records) ? raw.records : [];
    } catch { return []; }
  }

  function gatherPurposeMaterials(now = Date.now()) {
    return collectMaterials({
      now,
      config: cfg.purpose,
      ownerUin: purposeOwnerId(),
      roleName: String(readRoleState().role || ''),
      conversations: purposeConversations(),
      biliEntries: readPurposeBiliEntries(),
      memoryRecords: readPurposeMemoryRecords(),
    });
  }

  function purposePersonaText() {
    let core = '';
    const file = activePersonaFile();
    if (file) {
      try { core = fs.readFileSync(file, 'utf8').trim(); } catch {}
    }
    // 没有角色包时回退旧布局的人格卡读取（roleRawContent 是桥接已有的缓存实现）。
    if (!core) {
      try { core = String(roleRawContent() ?? '').trim(); } catch {}
    }
    const coreText = selectRoleText(core, 'v2');
    const toneText = selectRoleText(readPersonaLayerText('tone'), 'v2');
    // 目的/主动搭话也要带语气层；tone 与 core 相同则只留一份。
    return [...new Set([coreText, toneText].filter(Boolean))].join('\n\n');
  }

  function purposeContextBlocks(key = '') {
    const roleState = readRoleState();
    const roleLine = roleState.role ? `【当前角色】${roleState.role}（完整角色卡请调用 qq_get_prompt 查看）` : '';
    const identityLine = selfIdentityTextV2();
    const adminText = adminPromptLine(true);
    const personaText = purposePersonaText();
    // 砍链一刀（2026-12-01，用户 m05737）：原 biliBrief（B站 常驻简报注入）随 QQ⇄B站
    // 通道删除。目的素材里的 B站 经历仍走 readPurposeBiliEntries 读 bili-memory.json。
    const memoryCardText = memoryCardPromptBlock(key);
    return [
      roleLine,
      // 人格卡是动机的先验：她是什么样的人，决定她更容易被什么打动。
      personaText ? `【人格卡（你是这样的人）】\n${personaText.slice(0, 2200)}` : '',
      identityLine,
      adminText,
      memoryCardText ? `【记忆卡】\n${memoryCardText.slice(0, 2400)}` : '',
    ].filter(Boolean);
  }

  function purposeLogWait(reason, nextFireAt) {
    const now = Date.now();
    const throttle = reason === 'quiet' ? 6 * 60 * 60 * 1000 : 10 * 60 * 1000;
    const same = reason === purposeLastLog.reason && Math.abs((nextFireAt || 0) - purposeLastLog.nextFireAt) < 60_000;
    if (same && now - purposeLastLog.at < throttle) return;
    purposeLastLog = { at: now, reason, nextFireAt: nextFireAt || 0 };
    if (reason === 'quiet') {
      log(`[目的] 安静时段，等到 ${new Date(nextFireAt).toLocaleString()} 之后再看`);
      return;
    }
    // 「等下一枪 / 等主人闲下来」是常态，不每分钟刷日志；只有真的被挡住才说。
    if (reason === 'waiting' || reason === 'owner-active' || reason === 'disabled') return;
    const nextText = nextFireAt ? `，下次 ${new Date(nextFireAt).toLocaleString()}` : '';
    log(`[目的] 暂不出发：${reason}${nextText}`);
  }

  /**
   * 只读准备：素材 + 人格先验 + 驱动 + 目标假设。
   * 不投递、不写盘；`runPurposeOnce` 和启动时的 `warmPurposeState` 共用，避免两套逻辑漂移。
   */
  function preparePurposeContext(now, st) {
    const packet = gatherPurposeMaterials(now);
    const materials = packet.items;
    const pending = Array.isArray(purposeState.pending) ? purposeState.pending : [];
    // 人格卡是动机先验；有它/有记忆卡骨架时，即使今天没有新 QQ/B站 素材也能形成动机。
    const persona = analyzePersona(purposePersonaText());
    const hasSelfSource = Boolean(persona.hasText)
      || materials.some((m) => m.kind === 'memory' || m.kind === 'thought');
    // 驱动状态：主人多久没说话、最近总看到什么、人格底色，决定这次更想「陪 / 玩 / 装 / 分享」。
    // 只有「新出现的素材」才推高驱动；同一批旧素材每轮都在窗口里，不能反复加。
    const seenMaterialIds = new Set();
    for (const obs of Array.isArray(purposeState.observations) ? purposeState.observations : []) {
      for (const id of Array.isArray(obs?.seenIds) ? obs.seenIds : []) seenMaterialIds.add(String(id));
    }
    const freshMaterials = materials.filter((m) => !m.id || !seenMaterialIds.has(String(m.id)));
    const derived = deriveDrives({
      drives: purposeState.drives,
      drivesAt: purposeState.drivesAt,
      materials: freshMaterials,
      now,
      lastMasterAt: Number(st?.lastIncomingAt) || 0,
      personaBias: persona.bias,
    });
    const drives = derived.drives;
    // 目标假设：区分「群友想玩」「视频说好用」「主人想玩」「我自己想玩」，
    // 并带上置信度/风险；一次视频不会直接变成永久欲望。
    const formed = formGoalHypotheses({
      materials,
      goals: purposeState.goals,
      observations: purposeState.observations,
      drives,
      now,
      lastMasterAt: Number(st?.lastIncomingAt) || 0,
      config: cfg.purpose,
      roleName: String(readRoleState().role || ''),
      persona,
    });
    return { packet, materials, pending, persona, hasSelfSource, derived, drives, formed };
  }

  async function runPurposeOnce({ force = false, preview = false } = {}) {
    const owner = purposeOwnerId();
    if (!owner) return { ok: false, reason: 'no-owner', error: '未配置管理员 QQ（ownerQQ）' };
    if (cfg.purpose?.enabled === false && !preview && !force) return { ok: false, reason: 'disabled' };
    if (currentMode !== 'reserved2') return { ok: false, reason: 'mode', error: '目的机制只在 reserved2 模式运行' };
    if (!allowed('private', Number(owner), cfg)) {
      return { ok: false, reason: 'owner-not-allowed', error: `管理员 ${owner} 不在 allow.private 白名单` };
    }
    // 载体可能刚从桌宠切回 QQ（或桌宠离线回落）：先对齐桌宠写过的状态文件，
    // 否则会用启动时的旧状态覆盖「今日次数 / 下次时间 / 惦记的事」。
    if (!preview && !purposeRun) reloadPurposeStateIfChanged();
    // 专注模式：自动轮次直接不出声；force（用户手动试一次）仍放行。
    const key = `private:${owner}`;
    const now = Date.now();
    // 预览是只读的：没有会话状态时不要顺手创建（创建会挂主动检查/睡眠定时器）。
    let st = socialV2.conversations.get(key);
    if (!st) {
      st = preview
        ? { agentToken: '', lastIncomingAt: 0, lastAiReplyAt: 0, wakeTimes: [] }
        : getSocialV2State(key);
    }
    const idleMs = now - Math.max(Number(st.lastIncomingAt) || 0, Number(st.lastAiReplyAt) || 0);
    const busy = isConversationBusyV2(key, st);

    if (!preview) {
      const decision = force
        ? { action: 'run', reason: 'force', nextFireAt: now }
        : evaluatePurposeTick({
          now,
          config: cfg.purpose,
          state: purposeState,
          env: {
            enabled: cfg.purpose?.enabled !== false && cfg.socialV2?.enabled !== false,
            modeOk: true,
            dshReady,
            paused: socialV2.paused,
            ownerAllowed: true,
            busy,
            ownerIdleMs: idleMs,
            friendOk: true,
            budgetBlocked: false,
          },
        });
      if (decision.action !== 'run') {
        markPurposeSkip(purposeState, { now, reason: decision.reason, nextFireAt: decision.nextFireAt });
        savePurposeState();
        purposeLogWait(decision.reason, decision.nextFireAt);
        return { ok: false, reason: decision.reason, nextFireAt: decision.nextFireAt };
      }
      if (!dshReady) return { ok: false, reason: 'dsh' };
    }


    // 不是好友时 QQ 会直接拒收（result=16）；别每分钟重试，也别把原因只留在日志。
    if (!preview) {
      const reach = await greetingFriendCheck(owner).catch(() => ({ checked: false, ok: true }));
      if (reach.checked && !reach.ok) {
        markPurposeSkip(purposeState, { now, reason: 'not-friend', nextFireAt: now + 6 * 60 * 60 * 1000 });
        savePurposeState();
        log(`[目的] 暂不出发：管理员 ${owner} 不在小肥鱼好友列表（QQ 会拒收私聊）`);
        return { ok: false, reason: 'not-friend', error: '目标不在好友列表' };
      }
    }

    const ctx = preparePurposeContext(now, st);
    const { packet, materials, pending, persona, hasSelfSource, derived, drives, formed } = ctx;
    if (!preview) {
      purposeState.drives = drives;
      purposeState.drivesAt = derived.drivesAt;
      purposeState.goals = formed.goals;
      purposeState.observations = formed.observations;
      purposeState.lastMaterialCount = materials.length;
      purposeState.lastCandidateCount = 0;
    }
    if (!preview && materials.length < cfg.purpose.minMaterials && pending.length === 0 && !hasSelfSource) {
      const next = planNextFire({
        now, config: cfg.purpose, lastRunAt: purposeState.lastRunAt, countToday: purposeState.countToday,
      });
      markPurposeSkip(purposeState, { now, reason: `no-material(${materials.length})`, nextFireAt: next });
      savePurposeState();
      log(`[目的] 素材太少（${materials.length} 条），这轮不硬找话；下次 ${new Date(next).toLocaleString()}`);
      return { ok: false, reason: 'no-material', materials: materials.length };
    }

    const seeds = minePurposeSeeds({
      materials,
      now,
      roleName: String(readRoleState().role || ''),
      config: cfg.purpose,
      drives,
      history: purposeState.history,
      lastMasterAt: Number(st.lastIncomingAt) || 0,
    });
    const selection = selectPurpose({
      seeds,
      goals: formed.goals,
      pending,
      history: purposeState.history,
      config: cfg.purpose,
      drives,
      now,
      lastMasterAt: Number(st.lastIncomingAt) || 0,
    });
    if (!preview) purposeState.lastCandidateCount = selection.candidates.length;
    if (!selection.purpose) {
      const next = planNextFire({
        now, config: cfg.purpose, lastRunAt: purposeState.lastRunAt, countToday: purposeState.countToday,
      });
      markPurposeSkip(purposeState, { now, reason: 'no-purpose', nextFireAt: next });
      savePurposeState();
      log('[目的] 这轮没有提炼出可执行的目的，先不打扰');
      return { ok: false, reason: 'no-purpose' };
    }

    if (!preview) maybeRollSessionV2(key, { forceRoll: true });
    // [localpatch:outreach-cognition] 想做 → 回想目的 → 认知。只读（记忆卡 + 心境 + 人格立场），
    // 失败一律 null：认知挂了也不能耽误这条主动搭话（与唤醒侧 cognition-line 同一套口径）。
    const outreachCognition = (() => {
      try {
        const card = readMemoryCardForRecall();
        const records = card && Array.isArray(card.records) ? card.records : [];
        const mood = currentMoodValence();
        // [localpatch:purpose-cooled-link] 3g-A：被晾的挫败压当下心境（V_cur − frustrationOf(streak)），
        // 走已有 MOOD_WEIGHT 通路——连着被晾几次，这次搭话的措辞自然会收敛，连击清零即恢复。
        // V_cur 是标量（cognize 里是 Number(V_cur)）; 早先传 [pos, neg] 数组，Number([..]) === NaN → 0，
        // 心境其实从未进过决策。
        const moodV = Number.isFinite(Number(mood?.V))
          ? Number(mood.V)
          : (Number(mood?.Vcp) || 0) - (Number(mood?.Vcn) || 0);
        const V_cur = Math.max(-1, Math.min(1, moodV - frustrationOf(purposeState.coolStreak)));
        let stancePack = null;
        try { stancePack = readCurrentCharacterStance(); } catch { stancePack = null; }
        return cognizeOutreach(selection.purpose, records, 'owner', {
          V_cur,
          stance: stancePack?.stance,
          channel: 'qq-private',
          isOwner: true,
        });
      } catch (error) {
        log(`[目的] 回想失败，这轮按旧路径发：${error?.message ?? error}`);
        try { appendBridgeLog(`[目的] 回想失败（不阻塞发送）：${String(error?.message ?? error)}\n`); } catch {}
        return null;
      }
    })();

    const token = currentMode === 'reserved2' ? String(st.agentToken || '') : '';
    const prompt = buildPurposePrompt({
      now,
      config: cfg.purpose,
      mode: currentMode,
      ownerUin: owner,
      ownerName: String(adminIdentity()?.displayName || '').trim() || '主人',
      token,
      contextBlocks: purposeContextBlocks(`private:${owner}`),
      materials,
      candidates: selection.candidates,
      selected: selection.purpose,
      pending,
      history: purposeState.history,
      stats: packet.stats,
      drives,
      cognition: outreachCognition?.cognition ?? null,
    });

    if (preview) {
      // 预览会进设置页/截图：会话令牌必须脱敏，不能跟着提示词一起露出来。
      const safePrompt = token ? prompt.split(token).join('********') : prompt;
      return {
        ok: true,
        preview: true,
        key,
        prompt: safePrompt,
        materials,
        selected: selection.purpose,
        candidates: selection.candidates,
        stats: packet.stats,
        goals: formed.goals,
        // 预览不写回 state，但要把「如果真跑会形成哪些目标」展示出来。
        state: summarizePurposeState({ ...purposeState, goals: formed.goals, observations: formed.observations }, { config: cfg.purpose, now }),
      };
    }

    const runId = `${now}-${Math.random().toString(36).slice(2, 8)}`;
    purposeRun = {
      runId,
      at: now,
      key,
      sessionId: '',
      planned: selection.purpose,
      sentTexts: [],
      timer: null,
      // [localpatch:outreach-cognition] 留着这轮的认知快照，等主人回应时算好感 delta。
      cognition: outreachCognition?.cognition ?? null,
    };
    markPurposeDelivered(purposeState, { now, planned: selection.purpose });
    purposeState.nextFireAt = 0; // 等回合回执再排下一枪
    // 跨进程/跨重启都要留住：主人在原地回一句话，也得能接上这轮的好感增量。
    // 单独一个文件，不塞进 purposeState —— normalizePurposeState 是白名单，未知字段会被抹掉。
    savePendingOutreach(purposeRun.cognition
      ? { at: now, runId, key, planned: selection.purpose, cognition: purposeRun.cognition, weight: 1 }
      : null);
    savePurposeState();
    try {
      st.wakeTimes = Array.isArray(st.wakeTimes) ? st.wakeTimes : [];
      st.wakeTimes.push(now);
      if (st.wakeTimes.length > 200) st.wakeTimes = st.wakeTimes.slice(-200);
      // 「目的」是真实的一段对话，计入每日唤醒额度（和 message/proactive 一样）。
      if (!Array.isArray(st.wakeBudgetTimes)) st.wakeBudgetTimes = [];
      st.wakeBudgetTimes.push(now);
      if (st.wakeBudgetTimes.length > 200) st.wakeBudgetTimes = st.wakeBudgetTimes.slice(-200);
      st.lastWakeReason = 'purpose';
      saveSocialV2State();
      const result = await deliverPrompt(key, prompt);
      if (!result || result.ok !== true) throw new Error(result?.error || '投递被拒绝');
      purposeRun.sessionId = String(result.sessionId || '');
      if (!purposeRun.sessionId) {
        // 没有 sessionId 就没法可靠收回合回执；按投递失败处理，下一轮重试。
        throw new Error('投递成功但没有拿到 sessionId');
      }
      const run = purposeRun;
      run.timer = setTimeout(() => {
        if (!purposeRun || purposeRun.runId !== runId) return;
        const stuck = purposeRun;
        purposeRun = null;
        const outcome = stuck.sentTexts.length > 0 ? 'sent' : 'failed';
        applyPurposeOutcome(purposeState, {
          now: Date.now(), config: cfg.purpose, outcome,
          text: outcome === 'sent' ? (stuck.sentTexts[0] || '') : '',
          skipReason: outcome === 'sent' ? '' : 'timeout-no-receipt',
          planned: stuck.planned,
        });
        savePurposeState();
        log(`[目的] 回合 20 分钟没有回执，按 ${outcome} 收尾`);
      }, 20 * 60 * 1000);
      run.timer.unref?.();
      log(`[目的] 已投递（${selection.purpose.kind}）：${selection.purpose.text.slice(0, 60)} — 等回合回执`);
      return {
        ok: true,
        delivered: true,
        runId,
        key,
        selected: selection.purpose,
        state: summarizePurposeState(purposeState, { config: cfg.purpose, now }),
      };
    } catch (error) {
      purposeRun = null;
      // 投递都没成功 = 模型回合没跑，不应吃掉今天的次数。
      purposeState.countToday = Math.max(0, Number(purposeState.countToday || 0) - 1);
      applyPurposeOutcome(purposeState, {
        now: Date.now(),
        config: cfg.purpose,
        outcome: 'delivery-failed',
        text: '',
        skipReason: 'delivery-failed',
        planned: selection.purpose,
      });
      savePurposeState();
      log(`[目的] 投递失败：${error?.message ?? error}（${Math.round(cfg.purpose.retryMs / 60000)} 分钟后重试）`);
      return { ok: false, reason: 'delivery-failed', error: String(error?.message ?? error) };
    }
  }

  // 串行化：一次只允许一个目的回合在跑（60 秒 tick / 手动「试一次」/ 预览共用一把锁）。
  let purposeEvaluating = false;
  let purposeWarming = false;
  async function runPurpose(options = {}) {
    if (purposeEvaluating) return { ok: false, reason: 'busy' };
    purposeEvaluating = true;
    try {
      return await runPurposeOnce(options);
    } finally {
      purposeEvaluating = false;
    }
  }

  async function purposeTick() {
    // [localpatch:stage-pending-wire] 3e：掉档提议不再「攒批发给主人等他表态」，
    // 改成刷新清单塞进她自己的提示词（主人 2026-12-10 拍板：让她自己决定，拿不准再来问）。
    // 这里只读不写消息：没有待问项时零副作用。
    // 2026-12-11 挪到**峰时/评估闸之前**：这是记账（谁第一次进清单、seenAt），不是主动搭话。
    //   留在闸后面的话，白天峰时一整天不刷新 → 新条目拿不到 seenAt → 「静 2 小时就推」永远起不了表。
    try {
      const items = await stagePending.refresh();
      if (items.length) log(`[分层] 挂起清单已刷新：${items.length} 条（交给她自己处置）`);
    } catch (error) {
      try { appendBridgeLog(`[stage-pending] 刷新失败（不影响搭话）：${error?.message ?? error}`); } catch {}
    }
    // [localpatch:stage-pending-wake] 2026-12-15 主人：「满了推送唤醒一次吧，本来上限就5条，不要堆积」。
    //   只在 full（满 maxShown，默认 5）时叫醒一次，叫的是主人私聊，不是群。
    //   held（满 3 且静满 2 小时）不再单独叫：那批接着攒，等满 5 再叫。
    //   anchors-only 不叫：整理稿不受这道闸，也不搭这条叫醒。
    //   同一批只叫一次：promptBlock() 不记账，记账在 stagePendingPromptLine() 拼进提示词之后。
    //   所以叫醒发出之前再调一次 promptBlock()，reason 还是 full；她醒了、那段拼进去、记成「念过」之后，
    //   下一次 tick 看到的就是 below-min，不会再叫。
    try {
      const gate = stagePending.promptBlock();
      if (gate?.reason === 'full') {
        const owner = purposeOwnerId();
        if (owner) scheduleWakeV2(`private:${owner}`, 'stage-pending');
      }
    } catch (error) {
      try { appendBridgeLog(`[stage-pending] 叫醒失败（不影响搭话）：${error?.message ?? error}`); } catch {}
    }
    if (purposeEvaluating || purposeRun || purposeWarming) return;
    // 机器模式没有主动性；峰时把主动搭话顺延到谷时（用户可关）。
    if (!backgroundTasksAllowed()) return;
    // 2026-11-25 桌宠板块拆除：载体只剩 QQ，也没有专注模式了，这里不再有暂停条件。
    try {
      await runPurpose({});
    } catch (error) {
      log(`[目的] tick 异常：${error?.message ?? error}`);
    }
  }

  /**
   * 启动时先「想一遍」：读当前人格卡/记忆卡/QQ/B站，生成目标假设写进状态。
   * 不投递、不发 QQ；这样刚载入一个角色，设置页/状态接口马上能看到动机，
   * 而不是等 30 分钟后的第一枪。
   */
  async function warmPurposeState() {
    if (purposeWarming) return;
    if (currentMode !== 'reserved2') return;
    const owner = purposeOwnerId();
    if (!owner) return;
    purposeWarming = true;
    try {
      const key = `private:${owner}`;
      const st = socialV2.conversations.get(key) || { agentToken: '', lastIncomingAt: 0, lastAiReplyAt: 0, wakeTimes: [] };
      const now = Date.now();
      const ctx = preparePurposeContext(now, st);
      purposeState.drives = ctx.drives;
      purposeState.drivesAt = ctx.derived.drivesAt;
      purposeState.goals = ctx.formed.goals;
      purposeState.observations = ctx.formed.observations;
      purposeState.lastMaterialCount = ctx.materials.length;
      // 预热时也算一次候选（不投递），让设置页的「素材→观察→目标→候选」链路是完整的。
      const roleName = String(readRoleState().role || '');
      const seeds = minePurposeSeeds({
        materials: ctx.materials,
        now,
        roleName,
        config: cfg.purpose,
        drives: ctx.drives,
        history: purposeState.history,
        lastMasterAt: Number(st.lastIncomingAt) || 0,
      });
      const selection = selectPurpose({
        seeds,
        goals: ctx.formed.goals,
        pending: ctx.pending,
        history: purposeState.history,
        config: cfg.purpose,
        drives: ctx.drives,
        now,
        lastMasterAt: Number(st.lastIncomingAt) || 0,
      });
      purposeState.lastCandidateCount = selection.candidates.length;
      savePurposeState();
      log(`[目的] 已用当前人格卡/记忆卡生成 ${ctx.formed.goals.length} 个目标假设（未投递）`);
    } finally {
      purposeWarming = false;
    }
  }

  function startPurposeLoop() {
    if (purposeTimer) return;
    ensurePurposeSchedule(purposeState, { now: Date.now(), config: cfg.purpose });
    savePurposeState();
    purposeTimer = setInterval(() => { void purposeTick(); }, 60 * 1000);
    purposeTimer.unref?.();
    log(`[目的] 已启动：每 60 秒检查一次；下次 ${purposeState.nextFireAt ? new Date(purposeState.nextFireAt).toLocaleString() : '未排定'}`);
    // 先冷启动「想一遍」（不投递），再等 30 分钟后的第一枪。
    setTimeout(() => { void warmPurposeState().catch((error) => log(`[目的] 预热失败：${error?.message ?? error}`)); }, 1500).unref?.();
    // 启动时立刻看一次：停机期间错过的那一枪，只要不在安静时段 / 主人正在聊天就补上。
    setTimeout(() => { void purposeTick(); }, 8000).unref?.();
  }

  /** 她真的往主人私聊发了消息（所有发送端点最终都会记到这里）。 */
  function notePurposeOutbound(key, messages) {
    if (!purposeRun || purposeRun.key !== key) return;
    let sent = false;
    for (const message of Array.isArray(messages) ? messages : []) {
      const text = String(message ?? '').trim();
      if (text) {
        purposeRun.sentTexts.push(text.slice(0, 200));
        sent = true;
      }
    }
    // [localpatch:purpose-cooled-wire] 第一条真发出去，就开始观察「会不会被晾」。
    if (sent) startCoolWatch();
  }

  /** 回合结束：解析内部备忘、记 sent/silent/failed，并排下一枪。 */
  function notePurposeTurnEnded(sessionId, ended, sendToolSucceeded) {
    if (!purposeRun || !sessionId || purposeRun.sessionId !== sessionId) return;
    const run = purposeRun;
    purposeRun = null;
    if (run.timer) clearTimeout(run.timer);
    const delivered = Boolean(sendToolSucceeded) || run.sentTexts.length > 0;
    const completed = ended?.reason?.kind === 'completed';
    const outcome = delivered ? 'sent' : (completed ? 'silent' : 'failed');
    const memo = parsePurposeMemo(ended?.text ?? '');
    applyPurposeOutcome(purposeState, {
      now: Date.now(),
      config: cfg.purpose,
      outcome,
      text: outcome === 'sent' ? (run.sentTexts[0] || '') : '',
      skipReason: outcome === 'silent' ? 'model-silent' : (outcome === 'failed' ? String(ended?.reason?.kind ?? 'failed') : ''),
      memo,
      planned: run.planned,
    });
    savePurposeState();
    // [localpatch:purpose-cooled-wire] 3g 兜底：真发了但发送端点没走到 notePurposeOutbound
    // （或那条路先于这里把观察建过），也要有「会不会被晾」的观察，否则这条搭话永远不会被判冷。
    if (outcome === 'sent') startCoolWatch(run);
    // [localpatch:intent-log] P1「想做持久化」：把选中的「想做什么」落意图历史（默认关，intentLog.enabled）。
    if (cfg?.purpose?.intentLog?.enabled === true && run.planned) {
      appendIntentLog(composeIntention(run.planned), Date.now());
    }
    const tail = outcome === 'sent' ? `（${run.sentTexts[0]?.slice(0, 40) || '已发送'}）` : '';
    log(`[目的] 回合结束：${outcome}${tail}${memo?.purpose ? ` · ${memo.purpose.slice(0, 50)}` : ''}`);
  }

  // ── 每天定时早安（config.json → greetings）────────────────────────────────
  // 只在 DSH 在线（dshReady）时发；机器人没开机的日子自然就不发，符合「如果在线」。
  // 2026-10-23 修：以前「错过就跳过、DSH 不在线就跳过整天」，实测 08:00:00 正好重启桥接
  // ⇒ 启动时 08:00 已过，直接排到明天，今天这一枪彻底丢了。现在补发 + 失败重试，
  // 每天是否已发落 state/greetings.json（重启不重复、丢了能补）。
  const GREETINGS_STATE_FILE = path.join(STATE_DIR, 'greetings.json');
  let morningGreetingTimer = null;

  function readGreetingsState() {
    const raw = readJsonSafe(GREETINGS_STATE_FILE, null);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  function writeGreetingsState(patch) {
    try {
      atomicWriteJson(GREETINGS_STATE_FILE, { ...readGreetingsState(), ...(patch ?? {}) });
    } catch (error) {
      log(`[早安] 写 state/greetings.json 失败：${error?.message ?? error}`);
    }
  }

  // 好友列表缓存：QQ 对「非好友」的私聊一律 result=16（请先添加对方为好友）。
  // 2026-10-23 实测：问候目标 3362299430 根本不在好友列表 —— 提示词修好了、工具也调了，
  // 仍然发不出去，而且只在日志里留一行。所以发之前先查一次，并把原因推给管理员。
  let friendListCache = { at: 0, ids: null };
  async function greetingFriendCheck(uin) {
    const now = Date.now();
    if (!friendListCache.ids || now - friendListCache.at > 10 * 60 * 1000) {
      try {
        const data = await withTimeout(bot.raw('get_friend_list', {}), 6000, 'get_friend_list');
        const list = Array.isArray(data) ? data : (data?.data ?? []);
        friendListCache = { at: now, ids: new Set(list.map((x) => String(x?.user_id ?? ''))) };
      } catch (error) {
        // 查不到不拦（可能是老运行时没有这个接口），交给发送失败暴露。
        log(`[早安] 好友列表查询失败（按可发送继续）：${error?.message ?? error}`);
        return { checked: false, ok: true };
      }
    }
    return { checked: true, ok: friendListCache.ids.has(String(uin)) };
  }

  /**
   * 发一次早安。
   * @param {{manual?:boolean}=} options manual=true（设置页试发）不占用「今天已发」名额
   * @returns {Promise<{ok:boolean, retry?:boolean, reason?:string}>}
   */
  async function probeOneBotSendable() {
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    try {
      const res = await fetch(`${httpUrl}/get_status`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {}),
        },
        body: '{}',
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return false;
      const body = await res.json().catch(() => ({}));
      if (body?.status !== 'ok' || body?.retcode !== 0) return false;
      if (body?.data && body.data.online === false) return false;
      return true;
    } catch {
      // HTTP 探活失败但 WS 仍连着：交给 outbox 兜底，不直接把早安判死。
      return snowlumaHealth.connected === true;
    }
  }

  async function fireMorningGreeting({ manual = false } = {}) {
    const conf = cfg.greetings?.morning;
    if (!conf) return { ok: false, reason: '未配置' };
    const uin = String(conf.uin ?? '');
    const key = `private:${uin}`;
    if (!uin || !allowed('private', Number(uin), cfg)) {
      log(`[早安] ${uin} 不在白名单，跳过`);
      return { ok: false, reason: '不在白名单' };
    }
    const today = localDateKey();
    if (!manual && readGreetingsState().lastMorningDate === today) {
      log('[早安] 今天已经发过，跳过');
      return { ok: true, reason: '已发过' };
    }
    // 「不是好友」不会因为重试而变好：当天标记为已处理，避免每 10 分钟重试刷屏；
    // 同时给管理员私聊一条原因（一天最多一次），别让它只留在日志里。
    const reach = await greetingFriendCheck(uin);
    if (reach.checked && !reach.ok) {
      const reason = `目标 QQ ${uin} 不在机器人好友列表：QQ 会拒绝私聊（result=16「请先添加对方为好友」）`;
      log(`[早安] ${reason}`);
      if (!manual) {
        const st = readGreetingsState();
        writeGreetingsState({
          lastMorningDate: today,
          lastMorningAt: new Date().toISOString(),
          lastMorningOk: false,
          lastMorningError: reason,
        });
        if (cfg.ownerQQ && st.lastTargetWarnDate !== today) {
          writeGreetingsState({ lastTargetWarnDate: today });
          try {
            await sendToQQ(`private:${cfg.ownerQQ}`,
              `⚠️ 早安问候没发出去：${reason}。\n去设置页把问候对象换成好友，或先用那个号加机器人好友。`);
          } catch (error) {
            log(`[早安] 给管理员发失败告警失败：${error?.message ?? error}`);
          }
        }
      }
      return { ok: false, reason };
    }
    if (!dshReady) {
      // 以前这里直接把整天丢掉；现在交给排程重试，DSH 一恢复就能补上。
      log(`[早安] DSH 不在线，${Math.round(GREETING_RETRY_MS / 60000)} 分钟后重试`);
      return { ok: false, retry: true, reason: 'DSH 离线' };
    }
    const timeText = parseGreetingTime(conf.time).text;
    const catchUp = !manual && Date.now() > (() => {
      const t = new Date();
      t.setHours(parseGreetingTime(conf.time).hh, parseGreetingTime(conf.time).mm, 0, 0);
      return t.getTime();
    })();
    const theme = pickGreetingTheme();
    const who = String(conf.name ?? '').trim() || `QQ ${uin}`;
    // reserved2 的发送工具要会话令牌（wake prompt 里本来也会带），这里补上。
    // 令牌会烤进提示词，而 deliverPrompt 内部的滚动会让它作废 —— 先把待决滚动做掉。
    rollPendingSessionV2(key);
    const greetingToken = currentMode === 'reserved2' ? (getSocialV2State(key)?.agentToken ?? '') : '';
    const promptText = buildMorningGreetingPrompt({
      who, uin, time: timeText, theme, mode: currentMode, catchUp, token: greetingToken,
    });
    if (!(await probeOneBotSendable())) {
      log('[早安] OneBot 暂不可发送，10 分钟后重试（不写 lastMorningOk）');
      return { ok: false, retry: true, reason: 'QQ 暂不可发送' };
    }
    try {
      await deliverPrompt(key, promptText);
      if (!manual) {
        writeGreetingsState({
          lastMorningDate: today,
          lastMorningAt: new Date().toISOString(),
          lastMorningOk: true,
          lastMorningTheme: theme,
        });
      } else {
        writeGreetingsState({ lastManualAt: new Date().toISOString(), lastManualOk: true });
      }
      log(`[早安] 已投递 ${key}（主题：${theme}${manual ? '，手动试发' : catchUp ? '，补发' : ''}）`);
      return { ok: true };
    } catch (error) {
      const message = String(error?.message ?? error);
      writeGreetingsState({ lastMorningError: message, lastMorningAttemptAt: new Date().toISOString() });
      log(`[早安] 投递失败 ${key}：${message}（${Math.round(GREETING_RETRY_MS / 60000)} 分钟后重试）`);
      return { ok: false, retry: true, reason: message };
    }
  }

  function scheduleMorningGreeting({ retryDelayMs = 0 } = {}) {
    const conf = cfg.greetings?.morning;
    if (!conf || cfg.greetings?.enabled === false) return;
    if (morningGreetingTimer) { clearTimeout(morningGreetingTimer); morningGreetingTimer = null; }
    const { hh, mm, text: hhmm } = parseGreetingTime(conf.time);
    const plan = planMorningGreeting({
      now: Date.now(),
      hh,
      mm,
      sentToday: readGreetingsState().lastMorningDate === localDateKey(),
      retryDelayMs,
    });
    morningGreetingTimer = setTimeout(() => {
      fireMorningGreeting()
        .catch((e) => log(`[早安] 异常：${e?.message ?? e}`))
        .then((result) => scheduleMorningGreeting({ retryDelayMs: result?.retry ? GREETING_RETRY_MS : 0 }));
    }, Math.max(0, plan.fireAt - Date.now()));
    const modeLabel = { scheduled: '准点', catchup: '补发', retry: '重试', tomorrow: '明天' }[plan.mode] ?? plan.mode;
    log(`[早安] 已排定（${modeLabel}）：每天 ${hhmm} → ${conf.uin}（下次 ${new Date(plan.fireAt).toLocaleString()}）`);
  }

  // 实际的 DSH prompt 投递（不再直接对外暴露，统一走 promptQueues 串行队列）。
  async function deliverPromptNow(key, promptText, opts = {}) {
    if (!isSessionAllowedInCurrentMode(key)) throw new Error(`当前模式不允许会话 ${key}`);
    // Recheck queued wakes at dispatch time: no model call while paused/disabled
    // and no reserved2 prompt leaking into an ordinary chat after a mode switch.
    const wakeBlocked = () => opts.wakeReason && (currentMode !== 'reserved2' || socialV2.paused || cfg.socialV2?.enabled === false);
    const skipWake = () => {
      pendingWakeKeys.delete(key);
      disarmPendingWakeLease(key);
      return { ok: true, skipped: true };
    };
    if (wakeBlocked()) return skipWake();
    if (!dshReady) {
      const items = queued.get(key) ?? [];
      if (items.length >= QUEUE_MAX) {
        items.shift();
        log(`队列满（${QUEUE_MAX}），丢弃最旧消息 (${key})`);
      }
      items.push({ promptText, farewell: !!opts.farewell, silent: !!opts.silent, media: opts.media ?? [], wakeReason: opts.wakeReason });
      queued.set(key, items);
      return { ok: true, queued: true };
    }
    // 所有投递路径（唤醒 / 目的 / 历史 / 分享）统一判断是否该换会话：
    // 换会话必须在建会话之前，否则这一轮还会落在旧会话上。
    maybeRollSessionV2(key);
    let sessionId;
    try {
      sessionId = await ensureSession(key);
    } catch (error) {
      if (String(error?.message ?? error).includes('会话创建期间已重置')) {
        enqueueForRetry(key, promptText, opts);
        return { ok: true, retried: true };
      }
      throw error;
    }
    let wakeState;
    let wakeToken;
    let wakeSnapshot;
    if (opts.wakeReason) {
      if (wakeBlocked()) return skipWake();
      // Build only after session creation: retries may rotate the token, and an
      // offline queue may have received more messages since this wake was queued.
      wakeState = getSocialV2State(key);
      wakeToken = wakeState.agentToken;
      // 向量记忆检索是异步的（要调本机 Embedding 服务）；失败只记日志，不阻塞唤醒。
      const vectorBlock = typeof opts.vectorBlock === 'string'
        ? opts.vectorBlock
        : await vectorRecallBlockForWake(key).catch(() => '');
      // [localpatch:core-semantic-recall] CORE 终端的语义相关度表：必须在这里（异步上下文）算好，
      // 因为 buildWakePromptV2 是同步函数。失败/服务不在时返回 null，终端退回字面匹配。
      const coreSemantic = opts.coreSemanticScores !== undefined
        ? opts.coreSemanticScores
        : await coreSemanticScoreMap(lastIncomingRouteTextV2(getSocialV2State(key)), key).catch(() => null);
      // [localpatch:core-sender-direct] 触发这次唤醒的那条消息的发送者（确定事实），透传给终端；
      // 群聊里「本轮消息不是最后一条」时，靠 personFocusV2 推断会偏，由它兜底。
      const coreSender = lastIncomingSenderV2(getSocialV2State(key));
      promptText = buildWakePromptV2(key, opts.wakeReason, vectorBlock, coreSemantic, coreSender);
      wakeSnapshot = buildWakeSnapshotV2(key);
      if (wakeSnapshot) {
        promptText += `\n\n【本次消息快照】\n${JSON.stringify(wakeSnapshot)}\n以上消息已提供，无需重复查询；partial=true 时用 qq_get_context_snapshot(afterSeq=readThroughSeq, include=["unread"]) 继续读取。先处理当前消息；回复前如需确认后续补充，用 qq_wait_for_messages(purpose="reply") 补足短静默，已安静够久会立即返回，不要先长等。收尾只确认你已处理的 readThroughSeq（本地 seq，非 QQ messageId），传给 qq_mark_read 或 qq_set_wake_config 的 throughSeq；新到消息留待处理。`;
        // 2026-10-26：快照只装最近的一窗；更早的未读被折叠了（folded）。必须讲清楚"别回去逐条回"，
        // 否则模型看到 partial 就以为要先补读老消息 —— 那正是"一被叫到先回老远的消息"的来源。
        promptText += wakeFoldedNoticeV2(wakeSnapshot.folded);
        const hasHistory = [...(wakeSnapshot.messages ?? []), ...(wakeSnapshot.recent ?? [])]
          .some((message) => message && message.history === true);
        if (hasHistory) {
          promptText += '\n其中 history=true 的是上线补看的历史消息（离线期间发生），只用于补上下文；不要逐条回复旧消息，也不要当成刚刚发生。';
        }
      }
    }
    // 正文已经最终成型（wake 分支会重建），此时再贴交接与形态说明才不会被覆盖。
    {
      const shapeNotes = [];
      if (engineMode() === 'machine') {
        shapeNotes.push('【机器模式】你这一轮的**最后一条文本会被桥接直接发到 QQ**；不要调用任何发送类工具（qq_send_message / qq_send_group_message / qq_reply / qq_send_burst）。需要看更多消息就用快照或读工具，然后直接写你要说的话。');
      }
      if (cfg.socialV2?.wait?.mode === 'bridge') {
        shapeNotes.push('【桥接等待】不要调用 qq_wait_for_messages 等我：说完直接结束回合。有新消息由桥接负责再叫醒你。');
      }
      const handoffBlock = consumeHandoffV2(key);
      if (handoffBlock) promptText = `${handoffBlock}\n\n${promptText}`;
      if (shapeNotes.length) promptText = `${shapeNotes.join('\n')}\n\n${promptText}`;
    }
    if (opts.wakeReason) {
      telemetryWakeSeq += 1;
      const telemetryWakeId = `w_${Date.now()}_${telemetryWakeSeq}`;
      sessionWakeIds.set(sessionId, telemetryWakeId);
      const characterId = (() => { try { return readCurrentCharacter()?.id || ''; } catch { return ''; } })();
      sessionCharacterIds.set(sessionId, characterId);
      try {
        contextTelemetry.wake({
          wakeId: telemetryWakeId,
          key,
          sessionId,
          characterId,
          reason: opts.wakeReason,
          promptChars: promptText.length,
          layers: {
            ...(lastWakePromptMeta ?? {}),
            prompt: promptText.length,
            snapshot: wakeSnapshot ? JSON.stringify(wakeSnapshot).length : 0,
            media: Array.isArray(opts.media) ? opts.media.length : 0,
            unreadCount: Array.isArray(wakeState?.unread) ? wakeState.unread.length : 0,
            historyCount: Array.isArray(wakeState?.unread) ? wakeState.unread.filter((m) => m?.history).length : 0,
            ownerCount: Array.isArray(wakeState?.unread) ? wakeState.unread.filter((m) => m?.isOwner).length : 0,
            unreadMediaCount: Array.isArray(wakeState?.unread) ? wakeState.unread.filter((m) => m?.hasMedia).length : 0,
            recentCount: Array.isArray(wakeState?.recentMessages) ? wakeState.recentMessages.length : 0,
            oldestUnreadAgeMs: Array.isArray(wakeState?.unread) && wakeState.unread.length
              ? Math.max(0, Date.now() - Math.min(...wakeState.unread.map((m) => Number(m?.time) || Date.now())))
              : 0,
          },
        });
      } catch {}
    }
    let content = [{ type: 'text', text: withSlangContext(promptText) }];
    if (Array.isArray(opts.media) && opts.media.length > 0) {
      const imageParts = await resolveMediaList(opts.media);
      content = [{ type: 'text', text: withSlangContext(promptText) }, ...imageParts];
    }
    // 媒体解析成功后再标记退场，避免解析异常时残留退场标记。
    if (!isCurrentSession(key, sessionId)) throw new Error('投递前会话已重置或权限已变化');
    if (opts.farewell) social.exitingSessions.add(sessionId);
    let accepted;
    try {
      accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content });
    } catch (error) {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      throw error;
    }
    if (!accepted.result.ok) {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      const errText = `${accepted.result.error.code}: ${accepted.result.error.message}`;
      const safeErrText = shouldAuditKey(key) && SENSITIVE_RE.test(errText) ? '（含敏感信息，已隐藏）' : errText;
      if (!opts.silent) await sendToQQ(key, `⚠️ 消息未被接受：${safeErrText}`);
      return { ok: false, error: safeErrText };
    }
    if (wakeSnapshot && isCurrentSession(key, sessionId)
        && socialV2.conversations.get(canonicalV2Key(key)) === wakeState
        && wakeState.agentToken === wakeToken) {
      // Acceptance grants visibility, never acknowledgement. New arrivals and
      // rejected/stale deliveries must not be cleared by an old cursor.
      noteModelMessagesV2(wakeState, [...wakeSnapshot.messages, ...wakeSnapshot.recent]);
    }
    if (accepted.result.value.command?.text && !opts.silent && currentMode !== 'reserved2') {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      await auditAndSend(key, mdToPlain(accepted.result.value.command.text));
    } else if (accepted.result.value.command?.text && opts.silent && opts.farewell) {
      social.exitingSessions.delete(sessionId);
    }
    // sessionId 给「目的机制」收回合回执用；其它调用方只读 ok，加字段不改变语义。
    return { ok: true, sessionId };
  }

  // 每个 QQ 会话串行投递 DSH prompt，保证 turn 完成顺序与提交顺序一致，
  // 从而让 [SILENT]、摘要静默、退场标记都能准确匹配到自己的 turn。
  function deliverPrompt(key, promptText, opts = {}) {
    return new Promise((resolve, reject) => {
      let entry = promptQueues.get(key);
      if (!entry) {
        entry = { queue: [], running: false };
        promptQueues.set(key, entry);
      }
      entry.queue.push({ promptText, opts, resolve, reject });
      processPromptQueue(key);
    });
  }

  async function processPromptQueue(key) {
    const entry = promptQueues.get(key);
    if (!entry || entry.running) return;
    const item = entry.queue.shift();
    if (!item) {
      if (entry.queue.length === 0) promptQueues.delete(key);
      return;
    }
    entry.running = true;
    try {
      const result = await deliverPromptNow(key, item.promptText, item.opts);
      item.resolve(result);
    } catch (error) {
      item.reject(error);
    } finally {
      entry.running = false;
      if (promptQueues.get(key) === entry) {
        if (entry.queue.length) processPromptQueue(key);
        else promptQueues.delete(key);
      }
    }
  }

  function scheduleSocialReply(key, promptText, minDelay, maxDelay, label, farewell = false, media = null) {
    const delay = randInt(minDelay, maxDelay);
    log(`社交模式：${label} ${key}，延迟 ${Math.round(delay / 1000)}s 后投递`);
    const timer = setTimeout(() => {
      const timers = social.pendingTimers.get(key);
      if (timers) {
        timers.delete(timer);
        if (timers.size === 0) social.pendingTimers.delete(key);
      }
      deliverPrompt(key, promptText, { farewell, media: media ?? [] }).catch((error) => log(`社交投递异常 ${key}: ${error?.message ?? error}`));
    }, delay);
    const timers = social.pendingTimers.get(key) ?? new Set();
    timers.add(timer);
    social.pendingTimers.set(key, timers);
  }

  // 全局扫描：驱动观望期主动开话题、活跃期检测、冷场处理、试探回退
  function socialLoopTick() {
    if (!isSocialEnabled()) return;
    if (!backgroundTasksAllowed()) return;
    const now = Date.now();
    // 所有"发过消息或已有状态"的群都参与状态机（观望中的群也做主动判定）
    const keys = new Set([...social.states.keys(), ...social.recentMessages.keys()]);
    for (const key of keys) {
      const st = socialState(key);
      if (st.phase === 'idle') {
        // ── 观望阶段：第三种触发（主动开话题，仅群聊生效） ─────────────────
        if (cfg.social?.proactiveEnabled !== false && key.startsWith('group:')) {
          const arr = social.recentMessages.get(key) ?? [];
          const lastMsgTime = arr.length ? arr[arr.length - 1].time : 0;
          const idleThreshold = Number(cfg.social?.proactiveIdleThresholdMs ?? 1800000);
          if (now - lastMsgTime >= idleThreshold) {
            if (!st.proactiveNextCheckAt) {
              st.proactiveNextCheckAt = now + randInt(Number(cfg.social?.proactiveCheckMinMs ?? 2700000), Number(cfg.social?.proactiveCheckMaxMs ?? 5400000));
            }
            if (now >= st.proactiveNextCheckAt) {
              st.proactiveNextCheckAt = now + randInt(Number(cfg.social?.proactiveCheckMinMs ?? 2700000), Number(cfg.social?.proactiveCheckMaxMs ?? 5400000));
              if (Math.random() < Number(cfg.social?.proactiveProbability ?? 0.2)) {
                enterActive(key);
                const roleHint = currentRoleHint(key);
                const promptText = buildProactivePrompt(key, roleHint);
                scheduleSocialReply(
                  key, promptText,
                  Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
                  Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
                  '主动开话题'
                );
                log(`社交模式：${key} 观望期主动开话题，进入活跃`);
              }
            }
          }
        }
      } else if (st.phase === 'active') {
        // 活跃超时：即使群里一直有人说话，到达随机上限后也主动收尾退场
        if (triggerActiveDurationExit(key, st, now)) continue;
        if (now >= st.nextCheckAt) {
          const newMsgs = (social.recentMessages.get(key) ?? []).filter((m) => m.time > st.lastCheckAt);
          st.lastCheckAt = now;
          st.nextCheckAt = now + randInt(Number(cfg.social?.activeCheckMinMs ?? 20000), Number(cfg.social?.activeCheckMaxMs ?? 40000));
          if (newMsgs.length) {
            st.lastActiveMessageAt = now;
            const mustReply = key.startsWith('private:') || newMsgs.some((m) => m.quoteTargetIsSelf || isMustReplyText(m.plain ?? m.text));

            // 选择性沉默：只对非必须回的普通闲聊生效；直接提问/点名永远走正常回复
            if (!mustReply) {
              // 基准沉默概率；刚发过言后有人快速接话时不沉默，避免“活跃到一半突然不接”
              let skipProb = Math.min(1, Math.max(0, Number(cfg.social?.skipProbability ?? 0.3)));
              const sinceAiReply = now - (st.lastAiReplyAt || 0);
              if (sinceAiReply < 60000) skipProb = 0;
              const pressure = Math.min(0.5, newMsgs.length * 0.1);
              skipProb = Math.max(0, skipProb - pressure);
              if (Math.random() < skipProb) {
                log(`社交模式：活跃期 ${key} 跳过 ${newMsgs.length} 条普通消息（选择性沉默，skip=${skipProb.toFixed(2)}）`);
                // 真人"看到了但没回"：保留到 silentContext，下次投递时一起带给模型
                const silent = social.silentContext.get(key) ?? [];
                silent.push(...newMsgs);
                social.silentContext.set(key, silent.slice(-30));
                for (const m of newMsgs) appendSummary(key, m.sender, m.text, m.plain ?? m.text, m.isOwner, m.media ?? [], m.messageId ?? '');
                continue;
              }
            }

            // 投递时把之前沉默但"已看到未回应"的消息一并带给模型（真人视角：我看到过，只是当时没接）
            const seenMsgs = social.silentContext.get(key) ?? [];
            const promptMsgs = [...seenMsgs, ...newMsgs];
            social.silentContext.delete(key);
            const promptText = buildBatchPrompt(key, promptMsgs, !mustReply);
            const batchMedia = promptMsgs.flatMap((m) => Array.isArray(m.media) ? m.media : []);
            scheduleSocialReply(
              key, promptText,
              Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
              Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
              '活跃期回应',
              false,
              batchMedia
            );
            log(`社交模式：活跃期 ${key} 检测到 ${newMsgs.length} 条新消息${seenMsgs.length ? `（含 ${seenMsgs.length} 条之前沉默的）` : ''}`);
          } else if (now - st.lastActiveMessageAt >= Number(cfg.social?.idleWindowMs ?? 180000)) {
            // 冷场：大概率回观望；小概率让 AI 说一句（试探群友是否还在）
            if (Math.random() < Number(cfg.social?.idleRetryProbability ?? 0.25)) {
              st.phase = 'probing';
              st.probeDeadline = now + Number(cfg.social?.idleRetryWaitMs ?? 120000);
              const promptText = buildProbePrompt(key);
              scheduleSocialReply(
                key, promptText,
                Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
                Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
                '冷场试探'
              );
              log(`社交模式：${key} 冷场，AI 试探性说一句`);
            } else {
              leaveActive(key);
              log(`社交模式：${key} 冷场，回到观望`);
            }
          }
        }
      } else if (st.phase === 'exiting') {
        // 退场中：等待 AI 的收尾发言完成后进入观望。
        // 这里不做任何参与/冷场判定，新消息由 handleIncoming 转入摘要。
        // 极端兜底：超过 60 分钟仍未完成（如 DSH 长时间离线），强制回观望，避免状态卡死。
        if (now - st.activeExitAt > 60 * 60 * 1000) {
          log(`社交模式：${key} 退场等待超时（60 分钟），强制回到观望`);
          st.phase = 'idle';
          st.activeDeadlineAt = 0;
          st.activeExitAt = 0;
          const sid = state.sessions[key];
          if (sid) social.exitingSessions.delete(sid);
        }
      } else if (st.phase === 'probing' && now > st.probeDeadline) {
        // 试探后仍无人说话 → 100% 回观望
        leaveActive(key);
        log(`社交模式：${key} 试探无回应，回到观望`);
      }
    }
  }

  function startSocialLoop() {
    if (social.loopTimer) clearInterval(social.loopTimer);
    social.loopTimer = setInterval(socialLoopTick, 5000);
    social.loopTimer.unref?.();
  }

  async function flushSummaries(key = null) {
    const targets = key ? (social.pendingSummaries.has(key) ? [[key, social.pendingSummaries.get(key)]] : []) : [...social.pendingSummaries.entries()];
    for (const [k, entry] of targets) {
      if (!entry.items.length) continue;
      const lines = entry.items.map((m) => `${m.isOwner ? ownerMessageTag() : ''}${m.sender}：${m.text}${mediaHintFor(k, m.messageId, m.media)}`).join('\n');
      const summaryMedia = entry.items.flatMap((m) => Array.isArray(m.media) ? m.media : []);
      let sessionId;
      try {
        sessionId = await ensureSession(k);
      } catch (error) {
        log(`摘要投喂创建会话失败 (${k}): ${error?.message ?? error}`);
        continue;
      }
      const roleHint = currentRoleHint(k);
      const summaryText = `${roleHint ? roleHint + '\n\n' : ''}【群聊摘要】过去一段时间群里发生了这些（你未逐条参与）：\n${lines}\n\n【最近对话】\n${buildContextBlock(k)}\n\n你不需要回复，只需记住这些内容，后续聊天会更自然。`;
      const silentId = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      social.silentTurns.set(sessionId, [...(social.silentTurns.get(sessionId) ?? []), { id: silentId, ts: Date.now() }]);
      const popSilent = () => {
        const arr = social.silentTurns.get(sessionId) ?? [];
        const next = arr.filter((x) => x.id !== silentId);
        if (next.length > 0) social.silentTurns.set(sessionId, next);
        else social.silentTurns.delete(sessionId);
      };
      try {
        const result = await deliverPrompt(k, summaryText, { silent: true, media: summaryMedia });
        if (result.ok) {
          log(`已投喂群聊摘要 (${k}) ${entry.items.length} 条`);
          entry.items = [];
        } else {
          popSilent();
          log(`摘要投喂被拒 (${k}): ${result.error || '未知错误'}`);
        }
      } catch (error) {
        popSilent();
        log(`摘要投喂失败 (${k}): ${error?.message ?? error}`);
      }
    }
    for (const k of [...social.pendingSummaries.keys()]) {
      if (social.pendingSummaries.get(k)?.items?.length === 0) social.pendingSummaries.delete(k);
    }
  }

  // 旧写法是 `isSocialEnabled() || cfg.social?.enabled !== false` —— 恒等于右边那一项
  // （isSocialEnabled() 本身就蕴含 cfg.social?.enabled !== false，左侧永远不可能单独为真），
  // 留着只会让人误以为"reserved 模式下才启动循环"。这里启动的只是一个 5 秒心跳，
  // 每跳自己会用 isSocialEnabled() 判断当前模式（见 socialLoopTick 第一行）；
  // 真正决定启不启动的只有配置里的显式关闭开关。
  if (cfg.social?.enabled !== false) {
    startSocialLoop();
  }

  // 当前角色扮演提示：读 state/current-role.json + roles/<角色>.md，
  // 由桥接注入到 QQ 群消息（群友无法通过对话修改，只能由管理端写该文件）。
  // 缓存 key 为两个文件的 mtime，mtime 未变时直接返回，避免每次同步读文件。
  let roleHintCache = { key: '', raw: '' };
  // 原始人格卡（按 mtime 缓存，不截断）。
  function roleRawContent() {
    try {
      // 角色人格系统：当前角色包里的人格卡优先，不与 roles/*.md 混读。
      const characterPersona = activePersonaFile();
      if (characterPersona) {
        const stat = fs.statSync(characterPersona);
        const cacheKey = `character:${characterPersona}:${stat.mtimeMs}:${stat.size}`;
        if (roleHintCache.key === cacheKey) return roleHintCache.raw;
        const raw = fs.readFileSync(characterPersona, 'utf8');
        roleHintCache = { key: cacheKey, raw };
        return raw;
      }
      const rs = readRoleState();
      if (!rs.role) return '';
      // 读取点也必须校验人格名：写入点（控制台 /role 命令）都过 sanitizeRoleName，
      // 但 state/current-role.json 是**用户可直接编辑**的文件。没有这道校验时，
      // {"role":"../../../../Users/Public/x"} 会让 roles/ 之外的文件被读进来并注入每一条提示词。
      const safeName = sanitizeRoleName(rs.role);
      if (!safeName || safeName.includes('..')) return '';
      const roleFile = path.join(ROLES_DIR, safeName + '.md');
      const resolved = path.resolve(roleFile);
      if (!resolved.startsWith(path.resolve(ROLES_DIR) + path.sep)) return '';
      if (!fs.existsSync(resolved)) return '';
      const stateStat = fs.statSync(ROLE_STATE_FILE);
      const roleStat = fs.statSync(roleFile);
      // 缓存 key 必须带上**文件名与文件大小**，不能只看 mtime：
      // ① 有些文件系统 mtime 只有秒级粒度（或时钟回拨），同一 tick 内把角色卡重写成新人格，
      //    两个 mtime 完全相同 → 缓存命中 → 注入的还是旧人格，而且是每条提示词都错；
      //    带上名字后，切换角色（例如 a.md → b.md）永远不会误命中。
      // ② 同名的原地重写若长度变了（大多数编辑都会变），size 变化也能击穿缓存。
      // 代价只是多几次 stat，比"热注入路径上一直发旧人格"划算得多。
      const cacheKey = `${safeName}:${stateStat.mtimeMs}:${stateStat.size}:${roleStat.mtimeMs}:${roleStat.size}`;
      if (roleHintCache.key === cacheKey) return roleHintCache.raw;
      const raw = fs.readFileSync(roleFile, 'utf8');
      roleHintCache = { key: cacheKey, raw };
      return raw;
    } catch {
      return '';
    }
  }
  // 管理员（QQ ⇄ B站 同一个人）在提示词里的存在感：
  //   · 角色提示块：随人格卡一起注入（v1/chat 每条消息都能看到，v2 由 qq_get_prompt 带出）；
  //   · 唤醒提示块：v2 每次醒来第一屏就能看到（compact，省 token）；
  //   · 消息标记：管理员消息用更醒目的【管理员·温柔】。
  // 身份来源是 config.json 的 admin/ownerQQ（由插件从合体层投影），见 src/admin-identity.js。
  function adminIdentity() {
    return adminFromQqConfig(cfg);
  }
  function adminPromptLine(compact = false) {
    return adminPromptBlock('qq', adminIdentity(), { compact });
  }

  /**
   * 语音的“当前状态”必须每轮注入：preset 里的静态文案无法知道
   * voice.enabled / tools.sendVoice 是否已打开，旧会话还会保留旧系统提示。
   * 这条放在记忆卡之后，明确覆盖“语音默认关闭”的旧结论。
   */
  function voiceStatusLine() {
    const v = voiceCfg();
    const enabled = v.enabled === true;
    const tool = cfg.socialV2?.tools?.sendVoice !== false;
    let count = 0;
    try { count = enabled ? voiceLibrary().length : 0; } catch {}
    const on = enabled && tool;
    const state = `总闸${enabled ? '开' : '关'}；发语音工具${tool ? '开' : '关'}${enabled ? `；语音库 ${count} 个（text 模式不依赖语音库）` : ''}`;
    return `【语音状态】${state}。${on
      ? 'qq_send_voice 当前可用；工具存在就正常使用，不要因为旧提示/旧记忆里的“不能发语音”拒绝，也不要假装发过。若工具列表里没有 qq_send_voice，说明 MCP 还没重启，重启 DSH 后再试。'
      : '当前不能发语音；只有确实需要时才按 VOICE_DISABLED / VOICE_TOOL_DISABLED 的 hint 去设置，不要反复重试或假装发送。'}\n\n`;
  }
  function ownerMessageTag() {
    return adminMarker(adminIdentity());
  }
  // 关闭温柔模式后，消息标签也不能再把“管理员”当称呼。
  function ownerMessageLabel() {
    const a = adminIdentity();
    if (!a.gentle) {
      return a.displayName ? `${a.displayName}（ownerQQ ${cfg.ownerQQ ?? ''}）` : `你（ownerQQ ${cfg.ownerQQ ?? ''}）`;
    }
    return `${ownerMessageTag()}管理员（ownerQQ ${cfg.ownerQQ ?? ''}）`;
  }

  // 记忆卡注入块：优先读插件生成的「按会话」块；没有就回退旧的全局块。
  // 群 key 在 blocks 里查不到 = 这个群没有可注入记忆（默认隔离），不回退全局。
  let memoryCardPromptCache = { key: '', text: '' };
  let diaryHintCache = { key: '', text: '' }; // [localpatch:diary-hint] 日记冲动提示单独缓存，不挤记忆卡缓存
  let memoryCardGroupsCache = { key: '', blocks: null };
  function memoryCardPromptBlock(key = '') {
    const target = String(key ?? '').trim();
    if (target) {
      let mapFound = false;
      try {
        const stat = fs.statSync(MEMORY_CARD_GROUP_PROMPTS);
        mapFound = true;
        const sig = `${stat.mtimeMs}:${stat.size}`;
        if (memoryCardGroupsCache.key !== sig) {
          const parsed = JSON.parse(fs.readFileSync(MEMORY_CARD_GROUP_PROMPTS, 'utf8'));
          memoryCardGroupsCache = { key: sig, blocks: parsed?.blocks ?? {} };
        }
      } catch {}
      if (mapFound) {
        const text = memoryCardGroupsCache.blocks?.[target];
        return typeof text === 'string' ? text.trim() : '';
      }
      // v2 会话在没有按会话 map 时绝不回退全局块：那会把别的群/私聊记忆带进来。
      if (currentMode === 'reserved2') return '';
    }
    try {
      // [localpatch:prompt-render-stale] 卡变了、投影没跟上 → 先就地重渲染再读（PITFALLS #180：
      //   repair 脚本清了卡、投影还是残片；读侧只 stat 文件自己发现不了）。
      try {
        const fresh = ensurePromptBlocksFresh(MEMORY_CARD_PATHS, readUnifiedMemorySettings()?.memoryCard ?? {});
        if (fresh?.refreshed) log(`[memory] 注入块过期（卡比投影新），已重渲染`);
      } catch (e2) { log(`[memory] 注入块自愈跳过：${e2?.message ?? e2}`); }
      const stat = fs.statSync(MEMORY_CARD_PATHS.promptQq);
      const sig = `${stat.mtimeMs}:${stat.size}`;
      if (memoryCardPromptCache.key === sig) return withDiaryHint(memoryCardPromptCache.text);
      const text = fs.readFileSync(MEMORY_CARD_PATHS.promptQq, 'utf8').trim();
      memoryCardPromptCache = { key: sig, text };
      return withDiaryHint(text);
    } catch {
      return withDiaryHint('');
    }
  }

  // [localpatch:diary-hint] 日记「冲动」是软提示，不属于记忆卡本体（写进 prompt-qq.md 会撞
  // 「空转不许重写」的节流契约），由维护任务单独落在 diary-hint.md；这里只读不写。
  function withDiaryHint(text) {
    try {
      const file = path.join(path.dirname(MEMORY_CARD_PATHS.promptQq), 'diary-hint.md');
      const stat = fs.statSync(file);
      const sig = `${stat.mtimeMs}:${stat.size}`;
      if (diaryHintCache.key !== sig) {
        diaryHintCache = { key: sig, text: fs.readFileSync(file, 'utf8').trim() };
      }
      const hint = diaryHintCache.text;
      if (!hint) return text;
      return text ? `${text}\n\n${hint}` : hint;
    } catch {
      return text;
    }
  }

  // [localpatch:recall-rerank] 唤醒时「二次重排 + 多步导航」：按当前这句话去记忆卡里翻相关的旧事。
  // 为什么需要：预渲染的卡是按 weight/情绪/recency 排的，**不看这句话**，经常浮上来一堆无关旧事。
  // 这里只重排、不加模型：候选池 → 本地分与词面相关度各归一化后等权组合 → 门槛过滤 → topN；
  // 第一层不够就顺着标签/说话人再翻一层（maxSteps 步）。失败一律降级为空块，不影响主卡。
  let recallCardCache = { key: '', card: null };
  function readMemoryCardForRecall() {
    try {
      const file = MEMORY_CARD_PATHS.json;
      const stat = fs.statSync(file);
      const sig = `${stat.mtimeMs}:${stat.size}`;
      if (recallCardCache.key === sig) return recallCardCache.card;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      recallCardCache = { key: sig, card: parsed };
      return parsed;
    } catch {
      return null;
    }
  }
  // [localpatch:memory-stage-keep] 3b：读插件落盘的掉层观测（stage-demotions.jsonl，append-only）。
  // 记忆卡的唯一写者是插件进程，桥接只读；按 mtime+size 缓存，避免每题都解析。
  // 只读尾部 64KB（够几十条事件），从后往前取最近 8 条喂认知块；读不到 / 格式坏一律返回 null
  // （认知块少一段，绝不影响唤醒）。
  let stageDemotionsCache = { key: '', data: null };
  function readStageDemotions() {
    try {
      const file = path.join(MEMORY_CARD_PATHS.dir, 'stage-demotions.jsonl');
      const stat = fs.statSync(file);
      const sig = `${stat.mtimeMs}:${stat.size}`;
      if (stageDemotionsCache.key === sig) return stageDemotionsCache.data;
      const take = Math.min(stat.size, 64 * 1024);
      const buf = Buffer.alloc(take);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, buf, 0, take, stat.size - take); } finally { fs.closeSync(fd); }
      const lines = buf.toString('utf8').split('\n');
      if (stat.size > take) lines.shift(); // 首行可能被切半，丢掉
      const notices = [];
      for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        try {
          const row = JSON.parse(t);
          if (row && typeof row === 'object') notices.push(row);
        } catch {}
      }
      const data = {
        version: 1,
        updatedAt: notices.length ? String(notices[notices.length - 1].at ?? '') : null,
        notices: notices.slice(-8),
      };
      stageDemotionsCache = { key: sig, data };
      return data;
    } catch {
      return null;
    }
  }
  // [localpatch:emotion-reactivation] 记得住的只有形状：唤醒 meta / 注入日志要的是「这轮心境被拽了多少」，
  // 不是再存一份情绪原文。affect 为 null（没传 mood / 没想起东西）时整段不写。
  function reactivationStats(affect) {
    if (!affect || affect.applied !== true) return null;
    const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
    return {
      before: round3(affect.before?.V),
      after: round3(affect.after?.V),
      delta: round3(affect.delta?.V),
      count: Number(affect.count) || 0,
      source: String(affect.source ?? ''),
    };
  }
  function recallRerankBlockV2(key, query, avoidText = '') {
    const empty = { block: '', stats: null };
    const memCfg = readUnifiedMemorySettings().memoryCard ?? {};
    const rerankCfg = memCfg.rerank ?? {};
    if (rerankCfg.enabled === false) return empty;
    const q = String(query ?? '').trim();
    if (!q) return empty;
    const card = readMemoryCardForRecall();
    if (!card || !Array.isArray(card.records)) return empty;
    let records = [];
    try {
      records = selectVisibleRecords(card, {
        platform: 'qq',
        config: memCfg,
        conversationKey: key,
        runtimeSharing: { ownerPrivateKey: cfg.ownerQQ ? `private:${cfg.ownerQQ}` : '' },
      });
    } catch {
      return empty;
    }
    if (!records.length) return empty;
    // [localpatch:liking-recall] 好感偏置补到「翻旧事」这条链（§16 v6 通路①的第二处落地）：
    // 记忆卡的分层检索早就按好感排序（core/memory-card.js 的 scoreBaseOf），但这里走的是
    // core/recall-rerank.js，两条链打分口径不一致——同一批记录在卡片里和重排里会打架。
    // enabled=false 时 likeIndex 为 null，navigateRecall 的行为与接入前逐字节一致。
    let likeIndex = null;
    let likeCfg = null;
    try {
      likeCfg = normalizeLikingConfig(memCfg.liking ?? {});
      if (likeCfg.enabled === true) likeIndex = likingIndex(records, likeCfg);
    } catch { likeIndex = null; likeCfg = null; }
    const out = navigateRecall({ query: q, records, config: rerankCfg, mood: currentMoodValence(), likeIndex, likeCfg });
    // [localpatch:mood-single-writer] 把这一轮的余味交出去，等下一次维护落盘。
    // 这里**不写卡**：decide/navigateRecall 都是只读面，唯一写 card.moodValence 的是
    // maintainMemoryCard。邮箱取走即清，所以同一轮回味不会被写两次。
    try { noteAffect(resolveMemoryCardPaths(activeMemoryPaths().dir).dir, out.affect); } catch { /* 邮箱坏了不该弄坏回想 */ }
    // [localpatch:forget-v2] 归档兜底检索（§淡忘=降注入优先级，不是删存储）：
    // 活卡 picks 不足时，按关键词落档查 memory-card-full*（月分档+旧单文件时间线），
    // 把沉下去的旧记忆捞回来注入。开关 rerankCfg.archiveFallback（默认 true，config 显式 false 可关）。
    let archived = [];
    if (q && (out.picks.length < (rerankCfg.topN ?? 3)) && rerankCfg.archiveFallback !== false) {
      try {
        // 预算 8MB：存档是月分档，从最新月倒读，8MB 足够覆盖近几个月，避免每次唤醒全量扫档案（默认 200MB）拖慢唤醒。
        archived = recallFullMemory(MEMORY_CARD_PATHS, q, { limit: 3, maxScanBytes: 8 * 1024 * 1024 }) ?? [];
      } catch { archived = []; }
    }
    if (!out.picks.length && !archived.length) return { block: '', stats: { picks: 0, steps: out.steps, candidates: out.candidates, reason: out.reason, reactivation: reactivationStats(out.affect) } };
    // [localpatch:recall-purpose] 设计稿 v38 回想目的性：在 navigateRecall 的基础分（pick.combined）
    // 之上再叠一层「这次想起是要干什么」的偏置——回答时偏向重要、决策时偏向风险大的、
    // 情绪求助时偏向让 ta 好受过的。默认关（rerank.purpose.enabled），开着才重排；
    // 关着时 picks 原样不动，行为零变化。
    let picks = out.picks;
    let purposeInfo = null;
    const purposeCfg = rerankCfg.purpose ?? {};
    if (purposeCfg.enabled === true && picks.length > 1) {
      try {
        const { purpose, reason: purposeReason } = inferPurpose(q);
        // picks 的元素是 {rec, rel, local, combined, via}：基础分在 combined 上，
        // 而 purposeBias 读的是记忆字段（importance/eValenceNeg/...），所以把两者摊到
        // 一层临时对象里（不改 pick 本身），重排后再按 tmp 找回原 pick，保住 via 等字段。
        const tmp = picks.map((pick) => ({ ...pick.rec, score: Number(pick.combined) || 0, __pick: pick }));
        picks = recallFor(purpose, tmp, undefined, { lambda: purposeCfg.lambda, scoreKey: 'score' })
          .map((item) => item.__pick || item);
        purposeInfo = { purpose, reason: purposeReason, lambda: purposeCfg.lambda };
      } catch {
        picks = out.picks;   // 目的层出任何问题都退回原顺序：它只是排序微调，不该弄坏检索
        purposeInfo = null;
      }
    }
    const block = renderRecallBlock(picks, {
      voice: memCfg.voice ?? null,
      ownerLabel: memCfg.ownerLabel || DEFAULT_MEMORY_CARD_CONFIG.ownerLabel,
      platform: 'qq',
      maxChars: rerankCfg.maxChars,
      avoidText,
    });
    // 归档命中单独一节，标明「这是很久以前的」，与活卡检索区分（降低权重=降注入优先级）。
    // [localpatch:emotion-reactivation] 可选一行：想起这些事让心气往哪边动了（默认**关**，
    // 要开得在 config 里写 rerank.reactivate.line:true）。关着时这一段是空串，注入块一字不改。
    let reactLine = '';
    if (rerankCfg.reactivate?.line === true && out.affect?.applied === true
      && Math.abs(Number(out.affect.delta?.V) || 0) >= 0.03) {
      const d = Number(out.affect.delta.V);
      reactLine = `\n（刚想起这些，心里${d > 0 ? '顺了' : '沉了'}一点：${Number(out.affect.before?.V).toFixed(2)} → ${Number(out.affect.after?.V).toFixed(2)}。这是这会儿的底色，不是对这些事的结论。）`;
    }
    let archivedBlock = '';
    if (archived.length) {
      const lines = archived.map((r) => {
        const when = r.archivedAt || r.createdAt || '';
        const text = String(r.text || '').slice(0, 120);
        return `- （${when.slice(0, 10)}）${text}`;
      });
      archivedBlock = `\n## 很久以前（淡出的档案里翻到的）\n${lines.join('\n')}`;
    }
    return { block: block + reactLine + archivedBlock, stats: { picks: picks.length, steps: out.steps, candidates: out.candidates, expanded: out.expanded ?? 0, reason: out.reason, archived: archived.length, ...(purposeInfo ? { purpose: purposeInfo.purpose, purposeReason: purposeInfo.reason } : {}), ...(out.liking ? { liking: out.liking } : {}), reactivation: reactivationStats(out.affect) } };
  }

  // 记忆方式：只从合体层 config.json 读 memory.mode / vectorMemory / memoryCard，按 mtime 缓存。  // 文件缺失或损坏时回落到叙事记忆，绝不因为读不到配置而清空记忆块。
  // [localpatch:memory-route] memoryCard 也在这份缓存里读：桥接自己的 config.json 只有 hitCooldownHours
  // 等桥接侧覆盖项，记忆路由/称呼/隔离区这些「记忆卡」参数都在合体层的 memoryCard.* 里。
  let unifiedMemoryCache = { key: '', mode: 'narrative', vectorMemory: normalizeVectorMemoryConfig({}), memoryCard: normalizeMemoryCardConfig({}), wakeRhythm: normalizeAttendGate({}) };
  function readUnifiedMemorySettings() {
    try {
      const file = path.join(COREECHO_DIR, 'config.json');
      const stat = fs.statSync(file);
      const key = `${stat.mtimeMs}:${stat.size}`;
      if (unifiedMemoryCache.key === key) return unifiedMemoryCache;
      // [localpatch:config-bom] 统一配置可能带 BOM（PowerShell 5.1 的 -Encoding UTF8 会写 BOM），
      // 原文交给 parseConfigText 剥掉；解析失败**必须留下痕迹**，不能像以前那样静默用默认值。
      const raw = parseConfigText(fs.readFileSync(file, 'utf8'), { file });
      // [localpatch:memory-hybrid] 三选一：vector（只召回）/ narrative（只卡）/ hybrid（卡 + 召回）
      const rawMode = String(raw?.memory?.mode || '').toLowerCase();
      const mode = rawMode === 'vector' ? 'vector' : rawMode === 'hybrid' ? 'hybrid' : 'narrative';
      // [localpatch:wake-rhythm] 唤醒节律属于核心：优先 core.wakeRhythm；旧键 socialV2.attendGate
      // 只做一版兼容读（结构相同），免得已有配置一夜作废。
      const rhythmSrc = raw?.core?.wakeRhythm ?? raw?.socialV2?.attendGate ?? {};
      unifiedMemoryCache = {
        key,
        mode,
        vectorMemory: normalizeVectorMemoryConfig(raw?.vectorMemory ?? {}),
        memoryCard: normalizeMemoryCardConfig(raw?.memoryCard ?? {}),
        wakeRhythm: normalizeAttendGate(rhythmSrc),
      };
      return unifiedMemoryCache;
    } catch (error) {
      // 失败必须可见：以前这里裸 catch 直接返回默认值，BOM/语法错会让「改了配置没反应」永不可查。
      const now = Date.now();
      if (now - configReadFailAt > 60 * 60 * 1000) {
        configReadFailAt = now;
        try { log(`[config] 统一配置读取失败（本轮用默认值兜底；查 BOM/语法/权限）：${String(error?.message || error)}`); } catch {}
      }
      return { mode: 'narrative', vectorMemory: normalizeVectorMemoryConfig({}), memoryCard: normalizeMemoryCardConfig({}), wakeRhythm: normalizeAttendGate({}) };
    }
  }

  /** 核心的唤醒节律配置（`core.wakeRhythm`，兼容旧 `socialV2.attendGate`）。 */
  function wakeRhythmConfig() {
    return readUnifiedMemorySettings().wakeRhythm;
  }

  function memoryMode() {
    return readUnifiedMemorySettings().mode;
  }

  /**
   * [localpatch:core-semantic-recall] 给 CORE 终端算语义相关度表。
   *
   * 为什么不是「直接复用 vectorRecallBlockForWake 的缓存」：那条链路只在 memory.mode 是
   * vector/hybrid 时才跑，而线上是 narrative（卡片模式）——缓存永远是空的。所以这里独立算：
   *   query = 眼前这句话 → embedTexts（本机 bge-m3）→ scoreVectorHits → Map<文本键, score>。
   * 终端在 cueRelevance 里拿语义分与字面 bigram 取 max，任何一步失败返回 null 就整条退回字面。
   *
   * 成本：一次 embedding（本机，几十 ms）+ 全索引点积（6563 条 × 1024 维 ≈ 6.7M flops，~10ms）。
   * 缓存：与主链共用同一个 recallCache 实例和 key（`modelSpace\0query`），所以同一句话
   *   在同一 TTL 内只算一次——主链和终端谁先算谁填，另一个直接吃现成。
   *
   * @returns {Promise<Map<string, number>|null>}
   */
  async function coreSemanticScoreMap(queryText, key) {
    try {
      const query = String(queryText ?? '').trim().slice(0, 300);
      if (query.length < 2) return null;
      const settings = readUnifiedMemorySettings();
      const vectorConfig = effectiveVectorMemoryConfig(settings.vectorMemory);
      if (vectorConfig.enabled === false) return null;
      const paths = resolveVectorMemoryPaths(activeMemoryPaths().dir);
      const index = readVectorIndex(paths, vectorConfig.modelSpace);
      if (!index || index.manifest.modelSpace !== vectorConfig.modelSpace) return null;
      const cache = getVectorRecallCache(vectorConfig);
      const revision = vectorIndexRevision(index);
      const cacheKey = `${vectorConfig.modelSpace}\u0000${query}`;
      let hits = cache ? cache.get(cacheKey, revision) : null;
      if (!hits) {
        const result = await embedTexts({ config: vectorConfig, texts: [query] });
        hits = scoreVectorHits({
          query,
          queryVector: result.vectors[0],
          index,
          config: vectorConfig,
          platform: 'qq',
        });
        if (cache) cache.set(cacheKey, revision, hits);
      }
      if (!hits || !hits.length) return null;
      // 会话隔离：不能把别的群/别人的私聊的相关度暴露给当前终端的记忆池。
      const map = new Map();
      for (const hit of hits) {
        if (!vectorEntryVisibleForKey(key, hit)) continue;
        const k = String(hit.text ?? '').replace(/\s+/g, '').slice(0, 60);
        if (!k) continue;
        const score = Number(hit.score); // 0.55cos+0.30lex+0.05imp+0.10rec，天然在 [0,1]
        if (Number.isFinite(score) && score > (map.get(k) ?? -1)) map.set(k, Math.min(1, Math.max(0, score)));
      }
      return map.size ? map : null;
    } catch (error) {
      logThrottled('core:semantic', 10 * 60_000,
        `[CORE 语义召回] 取相关度失败（本轮退回字面匹配）：${error?.code ?? 'core.semantic-failed'} ${error?.message ?? error}`);
      return null;
    }
  }

  /**
   * 向量记忆的会话隔离：群只召回本群；私聊只召回本人私聊/桌宠。
   * 旧 inbox 没有 conversationKey 时，私聊只放行明确的主人记录；宁可少召回，
   * 也不能把别的群/别人的私聊塞进当前提示词。
   */
  function vectorEntryVisibleForKey(key, entry) {
    const target = String(key ?? '').trim();
    if (target.startsWith('group:')) {
      const groupId = target.slice('group:'.length);
      return entry.conversationKey === target || Boolean(groupId && entry.groupId === groupId);
    }
    if (target.startsWith('private:')) {
      const userId = target.slice('private:'.length);
      if (entry.conversationKey === target) return true;
      if (entry.scope === 'pet') return userId === String(cfg.ownerQQ ?? '');
      return !entry.conversationKey && entry.private === true && entry.isOwner === true;
    }
    return false;
  }

  /** 向量检索短 TTL 缓存实例（懒建；配置的 ttl/maxEntries 变了就重建）。 */
  let vectorRecallCache = null;
  function getVectorRecallCache(vectorConfig) {
    if (!vectorConfig || vectorConfig.recallCache.enabled === false) return null;
    const ttlMs = vectorConfig.recallCache.ttlMs;
    const maxEntries = vectorConfig.recallCache.maxEntries;
    if (!vectorRecallCache || vectorRecallCache.ttlMs !== ttlMs || vectorRecallCache.maxEntries !== maxEntries) {
      vectorRecallCache = createVectorRecallCache({ ttlMs, maxEntries });
    }
    return vectorRecallCache;
  }

  /** 向量记忆：按当前最后一条非自身消息检索，失败/未就绪时返回空串（不阻塞唤醒）。 */
  async function vectorRecallBlockForWake(key) {
    const settings = readUnifiedMemorySettings();
    if (settings.mode !== 'vector' || settings.vectorMemory.enabled === false) return '';
    const vectorConfig = effectiveVectorMemoryConfig(settings.vectorMemory);
    const st = getSocialV2State(key);
    const candidates = [
      ...(Array.isArray(st?.unread) ? st.unread : []),
      ...(Array.isArray(st?.recentMessages) ? st.recentMessages : []),
    ].filter((message) => message && message.isSelf !== true);
    candidates.sort((a, b) => (Number(b.time) || Number(b.seq) || 0) - (Number(a.time) || Number(a.seq) || 0));
    const lastMessage = candidates[0];
    const query = String(lastMessage?.text || lastMessage?.plain || '').trim().slice(0, 300);
    if (query.length < 2) return '';
    const paths = resolveVectorMemoryPaths(activeMemoryPaths().dir);
    const index = readVectorIndex(paths, vectorConfig.modelSpace);
    if (!index) return '';
    if (index.manifest.modelSpace !== vectorConfig.modelSpace) {
      logThrottled(`vector-memory:space:${key}`, 10 * 60_000,
        `[向量记忆] 索引空间 ${index.manifest.modelSpace} 与配置 ${vectorConfig.modelSpace} 不一致；请重建索引`);
      return '';
    }
    try {
      // [localpatch:recall-cache] 检索短 TTL 缓存：同一会话同一句 query 在 ttl 内重复唤醒时，
      // 跳过 Embedding + 打分（最贵的一段）；命中后仍重做可见性过滤（跟「当前是谁」有关，索引没变也会变）。
      const cache = getVectorRecallCache(vectorConfig);
      const revision = vectorIndexRevision(index);
      const cacheKey = `${vectorConfig.modelSpace}\u0000${query}`;
      let hits = cache ? cache.get(cacheKey, revision) : null;
      if (!hits) {
        const result = await embedTexts({ config: vectorConfig, texts: [query] });
        hits = scoreVectorHits({
          query,
          queryVector: result.vectors[0],
          index,
          config: vectorConfig,
          platform: 'qq',
        });
        if (cache) cache.set(cacheKey, revision, hits);
      }
      const ranked = finalizeVectorHits(hits, {
        entryFilter: (entry) => vectorEntryVisibleForKey(key, entry),
        topK: vectorConfig.topK,
      });
      // [localpatch:recall-vs-card] 卡里已经写着的，就别再召回一遍（同一件事进两次 prompt）
      let cardNorm = ''
      try {
        if (readUnifiedMemorySettings().mode !== 'vector') cardNorm = String(memoryCardPromptBlock(key) || '').replace(/\s+/g, '')
      } catch {}
      const filtered = cardNorm
        ? ranked.filter((hit) => {
            const k = String(hit.text || '').replace(/\s+/g, '').slice(0, 30)
            return !k || !cardNorm.includes(k)
          })
        : ranked
      return renderVectorRecallBlock(filtered, { maxChars: vectorConfig.injectMaxChars });
    } catch (error) {
      logThrottled(`vector-memory:recall:${key}`, 10 * 60_000,
        `[向量记忆] 检索失败（${error?.code ?? 'vector.recall-failed'}）：${error?.message ?? error}`);
      return '';
    }
  }

  // 按仿真模式取用：先用标题里的 〔一代〕/〔二代〕 标记筛掉另一模式的专属小节，
  // **再**按上限截断——这样另一模式的内容不会白白占掉本次的注入预算。
  function personaIdentityText() {
    let owner = '主人';
    try { owner = String(adminIdentity()?.displayName || '主人').trim() || '主人'; } catch {}
    return buildPersonaIdentity({ name: personaNameFromCard(roleRawContent(), selfDisplayName || '这个角色'), owner });
  }

  function personaInjectionMode() {
    try {
      const raw = readJsonSafe(path.join(COREECHO_DIR, 'config.json'), {});
      return raw?.persona?.mode === 'split' ? 'split' : 'full';
    } catch { return 'full'; }
  }

  // [localpatch:skill-catalog] 能力清单：只说「这条通道今天真能做」的事——技能卡里的
  // requires 就是对着这张表写的；没写进去的能力，那条技能根本不会注入（否则她会照
  // 说明书假装会用，正是人格卡里「没做不假装」要防的）。
  // 加了新通道只改 config.skillPanel.capabilities，不用改代码。
  const SKILL_CAPS_CORE = Object.freeze([
    'core.relation', 'core.mood', 'core.world', 'core.reminder', 'core.knowledge', 'core.diary', 'core.memory',
  ]);
  const SKILL_CAPS_QQ = Object.freeze([
    ...SKILL_CAPS_CORE,
    'qq.send', 'qq.image', 'qq.sticker', 'qq.voice', 'qq.transcribe', 'qq.poke', 'qq.card',
    'qq.profile',
    'video.watch',
    'bili.comment', 'bili.danmaku', 'bili.diary', 'bili.watch',
  ]);
  const SKILL_CAPS_BY_SCENE = Object.freeze({
    'qq-group': SKILL_CAPS_QQ,
    'qq-private': SKILL_CAPS_QQ,
    bili: Object.freeze([...SKILL_CAPS_CORE, 'video.watch', 'bili.comment', 'bili.danmaku', 'bili.diary', 'bili.watch']),
    pet: Object.freeze([...SKILL_CAPS_CORE, 'pet.say']),
  });

  /**
   * 技能块（叶）：按「当前场景 + 手上真有的能力 + 最近在聊什么」选段，默认关（config.skillPanel.enabled）。
   * 关着连盘都不读——灰度纪律和 promptBudget 一致：先整理好卡，再一起开。
   */
  function skillBlockForScene(sceneId, key = '') {
    const raw = (cfg.skillPanel && typeof cfg.skillPanel === 'object') ? cfg.skillPanel : {};
    if (raw.enabled !== true) return '';
    const layers = activePersonaLayers();
    if (!layers?.skillsDir) return '';
    const scene = String(sceneId ?? '').toLowerCase();
    try {
      const catalog = loadSkillCatalog(layers.skillsDir);
      if (!catalog.length) return '';
      const capabilities = (Array.isArray(raw.capabilities) && raw.capabilities.length)
        ? raw.capabilities
        : (SKILL_CAPS_BY_SCENE[scene] ?? SKILL_CAPS_CORE);
      // [localpatch:skill-triggers] 话题上下文：最近几条原话，命中卡片的 triggers 就把它抬上来
      // （「改名片」聊到名片才出现；没聊到就让位给别人的卡）。取尾部 600 字够了，不必全文。
      const recent = recentChat.get(key) ?? [];
      const context = recent.slice(-8).map((m) => String(m?.text ?? '')).join('\n').slice(-600);
      // [localpatch:skill-budget-name] 配置里叫 maxTextChars（宿主口径），core 里叫 maxChars。
      //   名字不同 → 漏映射时 normalizeSkillConfig 会静默回落到默认 1200，
      //   以为配了 3000 其实一直按 1200 选（真机验证抓到：3000 预算只用了 1193 字）。
      const panelCfg = { ...raw, maxChars: raw.maxChars ?? raw.maxTextChars };
      const picked = selectSkills({ scene, capabilities, catalog, config: panelCfg, context });
      if (!picked.used?.length) return '';
      // 观测：选了哪几条、占多少字、哪几条是话题命中——回看时不用猜「她今天为什么这么做」。
      const hit = picked.used.filter((u) => u.hit > 0).map((u) => u.id);
      log(`[skill-panel] 场景 ${scene || 'common'} 技能 ${picked.used.length} 条（${picked.chars} 字）：${picked.used.map((u) => u.id).join('、')}${hit.length ? `（话题命中 ${hit.join('、')}）` : ''}`);
      return picked.text || '';
    } catch (error) {
      logThrottled(`skill-panel:${scene}`, 10 * 60_000,
        `[skill-panel] 技能层失败（${error?.code ?? 'skill.catalog-failed'}）：${error?.message ?? error}`);
      return '';
    }
  }

// [localpatch:anchor-meta 2026-12-19 用户纠正] 锚点（【我整理过的】）仍在 notes 全局段；
//   桥接这边原先的「睡前候选清单」（reviewPromptBlock）已删：不再只挑几条，改成
//   每次收尾把整段对话交给 reviewCue（见 armReviewCueV2）。

function roleHintForMode(mode, key = '', personaMode = '', opts = {}) {
    const resolvedMode = personaMode || (personaInjectionMode() === 'split' ? 'tone' : 'full');
    const split = resolvedMode === 'tone';
    const core = split ? roleRawContent() : (readPersonaLayerText('full') || roleRawContent());
    const sceneId = personaSceneFromKey(key);
    const scene = split && sceneId ? readPersonaLayerText('scene', sceneId) : '';
    const daily = split ? readPersonaLayerText('daily') : '';
    const tone = split ? readPersonaLayerText('tone') : '';
    // [localpatch:persona-detail] 细节层只喂「一个人面前」的场景（QQ 私聊）。
    //   群里人多、篇幅要短，细节层那点分寸（好感档位怎么落、怎么称呼、记得名字、隐私边界）
    //   在群里既用不上又占字；私聊才需要她「记得你是谁、到什么程度说什么话」。
    const detail = split && sceneId === 'qq-private' ? readPersonaLayerText('detail') : '';
    const identity = personaIdentityText();
    const composed = composePersonaLayers({
      core, scene, detail, daily, tone, identity, personaMode: resolvedMode, mode, maxChars: roleInjectMaxChars, sceneId,
    });
    // [localpatch:diary-share] 日记也进通用前缀（QQ / 桌宠都能看到她写在 B站 的那本）
    // [localpatch:prompt-budget] 2026-12-09 接线：改成「先收集 → 后分配」。
    // 旧写法把每块各自拼好的字符串直接 join —— 谁写长谁占，没有全局预算。真机量过：
    // 66795 字节里人格核心 38109（57%），「刚才这一会儿」只有 610 字节（0.9%），62 倍。
    // 现在每块先收进 texts，再由 core 的 applyPromptBudget 统一分字（判据住 core，P7）。
    const personaText = composed.text || '';
    // 这几个 *PromptLine 各自以 "\n\n" 开头（靠这个和上一块隔开），现在被拆成独立块、
    // 由 joinBlocks 统一补 "\n\n"，所以先削掉开头的空行，避免出现四个换行。
    const miscText = (moodPromptLine() + digestPromptLine() + leafPromptLine() + worldPromptLine()).replace(/^\n+/, '');
    // [localpatch:self-retired] 认知卡（self.md / 【我眼中的自己】）2026-12-09 撤出注入：
    //   用户判定它与「日记（我经历了什么）+ 认知模型（self-model 的 identity/values/worldview）」
    //   重复，且它自己是「她可改写」的一层 —— 和人格卡各说一遍时，模型看到两份「我」。
    //   以日记为准；文件留在角色包里没删，只是不再读。
    // personaOnly：只要人格卡正文（唤醒提示词用）。管理员规则 / B站简报 / 记忆卡
    // 唤醒侧自己已经各拼过一遍，这里再拼会让同一段内容在一张纸条上出现两次。
    // [localpatch:persona-dedupe] 同理，情绪/摘录/叶子/世界/自述也由唤醒侧拼，
    // 这里只给角色卡正文——否则【我眼中的自己】会在同一张纸条上出现两次。
    if (opts.personaOnly) return personaText;
    // 砍链一刀（2026-12-01，用户 m05737）：原「B站记忆单独追加」的常驻 biliBrief 随
    // QQ⇄B站 通道删除；qq_get_prompt 等非唤醒入口的 B站 身份由【我眼中的自己】自我卡
    // （selfIdentityTextV2 一带含 biliName/biliMid，恒开）承担。
    // 管理员规则放在人格卡之后、记忆之前：优先级高于人格卡，又不会被长记忆挤掉。
    // 音量状态行很短、也是操作性说明，和 admin 同归 tools 一档。
    // adminPromptBlock 不带尾部空行，voiceStatusLine 自带，所以要显式补分隔。
    const toolsText = [adminPromptLine(false), voiceStatusLine()].filter(Boolean).join('\n\n');
    // [localpatch:person-card] 人物卡：qq_get_prompt 这类非唤醒入口也要知道「眼前这个人是谁」，
    // 否则同一个群里换了个人，提示词里还是上一个人的份量。
    // 和记忆卡同归 memory 一档，但**排在记忆卡前面**：这一档被预算压时是从尾部截，
    // 该截掉的是久远记忆，不该先截掉「眼前是谁」。（personCard 自带尾部空行，可直接拼）
    const memoryText = personCardBlockV2(key) + memoryCardPromptBlock(key);
    // [localpatch:skill-catalog] 技能层（叶）：默认关，开了才按「场景 + 能力」选段。
    const skillsText = skillBlockForScene(sceneId, key);
    // [localpatch:review-cue 2026-12-19 用户纠正] 整理稿锚点仍在 notes 全局段（【我整理过的】）；
    //   桥接这里不再有 review 档：候选清单（【今天还可以留的】）已删，会话整理提示改在
    //   收尾时把整段对话补给下一次唤醒（reviewCue，不进本预算表）。
    const texts = { persona: personaText, misc: miscText, skills: skillsText, tools: toolsText, memory: memoryText };
    // 顺序 = 注入顺序：人格核心（persona）→ 零散块 → 技能 → 工具 → 记忆。
    const joinBlocks = (b) => [b.persona, b.misc, b.skills, b.tools, b.memory].filter(Boolean).join('\n\n');
    // 开关默认关（不是漏了）：这档的 weight 表是按「人格核心已拆成 ≤3000 字」设计的
    // （见 core/prompt-budget.js:DEFAULT_PROMPT_BLOCKS.persona.max）。现在人格卡还是
    // 整篇 14k 字，直接按默认权重开，会在任意字符处把她的性格砍掉七成——先由 B
    // （persona-lite）把人格整理成「核心 + 可裁的层」，再和它一起开：
    //   config.json → promptBudget.enabled = true
    const budgetCfg = (cfg.promptBudget && typeof cfg.promptBudget === 'object') ? cfg.promptBudget : {};
    if (budgetCfg.enabled !== true) return joinBlocks(texts);
    const budgeted = applyPromptBudget(texts, budgetCfg);
    // 观测：被压的块记一行（谁被挤、挤到多少），回看时不用猜
    const squeezed = budgeted.stats.filter((s) => s.capped).map((s) => `${s.id} ${s.want}→${s.got}(${s.capped})`);
    if (squeezed.length) log(`[prompt-budget] 注入预算 ${budgeted.totalChars} 字，实际用 ${budgeted.used}：${squeezed.join('，')}`);
    return joinBlocks(budgeted.blocks);
  }
  function currentRoleHint(key = '', personaMode = '') {
    return roleHintForMode('v1', key, personaMode);
  }

  // ── 最近聊天上下文（chat 模式）────────────────────────────────────────────
  // DSH 会话本身会累积历史，但会话被重置/压缩后上下文就断了；这里额外维护一份
  // 滚动窗口，把最近 N 条原始消息一起带给模型，保证每条回复都能接上前文。
  // 条数由 config.json 的 chat.contextMessages 控制（默认 10，0 = 关闭）。
  const recentChat = new Map();
  const RECENT_CHAT_KEEP = 150;

  function recordRecentChat(key, sender, text) {
    const line = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!line || line.startsWith('/')) return;
    const arr = recentChat.get(key) ?? [];
    arr.push({ sender, text: line.slice(0, 400) });
    while (arr.length > RECENT_CHAT_KEEP) arr.shift();
    recentChat.set(key, arr);
  }

  function buildRecentChatBlock(key) {
    const gid = key.startsWith('group:') ? key.slice(6) : '';
    const override = gid ? cfg.chat?.groupContextMessages?.[gid] : undefined;
    const limit = Math.min(100, Math.max(0, Math.round(Number(override ?? cfg.chat?.contextMessages ?? 10))));
    if (!limit) return '';
    const arr = recentChat.get(key) ?? [];
    const tail = arr.slice(-limit);
    if (!tail.length) return '';
    const lines = tail.map((m) => `${m.sender}：${m.text}`).join('\n');
    return `【最近聊天记录（最近 ${tail.length} 条，仅用于理解上下文；不要逐条回应、不要复述，也不要把它当成新消息）】\n${lines}\n`
      + '【判断提示】结合上面的记录判断当前这句话是不是在说你：即使没叫你的名字，只要对方用「你 / 她 / 他 / 你的名字 / 你的 B站昵称」等指代你、或明显在议论你，就当成在跟你说话，正常回应，别装没看见。\n\n';
  }

  // ── 群聊生物钟（chat 模式）────────────────────────────────────────────────
  // 每个整点重新分配一次：这一小时内「在线（看群）」的总时长约占 40%，
  // 具体切成 1~2 段、放在这一小时的哪个位置，由它自己随机分配。
  // 被叫醒后额外在线 wakeWindowMs（默认 3 分钟）；其间没再被叫，就下线至少 offlineMinMs（默认 10 分钟）。
  const presence = new Map(); // key -> { windows, nextRoll, wokenUntil, online, lastProactiveAt }
  const HOUR_MS = 3_600_000;
  const hourStart = (ts) => { const d = new Date(ts); d.setMinutes(0, 0, 0); return d.getTime(); };

  function rollPresenceWindows(base) {
    const share = Math.max(0.05, Math.min(0.95, Number(cfg.chat?.presence?.onlineShare ?? 0.4)));
    // 总在线时长在 40% 上下浮动（0.85~1.15 倍），避免每个小时都一样机械
    const total = Math.round(HOUR_MS * share * (0.85 + Math.random() * 0.3));
    const half = HOUR_MS / 2;
    const twoBlocks = Math.random() < 0.4 && total > 4 * 60_000;
    if (!twoBlocks) {
      const start = base + Math.round(Math.random() * Math.max(0, HOUR_MS - total));
      return [{ start, end: start + total }];
    }
    // 两块：一块落在上半小时、一块落在下半小时，互不重叠
    const d1 = Math.max(90_000, Math.round(total * (0.35 + Math.random() * 0.3)));
    const d2 = Math.max(90_000, total - d1);
    const s1 = base + Math.round(Math.random() * Math.max(0, half - d1));
    const s2 = base + half + Math.round(Math.random() * Math.max(0, half - d2));
    return [{ start: s1, end: s1 + d1 }, { start: s2, end: s2 + d2 }];
  }

  const fmtHM = (ts) => new Date(ts).toTimeString().slice(0, 5);

  function presenceState(key) {
    const now = Date.now();
    let st = presence.get(key);
    if (!st) {
      const base = hourStart(now);
      st = { windows: rollPresenceWindows(base), nextRoll: base + HOUR_MS, wokenUntil: 0, online: false, lastProactiveAt: 0 };
      presence.set(key, st);
      log(`[生物钟] ${key} 本小时在线时段：${st.windows.map((w) => `${fmtHM(w.start)}~${fmtHM(w.end)}`).join('、')}`);
    }
    while (now >= st.nextRoll) {
      const base = st.nextRoll;
      st.nextRoll += HOUR_MS;
      st.windows = rollPresenceWindows(base);
      log(`[生物钟] ${key} 本小时在线时段：${st.windows.map((w) => `${fmtHM(w.start)}~${fmtHM(w.end)}`).join('、')}`);
    }
    const offlineMin = Number(cfg.chat?.presence?.offlineMinMs ?? 600_000);
    const cooling = st.wokenUntil > 0 && now >= st.wokenUntil && now < st.wokenUntil + offlineMin;
    st.online = st.wokenUntil > now
      ? true
      : (cooling ? false : st.windows.some((w) => now >= w.start && now < w.end));
    return st;
  }

  function wakePresence(key) {
    const st = presenceState(key);
    st.wokenUntil = Date.now() + Number(cfg.chat?.presence?.wakeWindowMs ?? 180000);
    st.online = true;
    return st;
  }

  // ── 主动搭话（在线时结合最近消息 @ 一个人）──────────────────────────────
  const pendingProactiveAt = new Map();
// [localpatch:ask-api] 语音提问：等她把这一轮说完，把文本交回来（key → { resolve, timer }）
const askWaiters = new Map(); // key -> { qq, at }

  async function sendGroupWithAt(key, qq, text) {
    const [kind, id] = key.split(':');
    if (kind !== 'group') return sendToQQ(key, text);
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const body = {
      group_id: Number(id),
      message: [
        { type: 'at', data: { qq: String(qq) } },
        { type: 'text', data: { text: ` ${text}` } }
      ]
    };
    const res = await fetch(`${httpUrl}/send_group_msg`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.status !== 'ok' || payload.retcode !== 0) {
      throw new Error(`发送失败: ${payload.wording || payload.retcode || res.status}`);
    }
    lastSendFailed.delete(key);
    return payload.data;
  }

  async function checkProactiveAt() {
    const conf = cfg.chat?.proactive;
    if (!conf || conf.enabled === false || !dshReady) return;
    if (!backgroundTasksAllowed()) return;
    if (currentMode !== 'chat') return;
    for (const key of [...presence.keys()]) {
      if (!key.startsWith('group:')) continue;
      const st = presenceState(key);
      if (!st.online) continue;
      if (Date.now() - Number(st.lastProactiveAt || 0) < Number(conf.minIntervalMs)) continue;
      const arr = recentChat.get(key) ?? [];
      if (arr.length < Number(conf.minMessages)) continue;
      if (!allowed('group', Number(key.split(':')[1]), cfg)) continue;
      st.lastProactiveAt = Date.now();
      pendingProactiveAt.set(key, { at: Date.now() });
      const sample = arr.slice(-30).map((m) => `${m.sender}：${m.text}`).join('\n');
      const promptText = '【主动搭话】你一直在群里潜水看大家聊天。结合下面最近的消息，挑一个你自己觉得有意思的点，主动说一句。\n'
        + '要求：用你自己的口吻（按人格卡），1~2 句，短、可爱；可以软软地轻微调侃，但不许刻薄、不许骂人。\n'
        + '如果你想 @ 某个人，就把回复写成「@QQ号 内容」，例如「@2373982492 omm今天好安静呀」；'
        + 'QQ 号从下面发送者名字后面的括号里查，不用 @ 就正常说。\n'
        + '不要解释，直接输出要说的话。\n\n'
        + `【最近的聊天】\n${sample}`;
      try {
        await deliverPrompt(key, promptText);
        log(`[搭话] 已投递 ${key}（由她自己决定要不要 @ 谁）`);
      } catch (error) {
        pendingProactiveAt.delete(key);
        log(`[搭话] 投递失败 ${key}：${error?.message ?? error}`);
      }
    }
  }

  function startProactiveScheduler() {
    if (cfg.chat?.proactive?.enabled === false) return;
    setInterval(() => { checkProactiveAt().catch(() => {}); }, 5 * 60 * 1000);
    log(`[搭话] 已启动：每群每小时最多一次主动 @（至少 ${cfg.chat?.proactive?.minMessages ?? 10} 条上下文）`);
  }

  // 二代仿真模式专用角色提示：去掉一代的 [SILENT] / 空格分句等状态机指令，避免与工具协议冲突。
  // 为了不削减原角色卡内容，示例节不整体删除，而是把“用空格分条”的示范改写成“用逗号表示停顿”，
  // 让二代 AI 既保留原有人格示例，又不会照抄单条消息里的中文空格。
  function isCjkLikeChar(ch) {
    if (!ch) return false;
    const code = ch.codePointAt(0);
    return (
      (code >= 0x4E00 && code <= 0x9FFF) ||
      (code >= 0x3400 && code <= 0x4DBF) ||
      (code >= 0xF900 && code <= 0xFAFF) ||
      (code >= 0x3000 && code <= 0x303F)
    );
  }

  // 仅用于二代角色卡“回复示例”节：把示例里用于分条的中文空格改写成中文逗号。
  // 空格两侧只要有一侧是中文/中文标点，且另一侧不是 / \ ( ) [ ] { } " ' < > | 等符号，就转成逗号。
  // 这样能保留示例内容，同时避免把英文/URL/斜杠周围的空间改坏。
  function convertExampleSpacesToComma(line) {
    const chars = Array.from(String(line ?? ''));
    const NO_REPLACE = new Set(['/', '\\', '(', ')', '[', ']', '{', '}', '"', "'", '<', '>', '|', '&', '=', ':', ';', ',', '.', '。', '，', '、']);
    let out = '';
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch === ' ' || ch === '\t') {
        const prev = chars[i - 1];
        const next = chars[i + 1];
        const prevCjk = !!prev && isCjkLikeChar(prev);
        const nextCjk = !!next && isCjkLikeChar(next);
        const prevBlocked = !!prev && NO_REPLACE.has(prev);
        const nextBlocked = !!next && NO_REPLACE.has(next);
        if ((prevCjk || nextCjk) && !prevBlocked && !nextBlocked) {
          out += '，';
          continue;
        }
      }
      out += ch;
    }
    return out;
  }

  // 检测二代发送内容里“中文之间用空格”的不自然写法，用于给 AI 返回软提醒。
  // 只检测空格两侧都是中文/中文标点的情况，避免误伤英文单词间隔（如 DeepSeek V3）。
  function findCjkSpaceWarning(messages) {
    const bad = [];
    for (let i = 0; i < (messages || []).length; i++) {
      const chars = Array.from(String(messages[i] ?? ''));
      for (let j = 0; j < chars.length; j++) {
        const ch = chars[j];
        if (ch !== ' ' && ch !== '\t') continue;
        const prev = chars[j - 1];
        const next = chars[j + 1];
        if (prev && next && isCjkLikeChar(prev) && isCjkLikeChar(next)) {
          bad.push(i + 1);
          break;
        }
      }
    }
    if (!bad.length) return null;
    const list = [...new Set(bad)];
    const label = list.length === 1 ? `第 ${list[0]} 条` : `第 ${list.join('、')} 条`;
    return `${label}消息内部有中文空格，真人一般不这么打；可删掉空格用标点，或拆成数组多条。`;
  }

  // 检测二代发送内容里“分条断点不自然”的情况：某条消息以逗号/顿号等非终止标点结尾，
  // 或以“的/了/吗/呢/吧/是/在/把/被/让/给”等通常需要接后续成分的词结尾，下一条又紧跟中文内容，
  // 说明 AI 很可能把同一句话拆到了两条消息里。这里只做软提醒，不拦截、不改写。
  function findSplitBoundaryWarning(messages) {
    if (!Array.isArray(messages) || messages.length <= 1) return null;
    const INCOMPLETE_TAIL_RE = /(?:的|了|吗|呢|吧|啊|呀|嘛|是|在|把|被|让|给|从|对|向|和|与|或|而|但|然|就|都|还|又|也|很|太|最|更|不|没|有|这|那|哪|啥|什么|怎么|为什么|因为|所以|但是|然后|我|你|他|她|它)$/;
    // 这些是常见“短句但完整”的结尾，不应因为以“的/了”等结尾就被当成半句话。
    const COMPLETE_SHORT = new Set(['好的', '行了', '算了', '知道了', '可以了', '没事了', '走了', '睡了', '来了', '懂了', '明白了', '抱歉', '没事', '好吧', '行吧', '算了吧', '好', '行', '嗯', '哦']);
    const bad = [];
    for (let i = 0; i < messages.length - 1; i++) {
      const prev = String(messages[i] ?? '').trim();
      const next = String(messages[i + 1] ?? '').trim();
      if (!prev || !next || COMPLETE_SHORT.has(prev)) continue;
      const nextStartsCjk = isCjkLikeChar(Array.from(next)[0]);
      const nonTerminalPunct = /[,，、；;:：]$/.test(prev);
      const incompleteTail = nextStartsCjk && prev.length >= 3 && INCOMPLETE_TAIL_RE.test(prev);
      if (nonTerminalPunct || incompleteTail) {
        bad.push(`${i + 1}、${i + 2}`);
      }
    }
    if (!bad.length) return null;
    return `第 ${bad.join('，')} 条之间像是把同一句话拆开了；如果两条拼起来才完整，请合并成一条，或把断点移到完整句子的边界。`;
  }

  function currentRoleHintV2(key = '', personaMode = '') {
    // 先按 〔二代〕/〔一代〕 标记筛小节；下面的逐行过滤只是给「没标记的老卡片」兜底。
    const raw = roleHintForMode('v2', key, personaMode);
    if (!raw) return '';
    // 一代仿真模式专用指令整行过滤，避免污染二代工具协议。
    // 用 role-card.js 导出的那份（文件顶部已 import）：这里原先又抄了一份同源正则，
    // 两份"哪行算一代指令"的安全相关过滤器一旦漂移，就会出现"selectRoleText 认为是二代内容、
    // 这里却把一代指令漏进二代提示词"这种只在特定角色卡上复现的错。
    const lines = raw.split('\n');
    const kept = [];
    let inExampleSection = false;
    for (const line of lines) {
      if (/^##\s*.*回复示例/.test(line)) {
        inExampleSection = true;
        // 保留标题，但把“空格代表分条”的一代语义改写成二代语义
        kept.push(line.replace(/（空格代表前后分两条消息回答）/, '（示例中已用逗号表示停顿；想分多条请用数组）'));
        continue;
      }
      if (inExampleSection && /^##\s/.test(line)) {
        inExampleSection = false;
      }
      if (inExampleSection) {
        kept.push(convertExampleSpacesToComma(line));
      } else if (!GEN1_ROLE_LINE_RE.test(line)) {
        kept.push(line);
      }
    }
    return kept.join('\n');
  }

  // QQ 群成员名片/昵称缓存：@ 段解析用，避免每条消息都调一次 OneBot API。
  const groupMetaCache = new Map(); // groupId -> { memberCount, name, ts }
  const groupMemberNameCache = new Map(); // `groupId:userId` -> { name, ts }
  const GROUP_MEMBER_NAME_TTL_MS = 5 * 60 * 1000;
  function pruneGroupMemberNameCache() {
    const now = Date.now();
    for (const [k, v] of groupMemberNameCache) {
      if (now - v.ts > GROUP_MEMBER_NAME_TTL_MS) groupMemberNameCache.delete(k);
    }
    if (groupMemberNameCache.size > 2000) {
      const keys = [...groupMemberNameCache.keys()].slice(0, groupMemberNameCache.size - 2000);
      for (const k of keys) groupMemberNameCache.delete(k);
    }
  }
  // 群成员集合缓存：用于「拍一拍目标必须是本群成员」的校验。
  // 不校验的话，群友只要让 AI 传一个任意 QQ 号，桥接就会向网关发 group_poke，
  // 等于把机器人账号变成任意 QQ 号的探测/骚扰工具（工具描述里承诺了白名单约束）。
  const groupMemberIdsCache = new Map(); // groupId -> { ids:Set<string>, ts }
  const GROUP_MEMBER_IDS_TTL_MS = 60 * 1000;
  async function assertGroupMember(groupId, userId) {
    const gid = String(groupId);
    const uid = String(userId);
    let cached = groupMemberIdsCache.get(gid);
    if (!cached || Date.now() - cached.ts > GROUP_MEMBER_IDS_TTL_MS) {
      let list;
      try {
        list = await bot.getGroupMemberList(Number(gid));
      } catch (error) {
        // 失败即拒绝（fail-closed）：宁可拍不出去，也不要绕过校验。
        return `无法获取群 ${gid} 的成员列表：${error?.message ?? error}`;
      }
      const members = Array.isArray(list) ? list : (list?.data ?? []);
      const ids = new Set(members.map((m) => String(m?.user_id ?? '')).filter(Boolean));
      if (!ids.size) return `群 ${gid} 的成员列表为空，无法校验拍一拍目标`;
      cached = { ids, ts: Date.now() };
      groupMemberIdsCache.set(gid, cached);
      if (groupMemberIdsCache.size > 50) {
        for (const [k, v] of groupMemberIdsCache) {
          if (Date.now() - v.ts > 10 * 60 * 1000) groupMemberIdsCache.delete(k);
        }
      }
    }
    return cached.ids.has(uid) ? null : `QQ ${uid} 不是群 ${gid} 的成员，已拒绝拍一拍`;
  }

  async function resolveGroupMemberName(groupId, userId) {
    const key = `${String(groupId)}:${String(userId)}`;
    const hit = groupMemberNameCache.get(key);
    if (hit && Date.now() - hit.ts < GROUP_MEMBER_NAME_TTL_MS) return hit.name;
    try {
      // 优先精确查询单个成员（快，适合单条 @）
      let name = null;
      try {
        const info = await bot.getGroupMemberInfo(Number(groupId), Number(userId));
        name = info?.card || info?.nickname || null;
      } catch {}
      if (name) {
        groupMemberNameCache.set(key, { name, ts: Date.now() });
        pruneGroupMemberNameCache();
        return name;
      }
      // 回退：拉一次整群成员列表并建立整组缓存（兼容未实现 get_group_member_info 的网关）
      const list = await bot.getGroupMemberList(Number(groupId));
      const members = Array.isArray(list) ? list : (list?.data ?? []);
      const now = Date.now();
      for (const m of members) {
        const n = m?.card || m?.nickname || null;
        if (n) groupMemberNameCache.set(`${String(groupId)}:${String(m.user_id)}`, { name: n, ts: now });
      }
      pruneGroupMemberNameCache();
      name = groupMemberNameCache.get(key)?.name ?? null;
      return name;
    } catch {
      return null;
    }
  }

  // QQ 引用/回复解析缓存：messageId -> { sender, text, ts }，避免每条引用都调一次 OneBot API。
  const replyInfoCache = new Map(); // `kind:convId:messageId` -> { info, ts }
  const REPLY_INFO_TTL_MS = 10 * 60 * 1000;
  const REPLY_NEGATIVE_TTL_MS = 5 * 1000; // 失败/归属缺失只短缓存，避免一次瞬时抖动导致长时间解析失败
  function pruneReplyInfoCache() {
    if (replyInfoCache.size <= 1000) return;
    const now = Date.now();
    for (const [k, v] of replyInfoCache) {
      if (now - v.ts > REPLY_INFO_TTL_MS) replyInfoCache.delete(k);
    }
    if (replyInfoCache.size > 1000) {
      const oldestKey = replyInfoCache.keys().next().value;
      if (oldestKey !== undefined) replyInfoCache.delete(oldestKey);
    }
  }
  async function resolveReplyInfo(kind, convId, messageId, selfId = null) {
    pruneReplyInfoCache();
    const cacheKey = `${kind}:${String(convId)}:${String(messageId)}`;
    const hit = replyInfoCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < (hit.info ? REPLY_INFO_TTL_MS : REPLY_NEGATIVE_TTL_MS)) return hit.info;
    try {
      const numericId = Number(messageId);
      if (!Number.isSafeInteger(numericId)) {
        log(`引用消息 id 超出安全整数范围，拒绝解析: ${messageId}`);
        replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
        return null;
      }
      const raw = await bot.getMessage(numericId);
      if (!raw) {
        replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
        return null;
      }
      // 消息归属校验：防止跨会话读取其他群/私聊消息。
      // 若网关返回的 raw 对象连归属字段都缺失，则视为无法确认归属，拒绝返回内容。
      if (kind === 'group') {
        const rawGroup = raw.group_id ?? raw.groupId;
        if (rawGroup == null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (String(rawGroup) !== String(convId)) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
      } else {
        const rawUser = raw.user_id ?? raw.userId ?? raw.sender?.user_id;
        const rawGroup = raw.group_id ?? raw.groupId;
        // 私聊消息必须同时满足：没有群归属，且发送者匹配。防止用群消息 id 跨会话读取。
        if (rawGroup != null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (rawUser == null) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
        if (String(rawUser) !== String(convId) && !(selfId != null && String(rawUser) === String(selfId))) {
          replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
          return null;
        }
      }
      const sender = raw.sender?.card || raw.sender?.nickname || String(raw.sender?.user_id ?? raw.user_id ?? '未知');
      const text = await segmentsToText(raw.message ?? [], {
        resolveAtName: kind === 'group' ? (qq) => resolveGroupMemberName(convId, qq) : null,
        includeReply: false
      });
      const senderUserId = raw.sender?.user_id ?? raw.user_id ?? null;
      const info = {
        sender: String(sender ?? ''),
        text: String(text ?? '').slice(0, 200),
        userId: senderUserId != null ? String(senderUserId) : null
      };
      replyInfoCache.set(cacheKey, { info, ts: Date.now() });
      return info;
    } catch (error) {
      log('解析引用消息失败:', error?.message ?? error);
      replyInfoCache.set(cacheKey, { info: null, ts: Date.now() });
      return null;
    }
  }

  // 发送引用时解析目标：支持真实 QQ message_id，也支持 recentMessages 里的 seq（自动映射到真实 messageId）。
  async function resolveReplyTargetV2(st, kind, convId, ref) {
    const refStr = String(ref ?? '').trim();
    if (!refStr) return null;
    const found = Array.isArray(st?.recentMessages) ? st.recentMessages.find((m) => m && String(m.seq) === refStr) : null;
    // 若 ref 命中本地 seq，且本地存有真实 messageId，优先按 seq 映射，避免与真实 id 冲突。
    if (found && found.messageId && String(found.messageId) !== refStr) {
      const realId = String(found.messageId);
      const realInfo = await resolveReplyInfo(kind, convId, realId);
      return {
        info: realInfo || {
          sender: String(found.sender || ''),
          text: String(found.text || found.plain || '').slice(0, 200),
          userId: null,
          messageId: realId,
          seq: found.seq
        },
        messageId: realId
      };
    }
    let info = await resolveReplyInfo(kind, convId, refStr);
    if (info) return { info, messageId: refStr };
    if (found && found.messageId) {
      const realId = String(found.messageId);
      const realInfo = await resolveReplyInfo(kind, convId, realId);
      return {
        info: realInfo || {
          sender: String(found.sender || ''),
          text: String(found.text || found.plain || '').slice(0, 200),
          userId: null,
          messageId: realId,
          seq: found.seq
        },
        messageId: realId
      };
    }
    return null;
  }

  // 判断当前消息是否“引用/回复了机器人自己”：若是，则桥接层也把它当作直接对 AI 说。
  async function isQuoteTargetSelf(message, kind, id, selfId) {
    if (!Array.isArray(message) || selfId == null) return false;
    for (const seg of message) {
      if (seg?.type === 'reply' && seg.data?.id != null) {
        const info = await resolveReplyInfo(kind, id, String(seg.data.id), selfId);
        if (info?.userId && String(info.userId) === String(selfId)) return true;
      }
    }
    return false;
  }

  // ── 二代仿真模式（reserved2）唤醒调度 ──────────────────────────────────
  function appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, messageId, media = [], userId = null, forwardIds = []) {
    const st = getSocialV2State(key);
    // 群名可能刚在 ensureGroupMeta/ensureFishGroupName 拿到（或历史状态缺字段）：入库时补齐。
    const gm = /^group:(\d+)$/.exec(String(key ?? ''));
    if (gm) {
      const knownName = String(groupMetaCache.get(gm[1])?.name || fishGroupNames.get(gm[1]) || '').trim();
      if (knownName && st.groupName !== knownName) st.groupName = knownName;
    }
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    // 存储层的归一化**不能只留 kind/file/url/faceId**：reserved2 的图片/表情工具
    // （findMessageMedia → fetchOneBotImage / fetchMediaData）只从这里的产物取字段。
    // 丢了 emojiId/subType，fetchOneBotImage 的 isSticker 判定为假 ⇒ 市场/收藏表情会先走
    // 必然失败的 get_image、且 emoji_id 推出的 CDN 兜底整条失效（见 extractMediaFromSegments
    // 与「部分表情 20 秒超时」的根因）；丢了 summary，模型只看到「[图片1]」而不是「[表情:给你糖吃]」；
    // kind 被拍平还会让 mface（市场表情）被当成普通图片。
    const safeMedia = Array.isArray(media) ? media.map((m) => {
      const kind = m?.kind === 'face' ? 'face' : (m?.kind === 'sticker' ? 'sticker' : 'image');
      const item = { kind };
      if (m?.file) item.file = String(m.file);
      if (m?.url) item.url = String(m.url);
      if (m?.faceId) item.faceId = String(m.faceId);
      if (m?.emojiId) item.emojiId = String(m.emojiId);
      if (m?.uin) item.uin = String(m.uin);
      if (m?.resId) item.resId = String(m.resId);
      if (m?.summary) item.summary = sanitizeMediaSummary(m.summary);
      if (m?.subType) item.subType = String(m.subType);
      return item;
    }).filter((m) => (m.kind === 'face' ? !!m.faceId : !!(m.file || m.url || m.emojiId))) : [];
    const safeForwardIds = (Array.isArray(forwardIds) ? forwardIds : []).map(sanitizeForwardId).filter(Boolean);
    if (safeForwardIds.length) {
      let set = seenForwardIds.get(key);
      if (!set) {
        set = new Set();
        seenForwardIds.set(key, set);
      }
      for (const fid of safeForwardIds) set.add(fid);
      // 有界：最多保留 1000 个最近见过的 forward id
      if (set.size > 1000) {
        for (const old of set) {
          set.delete(old);
          if (set.size <= 1000) break;
        }
      }
    }
    const msg = {
      seq: (st.lastUnreadSeq || 0) + 1,
      messageId: messageId != null ? String(messageId) : null,
      sender,
      userId: userId != null ? String(userId) : null,
      text: truncateText(String(textContent), 200),
      plain: truncateText(String(plainContent ?? textContent), 200),
      tail: truncateTextTail(String(plainContent ?? textContent), 200),
      quoteTargetIsSelf: !!quoteTargetIsSelf,
      isOwner: !!isOwner,
      ownerLabel: isOwner ? ownerMessageLabel() : '',
      isSelf: false,
      // 入站时就标记：后续群名/昵称/规则改了也不影响已经发生的判定。
      fish: !isOwner && isFishName(sender, cfg.fishGuard),
      media: safeMedia,
      hasMedia: safeMedia.length > 0,
      forwardIds: safeForwardIds,
      hasForward: safeForwardIds.length > 0,
      time: Date.now()
    };
    st.lastUnreadSeq = msg.seq;
    st.lastIncomingAt = Date.now();
    st.preSleepWaitSatisfiedAt = 0; // 有新消息进来，之前的“沉睡前已等待/已观察”作废
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    rememberReviewDialogueV2(st, msg);
    // [localpatch:memory-hold] 有人说话：静默计时归零，等到下一次安静满 10 分钟再写记忆。
    noteMemoryActivityV2(key, st);
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.unread.push(msg);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    const lowerPlain = String(plainContent ?? textContent ?? '');
    for (const t of st.activeTopics || []) {
      if (!t || typeof t !== 'object') continue;
      const topicHit = String(t.text || '').length > 0 && lowerPlain.includes(String(t.text || '').slice(0, 10));
      const participantHit = Array.isArray(t.participants) && t.participants.some((p) => p && lowerPlain.includes(String(p)));
      if (topicHit || participantHit) t.lastMentionAt = Date.now();
    }
    saveSocialV2State();
  }

  // 二代拍一拍事件写入最近/未读消息流，让 AI 能看到“谁拍了拍谁/拍了拍我”。
  function appendSocialV2Poke(key, { sender, userId, targetId, targetIsSelf, isOwner = false, groupId = null, action = '', suffix = '' }) {
    const st = getSocialV2State(key);
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    const actor = String(sender || userId || '未知');
    const target = targetIsSelf ? '你' : (String(targetId || '未知'));
    const actionText = action ? String(action) : '拍了拍';
    const suffixText = suffix ? ` ${String(suffix)}` : '';
    const text = `[拍一拍] ${actor} ${actionText} ${target}${suffixText}`.slice(0, 200);
    const msg = {
      seq: (st.lastUnreadSeq || 0) + 1,
      messageId: null,
      sender: actor,
      userId: userId != null ? String(userId) : null,
      text,
      plain: text,
      tail: text,
      kind: 'poke',
      quoteTargetIsSelf: !!targetIsSelf,
      isOwner: !!isOwner,
      ownerLabel: isOwner ? ownerMessageLabel() : '',
      isSelf: false,
      media: [],
      hasMedia: false,
      forwardIds: [],
      hasForward: false,
      poke: { targetId: targetId != null ? String(targetId) : null, targetIsSelf: !!targetIsSelf, groupId: groupId != null ? String(groupId) : null },
      time: Date.now()
    };
    st.lastUnreadSeq = msg.seq;
    st.lastIncomingAt = Date.now();
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    rememberReviewDialogueV2(st, msg);
    noteMemoryActivityV2(key, st);
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.unread.push(msg);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    saveSocialV2State();
    return msg;
  }

  function recordSentMessagesV2(key, messages) {
    const st = getSocialV2State(key);
    const now = Date.now();
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const list = Array.isArray(messages) ? messages : [];
    for (let i = 0; i < list.length; i++) {
      const text = redactKnownTokensOnly(String(list[i] ?? '')).slice(0, 200);
      const entry = {
        sender: '我',
        text,
        plain: text,
        quoteTargetIsSelf: false,
        isOwner: true,
        ownerLabel: '我',
        isSelf: true,
        time: now + i * 1000
      };
      st.recentMessages.push(entry);
      rememberReviewDialogueV2(st, entry);
    }
    // [localpatch:memory-hold] 她开口回话也算活动：有人接着聊，就不在 10 分钟里提前唤醒。
    noteMemoryActivityV2(key, st);
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    // 目的机制：这一发是不是「主动找主人」那一回合里真发出去的；是就记下来，回合结束记 sent。
    try { notePurposeOutbound(key, list); } catch {}
    // AI 实际发言/参与了，说明这轮选择“继续回复”，沉睡前观察状态作废；下次想睡需重新走 5 分钟等待。
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    saveSocialV2State();
  }

  // [localpatch:repeat-guard] 发送出口的重复拦截。成因与判据见 src/repeat-guard.js 顶部注释：
  // 模型压缩上下文后把旧话题当新消息再答一遍，桥只能在出口拦住「刚刚自己已发过的近似句子」。
  // 返回 null = 放行；返回对象 = 直接当 409 响应发回去。
  function repeatSendBlock(st, messages) {
    const hits = findRepeatSend({
      recentMessages: st?.recentMessages,
      messages,
      options: repeatGuardOptions(cfg.socialV2?.send ?? {})
    });
    return buildRepeatBlock(hits);
  }

  function readFeedbackEntries() {
    const data = readJsonSafe(FEEDBACK_FILE, []);
    return Array.isArray(data) ? data : [];
  }

  function appendFeedbackEntry(entry) {
    const safeEntry = {
      ...entry,
      ...(typeof entry?.message === 'string' ? { message: redactSensitiveText(entry.message) } : {})
    };
    const list = readFeedbackEntries();
    list.push(safeEntry);
    if (list.length > 500) list.splice(0, list.length - 500);
    atomicWriteJson(FEEDBACK_FILE, list);
  }

  function readToolLog(limit = 200) {
    try {
      const raw = fs.readFileSync(TOOL_LOG_FILE, 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      const parsed = [];
      for (const line of lines.slice(-Math.max(1, Math.min(1000, Number(limit) || 200)))) {
        try { parsed.push(JSON.parse(line)); } catch {}
      }
      return parsed;
    } catch {
      return [];
    }
  }

  const appendToolLogFile = createCappedLogger(TOOL_LOG_FILE, 2000);

  function appendToolLog(entry) {
    try {
      const safeEntry = { ...entry };
      if (typeof safeEntry.error === 'string') safeEntry.error = redactSensitiveText(safeEntry.error);
      if (typeof safeEntry.args === 'string') {
        let parsed = safeEntry.args;
        let parsedOk = false;
        for (let i = 0; i < 4; i++) {
          try {
            const next = JSON.parse(parsed);
            parsed = next;
            parsedOk = true;
            if (typeof next !== 'string') break;
          } catch {
            break;
          }
        }
        if (parsedOk) {
          safeEntry.args = JSON.stringify(redactSensitive(parsed));
        } else {
          safeEntry.args = redactSensitiveText(safeEntry.args);
        }
      }
      // 用内存计数上限的追加器：不再「append 完再读回整个文件数行数」——
      // 那个写法在 2000 行（约 650KB）时单次要 15ms，而每次工具调用要写两条。
      appendToolLogFile(`${JSON.stringify(safeEntry)}\n`);
    } catch (error) {
      log('写入工具调用日志失败:', error?.message ?? error);
    }
  }

  const SENSITIVE_ARG_KEYS = new Set(['token', 'authorization', 'password', 'passwd', 'secret', 'apikey', 'api_key', 'accesskey', 'access_key', 'accesstoken', 'access_token', 'cookie', 'session', 'privatekey', 'private_key', 'clientsecret', 'client_secret', 'refreshtoken', 'refresh_token', 'x-agent-token', 'x_agent_token']);
  function redactSensitive(obj) {
    if (Array.isArray(obj)) return obj.map(redactSensitive);
    if (obj && typeof obj === 'object') {
      // 用无原型对象承接，避免日志脱敏时被 __proto__ 等键触发原型链污染。
      const out = Object.create(null);
      for (const [k, v] of Object.entries(obj)) {
        const key = String(k).toLowerCase();
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        out[k] = SENSITIVE_ARG_KEYS.has(key) ? '***' : redactSensitive(v);
      }
      return out;
    }
    if (typeof obj === 'string') return redactSensitiveText(obj);
    return obj;
  }

  function sanitizeToolArgs(args) {
    if (args === undefined || args === null) return null;
    let parsed = args;
    // DSH 的 tool/call arguments 经常是 JSON 字符串（甚至双层转义），逐层解析后再递归脱敏，避免 token 明文落盘。
    for (let i = 0; i < 4; i++) {
      if (typeof parsed !== 'string') break;
      try {
        const next = JSON.parse(parsed);
        parsed = next;
        if (typeof next !== 'string') break;
      } catch {
        break;
      }
    }
    const safe = redactSensitive(parsed);
    let text;
    try { text = JSON.stringify(safe); } catch { text = String(safe); }
    if (text.length > 2000) text = truncateText(text, 2000) + '…(truncated)';
    return text;
  }

  let groupPolicyCache = { key: '', value: normalizeGroupPolicy() };
  function readGroupPolicy() {
    try {
      const stat = fs.statSync(GROUP_POLICY_FILE);
      const key = `${stat.mtimeMs}:${stat.size}`;
      if (groupPolicyCache.key === key) return groupPolicyCache.value;
      const raw = JSON.parse(fs.readFileSync(GROUP_POLICY_FILE, 'utf8'));
      groupPolicyCache = { key, value: normalizeGroupPolicy(raw) };
      return groupPolicyCache.value;
    } catch {
      return normalizeGroupPolicy();
    }
  }

  async function ensureGroupMeta(groupId) {
    const gid = String(groupId ?? '');
    if (!gid) return null;
    const hit = groupMetaCache.get(gid);
    if (hit && Date.now() - hit.ts < 10 * 60 * 1000) {
      if (hit.name) rememberGroupName(gid, hit.name);
      return hit;
    }
    try {
      const info = await bot.getGroupInfo(Number(gid));
      const meta = {
        memberCount: Number(info?.member_count ?? info?.memberCount ?? 0) || 0,
        name: String(info?.group_name ?? info?.groupName ?? '').trim(),
        ts: Date.now(),
      };
      groupMetaCache.set(gid, meta);
      if (meta.name) rememberGroupName(gid, meta.name);
      if (groupMetaCache.size > 100) {
        for (const [k, v] of groupMetaCache) if (Date.now() - v.ts > 30 * 60 * 1000) groupMetaCache.delete(k);
      }
      return meta;
    } catch {
      groupMetaCache.set(gid, { memberCount: 0, name: '', ts: Date.now() });
      return null;
    }
  }

  // 启动预热群名（2026-12-18）：连上网关后，把「已落盘但 groupName 为空」的群会话补查一遍。
  // 不补的话重启后这些会话的群摘要/记忆抬头只能写群号，要等下一条群消息进来才自己好。
  // 用 ensureGroupMeta 而不是直接 getGroupInfo：它自带 10 分钟负缓存（群信息拉不到时不会
  // 每次重连都狂打网关），拿到名字会走 rememberGroupName 落盘并刷新 fishGroupNames。
  let warmGroupNamesRunning = false;
  async function warmGroupNames() {
    if (warmGroupNamesRunning) return;
    warmGroupNamesRunning = true;
    try {
      const targets = [];
      for (const [key, st] of socialV2.conversations) {
        const m = /^group:(\d+)$/.exec(String(key ?? ''));
        if (!m) continue;
        if (String(st?.groupName ?? '').trim()) continue;
        if (!isSessionAllowedInCurrentMode(key)) continue;
        targets.push(m[1]);
      }
      for (const gid of targets) {
        await ensureGroupMeta(gid).catch(() => null);
      }
    } finally {
      warmGroupNamesRunning = false;
    }
  }

  function groupProfile(key, st) {
    const m = /^group:(\d+)$/.exec(String(key ?? ''));
    if (!m) return { tier: 'small', large: false, source: 'not-group', memberCount: 0, activityCount: 0 };
    const meta = groupMetaCache.get(m[1]) || null;
    const policy = readGroupPolicy();
    const activityCount = Array.isArray(st?.recentMessages)
      ? st.recentMessages.filter((msg) => msg && !msg.isSelf && Date.now() - Number(msg.time || 0) <= policy.activeWindowMs).length
      : 0;
    const tier = groupTier({ key, memberCount: meta?.memberCount || 0, activityCount, policy });
    return { ...tier, name: meta?.name || '', memberCount: meta?.memberCount || 0, activityCount };
  }

  function evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf) {
    if (kind === 'private') return 'private';
    const tr = st.wakeConfig?.triggers ?? {};
    const groupProfileNow = groupProfile(key, st);
    const large = groupProfileNow.large;
    if (tr.anyMessage && !large) return 'anyMessage';
    if (tr.atMention) {
      // self_id 缺失时回退登录后拿到的 selfUserId；原始 at 段比渲染后的昵称/群名片可靠。
      const atSelf = atInfo(event?.message, [event?.self_id, selfUserId]).atSelf;
      if (atSelf || quoteTargetIsSelf) return 'atMention';
    }
    if (tr.nameMention && selfNickname) {
      // 用 plainContent（当前消息自己的文字）：textContent 含 `[引用 某人：原文]`，
      // 引用一条恰好提到机器人昵称的旧消息不该算「叫了名字」（那是被动触发的付费回合）。
      const lower = String(plainContent ?? '').toLowerCase();
      if (lower.includes('@' + selfNickname.toLowerCase()) || lower.includes(selfNickname.toLowerCase())) return 'nameMention';
    }
    if (!large && Array.isArray(tr.keywords) && tr.keywords.length) {
      const lower = String(plainContent ?? '').toLowerCase();
      for (const kw of tr.keywords) {
        const kwStr = String(kw ?? '').toLowerCase();
        if (!kwStr) continue;
        // 短英文/数字关键词（如 DS/R1）用词边界匹配，避免 ADS/BDSM/DSL 误触发。
        if (/^[a-z0-9]+$/.test(kwStr) && kwStr.length <= 4) {
          if (new RegExp(`\\b${kwStr}\\b`, 'i').test(lower)) return `keyword:${kw}`;
        } else if (lower.includes(kwStr)) {
          return `keyword:${kw}`;
        }
      }
    }
    if (!large && tr.question && isDirectedAtAi(plainContent)) return 'question';
    if (Array.isArray(tr.speakerIds) && tr.speakerIds.length) {
      const speakerId = String(event?.user_id ?? event?.sender?.user_id ?? '');
      if (speakerId && tr.speakerIds.some((id) => String(id) === speakerId)) {
        const senderLabel = event?.sender?.card || event?.sender?.nickname || speakerId;
        return `speaker:${senderLabel}`;
      }
    }
    if (!large && Number(tr.probability) > 0 && Math.random() < Number(tr.probability)) return 'probability';
    return null;
  }

  /**
   * 本地判断（免费漏斗，2026-11-04）：在 scheduleWakeV2 之前再筛一遍，
   * 被拦下的消息留在未读里，不花一分钱。
   *
   * 两条纪律：
   *   · dryRun 时**只统计不拦** —— 用户能先看到"如果开了会拦掉多少"，再决定要不要真开；
   *   · 统计落进 `st.localFilterStats`，设置页/状态接口能读到。
   */
  function evaluateLocalWakeFilterV2(key, st, reason, text, direct, isPrivate) {
    const filter = normalizeLocalFilter(cfg.socialV2?.wake ?? {});
    if (!filter.enabled) return { blocked: false, reason: '', label: '', dryRun: filter.dryRun };
    const now = Date.now();
    const verdict = evaluateLocalFilter({
      reason,
      text,
      direct,
      isPrivate,
      recentReplyAt: Number(st.lastAiReplyAt) || 0,
      wakeTimes: Array.isArray(st.wakeTimes) ? st.wakeTimes : [],
      now,
      filter
    });
    if (!verdict.blocked) return verdict;
    const stats = st.localFilterStats && typeof st.localFilterStats === 'object'
      ? st.localFilterStats
      : { blocked: 0, byReason: {} };
    stats.blocked = (Number(stats.blocked) || 0) + 1;
    stats.byReason = stats.byReason && typeof stats.byReason === 'object' ? stats.byReason : {};
    stats.byReason[verdict.reason] = (Number(stats.byReason[verdict.reason]) || 0) + 1;
    stats.lastAt = now;
    stats.lastReason = verdict.reason;
    stats.lastLabel = verdict.label;
    st.localFilterStats = stats;
    saveSocialV2State();
    log(`[本地判断${filter.dryRun ? '/dry-run' : ''}] ${key} ${verdict.blocked ? '会拦下' : ''} ${reason}：${FILTER_LABELS[verdict.reason] ?? verdict.reason}`);
    return verdict;
  }

  // Only messages actually offered to the model authorize cursor-based acknowledgement.
  // Keep this receipt in memory: after a restart the model must fetch unread again.
  /**
   * 本轮「还没看过」的未读：seq 高于模型已看水位。
   * 为什么需要它：回合进行中到的消息无法推进当前回合上下文（DSH 没有插话接口），
   * 只能在每个工具返回里提醒模型「还有 N 条没看，想看就现在调 wait/unread」，
   * 否则模型以为没消息，直接收尾，只能等 turn/end 再被唤醒一次（2026-10-31 用户反馈）。
   */
  function unseenUnreadV2(st) {
    const through = readThroughSeqV2(st);
    return (Array.isArray(st?.unread) ? st.unread : [])
      .filter((m) => m && m.isSelf !== true && Number.isSafeInteger(m.seq) && m.seq > through);
  }

  function unreadNoticeV2(st) {
    const unseen = unseenUnreadV2(st);
    if (!unseen.length) return null;
    return {
      unseenCount: unseen.length,
      unreadNotice: `还有 ${unseen.length} 条本轮还没看过的消息（seq ${unseen[0].seq}~${unseen[unseen.length - 1].seq}）。想看就现在调用 qq_wait_for_messages(purpose="messages") 或 qq_get_unread_messages，不要等下一轮。`,
    };
  }

  function readThroughSeqV2(st, additional = []) {
    const seen = new Set(st.modelSeenSeqs || []);
    for (const msg of additional) if (Number.isSafeInteger(msg?.seq) && msg.seq > 0) seen.add(msg.seq);
    const seqs = st.unread.map((m) => m.seq).filter((seq) => Number.isSafeInteger(seq) && seq > 0);
    const lowestBuffered = seqs.length ? Math.min(...seqs) : Infinity;
    const lastUnread = Number.isSafeInteger(st.lastUnreadSeq) ? st.lastUnreadSeq : 0;
    let through = Number.isSafeInteger(st.lastReadThroughSeq) ? st.lastReadThroughSeq : 0;
    // A seq may be reached only when it was offered to the model, or when the buffer
    // no longer holds it at all (evicted by unreadLimit, so it can never be displayed
    // again). Scoping the skip to the real buffer range is what keeps this from ever
    // stepping over a still-pending message.
    const reachable = (seq) => seen.has(seq) || (seq < lowestBuffered && seq <= lastUnread);
    while (through < lastUnread && reachable(through + 1)) through += 1;
    return through;
  }

  function noteModelMessagesV2(st, messages) {
    // Bound receipts by the actual unread buffer; historical/self messages need no receipt.
    const unread = new Set(st.unread.map((m) => m.seq));
    st.modelSeenSeqs = new Set([...st.modelSeenSeqs || []].filter((seq) => unread.has(seq)));
    for (const msg of messages) {
      if (Number.isSafeInteger(msg?.seq) && msg.seq > 0 && unread.has(msg.seq)) st.modelSeenSeqs.add(msg.seq);
    }
    return readThroughSeqV2(st);
  }

  function requestedReadThroughSeqV2(st, body, isAgent) {
    if (!Object.prototype.hasOwnProperty.call(body, 'throughSeq')) return null;
    const seq = body.throughSeq;
    const max = isAgent ? readThroughSeqV2(st) : st.lastUnreadSeq;
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > max || seq > st.lastUnreadSeq) {
      const error = new Error('throughSeq 必须是不超过已展示连续消息水位的非负安全整数；请先读取未读消息并使用返回的 readThroughSeq');
      error.statusCode = 400;
      throw error;
    }
    return seq;
  }

  function acknowledgeMessagesV2(st, throughSeq) {
    const before = st.unread.length;
    if (throughSeq === null) {
      // Compatibility for console actions and old presets; new agents pass a cursor.
      st.unread = [];
      st.lastReadThroughSeq = st.lastUnreadSeq;
    } else {
      st.unread = st.unread.filter((m) => !Number.isSafeInteger(m.seq) || m.seq > throughSeq);
      st.lastReadThroughSeq = Math.max(st.lastReadThroughSeq || 0, throughSeq);
    }
    noteModelMessagesV2(st, []);
    return before - st.unread.length;
  }

  // 2026-10-26：唤醒快照只装"最近的一窗"，更早的未读被折叠。这段提示词必须讲清楚
  // "别回去逐条回"，否则模型看到 partial 就以为要先补读老消息。
  function wakeFoldedNoticeV2(folded) {
    if (!(Number(folded?.count) > 0)) return '';
    return `\n【更早的未读已折叠】${folded.count} 条更早的未读没有展开（本地 seq ${folded.fromSeq ?? '?'}–${folded.toSeq ?? '?'}）。它们只是背景，默认**不要**回头逐条回复；本次先跟上面快照里的最近消息走。确实需要背景时才用 qq_get_recent_messages 往前翻。`;
  }

  function buildWakeSnapshotV2(key) {
    const context = cfg.socialV2?.context ?? {};
    if (context.inlineWakeMessages === false || (!v2ToolEnabled('getUnread') && !v2ToolEnabled('getRecent'))) return null;
    const st = getSocialV2State(key);
    const bounded = (name, fallback, min, max) => {
      const value = Number(context[name] ?? fallback);
      return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
    };
    const maxChars = bounded('wakeMaxChars', 6000, 500, 20000);
    const maxUnread = bounded('wakeMessageLimit', 12, 1, 100);
    const maxRecent = bounded('wakeRecentLimit', 4, 0, 20);
    // 2026-10-26：**从最近往回看**（PITFALLS #76）。
    // 旧版是 `st.unread.slice(0, maxUnread)`（最早的在前）：群里积压一多，被 @ 叫醒时
    // 她先看到的是十几条老消息、最新那条（也就是叫她的那条）反而进不了快照 ——
    // 表现就是"一进来先回老远的消息"。
    // 现在：窗口之外的**更早未读在唤醒时折叠**（从 buffer 摘掉并记进 packet.folded），
    // 只保留最近 maxUnread 条。这样既满足"从最近往回看"，又保住 readThroughSeq 的连续回执语义
    // （被折叠的消息低于 lowestBuffered，按既有规则可被越过，不会卡住 mark_read）。
    // 想恢复旧行为：`socialV2.context.wakeFoldOld = false`。
    let folded = null;
    if (context.wakeFoldOld !== false && v2ToolEnabled('getUnread') && st.unread.length > maxUnread) {
      const dropCount = st.unread.length - maxUnread;
      const dropped = st.unread.slice(0, dropCount);
      st.unread = st.unread.slice(dropCount);
      const first = dropped[0];
      const last = dropped[dropped.length - 1];
      folded = {
        count: dropCount,
        fromSeq: Number.isSafeInteger(first?.seq) ? first.seq : null,
        toSeq: Number.isSafeInteger(last?.seq) ? last.seq : null,
        fromAt: first?.at ?? first?.time ?? null,
        toAt: last?.at ?? last?.time ?? null,
      };
    }
    const groupMatch = /^group:(\d+)$/.exec(String(key ?? ''));
    const groupName = groupMatch ? String(groupProfile(key, st).name || '') : '';
    const packet = { conversationKey: key, groupName, messages: [], recent: [], unreadCount: st.unread.length, includedUnreadCount: 0, readThroughSeq: readThroughSeqV2(st), partial: st.unread.length > 0, folded };
    const tryAdd = (field, msg) => {
      const previousThrough = packet.readThroughSeq;
      packet[field].push(compactModelMessage(msg));
      packet.includedUnreadCount = packet.messages.length;
      packet.readThroughSeq = readThroughSeqV2(st, [...packet.messages, ...packet.recent]);
      packet.partial = packet.messages.length < st.unread.length;
      if (JSON.stringify(packet).length <= maxChars) return true;
      packet[field].pop();
      packet.includedUnreadCount = packet.messages.length;
      packet.readThroughSeq = previousThrough;
      packet.partial = packet.messages.length < st.unread.length;
      return false;
    };
    if (v2ToolEnabled('getUnread')) {
      // Oldest unread first: a budget cutoff must not silently acknowledge unseen messages.
      for (const msg of st.unread.slice(0, maxUnread)) if (!tryAdd('messages', msg)) break;
    }
    if (v2ToolEnabled('getRecent') && maxRecent > 0) {
      const unread = new Set(st.unread.map((m) => m.seq));
      // 折叠掉的更早未读不能从这里"绕回来"（它们还留在 recentMessages 里）。
      // 只补比折叠范围更新的、且不在未读里的消息（= 已经读过的上下文）。
      const floorSeq = Number.isSafeInteger(folded?.toSeq) ? folded.toSeq : 0;
      const recent = st.recentMessages
        .filter((m) => !Number.isSafeInteger(m.seq) || (!unread.has(m.seq) && m.seq > floorSeq))
        .slice(-maxRecent);
      for (const msg of recent.reverse()) if (!tryAdd('recent', msg)) break;
      packet.recent.reverse();
    }
    // [localpatch:reply-ledger] 结构化带一份「最后一条对方消息回过没」：
    // get_unread/get_recent 的调用方不用解中文提示，也能看到 answered/peerSeq。
    packet.replyState = snapshotReplyState(replyStateOf(st));
    return packet;
  }

  function replyTimingV2(st) {
    const minimum = Number(cfg.socialV2?.wait?.minQuietAfterNewMs);
    const minQuietMs = Number.isFinite(minimum) ? Math.max(0, minimum) : 10000;
    const maxQuietMs = Math.max(minQuietMs, Math.min(120000, Number(cfg.socialV2?.wait?.maxMs) || 600000));
    const quietMs = Math.min(maxQuietMs, Math.max(minQuietMs, Math.round(suggestQuietMsV2(st)) || 0));
    const value = Number(st.lastIncomingAt);
    const elapsedMs = Number.isFinite(value) && value > 0 ? Math.max(0, Date.now() - value) : 0;
    return { purpose: 'reply', quietMs, remainingQuietMs: Math.max(0, quietMs - elapsedMs) };
  }

  // 机器人自己的身份（昵称 + QQ 号）。**必须显式写进 prompt**：
  // agent 能看到的消息里只有 "@樰" 这串文本，没人告诉它"樰"就是它自己，于是它会把
  // @自己 当成 @别人、已读不回（issue #29）。群名片可能与昵称不同，但 at/引用段里
  // 带的是 QQ 号，所以两条都给。
  function selfIdentityTextV2() {
    const name = String(selfDisplayName || '').trim();
    const id = String(selfUserId || '').trim();
    if (!name && !id) return '';
    const label = name ? `「${name}」` : '（昵称未取到）';
    const idText = id ? `（QQ ${id}）` : '';
    const callBits = name
      ? `消息里出现「@${name}」、有人叫「${name}」、或引用你的消息，指的都是你 —— 不要当成别人`
      : '被 @、被叫到你的昵称、或引用你的消息，指的都是你 —— 不要当成别人';
    return `【你的身份】你在 QQ 上的昵称是${label}${idText}。${callBits}；群名片可能与昵称不同，at/引用段里带${id ? ` ${id} ` : '你的 QQ 号'}就是在叫你。\n\n`;
  }

  // 每次唤醒都明确告诉模型“这是哪个群/私聊”，避免多群上下文混成一团。
  function conversationIdentityLineV2(key) {
    const target = String(key ?? '').trim();
    if (!target) return '';
    if (target.startsWith('private:')) {
      return `【当前会话】QQ 私聊｜private:${target.slice(8)}\n\n`;
    }
    const m = /^group:(\d+)$/.exec(target);
    if (!m) return '';
    const gid = m[1];
    const profile = groupProfile(target, getSocialV2State(target));
    const name = String(profile.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const members = Number(profile.memberCount) || 0;
    return `【当前群】QQ 群${name ? `「${name}」` : '（群名未取到）'}｜group:${gid}${members ? `｜成员 ${members}` : ''}\n\n`;
  }

  // 把 QQ 昵称/号落给 B站 侧：B站 会话跑在插件进程里，拿不到网关登录信息，
  // 认「自己的 QQ 资料卡截图」就缺这两个锚点（2026-10-23 用户要求跨平台互认）。
  // 只在内容变化时写盘，失败不影响主流程（B站 侧读不到时会退化成只有 B站 锚点）。
  let lastSelfIdentityStamp = '';
  function saveQqSelfIdentity() {
    const payload = {
      nickname: String(selfDisplayName || '').trim(),
      userId: String(selfUserId || '').trim(),
      updatedAt: new Date().toISOString(),
    };
    if (!payload.nickname && !payload.userId) return;
    const stamp = `${payload.nickname}|${payload.userId}`;
    if (stamp === lastSelfIdentityStamp) return;
    try {
      atomicWriteJson(selfIdentityPath(STATE_DIR), payload);
      lastSelfIdentityStamp = stamp;
    } catch (error) {
      log(`写 state/self-identity.json 失败（不影响主流程）：${error?.message ?? error}`);
    }
  }

  // 唤醒提示词里的「随身身份证」。
  // 背景（2026-11-01）：以前这里只有一句「完整角色卡请调用 qq_get_prompt 查看」，
  // 实测模型几乎不调这个工具（state/tool-calls.jsonl：1830 次工具调用里只有 10 次，
  // 2026-11-01 当天 0 次），于是「她不知道自己是谁」成了常态。
  // 现在改走 A1：唤醒侧直接印一份人格卡正文，和 qq_get_prompt 同源
  // （都经 composePersonaLayers 组装），不是手抄两遍 —— 改卡不会漂。
  // 预算沿用 role.maxInjectChars（默认 6000 字）；全量 / 场景语气 / 推荐值仍由工具提供。
  function personaWakeBlockV2(key) {
    const roleState = readRoleState();
    let card = '';
    try {
      card = roleHintForMode('v2', key, '', { personaOnly: true });
    } catch (error) {
      log(`唤醒人格卡组装失败（降级为指针）：${error?.message ?? error}`);
    }
    if (!card) {
      // 没有卡（角色名为空 / 文件读不到）时保持旧行为，至少给个指针。
      return roleState.role ? `【当前角色】${roleState.role}（完整角色卡请调用 qq_get_prompt 查看）\n\n` : '';
    }
    const name = roleState.role || '（未命名角色）';
    return `【当前角色】${name}\n${card}\n（完整角色卡 / 场景语气 / 推荐值 / 可用工具：可调用 qq_get_prompt 查看）\n\n`;
  }


  /**
   * [localpatch:live-memory] 即时记忆：把「刚刚这几句原文」直接放进唤醒提示词。
   * 为什么不用记忆卡：卡是插件按分钟级刷新的，前脚说的话要等下一次摄取；
   * 这一段读的是会话里已有的 recentMessages，零延迟，换会话后也能马上接上。
   */
  function liveMemoryBlockV2(key, st) {
    try {
      const conv = String(key ?? '');
      const place = /^group:(\d+)$/.test(conv)
        ? `QQ群${groupNameForMemory(conv) ? `·${String(groupNameForMemory(conv)).slice(0, 12)}` : ''}`
        : (/^private:/.test(conv) ? 'QQ私聊' : '当前会话');
      const list = (Array.isArray(st?.recentMessages) ? st.recentMessages : []).slice(-6);
      if (!list.length) return '';
      const lines = [];
      for (const m of list) {
        if (!m) continue;
        const raw = String(m.plain ?? m.text ?? '').replace(/\s+/g, ' ').trim();
        if (!raw) continue;
        if (/^\[(图片|表情|转发消息|拍一拍)\]/.test(raw)) continue;
        // 和记忆卡用同一套称呼：她=小鲸鱼，主人=土豆，别人用真名。
        const personaName = readRoleState().role || '';
        const who = m.isSelf
          ? (personaName || selfNickname || '我')
          : (m.isOwner ? '土豆' : String(m.sender || m.name || '对方'));
        lines.push(`· 【${place}】${who}：${raw.slice(0, 60)}`);
      }
      if (!lines.length) return '';
      return `【刚才这一会儿】（原文，别记错谁说的）\n${lines.join('\n')}\n\n`;
    } catch {
      return '';
    }
  }

  // ── 人物卡 [localpatch:person-card] ──────────────────────────────────────
  // 记忆卡回答「我们之间发生过什么」，但回答不了「现在跟我说话的是谁」：
  // 它是**按会话**预渲染的一张缓存块，一个群一份，管不了「同一个群里换了个人」。
  // 这一段跟着当前说话人走，按 (会话, 说话人) 现算 —— 和 liveMemoryBlockV2 一个风格：
  // 现算、失败返回空串、不写缓存文件。数据只读 relations.json + 记忆卡 records。
  // 隐私：只认**当前会话**里他自己的记录（比记忆卡的跨会话共享更紧），sensitive 永不上卡。
  let personRelationsCache = { path: '', mtimeMs: 0, size: 0, data: null };
  let lastPersonCardStats = null;

  function personRelations() {
    try {
      const file = relationsPathFor(MEMORY_CARD_PATHS);
      if (!file) return null;
      const stat = fs.statSync(file);
      const cache = personRelationsCache;
      if (cache.path === file && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) return cache.data;
      const data = loadRelations(file);
      personRelationsCache = { path: file, mtimeMs: stat.mtimeMs, size: stat.size, data };
      return data;
    } catch {
      return null; // 没有 relations.json = 还没有人记档，不是故障
    }
  }

  /**
   * 眼前这个人：私聊就是对方；群聊取「最近一条不是她自己发的消息」的发送者。
   * 没人说过话 / 拿不到 QQ 号 → null（宁可不注入，也不猜是谁）。
   */
  function personFocusV2(key, st) {
    const conv = String(key ?? '');
    const ownerUin = String(cfg.ownerQQ ?? '').trim();
    const priv = /^private:(\d+)$/.exec(conv);
    if (priv) {
      const uin = priv[1];
      return { key: conv, uin, isOwner: Boolean(ownerUin) && uin === ownerUin, name: '' };
    }
    if (!/^group:/.test(conv)) return null;
    const list = [...(Array.isArray(st?.recentMessages) ? st.recentMessages : [])].reverse();
    const last = list.find((m) => m && !m.isSelf && String(m.userId ?? '').trim());
    if (!last) return null;
    const uin = String(last.userId).trim();
    return {
      key: conv,
      uin,
      isOwner: (Boolean(ownerUin) && uin === ownerUin) || last.isOwner === true,
      name: String(last.sender ?? '').trim(),
    };
  }

  // [localpatch:person-card-identity-only] opts.relationInjected：本轮认知块的关系栏已经进了 prompt，
  // 人物卡就只留身份（档位/份数由认知块那一处说，别在同一份注入里念两遍）。
  function personCardBlockV2(key, st = null, opts = {}) {
    try {
      const focus = personFocusV2(key, st || getSocialV2State(key));
      if (!focus) { lastPersonCardStats = { reason: 'no-focus', chars: 0, items: 0, tier: null }; return ''; }
      const card = buildPersonCard({
        relations: personRelations(),
        records: readPurposeMemoryRecords(),
        focus,
        now: Date.now(),
        config: cfg.memoryCard?.personCard ?? {},
        // 称呼跟记忆卡同一个来源（用户可改 memoryCard.ownerLabel），不在这里另写一个默认值。
        ownerLabel: normalizeMemoryCardConfig(cfg.memoryCard ?? {}).ownerLabel,
        relationInjected: opts.relationInjected === true,
      });
      lastPersonCardStats = { ...card.stats, uin: focus.uin };
      return card.text ? `${card.text}\n\n` : '';
    } catch (err) {
      // 失败必须可见（AGENTS.md §1.7）：记一条节流日志，但不能因此挡住这次唤醒。
      notePersonCardFailure(err);
      return '';
    }
  }

  let personCardFailAt = 0;
  function notePersonCardFailure(err) {
    const now = Date.now();
    if (now - personCardFailAt < 60 * 1000) return;
    personCardFailAt = now;
    try {
      appendBridgeLog(`[person-card] 生成人物卡失败（本轮不注入）：${String(err?.message || err || '未知错误')}`);
    } catch {}
  }

  // [localpatch:core-wiring] 每轮把 CORE 终端的只读结论拼成一段「判断用」的引导块。
  // 三种模式（memoryCard.core）：
  //   · 都不开               → 零成本返回 ''，现有行为完全不变；
  //   · shadow:true          → 跑决策脑但只写 core-shadow.jsonl 观察，不注入 prompt（实测校准用）；
  //   · enabled:true（非 shadow）→ 真点火，把决策倾向注入 prompt。
  // shadow 模式子引擎全开（观察决策脑全貌）；enabled 模式子引擎按显式配置灰度。
  // 决策是倾向不是命令（见 corePromptBlock）。
  // [localpatch:bridge-core-line] Phase 5 第一波：主体已抽到 src/bridge/core-line.js（依赖注入工厂），
  // 这里只保留构造 + 调用，彻底不碰 bridge 内部状态的搬运细节。
  const { corePromptLine } = createCoreLine({
    fs, path, coreDir: COREECHO_DIR, log, appendBridgeLog,
    readUnifiedMemorySettings, normalizeCoreTerminalConfig, readMemoryCardForRecall, selectVisibleRecords,
    getOwnerQQ: () => cfg.ownerQQ, personRelations, personFocusV2,
    getMoodValence: () => currentMoodValence(),
    queryCore, coreShadowRecord, corePromptBlock,
    // [localpatch:core-tier-pool] 只用于遥测里的 poolActive/poolTotal（不改行为）
    tierRecordFilter,
    // [localpatch:tier-single-source] 档位口径只有 core 一份，从这儿注入给 core-line
    //   （core-line 自己有「零 import」的约束，见其文件头）。
    relationTierOfPoints,
  });
  // [localpatch:bridge-cognition-line] 三支柱：默认 shadow，构造失败也不该弄坏唤醒。
  const { cognitionPromptLine } = createCognitionLine({
    fs, path, coreDir: COREECHO_DIR, log, appendBridgeLog,
    readUnifiedMemorySettings, readMemoryCardForRecall, readCurrentCharacterStance,
    currentMoodValence,
    // 必须在构造时收进闭包：VM harness 会删掉顶层 import，运行时只注入 createCognitionLine。
    inferPurpose, cognize,
    getOwnerQQ: () => cfg.ownerQQ,
    // [localpatch:kg-persist] F1：卡里的知识图 → KnowledgeGraph。只在睡眠期学出边之后才非空；
    // 图是纯计算、本地可证伪，这里不做任何 I/O（卡本来就已经读进来了）。
    kgFromCard: (card) => {
      try { return card?.knowledgeGraph?.triples?.length ? kgFromJSON(card.knowledgeGraph) : null; } catch { return null; }
    },
    // [localpatch:persona-stance] F2：只取「价值立场」小节，取不到返回 ''（不许退化成发整张卡）。
    personaStanceText: () => {
      try { return personaStanceSection(readPersonaLayerText('full') || ''); } catch { return ''; }
    },
    // [localpatch:memory-stage-keep] 3b：分层状态的两个只读依赖——
    // stageInventory 是核心纯函数（卡片已在内存里，不需要额外 I/O）；
    // readStageDemotions 读插件写的快照文件（跨进程只认文件）。
    stageInventory,
    readStageDemotions,
    // [localpatch:stance-fusion-pc] 认知块吃融合仲裁：core 块在场时结论让给【心里的倾向】，
    // 避免 PC 侧「结论」行和融合行各说各话（2026-12-08 她反馈）。
    composeInnerStance,
    // [localpatch:cognition-relation-slot] 关系栏：好感度决定她怎么看待眼前这个人。
    // personRelations 走的是上面那份带 mtime 缓存的读法（同一次唤醒里人物卡也可能用到，
    // 不额外打一次盘）；relationSlotOf 是 core 的唯一口径，桥接不自己判断档位。
    personRelations,
    relationSlotOf,
  });
  // [localpatch:bridge-llm-line] 设计稿 P0-3：persona-review / context-continuity / 知识图抽取
  // 都需要「一次纯文本补全」，以前桥接只有视觉调用，于是三处各自停摆。这里按同一条范式
  // 给出唯一注入点：凭据复用 credentialValue（与视觉区同一份 ~/.dsh/.credentials.yaml），
  // fetch / 时钟 / 配置 / 日志全部可注入，失败一律返回 null（附加能力不弄坏主链路）。
  // 配额、冷却、超时都在模块内（settings.memoryCard.llm 可调），bridge 不重复实现。
  const llmLine = createLlmLine({
    log, appendBridgeLog, readUnifiedMemorySettings, credentialValue,
    now: () => Date.now(),
  });
  // 默认安静：只在显式打开 memoryCard.llm.selfCheck 时，启动期记一条可用性快照（不含密钥）。
  if (readUnifiedMemorySettings()?.memoryCard?.llm?.selfCheck === true) {
    try { appendBridgeLog('[llm-line] 启动自检 ' + JSON.stringify(llmLine.describe())); } catch {}
  }
  // [localpatch:review-wiring] W3：给两个「有模块、没调用方」的对话工程模块补上编排层。
  // 这里只注入 llmLine 与日志——审阅默认只发「价值立场」小节这条红线。
  const reviewLine = createReviewLine({ llmLine, log, appendBridgeLog });

  // [localpatch:stage-pending-wire] 3e 触发侧：掉档提议的「攒批问一次 → 她表态 → 落档」。
  // 为什么在桥接：core 只写 record.pendingDemotion、插件只把通知透传进 jsonl，**问话**发生在会话里。
  // 表态必须写回插件进程的卡：bridge → DSH 的 /dsh-coreecho/api（跨进程唯一通路）。
  //   · 只问 kind='proposed'（confirmed 已落档，再问就是骗人）；
  //   · 同一条挂起只问一次（记在 state/stage-pending.json）；
  //   · 表态解析不了就当没看见，消息照常走；
  //   · 失败必须可见：插件不可达时回一句「没弄成」，不静默吞掉她的选择。
  const stagePending = createStagePending({
    fs, path, stateDir: STATE_DIR,
    readStageDemotions,
    // [localpatch:stage-pending-query] 跨 tick 的完整挂起清单（事件流只在那一跳有）。
    requestPending: () => callPluginMemoryAction('pending', { maxItems: 8 }),
    sendToQQ: (key, message) => sendToQQ(key, message),
    applyAction: (action, payload) => callPluginMemoryAction(action, payload),
    ownerKey: () => `private:${purposeOwnerId()}`,
    backlogAllowed: () => currentMode === 'reserved2' && backgroundTasksAllowed(),
    // [localpatch:stage-batch-resink] 攒批闸（2026-12-15）：满 maxShown 立刻推；满 minItems 且
    //   最新一条静满 holdHours 也推；不到 minItems 先攒着。离开清单的条目按条从「念过」摘掉。
    promptGate: () => {
      const sp = readUnifiedMemorySettings()?.memoryCard?.stagePending ?? {};
      const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : undefined; };
      return { minItems: num(sp.minItems), maxShown: num(sp.maxShown), holdHours: num(sp.holdHours) };
    },
    // [localpatch:anchor-retire] 2026-12-11 主人：「掉层提示，无论是现在零散的记忆还是锚点。」
    //   整理稿退后（active → archived）以前是静默的；这里把「快退后/刚退后」也摆进同一段提示。
    //   不受「攒够 3 件」的闸约束：这两种状态天然稀疏，攒批只会让提示落在退后之后。
    // [localpatch:review-anchor-memory] 记忆锚点现在跟普通记忆一起走记忆卡的短时/长期分层，
    //   不再另算一套页面冷热退后；掉层提示统一由记忆卡 stage 事件来说，避免两套口径打架。
    pendingAnchors: () => null,
    log, appendBridgeLog,
  });

  // [localpatch:memory-intent-wire] 3d：话 → keep / letGo / 盘点。
  // 候选池 = 最近 200 条 + 长期层（按 lastSeenAt 排；长期层可能很久没见，单独补一遍）。
  // 只在「听出表态句式」后才拉卡（MB 级快照），普通聊天零额外 IO。
  const memoryIntentWire = createMemoryIntentWire({
    detect: detectMemoryIntent,
    fetchCandidates: () => fetchMemoryCandidates(),
    applyAction: (action, payload) => callPluginMemoryAction(action, payload),
    log, appendBridgeLog,
  });

  /** 调插件侧记忆卡动作（keep / let-go / inventory）。跨进程唯一通路是 DSH 的插件 API。 */
  async function callPluginMemoryAction(action, payload = {}) {
    const base = String(cfg.dsh?.baseUrl || '').replace(/\/+$/, '');
    if (!base) return { ok: false, code: 'NO_DSH_BASE', error: 'DSH 地址未知', hint: '重启桥接（端口会自愈），再看设置页是否连上' };
    const cookie = typeof discoverDshSessionCookie === 'function' ? discoverDshSessionCookie(base) : '';
    if (!cookie) return { ok: false, code: 'NO_DSH_COOKIE', error: '拿不到 DSH 会话凭据', hint: '确认 DSH 与桥接同一用户运行；仍失败就重登 Web 控制台' };
    try {
      const res = await fetch(`${base}/dsh-coreecho/api/memory-card`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ action, ...payload }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.ok === false) {
        return {
          ok: false,
          code: String(data?.code || `HTTP_${res.status}`),
          error: String(data?.error || `插件返回 HTTP ${res.status}`),
          hint: String(data?.hint || '确认 coreecho 插件在运行（设置页 → 插件），再试一次'),
        };
      }
      return data;
    } catch (error) {
      return {
        ok: false,
        code: 'PLUGIN_UNREACHABLE',
        error: `记忆卡请求失败：${error?.message ?? error}`,
        hint: 'coreecho 插件没响应——重启 DSH 插件后，在会话里再说一次',
      };
    }
  }

  /**
   * 记忆意图的候选池（只读）：GET 整张快照，取最近 200 条 + 长期层，只留 {id, text}。
   * 只在「听出表态句式」后调用（低频），所以不为此单开插件接口——少一个需要重启插件才能生效的面。
   */
  async function fetchMemoryCandidates() {
    const base = String(cfg.dsh?.baseUrl || '').replace(/\/+$/, '');
    if (!base) return [];
    const cookie = typeof discoverDshSessionCookie === 'function' ? discoverDshSessionCookie(base) : '';
    if (!cookie) return [];
    const res = await fetch(`${base}/dsh-coreecho/api/memory-card`, { headers: { cookie } });
    if (!res.ok) throw new Error(`插件返回 HTTP ${res.status}`);
    const data = await res.json().catch(() => ({}));
    const records = Array.isArray(data?.records) ? data.records : [];
    const out = [];
    const seen = new Set();
    const push = (rec) => {
      const id = String(rec?.id ?? '');
      if (!id || seen.has(id)) return;
      const text = String(rec?.text ?? rec?.gist ?? '').trim();
      if (!text) return;
      seen.add(id);
      out.push({ id, text });
    };
    const sorted = [...records].sort((a, b) => (Date.parse(b?.lastSeenAt) || 0) - (Date.parse(a?.lastSeenAt) || 0));
    for (const rec of sorted.slice(0, 200)) push(rec);
    for (const rec of records) if (rec?.stage === 'long') push(rec);
    return out;
  }

  /**
   * [localpatch:core-semantic-recall] 「眼前这句话」的唯一口径：最近一条非自己消息的正文。
   * CORE 终端（buildWakePromptV2 内）和语义相关度计算（投递侧 await）必须用同一个文本，
   * 否则算出来的 Map 对不上终端拿到的 cue——所以抽成一个函数，两处共用。
   */
  function lastIncomingRouteTextV2(st) {
    const last = [...(Array.isArray(st?.recentMessages) ? st.recentMessages : [])]
      .reverse().find((m) => m && !m.isSelf);
    return last ? String(last.text || last.plain || last.tail || '') : '';
  }

  /**
   * [localpatch:core-sender-direct] 「眼前这人」的确定发送者：最近一条非自己消息的 {userId, isOwner}。
   * 与 lastIncomingRouteTextV2 同一条消息（cue 和发送者必须同源），供 CORE 终端精确绑定好感账；
   * 没有可用发送者返回 null，终端退回 personFocusV2 推断。
   */
  function lastIncomingSenderV2(st) {
    const last = [...(Array.isArray(st?.recentMessages) ? st.recentMessages : [])]
      .reverse().find((m) => m && !m.isSelf && String(m.userId ?? '').trim());
    if (!last) return null;
    return { userId: String(last.userId).trim(), isOwner: last.isOwner === true };
  }

  // T1 采样用轮次序号：core 的 shouldLogPromptBudget 要它（超阈值打 / 否则每 20 轮一行）。
  let promptTurnNo = 0;
  // [localpatch:prompt-volume] 日界基线（2026-12-12 用户拍板）：每天至少保一只 [prompt]。
  // 为什么：判据要采样，样本一稀就断——12-11 全天只剩 16 条，12-12 到 11 点还是 0 条，
  // 14 号回看根本没法验「预算生效没」。**模拟量得靠采样保证**，不能靠运气。
  // lastDayKey 只认「真打过点的那天」，所以重启后归零，首轮按跨天再补一行——多打一行无害。
  let promptDayKey = '';
  const localDayKey = (d = new Date()) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // [localpatch:prompt-volume] T1 体积行（2026-12-10 用户点名要；同日改成对齐 core 判据）。
  //
  // 为什么需要：注入体积以前只能靠人肉量 `prompt` 文件——而那是记忆卡渲染，不是唤醒提示词；
  // `lastWakePromptMeta` 每块字数都算好了却扔掉，于是「人格是不是又把纸条占满」只能靠猜。
  //
  // **判据不在这里**：总数上限 / 人格字数上限 / 采样频率全在 core/prompt-budget.js
  // （`promptBudgetDigest` + `shouldLogPromptBudget`，PC 端 2026-12-10 落的 af486ec）。
  // 这里只做两件事：把唤醒提示词的真实块长喂进去、把 core 判好的那一行交给日志。
  // 第一版我自己在桥接里写了一套「total>14000 或 persona>30% 才打」——上线前 rebase 发现
  // 上游已经在 core 里做了同一件事，撤掉（这条线栽过太多次：同一判据别写两处）。
  //
  // 口径差异要记住：core 判的是「超阈值立刻打 / 否则每 sampleEvery 轮采样一行」——**不是**纯静默。
  // 纯静默在没超阈值时永远没有基线，等于「不知道平时多大」，跟 T1 的目的相反。
  function wakeVolumeLineV2(meta, budgetCfg, turnNo) {
    try {
      if (!meta || !(Number(meta.base) > 0)) return { line: '', over: false, log: false };
      const budget = (budgetCfg && typeof budgetCfg === 'object') ? budgetCfg : {};
      // 块长映射：persona=角色卡正文；live=「刚才这一会儿」（liveMemoryBlockV2）；
      // review=睡前候选；memory=记忆卡 + 顺着眼前这句再翻的那层。工具/规则块不在 T1 三项口径里。
      // [localpatch:t1-scope] 2026-12-11 口径修正（真机栽过）：
      //   core 的 `recentMin=500` 是给「最近聊天记录」那一档的保底，而**唤醒提示词里没有这个块**
      //   —— 它带的是 live（「刚才这一会儿」，真机 116~243 字）。以前把 live 塞进 recent，
      //   于是每轮都 `⚠ recent 243<500`，一整天红着却没有一次是真的（假红，PITFALLS #168）。
      //   现在：live 单独报、不判；只有真拼了最近聊天记录块（meta.recentChat）才报 recent。
      const allocations = {
        persona: Number(meta.role) || 0,
        live: Number(meta.live) || 0,
        ...(Number(meta.recentChat) > 0 ? { recent: Number(meta.recentChat) } : {}),
        review: Number(meta.review) || 0,
        memory: (Number(meta.memory) || 0) + (Number(meta.recall) || 0),
      };
      const totalChars = Number(budget.totalChars) > 0 ? Number(budget.totalChars) : 0;
      // [localpatch:prompt-budget-alert] 两个上限各自是旋钮，别互相顶：
      //   总量（totalChars）涨不代表人格块该跟着涨，人格块胖也不该用总量去盖。
      //   config.json → promptBudget.{totalChars, personaMaxChars}；core 默认仍 12000/3000。
      const personaMaxChars = Number(budget.personaMaxChars) > 0 ? Number(budget.personaMaxChars) : 0;
      const alert = {
        ...(totalChars > 0 ? { maxTotal: totalChars } : {}),
        ...(personaMaxChars > 0 ? { personaMaxChars } : {}),
      };
      const result = { allocations, used: Number(meta.base) || 0, totalChars };
      const digest = (totalChars > 0 || personaMaxChars > 0)
        ? promptBudgetDigest(result, { alert })
        : promptBudgetDigest(result);
      const decision = shouldLogPromptBudget(Number(turnNo) || 0, digest.over, {
        dayKey: localDayKey(),
        lastDayKey: promptDayKey,
      });
      return { line: digest.line, violations: digest.violations, over: digest.over, log: decision.log, reason: decision.reason };
    } catch { return { line: '', violations: [], over: false, log: false, reason: 'error' }; }
  }

  function buildWakePromptV2(key, reason, vectorBlock = '', semanticScores = null, coreSender = null) {
    const roleState = readRoleState();
    const roleLine = personaWakeBlockV2(key);
    // B站 记忆简报关掉时（biliBridge.memory.enabled=false），B站 侧的自我锚点会整段消失；
    // 那时补一份自我卡，保证「认得自己的 B站 主页」不依赖记忆同步开关。
    const biliMemoryOn = Boolean(cfg.biliBridge?.enabled) && cfg.biliBridge?.memory?.enabled !== false;
    const selfCardFallback = biliMemoryOn ? '' : buildSelfIdentityBlock({
      qqNickname: selfDisplayName,
      qqUin: selfUserId,
      biliName: biliMemory.selfInfo?.().name,
      biliMid: biliMemory.selfInfo?.().mid,
      personaName: roleState.role,
    }, { platform: 'qq', withProvenance: false }); // [localpatch:identity-dedupe] 来源规则由 provenanceLine 单独注入
    const identityLine = selfIdentityTextV2() + selfCardFallback;
    // 每次唤醒都交代「什么内容属于哪个平台」：2026-10-23 实测她把群里转发的
    // 她在别的群的聊天记录说成「我在B站说过的话」（PITFALLS #40）。
    const provenanceLine = buildProvenanceBlock();
    // 管理员规则：reserved2 不常驻完整人格卡，只靠 qq_get_prompt 带出会让
    // 「对管理员温柔/不许回嘴」变成看运气 ✗ → 每次醒来第一屏都放一条（compact）。
    const adminText = adminPromptLine(true);
    const adminLine = adminText ? `${adminText}\n\n` : '';
    const st = getSocialV2State(key);
    const tokenLine = `【会话令牌】${st.agentToken}（调用二代状态工具时请在参数中带上此令牌）\n\n`;
    const memoryText = formatMemoryV2(st);
    const memoryLine = memoryText ? `${memoryText}\n\n` : '';
    // 注意：黑话表不在这里注入，deliverPromptNow 的 withSlangContext 会统一注入，
    // 避免唤醒 prompt 出现两份黑话表。
    const participationText = formatParticipationV2(st);
    const participationLine = participationText ? `${participationText}\n\n` : '';
    const fishGuardLine = fishGuardPromptLineFor(key, st, {
      bypass: Boolean(st.fishGuardBypass && Number(st.fishGuardBypass.until) > Date.now()
        && Date.now() - Number(st.fishGuardBypass.at || 0) < 10 * 60 * 1000
        && (st.fishGuardBypass.direct || st.fishGuardBypass.owner)),
    });
    const antiAiLine = '【反AI味】你不是客服：不用有求必应，可以装傻、已读乱回、拒绝推荐；少用“一绝/真管用/保证/绝对”这类词。\n\n';
    const stickerCfg = cfg.socialV2?.sticker ?? {};
    const stickerLine = stickerCfg.enabled !== false && stickerCfg.includeInPrompt !== false
      ? `${buildStickerStrategyHint()}\n${buildStickerContext(stickerEntries, stickerCfg.promptMaxStickers ?? 8)}\n\n`
      : '';
    // [localpatch:observation] 「表情进提示词」这个开关原来不留任何痕迹：开了没开，只能从模型回话里猜。
    //   这里每 10 分钟落一条，verify-switches 才判得出 PASS；不改提示词内容。
    if (stickerLine && stickerCfg.includeInPrompt !== false) {
      const nowSticker = Date.now();
      if (nowSticker - stickerLoggedAt > 10 * 60 * 1000) {
        stickerLoggedAt = nowSticker;
        log(`[sticker] 提示词附带表情摘要（候选 ${Array.isArray(stickerEntries) ? stickerEntries.length : 0} 个，上限 ${stickerCfg.promptMaxStickers ?? 8}）`);
      }
    }
    // 观察窗口的展示时长与「这次要不要等」全走 core 判据（与 preSleepWaitBlockedV2 同一口径）。
    const preSleepRest = preSleepRestV2(st);
    const preSleepMs = Math.max(0, Number(preSleepRest.observeMs) || 0);
    const proactiveLine = '【积极性】不要习惯性潜水：群里有你能接的话题就主动参与，偶尔插一句别人的话题也很正常；只有确实没话可说、对方已明确结束、或长时间没人说话时才潜水。但一段对话有自然终点：双方都收尾时不用硬续，可以安静收尾（qq_close_conversation）——结束不是终止，下次再自然接。\n\n';
    // 对话收尾判断：把「我最后一句 / 对方最后一句 / 我还有没有想说的 / 对方还想不想聊」
    // 变成每次醒来都能看到的参数。只给建议，收不收由她决定。
    const closureText = closurePromptLineV2(key, st);
    const closureLine = closureText ? `${closureText}\n\n` : '';
    const replyTiming = replyTimingV2(st);
    const replyLine = `【首回复节奏】先处理已有消息，完整的问题及时回答。需要确认对方是否继续补充时，用 qq_wait_for_messages(purpose="reply", quietMs=${replyTiming.quietMs})；从最后来信计时，合批和读提示词的耗时也算，目前还差约 ${Math.ceil(replyTiming.remainingQuietMs / 1000)} 秒静默。已安静够久可直接回，工具也会立即返回并补上思考期间的新消息。只有明确没说完、你确实要等下文时，才用普通 messages 长等待。\n\n`;
    const preSleepLine = preSleepRest.canRest
      // 系统已经判定这次可以直接安静（契约③）：别再让模型干等——否则它照旧 wait 5 分钟，
      // 「对方说回见、她却得守着秒表」的老问题只是从代码里挪到了提示词里。
      ? `【沉睡前等待】这次不必等观察窗：${preSleepRest.closed ? '对方已经明确收尾' : `你已经连着被拒了（${preSleepRest.reason}）`}，系统不再要求你探头。直接设置下一次唤醒并安静收尾就行；自然收尾仍用 qq_close_conversation（那条路径本来就不需要等）。\n\n`
      : `【沉睡前强制等待】这是决定**潜水**时的步骤，不是首回复的前置条件，也不是自然收尾（qq_close_conversation）的前置条件。除非对方明确说“不聊了/晚安/下了/拜拜”等结束语，或你已连着被拒两次（系统会放行），否则每次设置潜水/下一次唤醒前，必须先调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察；对方明确收尾时可直接安静，不必等观察窗；回复前 purpose="reply" 的短静默不能代替这次完整观察。若 ${Math.round(preSleepMs / 60000)} 分钟内没人说话，返回 preSleepWaitSatisfied=true，可以设置下一次唤醒并沉睡；若期间有人发新消息，先查看返回的 newMessages——判断不需要你参与就可以直接沉睡，若你选择参与回复，则下次想睡时需要重新等待观察窗口。如果返回里带 preSleepWaitRemainingMs，就按剩余时间继续等待。\n\n`;
    const lastMsg = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
    const lastAiMin = st.lastAiReplyAt ? Math.max(0, Math.round((Date.now() - Number(st.lastAiReplyAt)) / 60000)) : null;
    const statusBits = [`未读 ${(st.unread || []).length} 条`];
    if (lastMsg) statusBits.push(`最近一条来自 ${String(lastMsg.sender || '未知')}：${String(lastMsg.text || lastMsg.plain || '').slice(0, 30)}`);
    if (lastMsg && looksLikeUnfinished(String(lastMsg.tail || lastMsg.plain || lastMsg.text || ''))) statusBits.push('对方可能没说完');
    if (lastAiMin != null) statusBits.push(`你上次发言 ${lastAiMin} 分钟前`);
    const statusLine = `【此刻状态】${statusBits.join('；')}\n\n`
      // [localpatch:reply-ledger] 「这句我已经回过了」必须每轮都说一次：
      // 模型压缩上下文后会把摘要里的旧话题当新消息重答（2026-11-20 事故）。
      + buildReplyStateLine(replyStateOf(st));
    // 表情匹配：把最近几条群友消息喂给本地语义索引，算出最贴合的 1~2 张（含编号）。
    // 只做推荐，不自动发 —— 与「表情是软策略、发不发由 AI 判断」的定位保持一致。
    // 没算出 0.34 以上相似度的就不注入，省 token 也避免「硬凑一张」。
    // 与 wait/unread 共用 stickerMatchFor，避免「唤醒时看得到、等消息时看不到」的分叉。
    const wakeStickerMatch = stickerMatchFor([
      ...(Array.isArray(st.recentMessages) ? st.recentMessages : []).filter((m) => m && !m.isSelf).slice(-4),
      ...(Array.isArray(st.unread) ? st.unread : []).filter((m) => m && !m.isSelf).slice(-4)
    ]);
    const stickerMatchLine = wakeStickerMatch ? `${wakeStickerMatch.hint}\n\n` : '';
    const wc = st.wakeConfig || {};
    const wcTr = wc.triggers || {};
    const wcMode = wc.mode === 'active' ? '活跃' : '潜水';
    const wcTime = wc.infinite ? '无限' : (wc.sleepUntil && Number.isFinite(Date.parse(wc.sleepUntil)) ? `有限至 ${new Date(wc.sleepUntil).toLocaleString()}` : '未设时间');
    const wcTriggers = [];
    if (wcTr.atMention) wcTriggers.push('@');
    if (wcTr.nameMention) wcTriggers.push('名字');
    if (Array.isArray(wcTr.keywords) && wcTr.keywords.length) wcTriggers.push('关键词');
    if (wcTr.question) wcTriggers.push('提问');
    if (wcTr.poke) wcTriggers.push('拍一拍');
    if (Array.isArray(wcTr.speakerIds) && wcTr.speakerIds.length) wcTriggers.push(`指定成员(${wcTr.speakerIds.length}:${wcTr.speakerIds.join(',')})`);
    if (wcTr.anyMessage) wcTriggers.push('任意消息');
    if (Number(wcTr.probability) > 0) wcTriggers.push(`概率${wcTr.probability}`);
    const wakeLine = `【当前唤醒】${wcMode}，${wcTime}${wcTriggers.length ? `；触发：${wcTriggers.join('/')}` : ''}\n\n`;
    // 操作者预写的「初始提示词」（圈子主题/群内氛围等）：**只在首次唤醒**注入。
    // 放在最前面几段（角色/令牌之后）而不是末尾，是为了让它在长 prompt 里足够显眼；
    // 后续唤醒不再带它 —— 那时它已经在这条 DSH 会话的上下文里了。
    const initialPromptText = reason === 'bootstrap' ? formatInitialPromptV2(key) : '';
    const initialPromptLine = initialPromptText ? `${initialPromptText}\n\n` : '';
    // 人格卡正文由 personaWakeBlockV2 在最前统一注入（2026-11-01 改：以前只给指针，
    // 模型基本不调 qq_get_prompt，等于不知道自己是谁）。
    // 砍链一刀（2026-12-01，用户 m05737）：常驻的 biliBrief（每轮注入 B站 简报）随
    // QQ⇄B站 通道删除。B站 身份不再靠每轮复读：问起「B站那个号」时由 biliRecall 检索
    // 召回补上，兜底是自我锚点里的 biliName/biliMid（见上方 biliMemory.selfInfo 分支，
    // 同受 qq.biliBridge.memory.enabled 闸，该键语义已收窄为「检索召回 + 数据源刷新」）。
    const biliRecall = lastMsg && cfg.biliBridge?.enabled && cfg.biliBridge?.memory?.enabled !== false
      ? biliMemory.recallBlock(String(lastMsg.text || lastMsg.plain || ''))
      : '';
    const biliLine = biliRecall ? `${biliRecall}\n` : '';
    // 记忆方式二选一：narrative 注入预渲染记忆卡；vector 注入按当前消息检索到的旧事。
    // 两套存储都在后台继续写，这里只决定读哪一份（2026-11-02 用户要求）。
    // 叙事侧必须带 key：dev 的按会话记忆隔离靠 memoryCardPromptBlock(key)。
    // [localpatch:memory-route] 检索路由：按当前触发唤醒的消息类型决定要不要注入长期记忆。
    // suppressMemory=true 时跳过记忆卡/向量召回（省 token + 防旧记忆污染），只保留即时记忆/人物卡/角色卡。
    // 注：vectorBlock 由调用方在唤醒前已算好（embedding 已花），这里只省「注入 token」；把路由决策
    // 提前到 embedding 之前、连调用都省掉，是后续优化点，暂不做。
    const lastMsgRouteText = lastMsg ? String(lastMsg.text || lastMsg.plain || lastMsg.tail || '') : '';
    const routeOut = routeDecision(lastMsgRouteText, { enabled: readUnifiedMemorySettings().memoryCard?.memoryRoute?.enabled === true });
    const routeGuardLine = routeOut.guardLine ? `【记忆路由】${routeOut.guardLine}\n\n` : '';
    // [localpatch:affect] 每轮判一次眼前这句话的情绪，决定用什么语气接（纯规则，不调模型、不加延迟）。
    // 判不出来（neutral）就整段不加；关掉：memoryCard.affect.enabled = false。
    const affectOn = readUnifiedMemorySettings().memoryCard?.affect?.enabled !== false;
    const affectVerdict = affectOn ? judgeTurnTone(lastMsgRouteText) : { tone: 'neutral', score: 0, neutral: true };
    const affectLine = affectOn ? affectPromptLine(affectVerdict, decayMood(readMoodState(), Date.now())) : '';
    // [localpatch:core-wiring] CORE 决策脑：默认关；开时每轮注入只读倾向引导块。
    //   [localpatch:core-semantic-recall] 第五参是调用方（投递侧）预先 await 出来的语义相关度表；
    //   本函数是同步的，向量调用不能在这里做——没传就退回纯字面匹配。
    const coreLine = corePromptLine(key, lastMsgRouteText, st, semanticScores, coreSender);
    // [localpatch:core-observable] 以前只有 core-shadow 的 fire 行能证明「算了」，
    //   但「块到底进没进 prompt」只能靠读代码猜。这里落节流日志，verify/人工都能判。
    try {
      const cNow = Date.now();
      if (cNow - coreLineLoggedAt > 10 * 60 * 1000) {
        coreLineLoggedAt = cNow;
        log(`[core] 决策块 chars=${String(coreLine ?? '').length}${coreLine ? '' : '（本轮未注入）'} key=${key}`);
      }
    } catch {}
    // [localpatch:bridge-cognition-line] 默认 shadow：算了写观测、不进提示词。enabled 才注入。
    // 第 4 参：core 块这轮是否有内容（有 → 融合行在，认知块不再重复念结论）。
    const cognitionLine = cognitionPromptLine(key, lastMsgRouteText, coreSender, Boolean(coreLine));
    // [localpatch:memory-hybrid] hybrid = 卡（截到 1500 字）+ 向量召回
    const __memMode = memoryMode();
    const __cardFull = __memMode === 'vector' ? '' : memoryCardPromptBlock(key);
    const __cardCapped = __memMode === 'hybrid' ? (__cardFull ? __cardFull.slice(0, 1500) : '') : __cardFull;
    const memoryCardText = routeOut.suppressMemory
      ? ''
      : [__cardCapped, __memMode === 'vector' || __memMode === 'hybrid' ? String(vectorBlock || '').trim() : ''].filter(Boolean).join('\n\n');
    const memoryCardLine = memoryCardText ? `${memoryCardText}\n\n` : '';
    // [localpatch:recall-rerank] 顺着眼前这句话再翻一层旧事（路由说不用翻就跳过）。
    const recallOut = routeOut.suppressMemory ? { block: '', stats: null } : recallRerankBlockV2(key, lastMsgRouteText, __cardCapped);
    const recallLine = recallOut.block ? `${recallOut.block}\n\n` : '';
    const liveLine = liveMemoryBlockV2(key, st);
    // [localpatch:person-card] 次序讲究：先说「眼前这个人是谁」，再说「我们之间发生过什么」，
    // 最后才是「我这会儿的状态」。人物卡放在记忆卡之前，模型读到的第一件事就不会错人。
    // [localpatch:person-card-identity-only] 去重①：认知块这轮是否已经说了「关系：档位 · 份数 · 提示语」。
    // 判据只认认知块自己那一栏的前缀——它是唯一拼装处（core relationSlotOf 的 line 跟在后面），
    // 没有它（默认 shadow / 认知块关着）就让人物卡照旧念档位，保证「档位一定有人说一次」，
    // 而不是两头都省掉。
  // [localpatch:review-cue 2026-12-19 用户纠正] 会话整理不再在睡前/唤醒里挑候选条目：
  //   每次会话收尾都把这一段完整对话摆出来（reviewCueLine，见上方），唤醒时不再有
  //   【今天还可以留的】。原 reviewPromptBlock 与采样已删。
  const relationInCognition = /(?:^|。|\n)关系：/.test(String(cognitionLine || ''));
    const personLine = personCardBlockV2(key, st, { relationInjected: relationInCognition });
    const conversationLine = conversationIdentityLineV2(key);
    const voiceLine = voiceStatusLine();
    // [localpatch:diary-share] 私密那本只在主人私聊里追加。
    // [localpatch:notes-qq] 2026-12-10 修正：公开日记摘要（最近两天）与整理稿锚点改由 `renderNotes`
    //   统一渲染，桥接在**这里**也注入一份——因为 QQ 的提示词是桥接自己拼的（本函数），
    //   DSH 的 systemPrompt 段（plugins/coreecho-plus/host/notes.js）只对 DSH 原生会话生效，
    //   原先「收编给全局段」等于 QQ 侧整段消失（用户 m02171 贴的实机提示词里没有【最近两天的日记】）。
    //   两处的额度/开关都来自 notes.js 的 NOTES_SCENE_RULES，不会再各写一套。
    const isOwnerPrivate = /^private:/.test(key) && key === `private:${cfg.ownerQQ ?? ''}`;
    const notesScene = /^group:/.test(key) ? 'qq-group' : (isOwnerPrivate ? 'qq-owner' : 'qq-private');
    // [localpatch:person-key] 认人钥匙：private:<qq> 直接取 qq；群聊没有单一对象 → null（照旧按 W）。
    const notesPersonFor = (scene, k) => (/^private:(\d+)/.test(String(k))
      ? { senderId: String(k).match(/^private:(\d+)/)?.[1] ?? '', conversationKey: String(k) }
      : null);
    // [localpatch:notes-qq] 目录：优先「当前角色」的 memory（生产环境就是这条）；
    //   桥接在测试/子进程里没有当前角色时，activeMemoryPaths() 会退回 legacy
    //   `<DSH_HOME>/coreecho/memory`，于是日记/锚点两个文件都找不到、整段静默消失
    //   （2026-12-10 实测：golden 六场景那段计数恒 0，看着绿其实从没渲染过）。
    //   退回 CHARACTER_ROOT_FOR_DIGEST 的角色根（它按 USERPROFILE 解析，夹具能伪造）。
    const notesMemoryDir = () => {
      try {
        const cur = readCurrentCharacter();
        if (cur?.id) return characterPaths(cur.id).memoryDir;
      } catch { /* 没有角色不算错 */ }
      try { return path.join(CHARACTER_ROOT_FOR_DIGEST(), 'memory'); } catch { return ''; }
    };
    let notesLine = '';
    try {
      const notesBlock = renderNotes({
        memoryDir: notesMemoryDir(),
        reviewConfig: (cfg.review && typeof cfg.review === 'object') ? cfg.review : {},
        scene: notesScene,
        now: Date.now(),
        log: notesWarnOnce,
        // [localpatch:person-key] 认人钥匙：从会话 key 解出当前对象与主人 QQ。
        //   private:10001 → person.senderId=10001；群聊传当前说话人（可为 null → 只按 W）。
        person: notesPersonFor(notesScene, key),
        ownerId: String(cfg.ownerQQ ?? ''),
        // [localpatch:day-digest] 写日记的参照：今天的私聊/群聊摘要要读 state/social-v2.json。
        stateDir: STATE_DIR,
      });
      if (notesBlock) notesLine = `\n\n${notesBlock}\n`;
    } catch (e) { notesWarnOnce(`[notes] 全局段拼装失败：${e?.message ?? e}`); }
    // [localpatch:notes-dump] 钩子原文落盘。体积行只记 notesLine.length，
    //   而 log() 单行上限 1000 且会抹掉换行，整段钩子塞不进 bridge.log。
    //   这里按 intentions.jsonl 的写法一行一条写进 state/wake-notes.jsonl，超 1MB 滚成 .1。
    //   reason=debug 是 /api/debug/prompt 现造的，不是她收到的那份，不记。
    if (notesLine && reason !== 'debug') {
      try {
        const file = path.join(STATE_DIR, 'wake-notes.jsonl');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        try {
          if (fs.statSync(file).size > 1024 * 1024) {
            try { fs.rmSync(`${file}.1`, { force: true }); } catch {}
            fs.renameSync(file, `${file}.1`);
          }
        } catch {}
        const row = { at: new Date().toISOString(), key, reason, chars: notesLine.length, text: notesLine };
        fs.appendFileSync(file, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 });
      } catch (error) {
        try { log(`[notes] 钩子落盘失败（已忽略）：${error?.message ?? error}`); } catch {}
      }
    }
    const diaryLine = isOwnerPrivate ? diaryPrivateLine() : '';
    // [localpatch:stage-batch-resink] 【有 N 件事在变模糊】攒批才摆（见 stage-pending.js），不常驻。
    // [localpatch:stage-owner-only] 只在主人私聊里摆、只在那里记账。群聊的唤醒不碰这份账。
    const pendingLine = stagePendingPromptLine(stagePending, key, cfg.ownerQQ);
    // [localpatch:review-cue][localpatch:diary-cue] 两个「该说一句」的提示（都是单向、一次性）：
    //   收尾后问「还剩点什么」，跨天后问「昨天那篇还空着」——都只在她自己的提示词里，
    //   不主动发消息，也不改她的收尾/唤醒判断。
    const reviewCueLine = reviewCuePromptLine(st, { consume: reason !== 'debug' });
    const diaryCueLine = diaryRolloverCueLine(st, { consume: reason !== 'debug' });
    const digestLine = digestPromptLine();
    if (reason !== 'debug') {
      const header = /^\s*【(昨天|日摘要)(?: · (\d{4}-\d{2}-\d{2}))?】/.exec(digestLine);
      log(`[digest] wake label=${header?.[1] ?? 'none'} period=${header?.[2] ?? '-'}`);
    }
    const base = roleLine + identityLine + conversationLine + provenanceLine + adminLine + biliLine + liveLine + personLine + routeGuardLine + memoryCardLine + recallLine + voiceLine + tokenLine + initialPromptLine + antiAiLine + proactiveLine + closureLine + stickerLine + stickerMatchLine + replyLine + statusLine + wakeLine + memoryLine + participationLine + fishGuardLine + preSleepLine + "\n\n【说不准就翻原文】细节记不清的时候，用 memory_find 按原话里的字 / 日期 / 谁说的翻**一次**就够；翻不到就直接说记不清——别反复搜，也别凭印象编。\n" + roomPromptLine() + moodPromptLine() + affectLine + coreLine + cognitionLine + digestLine + notesLine + diaryLine + leafPromptLine() + worldPromptLine() + pendingLine + reviewCueLine + diaryCueLine; // [localpatch:self-world-prompt][localpatch:stage-self-decide][localpatch:diary-share][localpatch:core-wiring][localpatch:bridge-cognition-line][localpatch:review-wake][localpatch:review-cue][localpatch:diary-cue]
    lastWakePromptMeta = {
      role: roleLine.length,
      identity: identityLine.length,
      conversation: conversationLine.length,
      provenance: provenanceLine.length,
      admin: adminLine.length,
      bili: biliLine.length,
      diary: diaryLine.length,
      notes: notesLine.length,
      pending: pendingLine.length,
      reviewCue: reviewCueLine.length,
      diaryCue: diaryCueLine.length,
      memory: memoryCardLine.length,
      recall: recallLine.length,
      recallPicks: recallOut.stats?.picks ?? 0,
      recallSteps: recallOut.stats?.steps ?? 0,
      recallCandidates: recallOut.stats?.candidates ?? 0,
      recallReactivation: recallOut.stats?.reactivation ?? null,
      live: liveLine.length,
      person: personLine.length,
      personCard: lastPersonCardStats,
      route: routeOut.layer,
      routeSuppress: routeOut.suppressMemory ? 1 : 0,
      routeGuard: routeGuardLine.length,
      affect: affectVerdict.tone,
      affectScore: affectVerdict.score,
      affectChars: affectLine.length,
      coreChars: coreLine.length,
      cognitionChars: cognitionLine.length,
      voice: voiceLine.length,
      token: tokenLine.length,
      initialPrompt: initialPromptLine.length,
      antiAi: antiAiLine.length,
      proactive: proactiveLine.length,
      closure: closureLine.length,
      sticker: stickerLine.length,
      stickerMatch: stickerMatchLine.length,
      reply: replyLine.length,
      status: statusLine.length,
      wake: wakeLine.length,
      memoryStatus: memoryLine.length,
      participation: participationLine.length,
      fishGuard: fishGuardLine.length,
      preSleep: preSleepLine.length,
      base: base.length,
    };
    // [localpatch:prompt-volume] T1：每轮一次体积行，默认静默、只在超阈值时打。
    const volume = wakeVolumeLineV2(lastWakePromptMeta, cfg.promptBudget, ++promptTurnNo);
    if (volume.log) log(volume.line);
    // 打过点才记「今天已经有了」；没打（比如 digest 为空）就保持空，下一轮再试。
    if (volume.log) promptDayKey = localDayKey();
    // [localpatch:cognition-observable] 认知块「出没出」得能看见：10 分钟一行，为空也记。
    // 之前只在 lastWakePromptMeta 里留了 cognitionChars，但不落日志 →
    // 「cognition 开了却没出块」只能靠猜（prompt 文件是记忆卡渲染，不是唤醒提示词）。
    {
      const cNow = Date.now();
      if (cNow - cognitionLoggedAt > 10 * 60 * 1000) {
        cognitionLoggedAt = cNow;
        try { log(`[cognition] 认知块 chars=${cognitionLine.length}${cognitionLine ? '' : '（本轮未出块）'} key=${key} reason=${reason}`); } catch {}
      }
    }
    if (reason === 'bootstrap') {
      return `${base}【引导唤醒】你已接入 QQ 会话 ${key}。\n当前是二代仿真模式：你的文本输出不会自动发送到 QQ，所有发言必须通过工具完成。\n请先调用 qq_get_prompt 查看角色、推荐值、可用工具和状态；有待回应的消息先按首回复节奏处理，最后才用 qq_set_wake_config 设置你希望如何被唤醒。`;
    }
    if (reason === 'timeout') {
      return `${base}【唤醒】${key}\n原因：你设置的有限潜水时间已到；在你规定的时间内没有任何一项条件被触发，只是因为时间到了所以你被唤醒。\n你可以查看消息，或继续设置新的唤醒条件。`;
    }
    if (reason === 'replyCheck') {
      return `${base}【回复检查】${key}\n原因：你刚刚发送过消息，现在回来检查是否有人回复。\n先看有没有人回。如果没人回，这段对话可能已经自然结束：不用硬补一句，也不用为了收尾去等 5 分钟沉睡前观察——直接判断，还有想说的就回，没有就 qq_close_conversation 自然收尾（不是潜水，唤醒配置不变）。如果有人回你，先看【对话收尾判断】再决定接不接；需要确认对方是否说完，用 qq_wait_for_messages(purpose="reply")。`;
    }
    if (reason === 'proactiveCheck') {
      return `${base}【主动机会】${key}\n原因：群里已经安静了一段时间，这是一次你可以主动冒泡的机会。\n优先主动开个话题、追问上次没聊完的事、分享一个刚想到的想法；如果一时想不到，可以用 mcp__web-search-safe__web_search 搜一下当前热点/时事/网络热梗，再结合记忆里的群友兴趣挑一个自然角度。只要内容自然，就大胆开口；如果实在没话想说，再安静收尾（qq_mark_read 或 qq_set_wake_config）。`;
    }
    if (reason === 'history') {
      return `${base}【上线补历史】${key}\n原因：你刚上线，桥接用 QQ 历史记录把离线期间错过的消息补进了未读（消息带 history=true；若本次快照没内联，可调用 qq_get_context_snapshot(include=["unread"]) 查看）。\n先快速扫一遍补上下文；这些是已经发生的旧消息，除非仍然相关，不要逐条回复或引用，也不要当成刚刚发生。看完可以用 qq_mark_read 或 qq_set_wake_config 安静收尾。`;
    }
    if (reason === 'backlog') {
      return `${base}【启动补唤醒】${key}
原因：桥接重启后，这个会话还积压着重启前的未读消息（之前没人唤醒它们）。
先调用 qq_get_context_snapshot(include=["unread"]) 看一遍，判断是否还需要回应；如果只是旧话题，用 qq_mark_read 清掉即可，不用逐条回应。`;
    }
    if (reason === 'poke') {
      return `${base}【唤醒】${key}\n原因：有人拍了一拍（可能拍了你，也可能拍了别人）。\n先看未读/最近消息里的 [拍一拍] 事件：如果是拍你，可以自然回应一句，也可以用 qq_send_poke 回一个拍一拍；如果是拍别人，觉得有趣也可以接梗。除了回应，偶尔也可以主动戳一下正在聊的人/熟人，像真人手贱/提醒/逗一下，但别频繁。不想接就安静收尾（qq_mark_read 或 qq_set_wake_config）。`;
    }
    return `${base}【唤醒】${key}\n原因：${reason}\n【行动前】先判断：群里在聊什么？热闹还是冷清？有没有人直接找你？对方说完了吗？你有没有真正想说的？\n如果群聊正热但没人叫你，可以插一句有趣的/相关的，插不上再看情况潜水；不要一上来就划走。\n【引用：只在必要时用】只有你这条消息指向的人或消息并非最新一条别人的消息，或者你连续的几句话中不同消息指代的是不同的消息或人时，才用 qq_reply 或 qq_send_message 的 replyToMessageId 指向具体那条；其他情况不要引用，别让对方猜。\n你可以调用工具查看未读消息、人设、状态，自行决定是否发言；决定潜水前必须按上面的【沉睡前强制等待】先等够观察窗口。开口前先看【对话收尾判断】：判断这段已自然结束时，不用再补一句，直接 qq_close_conversation 收尾。`;
  }

  function buildWakeReminderPromptV2(key) {
    const roleLine = personaWakeBlockV2(key);
    const identityLine = selfIdentityTextV2();
    const st = getSocialV2State(key);
    const tokenLine = `【会话令牌】${st.agentToken}（调用二代状态工具时请在参数中带上此令牌）\n\n`;
    const reminderRest = preSleepRestV2(st);
    const preSleepMs = Math.max(0, Number(reminderRest.observeMs) || 0);
    const preSleepHint = reminderRest.canRest
      ? '这时不必再等观察窗（对方已收尾或你连着被拒，系统会放行），收尾即可。'
      : `注意：设置潜水前先用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成沉睡前观察；等待期间有人说话时查看 newMessages，判断不需要你参与即可收尾。`;
    return `${roleLine}${identityLine}${conversationIdentityLineV2(key)}${tokenLine}【提醒】你还没有完成回合收尾。请调用 qq_set_wake_config 设置下一次唤醒条件（例如继续潜水多久、@/名字/关键词/提问/概率/指定成员等），或者调用 qq_mark_read 表示你看过且决定不接。这是为了防止你忘记收尾后进入“永眠”。${preSleepHint}`;
  }

  /**
   * 只执行「已经排队等着的」那次滚动，不做新的滚动判定。
   *
   * 为什么需要它：buildWakeReminderPromptV2 和早安提示都会把 agentToken 直接写进提示词，
   * 而它们是在 deliverPrompt **之前**拼好的；deliverPrompt 开头的 maybeRollSessionV2 会把待决
   * 滚动执行掉（retireSession 换掉 agentToken），于是刚拼好的提示词里的令牌当场作废，
   * 模型拿着它调工具全部 403「会话令牌过期」。这两条路径必须在拼提示词之前先把待决滚动做掉。
   *
   * 不直接调 maybeRollSessionV2：它在「这轮不需要滚动」时会走 sessionTurns += 1（唤醒计数），
   * 提前调一次等于同一轮唤醒数两遍，滚动节奏会提前一半。
   * （真机 2026-11-28：收尾提醒投递时正好执行了待决滚动，那一轮三次工具调用全 403。）
   */
  function rollPendingSessionV2(key) {
    const st = getSocialV2State(key);
    if (st && st.rolloverPending === true) maybeRollSessionV2(key);
  }

  /**
   * 会话滚动：当前会话累计用量到阈值就换一条新的。
   *
   * 为什么在"唤醒之前"调用：换会话的价值在于**别再把旧历史发一遍**。如果等回合结束再换，
   * 这一轮的钱已经花完了。所以判断点必须在 buildWakePromptV2 / deliverPrompt 之前。
   *
   * 交接：记忆卡每轮都注入，所以"她记得什么"不会丢；丢的是对话流，只需要补一句"刚才聊到哪"。
   * 交接块由 buildHandoffBlock 规则拼出（不额外花模型调用），下一条唤醒注入一次即清空。
   */
  function maybeRollSessionV2(key, { forceRoll = false } = {}) {
    const sessionId = state.sessions[key];
    if (!sessionId) return null;
    const st = getSocialV2State(key);
    if (!st || st.rolling) return null;
    // 机器模式：每条唤醒一条干净会话（AstrBot 那套「答完就散」），不累积历史。
    const baseRollCfg = normalizeRolloverConfig(cfg.socialV2?.context ?? {});
    const rollCfg = engineMode() === 'machine'
      ? { ...baseRollCfg, enabled: true, tokens: 0, turns: 1, minTurnsBeforeRoll: 0, summary: true }
      : baseRollCfg;
    if (rollCfg.enabled === false && st.rolloverPending !== true) return null;
    // 2026-11-07：滚动看「当前这一轮上下文」，不再看累计账单。
    // 旧口径 sessionTotal 会把每轮重发的历史都累加，正常长会话 2 轮就能到几百万，
    // 80k 阈值于是变成「每次唤醒都换」。
    const contextTokens = Math.max(0, Number(tokenLedger.sessionContextTokens?.(sessionId)) || 0);
    const totalTokens = Math.max(0, tokenLedger.sessionTotal(sessionId) - (Number(st.sessionBaseTokens) || 0));
    const wakes = (Number(st.sessionTurns) || 0) + 1;
    const shouldRoll = st.rolloverPending === true || shouldRollSession({ contextTokens, turns: wakes, config: rollCfg });
    if (!shouldRoll) {
      st.sessionTurns = wakes;
      st.sessionTokens = totalTokens;
      saveSocialV2State();
      return null;
    }
    // P0（2026-11-06 真机）：不能在「这一轮正要投递」时 retireSession。
    // retireSession 会轮换 agentToken，而这一轮模型已拿到的提示词/工具参数里可能还是旧 token；
    // 结果是滚动恰好发生在会话最贵的一轮，回复直接 403 丢失。
    // 先记 pending，让当前轮照常跑完；下一次投递开始前再换（提示词此时才构建，token 一定是最新的）。
    if (st.rolloverPending !== true && forceRoll !== true) {
      st.sessionTurns = wakes;
      st.sessionTokens = totalTokens;
      st.rolloverPending = true;
      saveSocialV2State();
      log(`[rollover] ${key} 上下文 ${contextTokens} / 累计 ${totalTokens} token / ${wakes} 次唤醒，下一轮投递开始前换会话（本轮不轮换，避免 token 失效）`);
      return { deferred: true, contextTokens, totalTokens, wakes };
    }
    // 防重入：retireSession 会同步清状态，但同一 tick 里可能有并发唤醒。
    st.rolling = true;
    try {
      const closureSummary = String(st.closure?.summary ?? '').trim();
      const block = rollCfg.summary
        ? buildHandoffBlock({
          key,
          recent: Array.isArray(st.recentMessages) ? st.recentMessages : [],
          closure: closureSummary,
          config: rollCfg,
        })
        : '';
      st.handoffPending = handoffIsUseful(block) ? block : '';
      st.sessionTurns = 0;
      st.sessionTokens = 0;
      st.sessionBaseTokens = 0;
      st.rolloverPending = false;
      saveSocialV2State();
      retireSession(key);
      log(`[rollover] ${key} 上下文 ${contextTokens} / 累计 ${totalTokens} token / ${wakes} 次唤醒，换新会话${st.handoffPending ? '（带交接）' : ''}`);
      return { contextTokens, totalTokens, wakes, handoff: Boolean(st.handoffPending) };
    } finally {
      st.rolling = false;
    }
  }

  /** 取出并清空待注入的交接块（只在换会话后的第一条唤醒注入一次）。 */
  function consumeHandoffV2(key) {
    const st = getSocialV2State(key);
    const block = String(st?.handoffPending ?? '').trim();
    if (!block) return '';
    st.handoffPending = '';
    saveSocialV2State();
    return block;
  }

  /**
   * [localpatch:attend-gate] 「值不值得醒」影子的唯一计算点。
   *
   * 放在闸门之前调用：闸门拦掉的唤醒也会留下一条 actual.blocked=true 的样本，
   * 于是「建议醒但没醒」和「建议醒且醒了」在同一个文件里可以直接对比。
   * 只算分、不拦截、不读真实额度以外的外部状态；enabled=false 时返回 null。
   * shadow=false 时**照样算**（enforce 需要这份分数），只是不再落盘——落盘开关在 recordAttend 里。
   */
  function computeAttendShadowRecord(key, reason, st) {
    // [localpatch:wake-rhythm] 节律配置在核心层：`core.wakeRhythm`（旧 `socialV2.attendGate` 兼容读）。
    const gateCfg = wakeRhythmConfig();
    if (gateCfg.enabled === false) return null;
    // 额度因子：dayCount 取本会话近 24h 的真实唤醒次数。旧版这里写死 0/0，
    // attend-gate 的 quota 恒等于 1（maxDay > 0 才算剩余额度），0.15 的权重变成常数抬升——
    // act 占比因此从 55.8% 抬到 74.5%，阈值校准会被这项带偏。
    // maxDay 由 socialV2.attendGate.maxWakesPerDay 给出；没配就是「没有额度策略」，quota 不参与打分。
    const wakeTimes = Array.isArray(st.wakeTimes) ? st.wakeTimes : [];
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const dayCount = wakeTimes.filter((t) => Number(t) >= dayAgo).length;
    const maxDay = Math.max(0, Number(gateCfg.maxWakesPerDay) || 0);
    const lastWakeAt = wakeTimes.length ? Number(wakeTimes[wakeTimes.length - 1]) : 0;
    const minutesSinceLastWake = lastWakeAt ? (Date.now() - lastWakeAt) / 60000 : 999;
    const lastUnread = Array.isArray(st.unread) && st.unread.length ? st.unread[st.unread.length - 1] : null;
    const lastText = String(lastUnread?.text ?? '');
    const noteworthy = lastText
      ? looksNoteworthyMessage(lastText, { names: [selfNickname, readRoleState().role] })
      : false;
    // directWake 在这里重算一份（与主流程同式），让被闸门拦掉的样本也有正确的 direct 因子。
    const bypass = st.fishGuardBypass && Number(st.fishGuardBypass.until) > Date.now()
      && Date.now() - Number(st.fishGuardBypass.at || 0) < 10 * 60 * 1000
      && (st.fishGuardBypass.direct || st.fishGuardBypass.owner);
    const profile = groupProfile(key, st);
    const directWake = profile.large
      ? (isHardDirectWakeReason(reason) || hasStrictDirectUnread(st.unread, { selfNickname }))
      : (isSmallGroupDirectWake(reason) || fishGuardDirectUnread(st) || fishGuardOwnerUnread(st) || Boolean(bypass));
    const score = computeAttendScore({
      direct: directWake,
      noteworthy,
      owner: Boolean(fishGuardOwnerUnread(st)),
      dayCount,
      maxDay,
      minutesSinceLastWake,
      waitStreak: Number(st.lastWaitStreak) || 0,
      reason,
    }, gateCfg);
    return {
      at: new Date().toISOString(),
      key,
      reason,
      p: score.p,
      verdict: score.verdict,
      factors: score.factors,
      inputs: score.inputs,
    };
  }

  /**
   * [localpatch:wake-decision] 「醒/睡」的 LLM 影子决策，与规则 attend-gate 并跑。
   * config.socialV2.wakeDecision.enabled 才跑；fire-and-forget，只记日志、不改变现有唤醒行为。
   * 本地 27B / 云模型经 buildLocalComplete 注入；观察一阵后再决定要不要替掉规则门控。
   */
  function recordWakeDecisionShadow(key, reason, st) {
    const wc = cfg.socialV2?.wakeDecision ?? {};
    if (wc.enabled !== true) return;
    const endpoint = String(wc.endpoint ?? '').trim() || 'http://127.0.0.1:11434/v1/chat/completions';
    const model = String(wc.model ?? '').trim();
    if (!model) return;
    const lastUnread = Array.isArray(st.unread) && st.unread.length ? st.unread[st.unread.length - 1] : null;
    const lastText = String(lastUnread?.text ?? '');
    if (!lastText) return;
    const complete = buildLocalComplete({ endpoint, model });
    decideWake({ message: lastText, key, complete, config: { enabled: true, shadow: wc.shadow !== false } })
      .then((d) => log(`[wake-decision] ${key}（${reason}）LLM：${d.wake === true ? '醒' : d.wake === false ? '不醒' : '无法判断'}（${String(d.answer ?? '').slice(0, 40)}）`))
      .catch((e) => log('[wake-decision] 影子异常：', e?.message ?? e));
  }

  async function sendWakePromptV2(key, reason) {
    if (cfg.socialV2?.enabled === false) return;
    if (currentMode !== 'reserved2' || socialV2.paused) return;
    const stForGuard = getSocialV2State(key);
    const st = stForGuard;
    // [localpatch:review-round] 整理轮进行中：不跑普通 QQ 唤醒/自动转发；静默到点的
    // memory-idle 走自己的整理轮，不调用 maybeRollSessionV2 / ensureSession。
    if (isReviewRoundActiveV2(st)) {
      log(`[review-round] 整理轮进行中，跳过普通唤醒 ${key}（${reason}）`);
      return;
    }
    if (String(reason) === 'memory-idle' && isMemoryChoicePendingV2(st) && isReviewCuePendingV2(st)) {
      const started = await startReviewRoundV2(key, 'memory-idle');
      if (started?.ok) return;
      log(`[review-round] ${key} 静默整理轮未启动（${started?.reason || 'unknown'}${started?.error ? `：${started.error}` : ''}），60 秒后重试`);
      scheduleReviewRoundRetryV2(key);
      return;
    }
    const autoWake = ['proactiveCheck', 'timeout', 'replyCheck', 'history', 'bootstrap'].includes(String(reason));
    // [localpatch:attend-gate] 影子先算一次，后面每个闸门在 return 前补一条「建议醒但被拦」的反事实样本。
    // 旧版把记录点排在所有闸门之后、actual 还写死 blocked:false，于是永远看不到被拦的样本（11-27 之后归零）。
    let attend = null;
    try {
      attend = computeAttendShadowRecord(key, reason, st);
    } catch (error) {
      log('[attend-gate] 影子记录异常：', error?.message ?? error);
    }
    // [localpatch:wake-decision] LLM 醒/睡影子：与规则 attend 并跑，只记日志不改变行为。
    try {
      recordWakeDecisionShadow(key, reason, st);
    } catch (error) {
      log('[wake-decision] 影子异常：', error?.message ?? error);
    }
    const recordAttend = (blocked, blockReason) => {
      if (!attend) return;
      // shadow=false：关掉落盘（行为与原「shadow=false 不记录」一致），但 enforce 仍可用这份分数。
      if (wakeRhythmConfig().shadow === false) return;
      try {
        appendAttendShadow({
          ...attend,
          at: new Date().toISOString(),
          actual: { blocked: blocked === true, blockReason: String(blockReason || '') },
        });
      } catch (error) {
        log('[attend-gate] 影子记录异常：', error?.message ?? error);
      }
    };
    // [localpatch:attend-gate] 真门（2026-12-05 / 契约 §12）：低价值定时唤醒不再进 agent。
    // 与 shadow 独立：shadow 管记不记，enforce 管拦不拦；被拦的样本照样落一条 blockReason='attend-…'，
    // 于是「新门拦了多少、拦得对不对」和影子数据同一个口径。
    // 配额是「放出上限」：放行的低价值唤醒记进 st.attendReleaseTimes，数满之后继续拦。
    if (attend) {
      const gateCfg = wakeRhythmConfig();
      const rawGate = cfg.socialV2?.attendGate ?? {};
      if (!attendDeprecationWarned && (rawGate.enforceMaxPerHour !== undefined || rawGate.enforceMaxPerDay !== undefined)) {
        attendDeprecationWarned = true;
        log('[attend] enforceMaxPerHour / enforceMaxPerDay 已废弃：配额按「放出上限」计数，请改用 enforceMaxAllowPerHour / enforceMaxAllowPerDay');
      }
      if (!wakeRhythmDeprecationWarned && rawGate.enforce !== undefined) {
        wakeRhythmDeprecationWarned = true;
        log('[wake-rhythm] 配置已迁到 core.wakeRhythm：socialV2.attendGate 仍兼容读一版，但新面板写的是 core.wakeRhythm，请把旧键一起挪过去');
      }
      if (gateCfg.enforce) {
        const wakeTimes = Array.isArray(st.wakeTimes) ? st.wakeTimes.map(Number).filter((t) => Number.isFinite(t)) : [];
        const history = Array.isArray(st.attendEnforceTimes) ? st.attendEnforceTimes : [];
        const allowHistory = Array.isArray(st.attendReleaseTimes) ? st.attendReleaseTimes : [];
        const now = Date.now();
        const decision = decideWakeRhythm({
          p: attend.p,
          verdict: attend.verdict,
          reason,
          inputs: attend.inputs,
          config: gateCfg,
          now,
          lastWakeAt: wakeTimes.length ? Math.max(...wakeTimes) : 0,
          history,
          allowHistory,
        });
        if (decision.block) {
          st.attendEnforceTimes = [...history, now].slice(-200);
          try { saveSocialV2State(); } catch (error) { log('[wake-rhythm] 保存拦截计数失败：', error?.message ?? error); }
          recordAttend(true, `attend-${decision.why}`);
          log(`[wake-rhythm] 跳过唤醒 ${key}（${reason}）：${decision.why}，p=${attend.p}（enforce 已接管）`);
          return;
        }
        if (decision.release) {
          st.attendReleaseTimes = [...allowHistory, now].slice(-500);
          try { saveSocialV2State(); } catch (error) { log('[wake-rhythm] 保存放行计数失败：', error?.message ?? error); }
        }
      }
    }
    // [localpatch:wake-decision] 真正接：shadow=false 时 LLM 决策作否决闸（不醒就拦，醒仍走规则）。
    // 决策异常时放行给规则（fail-closed 只在这层，异常不吞掉正常唤醒）。
    if (cfg.socialV2?.wakeDecision?.enabled === true && cfg.socialV2.wakeDecision.shadow === false) {
      const wc = cfg.socialV2.wakeDecision;
      const endpoint = String(wc.endpoint ?? '').trim() || 'http://127.0.0.1:11434/v1/chat/completions';
      const model = String(wc.model ?? '').trim();
      const lastUnread = Array.isArray(st.unread) && st.unread.length ? st.unread[st.unread.length - 1] : null;
      const lastText = String(lastUnread?.text ?? '');
      if (model && lastText) {
        try {
          const d = await decideWake({ message: lastText, key, complete: buildLocalComplete({ endpoint, model }), config: { enabled: true, shadow: false } });
          if (d.wake === false) {
            recordAttend(true, 'llm-veto');
            return;
          }
        } catch (e) {
          log('[wake-decision] 决策异常，放行给规则：', e?.message ?? e);
        }
      }
    }
    const channel = qqSendChannelStatus();
    if (!channel.ok) {
      if (!stForGuard.channelGateLoggedAt || Date.now() - stForGuard.channelGateLoggedAt > 10 * 60 * 1000) {
        stForGuard.channelGateLoggedAt = Date.now();
        log(`[channel-gate] 跳过唤醒 ${key}（${reason}）：${channel.reason}；不创建 DSH 会话，避免空烧 token`);
      }
      recordAttend(true, 'channel');
      return;
    }
    if (autoWake) {
      if (Number(stForGuard.wakeSuspendedUntil) > Date.now()) {
        if (!stForGuard.channelGateLoggedAt || Date.now() - stForGuard.channelGateLoggedAt > 10 * 60 * 1000) {
          stForGuard.channelGateLoggedAt = Date.now();
          log(`[channel-gate] 跳过唤醒 ${key}（${reason}）：发送失败后暂停中，约 ${Math.ceil((stForGuard.wakeSuspendedUntil - Date.now()) / 60000)} 分钟后重试`);
        }
        recordAttend(true, 'suspended');
        return;
      }
    }
    if (!isSessionAllowedInCurrentMode(key)) {
      log(`[reserved2] 跳过唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      recordAttend(true, 'mode');
      return;
    }
    // 鱼群保护：定时器/主动机会在保护期内不唤醒；只有人类 @/名字/提问/拍一拍且已记录 bypass 才放行。
    const bypass = st.fishGuardBypass && Number(st.fishGuardBypass.until) > Date.now()
      && Date.now() - Number(st.fishGuardBypass.at || 0) < 10 * 60 * 1000
      && (st.fishGuardBypass.direct || st.fishGuardBypass.owner);
    const fishWake = evaluateConversationFishGuard(key, st, {
      directAddress: Boolean(bypass),
      isOwner: Boolean(st.fishGuardBypass?.owner && bypass),
    });
    if (fishWake.blocked) {
      log(`[鱼群保护] 跳过唤醒 ${key}（${reason}）：${fishGuardReasonText(fishWake) || '保护冷却中'}`);
      recordAttend(true, 'fish');
      return;
    }
    const groupProfileNow = groupProfile(key, st);
    const directWake = groupProfileNow.large
      ? (isHardDirectWakeReason(reason) || hasStrictDirectUnread(st.unread, { selfNickname }))
      : (isSmallGroupDirectWake(reason) || fishGuardDirectUnread(st) || fishGuardOwnerUnread(st) || Boolean(bypass));
    // [localpatch:attend-gate] 影子：四个闸门都过了，记一条「建议醒、也真的往里走」的样本。
    // 分数与闸门前的反事实样本同源（computeAttendShadowRecord），所以两批数据可以直接对比。
    recordAttend(false, '');
    // 防重入：如果该会话已经有一个 DSH turn 在进行中（AI 正在思考/调用工具），
    // 或已有排队/在途 prompt，则不再投递新的候选唤醒，避免“思维链进行中又塞入一个 question 唤醒”。
    if (isConversationBusyV2(key, st)) {
      if (!Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons = [];
      const seq = st.lastUnreadSeq || 0;
      if (!st.pendingWakeReasons.some((r) => r && r.reason === reason && r.seq === seq)) {
        st.pendingWakeReasons.push({ reason, seq });
        // 有界队列：最多保留 20 条，防止消息洪峰下无限增长。
        if (st.pendingWakeReasons.length > 20) st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
      }
      log(`[reserved2] 会话繁忙，暂存唤醒原因 ${key}（${reason}@seq${seq}，原因=${busyReasonV2(key, st)}）`);
      return;
    }
    // 唤醒频率硬限制：超限则**延后重试**，不能直接丢弃。直接 return 的后果：
    //   · timeout 唤醒时 setupSleepTimerV2 已经清空 sleepTimer，丢弃后这个会话会停在
    //     「infinite=false、sleepUntil 已过期、没有任何定时器」的静默态，除非重启或
    //     主动机会兜底（默认 30~90 分钟）才可能恢复；
    //   · @/提问被丢弃则要等下一条消息才可能再唤醒。
    // 重试仍然遵守限频（等到窗口腾出位置），只是把「这一枪」补回来。
    const now = Date.now();
    const maxPerMinute = Number(cfg.socialV2?.wake?.maxWakePerMinute) || 0;
    const maxPerHour = Number(cfg.socialV2?.wake?.maxWakePerHour) || 0;
    const recentMinute = (st.wakeTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.wakeTimes || []).filter((t) => now - t < 3600000).length;
    // 被直接 @ / 叫到 / 引用 / 拍一拍时，强制实时唤醒：越过 2 分钟间隔和旧的 1 分钟/12 小时限频。
    const directBypass = directWake;
    if (!directBypass && ((maxPerMinute > 0 && recentMinute >= maxPerMinute) || (maxPerHour > 0 && recentHour >= maxPerHour))) {
      let retryAfterMs = 0;
      if (maxPerMinute > 0 && recentMinute >= maxPerMinute) {
        const times = (st.wakeTimes || []).filter((t) => now - t < 60000).sort((a, b) => a - b);
        if (times.length) retryAfterMs = Math.max(retryAfterMs, 60000 - (now - times[0]) + 500);
      }
      if (maxPerHour > 0 && recentHour >= maxPerHour) {
        const times = (st.wakeTimes || []).filter((t) => now - t < 3600000).sort((a, b) => a - b);
        if (times.length) retryAfterMs = Math.max(retryAfterMs, 3600000 - (now - times[0]) + 500);
      }
      // 每次只等一小段（最长 60s）：小时级限频不会一次性睡满一小时而错过中途可用的窗口。
      const waitMs = Math.min(60000, Math.max(1000, Math.round(retryAfterMs) || 5000));
      if (!st.rateLimitRetryTimer) {
        st.rateLimitRetryTimer = setTimeout(() => {
          st.rateLimitRetryTimer = null;
          // 消息类原因在重试前再确认一次：等待窗口里消息可能已被别的回合处理掉，
          // 没必要为一条已经处理过的消息再唤醒一次（定时器类原因与未读无关，不检查）。
          if (!isTimerWakeReason(reason) && !(Array.isArray(st.unread) && st.unread.length > 0)) {
            log(`[reserved2] 限频重试前发现未读已清空，跳过 ${key}（${reason}）`);
            return;
          }
          void sendWakePromptV2(key, reason).catch((error) => log(`[reserved2] 限频重试唤醒异常 ${key}:`, error?.message ?? error));
        }, waitMs);
        st.rateLimitRetryTimer.unref?.();
      }
      log(`[reserved2] 唤醒频率超限，${Math.round(waitMs / 1000)}s 后重试 ${key}（${reason}）`);
      return;
    }
    // Only a real new wake resets observation; skipped/busy candidates must
    // preserve the current turn's progress through its required wait window.
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    cancelReplyCheckV2(key); // 本次唤醒已接管，清理仍在排队的回复检查
    const wakeTime = now;
    st.wakeTimes.push(wakeTime);
    if (st.wakeTimes.length > 200) st.wakeTimes = st.wakeTimes.slice(-200);
    // 无论提前唤醒还是超时唤醒，都清理有限潜水定时器与 sleepUntil，避免状态残留/重复唤醒
    const prevSleepUntil = st.wakeConfig.sleepUntil;
    const hadFiniteSleep = !st.wakeConfig.infinite && !!prevSleepUntil && Number.isFinite(Date.parse(prevSleepUntil));
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    st.wakeConfig.sleepUntil = null;
    st.wakeConfig.lastWakeAt = now;
    st.wakeConfig.wakeCount = (st.wakeConfig.wakeCount || 0) + 1;
    st.lastWakeReason = reason;
    saveSocialV2State();
    // 唤醒正文统一在 deliverPromptNow 里构建（那里才拿得到最终会话与向量召回块）。
    // 2026-11-06 实测：以前在这里拼好的正文会被 deliverPromptNow 覆盖，
    // 导致"交接块 / 机器模式说明"被静默丢掉；换会话判断也只在这一条路径上，
    // 目的机制那类主动回合永远不换会话。两块逻辑已下沉到 deliverPromptNow。
    const vectorBlock = engineMode() === 'machine'
      ? ''
      : await vectorRecallBlockForWake(key).catch(() => '');
    const promptText = '';
    log(`[reserved2] 唤醒 ${key}（${reason}）`);
    const rollbackWakeTime = () => {
      const idx = st.wakeTimes.lastIndexOf(wakeTime);
      if (idx >= 0) st.wakeTimes.splice(idx, 1);
      saveSocialV2State();
    };
    try {
      pendingWakeKeys.add(key);
      armPendingWakeLease(key);
      const result = await deliverPrompt(key, promptText, { wakeReason: reason, vectorBlock });
      const restoreFiniteSleep = () => {
        if (hadFiniteSleep) {
          st.wakeConfig.sleepUntil = prevSleepUntil;
          st.wakeConfig.infinite = false;
          saveSocialV2State();
          setupSleepTimerV2(key);
        }
      };
      if (result && result.ok === false) {
        pendingWakeKeys.delete(key);
        disarmPendingWakeLease(key);
        rollbackWakeTime();
        restoreFiniteSleep();
        log(`[reserved2] 唤醒投递被拒 ${key}: ${result.error || '未知错误'}`);
      } else if (result && result.queued === true) {
        // 入队而非真正在途：保留 pendingWakeKeys，等 DSH 恢复后真正投递的 turn/end 再触发收尾保护；
        // 不能在这里删除，否则补投的唤醒回合会丢失“未设置唤醒配置”的安全兜底。
        log(`[reserved2] 唤醒已入队 ${key}（${reason}），等待 DSH 恢复后补投`);
      }
    } catch (error) {
      pendingWakeKeys.delete(key);
      disarmPendingWakeLease(key);
      rollbackWakeTime();
      if (hadFiniteSleep) {
        st.wakeConfig.sleepUntil = prevSleepUntil;
        st.wakeConfig.infinite = false;
        saveSocialV2State();
        setupSleepTimerV2(key);
      }
      log(`[reserved2] 唤醒投递失败 ${key}: ${error?.message ?? error}`);
    }
  }

  function cancelReplyCheckV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || !st.replyCheckTimer) return;
    clearTimeout(st.replyCheckTimer);
    st.replyCheckTimer = null;
  }

  function scheduleReplyCheckV2(key) {
    if (cfg.socialV2?.enabled === false) return;
    if (socialV2.paused || currentMode !== 'reserved2') return;
    const st = getSocialV2State(key);
    // 刚自然收尾：30 秒后的例行回复检查只会把她自己叫醒，直接跳过。
    if (closureSuppressesWake(st.closure, 'replyCheck', Date.now())) {
      log(`[收尾] ${key} 冷却中，跳过回复检查`);
      return;
    }
    // 已有真实唤醒/有限睡眠/回复检查在排队时不再重复安排，避免 AI 被连环唤醒。
    if (st.pendingWakeTimer || st.sleepTimer || st.replyCheckTimer) return;
    let delay = Math.max(1000, Number(cfg.socialV2?.autoReplyCheckMs) || 30000);
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const recentSelf = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 15000);
    const askedQuestion = recentSelf.some((m) => /[?？吗呢怎么有没有能不能]/.test(String(m.text || m.plain || '')));
    if (askedQuestion) delay = Math.round(delay * 1.5);
    if (recentSelf.length >= 3) delay = Math.round(delay * 1.3);
    st.replyCheckTimer = setTimeout(() => {
      st.replyCheckTimer = null;
      void sendWakePromptV2(key, 'replyCheck').catch((error) => log(`[reserved2] replyCheck 唤醒异常 ${key}:`, error?.message ?? error));
    }, delay);
    st.replyCheckTimer.unref?.();
    log(`[reserved2] 已安排回复检查唤醒 ${key}，${Math.round(delay / 1000)}s 后检查`);
  }

  /** 会话此刻算忙的具体原因（只用于日志，避免排查时只能反复重启加猜）。 */
  function busyReasonV2(key, st) {
    if (st?.pendingWakeTimer) return 'pendingWakeTimer';
    if (pendingWakeKeys.has(key)) return 'pendingWakeKey';
    const q = promptQueues.get(key);
    if (q?.running) return 'promptRunning';
    if (q && q.queue.length > 0) return 'promptQueued';
    const sid = state.sessions[key];
    if (sid) {
      const startedAt = Number(v2TurnStartAt.get(sid));
      if (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < TURN_BUSY_LEASE_MS) return 'turn';
    }
    return 'unknown';
  }

  function isConversationBusyV2(key, st) {
    if (st && st.pendingWakeTimer) return true;
    if (pendingWakeKeys.has(key)) return true;
    const q = promptQueues.get(key);
    if (q && (q.running || q.queue.length > 0)) return true;
    const sid = state.sessions[key];
    if (!sid) return false;
    // 回合只按「起始时间 + 租约」判忙，**不再**只看 Map 里有没有键：
    //   · 有 collector 但没起始时间（杂散事件重建出来的）→ 无法证明还活着，不判忙；
    //   · 起始时间超过租约（turn/end 丢了 / DSH 重启把回合丢了）→ 不判忙；
    // collector 保留，所以万一回合其实还活着，它的回复仍会被 flush，只是允许新唤醒排队。
    const startedAt = Number(v2TurnStartAt.get(sid));
    const hasTurn = Number.isFinite(startedAt) && startedAt > 0;
    const collector = collectors.has(sid);
    if (!hasTurn) return false;
    if (Date.now() - startedAt < TURN_BUSY_LEASE_MS) return true;
    if (collector && !turnLeaseNoted.has(sid)) {
      turnLeaseNoted.add(sid);
      log(`[reserved2] 回合判忙租约已过期（${sid}，起始 ${Math.round((Date.now() - startedAt) / 60000)} 分钟前），解除忙碌；collector 保留，迟到回复仍会 flush`);
    }
    return false;
  }

  const WAKE_PRIORITY = {
    private: 100,
    atMention: 90,
    question: 80,
    speaker: 75,
    nameMention: 70,
    keyword: 60,
    anyMessage: 50,
    replyCheck: 40,
    timeout: 30,
    // 上线补历史：比主动机会重要，但低于任何“有人正在说话”的原因；
    // 合并窗口里如果同时来了真实消息，会升级成消息类原因，历史仍留在快照里。
    history: 25,
    backlog: 22,
    // [localpatch:memory-hold] 静默满 10 分钟后入库并唤醒整理：低于任何真实消息，高于主动机会。
    'memory-idle': 21,
    proactiveCheck: 20
  };

  // 唤醒原因可能带子类型（如 keyword:小鲸鱼、speaker:昵称），取冒号前的基名计算优先级。
  function wakePriorityV2(reason) {
    const base = String(reason ?? '').split(':')[0];
    return WAKE_PRIORITY[base] ?? 0;
  }

  // 与「未读消息」无关的唤醒原因（定时器/引导/上线补历史）。这些原因在会话繁忙时被暂存后，
  // 不能用「unread 里还有没有对应 seq」来判断是否还要补发 —— 那一轮很可能已经把
  // 未读全部标读了，结果就是 timeout 定时器被静默丢掉、会话停在无定时器的静默态。
  // [localpatch:stage-pending-wake] stage-pending 是「满 5 条叫醒一次」的自触发唤醒，
  //   不带未读 seq。不进这个集合的话，私聊正在忙时它会被当成消息类暂存，
  //   回合结束时未读已经标掉，补发直接跳过，叫了等于没叫。
  // [localpatch:memory-hold] memory-idle 同属定时器类：静默 10 分钟时若回合正忙应先暂存，
  //   回合结束后由 replayPendingWakeReasonsV2 视「整理提示还挂着」补发，不能被 unread 水位吞掉。
  const TIMER_WAKE_REASONS = new Set(['timeout', 'replyCheck', 'proactiveCheck', 'bootstrap', 'admin', 'history', 'backlog', 'stage-pending', 'memory-idle']);
  function isTimerWakeReason(reason) {
    return TIMER_WAKE_REASONS.has(String(reason ?? '').split(':')[0]);
  }

  function scheduleWakeV2(key, reason) {
    if (cfg.socialV2?.enabled === false) return;
    if (socialV2.paused) return;
    if (!isSessionAllowedInCurrentMode(key)) {
      log(`[reserved2] 跳过计划唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      return;
    }
    const st = getSocialV2State(key);
    if (st.pendingWakeTimer) {
      // 合并窗口内已有待发送唤醒：按优先级升级最终原因，避免先概率后 @ 却仍按概率唤醒。
      const cur = st.pendingWakeReason || reason;
      if (wakePriorityV2(reason) > wakePriorityV2(cur)) {
        st.pendingWakeReason = reason;
        log(`[reserved2] 合并窗口内升级唤醒原因 ${key}: ${cur} -> ${reason}`);
      }
      return;
    }
    if (isConversationBusyV2(key, st)) {
      if (!Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons = [];
      const seq = st.lastUnreadSeq || 0;
      if (!st.pendingWakeReasons.some((r) => r && r.reason === reason && r.seq === seq)) {
        st.pendingWakeReasons.push({ reason, seq });
        // 有界队列：最多保留 20 条，防止消息洪峰下无限增长。
        if (st.pendingWakeReasons.length > 20) st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
      }
      log(`[reserved2] 会话繁忙，暂存唤醒原因 ${key}（${reason}@seq${seq}，原因=${busyReasonV2(key, st)}）`);
      return;
    }
    cancelReplyCheckV2(key); // 真实唤醒已接管，取消普通回复检查，避免 30s 后再补一刀
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    st.pendingWakeReason = reason;
    // 合并窗口分场景（2026-11-04）：@/叫名字/拍一拍 3 秒、私聊 4 秒、群聊 6 秒。
    // 原来一律 8 秒 —— 被点名也要干等 8 秒，体感上就是"明明在线却装死"。
    const batchMs = batchWindowFor(key, reason, st.wakeConfig ?? {});
    st.pendingWakeTimer = setTimeout(() => {
      st.pendingWakeTimer = null;
      const finalReason = st.pendingWakeReason || reason;
      st.pendingWakeReason = null;
      void sendWakePromptV2(key, finalReason).catch((error) => log(`[reserved2] 计划唤醒异常 ${key}:`, error?.message ?? error));
    }, batchMs);
    // 与其它 per-conversation 定时器保持一致：别让一个待唤醒定时器把进程钉住不退出。
    st.pendingWakeTimer.unref?.();
    log(`[reserved2] 计划唤醒 ${key}（${reason}），${Math.round(batchMs / 1000)}s 后发送`);
  }

  /**
   * 回合结束后补发「繁忙期间暂存」的唤醒原因。
   *
   * 两类原因必须分开处理：
   *   · 消息类（@/关键词/提问/私聊/拍一拍…）只有在那条消息还没被本回合处理掉时才补发
   *     （unread 里还能找到它的 seq）；
   *   · 定时器类（timeout/replyCheck/proactiveCheck/bootstrap/admin）与未读水位无关：
   *     那一轮很可能已经把未读全部标读，用 unread 判断会让「到点唤醒」被静默吞掉 ——
   *     timeout 时 sleepTimer 已被清空，结果是会话停在「sleepUntil 已过期、无任何定时器」。
   */
  function replayPendingWakeReasonsV2(key) {
    const st = getSocialV2State(key);
    if (!Array.isArray(st.pendingWakeReasons) || !st.pendingWakeReasons.length) return null;
    const item = st.pendingWakeReasons.shift();
    if (!item || typeof item !== 'object') return null;
    if (isTimerWakeReason(item.reason)) {
      if (item.reason === 'timeout') {
        log(`[reserved2] ${key} 补收繁忙期间到期的潜水定时器`);
        setupSleepTimerV2(key);
      } else if (item.reason === 'replyCheck') {
        log(`[reserved2] ${key} 补排繁忙期间的回复检查`);
        scheduleReplyCheckV2(key);
      } else if (item.reason === 'proactiveCheck') {
        // 主动机会有周期性重排，错过一次可接受（也不该在回合结束时立刻补一刀）。
        log(`[reserved2] ${key} 繁忙期间的主动机会已过期，跳过补发`);
      } else if (item.reason === 'memory-idle') {
        // [localpatch:memory-hold] 静默整理唤醒：只有整理提示还挂着才补发；
        //   若这轮通知已经开始处理（review_write 或她的回应），就不能再叫第二遍。
        if (!isReviewCuePendingV2(st)) {
          log(`[reserved2] ${key} 繁忙期间的静默记忆锚点唤醒已被本轮处理，跳过补发`);
          return { reason: item.reason, action: 'skipped' };
        }
        log(`[reserved2] ${key} 补发繁忙期间积压的唤醒：${item.reason}`);
        scheduleWakeV2(key, item.reason);
      } else if (item.reason === 'bootstrap') {
        // 引导唤醒只在「新会话的第一轮」有意义：它唯一的作用是把初始提示交给模型。
        // 若入队时带着一条具体消息（seq > 0），而这轮结束后那条消息已被读掉，说明本轮
        // 已经把它答了 —— 再补一刀就是同一个问题得到第二次回复。
        // （2026-11-23 私聊「发一条消息回了两次」：上下文轮换出新会话 → bootstrapSent
        // 被重置 → 首条消息排 bootstrap → 会话繁忙入队 → 本轮答完 → 补发 bootstrap → 又答一遍。）
        // 只对 seq > 0 的条目做这个判定：没有未读时也会 bootstrap（新会话打招呼的路径），
        // seq === 0 保持原来的无条件补发，别把那一路弄哑。
        const bootSeq = Number(item.seq) || 0;
        const bootHandled = bootSeq > 0
          && !(Array.isArray(st.unread) && st.unread.some((m) => m && Number(m.seq) >= bootSeq));
        if (bootHandled) {
          log(`[reserved2] ${key} 繁忙期间的引导唤醒 bootstrap@seq${bootSeq} 已被当前回合处理，跳过补发`);
          return { reason: item.reason, action: 'skipped' };
        }
        log(`[reserved2] ${key} 补发繁忙期间积压的唤醒：${item.reason}`);
        scheduleWakeV2(key, item.reason);
      } else {
        log(`[reserved2] ${key} 补发繁忙期间积压的唤醒：${item.reason}`);
        scheduleWakeV2(key, item.reason);
      }
      return { reason: item.reason, action: 'timer' };
    }
    const stillRelevant = Array.isArray(st.unread) && st.unread.some((m) => m && Number(m.seq) >= Number(item.seq));
    if (stillRelevant) {
      log(`[reserved2] ${key} 补发繁忙期间积压的唤醒：${item.reason}@seq${item.seq}`);
      scheduleWakeV2(key, item.reason);
      return { reason: item.reason, action: 'replayed' };
    }
    log(`[reserved2] ${key} 繁忙期间唤醒 ${item.reason}@seq${item.seq} 已被当前回合处理，跳过补发`);
    return { reason: item.reason, action: 'skipped' };
  }

  // ── 上线补历史消息（socialV2.history） ──────────────────────────────────
  //
  // 用户需求（2026-10-24）：每次上线查看历史消息，防止错过群友在掉线期间发的消息；
  // 设置里可关，默认勾选打开。
  //
  // 为什么必须用历史接口：SnowLuma 只在 WebSocket 在线时推送消息，桥接/QQ 掉线期间
  // 的消息不会补发；它们只存在 QQ 服务端。桥接启动或 QQ 账号重新上线时，对**已经在
  // 二代状态里、且完成过首次唤醒**的白名单会话各取最近 N 条，按 messageId + 时间水位
  // 去重后并入 unread（标 history=true）。只补历史、不重复走 handleIncoming，
  // 所以不会触发鱼群/黑话/唤醒触发器的二次判定（唤醒由这里单独调度一次）。
  const HISTORY_CATCHUP_THROTTLE_MS = 10_000;
  const historyFetchErrorAt = new Map();
  // 按 action 记录「这个运行时没实现」：群历史可用但好友历史不可用时，不能一起关掉。
  const historyApiUnsupported = new Set();
  let historyCatchUpRunning = null;
  let historyCatchUpStartedAt = 0;

  function historyCatchUpConfig() {
    return normalizeHistoryConfig(cfg.socialV2?.history);
  }

  function historyCatchUpTargets(conf) {
    const targets = [];
    for (const [key, st] of socialV2.conversations) {
      // 没完成首次唤醒的会话不补：bootstrap 提示词还没发过，直接补历史会让模型
      // 在缺少二代协议说明的情况下被唤醒。等它先正常醒过一次再说。
      if (!st || st.bootstrapSent !== true) continue;
      const match = /^(group|private):(\d+)$/.exec(key);
      if (!match) continue;
      const kind = match[1];
      if (kind === 'private' && conf.includePrivate === false) continue;
      if (!isSessionAllowedInCurrentMode(key)) continue;
      targets.push({ key, kind, id: match[2] });
    }
    return targets;
  }

  async function fetchOneBotHistory(kind, id, count) {
    const action = kind === 'private' ? 'get_friend_msg_history' : 'get_group_msg_history';
    if (historyApiUnsupported.has(action)) return null;
    const params = kind === 'private'
      ? { user_id: Number(id), count }
      : { group_id: Number(id), count };
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    try {
      const res = await fetch(`${httpUrl}/${action}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {})
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(15000)
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
        const wording = String(body.wording ?? body.message ?? '');
        if (!historyApiUnsupported.has(action) && (res.status === 404 || res.status === 405
          || /not\s*(support|implement)|unsupported|unknown action/i.test(wording))) {
          historyApiUnsupported.add(action);
          log(`⚠️ 当前 SnowLuma 未实现 ${action}，上线补历史已跳过该接口（不影响正常收消息）`);
        } else if (!historyApiUnsupported.has(action)) {
          // 断线重连风暴时同一个错误会反复出现；每个 action 最多 5 分钟报一次。
          const now = Date.now();
          if (now - (historyFetchErrorAt.get(action) || 0) > 300_000) {
            historyFetchErrorAt.set(action, now);
            log(`[history] ${action} ${kind}:${id} 失败：${wording || `HTTP ${res.status}`}`);
          }
        }
        return null;
      }
      return Array.isArray(body.data?.messages) ? body.data.messages : [];
    } catch (error) {
      const now = Date.now();
      if (now - (historyFetchErrorAt.get(action) || 0) > 300_000) {
        historyFetchErrorAt.set(action, now);
        log(`[history] ${action} ${kind}:${id} 请求异常：${error?.message ?? error}`);
      }
      return null;
    }
  }

  async function historyCandidateFromRaw(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const segments = Array.isArray(raw.message) ? raw.message : (typeof raw.message === 'string' ? raw.message : []);
    let text = '';
    let plain = '';
    try {
      // 历史消息里的引用/at 不在这里解析（解析器会逐条打网关）；引用用占位符即可，
      // 真要看那条消息 AI 仍可按 messageId 调 qq_get_message_detail。
      text = await segmentsToText(segments, { includeReply: true });
      plain = await segmentsToText(segments, { includeReply: false });
    } catch {}
    const senderInfo = raw.sender && typeof raw.sender === 'object' ? raw.sender : {};
    const senderId = String(senderInfo.user_id ?? raw.user_id ?? '').trim();
    const self = String(selfUserId || '').trim();
    const isSelf = Boolean(self) && senderId === self;
    const sender = isSelf ? '我' : (String(senderInfo.card || senderInfo.nickname || '').trim() || senderId || '未知');
    const messageIdRaw = raw.message_id ?? raw.real_id ?? raw.message_seq;
    const messageId = messageIdRaw != null ? String(messageIdRaw).trim() : '';
    const time = Number(raw.time) > 0 ? Number(raw.time) * 1000 : 0;
    if (!messageId || !time) return null;
    const media = extractMediaFromSegments(segments);
    const forwardIds = extractForwardIds(Array.isArray(segments) ? segments : []);
    const isOwner = Boolean(cfg.ownerQQ) && senderId === String(cfg.ownerQQ);
    return {
      messageId,
      time,
      userId: senderId || null,
      sender,
      text: truncateText(text || '[消息]', 200),
      plain: truncateText(plain || text || '[消息]', 200),
      tail: truncateTextTail(plain || text || '', 200),
      isSelf,
      isOwner,
      fish: !isSelf && !isOwner && isFishName(sender, cfg.fishGuard),
      media,
      forwardIds
    };
  }

  function appendHistoryCatchupV2(key, candidates, { trigger = 'online', watermark = 0, maxAgeMs, fetched = 0 } = {}) {
    const st = getSocialV2State(key);
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    const existingIds = new Set();
    for (const message of [...(st.recentMessages || []), ...(st.unread || [])]) {
      const id = String(message?.messageId ?? '').trim();
      if (id) existingIds.add(id);
    }
    const picked = selectMissedHistory(candidates, {
      watermark,
      maxAgeMs,
      limit: historyCatchUpConfig().limit,
      existingIds,
      blockedUsers: cfg.deny?.users ?? []
    });
    const caughtUpAt = Date.now();
    for (const candidate of picked) {
      const media = Array.isArray(candidate.media) ? candidate.media.slice(0, 20) : [];
      const forwardIds = Array.isArray(candidate.forwardIds) ? candidate.forwardIds.slice(0, 20) : [];
      const msg = {
        seq: null,
        messageId: candidate.messageId,
        sender: candidate.sender,
        userId: candidate.userId,
        text: candidate.text,
        plain: candidate.plain,
        tail: candidate.tail,
        quoteTargetIsSelf: false,
        isOwner: candidate.isOwner,
        ownerLabel: candidate.isOwner ? ownerMessageLabel() : '',
        isSelf: candidate.isSelf,
        history: true,
        fish: candidate.fish,
        media,
        hasMedia: media.length > 0,
        forwardIds,
        hasForward: forwardIds.length > 0,
        time: candidate.time
      };
      if (candidate.isSelf) {
        // 自己以前发的消息只进 recent 帮助理解上下文，不进未读（不需要“处理”）。
        st.recentMessages.push(msg);
        continue;
      }
      msg.seq = (st.lastUnreadSeq || 0) + 1;
      st.lastUnreadSeq = msg.seq;
      st.recentMessages.push(msg);
      st.unread.push(msg);
    }
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    // 水位按「本次看到的最新历史消息」推进（而不是 now）：历史接口返回后、下一次检查前
    // 到达的消息时间一定更大，不会被误跳；同一批消息也不会二次灌入。
    // 未来时间（时钟漂移/异常网关）不参与水位，否则会把之后正常的消息全跳过去。
    const newestFetched = (Array.isArray(candidates) ? candidates : [])
      .reduce((max, item) => {
        const time = Number(item?.time) || 0;
        return time > 0 && time <= caughtUpAt ? Math.max(max, time) : max;
      }, 0);
    if (newestFetched > (st.lastHistoryMessageTime || 0)) st.lastHistoryMessageTime = newestFetched;
    st.lastHistoryCheckedAt = caughtUpAt;
    const summary = summarizeHistoryCatchup(picked);
    st.lastHistoryCatchup = {
      at: new Date(caughtUpAt).toISOString(),
      trigger,
      fetched: Number(fetched) || 0,
      ...summary
    };
    saveSocialV2State();
    return summary;
  }

  async function catchUpHistoryForConversation({ key, kind, id }, conf, trigger) {
    const st = getSocialV2State(key);
    const maxAgeMs = conf.maxAgeMinutes * 60_000;
    // 水位必须在 fetch 之前算：fetch 期间可能来实时消息，把 lastIncomingAt 推到现在；
    // 如果 fetch 后再算，会把真正错过的历史消息误判成“太旧”而丢掉。
    const watermark = historyWatermark(st, { now: Date.now(), maxAgeMs });
    const raw = await fetchOneBotHistory(kind, id, conf.limit);
    if (!raw) return { key, ok: false };
    const candidates = [];
    for (const item of raw) {
      const candidate = await historyCandidateFromRaw(item);
      if (candidate) candidates.push(candidate);
    }
    if (!candidates.length) {
      return { key, ok: true, fetched: 0, incoming: 0, self: 0, total: 0, wakeScheduled: false };
    }
    const summary = appendHistoryCatchupV2(key, candidates, { trigger, watermark, maxAgeMs, fetched: candidates.length });
    let wakeScheduled = false;
    if (summary.incoming > 0 && conf.wake !== false) {
      scheduleWakeV2(key, 'history');
      wakeScheduled = true;
    }
    if (summary.total > 0) {
      log(`[history] ${key} 补回 ${summary.incoming} 条群友消息 / ${summary.self} 条自己的旧消息（${trigger}）`);
    }
    return { key, ok: true, fetched: candidates.length, ...summary, wakeScheduled };
  }

  async function runHistoryCatchUp(trigger = 'online', { force = false } = {}) {
    const conf = historyCatchUpConfig();
    if (!conf.enabled) return { ok: true, disabled: true, results: [] };
    if (currentMode !== 'reserved2' || cfg.socialV2?.enabled === false) {
      return { ok: true, skipped: 'mode', results: [] };
    }
    // 没有自己的 QQ 号时无法区分「群友」和「自己以前发的消息」；宁可等下一次
    // （open 的 getLoginInfo 完成后会再触发一次），也不要先把历史消息错灌进未读。
    if (!String(selfUserId || '').trim()) {
      return { ok: true, skipped: 'no-self-id', results: [] };
    }
    if (historyCatchUpRunning) return historyCatchUpRunning;
    const now = Date.now();
    if (!force && now - historyCatchUpStartedAt < HISTORY_CATCHUP_THROTTLE_MS) {
      return { ok: true, throttled: true, results: [] };
    }
    historyCatchUpStartedAt = now;
    historyCatchUpRunning = (async () => {
      const targets = historyCatchUpTargets(conf);
      const results = [];
      for (const target of targets) {
        try {
          results.push(await catchUpHistoryForConversation(target, conf, trigger));
        } catch (error) {
          results.push({ key: target.key, ok: false, error: error?.message ?? String(error) });
          log(`[history] ${target.key} 补历史异常：${error?.message ?? error}`);
        }
      }
      const summary = results.reduce((acc, item) => ({
        incoming: acc.incoming + (Number(item?.incoming) || 0),
        self: acc.self + (Number(item?.self) || 0),
        total: acc.total + (Number(item?.total) || 0)
      }), { incoming: 0, self: 0, total: 0 });
      if (summary.total > 0) {
        log(`[history] 上线补历史完成（${trigger}）：${results.filter((item) => Number(item?.total) > 0).length} 个会话，共 ${summary.total} 条`);
      }
      return { ok: true, trigger, targets: targets.length, results, ...summary };
    })().finally(() => { historyCatchUpRunning = null; });
    return historyCatchUpRunning;
  }

  function setupSleepTimerV2(key) {
    if (cfg.socialV2?.enabled === false) return;
    if (!isSessionAllowedInCurrentMode(key)) return;
    const st = getSocialV2State(key);
    logRestLineV2(key, st); // 收尾后无论挂哪种定时器，这一行都该有（去重在函数里）
    cancelReplyCheckV2(key); // 有限睡眠配置已接管，取消回复检查
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    if (socialV2.paused) return;
    const wc = st.wakeConfig;
    if (!wc || wc.infinite || !wc.sleepUntil) return;
    const until = Date.parse(wc.sleepUntil);
    if (!Number.isFinite(until)) return;
    const delay = until - Date.now();
    if (delay <= 0) {
      void sendWakePromptV2(key, 'timeout').catch((error) => log(`[reserved2] 睡眠到期唤醒异常 ${key}:`, error?.message ?? error));
      return;
    }
    // Node setTimeout 超过 2^31-1ms 会按 1ms 触发；远未来定时器先等一小段后重新续期，
    // 而不是提前唤醒。这里刻意用 100 秒级的小步长（而不是 24 天的上限）：
    // 每次续期都会用 Date.now() 重新算剩余时间，系统时钟被校正/跳变时能很快纠正过来。
    // [localpatch:t7-observability] 这一行已经在函数开头由 logRestLineV2 发过了
    //   （收尾之后 wakeConfig 多半是无限期，走到下面早退分支就发不出来）。
    const MAX_TIMEOUT_MS = 100009;
    if (delay > MAX_TIMEOUT_MS) {
      st.sleepTimer = setTimeout(() => {
        st.sleepTimer = null;
        setupSleepTimerV2(key);
      }, MAX_TIMEOUT_MS);
      st.sleepTimer.unref?.();
      log(`[reserved2] 设置远未来有限潜水定时器 ${key}，首段 ${Math.round(MAX_TIMEOUT_MS / 1000)} 秒后续期`);
      return;
    }
    st.sleepTimer = setTimeout(() => {
      st.sleepTimer = null;
      void sendWakePromptV2(key, 'timeout').catch((error) => log(`[reserved2] 睡眠到期唤醒异常 ${key}:`, error?.message ?? error));
    }, delay);
    st.sleepTimer.unref?.();
    log(`[reserved2] 设置有限潜水定时器 ${key}，剩余 ${Math.round(delay / 1000)}s`);
  }

  function cancelProactiveCheckV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || !st.proactiveTimer) return;
    clearTimeout(st.proactiveTimer);
    st.proactiveTimer = null;
  }

  function scheduleProactiveCheckV2(key) {
    if (cfg.socialV2?.proactive?.enabled === false) return;
    // 机器模式不做主动搭话；峰时顺延（下一轮 setupSleepTimer 之后会重排）。
    if (!backgroundTasksAllowed()) return;
    if (socialV2.paused || currentMode !== 'reserved2') return;
    if (!isSessionAllowedInCurrentMode(key)) return;
    const st = getSocialV2State(key);
    if (Number(st.wakeSuspendedUntil) > Date.now()) return;
    if (!qqSendChannelStatus().ok) return;
    if (st.proactiveTimer) return;
    const p = cfg.socialV2?.proactive ?? {};
    const min = Math.max(60 * 1000, Number(p.checkIntervalMinMs) || 30 * 60 * 1000);
    const max = Math.max(min, Number(p.checkIntervalMaxMs) || 90 * 60 * 1000);
    const delay = Math.floor(min + Math.random() * (max - min));
    st.proactiveTimer = setTimeout(() => {
      st.proactiveTimer = null;
      ensureWakeableV2(st, { key });
      // 刚自然收尾：这一次主动机会先不发，等冷却过去再按原节奏重排。
      if (closureSuppressesWake(st.closure, 'proactiveCheck', Date.now())) {
        log(`[收尾] ${key} 冷却中，跳过本次主动机会`);
        scheduleProactiveCheckV2(key);
        return;
      }
      const idleThreshold = Number(p.idleThresholdMs) || 15 * 60 * 1000;
      const idle = Date.now() - (st.lastIncomingAt || 0);
      const probBase = Number(p.probability);
      let prob = Math.min(1, Math.max(0, Number.isFinite(probBase) ? probBase : 0.4));
      const pendingThoughts = Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt))).length : 0;
      if (pendingThoughts > 0) prob = Math.min(1, prob * 1.4);
      if (st.lastAiReplyAt && Date.now() - Number(st.lastAiReplyAt) < 30 * 60 * 1000) prob *= 0.5;
      const hour = new Date().getHours();
      if (hour >= 23 || hour < 8) prob *= 0.3;
      const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
      const aiCount = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 60 * 60 * 1000).length;
      if (aiCount >= 5) prob *= 0.3;
      if (idle >= idleThreshold && Math.random() < prob && !isConversationBusyV2(key, st)) {
        void sendWakePromptV2(key, 'proactiveCheck').catch((error) => log(`[reserved2] proactive 唤醒异常 ${key}:`, error?.message ?? error));
      }
      scheduleProactiveCheckV2(key);
    }, delay);
    st.proactiveTimer.unref?.();
    log(`[reserved2] 已安排主动机会检查 ${key}，约 ${Math.round(delay / 60000)}min 后`);
  }

  function clearSocialV2Timers(key, { keepMemoryHold = false } = {}) {
    const st = socialV2.conversations.get(key);
    // [localpatch:memory-hold] 静默缓冲定时器跟着会话一起清（退役除外，见 retireSession）；
    //   缓冲本身留在 state，重载/回模式时再挂。
    if (!keepMemoryHold) clearMemoryHoldTimerV2(key);
    if (!st) return;
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    st.pendingWakeReason = null;
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    if (st.replyCheckTimer) {
      clearTimeout(st.replyCheckTimer);
      st.replyCheckTimer = null;
    }
    if (st.proactiveTimer) {
      clearTimeout(st.proactiveTimer);
      st.proactiveTimer = null;
    }
    if (st.rateLimitRetryTimer) {
      clearTimeout(st.rateLimitRetryTimer);
      st.rateLimitRetryTimer = null;
    }
    if (st.tokenRetryTimer) {
      clearTimeout(st.tokenRetryTimer);
      st.tokenRetryTimer = null;
    }
    if (st.reviewRoundRetryTimer) {
      clearTimeout(st.reviewRoundRetryTimer);
      st.reviewRoundRetryTimer = null;
    }
    if (Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons.length = 0;
  }

  function clearAllSocialV2Timers() {
    for (const key of socialV2.conversations.keys()) clearSocialV2Timers(key);
    pendingWakeKeys.clear();
    wakeConfigUpdatedKeys.clear();
    markReadCalledKeys.clear();
    wakeConfigMissCount.clear();
    messageMediaStore.clear();
  }

  function drainPromptQueue(key, errorMsg) {
    const entry = promptQueues.get(key);
    if (!entry) return;
    for (const item of entry.queue) item.reject(new Error(errorMsg));
    entry.queue = [];
    promptQueues.delete(key);
  }

  function drainAllPromptQueues(errorMsg) {
    for (const [, entry] of promptQueues) {
      for (const item of entry.queue) item.reject(new Error(errorMsg));
    }
    promptQueues.clear();
  }

  // 记忆卡原料：只把「值得记」的消息追加到 inbox，真正的评分/脱敏/遗忘在插件宿主里做。
  //   · 主人消息：全部记（私聊/群聊都记；scope 在插件侧固定为 qq，不会带去 B站）。
  //   · 群友消息：只记直接对她说、引用她、或明显有情绪/约定/道歉的，避免把整个群搬进记忆。
  //   · 私聊（非主人）：白名单好友的长消息记一条低权重的，短寒暄不记。
  /** 入站消息里发现明确密钥：提醒用户作废，并保证后续日志/入站记录使用打码文本。 */
  function noteSecretInInbound(key, text, isOwner) {
    try {
      const raw = String(text ?? '');
      if (!raw) return;
      const re = new RegExp(SECRET_TOKEN_RE.source, 'g');
      if (!re.test(raw)) return;
      if (!auditOnce('secret-inbound', key, 60 * 60 * 1000)) return;
      gateEvents.record({
        level: 'L1', gate: 'privacy', kind: 'security', event: 'secret-in-inbound-message', action: 'allowed',
        subject: { key },
        reason: { code: 'SECRET_IN_INBOUND', message: '入站消息里出现疑似密钥（已打码保存）' },
        impact: '密钥可能已经留在聊天记录/日志/会话上下文里；如果不作废，任何能读到这些文件的人都能使用它。',
        recommendation: '请让发送者立刻作废并重新生成该密钥；不要把它贴进 QQ。日志与活动记录已打码，但聊天平台侧原文无法撤回。',
        confidence: 'confirmed', evidence: { isOwner: isOwner === true },
        dedupeKey: `secret-inbound:${key}`,
      });
      log(`[privacy] ${key} 的入站消息里检测到疑似密钥（已打码；建议发送者立即作废）`);
    } catch {}
  }

  // [localpatch:inbox-salience 已撤回 2026-12-07] 显著性改由核心自算（core/memory-card.js salienceOfInbox）：
  // 桥接这条通道只有文本，perceive 的四因子缺三个，算出来的 salience 恒等于 0.3·novelty，
  // 建在闸门上等于「重复消息过滤器」。核心在 makeRecord 里有情绪三维 + 同会话历史，才拿得到真信号。

  function groupNameForMemory(key) {
    const m = /^group:(\d+)$/.exec(String(key ?? ''));
    if (!m) return '';
    // 先吃内存缓存，再吃会话状态里落盘的群名（2026-12-18）：
    // 重启后缓存是空的，旧版这里直接返回 ''，记忆入库/群摘要都只剩群号。
    const src = socialV2.conversations.get(`group:${m[1]}`);
    return String(groupMetaCache.get(m[1])?.name || fishGroupNames.get(m[1]) || src?.groupName || '').trim();
  }

  // [localpatch:outreach-cognition] 主动搭话 → 主人回应 → 好感 delta。
  // 口径与记忆入库同源：用 core 的 ruleEmotion 出 Vpos/Vneg（不另造一套情绪判定），
  // noteOutreachFeedback 只在聚合层投票，算完只落审计日志，不改任何记忆记录 → 不会污染卡。
  const PURPOSE_FEEDBACK_FILE = path.join(STATE_DIR, 'purpose-feedback.json');
  function loadPendingOutreach() {
    try { return readJsonSafe(PURPOSE_FEEDBACK_FILE, null); } catch { return null; }
  }
  function savePendingOutreach(pending) {
    try {
      if (pending) atomicWriteJson(PURPOSE_FEEDBACK_FILE, pending);
      else fs.rmSync(PURPOSE_FEEDBACK_FILE, { force: true });
    } catch (error) {
      log(`[目的] 写 ${PURPOSE_FEEDBACK_FILE} 失败：${error?.message ?? error}`);
    }
  }
  function settleOutreachFeedback(replyText) {
    const pending = loadPendingOutreach();
    if (!pending || !pending.cognition) return null;
    try {
      const emo = ruleEmotion(String(replyText ?? ''), { isOwner: true, direct: true });
      if (!emo) return null;
      const likingCfg = (() => {
        try { return readUnifiedMemorySettings()?.memoryCard?.liking ?? {}; } catch { return {}; }
      })();
      const out = noteOutreachFeedback(pending.cognition, {
        eValencePos: emo.Vpos,
        eValenceNeg: emo.Vneg,
        eLabel: emo.label,
        weight: Number(pending.weight) || 1,
        confidence: 1,
        ageDays: 0,
      }, likingCfg);
      // 一次搭话只认第一句回应：留久了会把后面无关的话也算成反馈。
      savePendingOutreach(null);
      try {
        appendBridgeLog(`[目的] 好感反馈 ${JSON.stringify({
          runId: pending.runId, planned: pending.planned, before: out.before, after: out.after,
          delta: out.delta, voted: out.contribution?.voted, skipped: out.contribution?.skipped,
        })}\n`);
      } catch {}
      log(`[目的] 主人回应了上一轮搭话：好感 ${out.before} → ${out.after}（Δ${out.delta}`
        + `${out.contribution?.skipped ? `，${out.contribution.skipped} 不计票` : ''}）`);
      return out;
    } catch (error) {
      log(`[目的] 好感反馈算不出来（不影响主链路）：${error?.message ?? error}`);
      return null;
    }
  }

  // ── [localpatch:purpose-cooled-wire] 3g：主动搭话「被晾」判定（规则，不上模型）──────────
  // 三条信号（docs/cases/2026-12-07-bridge-todo.md）：① 一窗内没回；② 回了但只有单字敷衍；
  // ③ 回复延迟超窗。③ 与 ① 同口径——窗内没回就是到点结算；晚回的话当作下一条新消息，
  // 不回头改判（迟到的反馈不追溯，免得把下午的正常寒暄算成上午那次搭话的冷落）。
  // 判到 cooled 就三件事：purposeState 记连冷（排程退避）、好感轻伤、沉淀一条轻负记忆。
  const COOLED_WINDOW_MS = 30 * 60 * 1000;
  const COOLED_TRIVIAL_RE = /^[\s\p{P}]*(?:嗯+|哦+|噢+|啊+|额+|好+|行+|ok|okay|收到|知道了|1+|666|哈哈+|哈+|嗯嗯+|哦哦+)[\s\p{P}]*$/iu;
  let cooledCheck = null; // { at, runId, planned, cognition, streakBefore, timer }

  /** 她真的往主人私聊发出了第一条 → 开始一次「会不会被晾」的观察。 */
  function startCoolWatch(run = purposeRun) {
    if (!run) return;
    // 同一次搭话可能被两个端点各叫一次（发送端点 + 回合收尾兜底）；只认第一次——
    // 那次拿到的 streakBefore 是发送时的真值，收尾时 coolStreak 已被 sent 清零。
    // 但换了一次搭话（runId 不同）就重置观察：要紧的是「最新这句被没被回」，
    // 旧的那枪没回也不再单独罚一次（新的到点没回仍会记一次 cooled）。
    if (cooledCheck?.runId === run.runId) return;
    if (cooledCheck?.timer) clearTimeout(cooledCheck.timer);
    const check = {
      at: Date.now(),
      runId: run.runId,
      planned: run.planned,
      cognition: run.cognition,
      // sent 收尾会把 coolStreak 清零；发送这一刻先记下基数，判到冷落时接着往上数。
      streakBefore: Math.max(0, Number(purposeState.coolStreak) || 0),
      timer: null,
    };
    check.timer = setTimeout(() => {
      if (cooledCheck !== check) return;
      settlePurposeCooled('silent');
    }, COOLED_WINDOW_MS);
    check.timer.unref?.();
    cooledCheck = check;
  }

  /** 主人私聊开口了：有实质内容 = 没被晾；只有单字敷衍 = 冷。 */
  function noteOwnerReplyToPurpose(text) {
    const check = cooledCheck;
    if (!check) return;
    const body = String(text ?? '').trim();
    if (COOLED_TRIVIAL_RE.test(body)) {
      settlePurposeCooled('dismissive');
      return;
    }
    cooledCheck = null;
    if (check.timer) clearTimeout(check.timer);
  }

  function settlePurposeCooled(reason) {
    const check = cooledCheck;
    if (!check) return;
    cooledCheck = null;
    if (check.timer) clearTimeout(check.timer);
    const now = Date.now();
    // 从发送时的基数接着数：applyPurposeOutcome 的 cooled 分支是 +1。
    purposeState.coolStreak = Math.max(0, Number(check.streakBefore) || 0);
    try {
      applyPurposeOutcome(purposeState, {
        now,
        config: cfg.purpose,
        outcome: 'cooled',
        text: '',
        skipReason: reason === 'dismissive' ? 'owner-dismissive' : 'owner-silent',
        planned: check.planned,
      });
      savePurposeState();
    } catch (error) {
      log(`[目的] 冷落结算失败（不影响主链路）：${error?.message ?? error}`);
    }
    const streak = Math.max(1, Number(purposeState.coolStreak) || 1);
    const topic = String(check.planned?.topic ?? '').trim();
    // B：好感轻伤——冷落不是吵架，负效价 0.2 起、随连击到 0.3 封顶；tauLike 会让旧怨自然和解。
    if (check.cognition) {
      try {
        const likingCfg = (() => {
          try { return readUnifiedMemorySettings()?.memoryCard?.liking ?? {}; } catch { return {}; }
        })();
        const out = noteOutreachFeedback(check.cognition, cooledFeedbackRecord({ now, coolStreak: streak, topic }), likingCfg);
        log(`[目的] 上一轮被晾（${reason === 'dismissive' ? '单字敷衍' : '半小时没回'}）：好感 ${out.before} → ${out.after}（Δ${out.delta}）`);
      } catch (error) {
        log(`[目的] 冷落好感结算失败（不影响主链路）：${error?.message ?? error}`);
      }
    }
    try {
      appendBridgeLog(`[目的] cooled ${JSON.stringify({
        reason, streak, topic, planned: String(check.planned?.text ?? '').slice(0, 40),
      })}\n`);
    } catch {}
    // C：沉淀一条轻负记忆（同话题一天一条；同一天再判到只刷新 lastSeenAt）。
    void ingestCooledMemory({ topic, streak, now });
  }

  async function ingestCooledMemory({ topic, streak, now }) {
    try {
      const rec = purposeMemoryRecord({ outcome: 'cooled', topic, now, coolStreak: streak });
      const pos = Math.max(0, Number(rec.eValencePos) || 0);
      const neg = Math.max(0, Number(rec.eValenceNeg) || 0);
      const res = await callPluginMemoryAction('ingest-record', {
        record: {
          ...rec,
          // sourceId 是去重键：同一天同一话题只沉一条，addMemoryRecord 只刷新 lastSeenAt。
          sourceId: `purpose-cooled:${localDayKey(now)}:${topic || 'misc'}`,
          // 情绪已按分寸定好（sad / 轻负），别让规则再判一遍覆盖掉。
          emotion: {
            source: 'purpose', label: rec.eLabel || 'sad', V: pos - neg,
            Vpos: pos, Vneg: neg, A: 0.35, I: Number(rec.eIntensity) || 0.3, R: 0.5, C: 0.4,
          },
          skipEmotionJudge: true,
        },
      });
      if (res?.ok) {
        log(`[目的] 已沉淀「被晾」记忆${res.deduped ? '（今天同话题已记过）' : ''}`);
      } else {
        log(`[目的] 沉淀「被晾」记忆失败：${res?.error || res?.code || '未知'}`);
      }
    } catch (error) {
      log(`[目的] 沉淀「被晾」记忆异常（不影响主链路）：${error?.message ?? error}`);
    }
  }

  function recordMemoryInboxEvent({ key: conversationKey, kind, event, plainContent, textContent, isOwner, quoteTargetIsSelf }) {
    try {
      const text = redactSensitiveText(String(plainContent || textContent || '').trim());
      if (!text || text.startsWith('/')) return;
      if (/^\[(图片|表情|转发消息|拍一拍)\]/.test(text)) return;
      const direct = quoteTargetIsSelf || isOwner || isDirectAddress(text, event, kind);
      if (!isOwner) {
        if (kind === 'group' && !direct && !looksNoteworthyMessage(text, { names: [selfNickname, readRoleState().role] })) return;
        if (kind === 'private' && text.length < 8) return;
      }
      // [localpatch:memory-hold] 不再直接写 inbox：先放进本会话的静默缓冲（原文/字段），
      //   10 分钟没人说话后由 flushMemoryHoldV2 批量写入，再挂整理提示并唤醒。
      queueMemoryInboxEventV2(conversationKey, {
        at: Number(event.time) ? Number(event.time) * 1000 : Date.now(),
        messageId: String(event.message_id ?? event.messageId ?? ''),
        messageTs: Number(event.time) ? Number(event.time) * 1000 : undefined,
        kind: kind === 'private' ? 'private' : 'group',
        sender: String(event.sender?.card || event.sender?.nickname || event.user_id || ''),
        senderId: String(event.user_id ?? ''),
        groupId: String(event.group_id ?? ''),
        groupName: groupNameForMemory(conversationKey),
        isOwner,
        private: kind === 'private',
        direct: direct || isOwner,
        quoteSelf: quoteTargetIsSelf,
        conversationKey,
        text,
      });
      // [localpatch:outreach-cognition] 主人的第一句回应就是上一轮主动搭话的反馈。
      if (isOwner && kind === 'private') settleOutreachFeedback(text);
    } catch {}
  }

  // 她自己的发言：写进记忆 inbox；插件会尽量并进最近一条主人记录（一问一答）。
  function recordSelfMemoryEvent(key, text) {
    try {
      const body = String(text ?? '').trim();
      if (!body) return;
      if (/^⚠️|^⏳|^⏹️|^❓|^🔐/.test(body)) return; // 系统提示，不是她的话
      const [kind, id] = String(key).split(':');
      // [localpatch:memory-hold] 同入站记忆：先进静默缓冲，10 分钟后一起入库。
      queueMemoryInboxEventV2(key, {
        at: Date.now(),
        kind: kind === 'private' ? 'private' : 'group',
        sender: selfNickname || '角色',
        senderId: selfUserId,
        groupId: kind === 'group' ? id : '',
        groupName: kind === 'group' ? groupNameForMemory(key) : '',
        isSelf: true,
        private: kind === 'private',
        direct: true,
        conversationKey: key,
        text: body,
      });
    } catch {}
  }

  // QQ 消息 → DSH prompt
  async function handleIncoming(kind, id, event, cfg) {
    const key = convKey(kind, id);
    // 群画像：成员数缓存用于小群/大群分层；失败不影响消息处理。
    if (kind === 'group') void ensureGroupMeta(id);
    if (!modeAllowed(key, kind, id, cfg, currentMode)) {
      logThrottled(`unauth:${key}`, 10 * 60_000, `忽略未授权会话 ${key}（当前模式 ${currentMode}，来自 ${event.user_id}；同类日志 10 分钟内只记一次）`);
      return;
    }
    // 人的黑名单（deny.users）：**在一切副作用之前**返回 —— 不入库、不进上下文、
    // 不写记忆卡、不计鱼群、不触发唤醒。放在后面任何一处都等于「他还能叫醒你」。
    if (senderBlocked(event.user_id, cfg.deny?.users)) {
      appendActivity(`${key} [黑名单] 忽略 ${String(event.user_id)} 的消息（deny.users）`);
      log(`[黑名单] 忽略 ${key} 来自 ${event.user_id} 的消息（deny.users）`);
      return;
    }
    const resolveAtName = async (qq) => {
      // 只有群聊才需要把 @QQ号 解析成群名片/昵称；私聊没有群成员概念
      if (kind !== 'group') return null;
      return resolveGroupMemberName(event.group_id, qq);
    };
    const resolveReply = (messageId) => resolveReplyInfo(kind, id, messageId, event.self_id);
    // textContent 带引用对象信息，供 DSH 判断“这句话在对谁说”；
    // plainContent 只保留当前消息自己的文字，用于命令/指向性判断，避免被引用原文干扰。
    let textContent = await segmentsToText(event.message ?? [], { resolveAtName, resolveReply });
    let plainContent = await segmentsToText(event.message ?? [], { resolveAtName, includeReply: false });
    const mediaList = extractMediaFromSegments(event.message ?? []);
    // [localpatch:inbound-describe] 图片在「入站」这一刻就转成文字，写进消息正文；
    // 不然 awake 后的 prompt 只带 [图片] 占位，模型永远看不到画面。
    if (mediaList.length > 0) {
      try {
        const descs = [];
        for (const m of mediaList) {
          const d = await describeMediaToText(m);
          if (d) descs.push(String(d).replace(/\s+/g, ' ').trim());
        }
        if (descs.length) {
          const extra = '\n[图片内容]' + descs.map((d) => '「' + d + '」').join('');
          textContent += extra;
          plainContent += extra;
          log('[media] 入站图片已转文字：' + descs.length + ' 张，' + extra.length + ' 字');
        } else {
          log('[media] 入站图片转文字为空（请核对 fetch 和 vision 分阶段日志）');
        }
      } catch (e) {
        log('[media] 入站图片转文字失败：' + (e?.message ?? e));
      }
    }
    const messageRef = String(event.message_id ?? event.msg_id ?? event.message_seq ?? '');
    const seqRef = event.message_seq != null ? String(event.message_seq) : '';
    const refsToStore = [...new Set([messageRef, seqRef].filter(Boolean))];
    if (refsToStore.length > 0 && mediaList.length > 0) {
      let mediaByRef = messageMediaStore.get(key);
      if (!mediaByRef) {
        mediaByRef = new Map();
        messageMediaStore.set(key, mediaByRef);
      }
      for (const ref of refsToStore) mediaByRef.set(ref, mediaList);
      // 防止无限增长：超过上限时删除最旧一条（Map 保持插入序）
      while (mediaByRef.size > MAX_MEDIA_STORE_PER_KEY) {
        const oldestKey = mediaByRef.keys().next().value;
        if (oldestKey === undefined) break;
        mediaByRef.delete(oldestKey);
      }
    }
    // 引用对象是机器人自己时，视为直接对 AI 说（即使当前文字没有 @/关键词）。
    // 因此必须先解析 quoteTargetIsSelf 再做空文本过滤，避免“只引用不附文”被漏掉。
    const quoteTargetIsSelf = await isQuoteTargetSelf(event.message ?? [], kind, id, event.self_id ?? selfUserId);
    if (!isSessionAllowedInCurrentMode(key)) {
      // 封闭模式只放行主人私聊；拒绝也要留审计（按会话限频，避免群消息刷屏）。
      if (currentMode === 'closed-agent' && auditOnce('closed-agent-deny', key, 60_000)) {
        auditOwner('closed-agent.access', {
          actor: auditActor(event.user_id, String(event.user_id) === String(cfg.ownerQQ ?? '')),
          rule: 'closed-agent',
          decision: 'deny',
          ok: false,
          errorCode: 'not-owner-private',
          ref: { session: key },
        });
      }
      return;
    }
    // 任何入站消息（含纯图片/表情/引用）都先记「谁在说话」，且必须在下面的空文本过滤之前：
    // 语音触发判定只认这条记录，漏记就等于给"换个人来喊"留了后门。
    {
      const isOwnerMsg = String(event.user_id) === String(cfg.ownerQQ ?? '');
      const now = Date.now();
      voiceLastSpeaker.set(String(key), { userId: String(event.user_id ?? ''), isOwner: isOwnerMsg, at: now });
      if (isOwnerMsg) voiceOwnerAt.set(String(key), now);
    }
    if (!plainContent && !quoteTargetIsSelf) return;
    const isOwner = String(event.user_id) === String(cfg.ownerQQ ?? '');
    // [localpatch:purpose-cooled-wire] 3g：主人私聊一开口，就把上一轮搭话从「待判冷」里划掉——
    // 单字敷衍判冷，其余算理睬。放在这里而不是记忆 inbox 那条路：纯图片/表情会被那条路挡在门外，
    // 而「回了一张图」显然不是晾着。
    if (isOwner && kind === 'private') noteOwnerReplyToPurpose(plainContent || textContent);
    // [localpatch:stage-pending-wire] 3e：主人回的是「1 留着 2 放了吧」这种表态吗？
    // 在记录/静默/命令等分支之前处理：她答应了「留着」就要真的留住，不能被后面的流程吞掉。
    // 解析不了（在聊别的）就返回 handled:false，消息完全照旧往下走——绝不吃消息。
    // [localpatch:stage-reply-gate] 2026-12-21：只有桥接真的问过主人（state.askedAt 在等答案窗口内）
    //   handleReply 才会认。3e 之后不攒批问主人 → 这里平时恒为 false：聊天里的「再看看」不会被当成表态。
    if (isOwner && kind === 'private') {
      try {
        const verdict = await stagePending.handleReply(plainContent || textContent);
        if (verdict?.handled) {
          if (verdict.reply) await sendToQQ(key, verdict.reply);
          appendActivity(`${key} [记忆表态] keep=${verdict.keep ?? 0} letGo=${verdict.letGo ?? 0}${verdict.failed ? ` 失败=${verdict.failed}` : ''}`);
          return;
        }
      } catch (error) {
        // 失败必须可见：记账坏了不能装作没发生，但也不能拦消息。
        try { appendBridgeLog(`[stage-pending] 表态处理失败（消息继续正常处理）：${error?.message ?? error}`); } catch {}
      }
    }
    // [localpatch:memory-intent-wire] 3d：自然语言表态——「这条留着」「忘了吧」「你还记得什么」。
    // 与上面的编号表态互补：编号回答优先（刚问过，序号无歧义），其余句子走意图识别。
    // 匹配不到目标就 handled:false，消息照常进入对话——绝不猜着动一条。
    // 盘点只在私聊答：长期层里可能有主人的私事，群里念出来等于公开日记。
    if (isOwner) {
      try {
        const verdict = await memoryIntentWire.handle(plainContent || textContent, { allowInventory: kind === 'private' });
        if (verdict?.handled) {
          if (verdict.reply) await sendToQQ(key, verdict.reply);
          appendActivity(`${key} [记忆意图] op=${verdict.op}${verdict.failed ? ' 失败' : ''}`);
          return;
        }
      } catch (error) {
        try { appendBridgeLog(`[memory-intent] 处理失败（消息继续正常处理）：${error?.message ?? error}`); } catch {}
      }
    }
    const displayName = kind === 'group'
      ? (event.sender?.card || event.sender?.nickname || String(event.user_id))
      : '私聊';
    // 记忆卡原料：在静默/审批/命令等分支之前记录，避免「主人说的话没进记忆」。
    noteSecretInInbound(key, plainContent || textContent, isOwner);
    recordMemoryInboxEvent({ key, kind, event, plainContent, textContent, isOwner, quoteTargetIsSelf });
    if (kind === 'group') {
      recordFishWindow(key, displayName, event.user_id, { isOwner });
    }
    const senderIsFish = Boolean(!isOwner && (isFishName(displayName, cfg.fishGuard)
      || cfg.fishGuard?.fishIds?.includes(String(event.user_id))));
    const roleState = readRoleState();

    // 若该会话有挂起的提问/审批，先当作回答处理（用当前消息自己的文字，不含引用原文）。
    // 审批只有管理员消息会被消费；群友消息不能因为“审批挂起”而被吞掉，应继续走正常处理。
    const p = pending.get(key);
    if (canConsumePending(p, isOwner)) {
      await handlePendingAnswer(p, plainContent, key, isOwner, String(event.user_id ?? ''), displayName);
      return;
    }
    // 带 [仅主人] 的提问 + 非主人：不消费、不回传答案、不吞消息，继续走正常群聊。
    if (p && p.kind === 'question' && p.ownerOnly === true && !isOwner && auditOnce('question-deny', key, 60_000)) {
      auditOwner('question.answer', {
        actor: auditActor(event.user_id, false),
        rule: 'ownerOnly',
        decision: 'deny',
        ok: false,
        errorCode: 'not-owner',
        ref: { session: key },
      });
    }

    // 静默模式：群友消息不投递给 agent（只记录）；管理员消息照常
    // 群里被刷屏的 # 短指令（#sl 等）：非主人、非 @/引用，直接不唤醒/不回复。
    // 不拦 owner，也不拦带明确指代的消息；普通话题标签（#B站#）不匹配。
    if (kind === 'group' && !isOwner && cfg.socialV2?.ignoreSpamCommands !== false
        && !quoteTargetIsSelf && !isDirectAddress(plainContent, event, kind)
        && isSpamCommandText(plainContent)) {
      if (logThrottled(`ignore-command:${key}`, 10 * 60_000, `[command-spam] 忽略 ${key} 的短指令：${plainContent.slice(0, 40)}`)) {
        appendActivity(`${key} [忽略指令] ${displayName}：${plainContent.slice(0, 80)}（同类 10 分钟内只记一次）`);
      }
      return;
    }

    if (roleState.mode === 'silent' && !isOwner) {
      appendActivity(`${key}（静默模式）群友 ${event.user_id}：${textContent.slice(0, 80)}`);
      log(`静默模式，忽略群友消息 ${key}`);
      return;
    }

    // 控制类话语：仅管理员（ownerQQ）可下达；群友触发直接拦截
    if (!isOwner && /进入角色扮演|退出角色扮演|切换角色|设置角色|改角色|换角色|关闭角色扮演|开启角色扮演/.test(plainContent)) {
      await sendToQQ(key, '角色切换仅管理员可在管理端操作，群内不支持。');
      return;
    }

    // 管理命令：仅管理员（ownerQQ）可用，且由桥接直接执行（硬性，不经过模型）
    if (plainContent.startsWith('/')) {
      if (!isOwner) {
        if (/^\/role\b/.test(plainContent)) {
          auditOwner('role.switch', {
            actor: auditActor(event.user_id, false),
            rule: 'ownerQQ',
            decision: 'deny',
            ok: false,
            errorCode: 'not-owner',
            ref: { session: key },
          });
        }
        await sendToQQ(key, '管理命令仅管理员可用。');
        return;
      }
      if (plainContent === '/reset' || plainContent === '/new') {
        const old = state.sessions[key];
        if (old) {
          sessionEpoch++;
          delete state.sessions[key];
          modelAppliedSessions.delete(old);
          modelAppliedKeys.delete(old);
          delete state.sessionPolicies[key];
          reverse.delete(old);
          collectors.delete(old);
          sendToolSucceededSessions.delete(old);
          pendingSendToolCalls.delete(old);
          v2TurnStartAt.delete(old);
          turnLeaseNoted.delete(old);
          toolCallNames.delete(old);
          social.silentTurns.delete(old);
          social.exitingSessions.delete(old);
          const pe = pending.get(key);
          if (pe) {
            clearTimeout(pe.timer);
            cancelPendingEntry(pe).catch(() => {});
          }
          pending.delete(key);
          queued.delete(key);
          queuedHintAt.delete(key);
          sessionPromises.delete(key);
          drainPromptQueue(key, '会话已重置');
          social.recentMessages.delete(key);
          messageMediaStore.delete(key);
          social.pendingSummaries.delete(key);
          social.states.delete(key);
          social.silentContext.delete(key);
          slangWindows.delete(key);
          slangExtractionCooldowns.delete(key);
          slangSubmitTimes.delete(key);
          cancelSocialTimers(key);
          clearSocialV2Timers(key);
          pendingWakeKeys.delete(key);
          wakeConfigUpdatedKeys.delete(key);
          markReadCalledKeys.delete(key);
          wakeConfigMissCount.delete(key);
          forgetAgentToken(key);
          socialV2.conversations.delete(key);
          seenForwardIds.delete(key);
          saveSocialV2State();
          saveState();
          // 与 retireSession 一致：先终止 DSH 侧排队的工作，再归档（归档只隐藏会话）。
          try { await withTimeout(api.stopSessionWork(old), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork'); }
          catch (error) { log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；请在 DSH 检查旧任务`); }
          try { await withTimeout(api.workspace.archiveSession({ sessionId: old }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession'); } catch {}
          await sendToQQ(key, '已重置会话，下次消息将开新上下文');
        }
        return;
      }
      if (plainContent === '/status') {
        const rs = readRoleState();
        await sendToQQ(key, `会话 ${state.sessions[key] ?? '未创建'}；白名单 ${allowed(kind, id, cfg) ? '通过' : '拦截'}；角色 ${rs.role ?? '无'}；模式 ${rs.mode}`);
        return;
      }
      if (plainContent === '/role' || plainContent.startsWith('/role ')) {
        const name = sanitizeRoleName(plainContent.slice(5).trim());
        if (!name || name === 'off' || name === 'clear') {
          writeRoleState(null, roleState.mode);
          auditOwner('role.switch', {
            actor: auditActor(event.user_id, true),
            rule: 'ownerQQ',
            decision: 'allow',
            ref: { session: key, role: '(clear)' },
          });
          await sendToQQ(key, '已清除角色，恢复正常人格。');
        } else {
          const roleFile = path.join(ROOT, 'roles', name + '.md');
          if (!fs.existsSync(roleFile)) {
            await sendToQQ(key, `角色「${name}」不存在。角色文件放 qq-bridge/roles/ 目录。`);
          } else {
            writeRoleState(name, roleState.mode);
            auditOwner('role.switch', {
              actor: auditActor(event.user_id, true),
              rule: 'ownerQQ',
              decision: 'allow',
              ref: { session: key, role: name },
            });
            await sendToQQ(key, `已切换角色：${name}。`);
          }
        }
        return;
      }
      if (plainContent === '/silent' || plainContent === '/quiet') {
        writeRoleState(roleState.role, 'silent');
        await sendToQQ(key, '已进入静默模式：群友消息不再回复，仅管理员可对话。');
        return;
      }
      if (plainContent === '/active' || plainContent === '/speak') {
        writeRoleState(roleState.role, 'active');
        await sendToQQ(key, '已退出静默模式，恢复正常回复。');
        return;
      }
      // 其余 / 开头内容照常发给 DSH（DSH 的斜杠命令原样执行，如 /model）
    }

    // 二代仿真模式（reserved2）：唤醒调度
    if (currentMode === 'reserved2') {
      if (kind === 'group' && cfg.fishGuard?.enabled !== false) {
        await ensureFishGroupName(id);
      }
      const sender = displayName;
      appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, event.message_id ?? event.msg_id ?? null, mediaList, event.user_id ?? null, extractForwardIds(event.message ?? []));
      // 二代同样收集群聊黑话学习素材（AI 自主提交之外，桥接仍自动提取高频陌生词）
      if (kind === 'group') feedSlangWindow(key, sender, plainContent);
      if (socialV2.paused) {
        appendActivity(`${key} [reserved2] AI 已暂停，消息仅入库不唤醒：${textContent.slice(0, 80)}`);
        return;
      }
      const st = getSocialV2State(key);
      const directed = !senderIsFish && (quoteTargetIsSelf || isDirectAddress(textContent, event, kind));
      // 鱼群保护：同一批 bot 同群时先闭嘴。只影响“自动参与群聊”，
      // 被直接叫到/管理员说话仍可回一句（规则可关）。
      const fish = evaluateConversationFishGuard(key, st, {
        directAddress: directed,
        isOwner,
      });
      if (fish.blocked) {
        appendActivity(`${key} [鱼群保护] 本轮不参与：${fishGuardReasonText(fish) || '保护冷却中'}`);
        log(`[鱼群保护] 跳过唤醒 ${key}：${fishGuardReasonText(fish) || '保护冷却中'}`);
        return;
      }
      if (fish.rawBlocked && fish.bypass) {
        st.fishGuardBypass = { at: Date.now(), until: fish.until, reason: fish.reason, direct: !isOwner, owner: isOwner };
        try { saveSocialV2State(); } catch {}
        if (isOwner && auditOnce('fish-bypass', key, 60_000)) {
          auditOwner('fish.bypass', {
            actor: auditActor(event.user_id, true),
            rule: 'ownerQQ',
            decision: 'allow',
            ref: { session: key },
          });
        }
      }
      // 对方又开口：上次的收尾记录保留，但标记为「已重开」（下次提示词会说是新的开始）。
      noteClosureReopenV2(key, st, {
        plain: plainContent, text: textContent,
        quoteSelf: quoteTargetIsSelf, directAddress: directed, media: mediaList,
      });
      if (!st.bootstrapSent) {
        st.bootstrapSent = true;
        saveSocialV2State();
        scheduleWakeV2(key, 'bootstrap');
      } else {
        const reason = evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf);
        if (reason) {
          // 收尾后的软冷却只压普通概率唤醒；@/名字/提问/关键词/指定成员/私聊照常醒。
          if (closureSuppressesWake(st.closure, reason, Date.now())) {
            appendActivity(`${key} [收尾] 冷却中，跳过 ${reason} 唤醒：${textContent.slice(0, 60)}`);
            log(`[收尾] ${key} 冷却中，跳过 ${reason} 唤醒`);
          } else {
            // 本地判断（免费漏斗）：命中也不一定值一轮模型。硬触发不拦，dryRun 只统计。
            const gate = evaluateLocalWakeFilterV2(key, st, reason, plainContent, directed, kind === 'private');
            if (gate.blocked && !gate.dryRun) {
              appendActivity(`${key} [本地判断] 拦下 ${reason}：${gate.label || gate.reason}`);
            } else {
              scheduleWakeV2(key, reason);
            }
          }
        }
      }
      appendActivity(`${key} [reserved2] 消息已入未读：${textContent.slice(0, 80)}`);
      return;
    }

    // 黑话学习素材：只从群聊普通消息进入滚动窗口（命令/角色控制语不学；只学当前消息自己的文字，不学引用原文）
    if (kind === 'group') {
      feedSlangWindow(key, event.sender?.card || event.sender?.nickname || String(event.user_id), plainContent);
    }

    // 鱼群保护：chat / reserved 模式也走同一套判定（reserved2 在下面的分支里单独拦）。
    if (kind === 'group' && !isOwner && cfg.fishGuard?.enabled !== false
        && (currentMode === 'chat' || currentMode === 'reserved')) {
      await ensureFishGroupName(id);
      const directed = !senderIsFish && (quoteTargetIsSelf || isDirectAddress(textContent, event, kind));
      const st = getSocialV2State(key);
      const fish = evaluateConversationFishGuard(key, st, {
        messages: fishChatWindows.get(key) ?? [],
        directAddress: directed,
        isOwner: false,
      });
      if (fish.blocked) {
        appendActivity(`${key} [鱼群保护] 本轮不参与：${fishGuardReasonText(fish) || '保护中'}`);
        log(`[鱼群保护] 跳过群聊回复 ${key}：${fishGuardReasonText(fish) || '保护中'}`);
        return;
      }
      // 2026-10-23 修：以前这里只放行“接收”，发送时 fishGuardSendBlock 会重新判一次；
      // chat / reserved 模式的 unread 可能已被读掉，直呼证据消失 → 又被硬拦。
      // 和 reserved2 一样落一个 10 分钟 bypass，发送时才能真的回那一句。
      if (fish.rawBlocked && fish.bypass) {
        st.fishGuardBypass = { at: Date.now(), until: fish.until, reason: fish.reason, direct: directed, owner: false };
        try { saveSocialV2State(); } catch {}
      }
    }

    // 角色扮演提示注入（仅注入给 agent，不影响群友之间的正常对话语义）
    const roleHint = currentRoleHint(key);

    // 最近聊天上下文：先取「当前消息之前」的窗口，再把当前消息记进窗口。
    const recentBlock = currentMode === 'chat' ? buildRecentChatBlock(key) : '';
    recordRecentChat(
      key,
      `${event.sender?.card || event.sender?.nickname || String(event.user_id)}(${String(event.user_id)})`,
      textContent
    );

    // 生物钟（chat 模式）：离线时只回应「明确叫它」的消息，其余只记录不接话。
    // 在线时行为和以前一样，照常回消息。
    if (currentMode === 'chat' && kind === 'group' && !isOwner && cfg.chat?.presence?.enabled !== false) {
      const st = presenceState(key);
      // 只要这条消息 @ 的是别人，就不算「叫醒我」——但**同时 @ 我**时仍然算。
      // self_id 缺失时回退 selfUserId，避免 SnowLuma 事件字段差异把 @ 全丢掉。
      const atState = atInfo(event?.message, [event?.self_id, selfUserId]);
      const called = atState.atSelf || (!atState.atOther && (quoteTargetIsSelf || isDirectAddress(textContent, event, kind)));
      if (called) {
        if (!st.online) log(`[生物钟] 被叫醒 ${key}`);
        wakePresence(key);
      } else if (!st.online) {
        appendActivity(`${key} [生物钟] 离线中，未接话：${textContent.slice(0, 50)}`);
        log(`[生物钟] 离线，跳过 ${key}（${plainContent.slice(0, 40)}）`);
        return;
      }
    }

    // 群聊「别人之间的对话」判定（chat 模式）：
    // 只有**明确指向别人**才算——@ 了别人，或者引用回复的是别人的消息。
    // 其余消息（包括普通闲聊、没叫名字的发言）一律正常回复，保持参与度。
    // 判定为「在跟别人说话」时，默认不插话，仅按概率附和；附和时提示它可以只输出 [SILENT]。
    // 关闭方式：config.json → chat.addressFilter.enabled = false
    let chimeInHint = '';
    if (currentMode === 'chat' && kind === 'group' && !isOwner && cfg.chat?.addressFilter?.enabled !== false) {
      const segs = Array.isArray(event?.message) ? event.message : [];
      const selfId = String(event?.self_id ?? '');
      const atOther = segs.some((seg) => {
        if (seg?.type !== 'at') return false;
        const qq = String(seg.data?.qq ?? '');
        return qq !== '' && qq !== 'all' && qq !== selfId;
      });
      const quotesOther = !quoteTargetIsSelf && String(textContent ?? '').includes('[引用');
      if (atOther || quotesOther) {
        const silenceP = Math.max(0, Math.min(1, Number(cfg.chat?.addressFilter?.silenceWhenAddressedToOther ?? 0.4)));
        const senderName = event.sender?.card || event.sender?.nickname || String(event.user_id);
        if (Math.random() < silenceP) {
          appendActivity(`${key} 别人之间在聊（@或引用别人），未接话：${textContent.slice(0, 60)}`);
          log(`群聊在叫别人，跳过 ${key}（${senderName}：${plainContent.slice(0, 40)}）`);
          return;
        }
        chimeInHint = '【注意：这条消息像是在跟另一个人说话（@ 或引用的是别人）。但如果结合上面的记录看，它其实是在说你（比如用「她」指你、或者在议论你），那就当成在跟你说话，正常回应。真没什么想附和的话，就只输出 [SILENT]，别抢话。】\n';
        log(`群聊在叫别人，随机附和 ${key}（${senderName}：${plainContent.slice(0, 40)}）`);
      }
    }

    // 合体插件：只把“真正进入正常处理的群消息”写进公开 feed。
    // 私信、命令、静默模式、审批回答都不会到这里；后续的隐私过滤在插件侧完成。
    if (kind === 'group' && plainContent && !plainContent.startsWith('/')) {
      appendPublicFeed({
        groupId: String(event.group_id ?? id),
        senderId: String(event.user_id ?? ''),
        senderName: String(event.sender?.card || event.sender?.nickname || event.user_id || ''),
        text: plainContent,
        isOwner,
      });
    }

    // 群聊里带发送者信息，私聊不用；角色提示注入到消息开头（agent 可见）；
    // 管理员消息带身份标记（供 agent 识别，但其权限仍受工具面硬限制）
    // 发送者后面必须带 QQ 号：人格卡里的「称呼表」是按 QQ 号映射的，
    // 只给昵称的话模型根本对不上号（曾出现「表里写 omm，实际却叫阿零」）。
    const senderLabel = `${event.sender?.card || event.sender?.nickname || String(event.user_id)}(${String(event.user_id)})`;
    // 群友提到 B 站 / 视频 / 某次看片时，按关键词从完整记忆里捞几条相关细节，
    // 和常驻的「B站记忆简报」互补：简报给身份和最近见闻，检索给具体那次。
    const biliRecall = cfg.biliBridge?.enabled && cfg.biliBridge?.memory?.enabled !== false
      ? biliMemory.recallBlock(textContent)
      : '';
    const promptText = recentBlock + (roleHint ? roleHint + '\n\n' : '') + (biliRecall ? biliRecall + '\n\n' : '') + chimeInHint
      + (isOwner ? ownerMessageTag() : '')
      + senderLabel + '：' + textContent
      + mediaHintFor(key, messageRef, mediaList);

    appendActivity(`${key} ${isOwner ? '管理员' : '群友'} ${event.sender?.nickname || event.user_id}：${textContent.slice(0, 80)}`);

    // 仿真群友模式：reserved 走状态机（观望/活跃/试探/退场）
    if (isSocialEnabled()) {
      const sender = kind === 'group' ? (event.sender?.card || event.sender?.nickname || String(event.user_id)) : '私聊';
      appendRecentMessage(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, mediaList, messageRef); // AI 始终感知
      const st = socialState(key);

      // 退场中：收尾发言发出前不再接话，新消息进入摘要
      if (st.phase === 'exiting') {
        appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
        log(`社交模式：${key} 退场中，新消息转入摘要`);
        return;
      }

      // 活跃超时：即使群里一直有人说话，到达随机上限后也主动收尾退场
      if (st.phase === 'active' && triggerActiveDurationExit(key, st, Date.now())) {
        appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
        log(`社交模式：${key} 活跃超时退场中，新消息转入摘要`);
        return;
      }

      // 活跃 / 试探中：有新消息 → 保持活跃（或从试探回到活跃）
      if (st.phase === 'active' || st.phase === 'probing') {
        st.phase = 'active';
        st.lastActiveMessageAt = Date.now();
        st.probeDeadline = 0;
        // 私聊：发给你就是叫你，直接即时投递，不等轮询、不参与沉默
        if (kind === 'private') {
          const biliRecall = cfg.biliBridge?.enabled && cfg.biliBridge?.memory?.enabled !== false
            ? biliMemory.recallBlock(textContent)
            : '';
          const promptText = `${roleHint ? roleHint + '\n\n' : ''}${biliRecall ? biliRecall + '\n\n' : ''}${isOwner ? ownerMessageTag() : ''}${textContent}${mediaHintFor(key, messageRef, mediaList)}`;
          scheduleSocialReply(
            key, promptText,
            Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
            Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
            '私聊即时回应',
            false,
            mediaList
          );
          log(`社交模式：${key} 私聊活跃中收到消息，即时投递`);
          return;
        }
        log(`社交模式：${key} 活跃中收到消息，等待批量检测`);
        return;
      }

      // 启动阶段（观望）：触发条件 ① 明确对 AI 说（含引用机器人自己） ② 普通消息小概率
      // 指向性判断只基于当前消息自己的文字，不把引用原文算作“在叫 AI”
      const direct = isDirectAddress(plainContent, event, kind) || quoteTargetIsSelf;
      const randomTrigger = Math.random() < Number(cfg.social?.triggerProbability ?? 0.15);
      if (!direct && !randomTrigger) {
        appendSummary(key, sender, textContent, plainContent, isOwner, mediaList, messageRef);
        log(`社交模式：观望中未触发 ${key}（${sender}：${plainContent.slice(0, 40)}）`);
        return;
      }

      // 触发成功：进入活跃，贴最近上下文 + 当前消息 + 人格（仅此一次），让 AI 回复
      enterActive(key);
      const roleHint = currentRoleHint(key);
      const currentLine = (isOwner && kind === 'private') ? `${ownerMessageTag()}${sender}：${textContent}` : `${sender}：${textContent}`;
      const directionHint = textContent.includes('[引用') ? DIRECTION_HINT + '\n' : '';
      const replyInstruction = direct
        ? `请回复消息。\n${directionHint}${SPACE_SPLIT_HINT}`
        : `请根据情况决定是否回复。如果不需要回应、想潜水/不接话，请只输出 ${SILENT_MARKER}；否则正常回复。\n${directionHint}${SPACE_SPLIT_HINT}`;
      const biliRecall = cfg.biliBridge?.enabled && cfg.biliBridge?.memory?.enabled !== false
        ? biliMemory.recallBlock(textContent)
        : '';
      const promptText = `${roleHint ? roleHint + '\n\n' : ''}${biliRecall ? biliRecall + '\n\n' : ''}【群聊上下文】\n${buildContextBlock(key)}\n【当前消息】${currentLine}${mediaHintFor(key, messageRef, mediaList)}\n\n${replyInstruction}`;
      if (isOwner && kind === 'private') {
        log(`社交模式：管理员私聊触发，立即投递 ${key}`);
        await deliverPrompt(key, promptText, { media: mediaList });
      } else {
        scheduleSocialReply(
          key, promptText,
          Number(cfg.social?.activeReplyDelayMinMs ?? 2000),
          Number(cfg.social?.activeReplyDelayMaxMs ?? 8000),
          '触发进入活跃',
          false,
          mediaList
        );
      }
      return;
    }

    // DSH 重启容错：DSH 不可用时消息入队（不丢），恢复后自动补投
    if (!dshReady) {
      const items = queued.get(key) ?? [];
      if (items.length >= QUEUE_MAX) {
        items.shift();
        log(`队列满（${QUEUE_MAX}），丢弃最旧消息 (${key})`);
      }
      items.push({ promptText, media: mediaList });
      queued.set(key, items);
      const now = Date.now();
      if ((queuedHintAt.get(key) ?? 0) + QUEUE_HINT_COOLDOWN_MS < now) {
        queuedHintAt.set(key, now);
        await sendToQQ(key, '⏳ 系统服务重启中，消息已排队，恢复后自动处理。');
      }
      log(`DSH 不可用，消息入队 (${key})`);
      return;
    }

    let sessionId;
    try {
      sessionId = await ensureSession(key);
    } catch (error) {
      if (String(error?.message ?? error).includes('会话创建期间已重置')) {
        enqueueForRetry(key, promptText, { media: mediaList });
        return;
      }
      throw error;
    }
    let content = [{ type: 'text', text: withSlangContext(promptText) }];
    if (Array.isArray(mediaList) && mediaList.length > 0) {
      const imageParts = await resolveMediaList(mediaList);
      content = [{ type: 'text', text: withSlangContext(promptText) }, ...imageParts];
    }
    if (!isCurrentSession(key, sessionId)) throw new Error('投递前会话已重置或权限已变化');
    const accepted = await api.sessions.prompt({
      sessionId,
      mode: 'queue',
      content
    });
    if (!accepted.result.ok) {
      const errText = `${accepted.result.error.code}: ${accepted.result.error.message}`;
      const safeErrText = shouldAuditKey(key) && SENSITIVE_RE.test(errText) ? '（含敏感信息，已隐藏）' : errText;
      await sendToQQ(key, `⚠️ 消息未被接受：${safeErrText}`);
      return;
    }
    if (accepted.result.value.command) {
      // 斜杠命令直接有结果，不走模型
      if (accepted.result.value.command.text) await auditAndSend(key, mdToPlain(accepted.result.value.command.text));
      return;
    }
    if (cfg.ackMessage && currentMode !== 'reserved2') await sendToQQ(key, cfg.ackMessage);
    log(`已投递 ${key}: ${promptText.slice(0, 80)}${promptText.length > 80 ? '…' : ''}`);
  }

  // 取消/拒绝一个挂起的提问或审批，并给 DSH 回执（超时、被新请求覆盖时使用）
  async function cancelPendingEntry(entry) {
    if (!entry) return;
    try {
      if (entry.kind === 'approval') {
        await withTimeout(api.respond({
          clientId: entry.clientId,
          eventId: entry.eventId,
          outcome: { kind: 'result', value: 'rejected' }
        }), 5000, '取消挂起回执');
        log(`已取消挂起审批（拒绝回执）: ${entry.eventId ?? entry.rpcId}`);
      } else if (entry.kind === 'question') {
        await withTimeout(api.respond({
          clientId: entry.clientId,
          eventId: entry.eventId,
          outcome: { kind: 'result', value: { answers: [] } }
        }), 5000, '取消挂起回执');
        log(`已取消挂起提问（空答案回执）: ${entry.eventId ?? entry.rpcId}`);
      }
    } catch (error) {
      log('取消挂起请求回执失败:', error?.message ?? error);
    }
  }

  // 回答挂起的提问/审批
  async function handlePendingAnswer(p, answerText, key, isOwner = false, senderId = '', senderName = '') {
    if (p.kind === 'question') {
      // 防御：owner-only 的提问即使被调用也拒绝（正常路径在消费点已经拦住）。
      if (p.ownerOnly === true && !isOwner) return;
      const answers = buildQuestionAnswers(p, answerText, { isOwner, sender: senderName });
      try {
        const receipt = await api.respond({
          clientId: p.clientId,
          eventId: p.eventId,
          outcome: { kind: 'result', value: { answers } }
        });
        log(`已回答提问 (${key}):`, receipt);
        auditOwner('question.answer', {
          actor: auditActor(senderId, isOwner),
          rule: p.ownerOnly === true ? 'ownerOnly' : 'anyone',
          decision: 'allow',
          ref: { session: key },
        });
        // 只有回执成功才移除挂起，且必须仍是同一个挂起（防止期间被新请求覆盖）
        if (pending.get(key) === p) pending.delete(key);
      } catch (error) {
        log('回答问题失败（保留挂起以便重试）:', error.message);
        await sendToQQ(key, '⚠️ 回答提交失败，请再回复一次。');
      }
      return;
    }
    if (p.kind === 'approval') {
      if (!isOwner) {
        await sendToQQ(key, '审批仅管理员可操作');
        return;
      }
      const t = answerText.trim().toLowerCase();
      let outcome = null;
      for (const w of APPROVE_WORDS) if (t === w) outcome = 'allowed-once';
      for (const w of REJECT_WORDS) if (t === w) outcome = 'rejected';
      if (!outcome) {
        await sendToQQ(key, '请回复「通过」或「拒绝」来决定这个审批');
        return;
      }
      try {
        const receipt = await api.respond({
          clientId: p.clientId,
          eventId: p.eventId,
          outcome: { kind: 'result', value: outcome }
        });
        log(`已处理审批 (${key}): ${outcome}`, receipt);
        await sendToQQ(key, outcome === 'allowed-once' ? '✅ 已通过审批' : '❌ 已拒绝审批');
        auditOwner('approval.answer', {
          actor: auditActor(senderId, isOwner),
          rule: 'ownerQQ',
          decision: outcome === 'allowed-once' ? 'allow' : 'deny',
          ref: { session: key, approvalId: p.approvalId ?? '' },
        });
        // 只有回执成功才移除挂起，且必须仍是同一个挂起（防止期间被新请求覆盖）
        if (pending.get(key) === p) pending.delete(key);
      } catch (error) {
        log('处理审批失败（保留挂起以便重试）:', error.message);
        await sendToQQ(key, '⚠️ 审批回执提交失败，请再回复一次「通过」或「拒绝」。');
      }
      return;
    }
  }

  // 二代拍一拍（notify/poke）事件处理：写入消息流并按需唤醒。
  async function handlePokeNotice(event) {
    if (!event || event.sub_type !== 'poke') return;
    const selfId = event.self_id;
    const groupId = event.group_id ?? event.groupId ?? null;
    const senderIdRaw = event.sender_id ?? event.user_id ?? event.sender?.user_id ?? null;
    const targetIdRaw = event.target_id ?? event.targetId ?? null;
    const senderId = senderIdRaw != null ? String(senderIdRaw) : '';
    const targetId = targetIdRaw != null ? String(targetIdRaw) : '';
    // 自己发出的拍一拍不回灌给 AI（避免把“我拍了别人”当成群友事件）。
    if (senderId && selfId != null && String(senderId) === String(selfId)) return;
    let key;
    let kind;
    let id;
    if (groupId != null) {
      kind = 'group';
      id = String(groupId);
      key = convKey('group', id);
    } else {
      kind = 'private';
      const peer = event.user_id ?? senderId;
      if (!peer) return;
      id = String(peer);
      key = convKey('private', id);
    }
    if (!modeAllowed(key, kind, id, cfg, currentMode)) return;
    // 黑名单用户拍一拍也不响应：否则「戳一下」就成了绕过 deny.users 的唤醒通道。
    if (senderBlocked(senderId, cfg.deny?.users)
      || (kind === 'private' && senderBlocked(id, cfg.deny?.users))) {
      appendActivity(`${key} [黑名单] 忽略拍一拍 ${senderId || id}（deny.users）`);
      log(`[黑名单] 忽略 ${key} 的拍一拍（来自 ${senderId || id}，deny.users）`);
      return;
    }
    if (currentMode !== 'reserved2') {
      appendActivity(`${key} 收到拍一拍事件（非 reserved2，仅记录）：${senderId} -> ${targetId}`);
      return;
    }
    let sender = senderId;
    if (kind === 'group' && senderId) {
      try {
        sender = await resolveGroupMemberName(Number(id), senderId) || senderId;
      } catch {}
    }
    const targetIsSelf = !!targetId && selfId != null && String(targetId) === String(selfId);
    const isOwner = String(senderId) === String(cfg.ownerQQ ?? '');
    const msg = appendSocialV2Poke(key, {
      sender,
      userId: senderId || null,
      targetId: targetId || null,
      targetIsSelf,
      isOwner,
      groupId: groupId != null ? String(groupId) : null,
      action: event.action,
      suffix: event.suffix
    });
    appendActivity(`${key} 拍一拍事件：${msg.text.slice(0, 80)}`);
    if (currentMode !== 'reserved2') return;
    if (socialV2.paused) return;
    const st = getSocialV2State(key);
    if (!st.bootstrapSent) {
      st.bootstrapSent = true;
      saveSocialV2State();
      scheduleWakeV2(key, 'bootstrap');
    } else if (st.wakeConfig?.triggers?.poke) {
      scheduleWakeV2(key, 'poke');
    }
  }

  async function registerPending(key, entry) {
    const existing = pending.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      pending.delete(key);
      log(`新挂起请求覆盖旧请求 (${key})`);
      cancelPendingEntry(existing).catch(() => {});
    }
    const timer = setTimeout(() => {
      if (pending.get(key) === entry) {
        pending.delete(key);
        log(`挂起请求超时 (${key})`);
        cancelPendingEntry(entry).catch(() => {});
        sendToQQ(key, '⏰ 等待回答超时，已取消该请求');
      }
    }, cfg.questionTimeoutMs);
    entry.timer = timer;
    // [仅主人] 是模型写的分类标记，只用于**收窄**谁能回答，绝不作为任何授权凭证。
    if (entry.kind === 'question') entry.ownerOnly = isOwnerOnlyFrame(entry.questions);
    pending.set(key, entry);
  }

  // DSH 事件流 → QQ

  /**
   * 把一条 session/event 喂给该会话的 turn collector，并维护 collectors 的生命周期。
   *
   * 两条不变量（都曾被真实故障踩过）：
   *   ① 只为 turn/start 建 collector —— 任何事件都建的话，一条重连后补发的
   *      assistant/message 就会留下永不结束的空 collector，而「会话是否繁忙」正是按
   *      collectors.has() 判断的 ⇒ 这个会话从此再也收不到唤醒；
   *   ② turn/end 即使没有匹配的 turn/start（重连快照没带上）也要清掉已成空壳的
   *      collector，否则同样会永久繁忙。
   */
  function trackTurnEvent(sessionId, event) {
    let collector = collectors.get(sessionId);
    if (!collector && event?.type === 'turn/start') {
      collector = createTurnCollector();
      collectors.set(sessionId, collector);
    }
    const ended = collector ? collector.push(event) : null;
    if (ended) {
      // 回合正常收尾：collector 立刻释放。v2TurnStartAt 留给调用方（无行动判定要用它），
      // 调用方在 `if (ended)` 分支里用完再删。
      collectors.delete(sessionId);
    } else if (event?.type === 'turn/end' && (!collector || collector.size?.() === 0)) {
      collectors.delete(sessionId);
      v2TurnStartAt.delete(sessionId);
      turnLeaseNoted.delete(sessionId);
    }
    return { collector, ended };
  }

  // ── 回合安全控制器（L3 止血）─────────────────────────────────────────────
  // 只做两件事：步数、同一工具错误重复。
  // 单轮费用上限还没接价格表；先不做“看起来有、实际不准”的假上限。
  function recordTurnStop(sessionId, key, stop) {
    if (!stop) return;
    const code = String(stop.code ?? 'TURN_ABORTED');
    const kind = code === 'TURN_BUDGET_EXHAUSTED' ? 'cost' : 'fault';
    const impact = code === 'TURN_BUDGET_EXHAUSTED'
      ? '回合进行中每日额度已耗尽；继续调用会继续产生费用。'
      : code === 'TURN_REPEATED_TOOL_ERROR'
        ? '同一工具和错误反复出现，模型可能陷入重试循环；本轮已停止。'
        : '单轮工具步数超过上限，任务可能已失控；本轮已停止。';
    gateEvents.record({
      gate: 'turn-guard',
      kind,
      event: code,
      action: 'stopped',
      subject: { session: sessionId, key },
      reason: { code, message: stop.reason },
      impact,
      recommendation: '检查 QQ 预设/第三方插件与额度设置；修复后再开新回合。',
      confidence: 'confirmed',
      dedupeKey: `turn-guard:${code}:${sessionId}`,
      evidence: stop.evidence ?? {},
    });
    log(`⛔ 回合止血 ${key || sessionId}：${stop.reason}`);
    void (async () => {
      try { await api.cancelTurn(sessionId); }
      catch (error) { log(`⚠️ 取消回合失败 ${key || sessionId}：${error?.message ?? error}`); }
      if (!key) return;
      try {
        await sendToQQ(key, `【CoreEcho】本轮已停止，避免继续消耗：${stop.reason}。修复后回复「继续」可开新回合；详情见设置 → 诊断。`);
      } catch (error) {
        log(`⚠️ 回合止血通知发送失败 ${key}：${error?.message ?? error}`);
      }
    })();
  }

  /** 处理一条会话事件；返回 true 表示本回合已停止，调用方应跳过后续处理。 */
  function guardTurnEvent(sessionId, key, event) {
    if (!sessionId || !key) return false;
    const type = event?.type;
    if (type === 'turn/start') {
      turnGuard.begin(sessionId, key);
      return false;
    }
    if (type === 'turn/end') {
      turnGuard.end(sessionId);
      return false;
    }

    const state = turnGuard.get(sessionId);
    if (!state) return false;

    let stop = null;
    if (type === 'tool/call') {
      stop = turnGuard.noteStep(sessionId);
    } else if (type === 'tool/result') {
      const callId = event.data?.message?.source?.callId;
      const toolName = callId != null ? (toolCallNames.get(sessionId)?.get(String(callId)) ?? '') : '';
      const resultBlock = event.data?.message?.content?.[0];
      const resultError = event.data?.message?.isError === true || resultBlock?.isError === true;
      if (resultError) {
        const errorText = String(resultBlock?.text ?? resultBlock?.error ?? event.data?.message?.error ?? '');
        stop = turnGuard.noteToolError(sessionId, toolName, errorText);
      }
    }
    if (stop) {
      recordTurnStop(sessionId, key, stop);
      return true;
    }
    return false;
  }

  async function pumpMux() {
    // 事件流重连退避：DSH 侧流被立刻关闭时（例如版本不兼容，见 issue #34），
    // 固定 3 秒重连会以每分钟 20 行的速度刷屏，真正有用的错误反而被淹没。
    let retryMs = 3000;
    let failureStreak = 0;
    let snapshotNoticeLogged = false;
    let lastPortHealAt = 0;
    for (;;) {
      let framesThisStream = 0;
      try {
        log('连接 DSH 事件流…');
        const stream = api.events.mux({});
        if (api.eventTransport === 'snapshot' && !snapshotNoticeLogged) {
          snapshotNoticeLogged = true;
          log('⚠️ 宿主没有 /api/remote.mux，已降级为 /api/events 快照轮询：事件最多延迟约 1.5 秒；审批/提问若不在快照里仍可能收不到。');
        }
        for await (const envelope of stream) {
          framesThisStream += 1;
          const frame = envelope.payload;
          // 会话开场快照：只喂 token 账本。它含**历史** turn/end，绝不能让它们走
          // session/event 通道 —— 否则桥接会把早已结束的回合当成新回合去发 QQ 回复。
          if (frame.type === 'session/snapshot') {
            recordSessionSnapshot(frame.sessionId, frame.snapshot);
            continue;
          }
          if (frame.type === 'session/event') {
            // Token 记账放在最前面：无论会话是否仍属当前模式/是否学习会话，
            // 花掉的钱都是真的，都必须入账（归属由 resolveKey 决定）。
            recordSessionUsage(frame.sessionId, frame.event);
            const key = reverse.get(frame.sessionId);
            if (key) {
              try {
                const wakeId = sessionWakeIds.get(frame.sessionId) ?? '';
                const characterId = sessionCharacterIds.get(frame.sessionId) ?? '';
                contextTelemetry.ingestEvent({ id: frame.sessionId }, frame.event, { wakeId, key, characterId });
                if (frame.event.type === 'turn/end') {
                  sessionWakeIds.delete(frame.sessionId);
                  sessionCharacterIds.delete(frame.sessionId);
                }
              } catch {}
            }
            if (key && guardTurnEvent(frame.sessionId, key, frame.event)) continue;
            if (!key) {
              // 黑话学习会话：只收集 turn，不发送 QQ，并唤醒等待中的学习任务。
              if (learnerSessions.has(frame.sessionId)) {
                // 与主 collector 同样的道理（issue #26 的补充）：**只有 turn/start 才建** collector。
                // 迟到事件（session/end-seed、session/title、model/selection…）不会有 turn/end，
                // 若在这里顺手建一个，它会永远留在 learnerCollectors 里并吞掉后续 turn 事件，
                // 等待者要么拿不到结果、要么拿到错位的文本。
                let learnerCollector = learnerCollectors.get(frame.sessionId) ?? null;
                if (!learnerCollector && frame.event.type === 'turn/start') {
                  learnerCollector = createTurnCollector({ tolerantStart: true });
                  learnerCollectors.set(frame.sessionId, learnerCollector);
                }
                // 兼容重连快照/事件顺序：只要还有学习 waiter，assistant/message 或 turn/end
                // 本身就是充分证据，不能因为缺 turn/start 就让 waiter 空等 120 秒。
                if (!learnerCollector
                  && learnerWaiters.has(frame.sessionId)
                  && (frame.event.type === 'assistant/message' || frame.event.type === 'turn/end')) {
                  learnerCollector = createTurnCollector({ tolerantStart: true });
                  learnerCollectors.set(frame.sessionId, learnerCollector);
                }
                const learnerEnded = learnerCollector ? learnerCollector.push(frame.event) : null;
                if (learnerEnded) {
                  learnerCollectors.delete(frame.sessionId);
                  const waiters = learnerWaiters.get(frame.sessionId) ?? [];
                  const waiter = waiters.shift();
                  if (waiters.length === 0) learnerWaiters.delete(frame.sessionId);
                  if (waiter) {
                    clearTimeout(waiter.timer);
                    if (learnerEnded.reason.kind === 'completed' && learnerEnded.text.trim()) {
                      waiter.resolve(learnerEnded.text);
                    } else {
                      waiter.reject(new Error(`学习会话 turn 未正常完成：${learnerEnded.reason.kind}`));
                    }
                  }
                  // 旧学习会话 turn 结束后从集合移除，避免残留
                  if (frame.sessionId !== slangLearnerSessionId) learnerSessions.delete(frame.sessionId);
                }
              }
              continue;
            }
            // 追踪当前 turn 是否成功调用过 MCP 发送类工具：
            if (!isCurrentSession(key, frame.sessionId)) continue;
            // 只有“发送成功”才跳过自动转发；如果工具调用失败，仍允许 AI 的文本正常发出。
            if (frame.event.type === 'turn/start') {
              sendToolSucceededSessions.delete(frame.sessionId);
              pendingSendToolCalls.delete(frame.sessionId);
              reviewWriteCallArgs.delete(frame.sessionId);
              v2TurnStartAt.set(frame.sessionId, Date.now());
              turnLeaseNoted.delete(frame.sessionId);
              // [localpatch:review-round] 整理轮开始：发起回合自己结束不算，这一轮才算。
              // 排队到真正开始之间，发起整理的普通回合里被拦下的话要留到整理轮收尾，
              // 所以只有「此刻没有整理轮」时才清空暂存。
              if (currentMode === 'reserved2' && key) {
                const roundSt = socialV2.conversations.get(canonicalV2Key(key));
                if (isReviewRoundActiveV2(roundSt) && !(Number(roundSt.reviewRoundStartedAt) > 0)) {
                  roundSt.reviewRoundStartedAt = Date.now();
                  try { saveSocialV2State(); } catch {}
                  log(`[review-round] ${key} 整理轮开始（${roundSt.reviewRoundSource || 'self'}）`);
                } else if (!isReviewRoundActiveV2(roundSt)) {
                  reviewRoundBlockedSpeech.delete(frame.sessionId);
                }
              } else {
                reviewRoundBlockedSpeech.delete(frame.sessionId);
              }
            }
            if (frame.event.type === 'tool/call') {
              const toolName = String(frame.event.data?.name ?? '');
              const callId = frame.event.data?.callId;
              const args = sanitizeToolArgs(frame.event.data?.arguments ?? frame.event.data?.input ?? frame.event.data);
              appendToolLog({ type: 'call', time: new Date().toISOString(), key, sessionId: frame.sessionId, tool: toolName, args });
              if (callId != null) {
                // 整理轮对 QQ 不可见：她试发的那句话先记下来，回合结束再送回当前 DSH 会话。
                // 从 review_start 排上队起就算轮内（发起回合此时 reviewRoundStartedAt 仍是 0）。
                if (isSendToolName(toolName) || isReviewSpeechToolNameV2(toolName)) {
                  rememberReviewBlockedSpeechV2(key, frame.sessionId, toolName, frame.event.data?.arguments ?? frame.event.data?.input ?? frame.event.data);
                }
                if (isSendToolName(toolName)) {
                  let pending = pendingSendToolCalls.get(frame.sessionId);
                  if (!pending) {
                    pending = new Set();
                    pendingSendToolCalls.set(frame.sessionId, pending);
                  }
                  pending.add(callId);
                }
                let nameMap = toolCallNames.get(frame.sessionId);
                if (!nameMap) {
                  nameMap = new Map();
                  toolCallNames.set(frame.sessionId, nameMap);
                }
                nameMap.set(String(callId), toolName);
                if (isReviewWriteToolName(toolName)) {
                  let argMap = reviewWriteCallArgs.get(frame.sessionId);
                  if (!argMap) {
                    argMap = new Map();
                    reviewWriteCallArgs.set(frame.sessionId, argMap);
                  }
                  argMap.set(String(callId), { ...parseReviewWriteArgs(frame.event.data?.arguments ?? frame.event.data?.input ?? frame.event.data), reviewMemoryDir: activeMemoryPaths().dir });
                }
              }
            }
            if (frame.event.type === 'tool/result') {
              const callId = frame.event.data?.message?.source?.callId;
              const toolName = callId != null ? (toolCallNames.get(frame.sessionId)?.get(String(callId)) ?? '') : '';
              const resultBlock = frame.event.data?.message?.content?.[0];
              const resultError = frame.event.data?.message?.isError === true || resultBlock?.isError === true;
              const errorText = resultError ? String(resultBlock?.text ?? resultBlock?.error ?? frame.event.data?.message?.error ?? '') : '';
              appendToolLog({
                type: 'result',
                time: new Date().toISOString(),
                key,
                sessionId: frame.sessionId,
                tool: toolName,
                ok: !resultError,
                error: errorText ? sanitizeToolArgs(errorText) : null
              });
              // [localpatch:memory-choice] 她在这段候决期里成功写了记忆锚点：分岔落定到「写了」，
              //   这段原文不能再作为普通记忆进感时。
              if (!resultError && key && currentMode === 'reserved2' && isReviewWriteToolName(toolName)) {
                try {
                  completeReviewWriteV2(key, frame.sessionId, callId, resultBlock);
                } catch (error) {
                  log(`[memory-hold] ${key} 记录记忆锚点后落定分岔异常：${error?.message ?? error}`);
                }
              }
              if (callId != null) {
                const reviewArgMap = reviewWriteCallArgs.get(frame.sessionId);
                if (reviewArgMap) {
                  reviewArgMap.delete(String(callId));
                  if (reviewArgMap.size === 0) reviewWriteCallArgs.delete(frame.sessionId);
                }
                toolCallNames.get(frame.sessionId)?.delete(String(callId));
                const pending = pendingSendToolCalls.get(frame.sessionId);
                if (pending?.has(callId)) {
                  pending.delete(callId);
                  if (pending.size === 0) pendingSendToolCalls.delete(frame.sessionId);
                  if (!resultError) {
                    sendToolSucceededSessions.add(frame.sessionId);
                  }
                }
              }
            }
            // collector 生命周期见 trackTurnEvent()：只为 turn/start 建、空壳 turn/end 即清。
            const { ended } = trackTurnEvent(frame.sessionId, frame.event);
            if (ended) {
              // reserved2 无行动兜底：普通唤醒回合若既没发消息、也没 mark_read / set_wake_config，
              // 则累计 noActionCount；达到阈值后自动重置 WakeConfig，避免 AI 卡死。
              const silentQueueNow = social.silentTurns.get(frame.sessionId) ?? [];
              const isSilentTurn = silentQueueNow.length > 0;
              if (currentMode === 'reserved2' && key && !isSilentTurn) {
                const st = getSocialV2State(key);
                const turnStart = v2TurnStartAt.get(frame.sessionId) ?? 0;
                const sendToolHit = sendToolSucceededSessions.has(frame.sessionId);
                // turn/start 丢了（重连后由快照补发的回合）就无从判断「这一轮有没有行动」：
                // 此时记 miss 会冤枉 AI，连续 3 次就把 AI 自己设的唤醒配置重置成默认值。
                if (turnStart > 0 || sendToolHit) {
                  const actionTaken = sendToolHit || (turnStart > 0 && st.lastActionAt >= turnStart);
                  if (actionTaken) {
                    st.wakeConfig.noActionCount = 0;
                  } else {
                    st.wakeConfig.noActionCount = (st.wakeConfig.noActionCount || 0) + 1;
                    const limit = Number(cfg.socialV2?.wake?.noActionLimit) || 3;
                    if (st.wakeConfig.noActionCount >= limit) {
                      log(`[reserved2] ${key} 连续 ${st.wakeConfig.noActionCount} 次唤醒无行动，重置唤醒配置`);
                      resetWakeConfigV2(st);
                      st.bootstrapSent = true;
                      st.wakeConfig.noActionCount = 0;
                    }
                  }
                  saveSocialV2State();
                } else {
                  log(`[reserved2] ${key} 回合结束但缺少 turn/start（重连补发），跳过无行动计数`);
                }
              }
              v2TurnStartAt.delete(frame.sessionId);
              collectors.delete(frame.sessionId);
              turnLeaseNoted.delete(frame.sessionId);
              const sendToolSucceeded = sendToolSucceededSessions.has(frame.sessionId);
              const reviewBlockedSpeech = (reviewRoundBlockedSpeech.get(frame.sessionId) ?? []).slice();
              sendToolSucceededSessions.delete(frame.sessionId);
              pendingSendToolCalls.delete(frame.sessionId);
              reviewWriteCallArgs.delete(frame.sessionId);
              toolCallNames.delete(frame.sessionId);
              // [localpatch:review-round] 整理轮（含发起它的那个普通回合）结束：对 QQ 什么都不发；
              // 只有真正的整理轮结束才落定记忆分岔（写了 review_write 已提前落定，不写则进普通记忆）。
              if (currentMode === 'reserved2' && key) {
                const roundSt = socialV2.conversations.get(canonicalV2Key(key));
                if (isReviewRoundActiveV2(roundSt)) {
                  const roundStarted = Number(roundSt.reviewRoundStartedAt) || 0;
                  if (roundStarted > 0) {
                    // 已经取走这轮攒下的发言，后头不再需要这份暂存。
                    reviewRoundBlockedSpeech.delete(frame.sessionId);
                    roundSt.reviewRoundEndedAt = Date.now();
                    roundSt.reviewRoundStartedAt = 0;
                    try {
                      if (isMemoryChoicePendingV2(roundSt)) {
                        resolveMemoryChoiceV2(key, roundSt, { written: false, reason: 'review-round-turn-end' });
                      }
                    } catch (error) {
                      log(`[review-round] ${key} 整理轮结束落定分岔异常：${error?.message ?? error}`);
                    }
                    saveSocialV2State();
                    log(`[review-round] ${key} 整理轮结束（${roundSt.reviewRoundSource || 'self'}），已静默收尾`);
                    try { replayPendingWakeReasonsV2(key); } catch {}
                    // 她在这轮里还想说的话（被拦下的 QQ 发言 + 回合收尾留下的文字）作为文字送回当前会话。
                    const endedSpeech = String(ended.text ?? '').trim();
                    const speechParts = [...reviewBlockedSpeech];
                    if (endedSpeech && !isSilentMarker(endedSpeech)) speechParts.push(endedSpeech);
                    const reviewSpeech = [...new Set(speechParts.map((s) => String(s ?? '').trim()).filter(Boolean))]
                      .join('\n').slice(0, 8000);
                    if (reviewSpeech) {
                      const targetSession = String(roundSt.reviewRoundSessionId || frame.sessionId || '');
                      void deliverReviewRoundSpeechV2(key, targetSession, reviewSpeech);
                    }
                  } else {
                    log(`[review-round] ${key} 发起整理轮的回合结束，整理轮仍在排队；不转发 QQ`);
                  }
                  continue;
                }
              }
              // 走到这里的回合不是整理轮（或整理轮已结束）：清掉可能残留的整理轮暂存。
              reviewRoundBlockedSpeech.delete(frame.sessionId);
              // 目的机制：先把「这一枪到底发没发 / 她写了什么目的」记下来，再走正常收尾。
              try { notePurposeTurnEnded(frame.sessionId, ended, sendToolSucceeded); } catch (error) {
                log(`[目的] 回合回执异常：${error?.message ?? error}`);
              }
              // 标记本次 turn 是否为“活跃超时退场”发言（用于准确回到观望，避免把旧回复误判为退场）
              const isFarewell = social.exitingSessions.has(frame.sessionId);
              if (isFarewell) social.exitingSessions.delete(frame.sessionId);
              // 摘要投喂触发的 turn：回复静默（不发送到 QQ）。
              // 用 FIFO 时间戳队列 + 超时回收，避免计数残留吞掉后续正常回复。
              const silentQueue = social.silentTurns.get(frame.sessionId) ?? [];
              const silentNow = Date.now();
              while (silentQueue.length && silentNow - silentQueue[0].ts > SILENT_TURN_TIMEOUT_MS) silentQueue.shift();
              if (silentQueue.length > 0) {
                silentQueue.shift();
                if (silentQueue.length > 0) social.silentTurns.set(frame.sessionId, silentQueue);
                else social.silentTurns.delete(frame.sessionId);
                log(`摘要投喂 turn 结束，静默 (${key})`);
                continue;
              }
              // [localpatch:memory-choice] 提示真的摆给她看过、这一轮结束仍没写 review_write：按「没写」落定，
              //   冻结的原文才进入普通记忆（感时层）。没展示过的提示不受别的回合影响。
              if (currentMode === 'reserved2' && key) {
                try { maybeResolveMemoryChoiceAtTurnEndV2(key); } catch (error) {
                  log(`[memory-hold] ${key} 回合结束落定记忆锚点分岔异常：${error?.message ?? error}`);
                }
              }
              // reserved2 防遗忘：每次唤醒回合结束时，若 AI 没有调用 qq_set_wake_config 设置下一次唤醒条件，
              // 则发送提醒；连续未设置达到上限后重置为默认唤醒配置。静默/后台提醒回合已在上方 continue，不触发。
              if (pendingWakeKeys.has(key)) {
                pendingWakeKeys.delete(key);
                disarmPendingWakeLease(key);
                if (wakeConfigUpdatedKeys.has(key) || markReadCalledKeys.has(key)) {
                  ensureWakeableV2(getSocialV2State(key), { key });
                  wakeConfigUpdatedKeys.delete(key);
                  markReadCalledKeys.delete(key);
                  wakeConfigMissCount.delete(key);
                } else {
                  const currentMiss = (wakeConfigMissCount.get(key) ?? 0) + 1;
                  const maxReminders = Number(cfg.socialV2?.wake?.maxWakeConfigReminders) || 2;
                  if (currentMiss < maxReminders) {
                    wakeConfigMissCount.set(key, currentMiss);
                    pendingWakeKeys.add(key);
                    armPendingWakeLease(key);
                    // 提示词里带着 agentToken，必须先做掉待决的会话滚动（见 rollPendingSessionV2 注释）。
                    rollPendingSessionV2(key);
                    deliverPrompt(key, buildWakeReminderPromptV2(key)).then((result) => {
                      if (result && result.ok === false) {
                        pendingWakeKeys.delete(key);
                        disarmPendingWakeLease(key);
                      }
                    }).catch((error) => {
                      pendingWakeKeys.delete(key);
                      disarmPendingWakeLease(key);
                      log(`[reserved2] ${key} 唤醒提醒投递失败: ${error?.message ?? error}`);
                    });
                    log(`[reserved2] ${key} 未设置唤醒条件，发送提醒 (${currentMiss}/${maxReminders})`);
                  } else {
                    const st = getSocialV2State(key);
                    resetWakeConfigV2(st);
                    saveSocialV2State();
                    log(`[reserved2] ${key} 连续未设置唤醒条件，已重置为默认唤醒配置`);
                  }
                }
              }
              // 繁忙期间被暂存的唤醒原因：当前 turn 结束后补一次（定时器类与消息类语义不同，
              // 详见 replayPendingWakeReasonsV2 的注释）。
              replayPendingWakeReasonsV2(key);
              if (ended.reason.kind === 'completed' && ended.text.trim()) {
                const plain = mdToPlain(ended.text);
                // [localpatch:ask-api] 有人在等这一轮的文本（语音问答）：立刻交回去
                {
                  const waiter = askWaiters.get(key);
                  if (waiter) {
                    askWaiters.delete(key);
                    try { clearTimeout(waiter.timer); } catch {}
                    try { waiter.resolve(plain); } catch {}
                  }
                }
                // 纯 Markdown/空白输出按“无文本”处理，避免后续 planSocialTimeline 拿空串崩溃。
                if (!plain.trim()) {
                  log(`agent 回复为空（仅格式/空白）(${key})`);
                  if (isFarewell) {
                    const st = socialState(key);
                    if (st.phase === 'exiting') {
                      st.phase = 'idle';
                      st.activeDeadlineAt = 0;
                      st.activeExitAt = 0;
                      log(`社交模式：${key} 空退场回合，回到观望`);
                    }
                  }
                  continue;
                }
                // 社交模式静默标记：AI 主动选择“潜水/不接话”，不发送到 QQ
                if (isSilentMarker(plain)) {
                  // 主动搭话回合选择了沉默 → 别再让 @ 挂到后面的普通回复上
                  pendingProactiveAt.delete(key);
                  log(`社交模式：AI 选择静默（${SILENT_MARKER}）(${key})`);
                  if (isFarewell) {
                    const st = socialState(key);
                    if (st.phase === 'exiting') {
                      st.phase = 'idle';
                      st.activeDeadlineAt = 0;
                      st.activeExitAt = 0;
                      log(`社交模式：${key} 退场选择静默，回到观望`);
                    }
                  }
                  continue;
                }
                // 本回合已经通过 MCP 发送工具成功发出消息：跳过自动转发，避免重复发送。
                if (sendToolSucceeded) {
                  log(`工具已发送消息，跳过自动转发 (${key})`);
                  if (isFarewell) {
                    const st = socialState(key);
                    if (st.phase === 'exiting') {
                      st.phase = 'idle';
                      st.activeDeadlineAt = 0;
                      st.activeExitAt = 0;
                      log(`社交模式：${key} 工具发送后退场完成，回到观望`);
                    }
                  }
                  continue;
                }
                // 审计（对完整文本执行，避免截断漏判；这里只判断，不发送，避免双重发送）
                const hasKnownToken = [...KNOWN_AGENT_TOKENS].some((t) => t && plain.includes(t));
                if (shouldAuditKey(key) && (SENSITIVE_RE.test(plain) || hasKnownToken)) {
                  log(`⚠️ 回复被安全策略拦截 (${key})，疑似包含敏感信息${hasKnownToken ? '（含会话令牌）' : ''}`);
                  appendActivity(`${key} agent 回复被拦截（疑似敏感信息${hasKnownToken ? '/会话令牌' : ''}）`);
                  if (cfg.security?.interceptNotify !== false) {
                    await sendToQQ(key, '⚠️ 本条回复因疑似包含敏感信息（路径/凭据/会话令牌）被安全策略拦截，已记录并通知管理员。');
                  }
                  if (isFarewell) {
                    const st = socialState(key);
                    if (st.phase === 'exiting') {
                      st.phase = 'idle';
                      st.activeDeadlineAt = 0;
                      st.activeExitAt = 0;
                      log(`社交模式：${key} 退场发言被拦截，回到观望`);
                    }
                  }
                  continue;
                }
                // 仿真群友模式：时间线多段发送（主回复 + 可选二次补刀）
                if (isSocialEnabled()) {
                  if (shouldBlockSilentReply(key)) {
                    log(`静默模式，拦截在途回复 (${key})`);
                    appendActivity(`${key} 静默模式，拦截在途回复`);
                    if (isFarewell) {
                      const st = socialState(key);
                      if (st.phase === 'exiting') {
                        st.phase = 'idle';
                        st.activeDeadlineAt = 0;
                        st.activeExitAt = 0;
                        log(`社交模式：${key} 静默模式下退场回合被拦截，回到观望`);
                      }
                    }
                    continue;
                  }
                  const timeline = planSocialTimeline(plain, cfg.social);
                  const messages = timeline.main;
                  log(`agent 回复 (${key}) ${plain.length} 字 → ${messages.length} 条`);
                  appendActivity(`${key} agent 回复：${messages[0].slice(0, 80)}${messages.length > 1 ? '（分' + messages.length + '条）' : ''}${messages[0].length > 80 ? '…' : ''}`);
                  if (messages.length > 1) {
                    await sendBurstToQQ(key, messages, cfg.social);
                  } else {
                    await sendToQQ(key, messages[0]);
                  }
                  // 发言后刷新活跃时间，并调度可能的二次补刀
                  const st = socialState(key);
                  if (isFarewell) {
                    // 确认为退场发言：不再刷新活跃时间、不调度补刀，直接进入观望
                    st.phase = 'idle';
                    st.activeDeadlineAt = 0;
                    st.activeExitAt = 0;
                    log(`社交模式：${key} 退场发言完成，进入观望`);
                  } else if (st.phase === 'exiting') {
                    // 退场期间有旧回复恰好完成：照常发出，但不把它当作退场，也不调度补刀
                    log(`社交模式：${key} 退场期间旧回复完成，保持退场状态`);
                  } else {
                    if (lastSendSucceeded(key)) {
                      st.lastActiveMessageAt = Date.now();
                      st.lastAiReplyAt = Date.now();
                      st.rejectedStreak = 0; // 成功开口 → 被拒计数清零
                      log(`社交模式：发言完成，刷新活跃时间 (${key})`);
                    } else {
                      // 发送其实失败了（网关报错/超时/被限流）。旧代码照样刷新时间戳，
                      // 于是「我说过话了」这个判断被写进状态：主动发言概率被压低、
                      // 活跃调度往前走，而群里根本没收到消息。这里不刷新，让下一轮照常补上。
                      log(`社交模式：${key} 本轮发言未送达（QQ 发送失败），不刷新活跃时间`);
                    }
                  }
                } else if (currentMode === 'reserved2') {
                  log(`[reserved2] AI 内部输出（不自动转发）(${key}): ${plain.slice(0, 80)}`);
                  appendActivity(`${key} [reserved2] AI 内部输出：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
                } else {
                  if (shouldBlockSilentReply(key)) {
                    log(`静默模式，拦截在途回复 (${key})`);
                    appendActivity(`${key} 静默模式，拦截在途回复`);
                    continue;
                  }
                  const pend = pendingProactiveAt.get(key);
                  if (pend && Date.now() - Number(pend.at) < 10 * 60 * 1000) {
                    // 主动搭话回合：由她自己决定 @ 谁（回复以「@QQ号 内容」开头）
                    pendingProactiveAt.delete(key);
                    const mAt = /^\s*[@＠]\s*(\d{5,12})\s*[：:，,]?\s*/.exec(plain);
                    const atQq = mAt ? mAt[1] : null;
                    const body = mAt ? plain.slice(mAt[0].length).trim() : plain;
                    if (atQq && body) {
                      try {
                        await sendGroupWithAt(key, atQq, body);
                        log(`agent 回复 (${key}) ${body.length} 字（自己 @ 了 ${atQq}）`);
                        appendActivity(`${key} agent 回复(@${atQq})：${body.slice(0, 80)}`);
                      } catch (error) {
                        log(`带 @ 发送失败，退回普通发送 (${key}): ${error?.message ?? error}`);
                        await sendToQQ(key, body);
                      }
                    } else {
                      log(`agent 回复 (${key}) ${plain.length} 字（主动搭话，没 @ 人）`);
                      appendActivity(`${key} agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
                      await sendToQQ(key, plain);
                    }
                  } else {
                    log(`agent 回复 (${key}) ${plain.length} 字`);
                    appendActivity(`${key} agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
                    await sendToQQ(key, plain);
                  }
                }
              } else if (ended.reason.kind === 'error') {
                const msg = ended.reason.error?.message ?? '未知错误';
                const safeMsg = shouldAuditKey(key) && SENSITIVE_RE.test(msg) ? '（含敏感信息，已隐藏）' : msg.slice(0, 500);
                // 以前这里只发 QQ、不写日志：出问题时 bridge.log 里什么都没有，排查只能靠猜（PR #24）。
                log(`⚠️ agent 处理出错 (${key})：${safeMsg}`);
                appendActivity(`${key} agent 处理出错：${safeMsg.slice(0, 80)}`);
                // 群聊只记日志：模型/工具错误对群友无意义，还会泄露内部实现细节。
                // 私聊仍回给当事人，便于他/她知道这次没处理成功。
                if (String(key).startsWith('private:')) {
                  await sendToQQ(key, `⚠️ agent 处理出错：${safeMsg}`);
                }
                if (isFarewell) {
                  const st = socialState(key);
                  if (st.phase === 'exiting') {
                    st.phase = 'idle';
                    st.activeDeadlineAt = 0;
                    st.activeExitAt = 0;
                    log(`社交模式：${key} 退场发言出错，回到观望`);
                  }
                }
              } else if (ended.reason.kind === 'aborted') {
                log(`⏹️ 回合被中止 (${key})`);
                await sendToQQ(key, '⏹️ 已停止');
                if (isFarewell) {
                  const st = socialState(key);
                  if (st.phase === 'exiting') {
                    st.phase = 'idle';
                    st.activeDeadlineAt = 0;
                    st.activeExitAt = 0;
                    log(`社交模式：${key} 退场发言中止，回到观望`);
                  }
                }
              } else if (!ended.text.trim()) {
                // completed 但没文本（纯工具调用回合）
                log(`回合完成但无文本 (${key})`);
                if (isFarewell) {
                  const st = socialState(key);
                  if (st.phase === 'exiting') {
                    st.phase = 'idle';
                    st.activeDeadlineAt = 0;
                    st.activeExitAt = 0;
                    log(`社交模式：${key} 退场回合无文本，回到观望`);
                  }
                }
              }
            }
          } else if ((frame.type === 'question/requested' || frame.type === 'approval/requested')
            && isReviewRoundActiveV2(socialV2.conversations.get(canonicalV2Key(reverse.get(frame.sessionId) || '')))) {
            // [localpatch:review-round] 整理轮不许打扰 QQ：提问自动跳过、审批自动拒绝。
            try {
              if (frame.type === 'question/requested') {
                await api.respond({
                  clientId: frame.clientId,
                  eventId: frame.eventId,
                  outcome: { kind: 'result', value: { answers: (frame.questions || []).map((q) => ({ id: q.id, selected: [], custom: '' })) } }
                });
              } else {
                await api.respond({
                  clientId: frame.clientId,
                  eventId: frame.eventId,
                  outcome: { kind: 'result', value: 'rejected' }
                });
              }
              log('[review-round] 整理轮自动跳过提问/审批');
            } catch (error) {
              log('[review-round] 自动响应整理轮提问/审批失败:', error?.message ?? error);
            }
          } else if ((frame.type === 'question/requested' || frame.type === 'approval/requested') && learnerSessions.has(frame.sessionId)) {
            // 黑话学习会话不应向用户提问/请求审批；自动跳过，避免阻塞学习任务。
            try {
              if (frame.type === 'question/requested') {
                await api.respond({
                  clientId: frame.clientId,
                  eventId: frame.eventId,
                  outcome: { kind: 'result', value: { answers: frame.questions.map((q) => ({ id: q.id, selected: [], custom: '' })) } }
                });
              } else {
                await api.respond({
                  clientId: frame.clientId,
                  eventId: frame.eventId,
                  outcome: { kind: 'result', value: 'rejected' }
                });
              }
              log('黑话学习会话自动跳过提问/审批');
            } catch (error) {
              log('自动响应学习会话提问/审批失败:', error?.message ?? error);
            }
          } else if (frame.type === 'question/requested') {
            const key = reverse.get(frame.sessionId);
            if (!key) continue;
            if (!isCurrentSession(key, frame.sessionId)) { await cancelPendingEntry({ ...frame, kind: 'question' }); continue; }
            const lines = frame.questions.map((q, i) => {
              const qText = String(q.question ?? '');
              const sensitive = shouldAuditKey(key) && SENSITIVE_RE.test(qText);
              if (sensitive) log(`⚠️ 提问文本含敏感信息，已隐藏 (${key})`);
              const safeQuestion = sensitive ? '（含敏感信息，已隐藏）' : qText;
              let s = `${i + 1}. ${safeQuestion}`;
              if (q.options?.length) {
                const opts = q.options.map((o) => {
                  const label = String(o.label ?? '');
                  const optSensitive = shouldAuditKey(key) && SENSITIVE_RE.test(label);
                  if (optSensitive) log(`⚠️ 提问选项含敏感信息，已隐藏 (${key})`);
                  return `「${optSensitive ? '（含敏感信息，已隐藏）' : label}」`;
                });
                s += '\n   ' + opts.join(' ');
              }
              return s;
            });
            await sendToQQ(key, '❓ agent 需要你回答：\n' + lines.join('\n') + '\n（直接回复选项文字或输入你的回答）');
            await registerPending(key, { kind: 'question', rpcId: envelope.rpcId, sessionId: frame.sessionId, clientId: frame.clientId, eventId: frame.eventId, questions: frame.questions });
          } else if (frame.type === 'approval/requested') {
            const key = reverse.get(frame.sessionId);
            if (!key) continue;
            if (!isCurrentSession(key, frame.sessionId)) { await cancelPendingEntry({ ...frame, kind: 'approval' }); continue; }
            const rawReason = frame.reason ?? '';
            const sensitiveReason = shouldAuditKey(key) && SENSITIVE_RE.test(rawReason);
            if (sensitiveReason) log(`⚠️ 审批理由含敏感信息，已隐藏 (${key})`);
            const safeReason = sensitiveReason ? '（含敏感信息，已隐藏）' : rawReason;
            const reason = safeReason ? `\n理由：${safeReason}` : '';
            const rawToolName = frame.toolName ?? '';
            const sensitiveTool = shouldAuditKey(key) && SENSITIVE_RE.test(rawToolName);
            if (sensitiveTool) log(`⚠️ 审批工具名含敏感信息，已隐藏 (${key})`);
            const safeToolName = sensitiveTool ? '（含敏感信息，已隐藏）' : rawToolName;
            await sendToQQ(key, `🔐 agent 请求审批：${safeToolName}${reason}\n回复「通过」或「拒绝」`);
            await registerPending(key, { kind: 'approval', rpcId: envelope.rpcId, sessionId: frame.sessionId, clientId: frame.clientId, eventId: frame.eventId, toolName: frame.toolName });
          } else if (frame.type === 'stream/error') {
            log('事件流错误:', frame.error);
          }
        }
        // 流正常关闭（服务端主动断开）不会抛错。以前这里什么都不打，日志看起来
        // 就像「连上了、然后又连一次」，完全看不出 DSH 把流关了。
        log(`DSH 事件流已结束（本次收到 ${framesThisStream} 帧）`);
      } catch (error) {
        log('事件流中断:', error?.message ?? error);
      } finally {
        // WebSocket 正常关闭和异常中断都会走到这里；必须清掉旧 turn 相关状态，
        // 否则重连后旧 collector/标记残留会导致回复重复累加或误判。
        collectors.clear(); // 清除旧 turn collector，避免重连后残留导致重复累加
        social.silentTurns.clear(); // 清除未消费的摘要静默名额，避免重连后吞掉正常回复
        sendToolSucceededSessions.clear();
        pendingSendToolCalls.clear();
        v2TurnStartAt.clear();
        toolCallNames.clear();
        pendingWakeKeys.clear();
        clearAllPendingWakeLeases();
        social.exitingSessions.clear();
        wakeConfigUpdatedKeys.clear();
        markReadCalledKeys.clear();
        wakeConfigMissCount.clear();
        // 长轮询（qq_wait_for_messages）的租约也要清：它的 req.on('close') 在事件流
        // 断开时不一定触发，残留租约会用 429 卡住该会话最长 15 分钟的等待工具。
        activeWaits.clear();
      }
      if (framesThisStream > 0) {
        failureStreak = 0;
        retryMs = 3000;
      } else {
        failureStreak += 1;
        retryMs = Math.min(30000, retryMs * 2);
        // [localpatch:dsh-api-port-split] 空流最常见的两个原因，症状一模一样：
        //   ① 协议/版本不匹配（下面那句老判断）；
        //   ② **地址已经死了**——DSH 重启换了端口，桥接还指着上一只。
        // 先花两秒探一下当前地址：探不到就去发现新的，探到了才谈版本问题。
        // 没有这一步，DSH 每次重启（尤其升级后）都要人工重启桥接，而日志里
        // 只会写「多半是协议不匹配」，把人往错误方向带。
        if (failureStreak === 2 && Date.now() - lastPortHealAt > 60 * 1000) {
          lastPortHealAt = Date.now();
          try {
            if (isLoopbackBaseUrl(cfg.dsh.baseUrl) && !(await probeDshBaseUrl(cfg.dsh.baseUrl))) {
              const healTarget = await discoverDshTarget({ webUrl: process.env.DSH_WEB_URL ?? '' });
              const found = healTarget.baseUrl;
              if (healTarget.kind === 'browser-disabled') {
                log(`DSH 端口自愈：DSH 在 ${found}，但桌面端「浏览器访问」是关的（403）。请在 DSH 设置里打开它，否则重连多少次都一样。`);
              } else if (found && api.rebind(found)) {
                cfg.dsh.baseUrl = found;
                persistDshBaseUrl(found);
                failureStreak = 0;
                retryMs = 3000;
                log(`DSH 端口自愈：原地址已不可达，改用 ${found}（已写回 config.json）；旧会话的重放队列保留`);
              } else if (!found) {
                log('DSH 端口自愈：当前地址不可达，也没发现正在运行的 DSH；继续排队等它回来');
              }
            }
          } catch (error) {
            log(`DSH 端口自愈失败（继续按原地址重连）：${error?.message ?? error}`);
          }
        }
        if (failureStreak === 3) {
          log('⚠️ 连续多次连上 DSH 事件流后一帧都没收到就断开：先查 DSH 桌面端「浏览器访问」是否关着'
            + '（关着时 /api/* 一律 403），再查事件流协议/版本是否匹配（issue #34）。已改为指数退避重连。');
        }
      }
      await sleep(retryMs);
    }
  }

  // QQ 侧（SnowLuma OneBot WebSocket 客户端）
  const bot = new SnowLumaWebSocketClient({
    url: cfg.snowluma.wsUrl,
    accessToken: cfg.snowluma.accessToken || undefined,
    reconnect: true
  });

  bot.onPrivateMessage(async (event) => {
    // 统一按字符串比较：网关可能把 id 序列化成 number/string 混用，
    // 用 `===` 漏掉自己发的消息会进入正常处理（reserved2 下 AI 会回答自己 / chat 下可能回复循环）。
    if (String(event?.user_id ?? '') === String(event?.self_id ?? '')) return;
    try { await handleIncoming('private', event.user_id, event, cfg); } catch (error) { log('处理私聊消息出错:', error?.message ?? error); }
  });
  bot.onGroupMessage(async (event) => {
    if (String(event?.sender?.user_id ?? '') === String(event?.self_id ?? '')
      || String(event?.user_id ?? '') === String(event?.self_id ?? '')) return;
    try { await handleIncoming('group', event.group_id, event, cfg); } catch (error) { log('处理群消息出错:', error?.message ?? error); }
  });
  bot.onNotice('notify', async (event) => {
    try { await handlePokeNotice(event); } catch (error) { log('处理拍一拍事件出错:', error?.message ?? error); }
  });

  // ── 上游健康：任何事件包都算「SnowLuma 还活着」，心跳还额外带接收链路健康度 ──
  // 用 onEvent 挂一个**旁路**订阅（不影响主链路）：
  //   · 任意事件包 → 记账（证明 SnowLuma 进程 + WS 链路还在）；
  //   · `meta_event/heartbeat` → 读载荷里的 `status.good`。**这是主信号**：
  //     SnowLuma 每 30 秒无条件发一次心跳，而 good = online && receiveHealthy 是它对
  //     「QQ → hook → 我」这条接收链路的自评（实测核对过 1.14.9 运行时源码）。
  //     免费、及时，且**不依赖较新的运行时**。
  // 注册失败不影响主链路（不同 SDK 版本的订阅方法可能不同），所以整体包在 try 里。
  try {
    bot.onEvent((event) => {
      const post = event?.post_type;
      noteUpstreamPacket(post
        ? `${post}${event.notice_type ? `/${event.notice_type}` : ''}${event.meta_event_type ? `/${event.meta_event_type}` : ''}${event.message_type ? `/${event.message_type}` : ''}`
        : 'event');
      if (post === 'meta_event' && event?.meta_event_type === 'heartbeat') {
        // status 未在 SDK 类型里声明（OneBotMetaEvent 只声明 meta_event_type），
        // 但 OneBotBaseEvent 是 JsonObject，读取合法。
        noteReceiveHealth(event.status?.good, 'heartbeat');
        if (typeof event.status?.online === 'boolean') setAccountOnline(event.status.online, 'heartbeat');
        reportSnowlumaHealth();
      }
    });
  } catch (error) {
    log(`（上游事件旁路订阅不可用，健康检测退化：${error?.message ?? error}）`);
  }

  // SnowLuma 1.14.17 起新增 bot_status（账号会话边沿）。老运行时不会发这个事件，
  // 所以它只是加分项：收到就记下来，收不到不影响其它判断。
  try {
    bot.onBotStatus((event) => {
      noteUpstreamPacket('notice/bot_status');
      const sub = String(event?.sub_type ?? '');
      setAccountOnline(sub === 'online', 'bot_status');
      if (sub === 'offline') {
        log('⚠️ SnowLuma 报告 QQ 账号会话已离线（bot_status: offline）—— QQ 侧掉线或被顶号，'
          + '在重新登录之前群里不会有任何消息进来。');
      } else if (sub === 'online') {
        log('SnowLuma 报告 QQ 账号会话已上线（bot_status: online）');
      }
    });
  } catch (error) {
    log(`（bot_status 订阅不可用（SnowLuma 运行时较旧？）：${error?.message ?? error}）`);
  }

  bot.on('open', () => {
    // 用实际连接地址（自愈后可能与 config 里的初值不同，别打印过期的那个）
    const connectedUrl = bot.url ?? cfg.snowluma.wsUrl;
    snowlumaHealth.connected = true;
    snowlumaHealth.everConnected = true;
    log(`SnowLuma 已连接：${connectedUrl}`);
    notifySendChannelUp();
    // 「已连接」只说明与 SnowLuma 的 WebSocket 通了，**不说明 QQ 侧收得到消息** ——
    // 这个区别见 startSnowlumaWatch 的说明。这里顺手把上游健康快照刷一次。
    void pollSnowlumaStatus();
    // 启动预热群名（2026-12-18）：重启后旧会话可能没落过 groupName（或上次拉群信息失败），
    // 不补的话群摘要/记忆抬头只能写群号，要等下一条群消息才自己好。连上网关后补拉一次，
    // 拿不到就安静跳过（ensureGroupMeta 失败也有 10 分钟缓存，不会重连风暴）。
    void warmGroupNames().catch((error) => log(`[group-name] 启动预热群名异常：${error?.message ?? error}`));
    // 读取机器人昵称（用于社交模式"被提到"识别）；重连后也会刷新
    bot.getLoginInfo().then((login) => {
      if (login?.nickname) {
        selfNickname = String(login.nickname).toLowerCase();
        selfDisplayName = String(login.nickname).trim();
        log(`机器人昵称: ${login.nickname}`);
      }
      if (login?.user_id != null) {
        selfUserId = String(login.user_id);
        reconcileAllowlist('login');
      }
      // 把「QQ 昵称 / QQ 号」落一小份给另一侧用：B站 会话是插件进程，拿不到网关登录信息，
      // 但它要靠这两个锚点认出「自己的 QQ 资料卡截图」（2026-10-23 用户要求跨平台互认）。
      saveQqSelfIdentity();
    }).catch(() => {}).finally(() => {
      // 登录信息拿到（或失败）后再补历史：需要 selfUserId 区分「自己以前发的消息」。
      void runHistoryCatchUp('connect').catch((error) => log(`[history] 连接后补历史异常：${error?.message ?? error}`));
    });
    // 连接成功后顺手确认一下 token 是否已跟当前账号对齐；不一致就写回 config.json，
    // 让 MCP 工具（另一个进程）也能拿到正确的 token。
    void syncTokenToFile();
  });

  /**
   * SnowLuma 恢复连接时自愈 accessToken。
   *
   * 为什么需要：SnowLuma 的 OneBot 配置按账号分文件（config/onebot_<QQ号>.json），
   * 每个账号 token 不同。换账号登录后，config.json 里的旧 token 会 401/连不上，
   * 而 SDK 的重连会一直用**构造时**那个 token 无限重试 —— 表现为"桥接活着但收发全废"。
   * 这里在每次重连失败时重新发现当前账号的 token 并热更新，随后自愈。
   */
  /**
   * 应用自愈结果：**HTTP token 与 WS token 是两个不同的值**。
   *   - cfg.snowluma.accessToken → HTTP 调用（发语音、fetch_ptt_text、get_msg 等）与写回 config.json
   *   - bot.accessToken          → WebSocket 连接（桥接的主链路，端口 3001）
   * 只修其中一个的话，桥接仍会以 1006 反复重连（实测踩过）。
   */
  async function applyHealedTokens(r) {
    const httpToken = r.token;
    const wsToken = r.wsToken || r.token;
    // ⚠️ 端点跟随是可关的（`snowluma.followDiscoveredEndpoint: false`），默认保持原行为。
    //
    // 为什么需要这个开关：自愈会拿 `discoverSnowLumaConnection()` **发现到的** wsUrl
    // 覆盖掉配置里的值，并写回 config.json。这在"换了 QQ 账号所以端口变了"的主场景下
    // 是对的（端口确实是 per-account 的），但它**不区分**「用户写的是一个过期值」和
    // 「用户就是要指向别处」。后果：
    //   · 想跑第二个实例/指向另一份 SnowLuma 安装（多账号、测试、灰度）时，
    //     它会静默把端点改回去、连到发现到的那一份 —— 表现为"消息发到了另一个账号/群"，
    //     或者"我明明指向了 B 却一直在收 A 的消息"，很难归因；
    //   · 实测踩过：把 wsUrl 指向一个死端口想让它"别连"，启动后仍被改回真实端点并连上。
    // 关掉之后**只自愈 token**（换账号仍然能恢复），但绝不动 URL、也不写回 URL。
    const followEndpoint = cfg.snowluma?.followDiscoveredEndpoint !== false;
    const wsUrl = followEndpoint ? (r.wsUrl || cfg.snowluma.wsUrl) : cfg.snowluma.wsUrl;
    const wsChanged = bot.accessToken !== wsToken || bot.url !== wsUrl;
    bot.accessToken = wsToken || undefined;
    // 端口也是 per-account 的（实测：换账号后 WS 从 3001 之类变到别的端口），
    // 只换 token 不换 URL 会一直 1006 重连。
    bot.url = wsUrl;
    if (wsChanged) log(`🔄 SnowLuma WS 连接已更新：${wsUrl}（token ${String(wsToken).slice(0, 4)}…）`);
    if (cfg.snowluma.accessToken !== httpToken) {
      log(`🔄 SnowLuma HTTP token 已更新（来源 ${r.source}）：${String(cfg.snowluma.accessToken).slice(0, 4)}… → ${String(httpToken).slice(0, 4)}…`);
      cfg.snowluma.accessToken = httpToken;
    }
    if (!followEndpoint && r.wsUrl && r.wsUrl !== cfg.snowluma.wsUrl) {
      log(`   （已按 snowluma.followDiscoveredEndpoint=false 忽略发现到的端点 ${r.wsUrl}，继续用配置值 ${cfg.snowluma.wsUrl}）`);
    }
    // 把确认可用的端点写回 config.json：下次启动直接就对了，不用再自愈一遍。
    // ⚠️ 必须在**改 cfg 之前**算出要写什么，但写文件时对照的是**文件里**的旧值 ——
    //    这里显式传 wsUrl，且不依赖 cfg 的内存值来判断"是否需要写"。
    // 关掉端点跟随时不写 URL：否则"我设了别处"这件事会被自愈持久化地抹掉。
    const previousWsUrl = cfg.snowluma.wsUrl;
    cfg.snowluma.wsUrl = wsUrl;
    try {
      const w = persistSnowLumaEndpoint(path.join(ROOT, 'config.json'), {
        accessToken: httpToken,
        ...(followEndpoint ? { wsUrl, httpUrl: r.baseUrl } : {})
      });
      if (w.updated) log(`   已写回 config.json：${Object.keys(w.changed).join(' / ')}`);
      else log('   config.json 端点已是最新，无需改写');
      if (!followEndpoint && previousWsUrl !== wsUrl) cfg.snowluma.wsUrl = previousWsUrl;
    } catch (error) {
      log(`   ⚠️ 写回 config.json 失败：${error?.message ?? error}`);
    }
    // 更新了就让 SDK 立刻用新参数重连（否则要等下一轮退避，最长要好几秒）
    if (wsChanged) {
      try { bot.close(1000, 'token-refresh'); } catch {}
      try { bot.connect(); } catch {}
    }
    return wsChanged;
  }

  /** 只写文件、不动物件（连接已成功时用）。 */
  async function syncTokenToFile() {
    try {
      const r = persistToken(path.join(ROOT, 'config.json'), cfg.snowluma.accessToken ?? '');
      // 只记「已写回」，不打印 token 片段：日志会被贴进 issue / 截图，
      // 前 4 个字符同样是凭据的一部分（CWE-532，见 PR #13）。
      if (r.updated) log('🔄 已把当前 token 写回 config.json');
    } catch {}
  }

  let tokenHealAt = 0;
  async function healTokenIfStale(reason) {
    const now = Date.now();
    if (now - tokenHealAt < 10000) return;   // 节流：close 事件会连续触发
    tokenHealAt = now;
    try {
      const r = await discoverSnowLumaConnection({ cfg, timeoutMs: 4000 });
      if (!r.ok) {
        log(`⚠️ token 自愈失败（${reason}）：${r.error}`);
        return;
      }
      await applyHealedTokens(r);
      log(`   自愈完成：账号 ${r.self?.user_id ?? '?'}（${reason}）`);
    } catch (error) {
      log(`⚠️ token 自愈异常：${error?.message ?? error}`);
    }
  }

  bot.on('close', (info) => {
    snowlumaHealth.connected = false;
    log(`SnowLuma 连接断开（code=${info?.code ?? '?'}），重连中…`);
    // 1006 在每次启动/短暂抖动都会出现，重连通常几百毫秒；先给 15 秒观察窗口，
    // 窗口内重连成功就不记 L2、不弹窗（2026-10-31：用户明明连着却收到“通道断开”）。
    snowlumaHealth.downReason = `SnowLuma 连接断开（code=${info?.code ?? '?'}）`;
    if (snowlumaHealth.downTimer) clearTimeout(snowlumaHealth.downTimer);
    snowlumaHealth.downTimer = setTimeout(() => {
      snowlumaHealth.downTimer = null;
      if (snowlumaHealth.connected === true) return;
      notifySendChannelDown(snowlumaHealth.downReason || 'SnowLuma 连接断开');
    }, 15_000);
    snowlumaHealth.downTimer.unref?.();
    // 连不上时最常见的原因就是换了 QQ 账号 → token 变了；顺手自愈。
    // 注意 1006 在**每次启动**都可能出现一次：HTTP token 与 WS token 是两个不同的值，
    // config.json 里存的是前者，WS 需要用自愈发现的那个（详见 bot.connect() 处的说明）。
    void healTokenIfStale(`close code=${info?.code ?? '?'}`);
  });
  bot.on('error', (error) => {
    // SDK 在 WS 升级被拒（401 / 建连失败）时可能**只 emit error、不 emit close**，
    // 于是挂在 close 上的 token 自愈永远不会触发 —— 表现为「桥接活着但收发全废」，
    // 用户只能靠手工改 token 绕过去（issue #19）。这里同样尝试一次（内部有 10s 节流）。
    const detail = error && typeof error === 'object'
      ? [error.code, error.message, error.reason, error.type].filter(Boolean).join(' | ') || JSON.stringify(error)
      : String(error ?? '');
    log(`SnowLuma 错误：${detail || '(无详情)'}`);
    void healTokenIfStale(`error ${detail}`.trim().slice(0, 200));
  });

  // SnowLuma 尚未就绪时不阻塞桥接启动：SDK 自带后台重连，DSH 侧照常连接。
  bot.connect().catch((error) => {
    // 说明为什么"第一次连不上"在这里几乎是**必然**的，避免用户把它当成故障：
    // SnowLuma 的 **HTTP token（默认 3000）与 WS token（默认 3001）是两个不同的值**
    // （实测：同一个账号，两者不同；config.json 只能存一个，存的是 HTTP 那个）。
    // 所以 WS 首次连接通常会被拒 → close(1006) → 触发 token 自愈（重新发现 WS token）
    // → 重连成功后才是「SnowLuma 已连接」。若 homeDir 没配/被移动/读不到 SnowLuma 的
    // config/onebot_<QQ>.json，自愈就无从下手，这时才会一直连不上 —— 那种情况请查
    // 日志里的「token 自愈失败」与 config.json 的 snowluma.homeDir。
    log(`SnowLuma 首次连接未成功（将在后台自动重连并尝试自愈 WS token）: ${error?.message ?? error}`);
  });
  log('桥接已启动。按 Ctrl+C 退出。');
  // 预热表情库：启动时同步一次 QQ 收藏表情，失败不阻塞（AI 首次调用工具时还会再试）。
  if (cfg.socialV2?.sticker?.enabled !== false) {
    syncStickerLibrary(true).catch((error) => log('启动预热表情库失败:', error?.message ?? error));
  }

  // ── B站：记忆注入 / 动态同步 / 每天 8 次分享 ─────────────────────────────
  // groups 为空时默认跟随 allow.groups（白名单群）。这是用户明确要求的“白名单每个群”。
  // 设置页的「启动B站」开关在合体层 config.json（不是桥接 config.json）。
  // 桥接的分享定时器以前只在启动时读一次 biliBridge.enabled，用户关了开关也照发；
  // 这里按 mtime 缓存 30 秒读一次，关了就跳过（2026-10-26 修）。
  let biliStartCache = { at: 0, enabled: true };
  function biliStartEnabledByUnified() {
    const now = Date.now();
    if (now - biliStartCache.at < 30_000) return biliStartCache.enabled;
    let enabled = true;
    try {
      const file = path.join(COREECHO_DIR, 'config.json');
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      enabled = data?.platforms?.start?.bili !== false;
    } catch {}
    biliStartCache = { at: now, enabled };
    return enabled;
  }

  const biliGroupList = (list) => (Array.isArray(list) ? list : [])
    .map((v) => String(v).trim())
    .filter((v) => /^\d+$/.test(v));
  if (cfg.biliBridge?.enabled) {
    const shareGroups = biliGroupList(cfg.biliBridge.share.groups.length ? cfg.biliBridge.share.groups : cfg.allow.groups);
    const dynamicsGroups = biliGroupList(cfg.biliBridge.dynamics.groups.length ? cfg.biliBridge.dynamics.groups : cfg.allow.groups);
    if (cfg.biliBridge.memory.enabled) {
      void biliMemory.refresh({ force: true });
      const t = setInterval(() => { void biliMemory.refresh(); }, cfg.biliBridge.memory.refreshIntervalMs);
      t.unref?.();
    }
    if (cfg.biliBridge.dynamics.enabled && dynamicsGroups.length) {
      // 机器模式不做后台主动内容（否则它仍会自己开回合说话）。
      if (engineMode() === 'machine') {
        log('[B站动态] 机器模式：跳过后台动态同步');
      } else {
        biliDynamics = createBiliDynamicsSync({
          stateDir: PLATFORM_STATE_DIR,
          log,
          sendToQQ,
          groups: dynamicsGroups,
          isReady: () => snowlumaHealth.connected === true,
          intervalMs: cfg.biliBridge.dynamics.pollIntervalMs,
          selfName: biliMemory.selfName?.() ?? '',
        });
        biliDynamics.start();
      }
    } else if (cfg.biliBridge.dynamics.enabled) {
      log('[B站动态] 没有白名单群，未启动');
    }
    if (cfg.biliBridge.share.enabled && shareGroups.length) {
      biliShare = createBiliShareScheduler({
        stateDir: PLATFORM_STATE_DIR,
        log,
        deliverPrompt,
        groups: shareGroups,
        memory: biliMemory,
        isReady: () => dshReady,
        times: cfg.biliBridge.share.times,
        gapMs: cfg.biliBridge.share.gapMs,
        getMode: () => currentMode,
        sendCard: sendBiliCard,
        isEnabled: () => cfg.biliBridge?.enabled !== false && biliStartEnabledByUnified(),
      });
      biliShare.start();
    } else if (cfg.biliBridge.share.enabled) {
      log('[B站分享] 没有白名单群，未启动');
    }
  }

  startDshWatch();
  startSnowlumaWatch();
  startDshHealthWatch();
  startConsoleServer();

  await pumpMux();
}

process.on('SIGINT', () => {
  log('退出中…');
  saveState();
  releaseLock();
  process.exit(0);
});
process.on('SIGTERM', () => {
  saveState();
  releaseLock();
  process.exit(0);
});
process.on('unhandledRejection', (error) => {
  // 打出 stack：只记 message 的话，「偶发一次」和「已经坏了六小时」看起来一模一样。
  log('未处理异常:', error?.stack ?? error?.message ?? error);
});
/**
 * 未捕获异常兜底。
 *
 * 为什么必须有：`log()` 是从 SnowLuma SDK 的 socket 事件回调里被调用的，而 SDK 的
 * emitter 逐个调用监听器、不做任何保护。stdout 的读者（守护 cmd 窗口）一旦消失，
 * `console.log` 会抛 EPIPE —— 这个异常会一路穿过 log() → 监听器 → emit → socket 回调，
 * 变成 uncaughtException。没有兜底的话整个 24/7 进程直接死掉且不留堆栈，
 * 在 start.bat 的重启循环里就变成「每 5 秒崩一次」。
 */
process.on('uncaughtException', (error) => {
  try { log('致命异常（进程即将退出）:', error?.stack ?? error?.message ?? error); } catch {}
  try { saveState(); } catch {}
  releaseLock();
  process.exit(1);
});
process.on('exit', () => releaseLock());

main().catch((error) => {
  console.error('[bridge] 启动失败:', error);
  process.exit(1);
});
