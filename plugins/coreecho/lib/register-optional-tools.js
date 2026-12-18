import path from 'node:path';

/**
 * Register optional host tools whose enablement comes from unified config.
 * Each integration is isolated so a failure does not prevent the others.
 */
export function registerOptionalTools({
  ctx,
  readUnified,
  pluginLog,
  registerCua,
  registerDispatch,
  registerCoopanion,
  registerDiary,
  registerReview,
  registerNotes,
  registerMemoryFind,
  registerAgentTask,
  registerMemoryAgency,
  registerMemoryCorrection,
  qqbotRoot,
}) {
  // CUA computer operation provider; disabled means no provider or tool is registered.
  try {
    const cuaCfg = readUnified().config?.cua ?? {};
    registerCua(ctx, { enabled: cuaCfg.enabled === true, log: (m) => pluginLog(m) });
  } catch (error) {
    pluginLog('[cua] 注册失败：', String(error?.message ?? error));
  }

  // Read-only research dispatch tool.
  try {
    const dispatchCfg = readUnified().config?.dispatch ?? {};
    registerDispatch(ctx, { enabled: dispatchCfg.enabled === true, log: (m) => pluginLog(m) });
  } catch (error) {
    pluginLog('[dispatch] 注册失败：', String(error?.message ?? error));
  }

  // Coopanion instruction bridge and alarm receipt tracking.
  try {
    const coopanionCfg = readUnified().config?.coopanion ?? {};
    registerCoopanion(ctx, {
      enabled: coopanionCfg.enabled === true,
      log: (m) => pluginLog(m),
      alarmsFile: coopanionCfg.alarmsFile
        || 'D:\\软件\\Coopanion\\data\\home\\companion\\alarms.json',
      pendingFile: coopanionCfg.pendingFile
        || path.join(qqbotRoot, 'state', 'coopanion-pending.json'),
      pollIntervalMs: coopanionCfg.pollIntervalMs || 30_000,
    });
  } catch (error) {
    pluginLog('[coopanion] 注册失败：', String(error?.message ?? error));
  }

  // 日记本的两支笔（MEMORY-ARCHITECTURE §16）：默认给她本子和笔，配置里 diary.enabled=false 才收回。
  try {
    if (typeof registerDiary === 'function') {
      const diaryCfg = readUnified().config?.diary ?? {};
      registerDiary(ctx, { enabled: diaryCfg.enabled !== false, log: (m) => pluginLog(m) });
    }
  } catch (error) {
    pluginLog('[diary] 注册失败：', String(error?.message ?? error));
  }

  // [localpatch:review-anchor] 会话整理的两支笔（review_write / review_open）。
  // 默认关（灰度纪律）：开关是 config.json 的 review.enabled === true，
  // 夜里那轮的候选清单由唤醒侧摆出，这里只给她「写」和「打开」两个动作。
  try {
    if (typeof registerReview === 'function') {
      const reviewCfg = readUnified().config?.review ?? {};
      registerReview(ctx, { enabled: reviewCfg.enabled === true, log: (m) => pluginLog(m) });
    }
  } catch (error) {
    pluginLog('[review] 注册失败：', String(error?.message ?? error));
  }

  // [localpatch:notes-global] 全局注入段：最近两天的日记 + 整理稿锚点（DSH 侧，所有会话/场景）。
  // 为什么单开一段：桥接那份只在 QQ 生效，用户要的是全局；桥接已退掉锚点与日记摘要，这里当唯一来源。
  // 默认开：只读、不进工具白名单，配置里 notes.enabled=false 才收回。
  try {
    if (typeof registerNotes === 'function') {
      const notesCfg = readUnified().config?.notes ?? {};
      registerNotes(ctx, {
        enabled: notesCfg.enabled !== false,
        log: (m) => pluginLog(m),
        getReviewConfig: () => readUnified().config?.review ?? {},
        // [localpatch:day-digest] 「今天的消息」要读 <repo>/state/social-v2.json；不传 stateDir 就只剩 B 站那行。
        stateDir: qqbotRoot ? path.join(qqbotRoot, 'state') : '',
      });
    }
  } catch (error) {
    pluginLog('[notes] 注册失败：', String(error?.message ?? error));
  }

  // [localpatch:memory-find] 她「自己翻」的那只手（memory_find）。
  // 默认开：只读，不进注入，关它的理由只有一个——想让她老实说「记不清」而不是去翻。
  try {
    if (typeof registerMemoryFind === 'function') {
      const findCfg = readUnified().config?.memoryFind ?? {};
      registerMemoryFind(ctx, { enabled: findCfg.enabled !== false, log: (m) => pluginLog(m) });
    }
  } catch (error) {
    pluginLog('[memory-find] 注册失败：', String(error?.message ?? error));
  }

  // 行动层入口（世界模型三段式的第二段）：默认关；开着且 shadow 时只记「它想调哪个工具」不执行。
  try {
    if (typeof registerAgentTask === 'function') {
      const agentCfg = readUnified().config?.agent ?? {};
      registerAgentTask(ctx, {
        enabled: agentCfg.enabled === true,
        shadow: agentCfg.shadow !== false,
        maxSteps: agentCfg.maxSteps || 1,
        allowedLevels: Array.isArray(agentCfg.allowedLevels) && agentCfg.allowedLevels.length ? agentCfg.allowedLevels : ['read'],
        model: agentCfg.model || '',
        log: (m) => pluginLog(m),
      });
    }
  } catch (error) {
    pluginLog('[agent-task] 注册失败：', String(error?.message ?? error));
  }

  // [localpatch:memory-agency] 记忆自主权（P0-3c）：keep_memory / letgo_memory。
  // 默认关：写自己记忆的权限显式给（memoryCard.agency.enabled=true 才注册）。
  try {
    if (typeof registerMemoryAgency === 'function') {
      const agencyCfg = readUnified().config?.memoryCard?.agency ?? {};
      registerMemoryAgency(ctx, {
        enabled: agencyCfg.enabled === true,
        config: readUnified().config ?? {},
        log: (m) => pluginLog(m),
      });
    }
  } catch (error) {
    pluginLog('[memory-agency] 注册失败：', String(error?.message ?? error));
  }

  // [localpatch:memory-correction] 第四支笔：纠正（与 keep/letgo 同一把钥匙 memoryCard.agency.enabled）
  // 不另开开关——多一个开关就多一处会被忘记打开的地方（PITFALLS #164「注册 ≠ 能用」的同款教训）。
  try {
    if (typeof registerMemoryCorrection === 'function') {
      const agencyCfg = readUnified().config?.memoryCard?.agency ?? {};
      registerMemoryCorrection(ctx, {
        enabled: agencyCfg.enabled === true,
        config: readUnified().config ?? {},
        log: (m) => pluginLog(m),
      });
    }
  } catch (error) {
    pluginLog('[memory-correction] 注册失败：', String(error?.message ?? error));
  }
}
