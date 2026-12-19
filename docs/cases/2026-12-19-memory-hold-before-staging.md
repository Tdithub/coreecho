# 记忆入感时前静默缓冲 10 分钟，没人说话再唤醒整理（2026-12-19）

## 现象 / 需求

- 用户 12-19 11:56 的口径：

  > 作用是防止提醒变成骚扰
  >
  > 按时间来吧，记忆进入感时记忆前先在另一个地方存着，超过10分钟后如果没有新消息再唤醒一次她进行整理，然后进入感时记忆（也可以不整理，没有整理的记忆天然权重低，会很快掉到下一层）这样整理的记忆天然权重高，信息密度高，而没有的记忆则会被快速淘汰忘记

- v40 的收尾提示是「每次收尾就挂」，马上唤醒。但记忆原文在此之前仍走老路：QQ 消息一到就立刻写 `<角色>/memory/memory-inbox.jsonl`，插件维护再把它摄取进 `memory-card.json` 的感时层（`staging`）。聊天还没聊完，零碎话就已经进了记忆库；提示又跟着收尾立刻挂上，连着说几句就会连着被提醒。
- 要做的是把「原文落库」和「提醒整理」都挪到同一段静默之后：对话期间原文先放在另一个地方，连续 10 分钟没有人说话，才落进 inbox、进感时层，并叫她一次来写整理稿；她可以不写，不写的原记忆按原来的低权重路走衰减，写了则由原有整理稿高分路留下。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 | Windows / DSH NEXT |
| 仓库 | `C:\Users\Muxi\coreecho`，分支 `main`，基线 `1d96e55`（v40 文档收尾） |
| 版本 | rev `20261219-v41`（v41 代码 `4d4524b`；同日发现排序 bug 后由 v42 `402b6b4` 修复，未发布，待发布会话定版本号） |
| 桥接 | 控制台 `127.0.0.1:3100`；重启前 pid `65916`（v40），v41 于 12:37:53 由 `autoStartBridge` 拉起 pid `60568`；v42 于 13:17:54 拉起 pid `66576`（文档收尾后 13:25:53 再次重启，13:25:54 pid `42988`，同一 v42 代码） |

## 根因 / 旧行为

- 旧写入链：`src/bridge.js` 的 `recordMemoryInboxEvent({ key, kind, event, plainContent, … })` / `recordSelfMemoryEvent(key, text)` / 语音等都直接 `appendMemoryInboxEvent(MEMORY_CARD_PATHS, payload)`；同时 `noteMemoryActivityV2` 还没有（v41 新加）。
- 旧摄取了链：`plugins/coreecho/lib/memory-card.js` 的 `startMemoryCardTimer` 每 `60_000 ms`（`TICK_MS`，首轮 8 秒）维护一次，把 inbox 里的行交给 `core/maintainMemoryCard` / `ingestInboxLines` 同步转成 `memory-card.json` 的记录（新记录默认进 `staging` 感时层，默认低权重，之后按既有衰减/掉层规则走）。
- 旧会话链（v40）：`closeConversationV2` 在写 `closure` 后立刻 `armReviewCueV2`，下一次唤醒就摆提示；提示说「这段聊完了」，但她的内存记录在收尾前就已经进库了。
- 因此「先存着、静默后才落库、再叫一次她整理」三件事，旧代码一件都没做。

## 完整逻辑（给用户看的那一遍）

- **先放哪儿**：`social-v2.json` 每个会话状态新增 `pendingMemory: []`、`memoryLastActivityAt`（本段最后一次活动）、`reviewCursorAt`（上一次 flush 的边界）。`src/bridge.js` 新增 `queueMemoryInboxEventV2(key,payload)`：不再立刻写 inbox，只把 payload 推进 `st.pendingMemory`（安全上限 2000 条），然后 `noteMemoryActivityV2(key, st)` 把静默计时归零。
- **哪些活动算「有人在」**：入站文字（`appendSocialV2Message`）、主人的拍一拍（`appendSocialV2Poke`）、她自己的文字回复（`recordSentMessagesV2`）和语音、以及要进记忆的事件，都走 `noteMemoryActivityV2`；`history` 历史补拉不算。任何一次活动都把 10 分钟重新计起。
- **等多久**：`MEMORY_HOLD_DEFAULT_MS = 10 * 60 * 1000`；可用 `socialV2.memoryHoldMs` 改（0~24 小时的有限数值，0 表示不等待、下个定时轮到点就 flush；本机配置没写，走默认 10 分钟）。`scheduleMemoryHoldTimerV2` 按 `last + hold` 挂 `setTimeout`；每个新活动都会先清再挂。桥接重启后会从已落盘的 `pendingMemory` / `memoryLastActivityAt` 重新挂表。
- **静默 10 分钟到了 `flushMemoryHoldV2` 做什么**：先再确认时间已过（不够就重排）；把 `pendingMemory` 逐条 `appendMemoryInboxEvent` 写进 `memory-inbox.jsonl`。写盘失败的条目留在 `pendingMemory`，保留原数据，1 秒~60 秒内重试（`memoryLastActivityAt` 改成「已到点但稍后再试」）。全部成功后清空 buffer、把 `reviewCursorAt` 推到本次 `now`、把 `memoryLastActivityAt` 归零、落盘；然后：
  1. 调 `armReviewCueV2(key, st, last, prevCursor)`：`last` 作为本段结束点，`prevCursor` 作为上一段边界，从 `reviewDialogue` + `recentMessages` 合并去重、切出「上一次 flush 之后到这一次活动为止」的整段对话（`formatReviewTranscript`），存 `reviewCueAt/Line/Transcript`、`shownAt=0`。这一段为空就不挂 cue。
  2. 有 `pending` 写过 inbox 时，异步 `callPluginMemoryAction('maintain')` 请插件立刻维护一次（让新写的行马上进 `memory-card` 感时层）；这次调用不挡唤醒，失败只记日志，下一轮 60 秒定时维护兜底。
  3. cue 挂着就 `scheduleWakeV2(key, 'memory-idle')`：新唤醒理由 `memory-idle` 接进 `WAKE_PRIORITY` / `TIMER_WAKE_REASONS` / 唤醒调度；下一次 `buildWakePromptV2`（debug 只读不消费）把 `【这段聊完了】` + `【刚才那段对话】` 整段带给她。她这次是写 `review_write` 整理稿，还是看过不写，都由她定；写出来的整理稿仍走原有整理稿锚点的高权重路。
- **收尾不再立刻挂提示**：`closeConversationV2` 只记 `closure`，删掉了 v40 在这里对 `armReviewCueV2` 的直接调用。提示现在统一挂在「静默满 10 分钟」的 flush 上；即使没有显式收尾，只要这段活动静下来满 10 分钟，也会挂一次。`reviewCursorAt` 保证每段只对应一次；`sessionCloseReviewCue` 的「这一收尾后已写过整理就不提示」照旧。
- **「不整理也会低权重淘汰」怎么保证**：本批不改原有权重规则——原文按老路进 `memory-card`（默认进感时层、低权重），之后仍按既有衰减/掉层状态机往下走；整理稿由 `review_write` 另存、按整理稿自己的评分和锚点生命力存在。她写不写不影响原文落库（不会因为没写就丢），写了的整理稿是另一条高密度、高权重的记忆路。没有另造第二套权重规则。
- **爆炸半径 / 边界**：只动 QQ 桥接的会话状态与入 inbox 的时机；不改消息发送、消息内容、`memory-card` 权重算法、`review_write` 落盘格式、密钥，不花钱。`social-v2.json` 只增字段；旧状态没有 `pendingMemory`/`memoryLastActivityAt`/`reviewCursorAt` 时按空/0 处理，不会因为升级报错。`pendingMemory` 最多 2000 条，收尾后清空。风险点：进程在 `pendingMemory` 还没 flush 时被杀，最多丢掉最后这 10 分钟里还在等待的缓冲（已落盘的 `social-v2.json` 能读回，正常退出/重启不丢）；插件宿主侧没有热重载，需重启桥接让 v41 生效。

## 修法

- 改了什么（关键片段）：
  1. `src/bridge.js`：新增 `MEMORY_HOLD_DEFAULT_MS`、`memoryHoldMsV2()`、`clearMemoryHoldTimerV2`、`nextReviewActivityAtV2` 等，以及 `queueMemoryInboxEventV2` / `noteMemoryActivityV2` / `scheduleMemoryHoldTimerV2` / `flushMemoryHoldV2`；`recordMemoryInboxEvent`、`recordSelfMemoryEvent` 及桥接消息/拍一拍/语音写入口改走缓冲 + 计时；`closeConversationV2` 去掉立刻 `armReviewCueV2` 的调用；状态默认/加载/保存补 `pendingMemory`、`memoryLastActivityAt`、`reviewCursorAt`、`reviewDialogue` / `reviewCue*` 等字段；`loadSocialV2State` 加载后按落盘的 pending 重新挂表，`clearSocialV2Timers` 用 `{ keepMemoryHold: true }` 保留仍在缓冲的静默定时器；新增 `memory-idle` 唤醒理由并接进优先级/定时器/重放。
  2. `plugins/coreecho/lib/memory-card.js` 的 `startMemoryCardTimer` 现每 60 秒 `TICK_MS=60_000` 维护并读取 inbox 到 `ingestInboxLines`，保证 flush 之后不立刻调用插件也能下一轮进感时（本批没有改摄取层的权重算法）。
  3. `scripts/test-memory-cues.mjs`：改为断言 `flushMemoryHoldV2` 里先清 pending、失败保留并重排、成功 `scheduleWakeV2(key, 'memory-idle')`、加载/保存两处带 `pendingMemory`、`clearSocialV2Timers` 带 `keepMemoryHold: true`；`scripts/test-closure-wiring.mjs`：收尾不立即挂 cue，静默 flush 才挂，下一次唤醒带整段对话只摆一次，连轴转短会话每次 flush 都提示，130 条长会话超 `recentMessages` 100 条窗口仍不丢开头和最后一句，静默后 buffer 清空；`scripts/test-memory-card-wiring.mjs`：新增待确认超时后的 10 分钟缓冲/唤醒路径；`scripts/audit-bridge-harness.mjs` 导出需要的 harness 以测试新函数。
  4. `scripts/bump-rev.mjs` / rev：`20261219-v41`，122 文件引用 + `CORE_REV` + 指纹 40 文件（见下验证）。
- 同日实机补出的排序 bug（rev `20261219-v42`，`402b6b4`）：13:15 查 v41 真实收尾存的 `reviewCueTranscript` 时发现不是时间顺序——群 `group:616202223` 的 121 行以 `12:35–12:39` 开头、末尾接 `08:53 / 09:03 / 12:39`；私聊 `private:2021116102` 的 103 行以 `12-19 13:03` 开头、紧接着掉回 `12-18 13:09`、`13:10`、`13:11`。两个来源 `st.reviewDialogue`（本段实时缓冲）和 `recentMessages` 滚动窗口在 `armReviewCueV2` 里只是拼在一起，代码用 `Set` 去重但没按时间排；`recentMessages` 还混有上一段旧话，输出里出现了「先 13:03、再 12-18 13:09」。修法：`core/review-anchor.js` 的 `formatReviewTranscript` 先收集 `{time,line}`，输出前 `sort((a,b)=>a.time-b.time)`（同毫秒保留原顺序）再拼行；测试补 `test-review-anchor.mjs`「乱序来源合并按时间排」与 `test-closure-wiring.mjs`「实时缓冲 + recentMessages 兜底合并后 `indexEarly < indexLate < indexLast`」。rev bump 到 `20261219-v42`；`test-review-anchor` 43/43、`test-closure-wiring` 11/11、`test-memory-cues` 7/7、`test-audit` 215/215 exit 0。v42 桥接 13:17:54 拉起 pid `66576`。
- 为什么选这个方案：把「未入库原文」放在 `social-v2.json` 的会话态里，天然跟现有会话状态一起持久化、重启可读回；静默计时复用现有 `setTimeout` + 唤醒优先级，不新增外部队列；10 分钟到期时与原文落 inbox 同刻挂 cue，保证她整理的正是这段完整对话。没有立刻删除或改写旧稿；不整理就仍按老路低权重衰减。

## 验证

- 自动化：
  - `node --check src/bridge.js` 过；`node --check core/review-anchor.js` 过。
  - `node scripts/test-memory-cues.mjs` → **7/7** 通过（新增/改写：静默满 10 分钟入库那一刻 arm 且提示只摆一次、flush 里 `scheduleWakeV2(key,'memory-idle')`、失败保留重试、`pendingMemory` 跨重启读回/落盘、保留静默定时器等）。
  - `node scripts/test-closure-wiring.mjs` → **10/10** 通过（v41；v42 补排序用例后 **11/11**，含「静默满 10 分钟才挂整理提示」「连轴转短会话每次 flush 都提示」「长会话超 100 条窗口仍完整」「两个来源合并不按拼接顺序」）。
  - `node scripts/test-review-anchor.mjs` → v42 为 **43/43**（新增「乱序来源合并后必须按时间排，不能一段新话后面又接昨天」）。
  - `node scripts/test-memory-card-wiring.mjs` → `memory-card wiring: OK`（消息 + 她自己的话先放静默缓冲；超时 flush 才进 inbox，flush 完清空）。
  - `node scripts/test-audit.mjs` → **215/215 scripts passed，exit 0**；`node scripts/test-core-rev-sync.mjs` 通过（rev `20261219-v41`）。
- 失败路径：`appendMemoryInboxEvent` 写盘失败 → 失败条目留在 `pendingMemory`，定时器重排 1~60 秒后重试，不丢原文也不挂空 cue；新消息在 10 分钟内到达 → `noteMemoryActivityV2` 重置计时并继续缓冲；`review-pages.json` 缺失/坏 → 读页返回 `[]`，`lastReviewAt=0`，首次仍可提示；这一段没有新原文（pending 空但上次 cursor 还在） → `armReviewCueV2` 找不到新话时不挂 cue；重启时 `pendingMemory`/`memoryLastActivityAt` 从落盘读回并重挂表；`memoryHoldMs` 缺省/非数 → 走 10 分钟默认，0 → 下个定时点不等待。
- 实机（2026-12-19 12:36–12:55）：
  - 代码提交 `4d4524b`（v41，127 文件）；12:36:08 控制台 `POST /api/restart` 发重启，12:37:53 宿主 `autoStartBridge` 拉起新 pid **60568**（`state/bridge.lock`），启动日志正常（SnowLuma/DSH 就绪，rev v41）。
  - 重启后读 `state/social-v2.json`：private/group 会话已带 `pendingMemory: []`、`memoryLastActivityAt`、`reviewCursorAt` 字段；旧的 v40 `reviewCue*` 还保留着，12:38:05 的一次 `stage-pending` 唤醒按旧状态把 12:32:19 那段 cue 消费掉（`reviewCueShownAt=12:32:19`），这是升级前遗留的一次性提示，之后才按 v41 缓冲走。
  - 12:38:23 群 `group:616202223` 的两条工具发送与当时活动使 `pendingMemory` 已有缓冲、`memoryLastActivityAt=12:38:23`，静默 10 分钟应在 **12:48:23** flush——这是 v41 真机路径，日志/状态/唤醒结果见下「实机补记」。
  - 这次验证没有改 `config.json` / 密钥 / 历史记忆卡数据；只通过控制台 API 重启桥接并读状态和日志。

## 实机补记（13:15 更新）

- **群 `group:616202223` 全链（13:05:31）**：`state/bridge.log` 13:05:31 `[memory-hold] group:616202223 静默 603s：入 inbox 27 条，整理提示=已挂`、`[review-cue] group:616202223 提示（session-closed，transcript=5256字）`、`[reserved2] 计划唤醒 group:616202223（memory-idle），6s 后发送`；13:05:37 `[reserved2] 唤醒 group:616202223（memory-idle）`。证明静默 10 分钟到点真实 flush 进 inbox、挂整段对话提示、用 `memory-idle` 唤醒。该次唤醒后会话换新 session（见 `HANDOFF.md` 与 `RELEASE-QUEUE.md`）。
- **私聊 `private:2021116102` 全链（13:13:18）**：13:13:18 `[memory-hold] private:2021116102 静默 603s：入 inbox 1 条，整理提示=已挂` + `[review-cue] private:2021116102 提示（session-closed，transcript=3523字）`；13:13:22 `[reserved2] 唤醒 private:2021116102（memory-idle）`；13:13:27 `[prompt] total=20836/20000 persona=22.5% live=176 review=0 memory=5194 ⚠ total 20836>20000`（既有预算告警，本批未改预算）；13:13:42 `[rollover] 上下文 80333 / 累计 523546 token / 5 次唤醒，下一轮投递开始前换会话`；13:13:42 提醒发出后 `AI 内部输出（不自动转发）: （已写完这条小河，不用再补发消息。）`。
- **她真的写了整理稿（13:13:38）**：`C:\Users\Muxi\.dsh\coreecho\characters\char-mw5te5m9\memory\review-pages.json`（mtime 13:13:38）从 4 篇变 5 篇，新稿 `rv-202612191313-jobl`《一点零三分那两声，没等到回音》，182 字，`at=1797657218096`（约 13:13:38），`memberIds: []`、`tags: []`、`scene: ""`、`persons: ["土豆"]`、`openCount: 0`、`lastOpenedAt: 0`、`affect: null`。正文记了中午戳他睡觉没回音、早上头像「以前/现在」混了并认错、以后换头像让他自己挑。**#12 已有「收到整段对话后写整理稿」真实样本**；但 `memberIds` 仍空、`review=0` 是 prompt 统计行，不代表没写稿。
- **v41 实机暴露的排序 bug（13:15 读 `social-v2.json`）**：群 121 行 transcrip 以 `12:35–12:39` 开头、末尾却接 `08:53 / 09:03 / 12:39`；私聊 103 行以 `12-19 13:03` 开头、紧接着掉回 `12-18 13:09 / 13:10 / 13:11`。根因是 `reviewDialogue` 与 `recentMessages` 两个来源直接拼接未按时间排序；已由 v42（排序修复，见「修法」）修掉，13:17:54 拉起 pid `66576`。`test-review-anchor` 43/43、`test-closure-wiring` 11/11、`test-audit` 215/215 exit 0。
- **v42 当前未验证**：13:17:54 重启后的**下一条**真实 `[review-cue]`（修完排序的完整 transcrip 输出、后续唤醒消费与 `shownAt` 标记）；以及 `pendingMemory` 2000 条上限、写失败重试、`memoryHoldMs:0` 真实行为（单测覆盖）。

## 遗留

- 真实 QQ 触发、`memory-idle` 唤醒、她写整理稿样本已在 13:05/13:13 实机看到；还差 v42 排序修复后的下一条真实收尾的 transcrip 顺序核对（单测已覆盖排序）。
- `bridge.log` 轮转（约 2 小时）会让快照窗口的日志容易被轮掉，观察工具待改。
- 发布前不要手改 `release/install-manifest.json`；发布会话按 `docs/RELEASE.md` 重生成。
