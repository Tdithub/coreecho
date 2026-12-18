# HANDOFF.md — 交接本（上一个会话做到哪、什么还没验证）

> **什么时候读**：每次开工，读完 `ROADMAP.md` 顶部后读这一页（AGENTS §0 第 2 步）。
> **什么时候写**：会话收尾时改「一眼看现在」和「上一次做到哪」两段（ROADMAP 第 17 行「一天一结」）。
> 这里只记**当前状态和没验证的事**；为什么这么改、踩了什么坑在 `PITFALLS.md` / `docs/cases/`，别在这里复述。
> **验收看板顺手同步（2026-12-18 用户定）**：任何改动/复核只要涉及 `docs/cases/2026-12-12-acceptance-board.md` 的项（或改变其状态/证据），收尾写文档时顺手补掉，不等下次快照。
> 时间一律本地时间（Asia/Shanghai）。快照过期就重核，别把「我记得」当事实。

---

## 0. 一眼看现在（快照：2026-12-18 12:10）

| 项 | 现状 |
| --- | --- |
| 仓库 | `C:\Users\Muxi\coreecho`，分支 `main`，HEAD = `51606f8`（12:08 v39 代码提交；文档紧随其后，以 `git log -1` 为准）。两侧都直推 main，开工先 `git fetch && git rebase origin/main` |
| 运行态 | DSH 宿主（DSH NEXT.exe）10:18:38 重启；桥接 12:05:20 控制台重启后由 `autoStartBridge` 12:07:07 拉起（`state/bridge.lock` = `58632`，控制台 `127.0.0.1:3100`，rev `20261218-v39`） |
| 代码版本 | rev **`20261218-v39`**（v39 批次：`readReviewPagesForHooks` 从 `main()` 挪到模块作用域，修 `[review-cue]` ReferenceError；`armReviewCueV2` 收尾提醒恢复；含 `test-memory-cues` 三条源码断言。v38 的摘要句末收/群名落盘仍在） |
| 配置 | 认知块**已开**：unified `memoryCard.cognition` = `{enabled:true, shadow:false}`（12-12 起通电，`[cognition]` 今天已有 8 条、`chars=138/179`）；`cognition-shadow.jsonl` 停在 12-07 08:33:36 是切到 fire 模式后不再写 shadow，不是关。桥接读仓库根 `config.json`（`consoleToken` 在里面）；`~/.dsh/coreecho/config.json`（junction → `~/.dsh/surfcore/config.json`，12-12 23:57:10，sha256 前 8 位 `1b2901c7`）是 unified 那份 |
| 测试 | `node scripts/test-audit.mjs` → **215/215**；`test-memory-cues` 7/7、`test-day-digest` / `test-group-name-persist`（8 条）/ `test-core-rev-sync` 全过 |
| 待发布 | `docs/RELEASE-QUEUE.md` 待发布区 4 节：**12-18 v39**（review-cue 作用域修复，建议 patch，交接块已补）、**12-18 v38**（日记水满 + 当天消息 + 群名落盘，交接块已补）、**12-15**（掉层攒批推，交接块已补）、**12-14**（sinkW 再校，纯笔记，先不改数）。发布会话从那里取，版本号只在发布会话定、发版前问用户 |
| 最该顺手看的一件事 | `[review-cue]` 修好后**等下一次真实收尾日志**确认（应为 `提示（…）` 或 `不提示（already-reviewed/…）`，不再是 `跳过：readReviewPagesForHooks is not defined`）；之后再看 #12 她的样本。下一个新发现是【昨天】行滞后一天（12-18 读到 12-16），见看板「第 11 张快照」与 12:10 补记 |

---

## 1. 上一次交接（2026-12-18 上午 / 中午）做到哪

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

### 2.1 等下一次唤醒 / 第 11 张快照（谁先到谁看，不用专门跑）

- **下一次真实收尾的 `[review-cue]` 日志**（v39 修好后第一条）：查 `state/bridge.log` 的 `[review-cue]`，应为 `提示（…）` 或 `不提示（already-reviewed/…）`，不再是 `跳过：readReviewPagesForHooks is not defined`。这条过了，#12 才算「提醒真的挂上了」，还差她写一篇新整理稿。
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
- **等样本**：#14 working memory `pendingThoughts` 进注入（唯一一条 12-12 已过期，`pruned`）、#15 anchor-retire 退后/复活（1 篇始终 active）；**#12 会话整理**：12-17 早上起收尾提醒被 `[review-cue] 跳过：readReviewPagesForHooks is not defined` 挡住（模块级 `armReviewCueV2` 调了 `main()` 里的读页函数），**12-18 12:08 rev `20261218-v39` 已修**（函数挪到模块作用域，`test-memory-cues` 7/7）；现改为「bug 已修、等下一次真实收尾日志与她的样本」，`[review]` 修前全 0，未提前判通过。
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
