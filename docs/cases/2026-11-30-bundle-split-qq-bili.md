# 拆分：QQ / B站 详设从 coreecho 宿主搬进独立 bundle，宿主只负责接入

> 输入件：[`2026-11-29-ia-v5-platform-split.md`](2026-11-29-ia-v5-platform-split.md)（IA v5 把 11 平铺页签收成 5 板块，并把「详设在独立插件里」列为遗留）、[`2026-11-29-ia-v5-conflict-audit.md`](2026-11-29-ia-v5-conflict-audit.md)（38 项冲突审计）。
> 用户基准（原话保留）：「平台QQb站这些功能都独立出去，和coreecho分开吧，coreecho只负责接入」（m01079）；定案问答（m01349）= 侧栏形态「**1 图标 + 内部跳转**」、范围「**一路做到 P3（后端也外移）**」。沙盒纪律沿用 m00095（先沙盒改、测过再 `--no-ff` 并入 dev）。
> **范围收口（m03877 问答）**：P3 复核真码后裂成两个动作（URL 分家 / 写动词本体外移），第二个直接接上 P5，
> 用户选定「**就此收口，发前端拆分**」——后端外移正式改记为 P4+P5 的前置，不在本轮。

## 现象

- 用户看到什么：IA v5 之后设置面已经是五板块，但「平台」板块只有连接状态，**详细参数仍全住在 coreecho 一个 bundle 里**——QQ 的 19 组字段、B站 的 14 组字段、语音、目的、扩展包管理、诊断，全部由同一份 `lib/client.js`（542kb）打包，同一个 `main` slot key=`coreecho` 渲染。用户原话：「coreecho 只负责接入」。
- 复现步骤：打开 CoreEcho 面板 → 「扩展」板块 → 二级胶囊里是 QQ / B站 的整页参数；改一个字保存，写的是宿主的 `/dsh-coreecho/api/config`。
- 影响面：纯结构拆分。配置文件的物理布局**一个字没动**（QQ 仍写仓库根 `config.json`、B站 仍写 `~/.dsh/coreecho/bili/bili.config.json`、全局层仍写 `~/.dsh/coreecho/config.json`），后端路由一个没迁（仍全部挂在 `/dsh-coreecho/api/*`），所以不破任何旧配置、不破桥接、不破数据。用户会看到：侧栏多不出图标（1 图标定案），但 CoreEcho 面板里点「打开 QQ 详设 →」会整栏换成 QQ 渠道面板。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH（checkout `D:\软件\deepseek\resources\app.asar\dsh\`，GUI `http://127.0.0.1:61242`） |
| CoreEcho 版本 | 沙盒分支 `platform-split`，基点 `dev@5fb589f`（IA v5 已并入） |
| 安装方式 | junction（`%USERPROFILE%\.dsh\plugins\{coreecho,coreecho-qq,coreecho-bili}` → 沙盒 `C:\Users\Muxi\coreecho-split\plugins\*`）；渠道包由 `_backups/wire-channel.mjs` 接进 profile |
| 其它相关版本 | node_modules 由 junction 复用主检出；audit 基线 = 主检出 `dev@5fb589f` 的 **157/179**（22 条失败逐名，见下） |

## 根因

- 代码位置（文件:行）：不是某一行的错，是**打包边界**。`plugins/coreecho/` 一个 bundle 同时承担「她本体（记忆/心智/内核）」与「两个渠道的详细参数」，`client-src/index.js` 的 `TAB_REGISTRY` 把 QQ/B站 当自己的页签，`lib/index.js:3875` 的 `route('prefix', API_PREFIX, dispatchApi)` 把所有 URL 挂在同一个前缀下。
- 问题链条：设计稿定位是「记忆+心智是本体，平台只是她说话的嘴」（`方向与愿景.md`），而代码里渠道与本体共用一个 bundle、一个面板、一份字段表。结果是：接第三个平台（贴吧已在 `platforms/` 占了位）只能继续往同一份 542kb 的产物里堆，`extensions/qq`、`extensions/bili` 这两个后端扩展包在前端没有任何对应边界。
- 为什么之前没发现：IA v5 的验收只看「归得对不对」（五板块），没看「边界在不在」（bundle 划分）。`extensions/` 机制本身**不提供 UI 注册通道**（`lib/extensions.js` 只做后端 `api.registerApi`，自检会抛「api 只读无写通道」），所以「扩展包有自己界面」这件事在当时的宿主能力下根本做不到，也就没人往这个方向想。

## 完整逻辑（给用户看的那一遍）

- **链路**：`client-src/*.js` → `scripts/build-client.mjs`（esbuild iife/browser/chrome100，中文转 `\uXXXX`）→ `lib/client.js` → DSH 宿主经 `%USERPROFILE%\.dsh\plugins\<name>` 加载 → `ctx.slots.register` 往 `main`（keyed slot）注册整栏面板。拆分 = 把这条链路从一份变成三份，靠 cordis 服务与 `ctx.layout.selectPanel` 缝合。
- **机制（三条决定性前提，全部静态读 asar 得出，`cordis_inspect_query` 全线报 `rejected input: "input" must be an object` 用不了）**：
  1. `main` 是 keyed slot 且 **keyDomain 开放任意字符串** → 一个插件可以开自己那一栏，不需要宿主新特性。`sidebar.panellist` 的 `replaceRisk: none`。
  2. **插件不能凭空造新 slot key**：`ChildrenDecl` 的 key 必须在编译期 `SlotMap` 里，由 `gen-client-catalog` 从随包 shipped packages 生成 → 「把渠道面板注进 coreecho 那一栏」这条路死了。只能各开一栏，代价是侧栏会多出图标 → 用户定案「1 图标 + 内部跳转」，所以两个渠道包**都只注册 `main`，不注册 `sidebar.panellist`**（代码里留着放开即改回 3 图标的注释块）。
  3. `ctx.layout` 只有在 `inject` 名单里声明 `'layout'` 才会被装配，否则恒 `undefined` 且**静默降级**。先例 = `dsh-client-ui-plugin-manager` 的 inject 数组含 `'layout'`。三个包的 `client-src/index.js` 都是 `const inject = ["slots","layout"]`。
- **机制（跨 bundle 共享只能走服务）**：UI kit（`plugins/coreecho-ui/`）用**相对路径**被两个消费者各自的 esbuild 打进两份产物 → 模块级单例与 React context **跨不了 bundle**（`createContext` 跑两遍 = 两个不同 context 对象）。所以：
  - 配置草稿必须搬出 React state。IA v5 时草稿长在 `index.js` 的 `useState` 里，而 `main` 是 keyed slot → 选中 `coreecho-qq` 时 coreecho **整栏被卸载**，草稿随之销毁 = 双份 draft 脑裂（五个页在写 qq 切片）。P2-1 建 `client-src/store.js`（`createSettingsStore` + 模块级 `settingsStore` 单例 + `SETTINGS_SERVICE="coreecho.settings"` + `useStoreSnapshot`），`apply()` 里 `ctx.effect(() => ctx.provide(SETTINGS_SERVICE, settingsStore), …)`。
  - 页签跳转同理。P2-2a/b 建 `createNavChannel()`（`NAV_SERVICE="coreecho.nav"`）：壳挂着 → 信道当场调 `liveSetter`（`attach` 注册的 `setTab`，不重挂载，保滚动/展开态）；壳卸载 → 存 `pendingTab`，等 `selectPanel("coreecho")` 让壳重挂载时由 `useState` 初始化器 `takePending()` 取走（取完即清，只生效一次）。只做一边各有具体损失，两条分支都有真机证据（`ui-p22b-nav.mjs` 15/15）。
  - 渠道壳的 `useStoreSnapshot` 是**本地副本**（不能 import coreecho 的 store.js，那是反向依赖）；`getSettings()` / `getNav()` 必须在**调用点**取值，装配期取值会因两包 `apply` 先后顺序而假报「拿不到服务」。
  - 桩 React 的硬约束：`test-client-render.mjs:23-32` 的表里**没有 `useSyncExternalStore`** → 订阅 hook 必须用 `useState`+`useEffect` 写。
- **机制（挂载门控）**：渠道壳的挂载 effect 是「`loadOverview()` 每次都读，`loadConfig()` 只在对应切片为 `null` 时读」——QQ 壳判 `qq === null`（`index.js`），B站 壳判 `bili === null`。写坏的表现是「切走再切回，没保存的改动被冲掉」，`ui-p21-draft.mjs` 就是钉这条：在渠道面板里打字 → 跳回 CoreEcho → 字还在、`dirtyCount` 还在 → 再跳回去还在。
- **机制（moved 页签与回落卡）**：`TAB_REGISTRY` 的旧 id 是寻址唯一真源，**一个都没改**。QQ/B站 两项从 `{ component }` 变成 `{ moved: "coreecho-qq"|"coreecho-bili", needs }`。`moved` 页签仍会被寻址命中（后端 `src/bridge.js:12493 tab:'qq'`、旧链接、渠道 bundle 停用时 `goTab` 兜底），所以：
  - `groupOf(id)` 必须加第三条回落 `?? (entryById(id)?.moved ? NAV.find(g => g.id === "extensions") : null)`。**没有这一步 `groupOf("qq")` 返回 null，`renderTab` 渲染空白，回落卡永远到不了屏幕**（本轮真发现的缺陷，先于真机由读码定位）。
  - `renderEntry` 里 `if (entry.moved) return renderMoved(entry);` 判在 `needs` 检查**之前**——`needs` 那条是「界面被你关掉了」，`moved` 这条是「界面搬到别的插件里」，两种文案必须分开。
  - 跨 bundle 的跳转按钮必须**先 `openMonitorPanel(panelId)`，失败才落 `goTab`**（`OverviewTab.js:326/:330`、`ExtensionsTab.js:80`、`ToolDependencies.js:115-119`）。壳挂着时直接 `goTab("qq")` 会当场翻到回落卡而不是渠道面板 = 跳错地方。`panel/panel-nav.js` 把 `selectPanel` 的失败原文写进 `globalThis.__qbwPanelErr`，回落卡显示它（§1.7 失败可见）。
- **机制（B站 壳的三条差异，不是照抄 QQ）**：
  1. 挂载门控判 `bili` 不判 `qq`。
  2. ctx 面照样喂 `setQqPath` / `normalizedQq`——`QqShareSection`（BiliTab.js:43）写 `biliBridge.*` 走的是 **QQ 切片**，语义「源 B站 → 目标 QQ」，是跨渠道键；两壳共享同一 store 单例所以天然可行。契约脚本显式钉 `ctxFace.includes("setQqPath:") && includes("normalizedQq")`。
  3. 保存条**不按 QQ 启动开关置灰**。后端只有一条重启通道（`lib/index.js:1456-1465`：`restartBridge === true || resetSessions === true` 时才重启，且 `platformStartEnabled('qq')` 为假时只 push 一条 warning `'QQ 启动开关已关闭：已跳过「保存并重启 QQ 桥接」。'`，**写盘照样成功**）。照抄 QQ 壳会新造出「QQ 关了就不能改 B站 设置」这条不存在的约束。反向钉 `!source.includes("platforms?.start?.qq === false")` 把这个决定钉住。
- **爆炸半径**：三个 bundle 的产物 + profile 的 bundles 表 + 一份 store 单例 + 一份跳转信道。不碰用户数据、不碰密钥、不花钱；配置物理布局与后端路由零改动。静默风险点在「门禁的扫描根没跟上」——契约脚本与 `test-ui-contrast` 原本都只扫宿主一棵树，渠道包源码完全不受管（= 静默掉覆盖率），所以两处都显式加了兄弟包的根。
- **取舍**：
  - **A 独立 bundle（选了）**：前端真分家、可独立启停、接第三个平台只需再开一栏。成本 = UI kit 被打两份、跨 bundle 只能走服务、验收脚本要分裂。
  - **B 走 `extensions/` 扩展包**：后端已经是这个形态（`extensions/qq`、`extensions/bili`）。**死于宿主不支持扩展声明 UI**（`lib/extensions.js` 只有 `registerApi`），而且 manifest 默认 `enabled:false` 除非 firstParty，`test-plugin-contract.mjs` 强制。
  - **C 同 bundle 拆独立 loader entry**：`qq-mode` 是 host-only 的第二 entry 先例，证明「同 bundle 拆 entry」可行，但**没有 UI**，达不到「详设独立」的要求。
- **生效与重启**：DSH 宿主在插件加载时读一次 `lib/client.js`。换 junction **不会**让已运行宿主重读（本轮真机第一跑 39/54 全红在「新板块名找不到」就是这个原因）。重载通道 = `plugin_manager` 的 `set_bundle(target, enabled:false)` 再 `enabled:true`，**不需要重启 DSH**（PITFALLS #129）。找 bundle 用 `list_bundles` 不是 `list_plugins`（后者是 240 条 plugin entry 视图）。

## 修法

十刀，按阶段（提交链 `5fb589f..81204c5`）：

| 提交 | 阶段 | 内容 |
| --- | --- | --- |
| `54c3cf2` | P0 | `coreecho-qq` bundle 骨架（package.json / cordis.patch.yml / index.js 空壳 / build-client.mjs / client-src 最小面板 / icon / README / `scripts/ui-p0.mjs`）。真机 7/7 验「第二个 bundle 能各开一栏、能打到宿主路由、能独立启停」三件事。**前提不成立就整案作废**，所以先只做骨架。 |
| `964a665` | P0.5 | 1 图标 + 跨 bundle `selectPanel` 跳转。抓到 `inject` 必须声明 `'layout'` 的坑。真机 12/12。 |
| `66a4b70` | P1 | 抽公共 UI kit `plugins/coreecho-ui/`（kit/fields-core.js、shared-cards.js、components.js、styles.js、runtime.js、ui.js、utils.js…）；`components.js` 切成 kit 那份 + 宿主 `host-cards.js`。相对路径引用，不建 node_modules 链接。 |
| `c5213b4` | P2-前置 | 清掉 `fields.js`/`host-cards.js` 的 **271 个死 import**（14 个文件 × import 来源对）。判据教训：文件级注释过滤 `/^\s*\/\//m.test(t)` 给出**反向**结论（粒度错了），lookbehind 判据漏 `...spread`；**build 通过 ≠ 对**（esbuild 不管语义，未知标识符当全局留着），必须跑渲染门禁。 |
| `2e7d326` | P2-1 | 配置草稿搬进模块级 store（`client-src/store.js`）并 `ctx.provide` 为 cordis 服务。 |
| `35a102f` | P2-2a | 字段原语与跨渠道卡上移进 kit（`fields-core.js` / `shared-cards.js`）。 |
| `bed8119` | P2-2b | 跨 bundle 页签跳转信道 `createNavChannel()`（挂载 liveSetter / pending 两条分支）。 |
| `8766738` | **P2-2c** | QQ 详设整块搬进 `coreecho-qq`：`tabs/QQTab.js`、`cards/token-budget.js`、`qq-fields.js`、`qq-cards.js` 机械搬迁 + 渠道壳重写（真壳）+ coreecho 手改（registry `moved` / NAV 去 qq / `groupOf` 回落 / exports 去 `QQ_FIELDS` / OverviewTab 与 ExtensionsTab 跳转钮先 `openMonitorPanel`）+ 契约脚本分裂（宿主加第三条 `readTree(coreecho-qq/client-src)`、7 处运行时断言搬进渠道契约、两条反向钉）+ `test-audit.mjs` 加行（179→180）+ `test-session-rollover` 归属重排 + 四份探针判据改造 + 新建 `ui-qq-panel.mjs`（26 条）。 |
| `a577620` | **P3-B** | B站 同构搬进 `coreecho-bili`：`bili-fields.js`（三表切出，`fields.js` 173→27 行只剩 `Browse`）、`tabs/BiliTab.js`（775 行自带全部本地组件，无 cards 对应物）、渠道壳（三条差异）、契约脚本第三分裂、`test-audit.mjs` 180→181、三条归属断裂修复、`test-ui-contrast` 的 `scanRoots` 改成枚举兄弟包、新建 `ui-bili-panel.mjs`（20 条）、`ui-tabs` 579→404 行、`ui-p22b-nav` 的 A/B7 结构性重写。 |
| `81204c5` | P3-B 收尾 | `scripts/setup-dsh.mjs:145` 的 `BUNDLE_NAMES` 从 `['coreecho']` 扩成 `['coreecho','coreecho-qq','coreecho-bili']`（宿主在前，`patchProfilePackage` 按 `Object.entries(links)` 顺序 push，渠道包不能先于宿主被解析），`verifyProfileAfterInstall` 的 `expectedCoreecho` 改名 `expectedBundles` 并改判三条。**不补这一刀，新 profile 装完看不到两个渠道面板 = 拆分对别人是坏的**。 |

钉子纪律（每一刀都先查再改）：
- `TAB_REGISTRY` 的 11 个旧 id 一个没动（`test-client-contract.mjs` 与后端 `evidence.tab` 都钉着）。
- `test-client-contract.mjs:100` 钉 `['text','miniapp','off']` → `cardMode` 的 miniapp 选项不砍（砍它要连 `test-store.mjs:43-44`、`test-automation-config-api.mjs:27/:105` 与后端一起动，超范围）。
- 「去 QQ 页改启动开关」「去 B站 页改启动开关」「一键启动 CoreEcho」「一键停止（全部）」等字符串只改 `onClick`，文案一字未动。
- 约 40 条（QQ）/ 约 30 条（B站）文本断言**一个字不改**地跨扫描根继续断言，而不是机械搬成两份脚本——搬的风险是静默掉覆盖率，代价是本门禁开始断言兄弟包源码存在，这是有意的。

## 验证

- **静态门禁（每刀都跑，最后一轮全绿）**：三包 `build-client` EXIT=0（coreecho 543.8kb / coreecho-qq 226.4kb / coreecho-bili 192.3kb）、三份 `test-client-contract` 各 OK、`test-client-render`（11 组件 9 页面模块）、`test-ui-contrast` ✅、`test-plugin-compat` ✅、`test-plugin-contract` 40 passed（4 个扩展：bili, bili-live, qq, sts2）、`test-eol-policy` 8 passed、`test-host-smoke` SMOKE OK、改动脚本 `node --check` 全 EXIT=0。
- **全量 audit 逐名对照（决定性）**：
  - P2-2c 后 = **158/180**，22 条失败逐名 = dev 基线清单 → 新增回归 0。
  - P3-B 后 = **160/181**，21 条失败与基线 22 条逐名 `Compare-Object` → **新增回归 0 条**，且 `test-bili-interact.mjs` 从基线失败清单里**消失**（它本来就是读错产物的归属断裂，不是逻辑缺陷）。
  - 基线 22 条（主检出 `dev@5fb589f`，157/179）逐名：`test-admin-gentle-ux` / `test-bili-interact` / `test-context-snapshot` / `test-embedding-packs-wiring` / `test-group-policy` / `test-launch-components` / `test-limit-report` / `test-media-search` / `test-memory-card-act` / `test-memory-card-wiring` / `test-model-settings` / `test-notify-channels` / `test-persona-classify` / `test-persona-layers` / `test-release-manifest` / `test-session-rollover` / `test-snowluma-channel-gate` / `test-vector-memory-wiring` / `test-voice-diagnostics` / `test-voice-gates` / `test-voice-gui` / `test-voice-system`。
  - **归属断裂的定性手法**：拿探针查被钉资产在哪个产物里（raw 与 unescaped 两种读法都试）。`coreecho-bili/lib/client.js` unescaped=True / `coreecho/lib/client.js` 两种读法都 False → 资产确实搬走了，红是读目标没跟着搬，不是回归。四条 P2-2c 新增失败（`test-backlog-cap` / `test-command-spam` / `test-dsh-follow-route` / `test-dsh-model-follow`）与三条 P3-B 的（`test-bili-interact` / `test-watch-history` / `test-bili-extension`）全部这样一刀定性。
  - **改归属必须用软断言副本验**：`test-session-rollover` 的基线在 `:138` 就抛，后面的段 8/11/12 根本没机会跑 → 直接改读取目标看不出位移。手法 = 生成一份把 `assert.ok(cond,label)` 换成「记录 `fails[]` 不中止」的副本（**必须放在 `scripts/` 下**，放仓库根会破坏它自己的 `../src/` 相对 import，报 `ERR_MODULE_NOT_FOUND: C:\Users\Muxi\src\session-rollover.js`），两份检出各跑一次比 `fails[]` 逐名。本轮：主检出 158 passed / 23 fails，沙盒 158 / 23，`Compare-Object` → IDENTICAL → 零位移。
- **真机（junction 指沙盒 + `set_bundle` 重载三包后，冷启动一轮全绿）**：
  | 脚本 | 结果 | 证什么 |
  | --- | --- | --- |
  | `plugins/coreecho/scripts/ui-tabs.mjs` | **37/37** | 宿主五板块 + 边界（扩展胶囊里 noQQ **且** noBili、两枚跳转钮按 title 分别指向 coreecho-qq / coreecho-bili 且都可点、回落卡不在正常路径露出、平台注册表卡两枚「打开 X 详设 →」） |
  | `plugins/coreecho-qq/scripts/ui-qq-panel.mjs` | **26/26** | QQ 渠道面板全部内容（原 ui-tabs 的 QQ 断言下沉：启动卡/目的指路/鱼群弹窗/收尾弹窗/白黑名单/管理员/成本 kicker/高级设置/跳回） |
  | `plugins/coreecho-bili/scripts/ui-bili-panel.mjs` | **20/20** | B站 渠道面板（启动/账号/观看历史/定时分享/作息窗口/管理员 + 高级设置里的鱼群、点赞历史、口味、凭据、登录账号） |
  | `plugins/coreecho-qq/scripts/ui-p0.mjs` | **13/13** | 三栏前提 + 跨 bundle URL 可达 + 1 图标（渠道面板不注册 panellist） |
  | `plugins/coreecho-qq/scripts/ui-p21-draft.mjs` | **13/13** | 草稿跨**三个** bundle 完整卸载/重挂载仍存活 → store 单例结论在第三个消费者身上成立 |
  | `plugins/coreecho-qq/scripts/ui-p22b-nav.mjs` | **15/15** | 跳转信道两条分支（A 挂载当场翻页 liveSetter / B pending 一次性）+ 调用点取服务 |
  - 另四份 IA v5 时期的脚本（`ui-settings-editable` 406 控件全可改 / `ui-purpose` / `ui-share-shot` / `ui-shot`）在 P2-2c 轮同步通过。
  - 截图产物入库：`plugins/coreecho/docs/` 18 张（含 `ui-extensions.png`）+ `plugins/coreecho-qq/docs/` 17 张 + `plugins/coreecho-bili/docs/` 4 张。
- **失败路径（用户看到什么）**：
  - 渠道 bundle 被停用 → 平台三卡的 `goDetail` 落 `goTab(p.id)` → 宿主渲染 **moved 回落卡**（「QQ 详细设置已搬进独立插件」+「打开 QQ 详设 →」+「去平台板块看连接状态」），`selectPanel` 抛时把 `globalThis.__qbwPanelErr` 原文显示出来。扩展包本身停用 → 走另一张 `EXTENSION_TAB_FALLBACK` 卡（「界面关了」）。
  - 渠道壳拿不到 `coreecho.settings` 服务（coreecho bundle 也被停用/未加载）→ 回落卡「✗ 拿不到 coreecho.settings 服务」+「跳回 CoreEcho」+「重试」（`setRetryTick` 触发重渲染，清空文案没用——`getSettings()` 是渲染期取值）。
  - 诊断页体检在途时（后端 `handleDiagnostics` 最坏 ~9s：8 条 `fs.existsSync` + `execFile('ffmpeg')` 5s + `bridgeStatus()` + `installChecks` + `VOICE_PORTS` 循环 `portOpen(…, 800)`）→ 显示「体检读取中…（要探 ffmpeg、QQ 桥接与语音端口，冷启动可能要十几秒）」，不再整页空白（IA v5 轮修的 §1.7 违规）。
- **没验证到的部分（老实写）**：
  - **后端只做到「实现已在扩展里」，没做到「地址也分家」**（2026-11-30 复核真码后的定性，订正本 case 早先两处错述）：
    - 已分家的部分比原先写的多——`lib/api-dispatch.js` 的 `EXACT_HANDLERS`（25 条，逐名：overview / config /
      characters / persona / persona/classify / memory / memory-card/full / vector-memory / embedding-packs /
      memory-card / extensions / platforms / compat/scan / gate-events / diagnostics / bridge / dsh/model /
      dsh/effort / dsh/follow-default / dsh/repair / logs / owner-audit / browse / resources/open / privacy/explain）
      + `PREFIX_HANDLERS`（purpose / voice）**全是本体面**；
      `/bili/*` 与 `/fish-guard/qq` 这类渠道 handler **不在 dispatcher 里**，它们在
      `extensions/qq/index.js`（6 条 ROUTES：mode / limitMute / groupPolicy / qqFishGuard /
      snowLumaAccounts / snowLumaLoad）与 `extensions/bili/index.js`（19 条 ROUTES，:26-44：
      watchHistory / preferenceScan / fishGuard / sessionPermission / deps / pending / automation /
      timeoutMute / notifyConfig / shareNow / accounts / qrPoll / qrStart / accountVerify / verifyUser /
      accountReset / qrCancel / cookie / notify）里，
      自己 `import '../../tools/lib/*'`（bili :19-21），边界规矩写在 bili :7-12：
      不 import 宿主 `lib/` 也不 import 内核 `src/`、不写记忆、写只走窄动词门面。
    - 没分家的部分是**地址与写动词本体**：两个扩展都走 `api.registerApi`
      （`lib/extensions.js:295` → `registerHostRoute('api', p, handler)`，停用时 disposer 摘路由），
      注册的是宿主绝对前缀——`extensions/bili/index.js:23` 就是 `const API = '/dsh-coreecho/api'`，
      :5 注释明写「地址与搬迁前一字不差（客户端 client-src 硬编码的 URL 不用动）」，
      所以渠道面板仍打 `/dsh-coreecho/api/*` 是**刻意保住的旧 URL**，不是漏做。
    - ❌ 本 case 早先写过「路由表已经在 `/dsh-coreecho/ext/<id>/` 命名空间下分家」——**这句是错的**。
      `EXT_PREFIX`（`lib/index.js:124` / `:3878`）是 `api.registerRoute` 的地盘
      （`extensions/README.md:54`：挂 `/dsh-coreecho/ext/<id>/<path>`，只接受本机回环），
      **两个渠道扩展一次都没用它**；`test-host-smoke.mjs:106` 只验 `/dsh-coreecho/ext` 这条路由存在。
    - 因此 P3 剩下的那一刀不是一个动作而是两个，且第二个直接接上 P5：① URL 换前缀要同时动
      客户端硬编码、`test-host-smoke.mjs:106/:113` 的路由清单、两份渠道契约的旁路守卫
      （不得直打 `/dsh-coreecho/api/config`）、两个 `ROUTES` 的绝对路径；② `qqWrites`/`biliWrites`
      的**函数本体**仍由宿主注入（`lib/index.js:602-603` 交给 ExtensionHost），把它移出宿主就是跨域 Service 化。
    - 用户定案（问答 m03877）= **就此收口，发前端拆分**，把「后端实现外移」正式改记为 P4+P5 的前置，
      下一轮单独评估。理由：拆分已经可用、已并入、零回归，而②的爆炸半径碰到正在跑的 QQ 桥接。
  - `bridge.js`（17092 行）里混住的 5 个 `bili-*` 模块没拆（P4）；跨域 Service 化（P5）没做。
  - 真机只跑过单轮全绿；冷启动抖动判读规则（PITFALLS #130：失败项逐轮收敛且不重合 = 时序抖动，同项轮轮失败 = 结构缺陷）本轮在 P3-B 这一刀上**确实触发了一次结构性判定**（`ui-p22b-nav` 的 A/B7），已按结构缺陷修掉而不是重跑碰运气。
  - 第三个渠道（贴吧）只占了 `platforms/` 的注册表位（`status: planned`），没有 bundle，所以「接第三个平台只需再开一栏」是**推论**不是实测。
  - `test-doctor.mjs` 在 `:89` 崩（`item.level` of undefined）——主检出 `dev` 上同样崩，**既有陈旧，不在 audit 清单里**（清单里只有 `test-doctor-snow-state.mjs`），不是本轮引入。

## 遗留 / 后续

- 需要补的测试：
  - P3 后端外移后，`test-host-smoke.mjs:113` 的路由清单要按 bundle 拆（它现在一次验 15 条 `/dsh-coreecho/api/*`）。
  - `test-bili-extension.mjs` 整份仍属 v4 命名时代的陈旧钉（本轮只重写了 `:76-83` 一块），要么整份重写要么进 audit 清单后统一收拾。
  - 渠道包的 `docs/` 截图目前没有负向实测（`test-ui-contrast` 有：临时放 `bad.js` → exit 1）。
- 需要改的文档：
  - `docs/ROADMAP.md` §2 加拆分里程碑条目；`docs/cases/README.md` 登记本 case；`docs/RELEASE-QUEUE.md`「## 待发布」顶部写批次交接块（**必须在 `--no-ff` 并入 dev 之后**）。**已完成**：批次写在「## 待发布」顶部，覆盖 12 个提交——十刀 + 文档 `17c14d9` + 并入后收尾 `1df4c06`。
  - `docs/PITFALLS.md` 已追加本轮十一条（`#131`–`#141`）：`#131` `ctx.layout` 不在 `inject` 名单里恒 `undefined` 且静默 / `#132` kit 被两份 esbuild 各打一份 ⇒ 单例与 React context 跨不了 bundle（含「调用点取值」与「桩 React 没有 `useSyncExternalStore`」两条子规） / `#133` 折叠 `details` 的内容不进 `innerText`，跨 bundle 判别器要用常驻锚点或类名（含 `.qbw-app` 不能当「壳已卸载」判据） / `#134` 产物中文被转 `\uXXXX`，文本钉必须先 `unescapeUnicode`（`test-model-settings.mjs:6` 早有先例） / `#135` 机械搬迁必须 `git rm` 源检出那份，否则 render 门禁报 `does not provide an export named` / `#136` 门禁的 `scanRoots` 要枚举兄弟包，硬编码就是静默掉覆盖率（含 `test-audit.mjs` 清单是硬编码数组、新脚本必须显式加行） / `#137` `moved` 页签必须给 `groupOf` 加回落，否则回落卡渲染不出来 / `#138` 壳挂着时跨 bundle 跳转按钮必须先 `openMonitorPanel` / `#139` 三类标题元素不同（`h4` / `.qbw-admin-title` / `.qbw-kicker`）且 `.qbw-kicker` 的 `text-transform:uppercase` 会让 innerText 判据假失败 / `#140` 改归属必须用软断言副本验（副本要放 `scripts/` 下） / `#141` PowerShell 多行中文 commit message 必须 `write` 工具落文件 + `git commit -q -F 绝对路径`（含 `Get-Content` 不带 `-Encoding UTF8`、守卫正则 `*` 未转义两条子坑）。
  - 未单独成条但已写进本 case 的：深层嵌套 `h()` 的 edit 必须整块重写（括号数在 read 渲染里数不准，两次 edit 各差一层）；归属断裂用 asset-present-in-target-bundle 探针一刀定性；wire 脚本的备份必须按 bundle 分名才能串行接与反序撤（`_backups/wire-channel.mjs` 的实现即此规）。
  - 插件根 `README.md` 的 bundle 清单与 `docs/FOLDER_MAP.md` 要补两个新包。
- 收尾必做的还原项（并入 dev 之后）——**已完成，但其中一条与原计划相反**：
  - 三个 junction 还原指主检出 ✅ + `set_bundle` 停用/启用三包让宿主读回主检出 ✅（六次全 `changed:true`）。
  - 沙盒清理 ✅，但**顺序有坑**：沙盒根的 `node_modules` 是指向主检出的 junction，直接 `git worktree remove --force`
    会递归删进目标里毁掉主检出的依赖 → 必须先 `cmd /c rmdir`（只删链接不碰目标）再 `worktree remove`。
    删完立刻验 `node plugins/coreecho/scripts/build-client.mjs` 与 `git worktree list` 确认没伤。
  - `branch -d platform-split` ✅（`git log dev..platform-split` 为空才敢删，先确认全并入）。
  - ❌ **`wire-channel.mjs --revert` 不能跑**。它的备份是「接线前」的 profile 快照，而拆分现在已经并入 dev、
    是常驻形态了——恢复那份备份等于把 `coreecho-qq` / `coreecho-bili` 从 profile 的 `bundles` 与 `dependencies`
    里抹掉，也就是把刚并入的拆分从真安装里删掉，宿主侧立刻少两个面板。正确收尾 = **保留接线结果**
    （junction 指主检出 + bundles 三个 + 三个 `link:` dependency），`--revert` 只在「拆分方案被否决、要退回
    宿主单包形态」时才用。原计划把它列进必做项是错的，这里更正。
  - 备份件 `profile-package-before-{name}-wire.json` 留在 `_backups/` 不动，作为「接线前」的记录。
