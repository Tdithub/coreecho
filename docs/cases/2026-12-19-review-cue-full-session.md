# 会话整理提示：每次收尾都提，带整段对话而不是候选（2026-12-19）

## 现象

- 用户 12-19 10:05 的原话：

  > 流程里这段聊完了，六小时出现一次是怎么回事？应该是每一次会话结束后都会提示吧？还有今天可以留的也很奇怪，每一次会话整理应该是全部的对话吧，只挑几个会不会失去原意？

- 用户看到的两个怪处：
  1. 收尾提示不是每次收尾都出现，像是隔一阵才出现一次（实际是冷却 + 每天上限 + 提示 6 小时没摆就作废）。
  2. prompt 里有「今天还可以留的」候选清单，只摆 3~5 条记忆，让她从里面挑；不是这一整段对话。
- 旧行为（`630ae7f` 的代码）：
  - core `sessionCloseReviewCue` 带 `REVIEW_CUE.minGapMinutes = 30`、`maxPerDay = 6`；桥接按 UTC 日期记 `reviewCueDay` / `reviewCuesToday`，超了就 `too-soon` / `daily-cap`。
  - 桥接 `reviewCuePromptLine` 有 `if (Date.now() - at > 6 * 3_600_000) return ''; // 六个小时还没等到唤醒就作废`。
  - 桥接 `reviewPromptBlock({ preSleep })` 读 `reviewStoreSingleton.candidates(...)`，只把挑出来的候选清单塞进唤醒/提醒提示词。
- 影响面：只影响 QQ 侧会话收尾提示的时机与内容；不改消息发送、记忆数据、密钥；去掉节流/候选后 prompt 变长，是本轮有意的取舍。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 | Windows / DSH NEXT |
| 仓库 | `C:\Users\Muxi\coreecho`，分支 `main`，基线 `630ae7f`（v39 文档收尾） |
| 版本 | rev `20261219-v40`（未发布，待发布会话定版本号） |
| 桥接 | 控制台 `127.0.0.1:3100`；重启前 pid `58632`（v39），v40 于 10:51:54 拉起 pid `65916` |

## 根因

- 代码位置（旧 `630ae7f`）：
  - `core/review-anchor.js`：`REVIEW_CUE = { minGapMinutes: 30, maxPerDay: 6, ... }`，`sessionCloseReviewCue` 用 `lastCueAt` / `cuesToday` 判 `too-soon`、`daily-cap`。
  - `src/bridge.js` `armReviewCueV2`：把 `st.reviewCueAt`、`st.reviewCuesToday` 喂给 core，并在提示后累加次数。
  - `src/bridge.js` `reviewCuePromptLine`：`Date.now() - at > 6 * 3_600_000` 就丢弃还没摆的提示。
  - `src/bridge.js` `reviewPromptBlock`：`reviewStoreSingleton.candidates({ records, config, now, preSleep })` 只摆 3~5 条候选（抬头「今天还可以留的」），不摆原对话。
- 问题链条：12-11 原始设计把整理当成「限流提醒 + 给候选让她挑」；用户现在要的是「每次会话结束都提醒，而且整理材料就是这一段完整对话」。旧实现三处都与这个要求相反：30 分钟/每天 6 次压掉真实收尾，6 小时 ttl 让提示过期，候选清单替代了对话原文。
- 为什么之前没发现：不是算错，是旧设计本来就这么写；v39 修好 `readReviewPagesForHooks` 后，12-19 的真实日志才暴露出 30 分钟冷却（见下「验证」的实机日志），用户在 10:05 明确提出新口径。

## 完整逻辑（给用户看的那一遍）

- **链路**：QQ 消息 → `src/bridge.js` 写入 `social-v2.json` 的会话状态 → 收尾 `qq_close_conversation` → `closeConversationV2` → `armReviewCueV2` → 下一次唤醒 `buildWakePromptV2` → `reviewCuePromptLine` 把提示 + 整段对话塞进提示词。
- **消息怎么留全**：
  - 新增模块级 `rememberReviewDialogueV2(st, msg)`（`src/bridge.js:593` 附近）：把本段**实时发生**的每条消息复制进 `st.reviewDialogue`，只留 time/at、sender、ownerLabel、text/plain、isSelf，不带图片/转发大字段；`history` 历史补拉不进。四个写入口都接上：`appendSocialV2Message`（入站）、`appendSocialV2Poke`（拍一拍）、`recordSentMessagesV2`（文字回复）、`recordVoiceSentV2`（语音）。
  - 为什么不用 `st.recentMessages`：它默认只留 100 条（`cfg.socialV2.context.recentLimit`），长会话会从开头截断；`reviewDialogue` 从上一回收尾累到这一回收尾，收尾读完才清空，另有 4000 条安全上限。
- **收尾切哪一段**：`closeConversationV2` 记下 `prevClosedAt = st.closure?.at || 0`，再写新 `closure`；`armReviewCueV2(key, st, record.at, prevClosedAt)` 把 `reviewDialogue` 与未截断前已部署时的 `recentMessages`（排除 `history`）按 `time|sender|isSelf|plain` 去重合并，`formatReviewTranscript(dialogue, { since: prevClosedAt })` 只保留上一回收尾之后、这一回收尾之前的消息；空对话（没新话就收尾）不提示，并清空本段缓冲。
- **提示判据**：`core/review-anchor.js:637 sessionCloseReviewCue` 只剩三个拒绝理由：没收尾 `no-close`、收尾时间在未来 `future`、这一收尾之后已写过整理 `already-reviewed`。**没有冷却、没有每日次数、没有 6 小时过期**；过了就返回固定提示语 `【这段聊完了】如果心里还剩点什么，就随手写两句吧——写得乱没关系，写一半也没关系，不用总结，也不用交代清楚。（写进 review_write 就好）`。
- **提示里摆什么**：`armReviewCueV2` 把提示语、`reviewCueTranscript`、`reviewCueAt` 存入会话状态（`reviewCueShownAt = 0`）；下一次 `buildWakePromptV2` 调 `reviewCuePromptLine(st, { consume: reason !== 'debug' })`，返回：

  ```
  【这段聊完了】如果心里还剩点什么，就随手写两句吧——……

  【刚才那段对话】从上一回收尾到刚才收尾，你们说的话按时间顺序都在这里：
  [12-19 09:02] 土豆：……
  [12-19 09:02] 我：……
  ```

  真实唤醒 `consume = true` 时写 `st.reviewCueShownAt = reviewCueAt` 并落盘，同一段只摆一次；`debug` 只读不消费，看 `/api/debug/prompt` 不会把她的真提示吃掉。
- **删掉什么**：桥接里的 `reviewPromptBlock`（候选清单）、`reviewStoreSingleton`、`reviewAnchorCache`、`reviewSampleDay`/`preSleepMoment`、`reviewLine` 拼装全部删除；`buildWakePromptV2` 和 `buildWakeReminderPromptV2` 都不再摆「今天还可以留的」。整理稿标题锚点仍由 core/notes 的全局段注入，没有重复。
- **存哪儿**：`social-v2.json` 每个会话状态新增 `reviewDialogue: []`，`reviewCueAt` / `reviewCueShownAt` / `reviewCueLine` / `reviewCueTranscript` 跨重启保留；旧状态没有这些字段时按 0/空处理，不报错。
- **爆炸半径**：一个桥接进程 + DSH 宿主里读 `review-anchor.js` 的工具；状态文件只增字段，不删旧数据、不碰密钥、不花钱。改动集中在 `src/bridge.js` 收尾/提示词和 `core/review-anchor.js` 纯函数，现有消息收发、记忆卡、整理稿存储路径未动。风险点：整段对话不做字数截断，长会话会让提示词变长；换取的是不漏原意。
- **生效与重启**：改的是 `src/bridge.js` 和 `core/review-anchor.js`（rev 从 v39 bump 到 v40）。DSH 宿主侧插件模块不热重载；桥接用控制台 `POST /api/restart` 重启（宿主 `autoStartBridge` 约 1 分钟拉起），重启后看 `state/bridge.lock` 确认新 pid。

## 修法

- 改了什么（关键片段）：
  1. `core/review-anchor.js`：
     - 新增 `export function formatReviewTranscript(messages = [], { since = 0 } = {})`（`:608`）：过滤无时间/无正文，按时间升序输出 `[MM-DD HH:mm] 说话人：正文`，`since` 之前归上一段，`isSelf` 写「我」，对方优先用 `ownerLabel` 去掉括号后的名字，退回 `sender` /「对方」。
     - `sessionCloseReviewCue({ closedAt, lastReviewAt, now })`（`:637`）去掉 `lastCueAt,cuesToday,config`；`REVIEW_CUE` 清空为 `Object.freeze({})`。保留 `already-reviewed`。
  2. `src/bridge.js`：
     - 新增 `rememberReviewDialogueV2(st, msg)` 并接到入站/拍一拍/文字/语音四个写入口。
     - `armReviewCueV2(key, st, closedAt, prevClosedAt)`：合并去重 `reviewDialogue` + `recentMessages`（排除 history）→ `formatReviewTranscript(dialogue, { since: prevClosedAt })` → 清空 `st.reviewDialogue` → 非空才调 `sessionCloseReviewCue` → 存提示/原文/shownAt=0。
     - `reviewCuePromptLine(st, { consume = true })`：去掉 6 小时 ttl；拼 `【刚才那段对话】…`；`consume` 才记 shownAt 并保存。
     - `closeConversationV2`：记录 `prevClosedAt`，传 `record.at` 进 `armReviewCueV2`，在 `saveSocialV2State()` 之前。
     - `buildWakePromptV2` / `buildWakeReminderPromptV2`：删候选清单相关变量与调用，保留并接入新 `reviewCuePromptLine`。
     - 会话状态的默认/加载/保存补 `reviewDialogue` 与 `reviewCue*` 字段。
  3. `scripts/test-*`：更新旧断言 + 新增覆盖（见验证）。
- 为什么选这个方案：直接以「上一回收尾 → 这一回收尾」为切段，不依赖候选权重；用一个独立于 rolling window 的缓冲留全，比临时调大 `recentMessages` 更干净（不影响普通上下文窗口大小）。
- 回滚：回退本提交即可（状态里多出的 `reviewDialogue`/`reviewCue*` 字段旧代码不读，不影响运行）。

## 验证

- 自动化：
  - `node --check src/bridge.js`、`node --check core/review-anchor.js` 过。
  - `node scripts/test-review-anchor.mjs` → 42/42 通过。
  - `node scripts/test-memory-cues.mjs` → 7/7 通过（更新源码断言：`formatReviewTranscript(dialogue, …)`、`st.reviewDialogue = []`、四个写入口都记缓冲）。
  - `node scripts/test-review-inject.mjs` → 7/7 通过（整段对话只随提示摆一次、debug 不消费、无候选清单）。
  - `node scripts/test-review-store.mjs` → 17/17 通过（桥接不再有候选块）。
  - `node scripts/test-closure-wiring.mjs` → 10/10 通过；新增两条：① 收尾后下一次唤醒带整段对话、只摆一次；② 每次收尾都提示（几毫秒后再收尾也不被 30 分钟/每日上限压住）；③ 长会话 130 条 + 自己最后一句，超过 `recentMessages` 100 条窗口后开头第一句仍在整段对话里，收尾后缓冲清空。
  - `node scripts/test-review-queue` 未单跑；全量 `node scripts/test-audit.mjs` → **215/215 scripts passed，exit 0**。
  - `node scripts/test-core-rev-sync.mjs` → 通过（rev `20261219-v40`，core 指纹一致）。
- 失败路径：
  - 没说话就收尾 → `transcript` 空 → 不挂提示，清空 `reviewDialogue`；旧状态无 `reviewDialogue` → 用 `recentMessages` 兜底（去重）。
  - `review-pages.json` 缺失/坏 → `readReviewPagesForHooks` 返回 `[]`，`lastReviewAt = 0`，首次收尾仍提示；`sessionCloseReviewCue` 异常仍被 `armReviewCueV2` catch 记 `跳过`。
  - `already-reviewed`（这一收尾后写过整理）→ 不重复提示。
- 实机：
  - v39 修正后的真实日志（`state/bridge.log`，12-19）：`08:31:04 [review-cue] private… 提示（session-closed）`、`09:09:15 提示`、`09:24:22 不提示（too-soon）`、`09:38:46 不提示（too-soon）`、`09:41:13 提示`——证明收尾钩子确实能跑、旧 30 分钟冷却确实在拦。
  - v40 重启：10:50:13 控制台 `POST /api/restart`，10:51:54 宿主 `autoStartBridge` 拉起新 pid `65916`（`state/bridge.lock`），启动日志正常。
  - v40 真实收尾：10:52:20 私聊 `private:2021116102` 收尾（topic-done）日志 `[review-cue] private:2021116102 提示（session-closed，transcript=31字）`。`state/social-v2.json` 该会话：`closure.at=1797648740990`、`reviewCueAt=1797648740993`、`reviewCueShownAt=0`、`reviewCueLine` 74 字、`reviewCueTranscript` 31 字、`dialogue=0`、`recent=100`；transcript 为 `[12-19 09:41] 土豆：等下班了，现在这边没啥吃的了`。上一回收尾 09:41:13、这句 09:41:42 到；从 09:41:13 到 10:52 这段只有这一句，整段内容对得上。该次 transcript 来自旧数据 + `recentMessages` 兜底（这句在 v40 10:51:54 上线前到达，`reviewDialogue` 尚空）。
  - v40 debug 只读校验：`GET /api/debug/prompt?key=private:2021116102&full=1&token=…` 返回 `full.length=16736`，含 `【这段聊完了】……（写进 review_write 就好）` 与 `【刚才那段对话】从上一回收尾到刚才收尾，你们说的话按时间顺序都在这里：\n[12-19 09:41] 土豆：等下班了，现在这边没啥吃的了`；调用后 `reviewCueShownAt` 仍 0（debug 不消费真提示）。
- 没验证到的部分：下一次真实唤醒是否消费提示（`reviewCueShownAt` 变成 `reviewCueAt`）且只摆一次；`reviewDialogue` 实时累积路径在真实收尾中的表现（单测已覆盖，本次实机走的是兜底）；她看到整段对话后是否写整理样本；真实唤醒里整段对话的 token 量级；长时间不收尾导致 `reviewDialogue` 达到 4000 条安全上限时开头被截（理论上存在，正常一天多轮收尾不会触发）；群聊场景的完整收尾（目前真实样本是私聊）。

## 遗留 / 后续

- 等下一次真实唤醒：看 `/api/debug/prompt` 之后的真实消费是否把 `state/social-v2.json` 的 `reviewCueShownAt` 从 0 记为 `reviewCueAt`、同一段只摆一次；看下一次真实收尾的 `transcript` 是否由 `reviewDialogue` 实时累积而来（本次 10:52:20 的那段是旧数据 + `recentMessages` 兜底）。
- 等她写一篇真实整理稿（#12 样本）：`state/review-pages.json` 现在仍只有旧稿，`[review] chars=0`；不能提前判 #12 通过。
- 若发现真实收尾后没有 `提示（…）`：先看 `[review-cue]` 是 `no-messages` 还是 `already-reviewed`，再查 `reviewDialogue` 是否被清空。
- 大群/超长会话的提示词体积后续可以观测（本轮明确要求不截断，先不设字数上限）。
- 看板 #12：v39 实机已提示；v40 10:52:20 真实收尾已提示并挂整段、debug prompt 已见 `【刚才那段对话】` 且 debug 不消费；状态改为「v40 已实机验证收尾与整段注入；等真实唤醒消费与她的样本」。
