// plugins/coreecho-plus/lib/routes-socialv2-media.js — 由 src/bridge.js 原样搬出的注入式路由块（核心提取 P7b-2）。
//
// 路由：/api/socialV2/send-voice、/api/socialV2/send-sticker、/api/socialV2/collect-sticker、/api/socialV2/voices、/api/voice/list、/api/socialV2/sticker-list
// 契约：handleSocialV2MediaRoutes(deps) 返回 true=已回应；false=没有命中，交回桥接继续派发。
// 所有桥接状态与工具函数都按调用注入（VM harness 会删桥接顶层 import，见 P4b-1 case）。
// 桥接里会被整体重新赋值的 let 变量走 bridgeVars 的 getter/setter（改的是桥接那一份）。

export const SOCIALV2MEDIAROUTES_ROUTES = Object.freeze(["/api/socialV2/send-voice","/api/socialV2/send-sticker","/api/socialV2/collect-sticker","/api/socialV2/voices","/api/voice/list","/api/socialV2/sticker-list"]);

export async function handleSocialV2MediaRoutes(deps) {
  const {
    agentTokenOk,
    appendActivity,
    auditOwner,
    bridgeVars,
    cfg,
    collectStickerV2,
    describeAudio,
    fishGuardSendBlock,
    formatStickerList,
    getSocialV2State,
    inspectAudio,
    listAudioFiles,
    log,
    modeAllowed,
    path,
    readBody,
    reportLimitEvent,
    req,
    resolveReplyTargetV2,
    resolveVoicePathForV2,
    saveSocialV2State,
    scheduleReplyCheckV2,
    sendJson,
    sendRateLimitInfo,
    sendStickerV2,
    sendVoiceForV2,
    shouldBlockSilentReply,
    stickerEnabled,
    syncStickerLibrary,
    synthesizeVoiceText,
    truncateText,
    url,
    v2SessionAllowed,
    v2ToolEnabled,
    voiceBudgetCheck,
    voiceCfg,
    voiceLastSentAt,
    voiceTriggerBlock,
  } = deps;
  // ── 语音发送（AI 通道：reserved2 + agent token，只能发自己那个会话） ────
  if (req.method === 'POST' && url.pathname === '/api/socialV2/send-voice') {
    const body = await readBody();
    const token = String(body.token ?? req.headers['x-agent-token'] ?? '').trim();
    const key = String(body.key ?? body.target ?? '').trim();
    const voice = voiceCfg();
    if (!voice.enabled) {
      sendJson({
        ok: false, code: 'VOICE_DISABLED',
        error: '语音功能已关闭（总闸）',
        hint: '设置 → CoreEcho → 语音 → 页顶「语音开关」打开总闸；保存后重启 DSH',
      }, 403);
      return true;
    }
    if (!key) { sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400); return true; }
    if (bridgeVars.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
    if (!token) { sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return true; }
    if (!agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (!v2ToolEnabled('sendVoice')) {
      sendJson({
        ok: false, code: 'VOICE_TOOL_DISABLED',
        error: '工具开关未启用：qq_send_voice',
        hint: '设置 → CoreEcho → 语音 → 页顶「语音开关」打开「发语音」工具（或 socialV2.tools.sendVoice=true），保存后重启 DSH',
      }, 403);
      return true;
    }
    if (!v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (shouldBlockSilentReply(key)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
    {
      const m = /^(group|private):(\d+)$/.exec(key);
      const block = m ? voiceTriggerBlock(key, m[1], Number(m[2])) : 'key 格式不对';
      if (block) { sendJson({ ok: false, error: block }, 403); return true; }
      // 语音触发是 owner 授权的特权操作：过闸即记审计（实际发送失败不影响这条授权记录）。
      auditOwner('voice.trigger', {
        actor: { id: String(cfg.ownerQQ ?? ''), isOwner: true },
        rule: 'voice.trigger',
        decision: 'allow',
        ref: { session: key },
      });
    }
    const keyMatch = /^(group|private):(\d+)$/.exec(key);
    if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
    const kind = keyMatch[1];
    const id = Number(keyMatch[2]);
    if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, bridgeVars.currentMode)) {
      sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
      return true;
    }
    const st = getSocialV2State(key);
    const fishBlock = fishGuardSendBlock(key, st);
    if (fishBlock) { sendJson({ ok: false, ...fishBlock }, 403); return true; }
    // 两条来源：text（现场合成，需要本地 voxd）与 voice/file（语音库现成音频）。二选一。
    const sayText = String(body.text ?? '').trim();
    const libRef = body.voice ?? body.file ?? '';
    if (sayText && libRef) { sendJson({ ok: false, error: 'text 和 voice 只能传一个' }, 400); return true; }
    if (!sayText && !libRef) { sendJson({ ok: false, error: '缺少 text 或 voice（二选一）' }, 400); return true; }

    let resolved = null;
    if (sayText) {
      // 先查额度再合成：超限就别白烧一次 GPU
      try {
        voiceBudgetCheck(key, voice);
        resolved = await synthesizeVoiceText(sayText, {
          character: body.character ? String(body.character) : '',
          route: body.route ? String(body.route) : ''
        });
      } catch (error) {
        const msg = error?.message ?? String(error);
        const code = /频率超限/.test(msg) ? 429 : /语音合成|TTS/.test(msg) ? 502 : 400;
        sendJson({ ok: false, code: error?.code || '', hint: error?.hint || '', error: msg }, code);
        return true;
      }
    } else {
      try {
        resolved = resolveVoicePathForV2(libRef);
      } catch (error) {
        sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
        return true;
      }
    }
    try {
      voiceBudgetCheck(key, voice);
      if (body.dryRun === true) {
        const probe = await inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
        if (!probe.ok) { sendJson({ ok: false, error: probe.error }, 400); return true; }
        sendJson({ ok: true, dryRun: true, key, file: resolved.path, detail: describeAudio(probe) });
        return true;
      }
      const sent = await sendVoiceForV2(key, libRef || sayText, {
        label: body.label ? String(body.label).slice(0, 100) : '',
        verify: body.verify,
        readback: body.readback === true,
        resolved,
        // AI 也可以调音量（默认走 config 的 defaultVolume）
        audio: (body.volume !== undefined || body.normalize === true || body.loudness !== undefined)
          ? { volume: body.volume, normalize: body.normalize === true, loudness: body.loudness }
          : null
      });
      voiceLastSentAt.set(String(key), Date.now());
      sendJson({
        ok: true,
        key,
        messageId: sent.messageId,
        file: path.basename(sent.file),
        source: sayText ? 'tts' : 'library',
        tts: sayText ? { cached: resolved.ttsCached, durationMs: resolved.ttsDurationMs } : null,
        detail: sent.detail,
        audioProcessing: sent.audioProcessing,
        // verified=true 表示已用 get_msg 回读到这条消息的 record 段（"真的发出去了"的硬证据）
        verified: sent.verification?.confirmed === true,
        readback: sent.readback,
        warnings: sent.warnings
      });
    } catch (error) {
      // 额度只在真正发出后才记账（voiceBudgetCommit），所以失败路径无需回滚。
      sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/socialV2/send-sticker') {
    if (!stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const stickerId = String(body.stickerId ?? '').trim();
    const caption = String(body.message ?? body.caption ?? '').trim();
    const replyToMessageId = body.replyToMessageId;
    const atUserId = body.atUserId ?? null;
    if (!key || !stickerId) { sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400); return true; }
    // 仿真常识：表情消息只能是一张表情，不能在同一气泡里附带文字说明。
    if (caption) {
      sendJson({ ok: false, error: '表情消息不能附带文字；请先用 qq_send_message / qq_reply 把想说的话作为单独气泡发送，再单独 qq_send_sticker 发表情' }, 400);
      return true;
    }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('sendSticker')) { sendJson({ ok: false, error: '工具未启用：qq_send_sticker' }, 403); return true; }
    if (bridgeVars.currentMode !== 'reserved2') { sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403); return true; }
    if (!req.headers['x-agent-token']) { sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return true; }
    const keyMatch = /^(group|private):(\d+)$/.exec(key);
    if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
    const kind = keyMatch[1];
    const id = Number(keyMatch[2]);
    if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, bridgeVars.currentMode)) {
      sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
      return true;
    }
    if (kind === 'private' && atUserId) { sendJson({ ok: false, error: '私聊不需要 @' }, 400); return true; }
    if (shouldBlockSilentReply(key)) { sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403); return true; }
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '' && !/^-?[1-9]\d*$/.test(String(replyToMessageId).trim())) {
      sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
      return true;
    }
    let quotedInfo = null;
    let actualReplyToMessageId = replyToMessageId;
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
      const stForReply = getSocialV2State(key);
      const resolved = await resolveReplyTargetV2(stForReply, kind, id, String(replyToMessageId).trim());
      if (!resolved) {
        sendJson({ ok: false, error: '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）' }, 400);
        return true;
      }
      quotedInfo = resolved.info;
      actualReplyToMessageId = resolved.messageId;
    }
    const sendCfg = cfg.socialV2?.send ?? {};
    const now = Date.now();
    try {
      const st = getSocialV2State(key);
      const fishBlock = fishGuardSendBlock(key, st);
      if (fishBlock) { sendJson({ ok: false, ...fishBlock }, 403); return true; }
      const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
      const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
      const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
      const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
      const rateLimit = sendRateLimitInfo(key, st, sendCfg, 1);
      if (rateLimit) { reportLimitEvent(key, rateLimit); sendJson(rateLimit, 429); return true; }
      st.sendTimes.push(now);
      if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
      const sent = await sendStickerV2(key, stickerId, {
        replyToMessageId: actualReplyToMessageId,
        atUserId
      });
      // 记录到二代会话的 recentMessages，让 AI 知道自己发过这个表情
      const label = sent.entry?.desc || sent.entry?.localNote || '表情包';
      const text = `[表情包:${label}]`;
      st.recentMessages.push({
        messageId: sent.messageId ? String(sent.messageId) : null,
        sender: '我',
        text: truncateText(text, 200),
        plain: truncateText(text, 200),
        quoteTargetIsSelf: false,
        isOwner: true,
        ownerLabel: '我',
        isSelf: true,
        media: [],
        hasMedia: false,
        forwardIds: [],
        hasForward: false,
        sticker: { id: sent.entry?.id || stickerId, desc: sent.entry?.desc || '', localNote: sent.entry?.localNote || '' },
        time: Date.now()
      });
      const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
      if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
      st.lastAiReplyAt = now;
      st.lastActionAt = now;
      st.wakeConfig.noActionCount = 0;
      st.preSleepWaitSatisfiedAt = 0;
      st.preSleepWaitObservedAt = 0;
      st.preSleepWaitAccumMs = 0;
      saveSocialV2State();
      scheduleReplyCheckV2(key);
      log(`[sticker] 工具发送表情 ${key}: ${sent.entry?.id || stickerId}`);
      appendActivity(`${key} [sticker] 工具发送表情：${label}`);
      sendJson({ ok: true, key, sticker: sent.entry, sent: 1, failed: 0, quoted: quotedInfo });
    } catch (error) {
      const st = getSocialV2State(key);
      const idx = st.sendTimes.indexOf(now);
      if (idx >= 0) st.sendTimes.splice(idx, 1);
      if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
      saveSocialV2State();
      log(`[sticker] 工具发送表情失败 ${key}: ${error?.message ?? error}`);
      sendJson({ ok: false, error: `发送表情失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/collect-sticker') {
    if (!stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const messageRef = String(body.messageId ?? body.seq ?? '').trim();
    const remark = String(body.remark ?? '').trim();
    if (!key || !messageRef) { sendJson({ ok: false, error: 'key 和 messageId/seq 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('collectSticker')) { sendJson({ ok: false, error: '工具未启用：qq_collect_sticker' }, 403); return true; }
    const keyMatch = /^(group|private):(\d+)$/.exec(key);
    if (!keyMatch) { sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return true; }
    const st = getSocialV2State(key);
    const collectCfg = cfg.socialV2?.sticker?.collect ?? {};
    if (collectCfg.enabled === false) { sendJson({ ok: false, error: 'AI 收藏表情功能已关闭' }, 403); return true; }
    const now = Date.now();
    const maxPerMinute = Math.max(0, Number(collectCfg.maxPerMinute) || 0);
    const maxPerHour = Math.max(0, Number(collectCfg.maxPerHour) || 0);
    const recentMinute = (st.stickerCollectTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.stickerCollectTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) || (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
      sendJson({
        ok: false,
        code: 'STICKER_COLLECT_RATE_LIMIT',
        error: `表情收藏频率超限：这个会话每分钟 ${recentMinute} 条 / 每小时 ${recentHour} 条，已到上限。`,
        setting: maxPerMinute > 0 && recentMinute + 1 > maxPerMinute ? 'socialV2.sticker.collect.maxPerMinute' : 'socialV2.sticker.collect.maxPerHour',
        hint: '去 QQ → 高级设置 → 表情包 → 调整「每分钟最多收藏 / 每小时最多收藏」。',
      }, 429);
      return true;
    }
    // 先预占收藏次数，避免并发调用绕过限频；失败时回滚。
    st.stickerCollectTimes = st.stickerCollectTimes || [];
    st.stickerCollectTimes.push(now);
    if (st.stickerCollectTimes.length > 500) st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
    try {
      const result = await collectStickerV2(key, messageRef, remark, {
        emotion: body.emotion,
        content: body.content,
        keywords: body.keywords
      });
      saveSocialV2State();
      log(`[sticker] AI 收藏表情 ${key}: ${result.emojiId}${result.remark ? '（备注：' + result.remark + '）' : ''}`);
      appendActivity(`${key} [sticker] AI 收藏表情：${result.remark || result.emojiId}`);
      sendJson({ ok: true, key, sticker: result.entry, emojiId: result.emojiId, remark: result.remark });
    } catch (error) {
      const idx = st.stickerCollectTimes.indexOf(now);
      if (idx >= 0) st.stickerCollectTimes.splice(idx, 1);
      if (st.stickerCollectTimes.length > 500) st.stickerCollectTimes = st.stickerCollectTimes.slice(-500);
      saveSocialV2State();
      log(`[sticker] AI 收藏表情失败 ${key}: ${error?.message ?? error}`);
      sendJson({ ok: false, error: `收藏表情失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }
  // 语音库列表。两条通道共用：
  //   - 带 agent token（AI 的 qq_list_voices）→ 必须带 key，校验会话白名单/工具开关；
  //   - 不带 agent token（控制台调试面板 / CLI）→ 只需控制台令牌，不需要 key。
  // 返回一律只有文件名/大小/时长，**不含绝对路径**（AI 侧防路径外泄，控制台侧由试发接口解析）。
  if (req.method === 'GET' && (url.pathname === '/api/socialV2/voices' || url.pathname === '/api/voice/list')) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const voice = voiceCfg();
    const agentCall = Boolean(req.headers['x-agent-token']);
    // 与发送接口同样的分层：voice.enabled 只关 AI 通道；操作者（控制台面板）仍可列语音库。
    if (agentCall && !voice.enabled) {
      sendJson({
        ok: false,
        code: 'VOICE_DISABLED',
        error: '语音功能已关闭（总闸）',
        hint: '设置 → CoreEcho → 语音 → 页顶「语音开关」打开总闸；保存后重启 DSH，工具列表才会刷新',
      }, 403);
      return true;
    }
    if (agentCall && !key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (agentCall && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (agentCall && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (agentCall && !v2ToolEnabled('sendVoice')) {
      sendJson({
        ok: false,
        code: 'VOICE_TOOL_DISABLED',
        error: '工具未启用：qq_list_voices / qq_send_voice',
        hint: '设置 → CoreEcho → 语音 → 页顶「语音开关」打开「发语音」工具（或 socialV2.tools.sendVoice=true），保存后重启 DSH',
      }, 403);
      return true;
    }
    const wantProbe = url.searchParams.get('probe') !== '0';
    try {
      const files = listAudioFiles(voice.dir);
      const items = [];
      for (const f of files.slice(0, 100)) {
        const entry = { name: path.relative(voice.dir, f).split(path.sep).join('/') };
        if (wantProbe) {
          const info = await inspectAudio(f, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
          entry.ok = info.ok;
          entry.bytes = info.size;
          entry.detail = info.ok ? describeAudio(info) : null;
          entry.seconds = info.duration ?? null;
          if (!info.ok) entry.error = info.error;
        }
        items.push(entry);
      }
      sendJson({
        ok: true,
        key: key || null,
        dir: agentCall ? undefined : voice.dir,
        count: items.length,
        voices: items,
        limits: { maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes, maxPerMinute: voice.maxPerMinute, maxPerHour: voice.maxPerHour },
        // ⚠️ 提示语里也不能出现绝对路径：AI 通道下同样要脱敏（dir 字段已经抑制了，
        // 但这里的模板字符串曾无条件插值 voice.dir —— 等于从旁边的字段又漏出去一次）。
        hint: items.length
          ? '用 qq_send_voice 传 name 即可把其中一个当语音发出去'
          : (agentCall ? '语音库为空：请让管理员先把音频放进语音库' : `语音库为空：把音频文件放进 ${voice.dir} 后重试`)
      });
    } catch (error) {
      sendJson({ ok: false, error: `读取语音库失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/socialV2/sticker-list') {
    if (!stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
    const key = String(url.searchParams.get('key') ?? '').trim();
    const query = String(url.searchParams.get('query') ?? '').trim();
    const maxCount = Math.max(1, Number(cfg.socialV2?.sticker?.maxListCount) || 100);
    const count = Math.min(500, Math.max(1, Math.min(Number(url.searchParams.get('count')) || 48, maxCount)));
    // GET 上**不再支持** refresh：强制同步是有副作用的写操作（拉 OneBot 收藏表情并落盘），
    // 挂在 GET 上会绕开「非 GET 必须 application/json + 同源 Origin」的 CSRF 防护。
    // 需要强制同步时请用同一路径的 POST，或控制台的 POST /api/stickers/sync。
    const force = false;
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('listStickers')) { sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403); return true; }
    try {
      const synced = await syncStickerLibrary(force);
      const list = formatStickerList(synced?.entries ?? bridgeVars.stickerEntries, query, count);
      sendJson({ ok: true, key, ...list, syncedAt: synced?.syncedAt ?? bridgeVars.stickerSyncedAt, fromCache: synced?.fromCache ?? false });
    } catch (error) {
      sendJson({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/sticker-list') {
    if (!stickerEnabled()) { sendJson({ ok: false, error: '表情包体系已关闭' }, 403); return true; }
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const query = String(body.query ?? '').trim();
    const maxCount = Math.max(1, Number(cfg.socialV2?.sticker?.maxListCount) || 100);
    const count = Math.min(500, Math.max(1, Math.min(Number(body.count) || 48, maxCount)));
    let force = body.refresh === true;
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('listStickers')) { sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403); return true; }
    // AI 强制刷新加最小间隔，避免反复调用 OneBot 表情接口造成限频/负载。
    if (req.headers['x-agent-token'] && force) {
      const now = Date.now();
      if (now - bridgeVars.lastForcedAgentStickerSync < 10000) force = false;
      else bridgeVars.lastForcedAgentStickerSync = now;
    }
    try {
      const synced = await syncStickerLibrary(force);
      const list = formatStickerList(synced?.entries ?? bridgeVars.stickerEntries, query, count);
      sendJson({ ok: true, key, ...list, syncedAt: synced?.syncedAt ?? bridgeVars.stickerSyncedAt, fromCache: synced?.fromCache ?? false });
    } catch (error) {
      sendJson({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }
  return false;
}
