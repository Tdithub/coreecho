# P1 设置页 UI 机械拆分：index.js 5288 行 → 522 行壳 + 12 个 tabs/cards 模块

> 用户请求（m00002）「将 coreecho ui 前端进行重构」，拍板（m00100）「先备份，再按 p1」。
> 方案见 `docs/UI-CLIENT-REFACTOR-PLAN.md`（五阶段）；本 case 只记 P1（机械拆分）的落地与验证。

## 现象

- 用户要求：重构 coreecho UI 前端。
- 范围收敛（用户拍板）：**只重构设置页 `client-src/`**，第一步先出方案、再按 P1 机械拆分；不重写 `public/console.html` 骨架、不改 146 处硬编码 api 地址、不改 `qbw-` 类名、不引新依赖。
- 影响面：`plugins/coreecho/client-src/index.js` 是 5288 行 / 387KB 单文件，40 余组件全糊在一个闭包里，每次改动都要在 5000 行里找入口，且没有任何组件边界（无 createContext/useContext，QQTab 15 个 props、BiliTab 18 个 props 全靠逐层下钻）。拆分是后续 P2–P5 的地基。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows + DSH 0.2.1-rc.5 |
| CoreEcho 版本 | 1.0.0（仓库根 package.json） |
| 安装方式 | git（real 在 `C:\Users\Muxi\coreecho`，main @ 78405f6） |
| 工作树 | `C:\Users\Muxi\coreecho-ui-client-refactor`，branch `feat/ui-client-refactor`，从 main 78405f6 开出 |
| 备份 | `_backups/client-src-pre-P1-20261127-081951/`（整目录，`.gitignore` 忽略） |

## 根因

- 代码位置：`plugins/coreecho/client-src/index.js`（5288 行）。外壳（须留）= `useStyleOnce`(42–52)、`QQ_EXTENSION_ID`(4821)、`BILI_EXTENSION_ID`(4822)、`TABS`(4823–4836)、`NAMES`(4837)、`QQBIliWhaleSection`(4839–5259)、`inject`/`apply`/`exports`；搬走区域 = 54–4820（33 个 function + 7 个 const）。
- 问题链条：所有 tab / card / 常量都平铺在 index.js 顶层，没有按「谁渲染谁」的模块边界。此前已经拆出 5 个 tab（`tabs/{AdvancedTab,AlignTab,CharactersTab,DiagnosticsTab,ExtensionsTab}.js`），但其余 7 个 tab（overview/purpose/qq/voice/bili/tokens/memory）和 4 个共享 card 仍焊在 index.js 里。P1 就是把这部分「按渲染归属」搬进独立文件，且**不碰任何逻辑**。
- 为什么之前没做完：前几轮拆分（QQ/B站 → extensions、5 个 tab → tabs/）是有业务目标的迁移，设置页 UI 的「纯整理」被明确排到中心化批次 3 之后（`docs/CORE-HUB-REFACTOR.md` §7 建议暂不）。

## 完整逻辑

- **链路**：`client-src/index.js`（源码）→ `scripts/build-client.mjs` 的 esbuild（iife、bundle、target chrome100、不 minify）→ `plugins/coreecho/lib/client.js`（产物）→ DSH 设置窗口加载。react 走 factory 形参 `require("react")`，esbuild 不打进去；`runtime.js` 导出 `h` + 6 个 hooks 代理（`setReact` 注入）。
- **机制（为什么「机械拆分」也必须守住若干契约）**：产物是单文件 iife，第三方测试（`test-client-render.mjs`、`test-client-contract.mjs`、`test-ui-contrast.mjs`）和 `test:audit` 里的 22 个字符串耦合测试都直接 grep `lib/client.js` 或渲染源码。所以拆分必须满足：① 每个被搬走的符号都要 `export`，否则 esbuild 报 import-is-undefined 并 tree-shake；② 跨文件依赖（`CostCard`、`SaveTokenEntry`、`useStyleOnce`、`CLOUD_PROVIDERS/_BY_ID`）要显式 import；③ 不能改渲染结构（仍 `h(Xxx, {...})`、无 JSX、无 `React.` 直接引用）。
- **爆炸半径**：进程 = DSH 宿主（1 个，读 client.js 的是设置窗口 1 客户端）；读者 = 3 套门禁测试 + 22 个 audit 字符串耦合测试。碰用户数据 = 否（纯源码搬运，不碰配置/记忆/密钥）。评级：报错可见（build/render 失败会立刻红），**分 = 1×3×(1) = 3**，低风险。
- **取舍**：
  - 路线 A（本方案）：机械拆分 index.js → tabs/ + cards/，壳压到 ≤600 行。收益：组件边界清晰、P2–P5 有地基；成本：esbuild 产物缩进变化（见 PITFALLS #127）；风险：低（每步可回滚）。
  - 路线 B：Vite/TS 重写。收益：类型 + HMR；成本：与三套门禁（单文件 iife + 类名可 grep）硬冲突、引入新依赖；风险：高。否决。
  - 路线 C：只做视觉（换肤）。收益：快；成本：消不掉 5288 行单文件的结构病；否决。
- **生效与重启**：改的是 client-src 源码，`npm run build:client` 重建 lib/client.js 即生效；DSH 设置窗口刷新后加载新产物，无需重启桥接/插件进程。

## 修法

用脚本 `_backups/extract-p1.mjs`（dry-run 默认，`--apply` 写盘）做「按渲染归属归组 → 拼贴 → 校验 54..4820 无缝 → 重建 index.js 壳」。拆分映射（按「谁渲染谁」，非文件顺序）：

- `tabs/OverviewTab.js` = OverviewTab
- `tabs/PurposeTab.js` = PurposeTab + PurposeCard + PurposeCarrierStatusCard
- `tabs/QQTab.js` = QQTab + QqFishGuardStatusCard + ModelSettingsCard + ClosureCard + ToolProfileArea + GroupPolicyArea + GroupPolicyPanel
- `tabs/BiliTab.js` = BiliTab + AutomationCard + QqShareSection + FishGuardStatusCard + WatchHistoryCard + BiliQrModal + TasteEditor
- `tabs/VoiceTab.js` = VoiceTab + CloudStats + CloudForm
- `tabs/MemoryTab.js` = MemoryTab（记忆卡簇再拆出 `cards/memory-cards.js` = MemoryCardPanel + FullMemoryCardPanel、`cards/embedding-pack.js` = EmbeddingPackPanel，因三合一 >800 行）
- `tabs/TokenTab.js` = TokenTab + LimitField + BudgetChips + BudgetMeter + BudgetScopeCard + CNY_CHIPS + TOKEN_CHIPS
- `cards/token-budget.js` = SaveTokenTipsModal + SaveTokenEntry(export) + CostCard(export) + SAVE_TOKEN_TIPS + SAVE_TOKEN_PRESETS + SAVE_TOKEN_FIELDS
- `cards/cloud.js` = CLOUD_PROVIDERS(export) + CLOUD_PROVIDER_BY_ID(export)
- `styles.js` = 原 205 行纯导出 + 新增 `useStyleOnce`（原在 index.js:42–52，被 TokenTab 和外壳两处调用，须搬进可 import 的模块）

apply 过程中修了 4 处（均为「机械搬家」的机械性修正，不动逻辑）：

1. **导出遗漏**：`MemoryCardPanel`/`FullMemoryCardPanel`/`EmbeddingPackPanel` 被 MemoryTab import 却未 export → 首建 esbuild 报 3 个 import-is-undefined 警告 + 组件被 tree-shake；补 `export`。
2. **注释归属**：把「── 主组件 ──」4 行注释从 TokenTab 尾部移回 index.js 外壳（它是外壳 section 头，不是 TokenTab 的一部分）。
3. **相对路径**：`cards/embedding-pack.js` 里 `../cards/cloud.js` → `./cloud.js`（同目录）。
4. **测试桩修正**：`test-client-render.mjs:32` 的 any proxy `toPrimitive` 由 `() => ''` 改为默认 hint 返回合法日期串 —— 因为 TokenTab 有 `new Date(alertedToday.at).toISOString()`，`new Date(anyProxy)` 得 Invalid Date 抛 "Invalid time value"。该行是**既有代码**（backup 确认 index.js:4707 原文一致），修测试桩而非改生产逻辑，守住「机械搬家」契约。

### 改动的文件

| 文件 | 改动 |
| --- | --- |
| `client-src/index.js` | 5288 → 522 行（imports + banner + factory + 「主组件」注释 + TABS + QQBIliWhaleSection + exports） |
| `client-src/styles.js` | +12 行（加 `useStyleOnce`） |
| `client-src/tabs/OverviewTab.js` | 新建 761 行 |
| `client-src/tabs/PurposeTab.js` | 新建 252 行 |
| `client-src/tabs/QQTab.js` | 新建 584 行 |
| `client-src/tabs/BiliTab.js` | 新建 774 行 |
| `client-src/tabs/VoiceTab.js` | 新建 680 行 |
| `client-src/tabs/MemoryTab.js` | 新建 437 行 |
| `client-src/tabs/TokenTab.js` | 新建 248 行 |
| `client-src/cards/token-budget.js` | 新建 265 行 |
| `client-src/cards/memory-cards.js` | 新建 411 行 |
| `client-src/cards/embedding-pack.js` | 新建 421 行 |
| `client-src/cards/cloud.js` | 新建 43 行 |
| `lib/client.js` | 重建（679,055 bytes，esbuild） |
| `scripts/test-client-render.mjs` | 修 any proxy 的 `toPrimitive`（默认 hint 返回日期串） |
| `docs/cases/2026-11-27-ui-client-p1-split.md` | 本文件 |

## 验证

- 自动化门禁全绿：
  - `npm run build:client` → 无警告，client.js 679,055 bytes。
  - `npm run test:client-render` → 「client render smoke OK（14 组件，12 页面模块）」。
  - `plugins/coreecho` 的 `test-client-contract` → OK。
  - `test-ui-contrast` → ✅ 界面可见性检查通过。
- `npm run test:audit` → **162/186 scripts passed**，24 个 FAILED。已用干净 main（`C:\Users\Muxi\coreecho`，HEAD 78405f6）跑同套 audit 做基线：**main 也是 162/186、24 个 FAILED，且 24 项排序后逐字节一致**。即本 P1 **新增失败 0**（详见 PITFALLS #127 对这 24 个既有失败的定性）。
- 失败路径：见「遗留」——这 24 个既有失败不在本 P1 修（独立任务）。
- 没验证到的部分：未跑真 Edge CDP 的 `ui:tabs` / `ui:audit`（需要图形桌面 + 真浏览器，属于发布/集成阶段）；未做逐组件人工点击回归（P1 是纯搬运，交由 render 冒烟 + contract 覆盖）。

## 遗留 / 后续

- P2–P5（见方案文档）：P2 加 SettingsCtx 删 `window.__coreechoToast` 与哨兵键；P3 TABS 数据表 + 扩展 slot；P4 修三条用户可见事故（脏判定误报 / JSON 静默失败 / 安装超时静默）；P5 样式收敛 + 门禁升级。
- `OverviewTab` 仍是单函数 761 行（未拆函数体），拆单函数属 P2+ 逻辑改动，P1 不动。
- 需要补的测试：无（P1 未改逻辑；若 P2 起引入 Context，届时补 contract）。

---

## 发布交接块（给发布会话）

- **分支**：`feat/ui-client-refactor` @ main 78405f6，工作树 `C:\Users\Muxi\coreecho-ui-client-refactor`。合并方式由用户拍板；按 AGENTS §1.9 独立工作树、禁 `git add -A`，本次改动按路径精确 add。
- **产物已重建**：`lib/client.js` 已跟 client-src 一致（679,055 bytes）。发布前可再跑一次 `npm run build:client` 确认产物与源码同步（应无 diff）。
- **test:audit 基线**：162/186（24 失败）与 main 完全一致，**本轮新增失败 0**。发布时这 24 个红是既有基线（字符串耦合 + 环境），不要在本轮修，也不要当成本次回归。
- **不碰版本号**：CoreEcho 仍 1.0.0，版本发布/RELEASE-QUEUE 由发布会话负责。
- **备份位置**：`_backups/client-src-pre-P1-20261127-081951/`（整目录，回滚即整目录覆盖 `client-src/`）。
