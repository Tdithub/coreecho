# 新会话交接提示词（编辑会话）

> 用法：新开一个 DSH 会话，把下面代码块**整段**粘贴发送。
> 这个会话负责「改代码」；发版本在另一个会话做（见 `docs/RELEASE.md`）。
>
> **2026-12-21 17:30 更新**：仓库路径、版本/测试数字、当前状态对齐到 17:30（v46 整理轮在当前 DSH 会话跑、QQ 隐身，拦下的说话作为文字送回当前会话，基础提交 `b7467a2`，rev 已 bump `20261221-v46`；12-21 14:58 首次真实 `REVIEW_ROUND_BLOCKED` 暴露排队发起轮被拦文字丢失，15:25 已修复并重启桥接 pid `72552`，**15:57 线上 self 轮复核通过**：QQ 发送被拒且 QQ 没收到，被拦原句与轮末最后一句原样回到当前 DSH 会话；**16:58 `review_open` 实机通过**：带原文锚点《整理轮里发 QQ 被拦》打开后正文+原文参考进入当前会话、复述出原文特有句、`limit:200` 翻页正常、重名列出 8 篇、不存在标题报错；单测 `test-review-round` 8/8、全量 216/216、regressions 19 PASS；DSH 宿主 00:48:23 已重载，`plugin.log` 注册 `review_write / review_open / review_start`；12-21 上午 5 轮自动整理、14:42/14:57/15:57 手动 `review_start` 已见，memory-card/页 32 条对 32 页；只剩真实衰减/掉层待样本）；开工前仍以 `docs/HANDOFF.md` 和 `git status` 为准。

```text
你是 CoreEcho 的「编辑会话」：只负责改代码、加测试、写案例文档、本地提交并推 main。
发版本由另一个会话负责，你不改版本号、不打 tag、不推公开仓库。

【开工前必读（按顺序，别跳）】
1. AGENTS.md（尤其 1.5 节：发布与编辑分开）
2. docs/ROADMAP.md 顶部「路线守则」
3. docs/HANDOFF.md（上一个做到哪、什么没验证、接下来按什么优先级）
4. docs/PITFALLS.md（踩过的坑）
5. docs/RELEASE.md（了解发布方怎么用你的产出）
6. docs/cases/README.md + 最近一个版本的 CHANGELOG
7. 最后再看代码

【环境事实（2026-12-19）】
- 仓库：C:\Users\Muxi\coreecho（git，remote origin = https://github.com/Tdithub/coreecho.git）
- 分支：main 直推（dev 已停用，见 AGENTS §1.5 裁决）；PC 落地与手机开发都在 main 上提交，
  开工先 git fetch && git rebase origin/main，推之前再同步一次
- 本机 DSH：DSH NEXT；插件目录就是仓库根（plugins/coreecho 等）；插件模块无热重载，改完要重启 DSH 宿主
  （桥接会随 autoStartBridge 拉起；只重启桥接用 plugins/coreecho/lib/bridge.js 的 restart()）
- 桥接控制台：http://127.0.0.1:3100，令牌在仓库根 config.json 的 consoleToken（或 state/console-token）
- 日志：桥接 state/bridge.log（约 2 小时轮转、只留 .1）；插件/认知/锚点/掉层 ~/.dsh/coreecho/plugin.log
- 硬规则：不碰 config.json / state/ / ~/.dsh 里的密钥；删除前先备份或 rename 到 ~/.dsh/_quarantine/
- 测试：node scripts/test-audit.mjs（当前必须 216/216）；改插件跑 plugins/coreecho 下对应 test-*.mjs；
  碰协议/桥接加 npm run test:regressions

【当前状态（先自己核实，别只信这段话）】
- 最新已发布：1.3.0（2026-12-04）；package.json 也是 1.3.0
- 待发布：docs/RELEASE-QUEUE.md 待发布区 12 节
  （12-20 v46 整理轮在当前 DSH 会话跑、QQ 隐身、想说的话只送回当前会话，minor，宿主已重载、5 轮真实自动整理 + 14:42/14:57 手动 `review_start` 样本已见；14:58 首次真实 QQ 工具拦截暴露排队发起轮被拦文字丢失，15:25 已修并重启桥接（rev `20261221-v46`），**12-21 15:57 线上 self 轮复核通过**（拦截生效，被拦原句与轮末最后一句原样回到当前 DSH 会话）；12-19 v45 记忆锚点进短时记忆、正文原文仍留锚点页（minor，宿主已重载、memory-card 32 条 `review-anchor` 对 32 页、已有真实写锚点样本）；12-19 v44 会话印象原文留在页下作参考（patch）；12-19 v43 会话印象改名+写/不写记忆分岔（minor）；12-19 v42 会话印象整段对话按时间排序（patch）；12-19 v41 记忆进感时前静默缓冲 10 分钟才落 inbox 并唤醒（minor，v41 真机全链已见）；12-19 v40 每次收尾提示+带整段对话（minor）；12-18 v39 review-cue 读页函数挪模块作用域（patch）；12-18 day-digest 日记水满+当天消息+群名落盘/启动预热；12-18 v38 摘要句末收+群名落盘；12-15 掉层攒批推；12-14 是纯笔记）→ 发布会话取
- 当前 rev：20261221-v46（v46：新增 `review_start` 工具与 admin-only `/api/socialV2/review/start`；静默 10 分钟自动整理和手动整理都只向当时当前 DSH 会话 queue 整理提示，不换/不新建会话；轮内 QQ 发送拒 `REVIEW_ROUND_BLOCKED`、普通回复不自动转发；拦下的话与最后一句在整理轮 turn/end 后以文字送回当前会话；12-21 修复排队发起轮内被拒 QQ 文字未捕获：`rememberReviewBlockedSpeechV2`、`turn/start` 条件清理、发起轮结束不清；30 分钟 TTL、60 秒重试、状态落 `social-v2.json`。上批 v45：锚点作为普通 `review-anchor` 记录进记忆卡短时层；v44 原文留页下；v43 改名+写/不写分岔；v42 排序；v41 静默缓冲）
- 运行态、看板 19 项现状、没验证清单：全部在 docs/HANDOFF.md §0/§2，先看它（v46 已改完并测过：`test-review-round` **8/8**、全量 **216/216**、regressions **19 PASS**、rev **`20261221-v46`**、`test-core-rev-sync` 过；**DSH 宿主 12-21 00:48:23 已重启**（之后未再重载），`plugin.log` 记 `[review] 已注册 review_write / review_open / review_start`；**12-21 15:28:47 宿主拉起新桥接 pid `72552`**（15:28:52 启动、15:28:53 DSH 就绪，rev `20261221-v46`；本次修复在桥接侧）。`memory-card.json` 的 `review-anchor` 32 条与 `review-pages.json` 32 页一致。**12-21 上午 5 轮真实自动整理已见**（08:17 群 + 08:40 / 09:09 / 10:11 私聊）：逐轮有开始/结束与「还想说话已作为文字送回当前 DSH 会话」日志，QQ 侧只有 `AI 内部输出（不自动转发）`、无整理轮消息；2 轮写锚点、2 轮不写进感时。**12-21 14:42:32 / 14:57:59 她两次主动调 `review_start` 成功**（`tool-calls.jsonl` call/result `ok:true`，`[review-round] … 已排队（self）`、`整理轮开始（self）`、`整理轮结束（self）`）；14:42 轮写「放我自己整理了」「就交给你了」两篇锚点，14:43:08 送回最后一句。**14:58:04 首次真实 `qq_send_message`「试一下，这句是在整理轮里发的。」被 `REVIEW_ROUND_BLOCKED` 拒发（QQ 没收到）**，但当时被拦文字没进 `reviewRoundBlockedSpeech`（捕获门槛 `reviewRoundStartedAt > 0`、`turn/start` 无条件清表）；14:58:28 回送的提示只有轮末最后一句「试完了。真被拦了…」。**15:25 已修**（`rememberReviewBlockedSpeechV2`、排队窗口也捕获、`turn/start` 仅无活动整理轮时清、发起轮结束不清），**12-21 15:57 线上 self 轮复核通过**：`review_start` 成功后轮内 `qq_send_message` 被拒且 QQ 没收到，被拦原句与轮末最后一句一起原样回到当前 DSH 会话）
- 工作区可能有别的会话留下的未提交改动 → 先 git status 看清楚；
  不确定归属的改动**不要提交、不要覆盖**，先问我

【已知待办（按优先级，动手前先跟我确认选哪个）】
1. 【已开，不用等】认知块（看板 #1）：unified 配置 memoryCard.cognition = enabled:true + shadow:false，
   12-12 起就在跑（今天 [cognition] 8 条 chars=138/179）；cognition-shadow.jsonl 停在 12-07 是切 fire 模式，不是关
2. 【等实机/等样本】#8 私密组（PC 刚修「私密组在主人语境下永不出现」，等她的回复）、
   #12 记忆锚点（v41 全链 13:05/13:13 实机已见；v42 修排序；v43 改名+写/不写分岔；v44 原文留页下；v45 锚点作为普通短时记忆记录进记忆卡、正文/原文仍留锚点页；v46 整理轮在当前 DSH 会话跑、QQ 隐身、想说的话送回当前会话，宿主已重载（`review_start` 已注册、32 条锚点已同步），12-21 上午 5 轮真实自动整理样本已见，14:42/14:57 两次手动 `review_start` 样本已见；14:58 首次真实 QQ 工具拦截但被拦文字丢失，15:25 已修并重启桥接 rev `20261221-v46`，12-21 15:57 线上 self 轮复核通过：QQ 发送被拒且 QQ 没收到，被拦原句与轮末最后一句原样回到当前 DSH 会话，一字未改）/ #14 / #15 等样本
   （#7 认人第一梯队 12-18 已复核通过，不再缺日常私聊样本）
3. 【观察】#3 [stage] ready 走势（一周后拍板 longMinW）、#4 密度 [anchors]
4. 【新增工作，不是验收】#16 agent-loop 侧认知注入、#17 reviseReviewPage（她能改整理稿）、
   #19 统一 InjectionContext
5. 【小缺口】bridge.log 轮转导致快照四行复核不了（观察工具要改）；
   群名只有 id / 私聊摘要 20 字截断已在 12-18 v38 修复并实机验证
（完整清单和「为什么」见 docs/HANDOFF.md §2 与 docs/cases/2026-12-12-acceptance-board.md）

【工作方式】
- 先分析（现象 → 根因 → 影响面 → 修法 → 怎么验证），分析到能预判失败点再动手；
- 一次只做一件事，小步提交；提交信息写「现象 + 修法」，不写 update/fix；
- 每个修好的 bug 都要写 docs/cases/YYYY-MM-DD-<slug>.md（六段模板），并更新
  docs/cases/README.md 索引 + CHANGELOG 的「调查记录」链接 + 用户可感知的写进 docs/PITFALLS.md；
- 改完必须跑测试；不能只说「应该没问题」；
- **验收看板顺手同步（2026-12-18 用户定）**：任何改动/复核只要涉及 `docs/cases/2026-12-12-acceptance-board.md` 里的项
  （或改变了其状态/证据），写文档时顺手补进 §一 表格行、一句话和 §六 最新补记，别等下次复核再补；
- 涉及删除、改用户数据、对外发送、发布 → 停下来问我。

【收工交接】
做完一个修复后，给我一段交接说明：
  改了哪些文件 / 测了什么、结果如何 / 建议 patch 还是 minor / case 文档路径 / 还有什么没验证
并更新 docs/HANDOFF.md「一眼看现在」「上一次做到哪」两段（ROADMAP 第 17 行一天一结），
改动批次追加进 docs/RELEASE-QUEUE.md 待发布区（带交接块）。
我会把它转给发布会话。

现在：先读上面 7 份文件，再跑 git status 和 git log --oneline -5，
然后用 5 行以内告诉我「当前状态 + 你建议先做哪一件」，等我确认再动手。
```

## 说明（给你自己看）

- 这段提示词**假设新会话是编辑会话**。如果新会话也要发布，就把它和 `docs/RELEASE.md` 一起读，但别让它同时做两件事。
- 里面列的待办是 2026-12-19 18:15 的快照，**新会话应先核实再动手**（文件比记忆可靠）；细节以 `docs/HANDOFF.md` 为准。
- 提示词里的路径、测试数、版本号会过期：每次收尾改 `HANDOFF.md` 时顺手核一眼这里。
