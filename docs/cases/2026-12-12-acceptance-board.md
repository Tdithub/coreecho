# 认知闭环验收看板（2026-12-12）

> 这是**看板**，不是案例复盘：它回答「19 张票现在各自落在哪、证据在哪一行、下一步等什么」。
> 结论看 §一；口径和证据看 §〇/§二；这两天该干什么看 §四；交接看 §六。
> 前一份相关文档是 [`2026-12-11-power-on-checklist.md`](2026-12-11-power-on-checklist.md)（通电检查单），两者口径冲突处**以本份为准**，理由见 §三。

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

| # | 验什么 | 报告口径 | 我实测到（13:15 复核，口径见 §〇） | 结论 |
| --- | --- | --- | --- | --- |
| 1 | 认知块通电 | 未开，最优先 | `[cognition]` 还在打，全在私聊：`12:01:04 chars=186 reason=private`、`12:52:11 chars=186 reason=replyCheck`、`13:11:10 chars=186 reason=private`；影子文件停在 12-07 08:33 | ✅ **已通电**，票已用掉。判据只能看这行字数——注入流水里没有正文（§三-4） |
| 2 | 低信息闸 | 开=5 | `minInfoChars:5`；`stats.skippedLowInfo` **3→5**（12:01:56 又拦 2 条）；留样 5 条，最新 `13:03:41 len=4` | ✅ **闸在干活**，留样能回看被拦原话 |
| 3 | `[stage] ready=N` 走势 | 待攒 | ready **3→2→1→0**，三次真提升：`11:01:45`（3→2，head 2.61→1.69）、`11:11:46`（2→1）、`11:15:46`（1→0，head 1.64）；headAge 0.2d、「差一点的 591 条」 | ✅ **已进 0~2 判断线内**，票 #3 可拍；但降 `longMinW` 的爆炸半径是 **591 条一起进闸** |
| 4 | `[anchors]` 密度 | 像一墙标题 | `lines=17 content=16`；chars 832→1035→1111→**1077**；omitted 826→**831**（`13:08:59`） | ⏳ **仍开**：content 顶在 16，omitted 还在涨（涨=在丢东西） |
| 5 | 预算 `[prompt]` | total≤12000、persona≤3000 | **首条真实样本 `12:52:11`**：`total=15790/20000 persona=29.7% live=211 review=0 memory=4238`；本机 `totalChars=20000 / personaMaxChars=6000` | ⚠ 判据要换算（§三-2）：拿 12000 量 15790 是纯误报 |
| 6 | 收尾 `[rest]` verdict | immediate | `12:02:23` / `12:52:17` / `13:07:44` 三条全 `verdict=immediate observeMs=300000`；`rejected=1` 是**历史连续被拦数**，不是本次被拒（§三-5） | ✅ 收尾没被拖住；读到 `rejected=1` 别当故障 |
| 7 | 认人第一梯队 | 待肉眼 | 需要一段私聊提示词 | ⏳ 要样本 |
| 8 | 「知道但不说」私密组 | 待重验（刚修 bug） | 重启后**零次私聊注入**；注入流水最后一条是群聊、`privateGroup=0` | ⏳ **现在验不了** |
| 9 | 两类锚点分组 | 待肉眼 | 同上 | ⏳ 要样本 |
| 10 | 钩子时间格式 | 待肉眼 | 同上 | ⏳ 要样本 |
| 11 | correct_memory 入口 | 待重启后确认 | `已注册 correct_memory / recall_correction（第四支笔）`，plugin.log 末尾 `01:46:57Z` | ✅ 已注册；她还没真调过 |
| 12 | 会话整理提示 | 待观察 | 还没触发过会话收尾 | ⏳ 等一次收尾 |
| 13 | 日记跨天提示 | 待观察 | `diary-nudge.log` 12-10、12-11 都是「今天的日记已写，不打扰」 | ⏳ 14:40 才到点 |
| 14 | working memory 注入 | PC 已接 | 本机配置里没有 `pendingThoughts` 键（走默认） | ⏳ 无样本 |
| 15 | anchor-retire 退后/复活 | 待观察 | 没有掉层事件，日志只有行数、看不见退后和复活 | ⏳ 无样本 |
| 16 | agent-loop 侧认知注入 | 未做 | cognize 只做检索、不出注入块 | ⬜ 新增工作 |
| 17 | 整理稿改写 `reviseReviewPage` | 未做 | 她能改记忆，还不能改整理稿 | ⬜ 新增工作 |
| 18 | 情绪五件「谁算谁的」表 | 未做 | 谈过，没落 | ⬜ 新增工作 |
| 19 | 统一 `InjectionContext` | 未做 | 三把钥匙仍各自解场景 | ⬜ 新增工作 |

**一句话**（13:15 复核后）：19 张票里 **3 张已落地**（#1 认知块真在打、#2 闸在拦、#11 入口已注册待她真用）、**2 张判据已到线**（#3 可拍板 `longMinW`、#6 收尾形态确认为 `immediate`）、**1 张仍开**（#4 锚点还是一墙 16 条）、**1 张只是判据要换算**（#5）、**8 张等样本**（#7/#8/#9/#10/#12/#13/#14/#15）、**4 张是新增工作**（#16–19）。报告「认知块未开」是读错配置，不是真的没开。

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

## 遗留

- 16–19 是新增工作（agent-loop 侧认知注入、`reviseReviewPage`、情绪五件归属表、统一 `InjectionContext`），不进本看板验收口径；要做另立任务单。
- 注入流水里没有认知块字段：想知道「这次醒来的提示词里认知块到底写了什么」，目前只能从 `bridge.log` 的 chars 推断字数，拿不到正文。若要把 #7/#9/#10 这类「肉眼确认」变成可复核的，得给注入流水补一段认知块原文（或落一份采样）。
- `release/install-manifest.json` 里登记着 `docs/ARCHITECTURE-DELTA-TOKEN.md` 的 sha256，本轮改了这份文档，所以清单那一条**现在就是过期的**。别手工改 hash —— 发版时 `node scripts/release-manifest.mjs` 会按 HEAD 统一重生成（`docs/cases/README.md` 里 2026-11-27 P4 那条已有同样先例）。
