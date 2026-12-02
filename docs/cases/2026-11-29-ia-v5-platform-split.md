# IA v5：设置面板从「4 板块（实现视角）」重排成「5 板块（渠道/本体视角）」

> 输入件：[`2026-11-29-ia-v5-conflict-audit.md`](2026-11-29-ia-v5-conflict-audit.md)（设置面 × 设计稿冲突审计 38 项，砍 7 / 迁 17 / 标 14）。
> 用户基准（原话保留）：「先把设置做好；平台版块只显示连接状态，具体设置在独立插件里；如果有和设计稿冲突的功能也一起砍掉；目前先在沙盒里做改动，测试没问题再并入。」（m00095）；「总览的功能放平台板块一起；coreecho 方向是全局 AI 助手，只作为 QQ/B站 平台用反而束手束脚；平台打算作为独立插件接入，貌似后台已有但没做好；目前先把平台这些区分开来。」（m00058）

## 现象

- 用户看到什么：设置面板左侧只有四板块 Core / 记忆 / 扩展 / 诊断，其中「扩展」板块的落地页是「工具依赖 + 扩展包管理」，二级胶囊里塞着 目的 / QQ / 语音 / B站 四个完全不同的东西；「平台接入」三张卡（QQ / B站 / 贴吧）手写死在工具依赖页里，B站 卡连运行态都没有。用户原话：「我觉得有点乱」。
- 复现步骤：打开 DSH 左侧栏 CoreEcho 面板 → 点「扩展」板块 → 看到胶囊条里「目的」和「QQ」并排。
- 影响面：纯导航与信息架构，不动配置数据结构、不动任何旧 tab id 的寻址，所以不破深链、不破书签、不破后端 evidence.tab 跳转；用户会看到板块名称与位置变化，配置值全部原样。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH（checkout `D:\软件\deepseek\resources\app.asar\dsh\`，GUI `http://127.0.0.1:61242`） |
| CoreEcho 版本 | 沙盒分支 `ia-platform-split`，基点 `dev@3e90f60` |
| 安装方式 | junction（`%USERPROFILE%\.dsh\plugins\coreecho` → 主检出 `C:\Users\Muxi\coreecho\plugins\coreecho`） |
| 其它相关版本 | node_modules 由 junction 复用主检出（两 checkout 的 package-lock.json MD5 相同 `4FAD0BA0B211B68F21FB13E989F93084`） |

## 根因

- 代码位置（文件:行）：`plugins/coreecho/client-src/index.js` 的 `NAV`（改造前 :83-88）——四板块把「QQ / B站 渠道」和「目的 / 语音 本体能力」和「扩展包管理 / 工具依赖 安装层」全压进同一个 `extensions` 板块。
- 问题链条：IA v4（commit 829b571）把 11 个平铺页签收成 4 板块时，分组的依据是「实现边界」（extensions/ 目录里有什么包），不是「用户心智」（她是什么、渠道是什么、机器上装了什么）。设计稿（`情绪加权记忆与遗忘系统`）的定位是「QQ/B站 只是渠道，记忆+心智是本体」，与这套按实现分的导航直接冲突，于是「扩展」变成垃圾抽屉。
- 为什么之前没发现：ui-tabs / ui-shot / ui-settings-editable 全部按当时的四板块硬编码断言（`ui-tabs.mjs:258 boards`），测试只验证「渲染得出来」，不验证「归得对」；设计稿是后到的参照系。

## 完整逻辑（给用户看的那一遍）

- **链路**：`client-src/index.js` 是设置面导航的唯一真源 → `scripts/build-client.mjs` esbuild 打包成 `lib/client.js` → DSH 宿主经 `%USERPROFILE%\.dsh\plugins\coreecho` 加载 → 左侧栏面板（`main` slot key=`coreecho`）渲染。真机验证必须让这条链路指向被改的 checkout。
- **机制**：`TAB_REGISTRY`（11 个旧 id）是寻址真源，`NAV` 只决定「哪个 id 落在哪个板块」；`groupOf` 先按板块 id、再按 `sections`/`subs` 归属，是数据驱动的。所以重排板块不会破坏任何 `goTab(id)`：跨页跳转（`components.js:876`、`panel/NotificationBell.js:192`、`tabs/CharactersTab.js:65`、`tabs/OverviewTab.js` 指路、`tabs/QQTab.js` 指路）全部走旧 id；后端唯一产出 tab 的地方是 `src/bridge.js:12493 tab: 'qq'`，也与板块无关。
- **爆炸半径**：1 个前端 bundle × 5 个真机脚本 × 静默=3 → 中低；不碰配置写入路径（除 `lib/index.js` overview 只读载荷新增 `runtime` 字段）、不碰密钥、不花钱。`settings.section` slot（`apply()` 里只留 SettingsJumpCard）按 id 寻址，删了会破深链，所以只改文案不改结构。
- **取舍**：
  - 路线 A（采纳）：5 板块重排 + 平台三卡改注册表驱动并接运行态 + 详设留在「扩展」板块子页（qq/bili 旧 id 就地转义成扩展详设）。成本 = 改 1 个导航常量 + 5 份真机脚本 + 1 处后端只读载荷；回滚 = revert 提交。
  - 路线 B（否决）：把详设塞进 ExtensionsTab 的裸 JSON textarea —— 等于重写 FieldGroups 宿主，且 test-client-contract.mjs 上百条字符串钉在 qq/bili 页组件上（:103-126 / :169-184 / :224-250 / :356-366 / :398-405 / :411-420），代价远超收益。
  - 路线 C（否决）：平台页只留状态、详设进 `advanced` 参数树 —— 用户会丢掉白名单 / 鱼群保护 / 扫码 / 口味权重这些需要校验与交互的配置（`IdListEditor`、`ListInput`、`WindowsEditor`），功能倒退。
  - 与审计提案的分歧：审计第 8 项建议 `core=[overview,characters,purpose,voice]`，被用户 m00058「总览放平台一起」否决 → 落地为 `platforms=[overview,tool-deps]`、`mind=[characters]+subs[purpose,voice]`。
- **生效与重启**：`lib/client.js` 由宿主在面板打开时读取，改完必须 `npm run build:client`；真机看到效果需要 DSH 重新加载插件（重启宿主或重开面板）。后端 `lib/index.js` 的 overview 改动需要重启 CoreEcho 宿主进程。

## 修法

分四批提交（每批一次件事，铁律 9）：

1. **骨架 `e5ad4da`** — `index.js`：`NAV` 重排成 platforms(▤,[overview,tool-deps]) / mind(✦,[characters]+subs[purpose,voice]) / memory(◈,[memory]) / extensions(◇,[extensions]+subs[qq,bili]) / maintain(◉,[diag,advanced])；`DEFAULT_TAB="platforms"`；`PAGE_META` 五块新文案（平台=「QQ / B站 这些渠道的连接状态与启动开关——她本体不在这里」；心智=「人格卡、主动找主人的目的、说话与发声方式——她是本体，平台只是她说话的嘴」）；`NAV_ICONS` 新增 platforms（三节点接总线）与 mind（四角星），`diag` 改名 `maintain`（波形图标原样）；subnav 门从 `group?.id === "extensions" && subs.length` 改成 `subs.length`（否则新板块的 subs 渲染不出来）；文件头注释重写（顺带砍掉早已并入 BiliTab 的「观看历史」死清单）。`EXTENSION_TAB_FALLBACK` 不动——qq/bili 的回落按钮 `setTab("extensions")` 恰好仍正确。同步 5 份真机脚本 + SettingsJumpCard 文案。
2. **砍批 `0952d72`（+ 审计持久化 `bc4dc24`）** — OverviewTab 合体层卡的 `QQ→B站/B站→QQ` 两行与重复「刷新 B站记忆」按钮（与 MemoryTab 同源，只留一处）；fields.js 的 `QQ_ADV_CATEGORIES` 三个幽灵成员（"群管理"/"唤醒与潜水"/"对话收尾"——真实组名带 `二代 · ` 前缀，`categoryOf` 精确匹配永不命中）与 `BILI_FIELDS` 整组「工具链」（toolsPath 不该建模成 B站 专属）；6 处死注释；PurposeTab 的 `PurposeCarrierStatusCard`（后端 `lib/index.js` 硬编码 carrier:'qq'，pet→qq 纠偏分支已死）并同步 `test-client-contract.mjs:136` 切片右端与 `ui-tabs.mjs` 载体状态断言。
3. **迁批第一刀 `76bb1a5`** — 后端 `lib/index.js` overview：`Promise.all` 增加 `platforms.statusAll().catch(() => [])`，把 `runtime` 并进 `platforms.list()` 每一项（statusFn 早已注册在 :220-221）。前端 `ToolDependencies.js`「平台接入」重写成注册表驱动 `platformRow(p)`：status 决定接入文案（planned=预留 / disabled=已停用 / builtin=内置 · 已接入 / 否则 适配器 · owner），runtime 决定活没活（QQ 显示端口，B站 显示简报字数+日期，`blocked` 出红字指路「记忆」页），每张 active 卡加「打开 X 详设 →」`goTab(p.id)`，空注册表给可行动 hint（§1.7）。「扩展与平台」卡删重复平台名单，改指路「去扩展页 →」。`ExtensionsTab.js` 每包加「详细设置 →」（qq/bili 亮，sts2/bili-live 禁用并提示走下方 JSON），infobox 分清「功能扩展（能力包）」与「渠道（平台适配器）」。
4. **标批 `7e41c71`** — 10 个文件只改字符串/分组/注释：「合体层」→「全局层（unified）」；启动四项拆「平台（渠道）」/「全局组件」两组（钉子字符串「一键启动 CoreEcho」「QQ（含 SnowLuma）」「语音分支」原样保留）；砍 OverviewTab QQ 卡的群/私聊白名单数量两行；「双向脱敏同步（QQ ⇄ B站）」→「记忆同步通道（当前：QQ ⇄ B站）」+ 通道列表预告（标识符 `biliToQq`/`includeGroups` 未动）；CharactersTab「B站 行为账本」→「各平台行为账本（当前：B站）」、sceneLabels 前端滤掉 pet、warnbox 删「出了事不负责」改说统一隐私闸 `lib/privacy.js`；AdvancedTab 注明 scope 是物理文件布局；PurposeTab 素材窗口注明「每个已接入平台一个窗口」；VoiceTab 下载链路注明「影响语音包 + 向量模型」；ExtensionsTab 注明 manifest capabilities 与 PLATFORM_CAPABILITIES 是两套词表、非白名单能力被静默过滤；fields.js 两处「跟随 allow.groups」→「跟随 QQ 白名单（当前出站只有 QQ）」。miniapp 选项保留（`test-client-contract.mjs:100` 钉 `['text','miniapp','off']`，砍它要连后端一起动）。

- 回滚方式：`git revert` 四批提交（或把分支 reset 回 `3e90f60`）；无数据迁移、无配置结构变更，回滚即恢复原导航。

## 验证

- 自动化（每批后）：`node plugins/coreecho/scripts/build-client.mjs` EXIT=0；`test-client-render.mjs` OK（13 组件 / 11 页面模块）；`test-client-contract.mjs` OK。
- 全量对照（关键）：为排除「我改坏的」，另建 pristine 基线 worktree（`git worktree add C:\Users\Muxi\coreecho-base 3e90f60 --detach` + node_modules junction）跑同一套 → 基线 **156/179**，23 条 FAILED。沙盒最终态（标批后）`npm run test:audit` = **157/179**，22 条：test-admin-gentle-ux / notify-channels / model-settings / bili-interact / memory-card-wiring / vector-memory-wiring / embedding-packs-wiring / media-search / voice-gui / voice-system / voice-diagnostics / release-manifest / voice-gates / snowluma-channel-gate / launch-components / persona-layers / group-policy / context-snapshot / session-rollover / memory-card-act / limit-report / persona-classify。沙盒清单 = 基线清单减去 **test-stickers.mjs**，其余逐名一致 → **IA v5 新增回归 0**，一个 dev 既有失败顺带转绿（基线 worktree 已 `worktree remove --force` 收掉；临时输出存 `C:\Users\Muxi\coreecho\_backups\audit-sandbox-20261129.txt`，五轮 ui-tabs 原始输出存同目录 `_uitabs*.txt`）。
- 失败路径：`ToolDependencies.js` 三卡在 `runtime=null`（planned 或未起）时显示「未运行」而非空白；B站 隐私闸命中时出 `qbw-err` 红字并指路「记忆」页；空注册表给 hint「平台注册表是空的：检查一下 plugins/coreecho/platforms/ 与 extensions/ 是否启用」——都符合 §1.7「失败可见且可行动」，并至少一条断言覆盖（contract 的 platforms 路由与 platformStart 布尔断言未动）。
- 手工/集成验证：**真机已通过（五板块 54/54）**。过程分两段，如实记录：
  - 第一段（junction 切了但没重载）：把 `%USERPROFILE%\.dsh\plugins\coreecho` 的 junction 临时重指向沙盒（`cmd /c rmdir` 只删链接、主检出文件完好），跑 `ui-tabs.mjs` → **39/54**，失败项 100% 是新板块名找不到，且 `DIAG diag: { h4s: ['语音开关','语音自检'] }` 证明点「维护」时页面还停在语音页 → **宿主仍在跑旧 bundle**（同一轮 39 条通过的全是旧板清单覆盖的子页，反证页面是 v4 那份）。当时把 junction 还原了。
  - 第二段（找到重载通道后）：`plugin_manager list_bundles` 显示 coreecho = `source: "link:C:\Users\Muxi\.dsh\plugins\coreecho"` → 切 junction 到沙盒后 `set_bundle(coreecho, enabled:false)` + `enabled:true` 即可让宿主重读，**不需要重启 DSH**。冷启动首跑 51/54，连跑五轮失败项逐轮收敛且不重合（51 → 51 → 52 → 53 → **54/54 全过**）→ 定性为冷启动时序抖动，不是结构缺陷；随后把三处预算修够（见下），重载 bundle 后**冷启动一轮直接 54/54**。
  - 五板块断言全绿的具体内容：平台/心智/记忆/扩展/维护 五个板块都能点击落地；平台页有「启动」卡、一键启停、单边指路按钮、「一键启动 CoreEcho」勾选组、安全提醒卡、**「平台接入」注册表三卡（连接状态唯一入口）**、SnowLuma 依赖卡，且角色区已不在本页、旧标题「启动与人格卡」与「人设卡」独立卡已消失；心智页落地有「全部角色」、胶囊含「目的」「语音」、QQ 不在心智板块。
  - 另外四份真机脚本同样通过：`ui-settings-editable.mjs`（**406 个非只读控件全可改**；这份在 11-28 的 case 里被记为「假绿」——输出 `editable 0` 仍报全过，板清单同步后转成真绿，那条遗留随之结案）、`ui-purpose.mjs`、`ui-share-shot.mjs`、`ui-shot.mjs`。
- 真机跑出来的两个真缺陷（已修，见提交 `5465ae9`）：
  1. **§1.7 违规**：`DiagnosticsTab.js:147` 的 `cards = diag ? … : null` 让 `/diagnostics` 在途时整页什么都不显示——没有「读取中」、也没有错误，看起来像坏了。而后端 `handleDiagnostics`（`lib/index.js:2231`）串行做 ffmpeg 探测（`timeout 5000`）+ `bridgeStatus()` + `installChecks()` + 三个 `portOpen(…,800)`，冷启动最坏 ~9s，这段空白是用户每次都会撞上的。修法：`(!diag && !err)` 时渲染「体检读取中…（要探 ffmpeg、QQ 桥接与语音端口，冷启动可能要十几秒）」。
  2. **验收脚本预算不足**：`ui-tabs` 的 diag settle 20 轮（10s）本就贴线；`ui-purpose` **根本没有 settle 循环**（点完面板图标只 `sleep(2500)` 就找板块，冷启动必「board not found」）；`ui-share-shot` 挂载循环 30 轮（15s）不够。统一放到 60 轮（30s），`ui-purpose` 补上 ui-tabs 同款两层判据（先 `.qbw-app` 再 `.qbw-app .qbw-side`）。
- 没验证到的部分：迁批剩余项（审计 16 SnowLuma 卡 / 17 账号 modal / 18 一键安装 / 19 桥接日志 / 21 AdminCard 去重 / 11-15 全局项上移 overview / 37 token 预算迁 overview + `labelOf` 扩渠道会话键）尚未动手——它们是「全局的东西一律上移」的后半程，不影响五板块骨架成立；浅色 / 深色主题没各截一张（只跑了默认主题）；窄屏 720 降级沿用 v6 那次的结论未重测（`ui-tabs` 本轮只跑 1440×1000）。
- 复现真机验证的步骤（给人做）：① `cmd /c rmdir "%USERPROFILE%\.dsh\plugins\coreecho"`；② `New-Item -ItemType Junction -Path "%USERPROFILE%\.dsh\plugins\coreecho" -Target "C:\Users\Muxi\coreecho-ia\plugins\coreecho"`；③ 用 `plugin_manager` 把 coreecho bundle 停用再启用（比重启 DSH 轻）；④ `node plugins/coreecho/scripts/ui-tabs.mjs`（期望 54/54）；⑤ 无论结果如何，把 ①② 的 Target 换回 `C:\Users\Muxi\coreecho\plugins\coreecho` 还原，并再停用/启用一次让宿主读回主检出。

## 遗留 / 后续

- 迁批剩余（审计 11-21、37）：全局的东西一律上移 overview，平台专属的安装/账号/日志/一键初始化下沉到 qq 详设页。每迁一项先核对钉子字符串（审计已汇总：`test-client-contract.mjs:13/:20/:66/:168` 的 where 字符串、:398-405 SnowLuma 五字符串、:416/:456 AdminCard、:103-126 白名单、:201-202/:234-250 鱼群双卡、:173-184 启动卡）。
- 需要后端改的（审计 25/33 的根因侧）：`qqToBili`/`biliToQq` 字面量通道化（`lib/memory.js:102,276,316,353-368`、`lib/store.js:98,109`、`lib/index.js:56,221,594,1021,1377,1740,2232`、`lib/scheduler.js:166`、`lib/extensions.js:377`）；capabilities 词汇收敛（`lib/platforms.js:21-27` vs 各 manifest，`extensions/README.md:60` 写的 `bili.run` 实际拿不到）。
- 等宿主支持「扩展 manifest 声明 UI」那天：按 `index.js:61-62` 自己写的路线，扩展往 `TAB_REGISTRY` append `{id,label,component,needs}`，qq/bili 内联页原样换成扩展自带组件（id/needs 语义不变，纯替换实现）——这才是用户说的「具体设置在独立插件里」的最终形态。
- 需要补的测试：真机 ui-tabs 的五板块断言跑通后，把「平台接入三卡由注册表驱动」加一条断言（新增适配器 → 多出卡片）。
- 需要改的文档：本 case + `docs/ROADMAP.md`（IA v5 条目）+ `docs/cases/README.md` 表格加一行 + `docs/RELEASE.md` 第一节格式的发布交接块。
