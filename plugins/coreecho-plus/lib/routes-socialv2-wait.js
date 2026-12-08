// plugins/coreecho-plus/lib/routes-socialv2-wait.js — 由 src/bridge.js 原样搬出的注入式路由块（核心提取 P7b-2）。
//
// 路由：/api/socialV2/wait、/api/socialV2/check-send
// 契约：handleSocialV2WaitRoutes(deps) 返回 true=已回应；false=没有命中，交回桥接继续派发。
// 所有桥接状态与工具函数都按调用注入（VM harness 会删桥接顶层 import，见 P4b-1 case）。
// 桥接里会被整体重新赋值的 let 变量走 bridgeVars 的 getter/setter（改的是桥接那一份）。

export const SOCIALV2WAITROUTES_ROUTES = Object.freeze(["/api/socialV2/wait","/api/socialV2/check-send"]);

export async function handleSocialV2WaitRoutes(deps) {
  const {
    ACTIVE_WAIT_LEASE_MS,
    WAIT_STREAK_LIMIT,
    WAIT_STREAK_RESET_MS,
    acknowledgeMessagesV2,
    activeWaits,
    agentTokenOk,
    bridgeVars,
    buildWaitNote,
    cancelReplyCheckV2,
    canonicalV2Key,
    cfg,
    getSocialV2State,
    isDirectedAtAi,
    looksLikeUnfinished,
    noteModelMessagesV2,
    preSleepRestV2,
    preSleepWaitBlockedV2,
    readBody,
    readThroughSeqV2,
    replyStateOf,
    req,
    res,
    saveSocialV2State,
    selectWaitBatch,
    sendJson,
    sleep,
    snapshotReplyState,
    socialV2,
    stickerMatchDueV2,
    stickerMatchFor,
    suggestQuietMsV2,
    tokenEq,
    unreadNoticeV2,
    url,
    v2SessionAllowed,
    v2ToolEnabled,
    v2TurnStartAt,
    waitStreaks,
  } = deps;
  if (req.method === 'POST' && url.pathname === '/api/socialV2/wait') {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) { sendJson({ ok: false, error: 'key 不能为空' }, 400); return true; }
    if (body.purpose !== undefined && !['messages', 'reply'].includes(body.purpose)) {
      sendJson({ ok: false, error: 'purpose 必须是 messages（等后续消息）或 reply（回复前短静默）' }, 400);
      return true;
    }
    const replyWait = body.purpose === 'reply';
    if (req.headers['x-agent-token'] && !agentTokenOk(key, req.headers['x-agent-token'])) { sendJson({ ok: false, error: 'agent token 无效' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2SessionAllowed(key)) { sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return true; }
    if (req.headers['x-agent-token'] && !v2ToolEnabled('waitMessages')) { sendJson({ ok: false, error: '工具未启用：qq_wait_for_messages' }, 403); return true; }
    if (socialV2.paused) {
      const st = getSocialV2State(key);
      sendJson({ ok: true, key, paused: true, arrived: false, timeout: false, waitedMs: 0, newMessages: [], readThroughSeq: readThroughSeqV2(st), unreadCount: st.unread.length });
      return true;
    }
    const waitCfg = cfg.socialV2?.wait ?? {};
    const minNew = Math.max(1, Math.round(Number(body.minNewMessages) || 1));
    const defaultMs = Number(waitCfg.defaultMs) || 30000;
    const minMs = Math.max(100, Number(waitCfg.minMs) || 5000);
    const maxMs = Math.max(minMs, Number(waitCfg.maxMs) || 600000);
    const timeoutMs = Math.min(maxMs, Math.max(minMs, Math.round(Number(body.timeoutMs) || defaultMs)));
    const st = getSocialV2State(key);
    // 同一会话只允许一个长轮询等待，避免并发挂起耗尽 HTTP handler。
    // 租约按**归一后的** key 记账：`group:0123` 与 `group:123` 是同一个会话，
    // 用原始 key 会给出两个租约槽（同一会话并发多个 5~10 分钟等待、互相踩水位）。
    // 租约过期则视为残留（handler 异常退出没清干净），允许接管而不是永久 429。
    const leaseKey = canonicalV2Key(key) ?? key;
    // 连续等待上限：第三次直接回一条「别等了，收尾」，不进入长轮询。
    {
      const now = Date.now();
      const prev = waitStreaks.get(leaseKey);
      const count = prev && now - prev.lastAt < WAIT_STREAK_RESET_MS ? prev.count : 0;
      // 只拦「长轮询」型等待；短等待（<5s，测试/探针常用）不参与计数，
      // 否则会把「等待中权限被撤销」这类用例的 403 语义挡掉。
      if (timeoutMs >= 5000 && count >= WAIT_STREAK_LIMIT) {
        sendJson({
          ok: true,
          key,
          purpose: replyWait ? 'reply' : 'messages',
          arrived: false,
          quiet: false,
          timeout: false,
          waitedMs: 0,
          stopped: true,
          reason: 'consecutive-wait-limit',
          message: `本回合已经连续等待 ${WAIT_STREAK_LIMIT} 次，不要再调用 qq_wait_for_messages；请设置下一次唤醒（或结束本回合）。`,
          shouldSleep: true,
          newMessages: [],
          readThroughSeq: readThroughSeqV2(st),
          unreadCount: st.unread.length,
        });
        return true;
      }
      waitStreaks.set(leaseKey, { count: count + 1, lastAt: now });
      // [localpatch:attend-gate] 把本回合的连续等待次数记到会话状态上，
      // 让下一次「要不要醒」能读到「上一轮她等了多久」（疲劳项）。
      st.lastWaitStreak = count + 1;
    }
    if (activeWaits.has(leaseKey) && Date.now() - activeWaits.get(leaseKey) < ACTIVE_WAIT_LEASE_MS) {
      sendJson({ ok: false, error: '该会话已有一个等待中的 qq_wait_for_messages，请等待它结束' }, 429);
      return true;
    }
    const leaseStamp = Date.now();
    activeWaits.set(leaseKey, leaseStamp);
    // 只由「自己那一份租约」负责删除：超时接管后，旧等待结束时不能把新租约删掉。
    const finishWait = () => { if (activeWaits.get(leaseKey) === leaseStamp) activeWaits.delete(leaseKey); };
    req.on('close', finishWait);
    // 响应关闭也兜底清租约：handler 中途抛错时由外层 catch 回一个 JSON，
    // 那条路径不会经过下面的 finishWait()，会留下 15 分钟的假 429。
    res.on('close', finishWait);
    const minQuietAfterNewMs = Number.isFinite(Number(waitCfg.minQuietAfterNewMs)) ? Math.max(0, Number(waitCfg.minQuietAfterNewMs)) : 10000;
    const suggestedQuietMs = Math.max(suggestQuietMsV2(st), minQuietAfterNewMs);
    const rawQuietMs = body.quietMs != null ? Number(body.quietMs) : suggestedQuietMs;
    // 收到新消息后至少再等 minQuietAfterNewMs（默认 10 秒），防止抢话；
    // 即使 AI 传了 quietMs=0，也会被抬升到最小静默窗口。
    // 同时给 quietMs 加上限，避免被模型/群友诱导导致 HTTP handler 长时间挂起。
    const maxQuietMs = Math.max(minQuietAfterNewMs, Math.min(120000, Number(waitCfg.maxMs) || 600000));
    const quietMs = Math.min(maxQuietMs, Math.max(minQuietAfterNewMs, Math.round(rawQuietMs) || 0));
    const maxBatchMessages = Math.max(1, Math.min(50, Number(waitCfg.maxBatchMessages) || 20));
    const maxBatchChars = Math.max(500, Math.min(20000, Number(waitCfg.maxBatchChars) || 4000));
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    cancelReplyCheckV2(key); // AI 正在主动等待，取消回复检查定时器避免重复唤醒
    // 基线必须是「模型已经看过的水位」，不是「请求这一刻的 lastUnreadSeq」：
    // 模型开始本轮 → 思考 → 才调 wait，这期间到的消息已经进了 unread，
    // 旧写法会把它们算进基线，于是 wait 永远看不到、要等本轮结束再被重新投一遍
    // （2026-10-31 用户反馈：收消息到 wait 之间的信息丢了）。
    // 只有「本回合正在进行」时才把基线降到模型已看水位：
    // 回合外调用 wait 时仍按旧语义（只等请求之后的新消息），
    // 避免把历史未读一次性倒给一个还没开始处理它们的回合。
    const turnSid = bridgeVars.state.sessions[key];
    const turnActive = Boolean(turnSid) && Number(v2TurnStartAt.get(turnSid)) > 0;
    const canReadHistory = v2ToolEnabled('getUnread') || v2ToolEnabled('getRecent');
    const agentWait = Boolean(req.headers['x-agent-token']);
    const readThroughAtStart = readThroughSeqV2(st);
    const historyAtStart = [
      ...(v2ToolEnabled('getUnread') ? st.unread : []),
      ...(v2ToolEnabled('getRecent') && Array.isArray(st.recentMessages) ? st.recentMessages : []),
    ];
    const backlogAtStart = [...new Map(historyAtStart
      .filter((m) => m && !m.isSelf && (m.seq || 0) > readThroughAtStart)
      .map((m) => [m.seq, m])).values()].sort((a, b) => a.seq - b.seq);
    // turnActive 依赖 turn/start 事件；事件晚到/丢失时，不能把已经进 unread 的
    // 积压算成 baseline，否则 wait 会一直等“下一条”。agent 的 wait 只要看到
    // 本轮未读，就把基线降到模型已读水位；控制台/旧调用仍保持旧语义。
    const baseline = (replyWait || turnActive || (agentWait && backlogAtStart.length))
      && canReadHistory
      ? readThroughAtStart
      : (st.lastUnreadSeq || 0);
    const start = Date.now();
    let arrived = false;
    let lastNewAt = 0;
    let aborted = false;
    let backlogImmediate = false;
    req.on('close', () => { aborted = true; });
    // 工具契约：已有本轮没看过的消息应立即返回，不应再从“现在”重新等静默。
    // 把静默起点设为最后一条积压消息的到达时间；若它已经足够旧，quiet 直接成立。
    if (!replyWait && agentWait && backlogAtStart.length >= minNew) {
      const latest = backlogAtStart[backlogAtStart.length - 1];
      const latestAt = Number(latest?.time) || Number(st.lastIncomingAt) || Date.now();
      arrived = true;
      lastNewAt = Math.min(latestAt, Date.now());
      backlogImmediate = true;
    }
    if (!backlogImmediate && replyWait) {
      const incomingAt = () => {
        const value = Number(st.lastIncomingAt);
        return Number.isFinite(value) && value > 0 ? Math.min(value, Date.now()) : start;
      };
      lastNewAt = incomingAt();
      let observedSeq = st.lastUnreadSeq || 0;
      // Batch delay and model reading time already count towards quiet.
      // New arrivals restart quiet, but timeoutMs remains a hard budget.
      while (!aborted && Date.now() - start < timeoutMs) {
        if ((st.lastUnreadSeq || 0) !== observedSeq) {
          observedSeq = st.lastUnreadSeq || 0;
          lastNewAt = incomingAt();
        }
        const remaining = quietMs - (Date.now() - lastNewAt);
        if (remaining <= 0) break;
        await sleep(Math.max(1, Math.min(100, remaining, timeoutMs - (Date.now() - start))));
      }
      // A message may arrive during the final sleep, exactly at timeout.
      // Its timestamp must still invalidate the previous quiet window.
      lastNewAt = incomingAt();
      arrived = (st.lastUnreadSeq || 0) > baseline;
    } else if (!backlogImmediate) while (Date.now() - start < timeoutMs && !aborted) {
      let nowSeq = st.lastUnreadSeq || 0;
      if (nowSeq - baseline >= minNew) {
        arrived = true;
        lastNewAt = Date.now();
        // 已等到新消息：继续等到“最后一条新消息之后 quietMs 内不再有新消息”再返回。
        // 这里不再受原始 timeoutMs 限制，确保对方可能连续发消息时不会抢话。
        while (Date.now() - lastNewAt < quietMs && Date.now() - start < timeoutMs + maxQuietMs + 5000 && !aborted) {
          if ((st.lastUnreadSeq || 0) > nowSeq) {
            nowSeq = st.lastUnreadSeq || 0;
            lastNewAt = Date.now();
          }
          await sleep(200);
        }
        break;
      }
      await sleep(300);
    }
    const waitedMs = Date.now() - start;
    if (socialV2.conversations.get(canonicalV2Key(key)) !== st ||
        (req.headers['x-agent-token'] && (bridgeVars.currentMode !== 'reserved2' || socialV2.paused || cfg.socialV2?.enabled === false
          // 完成态复检必须严格比对「当前」令牌，不走 token-grace：wait 要交付的是新消息，
          // 轮换（滚动/交接/重置）后旧令牌哪怕还在 grace 窗口，也不能再拿到新消息。
          || !tokenEq(req.headers['x-agent-token'], st.agentToken) || !v2SessionAllowed(key) || !v2ToolEnabled('waitMessages')))) {
      finishWait();
      sendJson({ ok: false, error: '等待期间会话已重置或权限已变化，请重新读取会话' }, 403);
      return true;
    }
    // 观察窗口的目标时长同样走 core 判据（契约①）：canRest 时 observeMs=0，等待立即算满足。
    const preSleepWaitMs = Math.max(0, Number(preSleepRestV2(st).observeMs) || 0);
    const preSleepRemainingMs = preSleepWaitBlockedV2(st)
      ? Math.max(0, preSleepWaitMs - ((st.lastIncomingAt || 0) ? Date.now() - st.lastIncomingAt : 0))
      : 0;
    const quiet = (replyWait || (arrived && quietMs > 0)) && (Date.now() - lastNewAt >= quietMs);
    // 判断这次等待是否是“沉睡前观察尝试”：AI 明确请求等满观察窗口（默认 5 分钟）。
    // 只有这种尝试里等到新消息，才会把“已观察并看到新消息”标记下来，允许 AI 看过新消息后直接决定不参与并沉睡。
    const preSleepAttempt = !replyWait && timeoutMs >= preSleepWaitMs;
    // 只有“没等到新消息且总时长达到观察窗口”或“最后一条新消息之后安静满了观察窗口”才算满足沉睡前等待；
    // 不能因为总时长到了但最后一条消息才刚过 10 秒就误判满足。
    const preSleepSatisfiedNow = !replyWait && (!arrived
      ? waitedMs >= preSleepWaitMs
      : (quiet && (Date.now() - lastNewAt) >= preSleepWaitMs));
    if (preSleepSatisfiedNow) {
      st.preSleepWaitSatisfiedAt = Date.now();
      st.preSleepWaitObservedAt = 0;
      st.preSleepWaitAccumMs = 0;
    } else if (!replyWait && !arrived) {
      // 短等待不累计：必须单次等满观察窗口（或实际安静时间已足够时由 preSleepWaitBlockedV2 放行）
      st.preSleepWaitAccumMs = 0;
    } else if (!replyWait) {
      // 等待期间有新消息：
      // - 如果这是一次 5 分钟沉睡前观察尝试，则标记“已观察”，AI 看过 newMessages 后可自行决定是否参与；
      // - 否则只清空累计，不算完成沉睡前观察。
      if (preSleepAttempt) {
        st.preSleepWaitObservedAt = Date.now();
      }
      st.preSleepWaitAccumMs = 0;
    }
    if (!replyWait) saveSocialV2State();
    // Each buffer is governed by its own tool switch: the unread buffer by
    // getUnread, the recent buffer by getRecent. A disabled switch must not leak
    // through either newMessages or the watermark, so the buffer is dropped
    // before arrival is judged -- not filtered afterwards.
    // unread 也要能交给 wait：模型跑本轮时到的消息先落在 unread 里，
    // 只读 recent 会漏掉它们（同上）。
    const history = [
      ...(v2ToolEnabled('getUnread') ? st.unread : []),
      ...(v2ToolEnabled('getRecent') && Array.isArray(st.recentMessages) ? st.recentMessages : []),
    ];
    const pending = [...new Map(history
      .filter((m) => m && !m.isSelf && (m.seq || 0) > baseline)
      .map((m) => [m.seq, m])).values()].sort((a, b) => a.seq - b.seq);
    const batch = selectWaitBatch(pending, {
      maxMessages: maxBatchMessages,
      maxChars: maxBatchChars,
      isImportant: (m) => Boolean(m && (
        m.isOwner === true
        || m.quoteTargetIsSelf === true
        || (m.kind === 'poke' && m.poke?.targetIsSelf === true)
        || isDirectedAtAi(String(m.plain || m.text || ''))
      )),
    });
    // 群聊积压才折叠旧消息；私聊保留在 unread（recent 也仍在），宁可下次再给，
    // 不静默丢掉用户私聊。群聊折叠后仍可从 recent 回看。
    if (!replyWait && batch.folded.length && String(key).startsWith('group:')) {
      const cutoff = Math.max(...batch.folded.map((m) => Number(m.seq) || 0).filter(Boolean));
      if (cutoff > 0) {
        try { acknowledgeMessagesV2(st, cutoff); } catch {}
      }
    }
    // `arrived` is recomputed against what this request may actually hand over,
    // so a suppressed buffer cannot report an arrival it is not allowed to show.
    const newMessages = replyWait ? batch.selected : (arrived ? batch.selected : []);
    const readThroughSeq = req.headers['x-agent-token'] ? noteModelMessagesV2(st, newMessages) : readThroughSeqV2(st);
    const unreadNotice = unreadNoticeV2(st);
    const foldedPreview = batch.folded.length
      ? batch.folded.slice(-2).map((m) => `${m.sender || '未知'}：${String(m.plain || m.text || '').slice(0, 40)}`).join(' / ')
      : '';
    const lastNew = newMessages.length ? newMessages[newMessages.length - 1]
      : replyWait ? [...st.recentMessages].reverse().find((m) => m && !m.isSelf) : null;
    const lastMessageUnfinished = lastNew ? looksLikeUnfinished(String(lastNew.tail || lastNew.plain || lastNew.text || '')) : false;
    // 等待期间到的新消息也带表情推荐（没有唤醒提示可依赖，见 stickerMatchFor 注释）
    const stickerMatch = newMessages.length && stickerMatchDueV2(key) ? stickerMatchFor(newMessages) : null;
    // [localpatch:reply-ledger] 压缩上下文之后，模型判断「这段是不是新消息」几乎全靠这次返回：
    // 回一句「没有新消息，最近那条你已经回过了」，比让它从摘要里猜靠谱。
    const waitReplyState = replyStateOf(st);
    const waitReplyNote = buildWaitNote(waitReplyState, { arrived });
    // 等到消息 → 这是正常工作，不是空转，清零连续等待计数。
    if (arrived) waitStreaks.delete(leaseKey);
    finishWait();
    sendJson({
      ok: true,
      key,
      purpose: replyWait ? 'reply' : 'messages',
      arrived,
      quiet,
      quietMs,
      suggestedQuietMs,
      speakerLikelyDone: quiet,
      lastMessageUnfinished,
      timeout: replyWait ? !quiet : !arrived || (quietMs > 0 && !quiet && Date.now() - start >= timeoutMs),
      waitedMs,
      preSleepWaitSatisfied: preSleepSatisfiedNow,
      // 观察已经满足 → 明确告诉模型「可以睡了」：请设置唤醒并结束回合，不要再调一次 wait。
      shouldSleep: !replyWait && preSleepSatisfiedNow,
      nextStep: !replyWait && preSleepSatisfiedNow ? '调用 qq_set_wake_config 设置下一次唤醒，然后结束本回合，不要再次调用 qq_wait_for_messages' : undefined,
      preSleepWaitObserved: !replyWait && !!st.preSleepWaitObservedAt,
      // A reply check has no sleep countdown; showing one here suggests
      // the model should complete sleep observation before its first reply.
      ...(!replyWait ? { preSleepWaitMs, preSleepWaitRemainingMs: preSleepRemainingMs } : {}),
      ...(stickerMatch ? { stickerMatch } : {}),
      ...(unreadNotice || {}),
      batchTruncated: batch.folded.length > 0,
      foldedCount: batch.folded.length,
      ...(foldedPreview ? { foldedPreview } : {}),
      newMessages,
      readThroughSeq,
      unreadCount: st.unread.length,
      replyState: snapshotReplyState(waitReplyState),
      ...(waitReplyNote ? { replyNote: waitReplyNote } : {})
    });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/socialV2/check-send') {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const tool = String(body.tool ?? '').trim();
    const token = String(body.token ?? '').trim();
    if (!key || !tool || !token) {
      sendJson({ ok: false, error: 'key/tool/token 不能为空' }, 400);
      return true;
    }
    if (!agentTokenOk(key, token)) {
      sendJson({ ok: false, error: 'agent token 无效' }, 403);
      return true;
    }
    if (!v2SessionAllowed(key)) {
      sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
      return true;
    }
    const flagMap = { sendGroup: 'sendGroup', sendPrivate: 'sendPrivate', reply: 'reply' };
    const flag = flagMap[tool];
    if (!flag) {
      sendJson({ ok: false, error: 'tool 必须是 sendGroup/sendPrivate/reply' }, 400);
      return true;
    }
    if (!v2ToolEnabled(flag)) {
      sendJson({ ok: false, error: `工具未启用：qq_${tool === 'sendGroup' ? 'send_group_message' : tool === 'sendPrivate' ? 'send_private_message' : 'reply'}` }, 403);
      return true;
    }
    sendJson({ ok: true, key, tool });
    return true;
  }
  return false;
}
