// plugins/coreecho-plus/lib/routes-socialv2-session.js — 由 src/bridge.js 原样搬出的注入式路由块（核心提取 P7b-2）。
//
// 路由：/api/socialV2/config、/api/socialV2/activity、/api/socialV2/local-filter、/api/socialV2/reset、/api/socialV2/state、/api/socialV2/prompt、/api/socialV2/snapshot、/api/socialV2/unread、/api/socialV2/recent、/api/socialV2/mark-read、/api/socialV2/close、/api/socialV2/wake-config、/api/socialV2/group-policy、/api/socialV2/limit-mute、/api/socialV2/states、/api/socialV2/wake、/api/socialV2/history-catchup、/api/socialV2/initial-prompt
// 契约：handleSocialV2SessionRoutes(deps) 返回 true=已回应；false=没有命中，交回桥接继续派发。
// 所有桥接状态与工具函数都按调用注入（VM harness 会删桥接顶层 import，见 P4b-1 case）。
// 桥接里会被整体重新赋值的 let 变量走 bridgeVars 的 getter/setter（改的是桥接那一份）。

export const SOCIALV2SESSIONROUTES_ROUTES = Object.freeze(["/api/socialV2/config","/api/socialV2/activity","/api/socialV2/local-filter","/api/socialV2/reset","/api/socialV2/state","/api/socialV2/prompt","/api/socialV2/snapshot","/api/socialV2/unread","/api/socialV2/recent","/api/socialV2/mark-read","/api/socialV2/close","/api/socialV2/wake-config","/api/socialV2/group-policy","/api/socialV2/limit-mute","/api/socialV2/states","/api/socialV2/wake","/api/socialV2/history-catchup","/api/socialV2/initial-prompt"]);

export async function handleSocialV2SessionRoutes(deps) {
  const {
    GROUP_POLICY_FILE,
    LIMIT_MUTE_FILE,
    ROOT,
    SOCIAL_V2_FILE,
    acknowledgeMessagesV2,
    agentTokenOk,
    api,
    assessClosureV2,
    atomicWriteJson,
    bridgeVars,
    buildContextSnapshot,
    buildReplyStateLine,
    buildSlangContext,
    buildStickerContext,
    buildStickerStrategyHint,
    buildWaitNote,
    cancelReplyCheckV2,
    canonicalV2Key,
    cfg,
    clearAllPendingWakeLeases,
    clearAllSocialV2Timers,
    closeConversationV2,
    closureConfigV2,
    closureStatus,
    collectors,
    computeWakeSafetyV2,
    confirmedSlangListV2,
    currentRoleHint,
    currentRoleHintV2,
    drainAllPromptQueues,
    ensureGroupMeta,
    ensureWakeableV2,
    forgetAgentToken,
    formatMemoryV2,
    formatParticipationV2,
    gateEvents,
    getSocialV2State,
    groupProfile,
    initialPromptMaxChars,
    initialPrompts,
    isSleepingConfigV2,
    log,
    markReadCalledKeys,
    memoryCardPromptBlock,
    memoryMode,
    modeAllowed,
    modelAppliedKeys,
    modelAppliedSessions,
    normalizeGroupPolicy,
    normalizeHistoryConfig,
    normalizeLocalFilter,
    normalizeSpeakerIdsV2,
    noteModelMessagesV2,
    path,
    pendingSendToolCalls,
    pendingWakeKeys,
    personaInjectionMode,
    pickWakeTriggersV2,
    preSleepRestV2,
    preSleepWaitBlockedV2,
    readBody,
    readConfigObject,
    readGroupPolicy,
    readLimitMutes,
    readRoleState,
    readThroughSeqV2,
    refreshAllDefaultWakeConfigsV2,
    replyStateOf,
    replyTimingV2,
    req,
    requestedReadThroughSeqV2,
    retireSession,
    reverse,
    runHistoryCatchUp,
    saveSocialV2State,
    saveState,
    scheduleProactiveCheckV2,
    seenForwardIds,
    selfIdentityTextV2,
    sendJson,
    sendToolSucceededSessions,
    sendWakePromptV2,
    sessionModels,
    sessionPromises,
    setInitialPrompt,
    setupSleepTimerV2,
    snapshotReplyState,
    socialV2,
    stickerEnabled,
    stickerMatchDueV2,
    stickerMatchFor,
    stopRetiredSessionWork,
    syncStickerLibrary,
    toolCallNames,
    turnLeaseNoted,
    unreadNoticeV2,
    url,
    v2SessionAllowed,
    v2ToolEnabled,
    v2TurnStartAt,
    voiceCfg,
    voiceLibrary,
    wakeConfigMissCount,
    wakeConfigUpdatedKeys,
  } = deps;
  // ── 二代仿真模式（reserved2）内部 Agent API ─────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/socialV2/config') {
    sendJson({ ok: true, config: cfg.socialV2 ?? {} });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/config') {
    const body = await readBody();
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    // current 必须是「当前**生效**的 socialV2」，而不是文件里恰好写着的那一份。
    //
    // config.json 里没有 socialV2 段（或该段不是普通对象）时，旧写法 current={} 会让下面所有
    // `current.xxx ?? 默认` 的兜底全部落空，并把只剩本次提交字段的段落盘。最危险的一处是工具开关
    // 归一化：`typeof merged.tools[k] !== 'boolean'` 时写的是 `current.tools?.[k] !== false` ——
    // current 为空 → undefined !== false → true，于是**一次控制台保存就把默认关闭的
    // setStickerRemark / sendVoice 静默打开**（它们默认 false 是有意的：一个是风险操作，
    // 一个是需要先准备语音库的强表达）。cfg.socialV2 是「文件 + 默认值」深度合并后的运行时配置，
    // 用它兜底才和真正生效的设置一致（也就不会再出现"文件里没有 → 保存一次就变了"）。
    const fileV2 = (file.socialV2 && typeof file.socialV2 === 'object' && !Array.isArray(file.socialV2))
      ? file.socialV2
      : null;
    const current = fileV2 ?? ((cfg.socialV2 && typeof cfg.socialV2 === 'object') ? cfg.socialV2 : {});
    const merged = { ...current, ...body };
    // 子对象必须是非 null 对象；null/数组/基本类型会覆盖默认值导致工具开关被绕过，这里直接保留当前值。
    for (const sub of ['tools', 'wake', 'send', 'wait', 'proactive', 'sticker', 'feedback', 'context', 'history', 'attendGate']) {
      if (body[sub] !== undefined && (body[sub] === null || typeof body[sub] !== 'object' || Array.isArray(body[sub]))) {
        merged[sub] = current[sub] ?? {};
      }
    }
    if (merged.autoReplyCheckMs !== undefined) {
      const n = Number(merged.autoReplyCheckMs);
      merged.autoReplyCheckMs = Number.isFinite(n) ? Math.max(1000, Math.round(n)) : (current.autoReplyCheckMs ?? 30000);
    }
    // tools：只接受布尔开关
    const toolFlags = ['getPrompt', 'getUnread', 'getRecent', 'socialState', 'sendGroup', 'sendPrivate', 'reply', 'sendBurst', 'sendMessage', 'waitMessages', 'feedback', 'getMyRecent', 'getMessageDetail', 'getActiveMembers', 'setWakeConfig', 'markRead', 'memory', 'slangQuery', 'slangSubmit', 'getImages', 'getForwardMsg', 'sendPoke', 'listStickers', 'getStickerImage', 'sendSticker', 'setStickerRemark', 'stickerNote', 'collectSticker', 'getSelfImage', 'sendVoice'];
    if (body.tools && typeof body.tools === 'object') {
      merged.tools = { ...(current.tools ?? {}), ...body.tools };
      for (const k of toolFlags) {
        if (typeof merged.tools[k] !== 'boolean') merged.tools[k] = current.tools?.[k] !== false;
      }
    }
    // wake：数值与字符串数组归一化
    if (body.wake && typeof body.wake === 'object') {
      merged.wake = { ...(current.wake ?? {}), ...body.wake };
      for (const k of ['sleepMinMs', 'sleepMaxMs', 'recommendedSleepMinMs', 'recommendedSleepMaxMs', 'recommendedProbability', 'batchWindowMs', 'batchWindowPrivateMs', 'batchWindowDirectMs', 'maxWakePerMinute', 'maxWakePerHour', 'noActionLimit', 'backlogMaxSessions', 'maxWakeConfigReminders', 'preSleepWaitMs']) {
        if (merged.wake[k] !== undefined) {
          const n = Number(merged.wake[k]);
          merged.wake[k] = Number.isFinite(n) ? n : current.wake?.[k] ?? 0;
          // 毫秒/次数类字段统一非负取整；概率字段单独 clamp。
          if (k !== 'recommendedProbability') merged.wake[k] = Math.max(0, Math.round(merged.wake[k]));
        }
      }
      if (merged.wake.recommendedProbability !== undefined) merged.wake.recommendedProbability = Math.min(1, Math.max(0, Number(merged.wake.recommendedProbability) || 0));
      if (merged.wake.preSleepWaitEnabled !== undefined) merged.wake.preSleepWaitEnabled = merged.wake.preSleepWaitEnabled === true;
      if (merged.wake.recommendedDefaultInfinite !== undefined) merged.wake.recommendedDefaultInfinite = merged.wake.recommendedDefaultInfinite === true;
      if (merged.wake.recommendedPoke !== undefined) merged.wake.recommendedPoke = merged.wake.recommendedPoke === true;
      if (merged.wake.recommendedKeywords !== undefined) {
        merged.wake.recommendedKeywords = (Array.isArray(merged.wake.recommendedKeywords) ? merged.wake.recommendedKeywords : String(merged.wake.recommendedKeywords).split(/[,，\s]+/)).map(String).filter(Boolean);
      }
      if (merged.wake.defaultMode !== 'active') merged.wake.defaultMode = 'diving';
      if (merged.wake.recommendedHint !== undefined) merged.wake.recommendedHint = String(merged.wake.recommendedHint ?? '');
    }
    // send：数值归一化
    if (body.send && typeof body.send === 'object') {
      merged.send = { ...(current.send ?? {}), ...body.send };
      for (const k of ['burstMaxMessages', 'burstIntervalMinMs', 'burstIntervalMaxMs', 'longGapProbability', 'longGapMinMs', 'longGapMaxMs', 'maxSendPerMinute', 'maxSendPerHour', 'maxMessageChars', 'maxGapMs', 'gapBaseMs', 'gapPerCharMs']) {
        if (merged.send[k] !== undefined) {
          const n = Number(merged.send[k]);
          merged.send[k] = Number.isFinite(n) ? n : current.send?.[k] ?? 0;
          // 次数/毫秒/字符数统一非负取整；概率字段单独 clamp。
          if (k !== 'longGapProbability') merged.send[k] = Math.max(0, Math.round(merged.send[k]));
        }
      }
      if (merged.send.longGapProbability !== undefined) merged.send.longGapProbability = Math.min(1, Math.max(0, Number(merged.send.longGapProbability) || 0));
      if (merged.send.burstEnabled !== undefined) merged.send.burstEnabled = merged.send.burstEnabled === true;
      if (merged.send.recommendedHint !== undefined) merged.send.recommendedHint = String(merged.send.recommendedHint ?? '');
    }
    // wait：数值归一化
    if (body.wait && typeof body.wait === 'object') {
      merged.wait = { ...(current.wait ?? {}), ...body.wait };
      for (const k of ['defaultMs', 'minMs', 'maxMs', 'defaultQuietMs', 'minQuietAfterNewMs', 'maxBatchMessages', 'maxBatchChars']) {
        if (merged.wait[k] !== undefined) {
          const n = Number(merged.wait[k]);
          merged.wait[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : current.wait?.[k] ?? 5000;
        }
      }
    }
    // proactive：主动机会参数
    if (body.proactive && typeof body.proactive === 'object') {
      merged.proactive = { ...(current.proactive ?? {}), ...body.proactive };
      for (const k of ['checkIntervalMinMs', 'checkIntervalMaxMs', 'idleThresholdMs', 'probability']) {
        if (merged.proactive[k] !== undefined) {
          const n = Number(merged.proactive[k]);
          merged.proactive[k] = Number.isFinite(n) ? n : current.proactive?.[k] ?? 0;
          // 毫秒类字段统一非负取整；概率字段单独 clamp。
          if (k !== 'probability') merged.proactive[k] = Math.max(0, Math.round(merged.proactive[k]));
        }
      }
      if (merged.proactive.enabled !== undefined) merged.proactive.enabled = merged.proactive.enabled === true;
      if (merged.proactive.probability !== undefined) merged.proactive.probability = Math.min(1, Math.max(0, Number(merged.proactive.probability) || 0));
    }
    // sticker：表情包体系参数归一化
    if (body.sticker && typeof body.sticker === 'object') {
      merged.sticker = { ...(current.sticker ?? {}), ...body.sticker };
      if (merged.sticker.enabled !== undefined) merged.sticker.enabled = merged.sticker.enabled === true;
      for (const k of ['syncTtlMs', 'maxListCount', 'promptMaxStickers']) {
        if (merged.sticker[k] !== undefined) {
          const n = Number(merged.sticker[k]);
          merged.sticker[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : current.sticker?.[k] ?? 0;
        }
      }
      if (merged.sticker.maxListCount !== undefined) merged.sticker.maxListCount = Math.min(500, Math.max(1, merged.sticker.maxListCount));
      if (merged.sticker.promptMaxStickers !== undefined) merged.sticker.promptMaxStickers = Math.min(30, Math.max(1, merged.sticker.promptMaxStickers));
      if (merged.sticker.includeInPrompt !== undefined) merged.sticker.includeInPrompt = merged.sticker.includeInPrompt === true;
      if (body.sticker.collect && typeof body.sticker.collect === 'object') {
        merged.sticker.collect = { ...(current.sticker?.collect ?? {}), ...body.sticker.collect };
        if (merged.sticker.collect.enabled !== undefined) merged.sticker.collect.enabled = merged.sticker.collect.enabled === true;
        for (const k of ['maxPerMinute', 'maxPerHour', 'maxRemarkChars']) {
          if (merged.sticker.collect[k] !== undefined) {
            const n = Number(merged.sticker.collect[k]);
            merged.sticker.collect[k] = Number.isFinite(n) ? Math.max(0, Math.round(n)) : current.sticker?.collect?.[k] ?? 0;
          }
        }
      }
    }
    // vision：图片能力 auto / true / false
    if (body.vision && typeof body.vision === 'object') {
      merged.vision = { ...(current.vision ?? {}), ...body.vision };
      const mode = String(merged.vision.imageInput ?? 'auto').toLowerCase();
      merged.vision.imageInput = ['auto', 'true', 'false'].includes(mode) ? mode : 'auto';
    }
    // feedback：数值/布尔归一化
    if (body.feedback && typeof body.feedback === 'object') {
      merged.feedback = { ...(current.feedback ?? {}), ...body.feedback };
      if (merged.feedback.maxLength !== undefined) {
        const n = Number(merged.feedback.maxLength);
        merged.feedback.maxLength = Number.isFinite(n) ? Math.max(1, Math.round(n)) : current.feedback?.maxLength ?? 500;
      }
      if (merged.feedback.notifyOwnerOnError !== undefined) merged.feedback.notifyOwnerOnError = merged.feedback.notifyOwnerOnError === true;
    }
    // context：数值归一化
    if (body.context && typeof body.context === 'object') {
      merged.context = { ...(current.context ?? {}), ...body.context };
      for (const k of ['recentLimit', 'unreadLimit', 'contextWindow']) {
        if (merged.context[k] !== undefined) {
          const n = Number(merged.context[k]);
          merged.context[k] = Number.isFinite(n) ? Math.max(1, Math.round(n)) : current.context?.[k] ?? 20;
        }
      }
      for (const [name, fallback, min, max] of [['wakeMessageLimit', 12, 1, 100], ['wakeRecentLimit', 4, 0, 20], ['wakeMaxChars', 6000, 500, 20000]]) {
        const n = Number(merged.context[name] ?? fallback);
        merged.context[name] = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
      }
      // 会话滚动（2026-11-04）：阈值必须收敛到安全区间——0 = 该维度不启用，
      // 但 0 也是"每次都换"的危险值，所以 token/轮数阈值允许 0，其余有下限。
      for (const [name, fallback, min, max] of [
        ['rolloverContextTokens', 500000, 0, 2_000_000],
        ['rolloverTurns', 0, 0, 100_000],
        ['rolloverKeepRecent', 24, 4, 200],
        ['rolloverSummaryMaxChars', 700, 120, 4000],
        ['rolloverMinTurns', 2, 0, 1000]
      ]) {
        const n = Number(merged.context[name] ?? fallback);
        merged.context[name] = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
      }
      if (merged.context.rolloverEnabled !== undefined) merged.context.rolloverEnabled = merged.context.rolloverEnabled !== false;
      if (merged.context.rolloverSummary !== undefined) merged.context.rolloverSummary = merged.context.rolloverSummary !== false;
      if (merged.context.inlineWakeMessages !== undefined) merged.context.inlineWakeMessages = merged.context.inlineWakeMessages === true;
      // 2026-10-26：唤醒快照默认"从最近往回看"（更早的未读折叠）；显式 false 可恢复旧行为。
      if (merged.context.wakeFoldOld !== undefined) merged.context.wakeFoldOld = merged.context.wakeFoldOld !== false;
    }
    // history：上线补历史消息。只接受完整归一化后的对象，避免旧控制台/半套字段把默认值冲掉。
    if (body.history && typeof body.history === 'object') {
      merged.history = normalizeHistoryConfig({ ...(current.history ?? {}), ...body.history });
    }
    if (merged.enabled !== undefined) merged.enabled = merged.enabled === true;
    if (merged.provideRecommendations !== undefined) merged.provideRecommendations = merged.provideRecommendations === true;
    if (merged.agentPreset !== undefined) merged.agentPreset = String(merged.agentPreset ?? '');
    file.socialV2 = merged;
    atomicWriteJson(configFile, file);
    cfg.socialV2 = { ...(cfg.socialV2 ?? {}), ...merged };
    // 仅当“会影响默认唤醒配置”的字段变化时，才同步到仍使用默认配置的现有会话。
    // 避免只改发送/等待/工具开关时，意外重置正在等待的潜水/唤醒计划。
    const WAKE_DEFAULT_KEYS = [
      'defaultMode', 'recommendedDefaultInfinite',
      'recommendedSleepMinMs', 'recommendedSleepMaxMs',
      'recommendedProbability', 'recommendedKeywords',
      'recommendedAtMention', 'recommendedNameMention', 'recommendedQuestion', 'recommendedPoke',
      'sleepMinMs', 'sleepMaxMs', 'batchWindowMs',
      'batchWindowPrivateMs', 'batchWindowDirectMs'
    ];
    const wakeDefaultChanged = body.wake && typeof body.wake === 'object' &&
      WAKE_DEFAULT_KEYS.some((k) => Object.prototype.hasOwnProperty.call(body.wake, k));
    if (wakeDefaultChanged) refreshAllDefaultWakeConfigsV2();
    // 工具面变了必须换会话（2026-11-04）：工具定义是缓存前缀的一部分，
    // 中途增删会让整段前缀失效；而 MCP 工具表在 DSH 启动时就已固化，
    // 只有新建出来的会话才会拿到新工具面。
    if (body.tools && typeof body.tools === 'object') {
      const keys = Object.keys(bridgeVars.state.sessions);
      for (const k of keys) retireSession(k);
      if (keys.length) log(`控制台：工具开关变化，已退役 ${keys.length} 个会话（下次唤醒按新工具面新建）`);
    }
    log('控制台：二代仿真配置已更新');
    sendJson({ ok: true, config: cfg.socialV2 });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/socialV2/activity') {
    sendJson({ ok: true, paused: socialV2.paused });
    return true;
  }
  // 本地判断（免费漏斗）统计：设置页要在开真拦之前先看"会拦掉多少"。
  if (req.method === 'GET' && url.pathname === '/api/socialV2/local-filter') {
    const config = normalizeLocalFilter(cfg.socialV2?.wake ?? {});
    const totals = { blocked: 0, byReason: {} };
    const conversations = [];
    for (const [key, st] of socialV2.conversations.entries()) {
      const s = st?.localFilterStats;
      if (!s || !Number(s.blocked)) continue;
      totals.blocked += Number(s.blocked) || 0;
      for (const [r, n] of Object.entries(s.byReason ?? {})) {
        totals.byReason[r] = (Number(totals.byReason[r]) || 0) + (Number(n) || 0);
      }
      conversations.push({ key, blocked: Number(s.blocked) || 0, byReason: s.byReason ?? {}, lastAt: s.lastAt ?? 0, lastLabel: s.lastLabel ?? '' });
    }
    conversations.sort((a, b) => b.blocked - a.blocked);
    sendJson({ ok: true, config, totals, conversations: conversations.slice(0, 50) });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/activity') {
    const body = await readBody();
    const paused = body.paused === true;
    socialV2.paused = paused;
    if (paused) {
      clearAllSocialV2Timers();
      log('控制台：二代 AI 已暂停（唤醒/等待任务已停止）');
    } else {
      log('控制台：二代 AI 已恢复');
      for (const key of socialV2.conversations.keys()) {
      setupSleepTimerV2(key);
      scheduleProactiveCheckV2(key);
    }
    }
    saveSocialV2State();
    sendJson({ ok: true, paused: socialV2.paused });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/reset') {
    bridgeVars.sessionEpoch++;
    sessionPromises.clear();
    clearAllSocialV2Timers();
    drainAllPromptQueues('二代状态已重置');
    for (const key of [...socialV2.conversations.keys()]) {
      const sid = bridgeVars.state.sessions[key];
      if (sid) {
        delete bridgeVars.state.sessions[key];
        // 与 retireSession / session-reset / workspace-reset 一致：先让 DSH 停下这个会话的活。
        // 少了这一步，DSH 会继续跑完在途/排队的 turn（token 照烧、副作用照做），
        // 而桥接这边已经把所有映射删掉 —— 输出被静默丢弃，agentToken 也已轮换（它的 MCP 发送全部 403）。
        stopRetiredSessionWork(sid, key);
        sessionModels.delete(sid);
        modelAppliedSessions.delete(sid);
        modelAppliedKeys.delete(sid);
        reverse.delete(sid);
        collectors.delete(sid);
        v2TurnStartAt.delete(sid);
        turnLeaseNoted.delete(sid);
        toolCallNames.delete(sid);
        pendingSendToolCalls.delete(sid);
        sendToolSucceededSessions.delete(sid);
        // 订阅也要退掉，否则它会在每次重连时被重新 follow 并重发整份快照。
        api.events.forget?.(sid);
      }
      delete bridgeVars.state.sessionPolicies[key];
      forgetAgentToken(key);
      socialV2.conversations.delete(key);
      seenForwardIds.delete(key);
    }
    saveState();
    pendingWakeKeys.clear();
    clearAllPendingWakeLeases();
    wakeConfigUpdatedKeys.clear();
    markReadCalledKeys.clear();
    wakeConfigMissCount.clear();
    socialV2.paused = false;
    try { atomicWriteJson(SOCIAL_V2_FILE, { conversations: {} }); } catch (error) { log('重置二代状态：写空状态文件失败:', error?.message ?? error); }
    log('控制台：二代 AI 状态已重置（会话、定时器、唤醒配置已清空，工具日志保留）');
    sendJson({ ok: true });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/socialV2/state') {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('socialState')) { sendJson({ ok: false, error: '工具未启用：qq_social_state' }, 403); return true; }
    const st = getSocialV2State(key);
    sendJson({
      ok: true,
      key,
      wakeConfig: st.wakeConfig,
      wakeSafety: computeWakeSafetyV2(st.wakeConfig),
      unreadCount: st.unread.length,
      recentCount: st.recentMessages.length,
      lastWakeReason: st.lastWakeReason,
      lastAiReplyAt: st.lastAiReplyAt,
      ...(unreadNoticeV2(st) || {}),
      // 对话收尾：最近一次自然结束的位置 + 下次接法 + 是否还在冷却。
      closure: closureStatus(st.closure, Date.now()),
      closureAssessment: (() => {
        const a = assessClosureV2(key, st);
        return { verdict: a.verdict, score: a.score, reasons: a.reasons };
      })()
    });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/socialV2/prompt') {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('getPrompt')) { sendJson({ ok: false, error: '工具未启用：qq_get_prompt' }, 403); return true; }
    const st = getSocialV2State(key);
    // 让 prompt 里的表情摘要尽量新鲜：按 TTL 同步一次 QQ 收藏表情（失败不阻塞）。
    if (cfg.socialV2?.sticker?.enabled !== false) {
      try { await syncStickerLibrary(false); } catch {}
    }
    const roleState = readRoleState();
    const toolMap = {
      getPrompt: 'qq_get_prompt',
      getUnread: 'qq_get_unread_messages',
      getRecent: 'qq_get_recent_messages',
      socialState: 'qq_social_state',
      sendGroup: 'qq_send_group_message',
      sendPrivate: 'qq_send_private_message',
      reply: 'qq_reply',
      sendBurst: 'qq_send_burst',
      sendMessage: 'qq_send_message',
      waitMessages: 'qq_wait_for_messages',
      feedback: 'qq_report_feedback',
      getMyRecent: 'qq_get_my_recent_messages',
      getMessageDetail: 'qq_get_message_detail',
      getActiveMembers: 'qq_get_active_members',
      setWakeConfig: 'qq_set_wake_config',
      markRead: 'qq_mark_read',
      closeConversation: 'qq_close_conversation',
      memory: 'qq_memory_append / qq_memory_query / qq_memory_remove / qq_memory_clear',
      slangQuery: 'qq_slang_query',
      slangSubmit: 'qq_slang_submit',
      getImages: 'qq_get_message_images',
      getForwardMsg: 'qq_get_forward_msg',
      sendPoke: 'qq_send_poke',
      listStickers: 'qq_list_stickers',
      getStickerImage: 'qq_get_sticker_image',
      sendSticker: 'qq_send_sticker',
      setStickerRemark: 'qq_set_sticker_remark',
      stickerNote: 'qq_sticker_note',
      collectSticker: 'qq_collect_sticker',
      getSelfImage: 'qq_get_self_image',
      sendVoice: 'qq_send_voice / qq_list_voices'
    };
    const tools = cfg.socialV2?.tools ?? {};
    const stickerToolFlags = new Set(['listStickers', 'getStickerImage', 'sendSticker', 'setStickerRemark', 'stickerNote', 'collectSticker']);
    const enabledTools = [];
    for (const [flag, name] of Object.entries(toolMap)) {
      if (tools[flag] !== false && !(stickerToolFlags.has(flag) && !stickerEnabled())) enabledTools.push(name);
    }
    // [localpatch:reply-ledger] 模型压缩上下文后常常先调 qq_get_prompt 看状态，再看一眼就重答
    // （2026-11-20 事故里正是这个顺序）。这里把「最后一条回过没」一并给它。
    const promptReplyState = replyStateOf(st);
    sendJson({
      ok: true,
      key,
      time: new Date().toISOString(),
      // 机器人自己的身份：agent 需要它才能把「@樰」对到自己身上（issue #29）。
      self: {
        nickname: bridgeVars.selfDisplayName || null,
        userId: bridgeVars.selfUserId || null,
        line: selfIdentityTextV2().trim() || null
      },
      conversation: (() => {
        const m = /^group:(\d+)$/.exec(String(key));
        if (!m) return { key, kind: 'private', name: '', memberCount: 0 };
        const profile = groupProfile(key, getSocialV2State(key));
        return { key, kind: 'group', name: profile.name || '', memberCount: Number(profile.memberCount) || 0 };
      })(),
      role: (() => {
        const personaMode = url.searchParams.get('mode') === 'full'
          ? 'full'
          : (personaInjectionMode() === 'split' ? 'tone' : 'full');
        return { name: roleState.role ?? null, mode: personaMode, hint: bridgeVars.currentMode === 'reserved2' ? currentRoleHintV2(key, personaMode) : currentRoleHint(key, personaMode) };
      })(),
      memoryCard: memoryMode() === 'vector' ? '' : memoryCardPromptBlock(key).slice(0, 1500),
      memoryMode: memoryMode(),
      memoryHint: memoryMode() === 'vector' || memoryMode() === 'hybrid'
        ? '当前是向量记忆模式：提示词里注入的是按消息检索到的旧事，不在工具里返回整张记忆卡。'
        : '',
      recommended: cfg.socialV2?.provideRecommendations === false ? null : {
        wake: cfg.socialV2?.wake ?? {},
        send: cfg.socialV2?.send ?? {},
        wait: cfg.socialV2?.wait ?? {},
        proactive: cfg.socialV2?.proactive ?? {}
      },
      enabledTools,
      replyTiming: replyTimingV2(st),
      replyState: snapshotReplyState(promptReplyState),
      replyLine: buildReplyStateLine(promptReplyState).trim() || null,
      replyNote: buildWaitNote(promptReplyState, {}) || null,
      unreadCount: st.unread.length,
      recentCount: st.recentMessages.length,
      currentWakeConfig: st.wakeConfig,
      wakeSafety: computeWakeSafetyV2(st.wakeConfig),
      memory: formatMemoryV2(st),
      participation: formatParticipationV2(st),
      slang: {
        enabled: cfg.slang?.enabled !== false,
        entries: confirmedSlangListV2(),
        block: buildSlangContext(bridgeVars.slangEntries, cfg.slang?.injectMax ?? 8)
      },
      stickers: {
        enabled: cfg.socialV2?.sticker?.enabled !== false,
        total: bridgeVars.stickerEntries.length,
        context: cfg.socialV2?.sticker?.includeInPrompt !== false ? buildStickerContext(bridgeVars.stickerEntries, cfg.socialV2?.sticker?.promptMaxStickers ?? 8) : '',
        strategy: cfg.socialV2?.sticker?.includeInPrompt !== false ? buildStickerStrategyHint() : ''
      },
      // 对话收尾：给模型的当前判断参数 + 上次结束点；收不收由模型决定。
      closure: {
        config: closureConfigV2(),
        assessment: (() => {
          const a = assessClosureV2(key, st);
          return { verdict: a.verdict, score: a.score, reasons: a.reasons, signals: a.signals };
        })(),
        last: closureStatus(st.closure, Date.now())
      },
      // 语音库摘要：让 AI 一开始就知道有哪些语音可发（真发之前用 qq_list_voices 看详情）。
      voices: cfg.socialV2?.voice?.enabled === false ? { enabled: false } : {
        enabled: true,
        total: voiceLibrary().length,
        names: voiceLibrary().slice(0, 12).map((v) => v.name),
        maxSeconds: voiceCfg().maxSeconds,
        hint: '可用 qq_list_voices 查看语音库，再用 qq_send_voice 把其中一个当语音发出去'
      }
    });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/socialV2/snapshot') {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('getSnapshot')) { sendJson({ ok: false, error: '工具未启用：qq_get_context_snapshot' }, 403); return true; }
    const include = String(url.searchParams.get('include') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const st = getSocialV2State(key);
    const configured = cfg.socialV2?.snapshot ?? {};
    const caps = {
      unread: url.searchParams.get('unreadLimit') ?? configured.unread,
      recent: url.searchParams.get('recentLimit') ?? configured.recent,
      activeMembers: url.searchParams.get('activeLimit') ?? configured.activeMembers,
      textChars: url.searchParams.get('textChars') ?? configured.textChars,
    };
    const snapshot = buildContextSnapshot({
      key,
      st,
      groupName: groupProfile(key, st).name || '',
      include,
      caps,
      afterSeq: Number(url.searchParams.get('afterSeq') ?? 0) || 0,
    });
    sendJson({ ...snapshot, ...(unreadNoticeV2(st) || {}) });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/socialV2/unread') {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 30));
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('getUnread')) { sendJson({ ok: false, error: '工具未启用：qq_get_unread_messages' }, 403); return true; }
    const afterRaw = url.searchParams.get('afterSeq');
    const afterSeq = afterRaw === null ? null : Number(afterRaw);
    if (afterRaw !== null && (!/^\d+$/.test(afterRaw) || !Number.isSafeInteger(afterSeq) || afterSeq < 0)) {
      sendJson({ ok: false, error: 'afterSeq 必须是非负安全整数；从最早未读开始请传 0' }, 400);
      return true;
    }
    const st = getSocialV2State(key);
    // Preserve the old tail read by default; cursor paging lets a backlog
    // larger than one response be read completely, even outside recent.
    const messages = afterSeq === null ? st.unread.slice(-limit)
      : st.unread.filter((m) => Number.isSafeInteger(m.seq) && m.seq > afterSeq).slice(0, limit);
    const readThroughSeq = req.headers['x-agent-token'] ? noteModelMessagesV2(st, messages) : readThroughSeqV2(st);
    // 翻未读是最常见的新消息入口，同样带上表情推荐
    const stickerMatch = stickerMatchDueV2(key) ? stickerMatchFor(messages) : null;
    sendJson({ ok: true, key, unreadCount: st.unread.length, ...(stickerMatch ? { stickerMatch } : {}), messages, readThroughSeq, ...(unreadNoticeV2(st) || {}) });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/socialV2/recent') {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20));
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('getRecent')) { sendJson({ ok: false, error: '工具未启用：qq_get_recent_messages' }, 403); return true; }
    const st = getSocialV2State(key);
    const start = Math.max(0, st.recentMessages.length - offset - limit);
    const end = Math.max(0, st.recentMessages.length - offset);
    const messages = st.recentMessages.slice(start, end);
    const readThroughSeq = req.headers['x-agent-token'] ? noteModelMessagesV2(st, messages) : readThroughSeqV2(st);
    sendJson({ ok: true, key, messages, readThroughSeq, ...(unreadNoticeV2(st) || {}) });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/mark-read') {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('markRead')) { sendJson({ ok: false, error: '工具未启用：qq_mark_read' }, 403); return true; }
    const st = getSocialV2State(key);
    // 注意：不带 throughSeq 的调用会清空全部未读，这是**有意保留的兼容语义**
    // （旧 preset 与「没有水位」的收尾调用；见 acknowledgeMessagesV2 的注释与
    // test-token-economy 的 legacy 用例）。当前 preset 会明确要求带上 readThroughSeq 水位。
    const throughSeq = requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
    // 如果当前已经是“潜水”唤醒配置，且最近还有对话/刚被唤醒，不允许用 mark_read 直接回到潜水；
    // 必须先等够沉睡前观察窗口，避免“聊两句又去潜水”。
    if (isSleepingConfigV2(st.wakeConfig) && preSleepWaitBlockedV2(st)) {
      // 观察时长用 core 判据给出的 observeMs（契约①：不要再本地重算 300000）。
      const preSleepMs = Math.max(0, Number(preSleepRestV2(st).observeMs) || 0);
      const remaining = Math.max(0, preSleepMs - ((st.lastIncomingAt || 0) ? Date.now() - st.lastIncomingAt : 0));
      const remainMin = Math.ceil(remaining / 60000);
      // 被拒一次 +1（收尾判定：连续被拒 ≥2 次 → core judgeRest 放行，不再干等）。
      // 计数必须落盘：否则桥接一重启就又回到「永远等不到第二次拒绝」的状态。
      st.rejectedStreak = (Number(st.rejectedStreak) || 0) + 1;
      saveSocialV2State();
      sendJson({
        ok: false,
        code: 'PRE_SLEEP_WAIT_REQUIRED',
        error: `还不能通过 qq_mark_read 直接回到潜水：还需等待约 ${remainMin} 分钟无新消息，或调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察。如果等待期间有人发新消息，请先查看返回的 newMessages；判断不需要你参与就可以直接收尾沉睡，若你参与了则需下次再等观察窗口。`,
        hint: '不要重复 mark_read；先 wait，等返回 shouldSleep=true 后再设置唤醒/收尾。',
        nextStep: 'qq_wait_for_messages',
        preSleepWaitMs: preSleepMs,
        preSleepWaitRemainingMs: remaining,
        retryAfterMs: remaining
      }, 400);
      return true;
    }
    const markedCount = acknowledgeMessagesV2(st, throughSeq);
    st.lastActionAt = Date.now();
    st.wakeConfig.noActionCount = 0;
    // 这次收尾真的成了：连续被拒的账一笔勾销，下次重新按「连续」算。
    // （否则放行一次之后计数一直挂在那里，凭一次旧账永远免等观察窗。）
    if (st.rejectedStreak) { st.rejectedStreak = 0; saveSocialV2State(); }
    // 防止“有限潜水被 timeout 唤醒后 sleepUntil 被清空、又 mark_read 收尾”导致无定时器无触发条件的静默态。
    if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) {
      st.wakeConfig.infinite = true;
    }
    ensureWakeableV2(st, { key });
    st.wakeConfig.confirmedAt = Date.now();
    st.wakeConfig.confirmedBy = 'mark_read';
    markReadCalledKeys.add(key);
    saveSocialV2State();
    log(`[reserved2] 控制台/工具标记 ${key} 未读已读：${markedCount} 条，已确认下一次唤醒配置`);
    sendJson({ ok: true, key, markedCount, unreadCount: st.unread.length, readThroughSeq: readThroughSeqV2(st), wakeGuaranteed: computeWakeSafetyV2(st.wakeConfig).guaranteed, wakeSafety: computeWakeSafetyV2(st.wakeConfig), wakeConfig: st.wakeConfig });
    return true;
  }
  // 对话自然收尾：不发消息，只记「收在哪 / 下次怎么接」。
  // 不是潜水：不改 wakeConfig，也不要求沉睡前观察；对方再找你仍会醒。
  if (req.method === 'POST' && url.pathname === '/api/socialV2/close') {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('closeConversation')) { sendJson({ ok: false, error: '工具未启用：qq_close_conversation' }, 403); return true; }
    try {
      const result = closeConversationV2(key, body);
      sendJson(result);
    } catch (error) {
      sendJson({
        ok: false,
        error: error?.message ?? String(error),
        code: error?.code,
        assessment: error?.assessment,
      }, Number(error?.statusCode) || 400);
    }
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/wake-config') {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('setWakeConfig')) { sendJson({ ok: false, error: '工具未启用：qq_set_wake_config' }, 403); return true; }
    const st = getSocialV2State(key);
    const throughSeq = requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
    // Preserve the deployed behavior: with markRead disabled, update wake configuration only.
    const acknowledgeOnClose = throughSeq !== null && v2ToolEnabled('markRead');
    const input = body.config && typeof body.config === 'object' && !Array.isArray(body.config) ? body.config : {};
    const current = st.wakeConfig;
    const inputTriggers = input.triggers && typeof input.triggers === 'object' && !Array.isArray(input.triggers) ? input.triggers : {};
    const normalizeTriggerBool = (name, fallback) => {
      if (name in inputTriggers) return inputTriggers[name] === true;
      return fallback;
    };
    const rawKeywords = inputTriggers.keywords;
    const nextKeywords = rawKeywords !== undefined
      ? (Array.isArray(rawKeywords)
          ? rawKeywords.map((k) => String(k ?? '').trim()).filter(Boolean).slice(0, 50).map((k) => k.slice(0, 100))
          : [])
      : (Array.isArray(current.triggers.keywords) ? current.triggers.keywords.slice(0, 50).map((k) => String(k).slice(0, 100)) : []);
    const next = {
      ...current,
      mode: input.mode === 'active' ? 'active' : input.mode === 'diving' ? 'diving' : current.mode,
      infinite: typeof input.infinite === 'boolean' ? input.infinite : current.infinite,
      sleepUntil: current.sleepUntil,
      triggers: {
        // 只带已知字段（见 WAKE_TRIGGER_KEYS 的说明）；未知键一律丢弃。
        ...pickWakeTriggersV2(inputTriggers, current.triggers),
        atMention: normalizeTriggerBool('atMention', current.triggers.atMention === true),
        nameMention: normalizeTriggerBool('nameMention', current.triggers.nameMention === true),
        question: normalizeTriggerBool('question', current.triggers.question === true),
        anyMessage: normalizeTriggerBool('anyMessage', current.triggers.anyMessage === true),
        poke: normalizeTriggerBool('poke', current.triggers.poke === true),
        keywords: nextKeywords
      },
      batchWindowMs: Number.isFinite(Number(input.batchWindowMs)) && Number(input.batchWindowMs) >= 1000
        ? Math.min(3600000, Math.round(Number(input.batchWindowMs)))
        : current.batchWindowMs
    };
    // 从 active 切回 diving 时，若 AI 没显式保留 anyMessage，则清除，避免“潜水=每条都唤醒”的语义矛盾。
    if (next.mode === 'diving' && !('anyMessage' in inputTriggers)) {
      next.triggers.anyMessage = false;
    }
    if (next.mode === 'active') {
      next.infinite = true;
      next.sleepUntil = null;
      next.triggers.anyMessage = true;
    }
    if (typeof input.infinite === 'boolean' && next.mode !== 'active') next.infinite = input.infinite;
    if (next.infinite) {
      next.sleepUntil = null;
    } else if (input.sleepUntil) {
      const d = new Date(String(input.sleepUntil));
      if (!Number.isNaN(d.getTime())) next.sleepUntil = d.toISOString();
    } else if (Number.isFinite(Number(input.sleepMs))) {
      let ms = Math.max(0, Math.round(Number(input.sleepMs)));
      const minMs = Math.max(0, Number(cfg.socialV2?.wake?.sleepMinMs) || 0);
      const maxMs = Number(cfg.socialV2?.wake?.sleepMaxMs) || 0;
      if (ms < minMs) ms = minMs;
      if (maxMs > 0 && ms > maxMs) ms = maxMs;
      next.sleepUntil = new Date(Date.now() + ms).toISOString();
    } else if (!next.sleepUntil && !next.infinite) {
      // 既没有无限也没有时间：使用推荐默认有限时长
      const recMin = Number(cfg.socialV2?.wake?.recommendedSleepMinMs) || 300000;
      const recMax = Number(cfg.socialV2?.wake?.recommendedSleepMaxMs) || 7200000;
      const ms = recMin + Math.random() * Math.max(0, recMax - recMin);
      next.sleepUntil = new Date(Date.now() + Math.round(ms)).toISOString();
    }
    // 对有限 sleepUntil 也做 min/max clamp，防止绕过 sleepMaxMs
    if (!next.infinite && next.sleepUntil) {
      const maxMs = Number(cfg.socialV2?.wake?.sleepMaxMs) || 0;
      const minMs = Math.max(0, Number(cfg.socialV2?.wake?.sleepMinMs) || 0);
      let until = Date.parse(next.sleepUntil);
      if (Number.isFinite(until)) {
        if (minMs > 0 && until < Date.now() + minMs) until = Date.now() + minMs;
        if (maxMs > 0 && until > Date.now() + maxMs) until = Date.now() + maxMs;
        next.sleepUntil = new Date(until).toISOString();
      }
    }
    // 归一化概率
    if (next.triggers.probability !== undefined) {
      next.triggers.probability = Math.min(1, Math.max(0, Number(next.triggers.probability) || 0));
    }
    // 归一化拍一拍触发（只接受布尔，防脏字符串被当成 true）
    if (input.triggers && typeof input.triggers === 'object' && 'poke' in input.triggers) {
      next.triggers.poke = input.triggers.poke === true;
    }
    // 归一化“指定成员”触发：只保留正整数 QQ 号，去重，限制数量；
    // null/undefined/非法值统一清空，避免“null”被当成有效唤醒条件绕过防永眠。
    next.triggers.speakerIds = normalizeSpeakerIdsV2(next.triggers.speakerIds);
    // 私聊不适用“指定成员发言醒来”：清除以免误导/脏数据（私聊仍按原有逻辑每次消息都唤醒）。
    if (key.startsWith('private:')) {
      next.triggers.speakerIds = [];
    }
    // 防止 AI 永眠：无限期潜水必须至少有一个可触发条件
    if (next.infinite) {
      const tr = next.triggers ?? {};
      const hasTrigger = tr.atMention || tr.nameMention || tr.poke || (Array.isArray(tr.keywords) && tr.keywords.length > 0) || tr.question || tr.anyMessage || (Number(tr.probability) > 0) || (Array.isArray(tr.speakerIds) && tr.speakerIds.length > 0);
      if (!hasTrigger) {
        sendJson({ ok: false, error: '无限期潜水必须至少保留一个唤醒条件（@/名字/拍一拍/关键词/提问/anyMessage/概率>0），否则 AI 可能永眠' }, 400);
        return true;
      }
    }
    // 沉睡前强制观察窗口：除非对方明确结束、或已经安静/等待足够时间，否则不允许 AI 聊两句就设置潜水。
    if (isSleepingConfigV2(next) && preSleepWaitBlockedV2(st)) {
      const preSleepMs = Math.max(0, Number(preSleepRestV2(st).observeMs) || 0); // 同上：口径来自 core
      const remaining = Math.max(0, preSleepMs - ((st.lastIncomingAt || 0) ? Date.now() - st.lastIncomingAt : 0));
      const remainMin = Math.ceil(remaining / 60000);
      st.rejectedStreak = (Number(st.rejectedStreak) || 0) + 1; // 被拒计数（同上）
      saveSocialV2State();
      sendJson({
        ok: false,
        error: `还不能立刻设置潜水/下一次唤醒：还需等待约 ${remainMin} 分钟无新消息，或调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察。如果等待期间有人发新消息，请先查看返回的 newMessages；判断不需要你参与就可以直接设置并沉睡，若你参与了则需下次再等观察窗口。`,
        preSleepWaitMs: preSleepMs,
        preSleepWaitRemainingMs: remaining
      }, 400);
      return true;
    }
    const markedCount = acknowledgeOnClose ? acknowledgeMessagesV2(st, throughSeq) : 0;
    st.wakeConfig = next;
    st.wakeConfig.lastWakeAt = st.wakeConfig.lastWakeAt || 0;
    st.wakeConfig.wakeCount = st.wakeConfig.wakeCount || 0;
    st.wakeConfig.noActionCount = 0;
    st.wakeConfig.confirmedAt = Date.now();
    st.wakeConfig.confirmedBy = 'set_wake_config';
    st.lastActionAt = Date.now();
    // 已成功设置下一次唤醒：本轮沉睡前观察标记作废，下次想再睡需重新走 5 分钟观察。
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    saveSocialV2State();
    wakeConfigUpdatedKeys.add(key);
    wakeConfigMissCount.delete(key);
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    cancelReplyCheckV2(key); // AI 已主动设置新的唤醒配置，取消回复检查
    setupSleepTimerV2(key);
    log(`[reserved2] 更新唤醒配置 ${key}: mode=${next.mode} infinite=${next.infinite} sleepUntil=${next.sleepUntil ?? 'null'}`);
    sendJson({ ok: true, key, markedCount, unreadCount: st.unread.length, readThroughSeq: readThroughSeqV2(st), wakeConfig: next, wakeSafety: computeWakeSafetyV2(next) });
    return true;
  }
  if (url.pathname === '/api/socialV2/group-policy') {
    if (req.method === 'GET') {
      const policy = readGroupPolicy();
      const groups = [];
      for (const [key, st] of socialV2.conversations) {
        if (!String(key).startsWith('group:')) continue;
        const id = String(key).split(':')[1];
        await ensureGroupMeta(id);
        const profile = groupProfile(key, st);
        groups.push({
          key,
          name: profile.name || '',
          memberCount: profile.memberCount || 0,
          activityCount: profile.activityCount || 0,
          tier: profile.tier,
          source: profile.source,
          override: policy.overrides[key] || 'auto',
        });
      }
      groups.sort((a, b) => (b.memberCount || 0) - (a.memberCount || 0));
      sendJson({ ok: true, policy, groups });
      return true;
    }
    if (req.method === 'POST') {
      const rawBody = await readBody();
      const body = typeof rawBody === 'string' ? JSON.parse(rawBody || '{}') : (rawBody || {});
      const next = normalizeGroupPolicy({
        ...readGroupPolicy(),
        ...(body && typeof body === 'object' ? body : {}),
        overrides: body?.overrides && typeof body.overrides === 'object' ? body.overrides : readGroupPolicy().overrides,
      });
      atomicWriteJson(GROUP_POLICY_FILE, next);
      bridgeVars.groupPolicyCache = { key: '', value: next };
      sendJson({ ok: true, policy: next });
      return true;
    }
    sendJson({ ok: false, code: 'GROUP_POLICY_METHOD', error: '只支持 GET/POST', hint: '刷新设置页后重试' }, 405);
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/limit-mute') {
    const raw = await readBody();
    const body = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
    const code = String(body.code || '').trim();
    if (!code) { sendJson({ ok: false, code: 'LIMIT_MUTE_CODE_REQUIRED', error: 'code 不能为空', hint: '刷新错误报告后再点永久不再显示' }, 400); return true; }
    const mutes = readLimitMutes();
    mutes.muted = { ...(mutes.muted || {}), [code]: { at: Date.now(), setting: String(body.setting || '') } };
    atomicWriteJson(LIMIT_MUTE_FILE, mutes);
    try {
      const rows = gateEvents.list({ limit: 500, includeAcked: false }).events
        .filter((ev) => (ev.gate === 'limit' || ev.gate === 'timeout') && ev.reason?.code === code)
        .map((ev) => ev.id);
      if (rows.length) gateEvents.ack(rows);
    } catch {}
    sendJson({ ok: true, code, muted: true });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/socialV2/states') {
    const list = [];
    for (const [key, st] of socialV2.conversations) {
      list.push({
        key,
        wakeConfig: st.wakeConfig,
        unreadCount: st.unread.length,
        recentCount: st.recentMessages.length,
        lastWakeReason: st.lastWakeReason,
        lastAiReplyAt: st.lastAiReplyAt,
        noActionCount: st.wakeConfig.noActionCount || 0,
      });
    }
    sendJson({ ok: true, conversations: list });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/wake') {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const reason = String(body.reason ?? 'admin').trim() || 'admin';
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (bridgeVars.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
    const keyMatch = /^(group|private):(\d+)$/.exec(key);
    if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
    const kind = keyMatch[1];
    const id = Number(keyMatch[2]);
    if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, bridgeVars.currentMode)) {
      sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
      return true;
    }
    const st = getSocialV2State(key);
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    // 第一次唤醒必须走 bootstrap：那条 prompt 里带着「二代协议说明 + 操作者为这个会话
    // 预写的初始提示词（群环境/氛围）」。若用手动唤醒的 admin 文案顶掉它，这个会话就
    // 永远拿不到引导 —— 而 bootstrapSent 一旦置真，后续再也不会补发。
    const firstWake = !st.bootstrapSent;
    if (firstWake) st.bootstrapSent = true;
    const effectiveReason = firstWake ? 'bootstrap' : reason;
    saveSocialV2State();
    // 和其它唤醒入口保持一致：sendWakePromptV2 是异步的，这里不 await（不能让 HTTP 回复
    // 等一个可能卡几十秒的模型回合），但必须挂 catch。裸调用一旦 reject 就是
    // unhandledRejection：Node 会打警告甚至按配置退出进程，而 HTTP 那边已经回了 {ok:true}，
    // 表面上"唤醒成功"，实际上谁也不知道它失败了。
    void sendWakePromptV2(key, effectiveReason).catch((error) => log(`[reserved2] 手动唤醒异常 ${key}:`, error?.message ?? error));
    log(`控制台：手动唤醒 ${key}（${effectiveReason}${firstWake && reason !== effectiveReason ? `，首次唤醒，请求原因 ${reason} 已升级为 bootstrap` : ''}）`);
    sendJson({ ok: true, key, reason: effectiveReason, requestedReason: reason, firstWake });
    return true;
  }
  // 上线补历史：控制台手动触发一次（与启动/账号上线走同一条路径）。
  // 只读 QQ 历史 + 写本地状态，不直接发消息；是否唤醒由 socialV2.history.wake 决定。
  if (req.method === 'POST' && url.pathname === '/api/socialV2/history-catchup') {
    const body = await readBody();
    try {
      const result = await runHistoryCatchUp('manual', { force: body.force === true });
      sendJson(result);
    } catch (error) {
      sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
  }
  // 操作者预写的「会话初始提示词」：控制台专用（AI 既读不到也改不了 —— adminOnlyV2Paths）。
  // 内容只在该会话**首次唤醒**（bootstrap）时注入一次，见 buildWakePromptV2。
  if (url.pathname === '/api/socialV2/initial-prompt' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'GET') {
      const key = String(url.searchParams.get('key') ?? '').trim();
      if (!key) {
        const entries = [...initialPrompts.entries()]
          .map(([entryKey, entry]) => ({
            key: entryKey,
            chars: entry.text.length,
            createdAt: entry.createdAt || 0,
            updatedAt: entry.updatedAt || 0,
            preview: entry.text.replace(/\s+/g, ' ').slice(0, 80)
          }))
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        sendJson({ ok: true, entries, maxChars: initialPromptMaxChars(), writable: bridgeVars.initialPromptsWritable });
        return true;
      }
      const canonical = canonicalV2Key(key);
      if (!canonical) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
      const entry = initialPrompts.get(canonical) ?? null;
      sendJson({
        ok: true,
        key: canonical,
        exists: !!entry,
        text: entry?.text ?? '',
        createdAt: entry?.createdAt || 0,
        updatedAt: entry?.updatedAt || 0,
        maxChars: initialPromptMaxChars(),
        writable: bridgeVars.initialPromptsWritable
      });
      return true;
    }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const explicitDelete = body.delete === true;
    // 只接受 { key, text: string } 或 { key, delete: true }：
    // 缺 text 时不当作"清空"（否则一次漏字段的调用就把操作者写的内容删了）。
    if (!explicitDelete && typeof body.text !== 'string') {
      sendJson({ ok: false, error: 'text 必须是字符串（留空表示删除），或用 delete:true 显式删除' }, 400);
      return true;
    }
    const result = setInitialPrompt(key, explicitDelete ? '' : body.text);
    if (!result.ok) { sendJson({ ok: false, error: result.error }, result.statusCode ?? 400); return true; }
    log(`控制台：${result.deleted ? '已删除' : '已保存'}会话初始提示词 ${result.key}${result.deleted ? '' : `（${result.chars} 字符，仅首次唤醒注入）`}`);
    sendJson({
      ok: true,
      key: result.key,
      deleted: result.deleted,
      chars: result.chars,
      exists: !!result.entry,
      updatedAt: result.entry?.updatedAt || 0,
      maxChars: initialPromptMaxChars()
    });
    return true;
  }
  return false;
}
