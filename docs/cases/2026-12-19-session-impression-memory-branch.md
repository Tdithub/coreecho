# 2026-12-19 会话印象：静默 10 分钟后由她决定写不写，写了原文不进感时

## 现象

- 用户看到两件不顺的事：
  1. 会话结束时提示的名称还是「会话整理 / 整理稿」，但她说「说是一段整理稿，用印象更为贴切一些……会话整理改为会话印象吧，记忆由她自己筛选」；
  2. 旧流程（v41）是静默 10 分钟到点就把整段原文先写进 `memory-inbox.jsonl`，同时叫醒她写整理稿——写不写，原文都已经作为普通记忆进去了，等于机器替她先筛了一遍。
- 用户定的新规则（原话）：「对话先留在静默缓冲里，不提前进感时。静默 10 分钟后叫醒她，由她决定要不要写。写了：这段对话成为锚点或整理稿，走高密度、高权重那套；这段原文不再作为普通记忆再进一遍。没写：这段原文才进感时层，作为普通记忆，初始权重低，按原来的规则往下掉。按你意思」。
- 复现：一段对话静默满 10 分钟 → 旧版立即 `入 inbox N 条，整理提示=已挂`，不管她之后写不写，`memory-inbox` 里都已有这 N 条。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows，DSH NEXT（桌面宿主） |
| CoreEcho 版本 | package 1.3.0；rev `20261219-v43`（提交 `9608a05`） |
| 安装方式 | 本机 git 仓库，main 直推 |
| 其它相关版本 | 桥接控制台 `127.0.0.1:3100`，rev v43 启动于 17:51:10（pid `68452`） |

## 根因

- 代码位置：
  - `src/bridge.js:9843` `scheduleMemoryHoldTimerV2` → `:9935` `flushMemoryHoldV2`
  - `core/review-anchor.js:582` `sessionCloseReviewCue`、`:947` 锚点抬头
  - `plugins/coreecho-plus/host/review.js` / `memory-find.js` 工具说明与文案
  - `src/bridge.js:15972` `recordMemoryInboxEvent`（旧版消息一到就 `appendMemoryInboxEvent` 写 inbox）
- 问题链条：旧 v41 把「静默缓冲」只当成写入延迟——10 分钟到点先 `writeOrdinaryMemoryV2` 把原文推进 `memory-inbox` 并 `callPluginMemoryAction('maintain')`，写完才挂提示、叫醒。因此「她写不写」只影响她有没有多留一篇整理稿，原文已经进了感时；而「会话整理/整理稿」的命名也把一段理解说成了任务。
- 为什么之前没发现：v41 只按「先缓 10 分钟再进感时」验收，没有把「她选择写」和「不写」当成两条互斥的去路；文案检查也只覆盖提示行，没有检查工具说明和锚点抬头是否同名。

## 完整逻辑（给用户看的那一遍）

- **链路**：QQ 消息进桥接 → `recordMemoryInboxEvent` / `recordSelfMemoryEvent` / 拍一拍 / 语音 都先进会话状态 `pendingMemory`（上限 2000 条），不再直接写 `memory-inbox.jsonl`；同时 `noteMemoryActivityV2` 重置静默计时（`socialV2.memoryHoldMs`，缺省 10 分钟）。静默到点 `flushMemoryHoldV2` 取整段 `pending`，挂 `reviewCue`（整段对话按时间排好）并 `scheduleWakeV2(key,'memory-idle')`；**此时原文仍只在 `memoryChoiceRaw`，没进 inbox**。
- **写 / 不写两条路**：
  - 她被叫醒后若调用 `review_write`（工具结果 `tool/result` 成功，且 `key` 属于当前 reserved2 会话），`resolveMemoryChoiceV2({written:true})` 立刻落定：清掉分岔、**丢弃 `memoryChoiceRaw`**——这段原文不再走普通记忆；留下的只有她写的那篇会话印象（进入锚点/印象页，走高密度高权重那套）。
  - 如果这一轮结束前没写印象，`maybeResolveMemoryChoiceAtTurnEndV2` 在回合结束（agent loop 完成）调用 `resolveMemoryChoiceV2({written:false})`，**这时才**把 `memoryChoiceRaw` 写进 `memory-inbox.jsonl` 并立刻 `callPluginMemoryAction('maintain')` 进感时层；不额外改权重，按原规则初始低权重、自然往下掉。
  - 分岔期间（已经挂提示、还没落定）新来的消息：`queueMemoryInboxEventV2` 只追加到 `pendingMemory`、重置计时，不碰 `memoryChoiceRaw`，等这次分岔落定后下一段重新计时；不丢消息，也不把新旧两段混进同一个印象。
- **机制**：同一段对话总共只有一次进普通记忆的机会。原先「先写 inbox 再提醒」的顺序改成「先问再写」；`memoryChoiceRaw` 是原文的暂存快照，`review_write` 是唯一让它作废的动作，回合结束是唯一让它转正的出口。`already-reviewed`（这段之后已经写过印象）的段不挂提示、也不再进普通记忆；其它没挂出提示的段（例如只有拍一拍/没说成话）照旧把原文写 inbox 走普通记忆。
- **爆炸半径**：单进程桥接 + 会话状态文件 `social-v2.json`；新字段只在用户自己的 QQ 私聊/群会话状态里，不动 `memory-card`、`memory-inbox` 既有记录，不改权重算法、不加密钥/不花钱。老 v41 已入 inbox 的历史消息不会回滚。最坏情况是状态写失败按原有重试/回填处理，不丢消息。
- **取舍**：备选 A 是「她写完后从 `memory-inbox`/`memory-card` 删原文」——要跨层回滚记忆，风险大且可能删掉别人的关联记录；备选 B 是「加一个独立的 pending store」——多一套文件读写和崩溃恢复。选「原文先留在会话状态 `memoryChoiceRaw`，写印象即丢弃、不写才写 inbox」，只改时序，不碰下游数据结构。
- **生效与重启**：核心/桥接/插件改动已提交；桥接已重启（17:51:10 启动，pid `68452`）。`plugins/coreecho-plus/host` 的工具说明在 DSH 宿主启动时注册，**下一次 DSH 宿主重启后**她看到的工具说明才换成「会话印象」；本次桥接重启已让提示词抬头 `【我写下的印象】` 和新的「写/不写」口径生效（见验证）。

## 修法

- `src/bridge.js`：
  - `rememberReviewDialogueV2`（`:591`）持续记入站/拍一拍/自己的话（受 4000 条上限），作为静默段的全量原文，不依赖 `recentMessages` 的 100 条窗口；
  - `armReviewCueV2`（`:616`）从 `reviewDialogue` + `recentMessages` 合并后由 `formatReviewTranscript` 按时间排序，生成 `reviewCueLine/Transcript`；
  - `flushMemoryHoldV2`（`:9935`）不再先写 inbox；改为在挂出提示时把 `pending` 存进 `memoryChoiceRaw` 并设置 `memoryChoiceAt`；`already-reviewed` 的段丢弃原文，其它没挂出提示的段才直接走普通记忆；
  - 新增 `writeOrdinaryMemoryV2` / `resolveMemoryChoiceV2` / `maybeResolveMemoryChoiceAtTurnEndV2` / `isMemoryChoicePendingV2` / `isReviewCuePendingV2`；
  - 消息源：`recordMemoryInboxEvent` 与 `recordSelfMemoryEvent` 都改为 `queueMemoryInboxEventV2`；`history` 补读不进 pending；`memory-idle` 优先级 21 加入定时唤醒；
  - `reviewCuePromptLine`（`:688`）不再有过期时间；收尾只记 `closure`，静默到点才挂提示；提示注入后记 `reviewCueShownAt`，`debug` 不消费提示；
  - 分岔在 `tool/result` 处理里识别 `review_write` 成功（`isReviewWriteToolName` 兼容 MCP 前缀），并在 agent loop 回合结束时兜底落定。
- `core/review-anchor.js`：`PAGES_HEAD` 改 `【我写下的印象】`；`reviewAnchorLines` 的抬头提示保持既有 `想细看哪篇…`；`sessionCloseReviewCue` 提示语改为「写进 review_write 就是你的会话印象；不写，它会作为普通记忆慢慢淡下去」。
- 文案/工具说明：`plugins/coreecho-plus/host/review.js`、`memory-find.js`、`src/agent-toolbox.js`、`src/bridge/review-store.js` 统一「会话印象/印象」；`src/bridge/stage-pending.js` 退后提示改「印象在退后 / 已经退后了」。
- 回滚：`git revert 9608a05` 后再重启桥接；状态文件里旧字段可被 v42 忽略（v42 没有分岔逻辑时会按旧方式处理 `reviewCue`，但 `memoryChoiceRaw` 不读取，如需回滚后也丢掉未落定原文，先手工清理 `social-v2.json` 中这些字段）。

## 验证

- 自动化：
  - `node scripts/test-audit.mjs` → **215/215 scripts passed，exit 0**（17:50:22 最后一次运行）
  - `test-closure-wiring`：13 组全 PASS，含「静默满 10 分钟挂会话印象提示：原文先冻结、下一次唤醒带整段对话；不写→回合结束才进普通记忆」「写了会话印象：分岔按写落定→原文不再作为普通记忆进感时」「分岔期间新消息不丢」「连轴转短会话也每次提示」「实时缓冲与 recentMessages 兜底合并不串行」「130 条长会话不丢开头」
  - `test-memory-cues` 7/7；`test-memory-card-wiring` OK；`test-core-rev-sync` 过；`test-review-inject` 7/7；`test-anchor-retire` 15 通过；`golden-wake` 6 场景逐字一致；`test-notes` / `test-notes-qq` 过
- 失败路径/分支：
  - 分岔期间新消息只进 `pendingMemory`、不丢、不混段；
  - 写了印象时 `memoryChoiceRaw` 不写 inbox；回合结束没写时才写 inbox 且 `maintain` 立即入感时；
  - 写失败/落定异常有 `[memory-hold] … 会话印象分岔 … 异常` 日志；若 `appendMemoryInboxEvent` 失败则回填 `pendingMemory` 按 1–60 秒重试。
- 手工/集成：
  - rev 已升级 `20261219-v43`（`node scripts/bump-rev.mjs 20261219-v43`，122 文件 418 处；`test-core-rev-sync` 过）。
  - 桥接 17:51:04 `控制台：重启桥接`，17:51:10 `桥接已启动`，`state/bridge.lock` = `68452`。
  - `GET /api/debug/prompt?key=private:2021116102&full=1`（UTF-8 读取）返回 `full.length=18941`，包含 `【我写下的印象】\n（想细看哪篇，说「打开」+标题，我按标题就能开）`，不含 `【我整理过的】`；调用后 `reviewCueShownAt` 仍为 0（debug 不消费）。
  - 17:43:13 v42 挂下的 `private:2021116102` cue（`transcript=1498字`，旧的 74 字提示行）仍按旧状态保留，等下一次唤醒展示；v43 新增提示的完整文案由 `test-closure-wiring` / `test-memory-cues` 断言。
- 没验证到的部分：
  - **v43 新分岔的真实 QQ 样本还没出现**：需要在 v43 启动后先有 QQ 消息活动，再有连续 10 分钟静默 → 日志 `[memory-hold] … 原文 N 条暂缓进感时，等她决定写不写` + `[reserved2] 唤醒（memory-idle）`；然后分别看她写印象（`原文不进感时`）或没写（`没写印象，进感时（原文 N 条…）`，`memory-inbox` 新增对应条数）。此前 17:43 的样本是 v42 产生的，不能算 v43 真机。
  - DSH 宿主未重启，因此 DSH 内置工具表里的 `review_write` / `review_open` 描述仍是旧的中文「会话整理」；桥接侧提示词和分岔逻辑已生效。

## 遗留 / 后续

- 等下一段真实静默，按上面「没验证到的部分」核对并补「实机补记」。
- 下次重启 DSH 宿主后确认工具描述换成「会话印象」。
- 后续若用户要继续贯穿「记忆由她自己筛选」，可考虑把 `reviewCue` 的展示/选择过程做成看板 #12 的长期指标，而非只写一次性 case。
- **18:02 用户纠正 / v44 补充**：写印象后原文不是「丢弃」，而是**留在印象页下面作参考**（`sourceText`，`review_open` 返回正文 + `【原文参考】` + 原文；仍不进 `memory-inbox` / 感时层、不进注入和权重）。本页第 34/37 行「丢弃 `memoryChoiceRaw`」描述的是 v43 当时的落定方式，已被 v44 取代；详见 `2026-12-19-impression-source-reference.md`。
