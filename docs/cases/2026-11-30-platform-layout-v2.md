# 平台排版 v2：平台板块只做连接状态，聚合启停并入「扩展」板块

## 现象

- 用户原话（m04347）：「我先考虑考虑，qq和b站可以连在一起，现在 coreecho 平台启动功能有点太繁琐了，
  重复的东西很多需要重新排版，一键启动那排可以砍掉，其他的并入扩展，点扩展加一个启动按钮，
  其他功能点开详细页面进行设置」。
- 定案问答（m04360）：「一键启动那排」= **真删整张卡**，但语音/向量挪去自己的页（不是收缩成折叠）；
  本轮范围**只做平台板块排版**，B站 的功能一个不碰。
- 复现（改前）：打开「平台」板块，一屏之内有四条路径能干同一件事——
  ① 整张「启动」卡（`OverviewTab.js:256-348`，92 行，占该页 382 行的四分之一）；
  ② QQ 桥接卡上的 启动/重启/停止 三钮（:235-238）；
  ③ 「平台接入」注册表卡上的「打开 X 详设 →」（拆分 P3-B 时加的）；
  ④ 两枚「去 QQ/B站 页改启动开关」（:326/:330）——把用户支使去改开关，而开关就在 ① 这张卡里。
- 影响面：纯 UI 组织问题，不丢数据、不涉及密钥、不花钱。但 ① 里藏着**全仓唯一的**「加载 QQ 账号」
  modal 与 `hideConsoles`/`startupNotify` 两个勾，删卡前必须先确认它们的去处。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH 0.2.1-rc.2（GUI http://127.0.0.1:61242） |
| CoreEcho 版本 | 0.1.0（沙盒分支 `bili-cut`，基点 `dev@ecc115c`） |
| 安装方式 | junction（`%USERPROFILE%\.dsh\plugins\{coreecho,coreecho-qq,coreecho-bili}`） |
| 其它相关版本 | 三个 bundle 各自 `lib/client.js`；node 24.12.0 |

## 根因

- 代码位置：`plugins/coreecho/client-src/tabs/OverviewTab.js`（启动卡 + 手写渠道卡）、
  `tabs/ToolDependencies.js`（平台三卡 + SnowLuma 安装）、`client-src/index.js` 的 `NAV`。
- 问题链条：IA v5 把「平台」板块定成「只显示连接状态」，但**只做了减法的一半**——
  把渠道详设搬进独立 bundle（P2-2c/P3-B）之后，平台板块里剩下的仍然是「连接状态 + 聚合启停 +
  工具依赖 + 安全提醒列表」四样混在一页；拆分又把注册表卡加了一层启停入口。于是同一件事
  有三个落点，而且 ① 那张卡的勾选组（QQ/B站/语音/向量）跨越了「渠道」与「本体引擎」两种语义。
- 为什么之前没发现：验收脚本一直**断言旧形状存在**（`ui-tabs.mjs` 钉 `startCard: h4s==='启动'`、
  `launchBtn: '一键启动 CoreEcho'`、契约钉 `voiceBranch`/`语音分支`/`去 X 页改启动开关`），
  所以重复越长越「绿」。门禁只保证不回退，不保证不臃肿。

## 完整逻辑（给用户看的那一遍）

- **链路**：改的全是客户端（三个 `lib/client.js` 产物）。启停动作的后端一个没动——
  `POST /dsh-coreecho/api/bridge` 的 action 分支（`lib/index.js:3453 start` / `:3461 start-qq` /
  `:3477 start-bili` / `:3491 start-selected` / `:3495 stop-selected` / `:3499 start-all` /
  `:3557 stop` / `:3558 restart`）、`startComponent`（:3289-3376）、`stopComponent`（:3378-3431）、
  `runLaunchAction`（:3433-3446）全部照旧。上游是 `store.js` 的三切片草稿，下游是宿主写盘。
- **机制**：
  - 聚合启动为什么走 `start-selected` 而不是 `start-all`：`start-all` 在 :3511 调
    `launchSnowLuma()` **不传 `hideConsoles`**（签名 `:2745` 默认 false）→ 「隐藏命令行黑框」
    在那条路上是死的；`start-selected` 经 `runLaunchAction`（:3442）把 body 透传给
    `startComponent` → `opts.hideConsoles` 真生效（:3330）。
  - 为什么语音/向量从勾选组里消失却不丢能力：它们的启停入口本来就在自己页里——
    `VoiceTab.js:315-329`（`runningId` + `/voice/packs/activate|stop`）、
    `cards/embedding-pack.js:262-263`（测试服务/停止运行时）、`:279-280`（packLine 的
    onStart/onStop）、`:305`/`:332`（一键启动 runtime + 本地模型/云端服务商）。
    我曾对用户说过「只有启动卡这一条路径能启动语音/向量」，**那句是错的**，本轮实测订正。
  - 向量的两态为什么要分开显示：runtime 在不在跑（进程）与记忆读不读它（`unified.memory.mode`）
    是两件事。`embedding-pack` 的 oneClickLocal/oneClickCloud 与「停止运行时」**不写 `memory.mode`**，
    只有宿主的 `startComponent('vector')`（:3314）/`stopComponent`（:3382）才两步一起做。
    前端唯一能写 `memory.mode` 的路径是「记忆方式 → 当前使用」下拉（`MemoryTab.js:173-186`），
    而那走的是 **store 草稿**（未保存不落盘）→ 在面板里代写只会把改动塞进草稿、制造「已生效」的错觉。
    所以决定不代写，改成平台卡如实显示「向量 runtime」+「记忆读取方式」两行，
    并且 `MemoryTab.js:207` 已有 warnbox 说明叙事模式下向量不读取。
  - 「安全提醒」列表卡为什么能整张删：它和右上角铃铛是**同一份 `/gate-events` 数据**
    （`panel/NotificationBell.js:7` 注释「数据源与接口一字未改」、`:69` 同款请求、`:93` 同款 15s 轮询）。
    但打断式 `GateAlertModal`（L2/L3）**只在概览**，铃铛里没有 → 列表删、弹窗留、补一句指路 hint。
  - B站 卡为什么不放「刷新 B站记忆」：`MemoryTab.js:271` 已经有同一个 `/memory` 的 `refresh-bili`
    （后端 :1762 与 :3613 两处接），概览那是第三遍。
- **爆炸半径**：1 个进程（DSH 宿主）× 3 个读者（三个面板产物）× 报错=1 → 低分。
  碰不到用户数据与密钥；唯一「花钱」相关的是 B站 生物钟开关的**显示**，不是它的启停。
- **取舍**：
  - 方案 A（收缩启动卡成折叠）：成本低，但 ①②③④ 四条重复路径一条没少 → 否。
  - 方案 B（本轮采纳）：平台板块 = 纯连接状态，聚合启停并入扩展板块 → 用户要的「其他的并入扩展」
    与「点扩展加一个启动按钮」正好对上，且平台板块回到 IA v5 注释里写的原意。
  - 方案 C（把聚合启停也搬进各渠道详设）：更彻底，但「一键」就没有意义了，且要动后端 → 否。
- **生效与重启**：三个 bundle 的 `lib/client.js` 由宿主在插件加载时读一次 →
  junction 换向不会让运行中的宿主重读（PITFALLS #129），必须 `plugin_manager set_bundle`
  停用再启用。后端零改动，桥接不需要重启。

## 修法

- 改了什么（关键片段）：
  1. `tabs/OverviewTab.js` 382 → 190 行：删整张启动卡、删手写渠道卡、删安全提醒列表卡、
     删两枚指路钮与 9 个视图态；新增注册表驱动的 `platformRow(pl)`（从 `ToolDependencies.js` 搬来并加强：
     QQ 卡带 端口/PID/模式/启动开关 + 启动·重启·停止 三钮，开关关时 `disabled` + `title` 指路，
     because 后端 :3454/:3559 会 409；B站 卡带 启动开关/生物钟/记忆简报/隐私复检）、「本体引擎」卡、
     「全局层」卡加一行「聚合启停 在「扩展」板块」。
  2. `tabs/ToolDependencies.js` 194 → 300 行：启动组整体搬入（`launchSel` 只剩 `{qq,bili}`）、
     SnowLuma 安装卡留下、平台三卡搬走、「扩展与平台」卡改成「去平台页 →」。
  3. `client-src/index.js`：`NAV.platforms.sections = ["overview"]`、
     `NAV.extensions.sections = ["tool-deps","extensions"]`，`PAGE_META` 两条副标题同步。
  4. `plugins/coreecho-ui/kit/shared-cards.js` 的 `PlatformStartCard`：
     「当前：未运行；可在「概览」点单平台启动或「一键启动」」按平台分叉（B站 从来没有单平台启动钮：
     宿主有 `start-bili` 动作，全仓没有前端调用点）。kit 被三份 esbuild 各打一份 → 三个 bundle 全重建。
  5. **修掉一条自己引入的真回归**：基线的停止路径写死 `["qq","bili","voice","vector"]`（不看勾选），
     我第一版缩成 `["qq","bili"]` → 点「一键停止」会把语音与向量留在跑着的状态。改回全四项 +
     长 hint 补「但「一键停止」会把它们一起停掉（停止不看勾选项，永远是全部）」。
     这条是**写门禁时才发现的**（`test-platform-start-host.mjs:118` 钉了停止覆盖面）。
- 为什么选这个方案：见上面取舍 B。更简单的方案（只折叠）不解决重复。
- 回滚方式：`git revert` 合并提交即可；后端与配置零改动，不需要回滚数据。

## 验证

- 自动化（沙盒 `C:\Users\Muxi\coreecho-bili-cut`，junction 三指沙盒）：
  - 静态门禁全 EXIT=0：三包 build → `test-client-render`（11 组件 9 页面模块）→
    coreecho / coreecho-qq / coreecho-bili 三份 `test-client-contract` →
    `scripts/test-launch-components.mjs`「✅ 一键启动/停止接线通过」→ `test-ui-contrast`「✅」→
    `test-host-smoke`「SMOKE OK」→ `test-plugin-contract`（40 passed）→ `test-eol-policy`（8 passed）。
  - 真机六份全绿：`ui-tabs` **48/48**、`ui-qq-panel` **26/26**、`ui-bili-panel` **20/20**、
    `ui-p22b-nav` **15/15**、`ui-p0` **13/13**、`ui-p21-draft` **13/13**，console 错误全空。
  - 全量 `npm run test:audit`：**161/181**，20 条 FAILED 与 dev 基线 21 条逐名 `Compare-Object`
    → **新增回归 0**，且 `test-launch-components.mjs` 从红转绿（重锚顺带修掉它两根 dev 既有陈旧钉：
    `snowluma.webuiPort`/`snowluma.launchMode` 的字段表随 QQTab 搬进了 coreecho-qq、
    `/snowluma/accounts`/`/snowluma/load` 实际由 `extensions/qq/index.js:24-25` 注册）。
  - 并入后在主检出复验：三包重建 + 六道门禁 EXIT=0 + `ui-tabs` **48/48**（冷启动一轮过）。
- 失败路径：QQ 启动开关关掉时，平台卡的三钮置灰且 `title` 写明「先在 QQ 详设页打开并保存」；
  真去点后端的 `start`/`restart` 会得到 409（:3454/:3559），不是静默失败。
  渠道 bundle 被停用时，`goTab("qq")` 落到 `renderMoved` 回落卡（拆分 P2-2c 的机制，本轮复用）。
- 手工/集成验证（截图）：`plugins/coreecho/docs/ui-overview-start.png` 显示平台板块 =
  三张渠道卡（QQ 桥接运行中 · 端口 3100 · PID 98016 · 模式 reserved2 · 启动开关 开 + 三钮；
  B站 通道就绪 · 启动开关 关（一键启动不会带它）· 生物钟 未启动 · 记忆简报 1999 字 · 隐私复检 通过；
  贴吧 预留）+「全局层」卡 +「本体引擎」卡（语音 运行中 / 向量 runtime 未运行 / 记忆读取方式 叙事记忆）
  + 体检·刷新·备份三钮 + 一句「未确认的安全提醒 4 条在右上角铃铛里」。启动卡、SnowLuma 卡、
  安全提醒列表卡、两枚指路钮全部消失。
- **顺带结了一项挂起验证**：砍 B站 的两个止血开关（`platforms.start.bili=false`、
  `memory.qqToBili.enabled=false`）此前只改了配置文件、没验进程。本轮证据：
  `~\.dsh\coreecho\backups\qq-for-bili-*.md` 停在 **15:45:29**，之后 16:15 / 16:45 / 17:15 / 17:45
  四个 30 分钟槽全空（此前 12:15→15:45 每槽都产出，间隔严丝合缝），且重载后平台页读到
  生物钟「未启动」+ 启动开关「关（一键启动不会带它）」→ 配置在进程里真生效了。
  （17:46:59 那份简报是验收脚本跑出来的按需读取，不是生物钟。）
- 没验证到的部分（老实写）：
  - 真机只跑了六份既有验收脚本，**没有**人工点过「一键启动」/「一键停止」真启停一次
    （脚本里明确只查文案绝不真点，避免把桥接搞乱）；`start-selected` 带 `hideConsoles`
    的生效链是靠读码（:3442 → :3330）确认的，不是实测。
  - 语音/向量在各自页的启停**没有新增测试**，本轮只是确认入口本来就在。
  - 窄屏（720 竖排降级）没有为本轮单独复跑。

## 遗留 / 后续

- 需要补的测试：`ui-tabs` 现在断言「一键启停不在平台页」+「在扩展页」，但没有断言
  「勾掉 B站 后 `start-selected` 的 components 里真的没有 bili」——那是后端行为，
  要补得在 `test-platform-start-host.mjs` 一侧加。
- 需要改的文档：`docs/FOLDER_MAP.md` 与 `plugins/coreecho/README.md` 里描述平台板块
  「含聚合启停」的句子（本轮没逐条扫）；`docs/guides/` 下若有截图说明也要跟着换图。
- 已知不修：`embedding-pack` 的 runtime 启停不写 `memory.mode`（见「完整逻辑·机制」第三条），
  真正的「一步到位」要等 P5 把写动词外移之后由宿主统一编排。
