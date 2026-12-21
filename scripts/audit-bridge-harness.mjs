// Execute the real bridge initialization/functions against temporary files and fake peers.
// No production config, QQ connection, DSH process, or persistent home is accessed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as markdown from '../src/md-to-plain.js';
import * as sensitive from '../src/sensitive.js';
import * as wait from '../src/v2-wait.js';
import * as safeFetch from '../src/safe-fetch.js';
import * as forward from '../plugins/coreecho-plus/lib/forward.js';
import * as selfIdentity from '../src/self-identity.js';
import * as slang from '../plugins/coreecho-plus/lib/slang-learner.js';
import * as sticker from '../plugins/coreecho-plus/lib/sticker-lib.js';
import * as modelPrices from '../src/model-prices.js';
import * as tokenLedger from '../src/token-ledger.js';
import * as voiceLib from '../src/send-voice-lib.js';
import * as voiceDiagnostics from '../src/voice-diagnostics.js';
import * as allowlist from '../src/allowlist.js';
import * as personaIdentity from '../src/persona-identity.js';
import { synthesizeToFile } from '../src/voice-tts.js';
import * as voiceEmotion from '../src/voice-emotion.js';
import * as presetPrompt from '../src/preset-prompt.js';
import * as degradation from '../src/degradation-log.js';
import * as fishGuard from '../plugins/coreecho-plus/lib/fish-guard.js';
import * as turnGuard from '../src/turn-guard.js';
import * as gateEvents from '../src/gate-events.js';
import * as dshModelFollow from '../src/dsh-model-follow.js';
import * as commandSpam from '../src/command-spam.js';
import * as adminIdentity from '../src/admin-identity.js';
import * as questionAnswers from '../src/question-answers.js';
import * as ownerAudit from '../src/owner-audit.js';
import * as roleCard from '../src/role-card.js';
import * as personaLayers from '../src/persona-layers.js';
import * as wakePolicy from '../src/wake-policy.js';
import * as groupPolicy from '../src/group-policy.js';
import * as actionPlanner from '../src/action-planner.js';
import * as sessionMap from '../src/session-map.js';
import * as dshHealth from '../src/dsh-health.js';
import * as contextTelemetry from '../src/context-telemetry.js';
import * as memoryCard from '../src/memory-card.js';
import * as vectorMemory from '../src/vector-memory.js';
import * as memoryRoute from '../src/memory-route.js';
// [localpatch:affect] / [localpatch:recall-rerank] 桥接新接的两块纯函数模块
import * as affect from '../src/affect.js';
import * as coreTerminal from '../src/core-terminal.js';
import * as coreLineModule from '../src/bridge/core-line.js';
// [localpatch:core-tier-pool] bridge.js 顶层新增的唯一 import：tier 池口径（只喂遥测，不改行为）。
import { tierRecordFilter } from '../src/memory-orchestration.js';
import * as cognitionLineModule from '../src/bridge/cognition-line.js';
// [localpatch:stage-pending-wire] 3e 触发侧：掉档攒批提问/表态落地，同样靠 context 注入。
import * as stagePendingModule from '../src/bridge/stage-pending.js';
// [localpatch:memory-intent-wire] 3d：自然语言表态的接线模块（与 core 的 detectMemoryIntent）。
import * as memoryIntentWireModule from '../src/bridge/memory-intent-wire.js';
import * as memoryIntentModule from '../src/memory-intent.js';
// [localpatch:bridge-llm-line] 统一纯文本模型注入点（设计稿 P0-3），同样靠 context 注入。
import * as llmLineModule from '../src/bridge/llm-line.js';
// [localpatch:review-wiring] 角色卡审阅 / 上下文压缩的编排层（W3）。
import * as reviewLineModule from '../src/bridge/review-line.js';
import { inferPurpose } from '../src/recall-purpose.js';
// [localpatch:kg-persist] KG 落卡的读写与 F2 的立场小节：桥接在构造时收进闭包，VM 里靠注入提供。
import { cognize, kgFromJSON } from '../src/mind-model.js';
import { personaStanceSection } from '../src/stance.js';
import * as recallRerank from '../src/recall-rerank.js';
import * as characterStore from '../src/character-persona.js';
import * as biliCard from '../plugins/coreecho-plus/lib/bili-card.js';
import * as biliRoutes from '../plugins/coreecho-plus/lib/routes-bili.js'; // [core-extraction:P7b]
import * as slangRoutes from '../plugins/coreecho-plus/lib/routes-slang.js'; // [core-extraction:P7b]
import * as stickerRoutes from '../plugins/coreecho-plus/lib/routes-stickers.js'; // [core-extraction:P7b]
import * as sendRoutesMod from '../plugins/coreecho-plus/lib/routes-send.js'; // [core-extraction:P7b-2]
import * as socialV2QueryRoutesMod from '../plugins/coreecho-plus/lib/routes-socialv2-query.js'; // [core-extraction:P7b-2]
import * as socialV2WaitRoutesMod from '../plugins/coreecho-plus/lib/routes-socialv2-wait.js'; // [core-extraction:P7b-2]
import * as socialV2MediaRoutesMod from '../plugins/coreecho-plus/lib/routes-socialv2-media.js'; // [core-extraction:P7b-2]
import * as socialV2SendRoutesMod from '../plugins/coreecho-plus/lib/routes-socialv2-send.js'; // [core-extraction:P7b-2]
import * as socialV2SessionRoutesMod from '../plugins/coreecho-plus/lib/routes-socialv2-session.js'; // [core-extraction:P7b-2]
import * as socialRoutesMod from '../plugins/coreecho-plus/lib/routes-social.js'; // [core-extraction:P7b-2]
import * as historyCatchup from '../src/history-catchup.js';
import * as purposeEngine from '../src/purpose-engine.js';
import * as outreachCognition from '../src/outreach-cognition.js';
// [localpatch:memory-stage-keep] bridge 认知块要 stageInventory（核心纯函数），同样走注入。
import * as memoryStage from '../src/memory-stage.js';
import * as sessionRollover from '../src/session-rollover.js';
import * as wakeBatch from '../src/wake-batch.js';
import * as wakeFilter from '../src/wake-filter.js';
// [localpatch:wake-rhythm] 节律判据已上移到 core（2026-12-06），harness 删掉 import 后必须注入。
import * as wakeRhythm from '../core/wake-rhythm.js';
// [localpatch:cognition-relation-slot] 认知块「关系：…」那一行的唯一口径出口在 core 层，
// bridge.js 顶层 import 被整段删掉后不注入就是 ReferenceError（漏一次整条唤醒链路崩）。
import * as venueGate from '../core/support/venue-gate.js';
// [localpatch:person-card] 人物卡三件套同样是 bridge.js 顶层 import；人物卡没命中时也要能解析，
// 否则一旦某条用例走进人物卡路径就 ReferenceError（而不是"没有人物卡"这种正常结果）。
import * as personCard from '../src/person-card.js';
import { parseConfigText } from '../src/bridge/config-read.js';
import * as conversationClosure from '../src/conversation-closure.js';
import { fetchVideoInfo } from '../plugins/coreecho-plus/lib/bili-api.js';
import * as stateAcl from '../src/state-acl.mjs';
// [localpatch:diary-md] 日记一天一篇（2026-12-10）：bridge.js 顶层 import 的两块纯函数，
// 删除 import 后靠 context 注入；repairPromptText 是【昨天】那行的断句工具（老漏，一直让 golden-wake 红着）。
import { parseDiaryMarkdown } from '../src/diary-md.js';
import { repairPromptText } from '../src/text-repair.js';
import { renderDiaryDigest } from '../src/self-memory.js';
// [localpatch:notes-qq] 2026-12-10：桥接在唤醒提示词里调 `renderNotes`（最近两天日记 + 整理稿锚点），
// 它住在 coreecho-plus/host，桥接是跨插件 import；harness 剥掉 import 后不注入 → ReferenceError
// 被那层 try/catch 吞成空串，golden 里两段计数恒 0（看着绿，其实那段从没渲染过）。
import * as notesModule from '../plugins/coreecho-plus/host/notes.js?rev=20261211-v14';
// [localpatch:review-wake] 会话整理（锚点 + 候选）与注入预算这两块也是 bridge.js 顶层 import，
// harness 会整段剥掉 import，漏注入就是 ReferenceError —— 而 reviewPromptBlock 把异常 catch
// 成一行日志（"[review] 锚点块跳过：createReviewStore is not defined"）就继续跑了，
// 提示词里静默少一段，测试看不出来。2026-12-10 实测踩到，一并补齐。
import * as reviewAnchor from '../src/review-anchor.js';
import { createReviewStore } from '../src/bridge/review-store.js';
import { applyPromptBudget, promptBudgetDigest, resolvePromptBudget, shouldLogPromptBudget } from '../src/prompt-budget.js';
// [localpatch:working-wire] 工作台判据（2026-12-10 B）：桥接把 pendingThoughts 映射后交给
// selectWorkingForInjection。同样是顶层 import、同样被 harness 剥掉 —— 漏注入就是
// formatMemoryV2 里 ReferenceError，整段【没说出口的】消失。
import { normalizeWorkingConfig, selectWorkingForInjection, fromPendingThoughts } from '../src/working-memory.js';
import * as qqAt from '../plugins/coreecho-plus/lib/qq-at.js';
import * as modelOptions from '../src/model-options.js';
import { createBiliMemory } from '../plugins/coreecho-plus/lib/bili-memory.js';
import { createOutbox } from '../src/outbox.js';
import { isLoopbackBaseUrl } from '../src/dsh-port.js';
import { unwrap, createTurnCollector } from '../src/dsh-client.js';
import * as opsLog from '../src/ops-log.js'; // [localpatch:obs-inrepo] bridge.js 顶层 import，VM 里靠注入
import * as visionGuard from '../src/vision-guard.js'; // [localpatch:vision-guard] 同上
import * as visionProviders from '../src/vision-providers.js'; // [localpatch:vision-follows-model] 同上
import * as repeatGuard from '../src/repeat-guard.js';
import * as replyLedger from '../src/reply-ledger.js';
// [core-extraction:P7b-2] 路由搬进插件后，桥接在调用点**立即**取这些名字注入，
// 原来只在 /api/socialV2/snapshot 分支里惰性引用的 buildContextSnapshot 也必须在 VM 里有。
import * as contextSnapshot from '../src/context-snapshot.js';

const root = fileURLToPath(new URL('..', import.meta.url));

/** 0.1s / 16k 单声道的最小 wav（只要头正确，voice-tts 就不会当成空文件）。 */
function wavFixture() {
  const n = 1600;
  const data = Buffer.alloc(n * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export async function bridgeHarness({ config = {}, savedState, files = {}, globals = {}, history = {}, groupInfo = {} } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-audit-bridge-'));
  fs.mkdirSync(path.join(temp, 'src'));
  fs.mkdirSync(path.join(temp, 'state'));
  const harnessConfig = {
    dsh: { authToken: 'fixture-only' }, ownerQQ: 123,
    allow: { private: ['123'], groups: ['456'] }, consolePort: 0,
    consoleToken: 'fixture-console-token', slang: { enabled: false }, ...config,
  };
  fs.writeFileSync(path.join(temp, 'config.json'), JSON.stringify(harnessConfig));
  if (savedState) fs.writeFileSync(path.join(temp, 'state/sessions.json'), JSON.stringify(savedState));
  // 额外状态文件（用于测试"启动时读到损坏/旧版文件"这类路径）。
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(temp, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content));
  }
  const calls = { created: [], archived: [], sent: [], prompts: [], follows: [], cancelled: [], images: [], faces: [], groupInfo: [], http: [] };
  // 语音发送在桥接里是**直接 fetch 网关**（与文本/表情共用 sendChain，但要自己带 record 段），
  // 所以这里给 VM 注入一个记录型 fetch：既不让测试真的发 QQ 消息，又能断言发出的段内容。
  const fakeFetch = async (url, init = {}) => {
    const body = (() => { try { return JSON.parse(init.body ?? '{}'); } catch { return init.body; } })();
    calls.http.push({ url: String(url), body });
    const action = String(url).split('/').pop();
    // 本地 TTS（voxd）：返回一个最小合法 wav，别让测试去连真实服务。
    if (String(url).includes('/v1/speak/file')) {
      return {
        ok: true,
        status: 200,
        headers: { get: (h) => (String(h).toLowerCase() === 'x-duration-ms' ? '1500' : null) },
        arrayBuffer: async () => wavFixture()
      };
    }
    if (action === 'fetch_ptt_text') {
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { text: 'fixture-transcript' } }) };
    }
    // get_msg：语音落地校验用 —— 回一个带 record 段的消息，模拟真实网关
    if (action === 'get_msg') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          retcode: 0,
          data: { message_id: 9001, message: [{ type: 'record', data: { file: 'fixture-record.amr', duration: 3 } }] }
        })
      };
    }
    // 上线补历史：按会话 key 返回夹具消息（默认空），不访问真实 QQ。
    if (action === 'get_group_msg_history' || action === 'get_friend_msg_history') {
      const key = action === 'get_group_msg_history' ? `group:${body.group_id}` : `private:${body.user_id}`;
      const messages = Array.isArray(history[key]) ? history[key] : [];
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { messages } }) };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 9001 } }) };
  };
  const success = (value) => ({ result: { ok: true, value } });
  const api = {
    events: { follow: (id) => calls.follows.push(id) },
    // settings.describe 的默认桩：没有 qq-mode 命名空间 ⇒ refreshMode() 回退到本地 mode.json。
    // 测试可覆盖它来验证「DSH 设置里的空 ownerQQ 不得覆盖 config.json」等契约。
    settings: {
      describe: async () => success({ namespaces: [] }),
      update: async () => success({ updated: true })
    },
    workspace: {
      create: async () => success({ created: false, workspace: { workspaceId: 'fixture-workspace' } }),
      archiveSession: async ({ sessionId }) => { calls.archived.push(sessionId); return success({}); },
    },
    sessions: {
      create: async (params) => { calls.created.push(params); return success({ sessionId: `fixture-${calls.created.length}` }); },
      selectModel: async () => success({ selected: { provider: 'fixture', model: 'fixture' } }),
      prompt: async (params) => { calls.prompts.push(params); return success({}); },
    },
    respond: async () => success({}),
    stopSessionWork: async (sessionId) => { calls.cancelled.push(sessionId); return { removed: 0 }; },
    cancelTurn: async (sessionId) => { calls.cancelled.push({ cancelTurn: sessionId }); return { ok: true }; },
    callUnary: async (method, params) => { calls.cancelled.push({ method, params }); return success({ accepted: true }); },
  };
  class FakeBot {
    async sendPrivateMessage(id, text) { calls.sent.push({ kind: 'private', id, text }); }
    async sendGroupMessage(id, text) { calls.sent.push({ kind: 'group', id, text }); }
    async getImage({ file }) {
      calls.images.push(file);
      // Valid 1 × 1 PNG, supplied entirely in memory by the fixture gateway.
      return { base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3ioAAAAASUVORK5CYII=' };
    }
    async fetchFaceEntity(id) { calls.faces.push(id); return null; }
    // 群信息：群名落盘测试用。groupInfo[群号] 可指定群名（'' = 空名），false = 模拟网关报错；
    // 不传时默认返回 `fixture-group-<群号>`。
    async getGroupInfo(groupId) {
      calls.groupInfo.push(groupId);
      const gid = String(groupId);
      if (Object.prototype.hasOwnProperty.call(groupInfo, gid)) {
        const custom = groupInfo[gid];
        if (custom === false) throw new Error('fixture getGroupInfo failed');
        return { group_id: groupId, group_name: custom, member_count: 3 };
      }
      return { group_id: groupId, group_name: `fixture-group-${gid}`, member_count: 3 };
    }
    async request() { return { status: 'ok', retcode: 0, data: [{ emoji_id: 'fixture-sticker', url: 'https://public.invalid/sticker' }] }; }
  }
  let source = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8');
  // 去掉顶层 import（VM 里靠 context 注入提供这些绑定）。
  // 必须按行处理：这些 import 有**多行**写法，用单行正则（/^import[\s\S]*?;/gm）会在
  // 第一个分号处停下，把紧跟其后的正常代码一起删掉（曾把 `cfg.socialV2.voice = {…}`
  // 整段吞掉，导致语音相关断言在虚拟环境里悄悄失真）。
  source = source.split(/\r?\n/).reduce((acc, line) => {
    if (acc.droppingImport) {
      if (/;\s*$/.test(line)) acc.droppingImport = false;
      return acc;
    }
    if (/^import[\s{*]/.test(line) || /^import\s+['"]/.test(line)) {
      if (!/;\s*$/.test(line)) acc.droppingImport = true;
      return acc;
    }
    acc.out.push(line);
    return acc;
  }, { out: [], droppingImport: false }).out.join('\n');
  source = source.replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path.join(temp, 'src/bridge.js')).href));
  source = source.slice(0, source.indexOf("process.on('SIGINT'"));
  source = source.replace('  bot.onPrivateMessage(async (event) => {', `
  return {
    ensureSession, ensureSlangLearnerSession, resolvePresetName, deliverPrompt, drainPromptQueue,
    sendToQQ, sendMessagesV2, lastSendSucceeded, sendStickerV2, handleIncoming, startConsoleServer, cfg, state, api, promptQueues,
    getSocialV2State, appendSocialV2Message, recordSentMessagesV2,
    ensureGroupMeta, ensureFishGroupName, groupNameForMemory, rememberGroupName, warmGroupNames,
    fishChatWindows, evaluateConversationFishGuard, fishGuardSendBlock, recordFishWindow,
    buildWakePromptV2, buildWakeSnapshotV2, wakeFoldedNoticeV2, sendWakePromptV2, socialV2,
    // [localpatch:prompt-volume] 体积断言要能直接调那个纯函数（它只喂数据，判据在 core）。
    wakeVolumeLineV2,
    // [localpatch:t7-observability] 收尾→安静的耗时行：同样只喂三类事实（收尾时刻/安静时刻/
    //   观察窗），判据一律在 core 的 restDigest，桥接不重写阈值。
    restLineForV2,
    currentRoleHint, currentRoleHintV2, adminPromptLine, ownerMessageTag,
    memoryCardPromptBlock, recordMemoryInboxEvent, recordSelfMemoryEvent,
    refreshMode, modeAllowed, trackTurnEvent, replayPendingWakeReasonsV2,
    // 人的黑名单（deny.users）：入站按发送者拦截，见 test-blacklist.mjs
    senderBlocked, handlePokeNotice,
    collectors, setupSleepTimerV2,
    getInitialPrompt, setInitialPrompt, loadInitialPrompts, formatInitialPromptV2,
    initialPrompts, initialPromptMaxChars,
    extractMediaFromSegments, segmentsToText, fetchOneBotImage, fetchMediaData, resolveMediaList,
    emojiCdnCandidates, getImageDimensions, acceptImageBuffer, MAX_MEDIA_BYTES, bot,
    isConversationBusyV2, v2TurnStartAt, turnLeaseNoted, TURN_BUSY_LEASE_MS,
    settingFromDshNamespace, selfIdentityTextV2, buildWakeReminderPromptV2,
    getMode() { return currentMode; },
    setSnowlumaHealth(patch = {}) { Object.assign(snowlumaHealth, patch); },
    setSelfIdentity(display, id) {
      selfDisplayName = String(display ?? '');
      selfUserId = String(id ?? '');
      selfNickname = selfDisplayName.toLowerCase() || 'deepseek';
    },
    flushQueue, retireSession,
    // 上线补历史：测试可手动触发，不依赖真实 WebSocket / QQ。
    runHistoryCatchUp, historyCatchUpConfig, appendHistoryCatchupV2, fetchOneBotHistory,
    // 目的机制：测试可只读预览 / 手动触发 / 模拟回合回执（不连真 QQ）。
    runPurpose, purposeState, notePurposeTurnEnded, notePurposeOutbound, startPurposeLoop, warmPurposeState,
    // 对话收尾判断：测试可直接调内部函数（不连真 QQ）。
    closeConversationV2, assessClosureV2, closureConfigV2, closureSuppressesWake, noteClosureReopenV2,
    // [localpatch:memory-hold] 10 分钟静默缓冲：测试直接改 memoryLastActivityAt 到过期再 flush，不真等 10 分钟。
    flushMemoryHoldV2, scheduleMemoryHoldTimerV2, memoryHoldMsV2, isReviewCuePendingV2,
    // [localpatch:memory-choice] 会话静默后的写/不写分岔：测试直接拨状态/落定，不连真 QQ。
    isMemoryChoicePendingV2, resolveMemoryChoiceV2, maybeResolveMemoryChoiceAtTurnEndV2,
    completeReviewWriteV2, attachReviewSourceV2, parseReviewWriteArgs, reviewWriteCallArgs,
    // [localpatch:review-round] v46：测试直接验证整理轮发起/结束、发言提取与送回，不依赖真 WebSocket。
    startReviewRoundV2, isReviewRoundActiveV2, extractReviewSendTextV2, isReviewSpeechToolNameV2,
    rememberReviewBlockedSpeechV2, reviewRoundBlockedSpeech,
    formatReviewRoundSpeechPromptV2, deliverReviewRoundSpeechV2,
    voiceCfg, voiceLibrary, resolveVoicePathForV2, resolveVoicePathForOperator, synthesizeVoiceText,
    voiceBudgetCheck, sendVoiceV2, sendVoiceForV2, assertOutboundAuditOk,
    setMode(value) { currentMode = value; },
    setReady(value) { dshReady = value; },
    setPresets(value) { dshPresetIds = value; dshDefaultPreset = 'standard'; },
    resetEpoch() { sessionEpoch++; },
    // [localpatch:degradation-log] 降级/高危事件记账（bridge 顶层包装，测试直接调）
    noteDegradation,
  };
  bot.onPrivateMessage(async (event) => {`);
  const timers = new Set();
  const context = vm.createContext({
    fs, os, path, http, crypto, fileURLToPath, URL, Buffer, AbortSignal, console: { log() {}, error() {} },
    fetch: fakeFetch,
    // 锁文件探测用（bridge.js 顶层的 consolePortInUse）；
    // 固定桩掉：测试不应该真去 netstat 宿主机。
    execFileSync: () => '',
    // process 桩要带 env：voice-core / bridge 会读 process.env.FFMPEG_PATH、FFPROBE_PATH 等。
    // 之前只给 pid/platform/kill/exit，导致 `process.env.FFMPEG_PATH` 直接抛 TypeError。
    // DSH_HOME 指向临时目录：记忆卡的 inbox / 注入块只能写在 fixture 里，绝不能碰真实用户数据。
    // [localpatch:harness-hermetic] 必须也桩 USERPROFILE：bridge.js 的 CHARACTER_ROOT_FOR_DIGEST()
  // 直接读 process.env.USERPROFILE 并兜底 'C:/Users/Muxi'，只给 DSH_HOME 会让「【昨天】/房间/日记/
  // leaves」这些段落到**真实**角色目录去读——黄金样本于是随线上数据漂移（真实踩过：2026-11-21 23:50
  // 真实 daily digest 落盘后，golden-wake 6 场景全部报漂移，其实代码没动）。指向 temp/home 后
  // 角色根 = temp/home/.dsh/coreecho/characters/<id>，全部落空或由 files 夹具提供。
  process: { pid: process.pid, platform: process.platform, kill: process.kill, env: { DSH_HOME: path.join(temp, 'dsh'), USERPROFILE: path.join(temp, 'home') }, exit: (code) => { throw new Error('unexpected exit ' + code); } },
    setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); timers.add(timer); return timer; },
    clearTimeout, setInterval: () => ({ unref() {} }), clearInterval: () => {},
    NodeApiClient: class { constructor() { return api; } },
    SnowLumaWebSocketClient: FakeBot, text: (s) => s,
    discoverDshLaunchToken: () => '', unwrap, createTurnCollector, createBiliMemory, fetchVideoInfo,
    // DSH 端口兜底：isLoopbackBaseUrl 是真身（纯函数），两条探测是桩——
    // 测试不该在宿主机上真跑 netstat / 真去连 3080。
    isLoopbackBaseUrl,
    probeDshBaseUrl: async () => true,
    discoverDshBaseUrl: async () => null,
    ...markdown, ...sensitive, ...wait, ...safeFetch, ...forward, ...selfIdentity, ...slang, ...sticker,
    ...modelPrices, ...tokenLedger, ...voiceLib, ...voiceEmotion, ...stateAcl, ...presetPrompt, ...fishGuard,
    ...degradation,
    ...coreTerminal,
    tierRecordFilter, // [localpatch:core-tier-pool] 见 bridge.js 同名 import
    // [localpatch:bridge-core-line] Phase 5 第一波：抽出的 CORE 提示词工厂靠 context 注入
    ...coreLineModule,
    ...cognitionLineModule,
    // [localpatch:diary-md] 日记一天一篇：bridge.js 顶层 import 的两块纯函数（2026-12-10）。
    //   不注入 → digestPromptLine 一进【昨天】分支就 ReferenceError，
    //   golden-wake 从 12-09 起就一直红着（repairPromptText 也是同一类漏注入）。
    parseDiaryMarkdown, repairPromptText, renderDiaryDigest,
    // [localpatch:notes-qq] 见顶部同名注释：renderNotes 是桥接唤醒提示词里那段的唯一渲染器。
    ...notesModule,
    // [localpatch:review-wake] 见顶部同名注释：整理锚点/候选 + 注入预算的判据都在 core。
    ...reviewAnchor, reviewAnchor, createReviewStore, applyPromptBudget,
    promptBudgetDigest, shouldLogPromptBudget, resolvePromptBudget,
    // [localpatch:working-wire] 工作台判据：全量给进去，桥接只用其中两个函数。
    normalizeWorkingConfig, selectWorkingForInjection, fromPendingThoughts,
    // [localpatch:cognition-relation-slot] 关系档位口径（core 层唯一出口）+ 人物卡三件套。
    ...venueGate, ...personCard,
    ...stagePendingModule,
    // [localpatch:memory-intent-wire] 3d：意图接线模块 + core 规则函数（bridge.js 顶层 import 被整段删）。
    ...memoryIntentWireModule, ...memoryIntentModule,
    ...llmLineModule,
    ...reviewLineModule,
    inferPurpose, cognize, kgFromJSON, personaStanceSection,
    ...qqAt,
    ...biliRoutes,
    ...slangRoutes,
    ...stickerRoutes,
    ...sendRoutesMod,
    ...socialV2QueryRoutesMod,
    ...socialV2WaitRoutesMod,
    ...socialV2MediaRoutesMod,
    ...socialV2SendRoutesMod,
    ...socialV2SessionRoutesMod,
    ...socialRoutesMod,
    ...modelOptions,
    ...dshModelFollow,
    ...commandSpam,
    createOutbox,
    ...voiceDiagnostics,
    ...allowlist,
    ...personaIdentity,
    ...dshHealth,
    synthesizeToFile,
    ...adminIdentity, ...roleCard, ...personaLayers, ...wakePolicy, ...groupPolicy, ...actionPlanner, ...sessionMap, ...contextTelemetry, ...memoryCard, ...vectorMemory, ...memoryRoute, ...affect, ...recallRerank, ...biliCard, ...characterStore, ...historyCatchup,
    ...questionAnswers, ...ownerAudit, ...turnGuard, ...gateEvents,
    // [localpatch:repeat-guard][localpatch:reply-ledger] 这两个模块的导出同样要注入 VM 上下文：
    // harness 会把 bridge.js 顶层的 import 整段删掉，漏注入就是 ReferenceError → 发送/wait 全 500。
    ...repeatGuard, ...replyLedger, ...contextSnapshot,
    // [localpatch:obs-inrepo][localpatch:vision-guard] 这两个是 bridge.js 顶层 import 的仓库内模块，
    // harness 删掉 import 后必须注入，否则 obsTap / parseImageDimensions 直接 ReferenceError。
    ...opsLog, ...visionGuard, ...visionProviders, // [localpatch:vision-follows-model] findProfileDir/loadProviders/planDescribeCandidates
    ...purposeEngine,
    // [localpatch:outreach-cognition] bridge 顶层还 import 了 cognizeOutreach/noteOutreachFeedback，
    // 同样必须注入：漏了就是 purposeTick/主动搭话路径 ReferenceError。
    ...outreachCognition,
    // [localpatch:memory-stage-keep] 认知块的分层状态依赖 stageInventory（bridge 顶层 import）。
    ...memoryStage,
    ...conversationClosure,
    ...sessionRollover,
    ...wakeBatch,
    ...wakeFilter,
    ...wakeRhythm,
    // [localpatch:config-bom] bridge 顶层 import 在 VM 里被剥掉，统一配置的解析入口要显式注入，
    // 否则 readUnifiedMemorySettings() 会一直走 catch → 全默认值（BOM 事故同款症状）。
    parseConfigText,
    // 角色系统在 fixture 里等价于「没有角色」：当前角色 null，记忆卡指向 temp/dsh/coreecho/memory。
    // 不能直接用真实 character-store 的 DSH_HOME（它在主进程 import 时已固定）。
    readCurrentCharacter: () => null,
    activePersonaFile: () => '',
    readPersonaLayerText: () => '',
    activeBiliDir: () => path.join(temp, 'dsh', 'coreecho', 'bili'),
    activePlatformStateDir: (legacyDir) => legacyDir,
    activeMemoryPaths: () => {
      const dir = path.join(temp, 'dsh', 'coreecho', 'memory');
      return {
        dir,
        json: path.join(dir, 'memory-card.json'),
        markdown: path.join(dir, 'memory-card.md'),
        promptQq: path.join(dir, 'memory-card-prompt-qq.md'),
        promptBili: path.join(dir, 'memory-card-prompt-bili.md'),
        inbox: path.join(dir, 'memory-inbox.jsonl'),
        fullJsonl: path.join(dir, 'memory-card-full.jsonl'),
        fullStats: path.join(dir, 'memory-card-full-stats.json'),
        fullJson: path.join(dir, 'memory-card-full.json'),
        fullMarkdown: path.join(dir, 'memory-card-full.md'),
      };
    },
    isCurrentEpoch: () => true,
    // ACL 收紧会 spawn icacls 去改**真实**文件系统；测试不该做这件事（同理见下面的
    // cleanupTemp / processAudioVolume 桩）。桩成成功，让 hardenStateDirAcl 走正常分支。
    hardenDir: () => ({ ok: true, detail: 'stub' }),
    // 音量靠 ffmpeg；测试环境不该真跑 ffmpeg（也不该在沙箱里 spawn）。
    // 默认桩成"按倍数记账但不转码"，调用方可用 globals 覆盖来断言真实行为。
    processAudioVolume: async (file, { volume = 1, normalize = false, loudness = 'normal' } = {}) => {
      const v = Number(volume);
      const changed = normalize === true || Math.abs(v - 1) > 1e-9;
      return {
        path: changed ? `${file}.vol` : file,
        converted: changed,
        applied: changed,
        volume: normalize ? 1 : v,
        loudness: normalize ? -16 : null,
        mode: normalize ? 'loudnorm' : (changed ? 'volume' : 'original'),
        detail: normalize ? `智能音量（响度归一 ${loudness === 'loud' ? -13 : loudness === 'quiet' ? -20 : -16} LUFS）`
          : (changed ? `音量 ${Math.round(v * 100)}%` : '原始音量')
      };
    },
    cleanupTemp: () => {},
    ...globals,
  });
  // Execute the pure model view in the bridge realm. Its plain-object checks
  // should see the same prototypes as real bridge messages, just as in Node.
  const modelViewSource = fs.readFileSync(path.join(root, 'plugins/coreecho-plus/lib/qq-model-view.js'), 'utf8').replace(/^export /gm, '');
  vm.runInContext(`Object.assign(globalThis, (() => { ${modelViewSource}\nreturn { compactModelMessage, compactModelData, serializeModelData }; })());`, context);
  vm.runInContext(source + '\nglobalThis.auditReady = main();', context);
  const bridge = await context.auditReady;
  // 夹具默认模拟“SnowLuma 已连接”；通道断开用例会显式 setSnowlumaHealth({connected:false})。
  bridge.setSnowlumaHealth({ connected: true, lastSendOkAt: Date.now(), lastSendFailAt: 0 });
  bridge.setPresets(['standard', 'qq-chat', 'qq-chat-v2']);
  bridge.setReady(true);
  return { ...bridge, calls, temp, async close() {
    for (const timer of timers) clearTimeout(timer);
    fs.rmSync(temp, { recursive: true, force: true });
  } };
}
