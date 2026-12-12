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
- 插件日志：`logs/plugin.log`
- 注入流水：`..\.dsh\coreecho\characters\char-mw5te5m9\memory\memory-injection-log.jsonl`
- 闸留样：`..\.dsh\coreecho\memory\low-info-skipped.jsonl`
- 认知影子：`..\.dsh\coreecho\cognition-shadow.jsonl`
- 提示日志：`logs/diary-nudge.log`、`logs/curiosity-nudge.log`

## 一 19 项总表

| # | 验什么 | 报告口径 | 我实测到（截至 10:17） | 结论 |
| --- | --- | --- | --- | --- |
| 1 | 认知块通电 | 未开，最优先 | `[cognition]` 今日 **14 条**，最新 `09:26:15 chars=186`；影子文件 mtime 停在 12-07 08:33（= 已 fire，不是 shadow）；配置 `enabled:true / shadow:false` | ✅ **已通电**，票已用掉 |
| 2 | 低信息闸 | 开=5 | `minInfoChars:5` 确认；留样 `low-info-skipped.jsonl` 110 字节；`81c023d` 刚修「插件壳返回对象漏了 skippedLowInfo → 计数永远不响」 | ⏳ 等重启后计数开始动 |
| 3 | `[stage] ready=N` 走势 | 待攒 | 窗口才十几分钟 | ⏳ 等窗口 |
| 4 | `[anchors]` 密度 | 像一墙标题 | `lines=17 content=16 chars=832 pages=0 records=16 omitted=826` | ⏳ 形状未变：content 顶在 16 上限 |
| 5 | 预算 `[prompt]` | total≤12000、persona≤3000 | 本机实读 `totalChars=20000 / personaMaxChars=6000`；12000/3000 是 **core 默认**口径 | ⚠ 判据要换算（§三-2） |
| 6 | 收尾 `[rest]` verdict | immediate | 窗口太短 | ⏳ 等窗口 |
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

**一句话**：19 张票里 **2 张已落地**（#1 已通电、#11 已注册待她真用）、**12 张在等样本**、**1 张只是判据要换算**（#5）、**4 张是新增工作**（#16–19）。报告「认知块未开」是读错配置，不是真的没开。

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

注入流水 `memory-injection-log.jsonl` 最后一条（ts `2026-12-12T01:30:14Z`）：
`key=group:616202223`、`surfaced=30`、`layered=6`、`privateGroup=0`、`chars=2973`。全文搜「认知」**0 命中**——注入流水里没有认知块字样，想看认知块的字得看 `bridge.log` 的 chars 和真机提示词本身。

## 三 两处口径更正 + 一处判据提醒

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

`src/bridge.js:14184` 那条 `log()` 带 10 分钟节流。所以「半小时没新行」不等于没注入，只是节流窗口内。评估认知效果**不要数行数**，要看真机提示词里【认知】那一段的字和语气。

## 四 这两天该干什么（观测窗口纪律）

窗口从 10:13:46 起算，现在才十几分钟。**每次重启都把窗口清零，而 `[stage]`、`[prompt]`、`[rest]`、低信息闸计数全是要连续几天才有意义的量。** 所以到 12-14 之前：

1. **不改配置**（`~/.dsh/coreecho/config.json` 一个字都别动）——改一次，前面攒的语义就换了口径；
2. **不重启 bridge**——重启即清零，包括认知块的 A/B 观察；
3. **不强开 `[cognition]` 的 debug**——`reason=debug` 会走调试分支，看到的不是日常路径；
4. 想推进就做**只读**的事：抓一段私聊提示词给 #7/#9/#10、抓 `[stage] ready` 和 `[prompt]` 的原始行。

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

## 遗留

- 16–19 是新增工作（agent-loop 侧认知注入、`reviseReviewPage`、情绪五件归属表、统一 `InjectionContext`），不进本看板验收口径；要做另立任务单。
- 注入流水里没有认知块字段：想知道「这次醒来的提示词里认知块到底写了什么」，目前只能从 `bridge.log` 的 chars 推断字数，拿不到正文。若要把 #7/#9/#10 这类「肉眼确认」变成可复核的，得给注入流水补一段认知块原文（或落一份采样）。
- `release/install-manifest.json` 里登记着 `docs/ARCHITECTURE-DELTA-TOKEN.md` 的 sha256，本轮改了这份文档，所以清单那一条**现在就是过期的**。别手工改 hash —— 发版时 `node scripts/release-manifest.mjs` 会按 HEAD 统一重生成（`docs/cases/README.md` 里 2026-11-27 P4 那条已有同样先例）。
