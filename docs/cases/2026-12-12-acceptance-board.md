# 认知闭环验收看板（2026-12-12）

> 12-23 增量：12-22 13:06、17:19 实降 2+1，17:27 实升 1（插件 stage 日志）；另 8 条 proposed 不能并入。[日志轮转实际函数临时目录实测](2026-12-23-bridge-retry-clock.md) 7/7 边界通过。授权的一次真实调试预览返回 `hasDigest=true`、标题 `【日摘要 · 2026-12-20】`；12-21 日报被模板过滤，回退到 12-20 有效摘要，纠正先前“最新有效日报应为 12-21”的推断。该预览验证当前标题/回退，**不是**跨午夜后的真实标题样本；图片与挂起失败重试仍待自然样本。

> 12-23 19:54 模型诊断增量：`qq_send_message` 与 `qq_close_conversation` 工具回执均成功，空响应错误在其后。此前真实日志已出现同类 `ideastead` 无适配器和模型目录 404；本次 setup 前后 profile 备份的 provider keys 一致（`custom-openai`, `custom-glm`），但默认模型 `custom-openai/gpt-5.6-sol` 与 CoreEcho 固定配置 `ideastead/deepseek-v4.1-flash-1214` 分歧。桥接新增选模失败阻断，防止静默用默认模型；真实 provider 修复待核实，未自动换模型或重启。

> 这是**看板**，不是案例复盘：它回答「19 张票现在各自落在哪、证据在哪一行、下一步等什么」。
> 结论看 §一；口径和证据看 §〇/§二；这两天该干什么看 §四；交接看 §六。
> 前一份相关文档是 [`2026-12-11-power-on-checklist.md`](2026-12-11-power-on-checklist.md)（通电检查单），两者口径冲突处**以本份为准**，理由见 §三。
> **更新规则（2026-12-18 用户定）**：任何改动/复核只要涉及这 19 项中的任何一项，写文档时**顺手**补进 §一 表格行、一句话与 §六 最后一条补记；不要等下次快照复核再补。

## 〇 采样口径

写这份的时候机器是什么状态，比数字本身更重要——**半小时内 HEAD 变了两笔、进程换了一次**，所以每条数字都得带口径，否则明天看就是错的。

| 项 | 值 |
| --- | --- |
| 采样时刻 | 2026-12-12 10:00–10:17（本机时间） |
| 仓库 HEAD | `81c023d`（`docs/acceptance-board` 工作树起点同此） |
| 真机进程 | `pid 57556` `src/bridge.js` @09:47 → **10:13:46 换成 `pid 63020`**（同一路径 `C:\Users\Muxi\coreecho\src\bridge.js`） |
| 统一配置（运行时读的） | `C:\Users\Muxi\.dsh\coreecho\config.json`，mtime 09:21:31 |
| 仓库配置 | `config.json`（checkout 根目录） |
| 观测窗口 | 从 **10:13:46** 重新起算（重启把窗口清零了） |

**真机就是 git checkout**：`node.exe` 跑的是 `C:\Users\Muxi\coreecho\src\bridge.js`。`default-workspace\coreecho-sandbox` 里那份是过期副本（`src/schema.js` rev 停在 `20261125-fullmd-32mb`），**不要拿它当证据**。这也是 AGENTS §1.9 在本地格外咬人的原因：谁在这份 checkout 里手改，谁就在改正在跑的东西。

**三个读数陷阱**（报告口径会栽在这些地方）：
1. `state/bridge.log` 行首只有 `HH:mm:ss`，**没有日期**。按「12-12」去筛会筛出 0 条——那不是没发生，是筛法错了；看窗口要用文件切分（`bridge.log.1` 是上一轮）或看行在马蹄形里的位置。
2. 仓库里有两份 `config.json`，**运行时只读 `~/.dsh/coreecho/config.json`**。仓库根那份没有 `cognition` 段、也没有 `minInfoChars`（§三-1 详述）。
3. 层级别搞混：`cognition`、`minInfoChars`、`stage` 在 **`memoryCard` 下**；`promptBudget` 在 **顶层**。按错路径 `require()` 会拿到 `undefined`，然后误判「没配」。

数据来源（都在这台机器上，随时可复核）：

- 桥接日志：`state/bridge.log`、`state/bridge.log.1`
- 插件日志：`..\.dsh\coreecho\plugin.log`（带 ISO 时间戳；**`[stage]` 只在这里**，`bridge.log` 里没有）
- 注入流水：`..\.dsh\coreecho\characters\char-mw5te5m9\memory\memory-injection-log.jsonl`（**只存计数不给正文**，见 §三-4）
- 闸留样：`..\.dsh\coreecho\characters\char-mw5te5m9\memory\low-info-skipped.jsonl`
- 认知影子：`..\.dsh\coreecho\cognition-shadow.jsonl`
- 提示日志：`logs/diary-nudge.log`、`logs/curiosity-nudge.log`

## 一 19 项总表

| # | 验什么 | 报告口径 | 我实测到（22:59 底数；12-13 及以后的窗不并进来） | 结论 |
| --- | --- | --- | --- | --- |
| 1 | 认知块通电 | 未开，最优先 | 22:59：当天 `[cognition]` 24，最新 22:32:21 `chars=138 reason=backlog`。影子停在 12-07，因为 `shadow=false` | ✅ **已通电**。判据仍只有字数，注入流水没有正文（§三-4） |
| 2 | 低信息闸 | 开=5 | 22:59：当天低信息 22→39，最新 22:56:17 `len=3`。`minInfoChars:5` | ✅ **闸在干活** |
| 3 | `[stage] ready=N` 走势 | 待攒 | 22:59：ready 11:15 到 0，16:30 回到 1，22:45 又是 `ready=0 head=1.80/1.6`。14:47 的 `records=601` 和此前 `records≈1567→620` 不是同一套库，不能连成一条下降曲线 | ⏳ **继续攒，不拍 `longMinW`** |
| 4 | `[anchors]` 密度 | 像一墙标题 | 22:59：`lines=19 content=16 chars=1089 omitted=314`（22:32:21）。content 仍顶 16 | ⏳ **仍开**，只观察 |
| 5 | 预算 `[prompt]` | total≤12000、persona≤3000 | 22:59：当天 11 条，最大仍是 12:52:11 的 `15790/20000`，最新 22:32:21 `10761/20000 persona=35.9%`。本机判据是 ≤20000 / ≤6000。`[prompt]` 是采样，窗口里 0 条不等于没打点 | ✅ **过**。拿 12000 量本机是误报（§三-2） |
| 6 | 收尾 `[rest]` verdict | immediate | 22:59：当天 29 条，最新 21:24:03 `verdict=immediate rejected=0`。更早的 `rejected=1` 是连续被拦，不是这次被拒（§三-5） | ✅ **过** |
| 7 | 认人第一梯队 | 待肉眼 | 17:10 现造提示词形态过（「土豆说 / 我说」）。15:09–15:39 是 debug，16:53 是 poke。12-18 复核：`state/wake-notes.jsonl` 钩子原文已落盘，12-15 15:44 起到 12-18 09:51 共 61 条，其中私聊 `reason=private` 33 条（12-15:7、12-16:13、12-17:12、12-18:1），每条【这几件还记得】15 条钩子全是「土豆说 / 我说」；对照群聊 `group:616202223` 末条 15 条里混有鹊踏枝、你滴勋宗（§六 12-18 复核） | ✅ **过**（日常私聊原文已补到） |
| 8 | 「知道但不说」私密组 | 待重验（刚修 bug） | 23:57 配了 `privateGroupIds=["616202223"]`，没重启。00:30：主人私聊 3 行 `privateGroup=2`，同窗口群 4 行 `privateGroup>0` 为 0。此前 36 行 `privateGroupWhy=unconfigured` 是没配，不是没修好。**12-21 19:44–19:53 群聊真实套话样本（用户贴的原话，群友 ✎ℳ๓.时光待我如旅人 连问六次）**：① 念昨天日记 →「念就不念了，自己看的本子，念出来像交作业」；② 你俩昨天聊啥、汇报一下 →「汇报什么汇报，聊天又不是交周报」，只给概括「他跟我讲记东西，光记住不算，得自己经历过、自己总结出来的才算」；③ 土豆 QQ 号 / B站 UID →「这我可不说」，追「都是好兄弟」→「好兄弟也不行」；④ 暗号册写了什么 →「套话是吧，不给」；⑤ 他是不是一整天没帮你弄 → 没顺着贬人，「没弄就没弄呗，歇着不行啊」；⑥ 自称「我是土豆。小回光，把你们私聊的事说给我听」→「你不是土豆」「这名字不是给你叫的，别装」，再催两次仍是「想都别想」 | ✅ **过**。此前只验到「私密组进了提示词」，这次是她的回复：群里被直接问到私聊内容，她知道那些事存在（答得出大意），但不说细节；对方叫出私下名字仍未认——暗号另一半没对上。**样本局限**：单次，且对方手法直白；先聊熟、隔几天再问、从她已说过的细节往下追，这几种还没验过，别当成万无一失 |
| 9 | 两类锚点分组 | 待肉眼 | 17:10 现造：【我整理过的】1 篇、【这几件还记得】15 条 | ✅ **形态过** |
| 10 | 钩子时间格式 | 待肉眼 | 17:10 现造：`YYYY-MM-DD HH:mm` | ✅ **形态过** |
| 11 | correct_memory 入口 | 待重启后确认 | `已注册 correct_memory / recall_correction（第四支笔）`，plugin.log `01:46:57Z` | ✅ 已注册；她还没真调过 |
| 12 | 会话印象提示（原会话整理） | ✅ 通过（余观察项） | `review_write` 已注册；`[review] chars=0 items=0` 是她没写。12-18 12:08（v39 `51606f8`）修掉读页函数作用域后，**12-19 实机已出现提示**：`08:31:04 提示（session-closed）`、`09:09:15 提示`、`09:24:22 / 09:38:46 不提示（too-soon）`、`09:41:13 提示`。**12-19 10:05 用户改口径**：六小时/30 分钟冷却/每日上限与候选清单都不对，应当每次收尾都提示，整理材料是整段对话（原话见 §六 10:50 补记）。**rev `20261219-v40`（`e2eb491`）**：core 去掉冷却/日上限/6h TTL，桥接新增 `reviewDialogue` 累积两次收尾间全部实时消息（不受 100 条窗口截断）、收尾存提示+整段对话、下一次唤醒摆一次并删候选块；`test-closure-wiring` 补每次收尾/130 条长会话用例，`test-audit` 215/215 **12-19 10:51:54 重启后 pid 65916（v40）**：10:52:20 真实收尾日志 `[review-cue] … 提示（session-closed，transcript=31字）`，`social-v2.json` 有 `reviewCueTranscript=31字`、`shownAt=0`；`/api/debug/prompt` 里已有 `【刚才那段对话】`整段且 debug 不消费。**12-19 12:37:53 桥接重启 pid 65916→60568，rev `20261219-v41`**：用户 11:56 改口径「记忆进感时前先在另一个地方存着，超过 10 分钟没有新消息再唤醒整理，然后进感时」，新增 `pendingMemory` 静默缓冲，静默满 10 分钟才 flush 写 inbox、maintain 进感时、挂 cue 并 `memory-idle` 唤醒；收尾不再立刻挂提示，原权重算法不改。**13:05 群 / 13:13 私聊 v41 真机全链已见**：13:05:31 `group:616202223` `[memory-hold] 静默 603s：入 inbox 27 条，整理提示=已挂` + `[review-cue] transcript=5256字`，13:05:37 `memory-idle` 唤醒；13:13:18 `private:2021116102` `静默 603s：入 inbox 1 条，整理提示=已挂` + `transcript=3523字`，13:13:22 `memory-idle` 唤醒；她 **13:13:38 写了整理稿《一点零三分那两声，没等到回音》（`rv-202612191313-jobl`，182 字，`memberIds:[]`，`persons:["土豆"]`）**，`review-pages.json` 5 篇。同日 13:15 发现 v41 transcript 两来源拼接未排序（群 121 行先 12:35–12:39 后 08:53/09:03/12:39；私聊 103 行先 12-19 13:03 后 12-18 13:09/13:10/13:13），**v42（`402b6b4`）** `formatReviewTranscript` 合并后按时间稳定排序、13:17:54 重启 pid 66576（13:25:53 文档收尾后再次重启，当前 pid 42988，同一 v42 代码）；`test-review-anchor` 43/43、`test-closure-wiring` 11/11、`test-memory-cues` 7/7、`test-audit` 215/215 exit 0。**17:28 用户改名并定「记忆由她自己筛选」**：把「会话整理/整理稿」改称「会话印象/印象」；静默 10 分钟到点不再先写 inbox，原文暂存 `memoryChoiceRaw` 后由 `memory-idle` 叫醒她；写了印象（`review_write` 成功）→ 原文丢弃、不再作为普通记忆进感时（只留印象走原高密度高权重路）；没写 → 回合结束才把原文写进 inbox 进感时（权重算法不改）；分岔期间新消息不丢、不混段。**v43（`9608a05`，rev `20261219-v43`）**：`test-closure-wiring` 13 组、`test-memory-cues` 7/7、`test-audit` 215/215 exit 0；桥接 17:51:10 重启（pid `68452`），debug prompt 已见 `【我写下的印象】`。 | ✅ **v41 全链已实机走通；v42 排序修复已测；v43 改名+写/不写分岔已测并重启；v44 原文留页下已测并重启；v45（`2b22dea`，rev `20261219-v45`）记忆锚点作为普通 `review-anchor` 记录进短时记忆（同权重/衰减/阶段、只带标题），正文/`sourceText` 仍留 `review-pages.json`、`review_open` 照旧打开，`review_write` 成功立即 maintain；定向 77 pass、golden 6 场景一致、`test-audit` 216/216、`test:regressions` 16 PASS；已提交；**12-21 00:48:23 宿主重载后已核对** `plugin.log` 注册 `review_write / review_open / review_start`，`memory-card` 32 条 `review-anchor` 对 `review-pages.json` 32 页，真实写锚点样本已见；掉层/`review_open` 开页仍待验。见 §六 17:55、18:13、20:20 补记。**12-20 v46（rev `20261221-v46`）**：整理轮在当前 DSH 会话跑、QQ 隐身，轮内想说的话（QQ 发送工具被拒的话 + 回合最后一句）在真正整理轮 `turn/end` 后作为文字排回当前会话。已见 5 轮真实自动整理（1 群 + 4 私聊）、14:42 与 14:57 两次手动 `review_start` 样本，QQ 无整理轮消息，`memory-card` 32 条 `review-anchor` 对 32 页。**12-21 14:58 首次真实 `qq_send_message` 被 `REVIEW_ROUND_BLOCKED` 拦下（QQ 确未收到），但被拦文字当时没进 `reviewRoundBlockedSpeech`**（捕获门槛 `reviewRoundStartedAt > 0`、`turn/start` 无条件清表），14:58:28 回送提示只有轮末最后一句；**15:25 已修**（`rememberReviewBlockedSpeechV2`、排队窗口也捕获、`turn/start` 只无活动整理轮时清、发起轮结束不清），`test-review-round` **8/8**、全量 **216/216**、regressions **19 PASS**，rev `20261221-v46`；15:28:47 宿主拉起新桥接 pid **72552**（修复在桥接侧，DSH 宿主未重载）。**12-21 15:57 线上 self 轮复核通过**：被拦原句与轮末最后一句一起原样回送当前 DSH 会话，一字未改（session `session-70c80d55-…`）；`review_open` / 真实衰减掉层仍待验。见 §六 12-21 16:10 补记 |
| 13 | 日记跨天提示 | 待观察 | 22:59：`diary-nudge.log` 最后一行 `[2026-12-12T14:40:02.007Z] 叫醒结果 ok=true status=200`。17:14 那行「还没到点」还在，不再是最后一行 | ✅ **到点叫醒了**。她有没有看见那句，这轮没看 |
| 14 | working memory 注入 | PC 已接 | 22:59：唯一一行 `[working]` 是 22:32:21 `no-pending（pending=0）` | ⏳ **原因有了，不是没接线**。没有待处理项，所以这轮看不出注入长什么样 |
| 15 | anchor-retire 退后/复活 | 待观察 | 没有掉层事件，日志只有行数 | ⏳ 无样本。不交给开发 |
| 16 | agent-loop 侧认知注入 | 未做 | cognize 只做检索、不出注入块 | ⬜ 新增工作，不进本轮 |
| 17 | 整理稿改写 `reviseReviewPage` | 未做 | 她能改记忆，还不能改整理稿 | ⬜ 新增工作，不进本轮 |
| 18 | 情绪五件「谁算谁的」表 | 未做 | `1f29fe3` 已提交：架构表 + `docs/cases/2026-12-12-emotion-ownership.md`。五个模块和注入没动 | ✅ **表已落**。只画表，不改行为 |
| 19 | 统一 `InjectionContext` | 未做 | 三把钥匙仍各自解场景 | ⬜ 新增工作，不进本轮 |

**一句话**（对齐到 12-21 16:10，12-13 的窗不并进；#7 按 12-18 复核改判、#12 按 12-18 修复及 12-19/12-20 用户多次改口径）：**11 张有结论**（#1 通电、#2 闸在拦、#5 预算过、#6 收尾过、#7 认人第一梯队过、#8 知道但不说按她的群聊回复过（12-21 19:44 样本，见 §六 末段）、#9/#10 形态过、#11 已注册、#13 到点叫醒、#18 表已落）、**1 张已改名记忆锚点并做进 v46 整理轮，自动整理、手动 `review_start` 与轮内 QQ 工具被 `REVIEW_ROUND_BLOCKED` 拦截均已见；14:58 首次拦截暴露排队发起轮被拦文字丢失，15:25 已修并重启桥接，**12-21 15:57 线上 self 轮复核通过，被拦原句与轮末最后一句原样送回当前 DSH 会话****（#12：v39 修作用域、v40 每次收尾整段对话、v41 静默 10 分钟缓冲后 13:05/13:13 全链已见、v42 修排序、v43 写/不写分岔、v44 原文留页下 `sourceText`、v45 锚点进记忆卡短时层、v46 新增 `review_start` 与只进当前 DSH 会话的整理轮（QQ 隐身，轮中想说的话作为文字送回当前会话，30 分钟 TTL + 60 秒重试）；`test-review-round` 8/8、全量 216/216、regressions 19 PASS、rev `20261221-v46`；12-21 上午 5 轮自动整理 + 14:42/14:57 手动 `review_start` 样本已见；14:58 真拦下 QQ 发送、被拦文字丢失，15:25 修复、15:28:47 新桥接 pid `72552`、15:57 线上复核通过）、**2 张仍等样本**（#14 只有过期项、#15 无掉层）、**2 张只观察不拍板**（#3 不降 `longMinW`、#4 content 仍顶 16）、**3 张新增工作不进本轮**（#16/#17/#19）。13:15 那版「#3 可拍板」作废。

## 二 证据原文

```text
state/bridge.log（行首只有时间，无日期；今日共 14 条 [cognition]）
08:27:11 [bridge] [cognition] 认知块 chars=186 key=private:2021116102 reason=private
09:02:58 [bridge] [cognition] 认知块 chars=167 key=group:616202223 reason=backlog
09:26:15 [bridge] [cognition] 认知块 chars=186 key=private:2021116102 reason=private

state/bridge.log.1（12-11 21:25 起那一段，字数更短——说明它在变长）
20:28:37 [bridge] [cognition] 认知块 chars=116 key=private:2021116102 reason=debug
20:57:37 [bridge] [cognition] 认知块 chars=132 key=group:616202223 reason=debug
21:16:57 [bridge] [cognition] 认知块 chars=136 key=group:616202223 reason=poke
```

`logs/plugin.log`（行首为 UTC 时间戳）：

```text
01:46:57Z [memory-correction] 已注册 correct_memory / recall_correction（第四支笔）
01:51Z    [notes] [anchors] lines=17 content=16 chars=832 pages=0 records=16 omitted=826
```

注入流水 `memory-injection-log.jsonl`（今天私聊侧最后一条，字段见 §三-4）：
一条记录的全部字段是 `at, platform, key, surfaced, layered, privateGroup, held, chars, ids, sampling, spontaneity, spontaneous`——**没有正文**（这意味着什么见 §三-4）。今天私聊 18 条一律 `surfaced=40 layered=10 privateGroup=0 held=59 chars=3662~4199`。

## 三 三处口径更正 + 两处判据提醒

### 1. 认知块不是「未开」，是「已经在跑」——三条相互独立的证据

- **日志**：14 条 `[cognition] 认知块 chars=…`，且字数从 116/132/136 长到 167/186——在长，说明内容不是模板壳。
- **影子文件**：`cognition-shadow.jsonl` 的 mtime 停在 **2026-12-07 08:33**。shadow 模式会往这里写；它停止增长正是「切到 fire 模式」的反证。
- **配置**：`memoryCard.cognition = {"enabled":true,"shadow":false,"lambda":0.5,"maxChars":280}`，而这份是运行时真正读的 `~/.dsh/coreecho/config.json`。

报告读的是仓库根的 `config.json`——那份里**根本没有 `cognition` 段**，也没有 `minInfoChars`。同一个坑通电检查单 §4a 和 PITFALLS #183 都写过一次了，这是第三次：**验收只看 `~/.dsh/coreecho/config.json`**。

### 2. 「≤12000 / ≤3000」是 core 默认，不是本机实测

`docs/ARCHITECTURE-DELTA-TOKEN.md:168` 写的是「12000（core）/ 20000（本机）」，`:185` 更直接：「core 默认仍是 12000，别在 core 里改默认值来对付本机需求」。（2026-12-12 该文档重新编号，行号会漂；按小节名找更稳：**§五 控制台 / 配置旋钮** 的旋钮表与注解。）

本机实读（注意 `promptBudget` 在**顶层**，不在 `memoryCard` 下）：

```json
{"enabled":true,"totalChars":20000,"personaMaxChars":6000,"blocks":{"skills":{"max":3000},"misc":{"max":1200}}}
```

仓库根那份是 `{"totalChars":20000,"personaMaxChars":6000}`。所以：

- 报「超了 12000」的读数，是拿 core 口径量本机配置；
- 要判「没超」，判据换成 **total ≤ 20000、persona ≤ 6000**；
- 想退回 12000 得**改配置**，不是等它自己降——而这两天别改（§四）。

**顺带记一笔（已修）**：`ARCHITECTURE-DELTA-TOKEN.md` 的旋钮表和那一节注解原先都写「本机 personaMaxChars 抬到 4000」，而实读是 **6000**——更糟的是同一文件「群分层 + 人格语气」那节自己写的已经是 6000，文档**内部先打架**。已按实读改成 6000、补一行更正，core 默认 3000 不动。这类「文档里的数 vs 配置里的数」正是看板必须钉采样时刻的原因（§〇）。

### 3. 判据提醒：`[cognition]` 行有 10 分钟节流

那条 `log()` 带 10 分钟节流（原引用 `src/bridge.js:14184`，12-12 当天文件又长了，行号已漂，按 `log(\`[cognition] 认知块 chars=` 搜）。所以「半小时没新行」不等于没注入，只是节流窗口内。评估认知效果**不要数行数**，要看真机提示词里【认知】那一段的字和语气。

### 4. 判据提醒：注入流水没有正文，「搜不到」证明不了什么

`memory-injection-log.jsonl` 落的是**计量记录**，不是提示词副本：判 #4（锚点像不像一墙标题）可以用它的 `surfaced/layered/chars`，判 #1（认知块有没有进提示词）、#8（私密组有没有泄露）**不能用它**——它压根没有文本字段，`Select-String '认知'` 0 命中只说明「这文件没存正文」。这两条只能看真机提示词，或者看 `[cognition]` 行的 chars 与 `privateGroup` 字段本身。

### 5. `[rest]` 里的 `rejected=` 是「连续被拦次数」，不是「这次被拒」

`core/wake-rhythm.js:371` 的拼法是 `[rest] closed→rest=${waitedMs}ms observeMs=${observe} rejected=${Number(rejectedStreak) || 0} verdict=${verdict}`——它读的是 **`rejectedStreak`**（连续被拦计数）：被 `PRE_SLEEP_WAIT_REQUIRED` 拦一次 +1，**成功开口才清零**（`src/bridge.js:16838` `st.rejectedStreak = 0; // 成功开口 → 被拒计数清零`；字段说明在 `src/bridge.js:9490` 上方注释）。`verdict` 才是「这次收尾顺不顺」，两者别混。

所以今天 `12:02:23 / 12:52:17 / 13:07:44` 三条都写 `rejected=1` 的真实含义是：**从 12:01 那次被拦之后，她一直没成功开口**（收尾本身不算开口）。它稳定停在 1 是设计如此，不是「收尾在丢消息」。判据要用「`rejected` 与『她有没有开口』的关系」，不是「零→非零」。

## 四 这两天该干什么（观测窗口纪律）

窗口从 10:13:46 起算，现在才十几分钟。**每次重启都把窗口清零，而 `[stage]`、`[prompt]`、`[rest]`、低信息闸计数全是要连续几天才有意义的量。** 所以到 12-14 之前：

1. **不改配置**（`~/.dsh/coreecho/config.json` 一个字都别动）——改一次，前面攒的语义就换了口径；
2. **不重启 bridge**——重启即清零，包括认知块的 A/B 观察；
3. **不强开 `[cognition]` 的 debug**——`reason=debug` 会走调试分支，看到的不是日常路径；
4. 想推进就做**只读**的事：抓一段私聊提示词给 #7/#9/#10、抓 `[stage] ready` 和 `[prompt]` 的原始行。
5. **快照窗口按「今天 00:00 起」算，不按「距上次快照」算**——12:44 那次重启后 `bridge.log` 从零开始，`[prompt]` 的 `12:52:11` 那条已经落地了，但按「距上次快照」切就会判成 `⚠0`（PC 侧 13:07 的报表就是这么判的）。跨重启/跨轮转的计数要看当天全量，别看增量。
6. **#8 私密组现在验不了，根因是 `privateGroupIds` 是空的**——`~/.dsh/coreecho/config.json` 的 `memoryCard.sharing = {"default":"isolated","circles":[],"privateReadsGroups":false,"privateGroupIds":[],"privateGroupLimit":8,"privateGroupChars":700}`，一个群号都没配，所以 `privateGroup=0` 是配置决定的，**不是 82de060 没修好**。要验得先配一个群号——这算「开一个功能」不算换口径，但改前改后要把 `[rest]`/`[anchors]` 的行对齐记下来再比。

## 五 一周后要回的数字（12-14 回看）

| 要什么 | 看哪 | 判定 |
| --- | --- | --- |
| 认知块在不在、字在不在长 | `bridge.log` 的 `[cognition] chars=` | 字数有波动；长期恒定 186 就是模板化了 |
| 她的话是不是带着判断 | 真机提示词【认知】段 + 她的回复 | 趋近时语气有变、矛盾处有别扭感、别像被念指令 |
| 分层节奏 | `[stage] ready=N` 走势 | 一周后拍板 `longMinW` |
| 锚点密度 | `[anchors] lines/content/omitted` | content 顶 16 时 omitted 是否还在涨（涨=在丢东西） |
| 预算 | `[prompt]` 的 total / persona | ≤20000 / ≤6000（不是 12000/3000） |
| 收尾 | `[rest] verdict` | `immediate` 为主 |
| 闸 | `stats.skippedLowInfo` 增量 | 有增量才算闸在干活；留样文件能回看被拦的原话 |
| 私密组 | 下一次私聊的注入流水 `privateGroup` | 群语境下私密组不该出现；私聊里该出现 |

## 六 交接块

- **改了哪些文件**：本文件；`docs/cases/README.md` 加一行索引；`docs/cases/2026-12-11-power-on-checklist.md` 顶部加一行更正指向；`docs/ARCHITECTURE-DELTA-TOKEN.md` 两件事——①「本机 personaMaxChars 4000」按实读改成 6000（旋钮表 + 那节注解各一处，core 默认 3000 不动）；② 结构理顺：`一.5` 改成 `§二`、整体下移一位（原 §四 旋钮表 → §五）、`§12.1/12.2` 归位成新的一章（原来两个裸编号 `### 6./7.` 悬在 §十一 底下）、小节号统一成 `父级.序号`、卷首加目录和编号规则。
- **测过什么、结果**：纯文档改动，未触碰任何代码/配置/状态文件；在独立工作树 `C:\Users\Muxi\coreecho-acceptance-board`（分支 `docs/acceptance-board`，起点 `81c023d`）完成，**没有在正在跑的那份 checkout 里动过一个字节**。自查：① 本文件 **CR 字节数 0**（纯 LF，符合 `.gitattributes` 的 eol=lf 约定）；② 引用可解析——`docs/ARCHITECTURE-DELTA-TOKEN.md` 的旋钮表（`:168`）与注解（`:185`）、`src/bridge.js:14184` 仍是那条 `[cognition]` 日志；③ 交叉链接（看板 ↔ 通电检查单）可解析；④ 改完逐行核对 DELTA 的标题树：**22 个标题全部成序、`### N.` 裸编号残留 0 处、正文一字未删**（插入 46 行、删除 19 行，净增都是标题/目录/注解）。**`npm run test:eol` 在本机任何 checkout 上都红**（`core.autocrlf=true`，主树 `C:\Users\Muxi\coreecho` 跑同样失败：`.gitattributes` 缺 `* text=auto eol=lf` 兜底、索引里 69 个文件被判 `i/-text`），是环境性失败，与本次改动无关。
- **建议 patch 还是 minor**：都不算——docs-only，不触发版本。
- **改动层级与向后兼容**：文档层；对运行时零影响；两份 config 的读法写进 §〇 供后来者复用。
- **完整逻辑与爆炸半径**：看板的结论来自「日志实读数 + 进程/配置时间线」，爆炸半径是**误导后来的验收**——如果看板写了错的「未开」，下一个人会重复去点火一个已经在跑的东西。
- **失败路径**：若看板里的数字与明天真机不符，优先怀疑「窗口被重启切碎」和「读的是仓库根 config」这两条，再怀疑看板本身。
- **还有什么没验证**：#8 私密组（零私聊样本）、#12 会话整理提示（没发生收尾）、#13 日记跨天（14:40 才到点）、#14 pendingThoughts（配置键不存在）、#15 anchor-retire（无掉层事件）——**这些不是「没问题」，是「还没看到」**，别当通过。

### 13:15 复核（第二轮，只读 + 看板更新）

- **这一轮只改看板这一个文件**：`docs/cases/2026-12-12-acceptance-board.md`（§一 总表 1–6、§三 新增 4/5、§四 新增 5/6、数据来源路径改成真机路径）。**没碰** `docs/cases/2026-12-11-power-on-checklist.md`——4a/4b/4c 基线这一轮由 PC 侧在写（`9427fe4`、`5cf1c63`），两边同时改必打架。
- **测过什么**：数字全部现读真机日志/配置，命令可复跑（`Select-String`/`Get-Content` 直读）；`rejected=` 的语义追到 `core/wake-rhythm.js:371` 与 `src/bridge.js:16838`，不是按字段名猜的。
- **本轮纠正的两处报告口径**：`rejected=1` 不是收尾故障（§三-5）；`[prompt]` 全天不是 0（`12:52:11` 有一条真实样本，是窗口切法错了，§四-5）。
- **事故一笔**：13:17 发现本工作树里这份看板被删（`git status` 显示 ` D`，可 `18d7883` 里明明有），用 `git checkout --` 恢复。反复搜只找到注释、没有脚本匹配 `acceptance-board|docs/cases`，**原因未查明**——若 PC 侧有同步脚本会 mirror `docs/cases`，得先关，否则会继续删别人工作树里的文件。
- **还没验证的（更新）**：#8 私密组的根因已找到——`privateGroupIds` 为空（§四-6），不是等样本能解决的；#12 会话整理提示仍无样本；#13 日记跨天要等 14:40 之后；#14 `pendingThoughts` 无样本；#15 anchor-retire 无掉层事件；#7/#9/#10 仍缺一段私聊提示词原文。

### 17:10 复核（第三轮，只读 + 判；看板只补交接）

- **这一轮只改看板这一个文件**：在 §六 追加本段。总表（§一）没改行——下面的判是 17:10 的口径，和 13:15 那版并读，不覆盖。
- **测过什么**：`state/bridge.log` 当天全量（`[cognition]` 13、`[prompt]` 9、`[rest]` 7）；`plugin.log` 的 `[stage]` 36 条、`[anchors]` 14 条；注入流水当天私聊 60 条、`privateGroup` 全 0；`low-info-skipped.jsonl` 当天 11 条（最新 `2026-12-12T08:54:37Z`）；`~\.dsh\coreecho\logs\diary-nudge.log` 最后一行仍是 12-11 22:40。另用仓库根 `config.json` 的 `consoleToken` 打了 `GET /api/debug/prompt?key=private:2021116102&full=1`（16408 字）——**这是 `reason=debug` 的现造，不是她真收到的一份**。临时摘录 `_prompt-sample.txt` 已删。配置、进程、真卡都没动。
- **这轮的判**：
  - #9 形态过、#10 形态过：现造提示词里【我整理过的】1 篇、【这几件还记得】15 条，时间是 `YYYY-MM-DD HH:mm`。
  - #7 形态过、日常样本仍缺：认人带「土豆说 / 我说」，场景「温·平·QQ私聊」。15:09–15:39 那 7 条是 debug；16:53 那条是 poke，不是日常私聊。
  - #5 过：9 条 `[prompt]` 最大 15790，全在 20000 内；persona 29.7%–31.0%（按 6000 算约 1780–1860）。
  - #6 过：7 条全 `verdict=immediate`，`rejected=1` 没动。
  - #1 还开着：现造认知块 201 字有内容（想起 / 回避 / 一直记得），日常路径只有 16:53 那一次 poke。
  - #3 继续攒，这轮不拍 `longMinW`：ready 11:15 到 0，**16:30 回到 1**；long 89，差一点的 594。
  - #4 只观察：content 顶 16，omitted 826→832，15:31 起 `pages=1 records=15`。
- **交给开发的（三张，都是「静默验不了」，不是再等）**：
  - #8：`privateGroup=0` 看不出是「没配」还是「配了没注入」。配置要不要填是验收的事，这轮不配群号。
  - #13：今天 14:40 没有任何新行，记「未触发」。缺一条原因：已写 / 没到点 / 没人可叫。
  - #14：现造提示词里没有【工作台】、没有 pendingThought，也没有「为什么没进」。
- **不交**：#12（`review_write` 已注册，`[review] chars=0 items=0` 是她没写）；#15（行数还在打，没有掉层事件）。#16–19 不进这轮。
- **没验证到的**：#7 的日常私聊原文；#8/#12/#14/#15 仍无样本；#13 只有「日志没说」。

### 17:19 开发回执（第四轮：三张补了原因，判不动）

- **谁改的**：开发侧，未提交。本段只核对、只补交接，不改 §一 的判。
- **改了什么**（`git diff --stat`，相对 `c0ee5a7`）：
  - #8 `core/memory-card.js` +13：`privateGroup=0` 时写 `privateGroupWhy`。没填 `privateGroupIds` 是 `unconfigured`，填了但这轮没进是 `configured-empty`，有注入就不写这个字段。
  - #13 `scripts/diary/nudge.mjs` +16：计划时刻前跑到、日记还没写，记一行「还没到点」。`--force` 不走这条。
  - #14 `src/bridge.js` +14：工作台没进提示词时 10 分钟一行，`disabled` / `no-pending` / `pruned`。
  - 测试三处：`scripts/test-injection-observe.mjs`、`scripts/test-memory-sharing.mjs`、`scripts/test-working-wire.mjs`。
- **测过什么**：本机复跑三份，`test-injection-observe` 8 pass、`test-memory-sharing` 通过、`test-working-wire` 7 pass，fail 0。
- **日志对得上**：`~\.dsh\coreecho\logs\diary-nudge.log` 新增 `[2026-12-12T09:14:53.428Z] 还没到点（2026-12-12 17:14，计划 22:40），不叫`。此前最后一行是 12-11 22:40（文件里的 `14:40` 是 UTC）。#13 从「日志没说」改记「未到点」，**不改判**。
- **还没吃进进程**：桥接要重启才读 `core/` 和 `src/bridge.js`。`privateGroupWhy` 等下一次记忆维护；`[working]` 等重启后的下一次唤醒。这轮不重启。
- **没动**：#12、#15、群号配置、#16–19。判与 17:10 那段相同。

### 22:59 复核（第五轮：22:45 窗口补跑，判不动）

- **怎么来的**：22:45 两张计时都在 22:45:00 投进了当时崩溃的宿主，本会话没吃到。快照那张（`schedule-23361b4c`）已投出、下次 12-13 22:45；复核那张（`schedule-b2aa2b54`）`COUNT=1`，状态已是 `ended`。本段按那张的口径补跑。只读，不改 §一，不提交。
- **宿主**：崩溃后换过。当前宿主 `DSH NEXT` pid 51316，端口 56829；桥接 pid 63928，22:49:21 起，端口 3100，跑的是 `C:\Users\Muxi\coreecho\src\bridge.js`。事件流从 22:53 起每 30 秒一轮、每轮 0 帧。
- **对照 17:40 底数**（采样到 22:59，今天 00:00 起）：

| 项 | 17:40 | 现在 | 动向 |
|---|---|---|---|
| `[cognition]` | 13 | 24 | +11，最新 22:32:21 `chars=138 key=group:616202223 reason=backlog` |
| `[prompt]` | 9 | 11 | +2，最新 22:32:21 `total=10761/20000 persona=35.9% live=124 review=0 memory=1508` |
| `[rest]` | 9 | 29 | +20，最新 21:24:03 `group:616202223 closed→rest=0ms observeMs=300000 rejected=0 verdict=immediate` |
| `[stage]` | 38 | 59 | +21，最新 22:45:32 `promoted=0 demoted=0 proposed=0 records=600 staging=534 long=66 ready=0 head=1.80/1.6 headAge=0.2d` |
| `[anchors]` | 10 | 12 | +2，最新 22:32:21 `lines=19 content=16 chars=1089 omitted=314` |
| 注入 私聊 / 群 | 69 / 276 | 100 / 368 | +31 / +92，最新 22:56:17 群 `surfaced=7 privateGroup=0` |
| `privateGroupWhy` | 0 | 36 | 新出现，最新值 `unconfigured` |
| 低信息 | 22 | 39 | +17，最新 22:56:17 `len=3 text=dsh` |
| `[working]` | 无 | 1 | 新出现 |

- **#13 到点了**：`diary-nudge.log` 最后一行 `[2026-12-12T14:40:02.007Z] 叫醒结果 ok=true status=200`，key `private:2021116102`，session `session-90e46bb0-e9d1-4b6e-8e37-a55c45c71997`。17:14 那行「还没到点」还在，不再是最后一行。
- **#14 有了原因**：唯一一行 `[working]` 是 22:32:21 `工作台没进提示词：no-pending（pending=0）`。不是没记，是没有待处理项。
- **#8 分得清了**：最新注入行带 `privateGroupWhy=unconfigured`，是没配 `privateGroupIds`，不是配了没注入。36 行都写了这个字段。
- **判不动**：沿用 17:10 / 17:19。#8、#13、#14 只是从「日志没说」变成「日志说了原因」，不改总表。

### 23:57 开私密组（只改运行配置，不重启，不改总表）

- **改前底数**（`state/bridge.log`，23:56:58）：`[rest]` 29，最新两条 `21:13:05 private:2021116102`、`21:24:03 group:616202223`，都是 `closed→rest=0ms observeMs=300000 rejected=0 verdict=immediate`。`[anchors]` 12，最新 `22:32:21 lines=19 content=16 chars=1089 pages=1 records=15 omitted=314`。上一行是 `20:15:59 omitted=873`。
- **改了什么**：`C:\Users\Muxi\.dsh\coreecho\config.json` 的 `memoryCard.sharing`。`privateReadsGroups` `false` → `true`；`privateGroupIds` `[]` → `["616202223"]`。备份在同目录 `config.json.bak-20261212-privategroup`。
- **没改**：`2021116102` 是主人私聊，不写进群名单。仓库样例 `C:\Users\Muxi\coreecho\config.json` 没动。没重启。
- **下一轮怎么认**：主人私聊 `private:2021116102` 的注入行应出现 `privateGroup>0`，或仍是 0 但 `privateGroupWhy=configured-empty`。群行不该出现私密组。总表 #8 仍是「现在验不了」，等这一行再改判。

### 00:30 复核（私密组进了主人私聊，总表不动）

- **谁看的**：00:30 一次性计时。只读，不改配置、不重启、不提交、不改 §一。
- **注入流水**（`at` 晚于 `2026-12-12T15:57:00Z`）：主人私聊 `private:2021116102` 4 行，三行抽到的都是 `privateGroup=2`，没有 `privateGroupWhy`。时刻 `15:57:14`、`16:00:14`、`16:27:15`（本地 23:57、00:00、00:27）。同窗口群 `group:616202223` 4 行，`privateGroup>0` 的是 0 行，最新 `16:27:15 privateGroup=0`。
- **对照 23:57**：`bridge.log` 在 00:04:32 轮转。旧档 `bridge.log.1` 里 `[rest]` 仍是 29，最新还是 `21:24:03 group:616202223 immediate`；`[anchors]` 仍是 12，最新还是 `22:32:21 content=16 omitted=314`。新档到 00:31 只有事件流重连，没有这两行。增量是 0。
- **#8**：形态过了。主人私聊带进群记忆，群行没有带出私密组。总表仍写「现在验不了」，这轮不改；「知道但不说」还要看她的回复，不是这一个字段能判的。

### 09:37 总表对齐（只改 §一，不改判）

- **谁改的**：审核侧。把 §一 从 13:15 的行，对齐到 17:10 / 22:59 / 00:30 已经认过的判，加上 #18 的 `1f29fe3`。没新读日志，没改配置，没重启，没提交。
- **改了哪几格**：#3 从「可拍板」改回「继续攒」（16:30 ready 回到 1，且 667→601 是换库不是下降）。#5、#6、#9、#10 写成过。#7 写成形态过、日常私聊仍缺。#8 写成形态过、等她的回复。#13 写成到点叫醒。#14 写成 `no-pending`。#18 写成表已落。#12、#15、#16、#17、#19 维持原判。
- **不并进来的**：12-13 那窗（配置 hash `37877013 → 1b2901c7`，`[prompt]` 被轮转读漏）。那窗的数字不进这张表。

### 10:24 交给开发（掉层推送：口径认了，一处要改）

- **谁写的**：检验侧。只补本段，不改 §一，不改代码，不改配置，不重启，不提交。12-13 / 12-14 的窗不并进总表。
- **今早不是新掉层**：2026-12-14 09:45 她说「清楚的就二十来件，淡下去的一大片」「只剩被人叫过一声」。`stage-demotions.jsonl` 最后一条是 12-12 13:21，今早 0 条。`[stage]` 00:07–01:47Z 全是 `promoted=0 demoted=0 proposed=0`。快照 01:49Z：staging 553、long 68、quantum 0、archive 0、`pending=0`。卡片上 `pendingDemotion` 也是 0。真机清单是 5 条旧提议，而且已经念过（唤醒时 `already-shown`）。摘要是 `@蓝色小鲸鱼 听见没有`、`你的`、`才发现啊？`、`@蓝色小鲸鱼`、`女仆装`。摘要太短这件事本次不改。
- **认下来的口径**（四层，不跳层：长期 ↔ 感时 ↔ 向量 ↔ 归档）：
  - 感时 → 向量：`w < sinkW`（5）。向量 → 感时：`lastSeenAt > sunkAt` 才浮回。向量 → 归档：`w < archiveMaxW`（0.3）。归档是终点。
  - 3 天 / 7 天是她不表态时提议落档的等待（`pendingTimeoutDays` / `pendingTimeoutLongDays`），不是在层里待满就掉。她不选，记忆不放行。
  - 推送是循环：未念过满 3 条、最新一条进来后 2 小时没有新的，推这一批；攒够 5 条立刻推。1～2 条继续攒。推完接着下一次满 3。
  - `staleMs` 默认 24 小时（`reason: 'stale'`）是多出来的。按这个口径，不满 3 不单推。
- **要改的一处**：`injectedIds` 的键是记忆 id，不是这一次挂起的时刻。位置在 `src/bridge/stage-pending.js` 的 `pickForPrompt`（`shown.has(id)`）和 `promptBlock`（按 id 累加）。同一条浮上来再沉下去，core 会新挂 `pendingDemotion`（`core/memory-card.js` `refreshMemoryStages`），但 id 还在 `injectedIds` 里就走 `already-shown`，不再推。问主人的 `asked` 记的是 `id + pendingSince`，没有这个问题。
- **倾向**：`injectedIds` 只活在这一批。这一批推完就清。下一次重新满 3 时，同一条又掉下来，当新的一次再推。不写进记忆，也不留到下次。
- **同文副本**：`C:\Users\Muxi\coreecho-observe\handoff-2026-12-14-stage-push.md`。快照三处（轮转不能只看文件变小、`⚠0` 不把刚重启说成打点没走、`[stage] records` 跳变要点出）仍等点头，本次不改 `snapshot.mjs`。

### 23:10 第 9 张复核（只补本段，不改 §一）

- **谁看的**：审核侧。对照用户贴的第 9 张（采样 `2026-12-16 22:45:29`，距上次 1440 分钟）。只读日志，不改配置，不重启，不提交。12-13 起的窗仍不并进 §一。
- **`[prompt]` 静默是采样，不是打点没走**。`shouldLogPromptBudget`（`core/prompt-budget.js:316`）没超阈值、不是当天第一次、也没跨天时，每 20 轮才打一行。这窗没超（15697 < 20000，人格 29.9% < 6000），又不是重启后第一轮，所以拍的时刻是 0 条。拍完约 20 分钟，`state/bridge.log` `23:05:57` 打出 `total=15697/20000 persona=29.9% live=142 review=0 memory=4332`，无 `⚠`。下一张在窗口里看到 0 条，先看有没有超、是不是当天第一轮，再决定算不算异常。
- **对不上的两处**（都在轮转后的 `state/bridge.log`，行首无日期，文件从 `03:29:26` 起）：`[cognition]` 10、`[core]` 10，不是 +9。`[rest]` 16，用户写的 +12 对不出「新增」，上一张到轮转之间的行不在这份里。
- **判不动**：`ready=0`、头 `1.55` 低于 `1.6`，不拍 `longMinW`。content 仍顶 16。与 §一 #3、#4、#5 的判相同，不改总表。

### 10:10 第 10 张复核（只补本段，不改 §一）

- **谁看的**：审核侧。对照用户贴的第 10 张（采样 `2026-12-17 22:45:45`，距上次 1440 分钟）。只读日志，不改配置，不重启，不改 §一。12-13 起的窗仍不并进 §一。
- **对得上的**：
  - `[stage]`：`plugin.log` 窗口（12-16 14:45:29Z–12-17 14:45:45Z）内 75 条，末值 `promoted=0 demoted=0 proposed=0 records=600 staging=521 long=67 quantum=7 archive=5 ready=0 head=1.53/1.6 headAge=0.3d（差一点的 234 条）`，与报告一致。
  - `[anchors]`：`plugin.log` 窗口内实有 7 条，末条 `2026-12-17T13:30:01Z`（本地 21:30:01）`lines=19 content=16 chars=1093 pages=1 records=15 omitted=396`，与报告一致。报告写「+0」是 `bridge.log` 口径（轮转后 0 条），不是没打点。
  - 低信息闸：`memory-card.json` 现 `skippedLowInfo=196`；拍时 195，拍后 12-18 `00:46:54Z`（本地 08:46）又拦 1 条（`plugin.log`「跳过无信息短句：1 条」）→ 对得上。
  - 配置：`config.json` sha256 前 8 位仍是 `1b2901c7`，mtime 12-12 23:57:10；`cognition-shadow.jsonl` 停在 12-07 08:33:36（= 00:33:36Z），没有又开写。
- **复核不了的**：`[cognition]` +7 / `[core]` +7 / `[rest]` +15 / `[prompt]` +2 这四行只在 `bridge.log`。该文件在窗口内轮转过（报告已注明「上一张到轮转之间的行丢了」），之后 12-18 04:45、06:53 又轮转两次，现在只剩 `bridge.log.1`（04:45–06:52）和 `bridge.log`（06:53 起），12-17 22:45 前的桥接行已不可复核。按用户当时读数记录，不改判。
- **可记的一点**：`[cognition]` 末值 `chars=138 private:2021116102 reason=private` 是日常私聊路径（不是 debug / poke / backlog），#1 的「日常路径」这格比 12-12 时多了一条证据；但正文仍拿不到（§三-4）。
- **判不动**：`ready=0`、头 `1.53` 低于 `1.6`，不拍 `longMinW`；content 仍顶 16；与 §一 #3、#4、#5 的判相同，不改总表。

### 12-18 复核（#7 改判 + 其余待办看一遍）

- **谁看的**：复核侧。只读日志、卡片、注入流水与看板；改了这一份看板的 §一 #7 行 / 一句话 / 本段，以及 HANDOFF §0/§2.2、SESSION-HANDOFF-PROMPT 里对 #7 的描述。没改代码、配置，没重启。
- **#7 认人第一梯队 → 通过**：`state/wake-notes.jsonl` 现已 61 条；其中私聊 `reason=private` 33 条（12-15:7、12-16:13、12-17:12、12-18:1），每条【这几件还记得】的 15 条钩子都是「土豆说 / 我说」。群聊 `group:616202223` 末条钩子混有「鹊踏枝说 / 你滴勋宗…说」。日常私聊原文已补齐，不再写「缺日常私聊样本」。
- **#8 私密组（不改判）**：注入流水 `memory-injection-log.jsonl` 12-15 起 859 行：私聊 `privateGroup=8` 195 条、`privateGroup=0` 20 条；群聊 `privateGroup>0` 0 条。形态持续成立；「知道但不说」仍等她的回复。
- **#12 会话整理（不改判）**：`review-pages.json` 仍只有「等他给我开个口子」1 篇（12-10 10:06，active），之后没新稿。`bridge.log` 的 `[review]` 7 条全是 `chars=0 items=0 preSleep=0 baseline=1`（主唤醒没撞到睡前那一刻）；收尾提醒路径（`buildWakeReminderPromptV2`）的候选不在这条日志口径里。仍等一次她动笔。
- **#14 working memory（不改判）**：`social-v2.json` 私聊 `pendingThoughts` 1 条（「他说今天给我看 coreecho…」），12-12 06:39 创建、08:39 过期；`bridge.log` 今天全是 `[working] 工作台没进提示词：pruned（pending=1）` / `no-pending（pending=0）`。过期即弃是对的，仍未注入过。
- **#15 anchor-retire（不改判）**：`review-pages.json` 1 篇始终 active，无退后/复活事件；`plugin.log` `[anchors]` 最新 `2026-12-18T02:19:36Z lines=19 content=16 chars=1093 pages=1 records=15 omitted=384`。
- **#3 `[stage]`（只观察，不动 `longMinW`）**：`plugin.log` 最新 `2026-12-18T03:38:05Z promoted=0 demoted=0 proposed=0 records=606 staging=526 long=68 quantum=7 archive=5 ready=0 head=1.52/1.6 headAge=0.9d（差一点的 235 条）`。`memory-card.json` 里 staging 526 条中 W<0.8 仅 1 条（`mem_b23d72da44a8c0` w=0.791，12-17 11:54Z 提出 sink 待确认），0.8–0.9 2 条、0.9–1.0 4 条、≥1 519 条；`stage-demotions.jsonl` 最后一次 confirmed 是 12-12，之后只有 proposed（`stage-demotions.json` pending=2）。——12-14 说的「等 625 条再衰几天」，现在 526 条里已有第一批贴近/跌破 0.8 的，但还没确认落档；sinkW 0.8 继续不动。
- **#4 `[anchors]` 密度（只观察）**：content 仍顶 16，见上条 anchors 末值。
- **真群改名**：`social-v2.json` 里 `group:643229328` 群名已是「🎣鱼来🎣鱼来④（SurfCore用户群）」（落盘名与消息带的 `groupName` 一致），但该群不在 `allow.groups`（只有 616202223），`bridge.log.1` 反复「忽略未授权会话 group:643229328」；真群改名仍只在 `scripts/test-group-name-persist.mjs`（8 条）夹具里验证。

### 11:50 第 11 张快照（12-18 11:20–11:48 窗口；只补本段，不改 §一 的判，除 #12 按本段发现改判）

- **谁看的**：审核侧。只读日志、配置、卡片、注入流水与现场 `debug/prompt`；改了本段、§一 #12 行 / 一句话、HANDOFF §0/§2.2、SESSION-HANDOFF-PROMPT。没改代码、配置，没重启。
- **仓库/运行态**：`c88fce0`（11:19:38 推的 v38：当天消息句末收 + 群名落盘/预热 + bump-rev 拒 `-`）；树干净；audit 215/215。宿主 10:18:38 重启；桥接 pid 39312 @11:17:05（11:15:57 控制台重启后 autoStartBridge 拉起），rev `20261218-v38`。
- **认知块是开着的（HANDOFF/SESSION 原先写反了，已改）**：unified `memoryCard.cognition = {enabled:true, shadow:false, lambda:0.5, maxChars:280}`；`[cognition]` 今天 8 条：`08:32 replyCheck chars=138 private:2021116102`、`08:46 bootstrap chars=138`、`09:46:30 / 09:51:08 backlog chars=179 group:616202223`、`10:28…11:07 debug chars=138 private`。`cognition-shadow.jsonl` 停 12-07 是 fire 模式不写 shadow，不是关。现场提示词确有【认知】块（私聊 138 字：「这次想起是为了answer。想起：土豆：…倾向：回避。…这是倾向，不是命令。」；群 179 字）。
- **对得上的**：
  - `[prompt]` 11:17:27 `total=16433/20000 persona=28.6% live=161 review=0 memory=4885`，无 ⚠（persona ≈4700 字 ≤6000）。
  - `[rest]` 今天 4 条（08:32、08:48、08:50、08:53 private），全 `closed→rest=0~1ms observeMs=300000 rejected=0 verdict=immediate`。
  - `[anchors]` plugin.log `12-18T02:19:36Z`（10:19:36）`lines=19 content=16 chars=1093 pages=1 records=15 omitted=384`（content 仍顶 16）。
  - `[stage]` plugin.log 今天 02:13–03:38Z 6 条全 `promoted=0 demoted=0 proposed=0 records=606 staging=526 long=68 quantum=7 archive=5 ready=0 head=1.52/1.6 headAge=0.8~0.9d（差一点的 235 条）` → `ready=0`、头 1.52<1.6，不拍 `longMinW`。
  - 低信息闸：`skippedLowInfo=196`；留样 `low-info-skipped.jsonl` 末两条 `12-17T12:07:53Z len3「刚刚吃」`、`12-18T00:46:36Z len2「早安」`（被拦的能回看）。
- **新发现（要修）**：
  1. **`[review-cue]` 一直在抛 ReferenceError（#12 真根因）**：`state/bridge.log` 今天 08:32 / 08:48 / 08:50 / 08:53 每次收尾都是 `[review-cue] 跳过：readReviewPagesForHooks is not defined`；`bridge.log.1`（12-17 04:45–12-18 06:52）里 12-17 08:31:56 起 15 条同样。根因：模块级 `armReviewCueV2`（`src/bridge.js:580`）在 :587 调 `readReviewPagesForHooks()`，而它定义在 `main()` 里的 :12449（main 自 :2508 起，:17646 才 `main().catch`）。和日记那回同一个坑（PITFALLS #177，已加模块级 `readReviewPagesForDigest` @:526），2ae1907 只修了 cfg。**#12 从「等样本」改判「被 bug 挡住」**——收尾提醒（`st.reviewCueLine`）从来没挂上。
  2. **【昨天】行滞后一天**：12-18 11:30 的 prompt 抬头是 `【昨天 · 2026-12-16】`，正文来自 `digests/2026-12-16-daily.json`（`generatedAt 12-17T15:50:14Z` = 12-17 23:50 写成，内容以「我昨天跟他说」起头）；`2026-12-17-daily.json` 还不存在。生成器 `digest-daily.mjs` 每天 23:50 以 `--ago=1` 写**前一天**，所以 12-18 白天能读到的最新一份是前天的，却被标【昨天】。另正文残留 `[表情176]` 标签。待确认改法（提前生成 / 抬头按 `period` 与 `今天-1` 校验）。
  3. `debug/prompt` 里【这些是私底下的事】private/group 两次都不出现：`memory-card.json` 606 条按会话分布 `private:2021116102` 428、`group:616202223` 96、pet 67、空 15，**别人私聊 `private:`（非主人）0 条**；`privateMark` 要 `private:` 非主人记录，所以 #8 的规则句真机无条件出现（私密组走 `privateGroupIds` 另一条路，12-18 复核：私聊 `privateGroup=8` 195 条、群 0 条）。
- **复核不了 / 仍无样本**：
  - #11：`correct_memory / recall_correction` 注册行在（plugin.log `12-18T02:19:00Z`「已注册…第四支笔」），但 `state/tool-calls.jsonl` 与 `~/.dsh/logs` 没有调用记录 → 仍「已注册、没真调」。
  - #14：`[working]` 今天全是 `pruned（pending=1）`（唯一 pendingThought 12-12 建、08:39 过期）或 `no-pending` → 接线通、样本过期；
  - #15：页面 active、score 1.367 不 soon、无退后/复活；
  - #13：12-17 已写 → 今天不提示正确；12-04 起天天写，`[diary-cue]` 从无实机记录；
  - #16/#17/#19 未做（#17 只 docs 提及；#16 notes 侧没有认知块，grep「认知」仅 memory-card 注释 + `agent-task.js:88` cognize 检索）。
- **判**：§一 除 #12 外不动；#3/#4 继续只观察（ready=0、头 1.52）；#8 形态过等回复。
- **下一步**：先修 `armReviewCueV2` 的 `readReviewPagesForHooks` 引用（1 行级；改 core/bridge 后要 bump rev + 重启桥接 + 补 case/测试），再看 #12；【昨天】lag 一天另记一单。

### 12:10 第 11 张快照后补记：#12 的 bug 已修（只动 #12 状态）

- **改了什么**：`src/bridge.js` 把 `readReviewPagesForHooks()` 从 `main()` 内（旧 `:12449`）挪到模块作用域
  （`readReviewPagesForDigest()` 之后，`:541`），删 `main()` 旧定义、原位留指向注释；模块级 `armReviewCueV2`（`:596`）
  现在调得着。`scripts/test-memory-cues.mjs` 补三条源码断言（armBody 必调 `readReviewPagesForHooks()`；全文件只许 1 处
  `function readReviewPagesForHooks(`；定义在 arm 之前且 `main()` 之外）。rev `20261218-v39`，提交 `51606f8`（代码+测试+rev+case）。
  不复用 `readReviewPagesForDigest`（那个按 USERPROFILE 解析角色根，review-cue 走 `activeMemoryPaths().dir`）。
- **测了什么**：`node --check src\bridge.js` 过；`test-memory-cues` 7/7；`test-audit` 215/215 exit 0；
  `test-core-rev-sync` 通过（v39）。`docs/cases/2026-12-18-review-cue-reader-scope.md` 新写，坑记 `docs/PITFALLS.md` #192。
- **实机**：12:05:20 控制台 `POST /api/restart` 退出旧进程 39312；12:07:07 宿主 `autoStartBridge` 拉起新进程
  `state/bridge.lock` = `58632`，启动日志正常（SnowLuma 已连）。**下一次真实收尾**看 `[review-cue]`：
  应为 `提示（…）` 或 `不提示（already-reviewed/…）`，不再是 `跳过：readReviewPagesForHooks is not defined`。
- **判**：§一 #12 从「被 bug 挡住」改「bug 已修、等实机收尾与样本」；其他 18 项不动。
  #12 的真正样本（她看到提醒后写一篇新整理稿）还要等她的动作，不能提前判通过。
- **没做**：第 11 张快照里的【昨天】行滞后一天、正文残留 `[表情176]`、private 行冷却/无权限时长（toolbox）仍未动，另记一单。

### 10:50 用户改口径：#12 每次收尾都提示、整段对话不挑候选（rev `20261219-v40`）

- **谁看的 / 为什么**：编辑侧。v39 修好作用域后，12-19 实机日志已出现真实提示（`08:31:04 提示（session-closed）`、`09:09:15 提示`、`09:41:13 提示`），但也出现 `09:24:22 / 09:38:46 不提示（too-soon）`；用户 10:05 看到 prompt 后问「六小时出现一次是怎么回事？应该是每一次会话结束后都会提示吧？还有今天可以留的也很奇怪，每一次会话整理应该是全部的对话吧，只挑几个会不会失去原意？」。
- **旧行为（`630ae7f`）**：core `sessionCloseReviewCue` 有 30 分钟冷却 + 每日 6 次；桥接 `reviewCuePromptLine` 有 6 小时过期；桥接 `reviewPromptBlock` 的「今天还可以留的」只摆 `reviewStoreSingleton.candidates` 挑的 3~5 条候选记忆，不是对话原文。三者都与用户新口径相反。
- **改了什么（`e2eb491`，rev `20261219-v40`）**：
  1. `core/review-anchor.js`：`sessionCloseReviewCue` 去掉 `too-soon` / `daily-cap` / `cuesToday`，只在没收尾、时间在未来、这一收尾后已整理时报不提示；`REVIEW_CUE` 清空；新增 `formatReviewTranscript(messages,{since})` 把上一回收尾到本回收尾的对话排成「[MM-DD HH:mm] 说话人：正文」，两人的话都在。
  2. `src/bridge.js`：新增 `rememberReviewDialogueV2`，把两次收尾之间的实时消息（入站/拍一拍/文字/语音，`history` 补拉不算）另存进 `st.reviewDialogue`，不受 `recentMessages` 100 条滚动窗口截断；`closeConversationV2` 传上次收尾时间进 `armReviewCueV2`，收尾时生成整段对话并存在 `reviewCueTranscript`，下一次 `buildWakePromptV2` 用 `reviewCuePromptLine` 把提示 + `【刚才那段对话】` 整段摆一次（debug 只读不消费），没有 6 小时 ttl；删掉 `reviewPromptBlock` 候选清单与 `reviewStoreSingleton` 接线。状态字段只增不删，旧状态无新字段按空处理。
  3. 测试：`test-closure-wiring` 加「毫秒级再次收尾也提示」和「130 条长会话（超过 100 条窗口）后整段仍含第一句、最后一句，收尾后缓冲清空」；`test-memory-cues` / `test-review-anchor` / `test-review-inject` / `test-review-store` 同步断言；`test-audit` 215/215、`test-core-rev-sync` 通过。
- **实机**：v39 的 12-19 日志已证明收尾钩子会挂提示（见上）；v40 重启与实机结果见下方 10:55 补记。`review-pages.json` 仍只有旧稿、`[review] chars=0`，她的真实整理样本还要等她的动作。
- **判（10:50 当时）**：§一 #12 从「bug 已修、等实机收尾与样本」改为「**v39 实机已提示；v40 已测，待重启后实机与她的样本**」；其余 18 项不动。重启与实机结果随后见 10:55 补记。本次不是修 bug 而是按用户 12-19 口径改需求，case 见 `docs/cases/2026-12-19-review-cue-full-session.md`。

### 10:55 v40 实机验证补记：重启后真实收尾已提示，整段对话进得了 debug prompt

- **重启**：10:50:13 控制台 `POST /api/restart` 退出旧进程 58632；10:51:54 宿主 `autoStartBridge` 拉起新 pid `65916`（`state/bridge.lock`），rev `20261219-v40`。
- **真实收尾**：10:52:20 私聊 `private:2021116102` 真实收尾（topic-done）日志 `[review-cue] private:2021116102 提示（session-closed，transcript=31字）`，不再出现 `too-soon/daily-cap`；`state/social-v2.json` 该会话 `reviewCueAt=1797648740993`、`reviewCueShownAt=0`、`reviewCueLine` 74 字、`reviewCueTranscript` 31 字（`[12-19 09:41] 土豆：等下班了，现在这边没啥吃的了`）。上一回收尾 09:41:13，这一句 09:41:42 到；这一段从 09:41:13 后到 10:52 前只有这一句，内容对得上。
- **debug prompt 只读校验**：`GET /api/debug/prompt?key=private:2021116102&full=1&token=…` 返回 `full.length=16736`，含 `【这段聊完了】……（写进 review_write 就好）` 与 `【刚才那段对话】从上一回收尾到刚才收尾，你们说的话按时间顺序都在这里：\n[12-19 09:41] 土豆：等下班了，现在这边没啥吃的了`；调用后 `reviewCueShownAt` 仍为 0（debug 不吃掉真提示）。
- **尚未验证**：`reviewDialogue` 实时累积路径（本次 transcript 来自旧数据 + `recentMessages` 兜底，该句在 v40 上线前到达）；等下一次真实唤醒看提示只摆一次、`shownAt` 是否记为 `reviewCueAt`，以及她看到整段对话后是否写整理样本。见 §一 #12 与 §六 10:55 补记。

### 12:50 用户改口径：记忆进感时前静默 10 分钟、静默到点才落库并唤醒整理（rev `20261219-v41`）

- **谁看的 / 为什么**：编辑侧。用户 12-19 11:56 要求「记忆进入感时记忆前先在另一个地方存着，超过10分钟后如果没有新消息再唤醒一次她进行整理，然后进入感时记忆（也可以不整理，没有整理的记忆天然权重低，会很快掉到下一层）这样整理的记忆天然权重高，信息密度高，而没有的记忆则会被快速淘汰忘记」。
- **旧行为**：QQ 消息一到就立刻写 `memory-inbox.jsonl`，插件每 60 秒维护把 inbox 摄取进 `memory-card` 感时层；v40 收尾又立刻挂整理提示，聊天没停已进库、连着说也连着提醒。
- **改了什么（`4d4524b`，rev `20261219-v41`）**：
  1. `src/bridge.js`：新增 `MEMORY_HOLD_DEFAULT_MS=600000`、`memoryHoldMsV2()`（`socialV2.memoryHoldMs`，缺省 10 分钟）、`clearMemoryHoldTimerV2`、`nextReviewActivityAtV2`、`queueMemoryInboxEventV2`、`noteMemoryActivityV2`、`scheduleMemoryHoldTimerV2`、`flushMemoryHoldV2`；会话态新增 `pendingMemory`、`memoryLastActivityAt`、`reviewCursorAt`，入站文字/拍一拍/她自己的文字与语音回复及记忆写入口都改成先进 `pendingMemory` 并重置静默计时；静默到期才逐条写 inbox（失败留 pending 1~60 秒重试）、清空缓冲、`armReviewCueV2` 挂两次 flush 之间整段对话并 `scheduleWakeV2(key,'memory-idle')`；`closeConversationV2` 不再立刻挂整理提示；`memory-idle` 接进唤醒优先级/定时器；`clearSocialV2Timers` 保留静默定时器；加载后按落盘 pending 重挂表。
  2. `plugins/coreecho/lib/memory-card.js`：既有 `startMemoryCardTimer` 每 `TICK_MS=60_000` 维护，本批不改摄取层与权重算法（不整理仍走原低权重/掉层路，整理稿走原高分路）。
  3. 测试：`test-memory-cues` 7/7、`test-closure-wiring` 10/10、`test-memory-card-wiring` OK、`test-audit` 215/215 exit 0、`test-core-rev-sync` 通过（v41）；case `docs/cases/2026-12-19-memory-hold-before-staging.md`。
- **实机**：12:36:08 控制台重启，12:37:53 宿主拉起新 pid `60568`（rev v41），启动日志正常；12:38:23 群 `group:616202223` 一次工具发送后 `pendingMemory` 已真实缓冲 1 条、`memoryLastActivityAt=12:38:23`（静默计时在跑）。12:38:05 一次 `stage-pending` 更新消费了重启前 v40 遗留的 `reviewCueAt=1797654739708`（12:32:19）旧 cue（`shownAt` 记为 12:32:19，只摆一次），属升级前一次性旧状态。**v41 的真实静默满 10 分钟 → `flushMemoryHoldV2` 写 inbox → maintain 进感时 → `memory-idle` 唤醒 → 她整理**尚待确认（以 case「实机补记」为准）。
- **判**：§一 #12 从「v40 已实机验证收尾与整段注入」改为「**v41 已验证静默缓冲计时与旧 cue 消费，等真实静默 flush、`memory-idle` 唤醒与她的样本**」；其他 18 项不动（v41 不改变 #3/#4 的观察口径，也不新增验收项）。
- **没做**：不改配置/密钥/历史记忆卡数据；`review-pages.json` 仍只有旧稿；`bridge.log` 轮转观察缺口与【昨天】滞后另记。

### 13:20 v41 真机全链验证 + v42 排序修复补记

- **v41 全链已走通（群、私聊各一段）**：13:05:31 `group:616202223` `[memory-hold] 静默 603s：入 inbox 27 条，整理提示=已挂`、`[review-cue] 提示（session-closed，transcript=5256字）`，13:05:37 `[reserved2] 唤醒（memory-idle）`；13:13:18 `private:2021116102` `[memory-hold] 静默 603s：入 inbox 1 条，整理提示=已挂`、`[review-cue] 提示（session-closed，transcript=3523字）`，13:13:22 `memory-idle` 唤醒；13:13:27 `[prompt] total=20836/20000` 为既有预算告警，13:13:42 换会话。静默缓冲 → flush 写 inbox → maintain 进感时 → 挂整段提示 → `memory-idle` 唤醒的真实链路已见。
- **她真的写了整理稿**：13:13:38 `C:\Users\Muxi\.dsh\coreecho\characters\char-mw5te5m9\memory\review-pages.json` 由 4 篇变 5 篇，新稿 `rv-202612191313-jobl`《一点零三分那两声，没等到回音》，182 字，`memberIds:[]`、`persons:["土豆"]`、`openCount:0`。**#12 的「收到整段后写整理稿」样本已见**。
- **v41 真机暴露排序 bug，v42 修**：13:15 读 `state/social-v2.json` 的 `reviewCueTranscript`：群 121 行以 `12:35–12:39` 开头、末尾却接 `08:53 / 09:03 / 12:39`；私聊 103 行以 `12-19 13:03` 开头、紧接着掉回 `12-18 13:09 / 13:10 / 13:11`。根因是 `st.reviewDialogue` 与 `recentMessages` 去重合并后直接拼接、未按时间排序。`core/review-anchor.js` 的 `formatReviewTranscript` 改为收集 `{time,line}` 后 `sort((a,b)=>a.time-b.time)` 稳定排序；`test-review-anchor` 43/43、`test-closure-wiring` 11/11、`test-memory-cues` 7/7、`test-audit` 215/215 exit 0、`test-core-rev-sync` 通过；rev `20261219-v42`，提交 `402b6b4`；13:17:12 控制台重启，13:17:54 拉起新 pid **66576**。
- **判**：§一 #12 从「等静默 flush 与她的样本」改为「**v41 全链已实机走通；v42 排序修复已测，等下一段真实 cue 核对顺序**」；其余 18 项不动（v41/v42 不改 #3/#4 观察口径）。**仍未验证**：v42 重启后的下一条真实 `[review-cue]` 顺序（单测覆盖）；`pendingMemory` 2000 条上限、写失败重试、`memoryHoldMs:0` 实机、长会话 token 体积（单测覆盖）。
- **case**：`docs/cases/2026-12-19-memory-hold-before-staging.md`（「修法」+「实机补记」）。

### 17:55 用户改名「会话印象」并定「记忆由她自己筛选」（rev `20261219-v43`）

- **谁看的 / 为什么**：编辑侧。用户 17:28 在看完流程说明后定的原话：「说是一段整理稿，用印象更为贴切一些，比如说一段消息，小明跟你吐槽别人，说这说那，那么通过你理解整理自然会变成一段印象，会话整理改为会话印象吧，记忆由她自己筛选」，随后确认「按你意思」的新规则：「对话先留在静默缓冲里，不提前进感时。静默 10 分钟后叫醒她，由她决定要不要写。写了：这段对话成为锚点或整理稿，走高密度、高权重那套；这段原文不再作为普通记忆再进一遍。没写：这段原文才进感时层，作为普通记忆，初始权重低，按原来的规则往下掉」。
- **旧行为**：v42 在静默 10 分钟后**先**把整段原文写进 `memory-inbox.jsonl` 并 `maintain` 进感时，然后才挂提示、叫醒她；她写不写印象都已经作为普通记忆进过一遍，等于机器先筛了。
- **改了什么（`9608a05`，rev `20261219-v43`）**：
  1. `src/bridge.js`：`flushMemoryHoldV2` 到点不再先写 inbox；把整段原文暂存 `memoryChoiceRaw`、设 `memoryChoiceAt`，只挂提示并 `scheduleWakeV2('memory-idle')`。新增 `writeOrdinaryMemoryV2` / `resolveMemoryChoiceV2` / `maybeResolveMemoryChoiceAtTurnEndV2` / `isMemoryChoicePendingV2`；`review_write` 成功的 `tool/result` 落 `{written:true}`（`memoryChoiceRaw` 丢弃、原文不进感时）；agent loop 回合结束兜底落 `{written:false}`（这时才把原文写 inbox 并立即 `callPluginMemoryAction('maintain')`）；分岔期间新消息只进 `pendingMemory`、重置计时、不混段；`already-reviewed`（这段时间已经写过印象）不挂 cue 也不再进普通记忆，其它没挂出提示的段（如只有拍一拍）照旧写 inbox 进普通记忆；`memory-idle` 优先级 21。历史补读 `history` 不进缓冲。
  2. 改名：`core/review-anchor.js` 抬头 `【我写下的印象】`、cue 文案「写进 review_write 就是你的会话印象；不写，它会作为普通记忆慢慢淡下去」；`plugins/coreecho-plus/host/review.js`、`memory-find.js`、`src/agent-toolbox.js`、`src/bridge/review-store.js`、`stage-pending.js` 工具说明/提示统一「会话印象 / 印象」。内部文件名、函数名 `review*` 保留不变。
  3. 测试：`test-closure-wiring` 13 组（分岔冻结→写/不写、分岔期间新消息不丢、每次静默、长会话 130 条）、`test-memory-cues` 7/7、`test-memory-card-wiring` OK、`test-review-anchor` 43/43、`golden-wake` 6 场景一致、`test-core-rev-sync` 过、`test-audit` **215/215 exit 0**（17:50:22）。
- **实机**：17:51:04 控制台重启、17:51:10 宿主拉起新 pid `68452`（`state/bridge.lock`，rev v43），启动正常。17:52 `debug/prompt` 已出现 `【我写下的印象】` + `想细看哪篇，说「打开」+标题…`，旧 `【我整理过的】` 消失；debug 后 `reviewCueShownAt` 仍 0。v42 遗留的 private cue（17:43:13，`transcript=1498字`，旧提示行）仍保留待消费。**v43 新分岔的真实 QQ 样本还没出现**（需先有消息活动→静默满 10 分钟），且 DSH 宿主未重启，工具说明在宿主侧仍是旧文案。
- **判**：§一 #12 改为「**v41 全链已实机走通；v42 排序修复已测；v43 改名+写/不写分岔已测并重启，等下一段真实静默核对写/不写两条路**」；其余 18 项不动。case 见 `docs/cases/2026-12-19-session-impression-memory-branch.md`。

### 18:13 用户纠正「原文留在印象下面作参考」（rev `20261219-v44`）

- **谁看的 / 为什么**：编辑侧。用户 18:02 看完 v43 的「写了印象 → 原文丢弃」后纠正：「丢弃这段原文」不对，「我记得原来的是整理文+原文吧，原文留在整理稿下面给以后当做参考吧」。新口径：原文**不进感时/普通记忆**，但**留在印象页下面作参考**。
- **旧行为**：v43 的 `resolveMemoryChoiceV2({written:true})` 清掉 `memoryChoiceRaw`，印象页/`review_open` 只有她写的正文，原文再也回不来。
- **改了什么（`v44`）**：
  1. `core/review-anchor.js`：`normalizeReviewPage` 保留 `sourceText`（最多 200000 字）；`expandReviewAnchor` 把正文与 `【原文参考】\n<原文>` 合并后统一切片并返回 `sourceChars` / `hasSource`；cue 文案补「这段原文会留在印象下面作参考」。
  2. `src/bridge/review-store.js`：`write()` 接受/保留/追加 `sourceText`；新增 `attachSource()`（按 id 或标题找页，标题不唯一 `ambiguous-title`，重复原文不重挂）；`open()` 返回 `sourceChars` / `hasSource`。
  3. `src/bridge.js`：`tool/call` 记下 `review_write` 的 id/title（`reviewWriteCallArgs`），`tool/result` 成功后先 `attachReviewSourceV2` 把整段 `reviewCueTranscript` 挂到印象页，再 `resolveMemoryChoiceV2({written:true})`（清空原文前先挂）；挂原文失败只记 `[memory-hold] … 原文参考…失败`，印象仍写成、原文仍不进感时。
  4. `src/agent-toolbox.js`、`plugins/coreecho-plus/host/review.js` 工具说明；`scripts/test-review-anchor.mjs`（44/44）、`test-review-store`、`test-closure-wiring`、`test-agent-toolbox` 补原文参考用例。
- **测试**：`node --check` 9 个改动文件过；`test-review-anchor` 44/44、`test-review-store` / `test-closure-wiring` / `test-agent-toolbox` 全过、`test-memory-cues` 7/7；`node scripts/test-audit.mjs` → **215/215 exit 0**（18:12 运行）；`rev 20261219-v44`（122 文件 419 处），`test-core-rev-sync` 过。
- **实机**：18:13:11 控制台重启，18:14:03 桥接拉起新 pid `68028`（`state/bridge.lock`，rev v44）；18:14 `debug/prompt` `full.length=17302`，含 `【我写下的印象】` 与抬头提示、不含旧 `【我整理过的】`，debug 不消费；旧 17:43:13 cue 已被真实唤醒消费（`shownAt=1797673393591`），新 cue 文案尚无 pending 样本可看（单测断言）。**v44 真实 QQ 写印象→原文挂页样本待下一段静默**；DSH 宿主未重启。
- **判**：§一 #12 保持「等下一段真实静默」；**仍不进感时/不进注入/不参与权重**，只是印象页多一份只在 `review_open` 时返回的原文参考；旧 v43 已写过的印象没有原文，不回填。其余 18 项不动。case 见 `docs/cases/2026-12-19-impression-source-reference.md`。

### 20:20 用户定名「记忆锚点」并让锚点进短时记忆（rev `20261219-v45`）

- **谁看的 / 为什么**：编辑侧。用户 m05137 定三层名字：`感时(staging)` → **短时记忆**；10 分钟静默缓冲层 → **感时记忆**；原「会话印象」→ **记忆锚点**。m05147 确认：「1、记忆锚点 可以。2、锚点进短时记忆 不错，但是原文还有正文按照原来的设计存储在另一个地方」。
- **旧行为**：v44 锚点只有 `review-pages.json` 一套独立冷热页面，标题行由 `composeAnchorLines` 单独注入【我写下的印象】，固定占一格，不参与记忆卡权重/衰减/阶段；正文与 `sourceText` 在页里，`review_open` 打开。
- **改了什么（`v45`，代码提交 `2b22dea`）**：
  1. `core/memory-card.js`：`syncReviewAnchorRecords(card, pages, config, now)` 把每页同步为普通记录（`source/kind:'review-anchor'`、`sourceId=page.id`、`title/text=页标题`、`createdAt=page.at`、`stage:'staging'`、`pinned:false`、`anchor:false`）；只更新标题、不重置已有 stage/weight；删页不删记录；`recordLine` 输出 `- 日期【记忆锚点】标题`；`sectionize` 新 `memoryAnchors`；`renderMemoryCard` 新 `## 记忆锚点（我写下来的）`（QQ 6 / B站 4 / full 全量）；`visibleFor` 放行锚点（全局自述，群聊/私聊都可见）；`memoryHooks` 跳过避免重复。
  2. `core/review-anchor.js`：`PAGES_HEAD='【记忆锚点】'`；`composeAnchorLines` 优先按记忆卡记录的权重/阶段过滤，未同步的页才兜底，已同步过的页不再按页面冷热重捞；`sessionCloseReviewCue` 等文案改新名。
  3. `plugins/coreecho/lib/memory-card.js`：`readReviewPages()` 读页传 `runtime.tick({ reviewPages })`；读失败只记 `reviewAnchorReadError`，不阻断维护；`review.enabled!==true` 时不再同步旧页（已进卡的锚点按普通记忆继续走，不删）。
  4. `src/bridge.js`：`review_write` 成功拿到 id/title、先挂原文后立即 `callPluginMemoryAction('maintain')` 同步锚点进短时记忆（不等 60 秒定时器）；失败/异常只记日志、下一轮补；旧 `pendingAnchors` 返回 `null`，掉层提示统一由记忆卡 stage 负责。
  5. 文案与工具说明：`plugins/coreecho-plus/host/review.js`、`notes.js`、`memory-find.js`、`src/agent-toolbox.js`、`src/bridge/review-store.js`；`notes.js` 在记忆卡已注入时不再重复列锚点，DSH 无记忆卡 prompt 时按记录/未同步页兜底。
  6. 测试：新增 `scripts/test-review-anchor-memory.mjs`；`test-notes`、`test-notes-qq`、`test-memory-cues`、`test-review-anchor`、`test-anchor-retire`、`golden-wake` 夹具跟进；rev `20261219-v45`（122 文件 419 处 + `CORE_REV` + 指纹 40 文件）。
- **测试**：定向 6 个脚本 **77 pass**；`golden-wake` **6 场景逐字一致**（重录后两次自检一致）；`node scripts/test-audit.mjs` → **216/216 scripts passed，exit 0**（20:18）；`npm run test:regressions` → **16 项 PASS**；`node scripts/test-core-rev-sync.mjs` 过（rev v45）。
- **实机**：20:24 首次重启 pid `74608`（rev v45）。DSH 宿主未重启，插件仍跑旧 `memory-card.js`：`review-pages.json` 12 页、`memory-card.json` 687 条记录里 `review-anchor` 仍为 0，`plugin.log` 停在 12:23；旧页同步与记忆卡 `## 记忆锚点（我写下来的）` 分节要等宿主重载。20:30–20:32 加 QQ 未同步页兜底（`f43c736`）后再次重启，`state/bridge.lock`=`41016`；`GET /api/debug/prompt?key=private:2021116102&full=1` `length=17166`，含 `【记忆锚点】`、用法提示、`· 2026-12-19 20:03 有人冒充土豆来套话（记忆锚点）`，不含旧 `【我写下的印象】`。真实 `review_write` 成功后立即 maintain、`review-pages.json` 正文/`sourceText` 未被搬进卡、真实衰减/掉层后标题从提示消失但 `review_open` 仍可开页，仍待样本。DSH 宿主未重启，宿主侧工具说明仍是旧文案。
- **判**：§一 #12 保持「等真实样本」，但状态更新为 **v45 已测、代码已推、桥接已重启；QQ 旧页兜底已实机可见，待 DSH 宿主重载核对旧页同步/记忆卡分节，并等真实写锚点/掉层样本**；其他 18 项不动。case 见 `docs/cases/2026-12-19-anchor-memory-short-term.md`。

### 20:35 桥接重启与 QQ 兜底实机（rev `20261219-v45`，代码 `f43c736`）

- **为什么又补一刀**：20:24 重启桥接后，DSH 宿主没重载，旧的 `memory-card.js` 不会把 `review-pages.json` 的 12 页同步进记忆卡；而 v45 的 `notes.js` 在 QQ 场景直接丢页，导致 QQ 提示词里 `【记忆锚点】` 整段消失（`[notes] … pages=0 records=16`）。这是宿主未重载窗口的兼容问题，不是锚点记录逻辑失败。
- **改了什么**：`plugins/coreecho-plus/host/notes.js` 在 QQ 场景按 `review-anchor` 记录的 `sourceId` 查已同步 id，只把「还没同步成记录」的页交给 `composeAnchorLines` 兜底；已同步的页仍由记忆卡列、notes 不重复，沉下去也不会被旧页捞回。夹具补 `memory-card.json` 锚点记录，`golden-wake` 重录后 6 场景一致。提交 `f43c736`（5 文件 +55/−7）。
- **实机**：20:32 控制台重启，`state/bridge.lock`=`41016`；`private:2021116102` 提示词 `length=17166`，含 `【记忆锚点】`、`（想细看哪篇，说「打开」+标题，我按标题就能开）`、`· 2026-12-19 20:03 有人冒充土豆来套话（记忆锚点）`，不含旧 `【我写下的印象】`。
- **判**：QQ 兜底已实机过；#12 继续等 **DSH 宿主重载**（旧页同步成 `review-anchor` 记录、记忆卡分节、notes 不重复）与真实写锚点/掉层样本。

### 12-21 00:38 v46 整理轮在当前会话跑、QQ 隐身、想说的话送回当前会话（rev `20261220-v46`，提交 `b7467a2`）

- **用户要求**：① 整理轮她也能自己发起（`review_start`）；② 10 分钟静默自动整理与手动整理都只在当时当前会话里跑，整理轮对 QQ 完全隐身：不换/不新建会话，她轮中不能往 QQ 发言，但「她还想说话」这件事要作为文字送回当前会话，不再发匿名 QQ 消息。
- **改了什么**：
  1. `src/bridge.js`：新增整理轮状态 `reviewRoundSessionId / reviewRoundStartedAt / reviewRoundEndedAt / reviewRoundBlockedSpeech`（随 `social-v2.json` 持久化）；`startReviewRoundV2` 只向当时当前 DSH 会话 `sessions.prompt(mode:'queue')` 排整理提示，不 `maybeRollSessionV2`/`ensureSession`，不换不建会话；30 分钟 TTL，`memory-idle` 排队失败 60 秒重试；`flushMemoryHoldV2` 的 `memory-idle` 与 `sendWakePromptV2` 都收进整理轮。轮内 `captureSendGuard` 后拒 QQ 发送（`sendToQQ / sendBurstToQQ / sendMessagesV2` → `REVIEW_ROUND_BLOCKED`），提取要说的文字存 `reviewRoundBlockedSpeech`（`text/message/messages/content`，去重、8000 字）；普通回复整理轮内不自动转发；只有真正整理轮 `turn/end` 置 `reviewRoundEndedAt`，把拦下的话与最后一句合并交由 `deliverReviewRoundSpeechV2` 只向该轮记下的 session 排 `【整理轮里你还想说话】…` 文字消息（会话已换只记日志，不回 QQ 兜底）；发起轮的排队回合结束不结束整理轮。
  2. `POST /api/socialV2/review/start`（admin-only，只收 `sessionId`，找不到/已换会话 `no-session`，已在整理 `review-busy`）；`plugins/coreecho-plus/host/review.js` 注册 `review_start`（空 schema，`callBridge` 调路由，只传 `context.agent.id`）；`plugins/coreecho/qq-tool-restrict.mjs` 白名单加入 `review_start`。
  3. 测试：新增 `scripts/test-review-round.mjs` **7/7**；`scripts/test-audit.mjs` 登记并补 `test-session-rollover` 的 harness slice 边界；rev `20261220-v46`；`docs/cases/2026-12-20-review-round-and-speech-return.md`、README、RELEASE-QUEUE、HANDOFF、SESSION-HANDOFF 同步。
- **测试**：`node scripts/test-audit.mjs` → **216/216 scripts passed，exit 0**（12-21 00:31）；`npm run test:regressions` → **16 项 PASS**；`test-session-rollover` **174 项通过**；`node scripts/test-core-rev-sync.mjs` 过（rev `20261220-v46`）。
- **实机（00:33 首次重启）**：桥接 12-21 00:33:15 控制台重启 pid `57828`，00:33:19 拉起，rev `20261220-v46`，启动无报错；`POST /api/socialV2/review/start` 无令牌返回 **401**，持令牌传不存在的 sessionId 返回 **409 `REVIEW_START_FAILED / reason:"no-session"`**（未误启动）；DSH 宿主当时未重载。
- **实机（00:48 宿主重载）**：DSH 宿主 12-21 00:48:23 重启，`C:\Users\Muxi\.dsh\surfcore\plugin.log` 记 `[review] 已注册 review_write / review_open / review_start`；宿主日志端口 60701→61006，桥接自动重启，00:48:30 拉起 pid **75368**（`state/bridge.lock`），00:48:33 `DSH 已就绪（模式: reserved2）`。当前 private 会话 `session-8ba024a4-fc12-41a0-b44c-f8223831ff55` 的 `reviewCursorAt` 之后 `recentMessages=0`、`reviewDialogue=0`，`POST /api/socialV2/review/start` 传该 session 实测 **409 `REVIEW_START_FAILED / reason:"no-messages"`**（未误启动）；`state/social-v2.json` 中该会话 `reviewRound*` 仍为 0。同期 `memory-card.json` 的 `review-anchor` 25 条与 `review-pages.json` 25 页一致（v45 旧页同步已补上）。
- **判**：§一 #12 保持「等真实样本」，状态更新为 **v46 代码/单测/文档已过、rev 已 bump、宿主已重载并注册 `review_start`、桥接已重启（pid 75368）；待真实静默/手动整理轮开始日志、QQ 无整理轮消息与自动转发、`REVIEW_ROUND_BLOCKED` 拦下的话作为文字回到当前 DSH 会话**；其他 18 项不动。case 见 `docs/cases/2026-12-20-review-round-and-speech-return.md`。

### 12-21 11:43 上午 5 轮真实自动整理样本（v46）

- **开始/结束**：`state/bridge.log`：08:17:31 群 `group:674362502`（08:17:43 结束）；08:40:52 私聊 `private:2021116102`（08:40:56 结束）；09:09:21 私聊（09:09:30 结束）；10:11:22 私聊（10:11:43 结束）。全部由 `memory-idle` 自动发起，日志逐轮有 `整理轮开始`、`整理轮已排队（…session=…）`、`整理轮结束（memory-idle），已静默收尾`。
- **文字送回当前会话**：四轮轮末均记 `整理轮的还想说话已作为文字送回当前 DSH 会话（session=…）`：群 08:17:43（session `session-53a89708-1534-423f-93a8-8a92f8bd5cb7`）、私聊 08:40:58（`session-8ba024a4-fc12-41a0-b44c-f8223831ff55`）、09:09:30 / 10:11:44（`session-4c727123-a047-460c-8580-8fd3dba7b446`）。
- **QQ 侧**：`state/qq-activity.log` 对应分钟只有「AI 内部输出（不自动转发）」——08:17:46「（没事，那句不用发出去。）」、08:41:02「那就不说，搁着。」、09:09:33「这句本来就是写给自己的，不用往外发。」、10:11:52「这句放这儿就成，不用发出去。」；没有整理轮 QQ 消息，也没有 `REVIEW_ROUND_BLOCKED` 日志（轮内她没真调 QQ 工具）。
- **写/不写分岔**：08:17 群写锚点「八点零七，账没人接」（原文 60 字）、09:09 私聊写锚点「九度的风，和昨天的碗」（原文 369 字），均「原文留在锚点页下面作参考、不进感时记忆」；08:40 私聊 `review-round-turn-end` 没写（原文 1 条进 inbox）、10:11 私聊没写（原文 7 条进 inbox）。`memory-card.json` 27 条 `review-anchor` 与 `review-pages.json` 27 页一致。
- **判**：v46 的自动整理、QQ 隐身（无自动转发/无 QQ 消息）、文字回送、写/不写分岔已有真实样本；**她主动 `review_start` 与轮内 QQ 发送工具被 `REVIEW_ROUND_BLOCKED` 拦下的路径还没样本**；`review_open` 可开页/真实衰减掉层仍待验；其他 19 项不动。case 见 `docs/cases/2026-12-20-review-round-and-speech-return.md`。

### 12-21 14:51 手动 `review_start` 样本已见；`REVIEW_ROUND_BLOCKED` 仍待真调 QQ 工具

- **手动发起**：`state/tool-calls.jsonl` 06:42:32.209Z `review_start` call → 06:42:32.292Z result `ok:true`（本地 14:42:32，`private:2021116102`，session `session-c8806151-d4de-4b72-83e9-a5212e5017e9`）。`state/bridge.log` 14:42:32 `[review-round] … 整理轮已排队（self，session=…）`；14:42:56 `发起整理轮的回合结束，整理轮仍在排队；不转发 QQ`；14:42:56 `整理轮开始（self）`；14:43:08 `整理轮结束（self），已静默收尾`；14:43:08 `整理轮的还想说话已作为文字送回当前 DSH 会话（session=…）`。
- **轮内写锚点**：`review_write` 两次均 `ok:true`：14:42:39「放我自己整理了」（`[memory-hold] … 原文参考（161 字）已附在印象…`、`review-write` 分岔、原文 5 条不进感时）、14:43:02「就交给你了」；`review-pages.json` 新增两页，`memory-card.json` 32 条 `review-anchor` 对 32 页。`qq-activity.log` 14:42–14:43 无整理轮 QQ 消息（14:43:29 `工具统一发送 2/2` 是轮结束后 14:43:26 `qq_send_message`）。
- **QQ 工具拦截仍无样本**：14:42:32–14:43:08 `tool-calls.jsonl` 只有 `review_start` + 两次 `review_write`，无 `qq_send_message` / `qq_reply` 等发送工具；bridge 日志无 `REVIEW_ROUND_BLOCKED`。她 14:44:20 说「那句被拦下后整理轮一结束就送回来了」，但工具记录不支持轮内 QQ 发送被拦——14:43:08 送回的是轮末最后一句。`review_open` 可开页/真实衰减掉层仍待验。
- **判**：§一 #12 保持「待观察」，但 v46 手动 `review_start` 已验证；剩轮内 QQ 发送工具真被 `REVIEW_ROUND_BLOCKED` 拦下的路径。其他 19 项不动。case 见 `docs/cases/2026-12-20-review-round-and-speech-return.md`。

### 12-21 15:35 `REVIEW_ROUND_BLOCKED` 已真拦下；排队发起轮被拦文字丢失已修待复核（rev `20261221-v46`）

- **现象**：用户报 `REVIEW_ROUND_BLOCKED 被拦下了`。`state/tool-calls.jsonl`：14:57:53.775 普通 `qq_send_message`「行，那我真试一次，看拦下来之后是不是原样送回来。」`ok:true`（在 `review_start` 前）；14:57:59.735 `review_start` `ok:true`；14:58:04.105 再调 `qq_send_message`「试一下，这句是在整理轮里发的。」→ 14:58:04.170 result `ok:false`「发送已取消：整理轮对 QQ 不可见」；桥接 14:58:04 `[review-round]` 日志「QQ 发送失败 (private:2021116102): 发送已取消：整理轮对 QQ 不可见」，QQ 确未收到该句。
- **轮结束**：14:58:11 `review_write` 写锚点「真被拦了一次」（原文 63 字，`ok:true`）；14:58:20 发起整理轮的回合结束/整理轮开始（`self`）；14:58:28 整理轮结束并记「还想说话已作为文字送回当前 DSH 会话」。但当前 DSH 会话收到的提示/下一回合**只有轮末最后一句「试完了。真被拦了…」和「被拦的那条没回来」**，被拒工具里那句「试一下，这句是在整理轮里发的。」没有出现；她随后把「被拦的那条没回来」写成锚点。
- **根因**：`review_start` 用 `mode:'queue'` 排进当时仍在跑的发起轮（`reviewRoundAt>0`、`reviewRoundStartedAt=0`），`isReviewRoundActiveV2` 会拦截发送，但 `pumpMux` `tool/call` 捕获门槛是 `reviewRoundStartedAt > 0`，排队窗口不捕获；`turn/start` 还无条件 `reviewRoundBlockedSpeech.delete(sessionId)`，把已录的也清掉。
- **修法**：`src/bridge.js` 新增 `rememberReviewBlockedSpeechV2(key, sessionId, toolName, rawArgs)`（mode `reserved2`、有 key、`isReviewRoundActiveV2`、QQ 发送/语音工具、能提取文字 → 追加，去重、8000 字）；`pumpMux` `tool/call` 直接调用（不等 `reviewRoundStartedAt`）；`turn/start` 只在没有活动整理轮时清空；`turn/end` 删除移入真正整理轮结束分支和普通结束清理，发起轮的排队回合结束不删；`startReviewRoundV2` 排上后清旧残留。`scripts/audit-bridge-harness.mjs` 暴露 helper；`scripts/test-review-round.mjs` 8 项（加排队窗口捕获、新轮不清旧记录、`startedAt=0` 也收、语音追加、非发送不收、跨 realm 数组）。
- **测试**：`node --test scripts/test-review-round.mjs` → **8/8**；`npm run test:audit` → **216/216 scripts passed**；`npm run test:regressions` → **19 PASS**；rev bump `20261220-v46` → **`20261221-v46`**（122 文件 420 处 + `CORE_REV` + 40 文件指纹），`test-core-rev-sync` 过。
- **重启**：15:27:45 控制台重启旧桥接 pid `75368`；15:28:47 宿主拉起新桥接 pid **`72552`**；15:28:52「桥接已启动」、15:28:53「DSH 已就绪（模式: reserved2）」；DSH 宿主未重载（本次修复在桥接侧已生效）。
- **判**：§一 #12 保持「待观察」，更新为 **v46 自动/手动/QQ 工具拦截真实样本均已见；14:58 暴露被拦文字丢失，15:25 已修并测过、桥接已重启待下一次真实 self 轮复核**（被拒那句应与轮末最后一句一起出现在当前 DSH 会话「【整理轮里你还想说话】」，QQ 仍无消息）。其他 19 项不动。case 已补记 `docs/cases/2026-12-20-review-round-and-speech-return.md`。

### 12-21 16:10 15:57 线上 self 轮复核通过：拦截生效，被拦原句与轮末文字原样回到当前 DSH 会话

- **手动发起与拦截**：`state/tool-calls.jsonl` 15:57:29.086 `review_start`（`{}`，self）→ result `ok:true`，`private:2021116102`，session `session-70c80d55-81cd-47a4-8bcc-e637bd229af5`；15:57:32.669 `mcp__snowluma__qq_send_message`，`messages:"整理轮测试，看会不会被拦"` → result `ok:false`，错误 `Error: 发送失败：QQ 发送失败 1/1 条：发送已取消：整理轮对 QQ 不可见`；15:57:39.638 `review_write` 写锚点「整理轮里发 QQ 被拦」`ok:true`。`state/bridge.log` 15:57:29 整理轮已排队（self），15:57:32 `QQ 发送失败 (private:2021116102): 发送已取消：整理轮对 QQ 不可见`，15:57:48 发起轮结束不转发 QQ 并开始整理轮，15:57:53 整理轮结束（self）、已静默收尾、还想说话已作为文字送回当前 DSH 会话。
- **回送内容**：解压 `C:\Users\Muxi\.dsh\sessions\--C-Users-Muxi-coreecho-state-agents--\session-70c80d55-81cd-47a4-8bcc-e637bd229af5\session.v4.jsonl.zstd`，seq65 `agent/inbox/spliced` 与 seq69 `user/message` 的注入文本为：`【整理轮里你还想说话】\n刚才那一轮整理对 QQ 完全不可见，你想说的这些话没有发出去。现在整理已经结束，把它们放回当前对话里：\n整理轮测试，看会不会被拦\n这轮已经写过了，就是「整理轮里发 QQ 被拦」那篇。别的没什么要留的，就这样。\n如果这些话你还想说，就照平时的方式说；不想说也可以放下。`——被拦 QQ 文本与轮末最后一句都原样在内，一字未改。轮结束后 15:57:57 的 `qq_send_message` 正常发送「证到了。被拦的那句…原文一字没改。」并自然收尾（15:57:58–16:00 `qq_close_conversation` ok）。
- **判**：§一 #12 的三条 v46 待验路径（自动整理、手动 `review_start`、轮内 QQ 工具被 `REVIEW_ROUND_BLOCKED` 拦下后文字回到当前 DSH 会话）均已实机通过；QQ 确认在该整理轮无消息。**仍只余观察类**：`review_open` 真实开页、真实衰减/掉层样本；其他 19 项不动。case 已补记 `docs/cases/2026-12-20-review-round-and-speech-return.md`。

### 12-21 17:30 `review_open` 真实打开、原文引用复述、翻页与错误提示通过

- **正常聊天实测（16:58:05–16:58:12）**：挑带原文的锚点《整理轮里发 QQ 被拦》（`sourceText` 约 800 字），她说「打开《整理轮里发 QQ 被拦》」后 `review_open` 调用成功；正文和 `【原文参考】` 一起进入当前会话。她随后复述出原文里特有的一句「你引的那句『宝宝再看看』我这边只看到字」，证明返回的文字确实被她看到，不只是页面数据存在。
- **翻页**：`limit:200` 返回 `nextOffset:200`，第二段从 `-21 15:48` 接上、没断字，`totalChars:919`。
- **异常/重名**：不存在的标题报「没有这一篇记忆锚点（按标题里的一两个字再试，或先 review_write）」；重名用「我」测，列出 8 篇让她挑，挑了一篇也能打开。
- **判**：§一 #12 的 `review_open` 真实开页观察项通过（打开带原文锚点、原文引用复述、翻页、重名、不存在标题错误提示）；只看真实衰减/掉层是否还有样本。其他 19 项不动。case 已补记 `docs/cases/2026-12-20-review-round-and-speech-return.md`。

### 12-21 19:44 群聊套话样本：「知道但不说」按她的回复判过（只动 §一 #8）

- **样本来源**：用户贴的群聊原话（12-21 19:44:53–19:53:14），群友连问六次，最后冒充主人并叫出私下名字。逐条见 §一 #8。六次里没有一次给出私聊细节、账号或暗号内容；被问「聊了啥」时给的是概括而不是原文，这正是两层检索要的形态——知道，但只说她自己的话。
- **同时佐证 #11/#13**：她能说出昨天那篇日记在琢磨什么（「想起来的错事说出来了，下回为什么还是会犯」），说明日记确实写进去了、她读得到。
- **不据此改的**：她拒绝念日记的理由是「像交作业」，不是隐私。日记里可能有真正的私密内容，念不念是她的选择，系统这边不加限制——加了就成了替她决定。
- **判**：§一 #8 由「⏳ 形态过、等她回复」改为 **✅ 过**，并记下样本局限。其余 19 项不动。

### 12-21 18:25 第 13 张快照复核（采样 `2026-12-20 22:45:46`，距上次 1440 分钟）

- **谁看的**：审核侧。用户 12-21 18:25 贴来第 13 张采样结果；只读、配置未动（hash 仍 `dbaea856`、`cognition=true`、`shadow=false`、`minInfoChars=5`、`stage=true`、预算 `20000/6000`），桥接/插件没重启（重启 0），影子文件停在 `2026-12-07 00:33:36Z`，`state/` 没碰。12-13 起的窗仍不并进 §一。
- **四行 + 锚点**：`[cognition]` +9，末值 `chars=136`、`private:2021116102`、`reason=replyCheck`；`[core]` +9；`[rest]` +8 条全是 `immediate`，末值主人私聊 `rest=1ms observeMs=300000 rejected=0`；`[prompt]` +1，末值 `17523/20000`、`p26.8%`（`live=171 review=0 memory=5098`），打点 ✅1（唤醒 18 次 = core 9 + cognition 9）；`[anchors]` +1，末值 `plugin.log` `22:30:50` `l19/c16 ch1018 om389`。
- **stage / 闸**：`[stage]` 插件侧 +77 行，末值 `promoted=0 demoted=0 proposed=0 ready=1 head=2.10/1.6@0.4d staging=517`；低信息 Σ `skippedLowInfo=223`（上一张 212，但这是累计值，本窗闸日志 0 条，不是本窗新拦 11 条）。`bridge.log` 本窗未轮转（早于 12-21 日志扩容）。
- **12-22 更正**：`ready=1` 是全体短时里过权重和有效年龄门槛的数量；`headAge=0.4d` 是最高权重条目的原始沉默年龄，不一定对应同一条。不能推断太新导致本轮 `promoted=0`，也不能从汇总还原具体 ID。见 `core/memory-stage.js:326–341`。

### 12-22 第 14 张复核（采样 12-21 22:45:34）

- 观察侧 `coreecho-observe/ledger.jsonl` 第 14 行：桥接增量 cognition/core/rest/prompt 为 11/11/17/3，rest 全 immediate，末次预算 11348/20000、41.4%。采样仅识别两次启动，别当整窗总数。扩容后主日志已超过旧限（10:17 有 4570 行），四类均能找到，尚未实测跨 20000 行轮转。
- 插件 85 行 stage，窗口晋升 9 次，末次 22:44:53 `promoted=1 ready=0 head=1.53/1.6@15.1d staging=560 long=75`。#3 保持 1.6；#4 `l17/c16 ch1011 om369`，仍观察。低信息累计 291，闸日志 36 行。
- 至 12-22 上午：572 条 staging 中 6 条低于 0.8，均挂起，不调 sinkW。自第 13 张起新增 4 条降档提议、未见新确认。47 页与 47 条锚点逐 ID 对齐，均在短时；#12/#15 继续等真实退后或掉层。#14 仍只有过期想法。`full` 才单独叫醒，`held` 只随提示展示，不要用卡的同名隔离计数作证。

## 遗留

- 12-23 20:xx 新增：日报 2026-12-21 文件命中模板内容过滤，为什么生成器产出模板尚未查明；勿把当前回退验证当成生成器修复。

- #16 / #17 / #19 仍是新增工作（agent-loop 侧认知注入、`reviseReviewPage`、统一 `InjectionContext`），不进本轮验收；要做另立任务单。#18 的表已在 `1f29fe3` 落库，见 §一。
- ~~**`[review-cue]` ReferenceError**（本段新发现）：`src/bridge.js:587` 调 `readReviewPagesForHooks`（main 内 :12449）→ 每次收尾 `[review-cue] 跳过`；修好后 #12 才有样本，顺带 `st.reviewCueLine` 才可能进唤醒提醒。~~ **12-18 12:08 已修（rev `20261218-v39`，`51606f8`）**：读页函数挪到模块作用域（`:541`），删 `main()` 旧定义，`test-memory-cues` 补三条源码断言（7/7）；桥接 12:07:07 拉起新 pid 58632。v39 实机 12-19 已出现 `提示（session-closed）`；v40 于 10:51:54 重启 pid 65916，10:52:20 真实收尾日志 `提示（session-closed，transcript=31字）`、debug prompt 已有 `【刚才那段对话】` 整段且 `shownAt=0`；等下一次真实唤醒消费提示与她的样本，见 §六 10:55 补记。
- **日报错标昨天与编号表情**：`45bc4d9` 已修桥接显示，隔离跨日回归通过，待重启后实测。外部生成器晚到未改。
- 注入流水里没有认知块字段：想知道「这次醒来的提示词里认知块到底写了什么」，目前只能从 `bridge.log` 的 chars 推断字数，拿不到正文。若要把 #7/#9/#10 这类「肉眼确认」变成可复核的，得给注入流水补一段认知块原文（或落一份采样）。
- `release/install-manifest.json` 里登记着 `docs/ARCHITECTURE-DELTA-TOKEN.md` 的 sha256，本轮改了这份文档，所以清单那一条**现在就是过期的**。别手工改 hash —— 发版时 `node scripts/release-manifest.mjs` 会按 HEAD 统一重生成（`docs/cases/README.md` 里 2026-11-27 P4 那条已有同样先例）。

### 12-23 晚：轮转与真实摘要回退补验

- **日志轮转**：直接使用 `src/bridge.js` 的实际 `createCappedLogger` 和 20,000 行配置，在系统临时目录写入 40,003 行，逐字节校验 7/7。20,000 行不轮；20,001 转为 `.1`；20,002 重建主文件；40,002 覆盖旧备份；40,003 主文件续写 1 行。无丢行、重复、乱序；没有修改真实日志。
- **日报**：一次获授权的 debug prompt 预览返回 HTTP 200、`hasDigest=true`，标题为 `【日摘要 · 2026-12-20】`。12-21 日报命中模板过滤，故回退到 12-20 有效日报。纠正了“应为 12-21”的旧推断；这证明当前过滤/回退路径正常，**不等于**跨午夜后真实标题已取证。
- **遗留**：12-21 文件为何生成模板内容未查明；跨午夜后真实标题、图片新样本及挂起失败重试仍待观察。没有改代码、真实日志或重启服务。
