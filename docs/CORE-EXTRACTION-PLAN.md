# 核心提取计划（CoreEcho → 纯核心 + 独立插件）

> 2026-12-02 用户 m01408/m01409 下达任务变更：**核心（人格 / 记忆 / 情绪记忆设计稿那一套）留在 coreecho 并完全独立，
> 其余功能全部做成独立插件推出去**。本文是针对这一变更的现状核对、边界划分与迁移路线。
> 状态：**待拍板**（§7 三个问题回答后即可开工）。

## 一、能不能接上：能，机制已经跑通过一轮

不是从零开始。仓库里已经有一次成功的「拆分」在前（2026-11-30，批次名 P0–P3-B）：

| 既有件 | 位置 | 说明 |
| --- | --- | --- |
| 三个 bundle | `plugins/coreecho` / `coreecho-qq` / `coreecho-bili` | 各自有 `package.json` + `cordis.patch.yml`，宿主按 bundle 装载 |
| bundle 注册清单 | `scripts/setup-dsh.mjs:150` | `const BUNDLE_NAMES = ['coreecho', 'coreecho-qq', 'coreecho-bili'];`（装新 profile 时按这份名字建，漏补 = 对别人是坏的，P3-B 踩过） |
| 扩展契约 | `plugins/coreecho/lib/extensions.js` | `createApi()` 给 config / paths / platforms / memory / align / bridge / 事件总线 / 自定义路由；`registerApi(pathname, handler)` 在 `:294`，走绝对路径，扩展可自挂后端 |
| 已在跑的样例 | `plugins/coreecho/extensions/bili/index.js:32` | `ROUTES.automation = '/dsh-coreecho/api/bili/automation'`，用 `api.registerApi` 注册，**不再走宿主 prefix dispatch** |
| 迁移先例 | P2-2c `8766738`（QQ 详设整块搬进 coreecho-qq）、P3-B `a577620`（B站 整块搬进 coreecho-bili） | 做法：前端页签 + 字段定义搬走，主壳保留「跳转/回落卡」 |

**结论**：上一次拆走的是「详设前端 + 部分扩展后端」，后端主体仍留在 `src/bridge.js`（1 file，195 个 `/api/*` 分支）
和 `plugins/coreecho/lib/index.js`（198 KB）。这次要接上的就是**后端那一半**，路径已经有人走通，不需要新造机制。

## 二、现在的体量与分布（2026-12-02 实测）

`src/` 共 116 文件 / 2073 KB，其中 `bridge.js` 独占 1019 KB。按功能分桶：

| 桶 | 文件 | 体积 | 对应 `bridge.js` 路由前缀（条数） |
| --- | --- | --- | --- |
| SnowLuma / QQ 网关 | 6（`mcp-snowluma-safe` `snowluma-conn` `forward` `relations` `qq-at` `qq-model-view`） | 135 KB | `socialV2` 63 / `send` 11 / `social` 4 / `whitelist` 2 |
| 语音 | 8（`voice-*` `send-voice-lib`） | 111 KB | `voice` 25 |
| 计费 / token | 3（`token-ledger` `billing-report` `model-prices`） | 80 KB | `tokens` 8 |
| B站 | 5（`bili-*`）+ `extensions/bili` 18 KB | 67 + 18 KB | `bili` 5（其余已由扩展挂绝对路径） |
| 表情 | 2（`sticker-*`） | 44 KB | `stickers` 9 |
| 黑话 | 1（`slang-learner`） | 16 KB | `slang` 14 |
| 检索 | 2（`web-search` `safe-fetch`） | 41 KB | （MCP 侧，不走 bridge 路由） |
| 人格 / 身份 | 6（`character-persona` `person-card` `persona-*` `self-identity`） | 63 KB | `roles` 7 / `role` 1 / `role-mode` 1 |
| 核心记忆 / 情绪 | 30（`core/` 22 + `core/support` 4 + `src` 30 里重叠的部分） | 88 KB | `memory-card` 1 / `mood` 1 / `purpose` 3 |
| 未归类 | 53 | 1427 KB（含 `bridge.js` 1019） | 其余杂项 |

`core/`（22 文件）已经是干净的核心：`memory-card` 293 KB、`forgetting-curve` 25 KB、`core-terminal` 19 KB、
`stance` 18 KB、`mind-model` 9 KB，加 `core/support/` 的 privacy / venue-gate / inbox-lock / safe-text。
**这一块不动，它就是「核心」本身。**

## 三、核心边界（留什么）

留 = 没有它就不再是「她」的东西：

1. `core/` 全部 22 文件 + `core/support/` 4 文件（记忆卡、衰减/消退、终端、立场、心智模型、隐私闸门）。
2. `src/` 里的人格与身份：`character-persona` `person-card` `persona-identity` `persona-layers` `persona-review` `self-identity`。
3. `src/` 里的记忆链路：`brainline` `perceive` `gist` `forever` `memory-*` `core-contract` `recall-*`（在 core/ 的部分）。
4. 宿主最小接线：`plugins/coreecho/lib/{core-service-host,core-brainline-host,core-forever-host,core-shadow-observer,memory-card,paths,privacy}`，
   `src/bridge/{core-line,cognition-line,llm-line,review-line}.js`（提示词注入与统一模型口）。
5. `src/bridge.js` 里**只**留核心端点：`/api/memory-card` `/api/mood` `/api/purpose` `/api/status`，以及唤醒/上下文装配。
6. `plugins/coreecho/lib/index.js` 只留：核心配置读写、人格卡 CRUD、维护环（睡眠巩固、知识图、消退）。
7. **语音留在核心**（用户 2026-12-02 决定）：`src/voice-*` `send-voice-lib` 8 个文件、`/api/voice/*` 路由（含 `/api/voice/packs/*`）、`plugins/coreecho/lib/voice-health.js` 与设置面板语音页签都不搬。
8. **UI 留在核心**（用户 2026-12-02 m02005）：设置控制台 `plugins/coreecho/client-src` 与共享 kit `plugins/coreecho-ui` 都不外迁。
9. **其余功能统合成一个插件 `coreecho-plus`**（同上）：不再一功能一包，本地使用、不单独发仓库。

不留（统合进 `coreecho-plus` 一个插件）：QQ/SnowLuma 网关、B站、表情、黑话、计费 token、检索（web-search / CUA）、
桌宠 Coopanion。

## 四、目标形态

```
coreecho（核心）
├── core/                 记忆·情绪·人格·终端（唯一真相 + 唯一写者）
├── src/core-*            提示词线（core-line / cognition-line / llm-line / review-line）
├── 语音                 合成/语音包/诊断/发送（src/voice-*）
├── plugins/coreecho      宿主接线、核心端点、维护环 + 设置 UI 控制台
├── plugins/coreecho-ui   共享 UI kit
└── 契约：ExtensionHost.createApi()（只读快照 + registerApi 自挂后端）

coreecho-plus（统合插件，本地用）
    表情 · 黑话 · B站 · QQ 网关/社交/发送门面 · 计费 token · 检索/CUA · 桌宠
```

## 五、迁移路线（每步一条 bundle，不搞大爆炸 —— 原则 P6）

| 阶段 | 搬什么 | 验收门禁 |
| --- | --- | --- |
| ~~P4 语音~~（**取消**，2026-12-02） | 已做过 P4a / P4b-1 / P4b-2（3453a90 / 78de173 / 8b09049），用户随后决定「语音功能可以留在核心」，三笔整体 revert，语音代码与路由恢复原位 | revert 后全量 audit 零 FAILED |
| **P5 表情 + 黑话（✅ 2026-12-02 模块已迁）** | `sticker-lib` `sticker-semantics` `slang-learner` → `plugins/coreecho-plus/lib/`（不留转发壳）；`md-to-plain` 是核心通用工具，留 `src/`，由插件反向引用；新 bundle `coreecho-plus` + `BUNDLE_NAMES` 登记 + `test-plus-bundle` | 全量 audit 零 FAILED；`stickers` 9 / `slang` 14 条路由随 P7 QQ 网关一起迁（它们都挂在 QQ 二代通道上） |
| **P6 B站 后端（✅ 2026-12-02 模块已迁）** | `bili-api` `bili-card` `bili-dynamics` `bili-memory` `bili-share-scheduler` → `plugins/coreecho-plus/lib/`；`share-mode` / `character-persona` 是核心通用模块，留 `src/`，插件反向引用 | 全量 audit 零 FAILED；5 条 `/api/bili/*` 路由与 `plugins/coreecho/extensions/bili` 留待随 P7 的路由搬迁一起做（同一套「插件自挂路由」机制） |
| **P7a QQ 网关模块（✅ 2026-12-02）** | `mcp-snowluma-safe`（MCP 入口）`mcp-host-server`（MCP 入口）`snowluma-conn` `forward` `qq-model-view` `qq-at` `fish-guard` → `plugins/coreecho-plus/lib/`；`sensitive`（脱敏原语）、`relations`（人际档案写者，人物卡/记忆卡同源）留核心；两个 MCP 的 ROOT 改为上溯找 coreecho；setup-dsh 启动路径改指插件 | 全量 audit 零 FAILED |
| **P7b-1 B站 / 黑话 / 表情管理端路由（✅ 2026-12-02）** | `routes-bili` `routes-slang` `routes-stickers` → `plugins/coreecho-plus/lib/`，注入式（`handleXxxRoute(deps)` 返回是否已回应）；内存态仍归桥接 | 全量 audit 零 FAILED |
| **P7b-2 socialV2 / send / social 路由（✅ 2026-12-02）** | 七个注入式模块 `routes-{social,socialv2-*,send}.js`；被整体重新赋值的 let 走 `bridgeVars` 存取器；`/api/send/voice` 留核心 | 全量 audit 零 FAILED |
| **P7c 宿主扩展（✅ 2026-12-02）** | `plugins/coreecho/extensions/{qq,bili,bili-live,sts2}` → `plugins/coreecho-plus/extensions/`；宿主 `EXTENSION_DIRS` 扫两处 | 全量 audit 零 FAILED |
| **P7d B站 CLI 工具链（✅ 2026-12-02）** | `plugins/coreecho/tools/` 整目录 → `plugins/coreecho-plus/tools/`；宿主 `BILI_TOOLS_DIR` 改指；宿主调度器对工具链的 import 由 P7e 解开 | 全量 audit 零 FAILED |
| **P7e B站 宿主模块（✅ 2026-12-02）** | `scheduler` `automation` `bili-qr-login` `bili-workspace` → `plugins/coreecho-plus/host/`；宿主 `index.js` 只保留装配（启停调度器要 DSH `ctx`） | 全量 audit 零 FAILED |
| **P7f 其余功能宿主接线（✅ 2026-12-02）** | `coopanion` `cua` `dispatch` `billing` `snowluma-install` `qq-fish-guard`（设置页 QQ 鱼群表整理）→ `plugins/coreecho-plus/host/` | 全量 audit 零 FAILED |
| **P8a 检索 / CUA / 桌宠（✅ 2026-12-02）** | `web-search` `mcp-web-search-safe` `mcp-cua` `cua/*` `coopanion-bridge` `coopanion-alarms` → `plugins/coreecho-plus/lib/`；`safe-fetch` 是核心安全原语（桥接拉图也用），留 `src/`；MCP 启动路径（setup-dsh）与 CUA helper 路径改指插件 | 全量 audit 零 FAILED |
| **P8b 计费（✅ 2026-12-02）** | `billing-report`（账单报表）→ `plugins/coreecho-plus/lib/`；`token-ledger` / `model-prices` 是会话上下文计量（rollover 基线、峰谷调度、context-telemetry 都依赖），**留核心**；`/api/tokens/*` 端点随 P7 拆 bridge 时再决定 | 全量 audit 零 FAILED |
| ~~P9 UI 控制台~~（**取消**，UI 留在核心） | — | — |

### 现状盘点（2026-12-02 P7f 之后）

- 功能代码已全部住进 `coreecho-plus`：`lib/`（QQ 网关 / B站 / 表情 / 黑话 / 检索 / CUA / 桌宠 / 账单 + 18 个桥接路由模块）、`tools/`（B站 CLI）、`extensions/`（qq / bili / bili-live / sts2）、`host/`（10 个宿主接线模块）。
- 核心剩下的**装配点**（核心 → 插件的引用，全部是 import 一行，不含功能逻辑）：
  - `src/bridge.js` 顶部约 30 行 import（QQ 桥接进程本体仍是 `src/bridge.js`：它同时承载核心端点、唤醒/上下文装配和 QQ 会话内存态）；
  - `plugins/coreecho/lib/index.js` 约 12 行 import（启停 B站 生物钟、注册 cua / coopanion / dispatch 工具、账单服务）；
  - `plugins/coreecho/lib/store.js` 对鱼群/额度/动态默认值的 4 行 import（配置归一化）；`desktop/main.mjs` 1 行（桌宠桥）。
- **留核心的有意决定**：`qq-mode` 设置命名空间（桥接与宿主都读，搬动需要在真 DSH 里验证 Loader 解析，收益只是一个 30 行的设置声明）；`token-ledger` / `model-prices`（会话计量）；`sensitive` / `relations` / `safe-fetch` / `md-to-plain` / `share-mode` / `character-persona`（核心原语）。
- 下一步候选（P10，可选）：把装配点改成「插件在则装、不在则跳过」的可选加载（动态 import + 缺省降级），让核心在完全没有 `coreecho-plus` 目录时也能启动。这一步会改桥接启动路径，需要真机冒烟，单列一车。

每阶段的硬门禁（与既有纪律一致）：
1. `npm run test:audit` 零 FAILED；`cd plugins/coreecho && npm test` 全绿。
2. 改 `core/*` 或 `src/bridge.js` 必须 `?rev=` 全仓同值（`scripts/test-core-rev-sync.mjs` 会抓）。
3. 隐私闸门（脱敏、白名单、`assertSafeOutput`）不得降级 —— 原则 P5。
4. 插件对记忆**只读**，写只走宿主 memory-card —— 原则 P3（双头写 = 事故）。
5. `scripts/setup-dsh.mjs` 的 `BUNDLE_NAMES` 同步加名（P3-B 的教训：漏了这一步新装的人看不到面板）。

## 六、发版形态

- 1.1.0 已定稿在本地（tag `v1.1.0`），推送因远端仓库不可见而挂起 —— 与本次重构解耦，不影响开工。
- 拆分完成后版本线：**coreecho 单独一条（核心语义版本）**，各插件各自一条（`coreecho-qq` 0.0.0 → 1.0.0 起）。
- 推送形态（独立仓库 vs monorepo 多包）见 §7 待拍板。

## 七、待拍板

1. **仓库身份**：GitHub 上 `Tdithub/coreecho` 已不可见（不是网络、不是权限，实测见 `docs/RELEASE.md` §七），
   且用户发现同名仓库作者是别人 → 新仓库用哪个 owner / 名字？（换名可避开同名混淆）
2. **发布形态**：每个插件一个独立仓库，还是先在 monorepo 内按 bundle 目录拆好、后期再镜像成独立仓库？
3. **第一批拆哪个**：表情+黑话（次小）／B站（已有一半）／QQ（最大最伤）。（语音已定留在核心）
