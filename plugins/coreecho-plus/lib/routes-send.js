// plugins/coreecho-plus/lib/routes-send.js — 由 src/bridge.js 原样搬出的注入式路由块（核心提取 P7b-2）。
//
// 路由：/api/send/group、/api/send/private、/api/send/reply
// 契约：handleSendRoutes(deps) 返回 true=已回应；false=没有命中，交回桥接继续派发。
// 所有桥接状态与工具函数都按调用注入（VM harness 会删桥接顶层 import，见 P4b-1 case）。
// 桥接里会被整体重新赋值的 let 变量走 bridgeVars 的 getter/setter（改的是桥接那一份）。

export const SENDROUTES_ROUTES = Object.freeze(["/api/send/group","/api/send/private","/api/send/reply"]);

export async function handleSendRoutes(deps) {
  const {
    SENSITIVE_RE,
    agentTokenOk,
    appendActivity,
    bridgeVars,
    cfg,
    getSocialV2State,
    log,
    modeAllowed,
    readBody,
    recordSentMessagesV2,
    repeatSendBlock,
    reportLimitEvent,
    req,
    resolveReplyTargetV2,
    saveSocialV2State,
    scheduleReplyCheckV2,
    sendJson,
    sendMessagesV2,
    sendRateLimitInfo,
    shouldBlockSilentReply,
    socialV2,
    unquoteJsonString,
    url,
    v2ToolEnabled,
  } = deps;
  // ── 统一发送端点（MCP 旧发送工具也走这里） ───────────────────────────
  if (req.method === 'POST' && (url.pathname === '/api/send/group' || url.pathname === '/api/send/private' || url.pathname === '/api/send/reply')) {
    const body = await readBody();
    const token = String(body.token ?? '').trim();
    const isPrivate = url.pathname === '/api/send/private';
    const isReply = url.pathname === '/api/send/reply';
    const targetId = isPrivate ? String(body.userId ?? '').trim() : String(body.groupId ?? '').trim();
    const message = unquoteJsonString(String(body.message ?? '').trim());
    // 引用 id 与端点无关：/api/send/reply 与另两个端点都允许带（是否真的引用由下游按 id 判断）。
    // 旧写法 `isReply ? body.replyToMessageId : body.replyToMessageId` 两个分支一模一样，
    // 保留 isReply 变量只是为了下面的端点语义判断，别再让人以为这里有过分支逻辑。
    const replyToMessageId = body.replyToMessageId;
    const atUserId = body.atUserId ?? null;
    const key = isPrivate ? `private:${targetId}` : `group:${targetId}`;
    // 安全边界：发送工具只允许在 closed-agent（管理员私聊）或 reserved2（二代 AI 带会话令牌）下使用；
    // chat/reserved 的自动转发已覆盖正常回复，MCP 发送工具不应成为 prompt injection 的越权出口。
    if (bridgeVars.currentMode === 'chat' || bridgeVars.currentMode === 'reserved') {
      sendJson({ ok: false, error: '发送工具仅限 closed-agent / reserved2 模式使用' }, 403);
      return true;
    }
    if (socialV2.paused && token) {
      sendJson({ ok: false, error: 'AI 已暂停，当前不允许执行发送工具' }, 403);
      return true;
    }
    if (!targetId || !message) { sendJson({ ok: false, error: '目标 id 和 message 不能为空' }, 400); return true; }
    if (isPrivate && atUserId) { sendJson({ ok: false, error: '私聊不需要 @' }, 400); return true; }
    if (isReply && (replyToMessageId === undefined || replyToMessageId === null || String(replyToMessageId).trim() === '')) {
      sendJson({ ok: false, error: 'replyToMessageId 不能为空' }, 400);
      return true;
    }
    if (bridgeVars.currentMode === 'reserved2' && !token) { sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return true; }
    if (token && !agentTokenOk(key, token)) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    const flag = isPrivate ? 'sendPrivate' : (isReply ? 'reply' : 'sendGroup');
    if (token && !v2ToolEnabled(flag)) { sendJson({ ok: false, error: `工具未启用：${flag}` }, 403); return true; }
    if (shouldBlockSilentReply(key)) {
      sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
      return true;
    }
    const keyMatch = /^(group|private):(\d+)$/.exec(key);
    if (!keyMatch) { sendJson({ ok: false, error: 'key 格式无效' }, 400); return true; }
    const kind = keyMatch[1];
    const id = Number(keyMatch[2]);
    if (!Number.isFinite(id) || id <= 0 || !modeAllowed(key, kind, id, cfg, bridgeVars.currentMode)) {
      sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
      return true;
    }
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
    const maxChars = Math.max(1, Number(sendCfg.maxMessageChars) || 500);
    if (message.length > maxChars) { sendJson({ ok: false, error: `单条消息不能超过 ${maxChars} 字；内容太长先总结/挑重点，不要拆成 10 条刷屏` }, 400); return true; }
    if (SENSITIVE_RE.test(message)) { sendJson({ ok: false, error: '消息含敏感信息，已阻止发送' }, 403); return true; }
    // st/now 必须声明在 try **之外**：下面的 catch 要用它们回滚预占的发送额度。
    // 写在 try 里时 catch 拿到的是块作用域外的名字 ⇒ ReferenceError（send-burst
    // 曾整段踩过同型问题，见体检报告 #1 / R2）。后果不是"少一行日志"，而是
    // 失败响应变成「st is not defined」、额度不回滚（接下来一分钟全是假 429），
    // 且部分成功的已发消息不会被记进 recentMessages。
    const st = getSocialV2State(key);
    const repeatBlock = repeatSendBlock(st, [message]);
    if (repeatBlock) { sendJson(repeatBlock, 409); return true; }
    const now = Date.now();
    try {
      const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
      const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
      const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
      const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
      const rateLimit = sendRateLimitInfo(key, st, sendCfg, 1);
      if (rateLimit) { reportLimitEvent(key, rateLimit); sendJson(rateLimit, 429); return true; }
      st.sendTimes.push(now);
      if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
      const sentMessages = await sendMessagesV2(key, [message], [], actualReplyToMessageId, atUserId);
      recordSentMessagesV2(key, sentMessages);
      st.lastAiReplyAt = now;
      st.lastActionAt = now;
      st.wakeConfig.noActionCount = 0;
      saveSocialV2State();
      log(`[send] ${url.pathname} ${key}: 成功 ${sentMessages.length}/1 条`);
      appendActivity(`${key} [send] 成功 ${sentMessages.length}/1 条：${message.slice(0, 80)}`);
      if (sentMessages.length > 0) scheduleReplyCheckV2(key);
      sendJson({ ok: true, key, sent: sentMessages.length, failed: sentMessages.length ? 0 : 1, quoted: quotedInfo });
    } catch (error) {
      if (error?.sent?.length) {
        recordSentMessagesV2(key, error.sent);
        log(`[send] ${url.pathname} ${key} 部分成功 ${error.sent.length}/1 条，已记录已发消息`);
      }
      // 失败/未发出的消息回滚预占的发送额度，避免假 429。
      const sentCount = Array.isArray(error?.sent) ? error.sent.length : 0;
      const failedCount = Math.max(0, 1 - sentCount);
      for (let i = 0; i < failedCount; i++) {
        const idx = st.sendTimes.indexOf(now);
        if (idx >= 0) st.sendTimes.splice(idx, 1);
      }
      if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
      saveSocialV2State();
      sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
  }
  return false;
}
