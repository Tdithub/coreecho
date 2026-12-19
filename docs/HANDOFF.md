# HANDOFF.md — 交接本（上一个会话做到哪、什么还没验证）

> **什么时候读**：每次开工，读完 `ROADMAP.md` 顶部后读这一页（AGENTS §0 第 2 步）。
> **什么时候写**：会话收尾时改「一眼看现在」和「上一次做到哪」两段（ROADMAP 第 17 行「一天一结」）。
> 这里只记**当前状态和没验证的事**；为什么这么改、踩了什么坑在 `PITFALLS.md` / `docs/cases/`，别在这里复述。
> **验收看板顺手同步（2026-12-18 用户定）**：任何改动/复核只要涉及 `docs/cases/2026-12-12-acceptance-board.md` 的项（或改变其状态/证据），收尾写文档时顺手补掉，不等下次快照。
> 时间一律本地时间（Asia/Shanghai）。快照过期就重核，别把「我记得」当事实。

---

## 0. 一眼看现在（快照：2026-12-19 13:20）

| 项 | 现状 |
| --- | --- |
| 仓库 | `C:\Users\Muxi\coreecho`，分支 `main`，HEAD = `402b6b4`（v42 排序修复；文档提交紧随其后，以 `git log -1` 为准）。两侧都直推 main，开工先 `git fetch && git rebase origin/main` |
| 运行态 | DSH 宿主（DSH NEXT.exe）10:18:38 重启；桥接 12-19 13:25:53 控制台重启、13:25:54 启动（`state/bridge.lock` = `42988`，控制台 `127.0.0.1:3100`，rev `20261219-v42`；此前 13:17:54 为 pid 66576） |
| 代码版本 | rev **`20261219-v42`**（v42 修复：`formatReviewTranscript` 合并 `st.reviewDialogue` 与 `recentMessages` 后按时间稳定排序；v41：记忆进感时前先缓在 `pendingMemory` 10 分钟，任何活动重置，静默满 10 分钟才写 inbox、立刻 maintain 进感时、挂整段对话提示并 `memory-idle` 唤醒；收尾不再立刻提示；不改权重算法。上批 v40 每次收尾整段对话、v39 作用域修复、v38 摘要/群名仍在） |
| 配置 | 认知块**已开**：unified `memoryCard.cognition` = `{enabled:true, shadow:false}`（12-12 起通电）；`cognition-shadow.jsonl` 停在 12-07 是切 fire 后不写 shadow，不是关。桥接读仓库根 `config.json`（`consoleToken` 在里面）；`~/.dsh/coreecho/config.json` 是 unified 那份。本周 `socialV2.memoryHoldMs` 未写，走默认 10 分钟 |
| 测试 | `node scripts/test-audit.mjs` → **215/215 exit 0**；`test-memory-cues` 7/7、`test-closure-wiring` 11/11、`test-review-anchor` 43/43、`test-memory-card-wiring` OK、`test-core-rev-sync` 过（v42） |
| 待发布 | `docs/RELEASE-QUEUE.md` 待发布区 8 节：**12-19 v42**（排序修复，patch，交接块已补）、**12-19 v41**（记忆静默缓冲 10 分钟再落 inbox + 唤醒整理，建议 minor，交接块已补、真机 13:05/13:13 全链已见）、**12-19 v40**（每次收尾提示 + 整段对话，minor，交接块已补）、**12-18 v39**（review-cue 作用域修复，patch）、**12-18 day-digest**（日记水满 + 当天消息 + 群名落盘）、**12-18 v38**（摘要句末收 + 群名落盘）、**12-15**（掉层攒批推）、**12-14**（sinkW 再校，纯笔记）。版本号只在发布会话定、发版前问用户 |
| 最该顺手看的一件事 | v41 全链已实机走通：13:05:31 群 `group:616202223` 静默 603s 入 inbox 27 条 + 挂整段提示，13:05:37 `memory-idle` 唤醒；13:13:18 私聊 `private:2021116102` 静默 603s 入 inbox 1 条 + 挂提示，13:13:22 `memory-idle` 唤醒；她 **13:13:38 写了整理稿《一点零三分那两声，没等到回音》**（`review-pages.json` 第 5 篇、182 字）。同时发现 v41 真机 `reviewCueTranscript` 两个来源拼接未排序（先 13:03 后 12-18 13:09），已由 v42 修掉并 13:17:54 重启 pid 66576（13:25:53 文档收尾后再次重启，当前 pid 42988，同一 v42 代码）；下一条真实 cue 核对排序即可。详见 §2.1 与 case「实机补记」。 |

---

## 1. 上一次交接（2026-12-19 13:20）做到哪

- **12-19 13:17 v42 排序修复 + v41 真机验证（已提交 `402b6b4`；文档同行）**：13:15 查 v41 真实 `reviewCueTranscript` 发现群 121 行以 `12:35–12:39` 开头、末尾接 `08:53 / 09:03 / 12:39`；私聊 103 行以 `12-19 13:03` 开头、紧接着掉回 `12-18 13:09 / 13:10 / 13:11`——`armReviewCueV2` 把 `st.reviewDialogue` 与 `recentMessages` 合并去重后直接拼，没按时间排。修法：`core/review-anchor.js` 的 `formatReviewTranscript` 收集 `{time,line}` 后按 `time` 升序稳定排序再拼行；测试补 `test-review-anchor` 乱序用例与 `test-closure-wiring`「缓冲 + 兜底合并不按拼接顺序」用例；rev `20261219-v42`。`test-review-anchor` 43/43、`test-closure-wiring` 11/11、`test-memory-cues` 7/7、`test-audit` 215/215 exit 0。桥接 13:17:12 控制台重启、13:17:54 拉起 pid 66576。v41 真机全链（待补的 ①–③ 都见了）：13:05:31 群静默 603s 入 inbox 27 条 + 提示（transcript=5256字）→ 13:05:37 `memory-idle` 唤醒；13:13:18 私聊静默 603s 入 inbox 1 条 + 提示（transcript=3523字）→ 13:13:22 `memory-idle` 唤醒；她 13:13:38 写《一点零三分那两声，没等到回音》（`rv-202612191313-jobl`，182 字，`memberIds:[]`）。13:13:27 `[prompt] total=20836/20000` 为既有预算告警、13:13:42 私聊换会话。详见 case。
- **12-19 12:45 v41 改动（用户 11:56 改口径，已提交 `4d4524b` + 文档）**：用户要求「记忆进感时前先在另一个地方存着，超过 10 分钟没有新消息再唤醒整理，然后进感时；不整理天然权重低、很快掉层；整理的高密度高权重」。旧实现是消息一到立刻写 `memory-inbox.jsonl`、插件 60 秒维护进 `memory-card` 感时层，v40 收尾又立刻挂整段对话整理提示。修法：`src/bridge.js` 新增 `pendingMemory` 静默缓冲（`socialV2.memoryHoldMs`，缺省 10 分钟，活动重置）、`flushMemoryHoldV2`（到期才写 inbox、失败保留重试、清空、`armReviewCueV2` 挂两次 flush 间整段对话并 `scheduleWakeV2(key,'memory-idle')`）、收尾不再立刻挂提示、`memory-idle` 接进唤醒优先级/定时器、`clearSocialV2Timers` 保留静默定时器、加载后按落盘 pending 重挂表。不加新权重规则：原记忆走原低权重衰减，整理稿走原高分路。测试：`test-memory-cues` 7/7、`test-closure-wiring` 10/10、`test-memory-card-wiring` OK、`test-audit` 215/215 exit 0、`test-core-rev-sync` 过（rev `20261219-v41`）。case `docs/cases/2026-12-19-memory-hold-before-staging.md`；看板 #12 / 一句话 / §六 12:50 补记已同步。桥接 12:36:08 控制台重启，12:37:53 拉起新 pid 60568；真机全链见上条。
- **12-19 10:45 v40 改动（用户改口径，已提交 `e2eb491` + 文档）**：用户 12-19 10:05 看到提示后问「六小时出现一次是怎么回事？应该是每一次会话结束后都会提示吧？还有今天可以留的也很奇怪，每一次会话整理应该是全部的对话吧，只挑几个会不会失去原意？」。之前三处与新要求相反：core 30 分钟冷却 + 每日 6 次、桥接 6 小时过期、桥接「今天还可以留的」只摆 `reviewStoreSingleton.candidates` 挑的 3~5 条候选记忆。修法：`core/review-anchor.js` 去掉冷却/日上限，新增 `formatReviewTranscript`（上一回收尾→本回收尾全段，两人都带）；`src/bridge.js` 新增 `rememberReviewDialogueV2` 与 `st.reviewDialogue`（入站/拍一拍/文字/语音，`history` 不进，不受 `recentMessages` 100 条截断，安全上限 4000 条），收尾存 `reviewCueLine/Transcript`，下一次唤醒摆一次并删候选清单接线；`reviewCuePromptLine` 去掉 6 小时 ttl。测试：`test-closure-wiring` 10/10（+每次收尾/130 条长会话两条）、`test-memory-cues` 7/7、`test-review-anchor` 42/42、`test-review-inject` 7/7、`test-review-store` 17/17、`test-audit` 215/215 exit 0、`test-core-rev-sync` 过（rev `20261219-v40`）。case `docs/cases/2026-12-19-review-cue-full-session.md`；看板 #12 与 §六 10:50 补记已同步。桥接 10:50:13 控制台重启，10:51:54 拉起新 pid 65916；10:52:20 真实收尾已提示、debug prompt 已见整段，详见 §2.1。
- **12-18 12:08 v39 修复（review-cue，已提交 `51606f8` + 文档）**：`[review-cue] 跳过：readReviewPagesForHooks is not defined` 根因是模块级 `armReviewCueV2`（`:596`）调了 `main()` 里的读页函数（旧 `:12449`），ReferenceError 被 catch 咽成「跳过」→ 收尾提醒 `st.reviewCueLine` 从 12-17 08:31 起从没挂上，看板 #12 不是等样本而是被 bug 挡住。修法：`readReviewPagesForHooks()` 挪到模块作用域（`readReviewPagesForDigest()` 之后，`:541`），删 `main()` 旧定义、原位留指向注释；`test-memory-cues` 补三条源码断言（armBody 必调它、全文件只 1 处定义、定义在 arm 之前且 `main()` 之外）。测试：`test-memory-cues` 7/7、`test-audit` 215/215 exit 0、`test-core-rev-sync` 过（`20261218-v39`）。桥接 12:05:20 `POST /api/restart` 退出旧进程 39312，12:07:07 宿主 `autoStartBridge` 拉起新 pid 58632，启动日志正常。case `docs/cases/2026-12-18-review-cue-reader-scope.md`，坑记 `docs/PITFALLS.md` #192。实机「下一次真实收尾不再报错」仍待验证；#12 的真实样本还要等她写。
- **12-18 11:45 复核补记（只读 + 文档）**：验收看板 #7 认人第一梯队改判通过（`state/wake-notes.jsonl` 私聊 `reason=private` 33 条、钩子全是「土豆说 / 我说」）；#8/#12/#14/#15/#3/#4 复核结论不变，证据写进 `docs/cases/2026-12-12-acceptance-board.md`「### 12-18 复核」。HANDOFF §2.2 与 `SESSION-HANDOFF-PROMPT.md` 里「#7 缺日常私聊样本」已一并改掉。未改代码、未重启。
- **12-18 11:50 第 11 张快照（12-18 11:20–11:48 窗）**：`[cognition]` 今天 8 条 `chars=138/179`（**认知块 12-12 起就开着**，HANDOFF/SESSION 之前写「仍关、等用户拍板」是误写，已改）；`[prompt] total=16433/20000 persona=28.6%`、`[rest]` 全 immediate、`[anchors] l19/c16 ch1093 om384`、`[stage] ready=0 head=1.52/1.6`、`skippedLowInfo=196`。**新发现 #12 真根因**：`[review-cue]` 每次收尾抛 `readReviewPagesForHooks is not defined`（`src/bridge.js:587` 模块级 `armReviewCueV2` 调了 main() 内的 :12449；12-17 08:31 起），→ #12 改判「被 bug 挡住」，收尾提醒从没挂上。另发现【昨天】行滞后一天（12-18 读到的 latest daily 是 12-16）。看板 §一 #12 行 / 一句话 / §六「第 11 张快照」已补。

- **v38 批次（已提交、已测、桥接已重启实机验证）**：
  1. 当天消息摘要按句末收（`core/day-digest.js` 新增 `clipBySentence`，私聊单条 20/44 → 24/48，放不下只列他的话走 48→12 四级退路，不再从词中间截断）——实机 `debug/prompt` 已验证「…我非把嘴拧一块说。」完整。
  2. 群名落盘跨重启（`social-v2.json` 会话状态新增 `groupName`；`rememberGroupName` 首次拿到/改名写盘；`groupNameForMemory` / `fishGuardGroupName` 读不到内存退回落盘名；`getSocialV2State` / `load` / `save` / `appendSocialV2Message` 四处带）——实机 `group:616202223` 群名 `GreyZelda` 已落盘、提示词抬头为 `· 群聊 GreyZelda（616202223）（6 条）：`。
  3. 新增 `warmGroupNames()` 启动预热：`bot.on('open')` 触发，给 `social-v2.json` 里 `groupName` 为空的白名单群补查群信息并落盘（用 `ensureGroupMeta` 自带负缓存）——11:17 实机补上 616202223。
  4. `scripts/bump-rev.mjs` 拒绝 `-` 开头参数（防 `--help` 再当 rev 写全仓）。
  5. 新增 case 文档 `docs/cases/2026-12-18-day-digest-sentence-and-group-name.md`（已补实机验证段）；新测试 `scripts/test-group-name-persist.mjs`（8 条）已登记 `test-audit.mjs`。
  - 注意：`/api/restart` 退出后靠宿主 `autoStartBridge` 2 分钟轮询自愈（约 1 分钟空窗），重启后查 `state/bridge.lock`。
- 用户「按这个」拍板的三件事已全部落地、测过、提交（`90616f3`，整树 150 files +1887/−862，含上一批 12-14/12-15 未提交的 stage 攒批、认知块去常驻提醒、日记叫醒为什么、PITFALLS #189/#190）：
  1. **日记不再 240 字硬切**：`core/self-memory.js` 新增 `fitDiaryDayText`（按段收；放不下整段丢 + `…`；首段超预算才按句末/逗号收）。
  2. **公共场景日记额度 420→520 + 水满**：`renderDiaryDigest` 两天装得下就整篇；装不下短的先拿满，剩余均分给长的；每天下限 20 字。
  3. **写日记前能看到当天消息**：`core/day-digest.js`（新；私聊 + 群聊摘要 + B 站流水，总 820 字，只在 `qq-owner`/`dsh` 且今天日记还没写时注入），接进 `plugins/coreecho-plus/host/notes.js`（`dayDigest:true` + `stateDir`）与两处接线（`register-optional-tools.js`、`src/bridge.js`）。
- 看板第 10 张（12-17 22:45 快照）复核写进 `docs/cases/2026-12-12-acceptance-board.md`「### 10:10 第 10 张复核」并提交 `59d73f3`：stage 75 行对得上（`staging=521 long=67 ready=0 head=1.53/1.6@0.3d`）；anchors 窗口内 7 条末值 `l19/c16 ch1093 om396`；`skippedLowInfo` 195→现 196；cognition/core/rest/prompt 四行因 `bridge.log` 轮转复核不了。
- 文档：`docs/cases/2026-12-18-diary-digest-fit.md`（含「交接块」，已修掉过时的「DSH 宿主还没重启」）；`docs/RELEASE-QUEUE.md` 12-18 / 12-15 补交接块；新建本文件；`docs/README.md` 工程纪律表加本文件一行。

---

## 2. 什么还没验证 / 接下来干什么（按优先级）

### 2.1 等下一段静默 10 分钟 flush / 第 11 张快照（谁先到谁看，不用专门跑）

- **v41 真机全链已走通（13:05 群、13:13 私聊）**：13:05:31 群 `group:616202223` `[memory-hold] 静默 603s：入 inbox 27 条，整理提示=已挂` + `[review-cue] 提示（session-closed，transcript=5256字）`，13:05:37 `[reserved2] 唤醒（memory-idle）`；13:13:18 私聊 `private:2021116102` `静默 603s：入 inbox 1 条，整理提示=已挂` + `提示（session-closed，transcript=3523字）`，13:13:22 `memory-idle` 唤醒，13:13:27 `[prompt] total=20836/20000`（既有预算告警），13:13:42 上下文 80333 / 累计 523546 token / 5 次唤醒、下一轮投递开始前换会话。她 **13:13:38 写了整理稿《一点零三分那两声，没等到回音》（`rv-202612191313-jobl`，182 字，`memberIds:[]`、`persons:["土豆"]`）**，`review-pages.json` 5 篇；#12 真实「收到整段后写稿」样本已见。
- **v41 真机暴露的排序 bug 已由 v42 修（13:17:54 重启 pid `66576`）**：13:15 查 `state/social-v2.json`：群 transcript 121 行以 `12:35–12:39` 开头、末尾接 `08:53 / 09:03 / 12:39`；私聊 103 行以 `12-19 13:03` 开头、紧接着掉回 `12-18 13:09 / 13:10 / 13:11`——两个来源直接拼接未排序。`core/review-anchor.js` 的 `formatReviewTranscript` 已改为收集 `{time,line}` 后稳定排序；`test-review-anchor` 43/43、`test-closure-wiring` 11/11、`test-memory-cues` 7/7、`test-audit` 215/215 exit 0；rev `20261219-v42`，提交 `402b6b4`。
- **v42 还差**：① 13:17:54 重启后的下一条真实 `[review-cue]` 的 transcrip 顺序核对（单测已覆盖排序）；② `pendingMemory` 2000 条上限、写失败重试、`memoryHoldMs:0` 实机、长会话 token 体积（单测覆盖）。详见 `docs/cases/2026-12-19-memory-hold-before-staging.md`「实机补记」。
- **v40 已做到的实机验证（12-19 10:52–10:55）**：10:50:13 控制台重启，10:51:54 宿主拉起新 pid `65916`（`state/bridge.lock`）；10:52:20 真实收尾 private:2021116102 日志 `[review-cue] private:2021116102 提示（session-closed，transcript=31字）`（不再有 `too-soon/daily-cap`）；`state/social-v2.json` 里 `reviewCueAt=1797648740993 / reviewCueShownAt=0 / reviewCueLine 74字 / reviewCueTranscript 31字`，transcript 为 `[12-19 09:41] 土豆：等下班了，现在这边没啥吃的了`（上一回 09:41:13 收尾后这一段只有这一句）；`/api/debug/prompt?key=private:2021116102&full=1` `full.length=16736`，含 `【这段聊完了】…` 与 `【刚才那段对话】…` 整段，调用后 `shownAt` 仍 0（debug 不消费）。
- **DSH 原生会话里的【今天的消息】**：宿主 10:18:38 已重启，但重启后还没有 DSH 回合跑过提示词。下一次 DSH 会话（或今晚 21:30 叫醒）看提示词里有没有 `【今天的消息 · 2026-12-18】`（`NOTES_SCENE_RULES.DSH.dayDigest` 已开）。实机 `debug/prompt` 走的是桥接自己拼的提示词，只能证明 QQ 侧。
- **今晚 22:40 写日记**：今天日记还没写时她应能看到【今天的消息】+ 两天整篇（600/520 水满）；写完该块不再注入（`writtenToday`）。看今晚写出来的日记是不是不再抄 12-17 的旧账。
- **第 11 张快照（12-18 22:45 拍）**：重点看 `[cognition] chars` 与 `reason` 分布（已开，今天 8 条 138/179）、`[prompt] total ≤20000 / persona ≤6000`（11:17 是 `16433/20000`、`28.6%`）、`[rest] verdict=immediate`、`[anchors] lines/content≤16/chars`、`[stage] ready` 走势、`skippedLowInfo`。
- **`bridge.log` 轮转丢行**：`state/bridge.log` 现在约 2 小时轮转一次、只留 `.1`（12-18 就轮了 04:45、06:53 两次），快照窗口里 cognition/core/rest/prompt 四行常被轮掉。下一张若还「复核不了」，观察工具要改：`[stage]`/`[anchors]` 本来就在 `plugin.log`，可让采样点改读那边，或加一个只追加的采样文件。这是观察问题，不是功能问题。
- **12-15 那种 851 字长文水满**：只有单测；真实提示词里目前只有 12-16+12-17 两天（均整篇）。
- **B 站流水**：`whale-log.jsonl` 最后一条 11-18，实机只有「B站：今天没有流水」；有数据时的显示只有单测。

### 2.2 验收看板（`docs/cases/2026-12-12-acceptance-board.md` §一，19 项）现状

- **有结论 10 项**：#1 认知块通电（已开，12-12 起；12-18 上午 `[cognition]` 8 条 `chars=138/179`）、#2 低信息闸（`skippedLowInfo` 在涨）、#5 预算、#6 收尾、#7 认人第一梯队（12-18 复核：`wake-notes.jsonl` 私聊 `reason=private` 33 条，钩子全是「土豆说 / 我说」，日常私聊原文已补齐）、#9/#10 提示词形态、#11 工具注册、#13 日记叫醒、#18 情绪五件表。
- **形态过、等实机**：#8 私密组（PC 修了「私密组在主人语境下永不出现」的 bug 后形态已对，等回复；12-18 复核注入流水 12-15 起私聊 `privateGroup=8` 195 条、群 0 条）。
- **只观察**：#3 `[stage] ready` 走势（一周后拍板 longMinW；12-18 最新 `ready=0 head=1.52/1.6`，staging 526 条里 W<0.8 已有 1 条待确认）、#4 密度 `[anchors]`（content 仍顶 16）。
- **等样本**：#14 working memory `pendingThoughts` 进注入（唯一一条 12-12 已过期，`pruned`）、#15 anchor-retire 退后/复活（1 篇始终 active）；**#12 会话整理**：v39 修作用域后实机已有提示；v40 每次收尾整段对话；v41 按 11:56 口径改为进感时前静默缓冲 10 分钟、静默到点才落 inbox 并唤醒整理；**13:05/13:13 v41 真机全链已见（群 603s 入 27 条、私聊 603s 入 1 条 → `memory-idle` 唤醒），她 13:13:38 写了整理稿《一点零三分那两声，没等到回音》**；同日发现 v41 transcript 两来源拼接未排序，v42（`402b6b4`）已修为按时间稳定排序、13:17:54 重启 pid 66576。现为「**v41 静默缓冲→入库→唤醒→她写稿全链实机已见；v42 排序修复已测，等下一条真实 cue 核对顺序**」，未提前判通过。
- **新增工作（不是验收）**：#16 agent-loop 侧认知注入、#17 `reviseReviewPage`（她能改整理稿）、#19 统一 `InjectionContext`。
- 12-18 复核细节与证据见 `docs/cases/2026-12-12-acceptance-board.md`「### 12-18 复核」。

### 2.3 小缺口 / 下一小步（不挡写日记）

- ~~群聊摘要群名只有 id~~ / ~~私聊摘要单条截断~~：**2026-12-18 已修**（v38：群名落盘 + 启动预热、`clipBySentence` 句末收），实机 `debug/prompt` 已验证（`GreyZelda（616202223）`、「…我非把嘴拧一块说。」完整）。
- `bridge.log` 轮转丢行导致快照四行复核不了：观察工具要改（§2.1 已列）。
- 12-15 待办里「`test-cognition-line` / `test-anchor-retire` / `test-memory-card-act` 改口后没重跑」——今天 audit 215/215 已覆盖，算已补。
- `release/install-manifest.json` 过期：发版时按 `docs/RELEASE.md` 重生成，不要手改。
- 12-14 sinkW 再校：等那 625 条再衰几天，看有没有跌破 0.8，再决定改不改 `sinkW`（现在 0.8 不动）。
- 12-15 那批的实机首触发（`full` 满 5 立刻推 / `held` 满 3 静满 2 小时）还没在真实数据上看到。
- 新增：`/api/restart` 退出后要等宿主 `autoStartBridge` 的 2 分钟轮询自愈（11:15:57 重启 → 11:17:05 拉起），空窗约 1 分钟；属现有设计，若嫌慢可把轮询调密（待用户定，未改）。

---

## 3. 怎么复核（命令，从仓库根跑）

```powershell
cd C:\Users\Muxi\coreecho
git status --short; git log --oneline -3; git fetch; git status -sb

# 测试（改完必跑；单跑某个）
node scripts/test-audit.mjs
node scripts/test-day-digest.mjs; node scripts/test-notes.mjs; node scripts/test-self-memory.mjs; node scripts/test-core-rev-sync.mjs

# 实机提示词（桥接控制台 127.0.0.1:3100；令牌在仓库根 config.json 的 consoleToken）
$tok = (Get-Content config.json -Raw -Encoding UTF8 | ConvertFrom-Json).consoleToken
$p = Invoke-WebRequest "http://127.0.0.1:3100/api/debug/prompt?key=private:2021116102&full=1&token=$tok" -UseBasicParsing | ConvertFrom-Json
$p.length; $p.full.Contains('【今天的消息')   # 群聊 key=group:616202223

# 运行态 / 日志
Get-Content state\bridge.lock                                        # 桥接 pid
Select-String -Path state\bridge.log -Pattern '\[prompt\]|\[cognition\]|\[rest\]' -Encoding UTF8 | Select-Object -Last 5
Select-String -Path "$env:USERPROFILE\.dsh\coreecho\plugin.log" -Pattern '\[stage\]|\[anchors\]' -Encoding UTF8 | Select-Object -Last 3
```

- 日志位置：桥接 `state/bridge.log`（+ `.1`，约 2 小时轮转）；插件/认知/锚点/掉层 `~/.dsh/coreecho/plugin.log`；QQ 活动 `state/qq-activity.log`。
- 改了 `core/` 或插件模块后要重启：DSH 宿主（`DSH NEXT.exe`）重启后桥接会随 `autoStartBridge` 拉起；只重启桥接用 `plugins/coreecho/lib/bridge.js` 的 `restart()`（PITFALLS #161：插件模块无热重载）。
- 改配置前先看 `loadConfig` 的 `config-passthrough` 白名单（新段必须逐段列进 `loadConfig` 才生效，见 `src/bridge.js` `loadConfig` 上方注释）。

---

## 4. 文档地图（想知道什么去哪看）

| 想知道 | 看 |
| --- | --- |
| 该不该动手、底线、路线 | `docs/ROADMAP.md` |
| 踩过的坑（含复现命令） | `docs/PITFALLS.md`（新坑先记这里；#189/#190 是 12-15/12-18 的） |
| 这批改了什么、建议版本、交接块 | `docs/RELEASE-QUEUE.md`（待发布区）+ `docs/cases/2026-12-18-diary-digest-fit.md` |
| 验收进度（19 项）与历次快照复核 | `docs/cases/2026-12-12-acceptance-board.md` |
| 两侧（PC 落地 / 手机 开发）怎么同步 | `docs/guides/TWO-SESSIONS-SYNC.md`、`docs/COORDINATION.md` §0.0 |
| 发布怎么做 | `docs/RELEASE.md` |
| 模块/子系统细节 | `docs/MODULE-*.md`、`docs/SUBSYSTEM-*.md`、`docs/ARCHITECTURE.md` |
