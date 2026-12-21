# 2026-12-20 整理轮在自己的会话里跑，整理时想说的话只送回当前会话

## 现象

- 12-19 的静默整理还是「写一条 memory-idle 唤醒，再由普通唤醒把提示词送进 QQ 会话」：会走 `maybeRollSessionV2` / `ensureSession`，可能换会话；整理提示混在普通聊天里，QQ 上看得到这一轮；她整理时若调用 QQ 发送工具，消息会真的发到群里/私聊。
- 用户要求补上两个口子：
  1. 她也可以自己发起整理：给一个 `review_start` 工具，随时在她**当前**的 DSH 会话里整理记忆锚点；原来的「静默 10 分钟自动整理」保留。
  2. 整理轮里「她还想说话」时，不用再往 QQ 发匿名消息，而是把话**作为文字送回当前 DSH 会话**，等这一轮结束后她再决定要不要说。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows，DSH NEXT（桌面宿主） |
| CoreEcho 版本 | package 1.3.0；rev `20261221-v46`（12-21 15:25 修排队发起轮拦下文字丢失） |
| 安装方式 | 本机 git 仓库，main 直推 |
| 其它相关版本 | 桥接控制台 `127.0.0.1:3100`；开发者 `C:\Users\Muxi\coreecho` |

## 完整逻辑（给用户看的那一遍）

- **自动整理仍走静默**：`flushMemoryHoldV2` 到点挂 cue / 写 inbox / maintain 后，不再用 `scheduleWakeV2('memory-idle')` 去走普通唤醒；改成 `startReviewRoundV2(key, 'memory-idle')`，直接 `api.sessions.prompt({ sessionId, mode:'queue' })` 往**当时的当前会话**排一轮整理。普通唤醒的 `sendWakePromptV2` 也保留了一道兜底：如果还能在唤醒里看到 `memory-idle`，转去 `startReviewRoundV2`，不把整理提示当普通唤醒发。
- **她自己发起**：`review_start`（DSH 工具，`plugins/coreecho-plus/host/review.js`）取 `context.agent.id`，POST `/api/socialV2/review/start` `{sessionId}`；桥接用 `reverse.get(sessionId)` 找会话 key，或显式 `key`，要求该会话仍是 `state.sessions[key]` 的当前会话且未退役，然后 `startReviewRoundV2(key, 'self', {sessionId})`。
- **不换会话**：整理轮不调用 `maybeRollSessionV2` / `ensureSession` / QQ 发送；只向**轮开始时**记下的 `reviewRoundSessionId` 排一条用户消息（`mode:'queue'`）。会话在轮中换了 -> 不往旧会话补发，也拒绝新会话里已经过期的 review_start（`no-session`）。
- **寿命与状态**：`reviewRoundAt / reviewRoundStartedAt / reviewRoundEndedAt / reviewRoundSource / reviewRoundSessionId` 落进 `state/social-v2.json` 的会话态；`isReviewRoundActiveV2` 判断进行中（`reviewRoundAt>0`、`ended<at`，且 30 分钟 TTL 未过——防止事件丢失后一直禁言 QQ）。`reviewRoundRetryTimer`：`memory-idle` 发起失败（例如正有一轮）时 60 秒后再试一次，条件是当前没在整理轮、memory choice 与 cue 都还挂着。
- **在 QQ 上隐身**：
  - 整理轮中，`reviewRoundAt` 之后普通回复里的「自动转发到 QQ」被跳过；`silentTurns` / `silentAutoReply` 照旧保留；`turn/end` 里若仍是同一轮且 `silentAutoReply`，把最后那段话当作「想说的话」走送回流程。
  - QQ 发送工具（`qq_send_message` / `qq_reply` / `…_burst` / `…_group_message` / `…_private_message` / `qq_send_poke` / `qq_send_sticker` / `qq_send_voice` / 文件/图片发送等，按工具名/前缀识别）在调用时先过 `sendToQQ` / `sendBurstToQQ` / `sendMessagesV2` 的 `captureSendGuard` 和桥接入口检查；整理轮内直接拒发（`REVIEW_ROUND_BLOCKED`），不产生 QQ 侧发送。
  - 语音/表情/拍一拍/文件等桥接路由仍走原路由；但整理轮在工具层先被 Bridge 拒绝，避免「匿名符号」发到 QQ。
- **被拦下的话送回当前会话**：拒发时从工具参数提取她真正想说的文字（解析 JSON 字符串，跳过 `groupId/userId/messageId/emoji/url` 等字段；`text/message/messages/content` 递归取出），存进进程内 `reviewRoundBlockedSpeech`（`sessionId -> string[]`，去重、最长 8000 字）。这一轮的 `turn/end` 把拦下的文字与该回合最后的话合并，调用 `deliverReviewRoundSpeechV2(key, sessionId, text)`；它只向**该轮记下的 sessionId** 用 `formatReviewRoundSpeechPromptV2` 排一条带说明的用户消息：「刚才那一轮整理对 QQ 完全不可见，你想说的这些话没有发出去……如果这些话你还想说，就照平时的方式说」。发送前核对 session 仍是当前会话；失败只记日志，不向 QQ 兜底。
- **轮结束**：只有真正的整理轮 `turn/end` 才置 `reviewRoundEndedAt` 并落定记忆分岔（写了由 `completeReviewWriteV2` 先落定，不写则这一轮结束进普通记忆）；发起整理轮的回合如果先结束（整理轮还在排队）不结束它。`reviewRoundBlockedSpeech` 只在**没有活动整理轮**的 `turn/start`、真正整理轮 `turn/end`（或 30 分钟 TTL 过期）时清掉；发起轮排队期间调用的 `tool/call` 也要先 `rememberReviewBlockedSpeechV2` 记下想说的话，不能等 `reviewRoundStartedAt > 0` 才开始收（12-21 14:58 的真实样本就是在这里丢的）。收尾时若还有没送回的说话文本，由 `deliverReviewRoundSpeechV2` 送回（取不到当前 session 只写日志）。

## 修法

- `src/bridge.js`：
  - 新增整理轮状态 / 生命周期 / 会话检查 / 发送拦截 / 说话文本提取与回送函数：`isReviewRoundActiveV2`、`startReviewRoundV2`、`deliverReviewRoundSpeechV2`、`formatReviewRoundSpeechPromptV2`、`extractReviewSendTextV2`、`rememberReviewBlockedSpeechV2`、`isReviewSpeechToolNameV2`、`snapshotReviewFieldsV2` / `restoreReviewFieldsV2`、`scheduleReviewRoundRetryV2`；路由 `POST /api/socialV2/review/start`（admin-only）。`flushMemoryHoldV2`、`sendWakePromptV2('memory-idle')` 接到整理轮；`sendToQQ` / `sendBurstToQQ` / `sendMessagesV2` 加整理轮拦截，真正想说的文字由 `pumpMux` 的 `tool/call` 调 `rememberReviewBlockedSpeechV2` 收集（不再要求 `reviewRoundStartedAt > 0`，排队中的发起轮调用也收；`turn/start` 只在没有活动整理轮时清空）；`turn/end` 与 `completeReviewWriteV2` 负责送回和结束。`reviewRoundAt` 之后不再自动转发到 QQ。
  - `adminOnlyV2Paths` 增 `/api/socialV2/review/start`。
- `plugins/coreecho-plus/host/review.js`：注册 `review_start` 工具（只带空 schema），用 `callBridge('/api/socialV2/review/start', {method:'POST', body:{sessionId}})`；`registerReview` 支持测试注入 `startRound`。
- `plugins/coreecho/qq-tool-restrict.mjs`：白名单加入 `review_start`。
- 测试与工具：`scripts/test-review-round.mjs`（8 项，含排队发起轮里 QQ 发送被拦后 `rememberReviewBlockedSpeechV2` 的捕获/去重/TTL 清理）；`scripts/audit-bridge-harness.mjs` 暴露新函数/状态；`scripts/test-audit.mjs` 登记新脚本；`scripts/test-session-rollover.mjs` 静态断言跟进 admin-only 路径写法。

## 验证

- 定向测试：`node --test scripts/test-review-round.mjs` → **8/8 pass**（12-21 15:15）；review 相关（anchor / store / schema / inject / line / toolbox / qq-tool-restrict）全过；`test-core-wiring` / `test-core-rev-sync` / `test-closure-wiring` / `test-memory-route-wiring` 通过；`npm run test:regressions` → **19 PASS**。
- 全量：`node scripts/test-audit.mjs` 曾因 `test-session-rollover` 的字符串断言误报（新 admin-only 路径），已修；修复后单跑 `test-session-rollover` → **174 项通过**；12-21 15:15 复跑 `node scripts/test-audit.mjs` → **216/216 scripts passed，exit 0**；`node scripts/test-core-rev-sync.mjs` 过（rev `20261221-v46`）。
- 失败路径：没有当前会话 -> `REVIEW_START_FAILED`；正在整理 -> `review-busy`；整理轮内 QQ 发送 -> `REVIEW_ROUND_BLOCKED` 且文字进 current session；换会话后旧轮 -> 不向旧会话补送；`memory-idle` 排不进 -> 由 `reviewRoundRetryTimer` 补；`review_start` 重复排队只回队列状态，不双发。

## 实机补记

- **12-21 00:33 重启桥接**：`POST http://127.0.0.1:3100/api/restart` 返回 200；`state/bridge.lock` = `57828`，进程 12-21 00:33:15 启动，日志 00:33:19「桥接已启动」，rev `20261220-v46`，无启动报错。`state/social-v2.json` 中旧会话缺省 `reviewRound*` 字段仍按 0/空兼容。
- **路由守卫实测**：不带令牌 POST `/api/socialV2/review/start` → 401；带控制台令牌传不存在的 sessionId → 409 `{ok:false,error:"没有正在使用的 DSH 会话，整理轮未启动",code:"REVIEW_START_FAILED",reason:"no-session"}`，未误写整理轮状态。
- **12-21 00:48 宿主重载后的实机核对**：`plugin.log` 00:48:23 记 `[review] 已注册 review_write / review_open / review_start`；因 DSH 端口 60701→61006，桥接自动重启，00:48:30 拉起 pid **75368**（`state/bridge.lock`），00:48:33 `DSH 已就绪（模式: reserved2）`。`POST /api/socialV2/review/start` 用当前 private 会话 `session-8ba024a4-fc12-41a0-b44c-f8223831ff55` 实测返回 **409 `REVIEW_START_FAILED / reason:"no-messages"`**（该会话 `reviewCursorAt` 之后 `recentMessages=0`、`reviewDialogue=0`，未误启动）；`state/social-v2.json` 中该会话 `reviewRound*` 仍为 0。同期 `memory-card.json` 里 `review-anchor` 记录 **25 条**，与 `review-pages.json` 的 **25 页**一致（v45 旧页同步已补上）。**仍待真实样本**：下一段有对话后的静默自动整理或她手动 `review_start`，核对 `[review-round] … 整理轮开始`、QQ 无整理轮消息与自动转发、`REVIEW_ROUND_BLOCKED` 拦下的话以「【整理轮里你还想说话】」回到当前 DSH 会话。
- **12-21 上午 5 轮真实自动整理样本已见**：`state/bridge.log` 记 08:17:31 群 `group:674362502`（08:17:43 结束）、08:40:52 / 09:09:21 / 10:11:22 私聊 `private:2021116102`（08:40:56 / 09:09:30 / 10:11:43 结束），全部 `memory-idle`，各自记 `[review-round] … 整理轮开始`、`整理轮已排队（…session=…）`、`整理轮结束（memory-idle），已静默收尾`，并在轮末记 `整理轮的还想说话已作为文字送回当前 DSH 会话（session=…）`。对应 `state/qq-activity.log` 只有「AI 内部输出（不自动转发）」：08:17:46「（没事，那句不用发出去。）」、08:41:02「那就不说，搁着。」、09:09:33「这句本来就是写给自己的，不用往外发。」、10:11:52「这句放这儿就成，不用发出去。」；没有整理轮 QQ 消息。写/不写分岔也走到：08:17 群写锚点「八点零七，账没人接」（`sourceText` 60 字）、09:09 私聊写锚点「九度的风，和昨天的碗」（`sourceText` 369 字）；08:40 私聊没写（原文 1 条进 `memory-inbox`）、10:11 私聊没写（原文 7 条进 inbox）。`memory-card.json` 现 **27 条 `review-anchor`**，与 `review-pages.json` **27 页**一致。
- **12-21 14:42 手动 `review_start` 真实样本已见（self）**：`state/tool-calls.jsonl` 06:42:32.209Z `review_start` call → 06:42:32.292Z result `ok:true`（本地 14:42:32，`private:2021116102`，session `session-c8806151-d4de-4b72-83e9-a5212e5017e9`）。`state/bridge.log`：14:42:32 `[review-round] … 整理轮已排队（self，session=…）`；14:42:56 `发起整理轮的回合结束，整理轮仍在排队；不转发 QQ`；14:42:56 `整理轮开始（self）`；14:43:08 `整理轮结束（self），已静默收尾`；14:43:08 `整理轮的还想说话已作为文字送回当前 DSH 会话（session=…）`。轮内她调 `review_write` 两次且均 `ok:true`：14:42:39「放我自己整理了」（`[memory-hold] … 原文参考（161 字）已附在印象「放我自己整理了」下面`，`review-write` 分岔、原文 5 条不进感时）、14:43:02「就交给你了」；`review-pages.json` 新增两页，`memory-card.json` 现 **32 条 `review-anchor`** 对 `review-pages.json` **32 页**。`state/qq-activity.log` 14:42–14:43 无整理轮 QQ 消息（14:43:29 的「工具统一发送 2/2」是轮结束后 14:43:26 的 `qq_send_message`）。
- **仍未观察到 `REVIEW_ROUND_BLOCKED` 的真实 QQ 工具拦截**：14:42:32–14:43:08 的 `tool-calls.jsonl` 只有 `review_start` + 两次 `review_write`，没有 `qq_send_message`/`qq_reply` 等发送工具调用；bridge 日志无此码；14:43:08 送回的是轮末最后一句，不是被拒工具文本。14:44:20 她回答土豆「按预期，那句被拦下后整理轮一结束就送回来了，我照常发出来了」，但工具记录不支持「轮内 QQ 发送被拦」；该路径仍待真实调用。`review_open` 仍可开页、真实衰减/掉层待样本。
- **12-21 14:58 真实 `REVIEW_ROUND_BLOCKED` 样本——拦截本身对了，但被拦的话丢了**：`state/tool-calls.jsonl` 06:57:53.775Z 普通 `qq_send_message`「行，那我真试一次，看拦下来之后是不是原样送回来。」成功（在 `review_start` 之前）；06:57:59.735Z `review_start` 成功、bridge `14:57:59 整理轮已排队（self，session=session-c8806151-d4de-4b72-83e9-a5212e5017e9）`；06:58:04.105Z 她再调 `qq_send_message`「试一下，这句是在整理轮里发的。」→ result `ok:false`「发送已取消：整理轮对 QQ 不可见」（06:58:04.170Z），QQ 确实没收到；bridge 14:58:04「QQ 发送失败 (private:2021116102): 发送已取消：整理轮对 QQ 不可见」。轮内 14:58:11 `review_write` 写了锚点「真被拦了一次」（原文 63 字）；14:58:20 发起轮回合结束/整理轮开始；14:58:28 整理轮结束并记「还想说话已作为文字送回当前 DSH 会话」。但那次送回/DSH 下一回合里只有她轮末说的「试完了。真被拦了…轮结束后送回来的，是整理轮里我自己说的话，不是被拦的那条 QQ 消息——那条没回来。」——**被拦那句没有出现在 `reviewRoundBlockedSpeech`/回送提示里**。她随后把「被拦的那条没回来」写成了锚点，说明用户观察到的「被拦下了但没送回来」是实锤。
- **根因**：`pumpMux` 的 `tool/call` 分支只在 `Number(roundSt.reviewRoundStartedAt) > 0` 时才把发送工具参数收进 `reviewRoundBlockedSpeech`；而 `review_start` 是 `mode:'queue'` 排进**当前正在跑的发起轮**（`reviewRoundAt>0`、`reviewRoundStartedAt=0`），14:58:04 的 QQ 发送确实被 `isReviewRoundActiveV2` 拒了，但捕获门槛没到，文字没录；同时 `turn/start` 无条件 `reviewRoundBlockedSpeech.delete(sessionId)`，把此前/轮内已录的也清掉。
- **修法**：`src/bridge.js` 新增 `rememberReviewBlockedSpeechV2(key, sessionId, toolName, rawArgs)`：mode `reserved2` + 有 key + `isReviewRoundActiveV2` + 工具是 QQ 发送/语音 + 能提取出文字时才追加（去重、8000 字）；`pumpMux` 的 `tool/call` 对发送/语音调用直接调用它（不等 `reviewRoundStartedAt`）；`turn/start` 只在没有活动整理轮时清空，不再动进行中/排队中的记录；`turn/end` 的删除移进「真正整理轮结束」分支和普通结束清理，发起轮的排队回合结束不删；`startReviewRoundV2` 在成功排队后清掉上一轮残留。`scripts/audit-bridge-harness.mjs` 暴露 `rememberReviewBlockedSpeechV2`。`scripts/test-review-round.mjs` 扩到 8 项：新增排队窗口捕获（新轮开始不清旧记录、`reviewRoundStartedAt` 尚未置位也收、语音追加、非发送工具不收、跨 realm 数组转普通数组）；源码断言补排队窗口、只用 helper、不 `startedAt>0` 门槛、`turn/start` 条件清理、真正轮末尾清理、发起轮末尾保留。
- **修复后验证与重启**：`node --test scripts/test-review-round.mjs` → **8/8**；`npm run test:audit` → **216/216 scripts passed**；`npm run test:regressions` → **19 PASS**；rev bump `20261220-v46` → **`20261221-v46`**（122 文件 420 处 + `CORE_REV` + 指纹 40 文件），`test-core-rev-sync` 过。15:27:45 控制台重启桥接（旧 pid 75368）；15:28:47 宿主拉起新 pid **72552**，15:28:52 桥接已启动、15:28:53 DSH 已就绪；DSH 宿主进程未重载（memory 插件仍跑旧 rev，但本次修复在桥接侧，重启桥接即生效）。
- **12-21 15:57 线上复核通过（self 主动整理轮）**：`state/tool-calls.jsonl` 15:57:29.086 `review_start`（`{}`，source self）→ result `ok:true`，session `session-70c80d55-81cd-47a4-8bcc-e637bd229af5`；15:57:32.669 `qq_send_message` 发「整理轮测试，看会不会被拦」→ result `ok:false`，错误「Error: 发送失败：QQ 发送失败 1/1 条：发送已取消：整理轮对 QQ 不可见」；15:57:39 `review_write` 写锚点「整理轮里发 QQ 被拦」成功。`state/bridge.log`：15:57:29 整理轮已排队（self），15:57:32 `QQ 发送失败 (private:2021116102): 发送已取消：整理轮对 QQ 不可见`，15:57:48 发起轮结束不转发 QQ 并开始整理轮，15:57:53 整理轮结束并记「还想说话已作为文字送回当前 DSH 会话」。解压 DSH 会话 `session-70c80d55-…/session.v4.jsonl.zstd` 见 seq65 `agent/inbox/spliced` / seq69 `user/message` 的注入文本：`【整理轮里你还想说话】\n刚才那一轮整理对 QQ 完全不可见，你想说的这些话没有发出去。现在整理已经结束，把它们放回当前对话里：\n整理轮测试，看会不会被拦\n这轮已经写过了，就是「整理轮里发 QQ 被拦」那篇。别的没什么要留的，就这样。\n如果这些话你还想说，就照平时的方式说；不想说也可以放下。`——被拦 QQ 文本与轮末最后一句原样合并送回，一字未改；15:57:57 轮结束后 `qq_send_message` 正常向土豆报告结果（QQ 确认收到）。
- **12-21 16:58 `review_open` 真实打开、原文复述、翻页与错误提示通过**：正常聊天里挑带原文的锚点《整理轮里发 QQ 被拦》（`sourceText` 约 800 字），她按「打开《整理轮里发 QQ 被拦》」调用 `review_open`。返回正文与 `【原文参考】` 一起进入当前会话；她复述了原文里特有的一句「你引的那句『宝宝再看看』我这边只看到字」，说明内容确实被看见，不只是页面数据存在。翻页实测 `limit:200` 返回 `nextOffset:200`，第二段从 `-21 15:48` 接上、没断字，`totalChars:919`。不存在的标题报错「没有这一篇记忆锚点（按标题里的一两个字再试，或先 review_write）」；重名用「我」测，列出 8 篇让她挑，挑一篇也能打开。
- **提交**：v46 代码与文档提交 `b7467a2`（134 文件，+1120/−460），rev `20261220-v46`；12-21 修复提交 `7979bcb`（`fix: 保留整理轮排队期间被拦下的发言`，rev `20261221-v46`），已推 `origin/main`。

## 遗留 / 后续

- 12-21 14:58 已真触发 `REVIEW_ROUND_BLOCKED`，但被拦那句因 `reviewRoundStartedAt` 门槛和 `turn/start` 无条件清理而丢失；15:25 修复并重启桥接后，**15:57 线上 self 整理轮复核通过**：QQ 发送被拒且 QQ 没收到，被拦原句与轮末最后一句一起原样回到当前 DSH 会话，QQ 侧保持沉默。
- `review_open` 已于 12-21 16:58 实机通过（带原文锚点打开、原文引用复述、`limit:200` 翻页、重名列出 8 篇、不存在标题错误提示）；只剩真实衰减/掉层待样本。
