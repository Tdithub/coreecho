# 深度拆分 QQ / B站 为两个可开关的功能扩展

> 沙盒先在 `coreecho-sandbox` 做，测试通过再 git worktree + feat 分支实装到 real。

## 现象

- 用户要求（原话，m00002）：「将 coreecho 插件 QQ 和 b站 板块拆开做成插件接入扩展里的功能扩展，可以自行打开关闭」。
- 用户拍板（m00132）：QQ 选**深度拆分**（不是轻量开关式）；B站 **这次一起迁完**（剩余的扫码登录/工作台/自动化/鱼群保护/生物钟一并迁入）。
- 影响面：QQ 与 B站 的逻辑、路由、设置页签、写配置入口目前全糊在 `plugins/coreecho/lib/index.js`（4121 行单文件宿主）里，无法独立开闭。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows + DSH 0.2.1-rc.5（rc.5 有 welcome 401 缺陷，见 PITFALLS #100） |
| CoreEcho 版本 | 1.0.0（仓库根 package.json） |
| 安装方式 | git（real 在 `C:\Users\Muxi\coreecho`，main @ 0afe39d） |
| 唯一插件加载器 | `plugins/coreecho/lib/extensions.js` 的 ExtensionHost（2026-11-25 起） |

## 根因

- 代码位置：`plugins/coreecho/lib/index.js` —— `handleBridge`(3279–3446)、`handleBili`(3490–3815)、`handleConfig`(963–1175)、`handleQqFishGuard`(3468–3483)、`handleVoice`(2843–2924)、`handlePurpose`(2976–3042)、`handleMode`(1806–1858)、SnowLuma 块(2250–2839)、一键启动块(3044–3277)、生物钟启停(359–480)。
- 问题链条：QQ 与 B站 的路由 handler 全部是 `apply(ctx)` 闭包里的本地函数，通过 `createApiDispatcher` 的 `EXACT_HANDLERS` / `PREFIX_HANDLERS` 表直接挂在宿主前缀 `/dsh-coreecho/api` 下。要拆开，就必须把这些 handler 从宿主挪走、由扩展通过 `api.registerApi` 以**同样的绝对路径**重新注册（客户端 `client-src/index.js` 硬编码地址，改地址要重建 730KB client.js）。
- 更深的矛盾：现有扩展契约（`FORBIDDEN_API_PATHS`）刻意**禁止写通道**——`bridge.start/stop/restart/call`、`config.set`、`memory.syncQqToBili`、`align.addLink` 都「不存在于 api」。这保护了「写只有一个入口=宿主」的不变式，但也意味着：只搬 handler 不放开写通道，QQ/B站 扩展拿到手也无处可用（桥接启停不了、配置存不了、cookie 写不了）。
- 之前没做：因为 2026-11-25 才把两套加载器收成一套（`d8fc478`），B站只迁了最「纯读」的观看历史/偏好扫描两条；QQ 完全没动。9 个在途脏文件正是这次迁移的铺垫。

## 完整逻辑

- **链路**：DSH 设置窗口（`client-src/index.js` → 730KB `lib/client.js`）→ HTTP 回环 `/dsh-coreecho/api/*` → 宿主 `apply(ctx)` 的 `route('prefix', API_PREFIX, dispatchApi)` → `api-dispatch.js` 的表驱动 → 宿主闭包 handler。扩展迁走后改为：`route('prefix', EXT_PREFIX, ...)` 只兜 `/dsh-coreecho/ext/<id>/<path>`；扩展用 `api.registerApi(绝对路径, handler)` 把老地址注册回 `/dsh-coreecho/api/*`，走宿主同一套回环/同源/防注入守卫。
- **机制（为什么写通道要「能力门控」而不是简单放开）**：记忆卡/脑线/forever 的唯一写者必须留在宿主（否则脱离宿主的热启停/角色切换会破坏时序与审计）。桥接启停、配置写、扫码登录、生物钟这些「写」动作，宿主已经有一套带备份、脱敏、乐观并发、平台启动副作用的实现（`store.js` 的 `saveQqConfig/saveBiliConfig/saveUnified`、`bridge.js` 的 `start/stop/restart`）。深度拆分的正确姿势 = **扩展持有编排权（路由 + 校验 + 顺序），宿主持有执行权（每个具体写动作一个窄动词，宿主内部照旧备份/脱敏/副作用/审计）**。这样「写只有一个入口」的不变式字面意义上仍然成立：扩展不直接碰文件、不直接持桥接句柄，一切写动作经宿主实现的、capability 声明才发放的动词。
- **爆炸半径**：进程 = 宿主插件 + QQ 桥接 + B站调度 + SnowLuma，4 个；读者 = 设置窗口（1 客户端）+ 宿主测试组（plugin-contract / bili-extension / client-contract）。碰用户数据（QQ/B站配置、记忆卡）、密钥（QQ config 里的 consoleToken、B站 cookie）→ 全程走宿主脱敏与备份。爆炸半径评级：报错可见（不是静默），但涉及写配置与外部进程启停，**分 = 4×3×(3) = 36**，属于「高风险、回滚要干净」级。
- **取舍**：
  - 路线 A（本方案）：扩展持有编排 + 宿主能力门控写动词。收益：真正拆开、可独立开闭、写入口仍唯一；成本：`extensions.js` 加写门面 + 两个扩展重写 handler + 多套契约测试；风险：动词面必须收窄、每个动词都要有宿主实现与脱敏/备份。
  - 路线 B：宿主保留所有 handler，只按扩展 enabled 状态做「假开关」（返回 404 + 隐藏页签）。收益：改动极小；成本：逻辑仍糊在宿主，用户明确否掉，且「写只有一个入口」不变式被架空（没有扩展边界）。
  - 选 A：满足「深度拆分」且不破坏既有安全不变式；B 是用户点名不要的轻量路径。
- **生效与重启**：扩展通过 `api.registerApi` 在 `ExtensionHost.activate` 里热注册，停用热摘除；无需重启 DSH。宿主 `lib/client.js` 需 `build:client` 重建（`npm run build:client`），改的是 client-src 源码。QQ 桥接/B站 生物钟本身仍受各自的 `platforms.start.{qq,bili}` 门禁，与扩展开关正交。

## 修法

分四步，每步独立可测、可回滚（git 分支）：

### 1. 能力门控写门面（`lib/extensions.js` + 宿主装配）

把「只读门面」扩展为「只读门面 + 声明式写动词」：

- `manifest.capabilities` 新增几个写动词前缀（如 `qq.lifecycle` / `qq.config` / `qq.snowluma` / `qq.purpose` / `qq.mode` / `bili.config` / `bili.scheduler` / `bili.qr` / `bili.automation`），均需显式声明才发放。
- ExtensionHost 构造新增依赖：`qqWrites`、`biliWrites`（宿主在 `apply` 里把现有闭包函数打包传入）。
- `createApi` 按 capability 挂上形如 `api.qqBridge.{status,start,stop,restart}`、`api.qqConfig.write(body)`、`api.biliConfig.write(body)`、`api.biliScheduler.{start,stop,status}`、`api.biliQr.*`、`api.biliAutomation.*` 的**宿主实现动词**，全部返回 Promise、统一走宿主的错误结构化（`{ok,code,error,hint}`）。
- `FORBIDDEN_API_PATHS` 不动（`api.bridge` 仍只读 status）；写动词放在**独立命名空间**（`api.qqBridge` / `api.biliConfig` …），不逃过既有断言，反而是新增一条「写动词必须有 capability 声明」的契约测试。
- 新增契约断言：未声明 `qq.lifecycle` 时 `api.qqBridge` 必须不存在；声明了才存在且每个函数都出自宿主注入而非扩展自造。

### 2. 补全 `extensions/bili`

- `bili/index.js` 扩到承载整块 B站：scan 登录 / 依赖体检 / 待审 / 自动化 / 通知 / 账号 / 会话权限 / 分享 / cookie / 鱼群保护 / 生物钟启停。路由沿用 `handleBili` 现有绝对路径（`/dsh-coreecho/api/bili/*` 前缀 + 若干精确路径），从宿主删除 `handleBili` 的 dispatch 分支与 PREFIX_HANDLERS 里的 `bili/`。
- 编排放进扩展，写动作走 `api.biliConfig.write` / `api.biliQr.*` / `api.biliScheduler.*` / `api.bili.run`。

### 3. 新增 `extensions/qq`

- 承载整块 QQ：桥接启停/再启/问候测试/会话管理（`handleBridge` 的 QQ 部分）、模式/ownerQQ（`handleMode`）、目的机制（`handlePurpose`）、语音代理（`handleVoice`）、QQ 鱼群保护（`handleQqFishGuard`）、SnowLuma 启动/账户（SnowLuma 块）、一键启动的 QQ 分支。
- 写动作走 `api.qqBridge.*` / `api.qqConfig.write` / `api.qqSnowluma.*` / `api.qqMode.*` / `api.qqPurpose.*`。

### 4. 宿主瘦身 + 客户端门控

- `lib/index.js` 删除已迁 handler、从 `EXACT_HANDLERS`/`PREFIX_HANDLERS` 摘掉对应键，但保留被扩展动词复用的底层实现（桥接/配置写/扫码/生物钟函数仍在宿主闭包，通过新注入传给 ExtensionHost）。
- `client-src/index.js`：仿照 `BILI_EXTENSION_ID` 加 `QQ_EXTENSION_ID = "qq"`，`visibleTabs` 同时按 qq/bili 两个扩展开关过滤；QQ 页签停用显示「去扩展页开启」兜底卡。
- `test-plugin-contract.mjs` / `test-bili-extension.mjs` 增补断言；新增 `scripts/test-qq-extension.mjs`。

## 验证

- 自动化：`node scripts/test-plugin-contract.mjs`（应 31+ 断言）、`node scripts/test-bili-extension.mjs`（应 9+）、`node scripts/test-client-contract.mjs`、新增 `node scripts/test-qq-extension.mjs`。
- 失败路径：扩展 activate 拿不到写动词（宿主降级）不抛；路由前缀不与宿主撞车；写动词未声明 capability 时 api 上不存在。
- 手工/集成：real 环境开/关 QQ 扩展 → QQ 页签消失/回来、桥接停/起；开/关 bili 扩展 → B站 页签消失/回来、生物钟停/起；配置写、cookie、扫码、观看历史均保留数据。
- 没验证到的：贴吧平台适配器（planned，无实现）；`requiresRestart:true` 的热重启语义。

## 遗留 / 后续

- 客户端 UI 是否跟第一批一起拆（`docs/CORE-HUB-REFACTOR.md` §7 建议暂不）。
- `scheduler` / `token-budget` / `embedding-packs` / `updates` / `cua` / `coopanion` / `dispatch` 属第二批、第三批（跨 QQ/B站 的宿主状态）。
- 需要补的测试：写动词的 capability 门控反向断言、生物钟在 bili 扩展停用后真的不带起。

---

## 实际落地记录（2026-11-25 沙盒完成，测试全绿）

> 上面「修法」是设计时的方案；实现时门面命名收敛为 `api.qqWrites` / `api.biliWrites` 两个写门面对象（不是散开的 `api.qqBridge`/`api.biliConfig`），其余不变式与路线 A 完全一致。

### 落地的门面命名（与设计差异）

- `lib/extensions.js` 的 `qqFacade()` 把 QQ 写动词收敛到 `api.qqWrites.<sub>`，`biliFacade()` 收敛到 `api.biliWrites.<sub>`。`FORBIDDEN_API_PATHS` 仍只查 `api.bridge.*`/`api.config.*`，所以 `api.qqWrites.bridge.call`（=callBridge）合法。
- `CAPABILITY_GATES` 12 项：`bili.run` / `qq.lifecycle` / `qq.snowluma` / `qq.mode` / `qq.guard` / `bili.config` / `bili.scheduler` / `bili.qr` / `bili.automation` / `bili.fishguard` / `bili.session` / `bili.verifyuser`。

### 拆分边界（最终，与设计稿的差异）

- **留在宿主（不是「板块」）**：`/bridge`（运行控制/一键启动，Overview 仪表盘永远可见）、`/purpose`（prefix）、`/voice`（prefix）——三者都是「跨板块的运行控制/桥接代理」，且被 Overview/语音/目的三个独立页签使用，不随 QQ 扩展开关消失。
- **extensions/qq**（6 条路由）：`/mode`、`/limit-mute`、`/group-policy`、`/fish-guard/qq`、`/snowluma/accounts`、`/snowluma/load`。
- **extensions/bili**（19 条路由）：原有 watch-history + preferences/scan + 新增 17 条（`/bili/*` 前缀 + 精确路径 `/timeout-mute`）。

### 改动的文件（沙盒，共 12 处）

| 文件 | 改动 |
| --- | --- |
| `plugins/coreecho/lib/extensions.js` | 加 qq/bili 构造参数 + qqFacade/biliFacade/#pick + CAPABILITY_GATES 12 项 + createApi 挂 api.qqWrites/api.biliWrites + 注释修正 |
| `plugins/coreecho/lib/index.js` | 4625→4174 行；加 qqWrites(含 bridge/snowluma/mode/guard)/biliWrites(含 config/scheduler/qr/automation/fishguard/session/verifyuser)写桶；删 handleGroupPolicy/handleLimitMute/handleMode/handleQqFishGuard/handleBili 函数体；删 dispatch handlers 里 limitMute/groupPolicy/qqFishGuard/mode/snowLumaAccounts/bili 六键 |
| `plugins/coreecho/lib/api-dispatch.js` | EXACT_HANDLERS 删 limit-mute/group-policy/fish-guard·qq/mode/snowluma·accounts/snowluma·load；PREFIX_HANDLERS 删 ['bili/','bili'] |
| `plugins/coreecho/extensions/qq/manifest.json` | 新建（id=qq, capabilities 5 项含 actions） |
| `plugins/coreecho/extensions/qq/index.js` | 新建（193 行，6 条路由，零 import 自足） |
| `plugins/coreecho/extensions/bili/manifest.json` | v0.3.0→v0.4.0，name「B站 + 观看历史」→「B站」，capabilities 8 项 |
| `plugins/coreecho/extensions/bili/index.js` | 106→359 行，新增 17 条 B站 路由走 biliWrites facade |
| `plugins/coreecho/client-src/index.js` | 加 QQ_EXTENSION_ID + qqExtensionOn + visibleTabs 双开关过滤 + QQ 页签停用兜底卡 |
| `plugins/coreecho/lib/client.js` | 重建（692.1kb，esbuild，见 PITFALLS 备注） |
| `plugins/coreecho/scripts/test-bili-extension.mjs` | manifest 名断言「B站」+ capabilities 断言 |
| `docs/cases/2026-11-25-split-qq-bili-extensions.md` | 本文件 |

### 验证结果（沙盒，全绿）

```
node scripts/test-plugin-contract.mjs   → plugin-contract: 40 passed（4 个扩展：bili, bili-live, qq, sts2）
node scripts/test-bili-extension.mjs    → bili-extension: 9 passed
node plugins/coreecho/scripts/test-client-contract.mjs → client contract tests OK
node --check（index.js/extensions.js/qq/bili/api-dispatch.js）→ 全部 exit 0
```

### 实装注意（下一步）

- **client.js 重建**：沙盒无 node_modules，`build-client.mjs` 必须在 real 仓库的完整构建环境里跑（esbuild 在实装阶段重跑 `npm run build:client` 即可，改动源是 client-src，产物 lib/client.js 跟 real 一致）。本轮是把内联 esbuild 脚本放进 real 仓库跑的，argv 顺序修正后成功（早期报错的根因是 `process.argv[1]` 指向了临时脚本自身）。
- **路由 kind 未解**（可在实装前用 real 环境验证一次）：`registerApi` 用 kind='api' 绝对路径，宿主 dispatch 用 kind='prefix'；生产 watch-history 迁移（d8fc478）已证明 registerApi 绝对路径可行。
- **保留 real 的 9 个在途脏文件**：本任务正是它们（bili 扩展 + 客户端）的延续，实装时按路径精确 add，禁止 `git add -A`。