# 移除「每日 token 额度」子系统（保留花费统计与省钱清单）

> 用户请求：m01276「token额度拆了」→ 追问后拍板「整体移除这个功能」，并在第二问明确 **只砍额度，保留花费统计（推荐）**（额度页里混着 CostCard 花费卡 / SaveTokenEntry 省钱清单）。
> 前置：2026-11-27 已完成 P1/P2（设置页拆分与状态收敛）与「更新」子系统移除（ddf7fc5 + 5905e5f）。
> 本次分支：`refactor/remove-token-budget`（base = main 5905e5f）。

## 1. 现象（做之前的状态）

设置页第 8 个标签「Token 额度」维护每日花费上限：QQ / B站 / 其他 分项 + 总额度，按自然日累计，超过 100% 拦截，80% 弹一次提醒。它横跨四层：

- 插件服务 `plugins/coreecho/lib/token-budget.js`（703 行）：从 `session/event` 累计当日用量、写 `state/token-budget.json`，并给桥接暴露当日快照。
- 桥接 `src/token-budget.js`（391 行）：桥接侧读账本、`evaluateBudget` 判定、`blockMessage` 文案。
- 桥接闸门：QQ 唤醒/发送、B站 调度、黑话学习、自动回复回访等 8 处 `evaluateBudget` 调用点。
- 客户端 `tabs/TokenTab.js`（244 行）+ 主组件预算状态/30s 轮询/save 时 POST `/token-budget`/80% 弹窗。

用户说明「只在本地维护」后，这套远程/分项额度只剩维护成本：它拦的是 AI 自己的调用，误拦时用户看到的只是「不回消息」，排查链路长（bridge.log → 快照 → 自然日边界）。

## 2. 环境

| 项 | 值 |
| --- | --- |
| 仓库 | C:\Users\Muxi\coreecho-ui-client-refactor（worktree，分支 refactor/remove-token-budget）|
| 基线提交 | 5905e5f（main）|
| 备份 | `_backups/client-src-pre-P1-*`（P1 用）、`_backups/remove-update-subsystem-*`、本次 `_backups/remove-token-budget-20261127-114820`（11 文件）|
| 门禁 | build:client / test:client-render / test-client-contract / test-ui-contrast / `npm run test:audit` |

## 3. 根因（为什么是「拆」而不是修某一行）

额度子系统的状态被复制到三处：插件服务内存 + `state/token-budget.json` + 桥接每轮 `readDailyUsage` 的只读快照。任何一处不一致都会让「明明没超限却不回消息」。正确做法不是修同步，而是**取消这个约束本身**（用户拍板），把「花费」与「限制」解耦：花费账本保留（只读展示），额度闸门整体删除。

## 4. 完整逻辑（链路 / 机制 / 爆炸半径 / 取舍）

链路（删前）：
`session/event` → `tokenBudget.ingestEvent`（累计日用量、写 json）→ 桥接 `readDailyUsage`/`readBudget` → `evaluateBudget(usage, limits)` → 各闸门 `return blockMessage(...)`；客户端 `GET /token-budget` 展示 + `POST` reset/add/save 改 `config.json.limits`（四本账共用同一个 limits 结构）。

爆炸半径：额度与四本账 `limits` 共享结构；桥接 8 处调用点分布在唤醒/发送/黑话/B站调度；客户端有轮询与保存前写盘；测试有 3 个专项 + 2 个混合断言（token-guard、contract）。

取舍：
- 保留 `config.limits`（四本账 B站 仍用同一结构，store.js 与 tools/lib/limits.mjs 同源），本次不动。
- 保留 `src/token-guard.js`（**唤醒次数** 防爆破，与花费无关）和 `src/token-ledger.js` + `model-prices.js`（花费账本，CostCard 数据源）。
- 保留 CostCard / SaveTokenEntry（省钱清单），入口从「额度页顶部」改为「QQ 页花费卡下方」。
- 删除 `src/token-budget.js`、`plugins/coreecho/lib/token-budget.js`、`plugins/coreecho/lib/token-usage-pure.js`（唯一引用方是 lib/token-budget.js）。

生效方式：插件服务与桥接代码改动需重启 DSH / 桥接进程；客户端改动刷新设置页即生效（`lib/client.js` 已重建）。

## 5. 修法（改动清单）

### 5.1 删除文件（3）

| 文件 | 行数 |
| --- | --- |
| `src/token-budget.js` | 391 |
| `plugins/coreecho/lib/token-budget.js` | 703 |
| `plugins/coreecho/lib/token-usage-pure.js` | 123 |

### 5.2 插件后端

| 文件 | 改动 |
| --- | --- |
| `plugins/coreecho/lib/index.js` | 删 import、`createTokenBudgetService` 块、session/event 内 `ingestEvent`/`isTrackedSession` 两行（contextTelemetry 改为无条件 ingest）、persona 分类器参数、scheduler opts 传参、`handleTokenBudget` 整函数、路由 `tokenBudget:`、dispose 调用 |
| `plugins/coreecho/lib/api-dispatch.js` | 删 `'token-budget': 'tokenBudget'`（否则 EXACT_HANDLERS 会调到 undefined）|
| `plugins/coreecho/lib/scheduler.js` | 删 `tokenBudget` 参数、`logBudgetBlocked`/`budgetBlockedNow`、`promptBili` 内 block 抛错块、5 处 tick 前闸门调用 |
| `plugins/coreecho/lib/persona-classify.js` | 删 `tokenBudget` 参数与 `recordExternalUsage` 块，并清掉随之变死的 `usage` 变量 |
| `plugins/coreecho/lib/store.js` | 不动（`limits` 四本账仍用）|

### 5.3 桥接

| 文件 | 改动 |
| --- | --- |
| `src/bridge.js` | 删 token-budget import 的 4 个函数、`/api/tokens/daily`、`bridgeBudgetLimits`、`bridgeDailyUsage`、`learnerBudgetBlock`（含 2 处调用）、`tokenGuardWakeBlock` 内 budget 块、`turnBudgetHits`；保留 `localDayKey` 并在本地实现（仅早安状态用）|

### 5.4 客户端

| 文件 | 改动 |
| --- | --- |
| `client-src/index.js` | 删 TokenTab import / TABS 项 / 预算 state / `applyBudget`+`loadBudget` / 初始 effect 里的 loadBudget / 30s 轮询 / `budgetDirty` 与 dirty 合成 / save 前 POST /token-budget / notify 文案 / reload 里的 loadBudget / reset 里的 setLimitDraft / renderTab 分支 / ctx 四字段 / 80% tokenAlert 弹窗 |
| `client-src/tabs/TokenTab.js` | 整文件删（-251 行）|
| `client-src/tabs/QQTab.js` | import 改 `{ CostCard, SaveTokenEntry }`，在 CostCard 下方渲染 `h(SaveTokenEntry, { set, setUnified, qq: cfg, unified, toast, compact: true })` |
| `client-src/styles.js` | 删 `.qbw-budget-*` 31 行 |
| `client-src/utils.js` | 预算格式化函数**暂留**（无调用方），注释标注留待 P5 清理 |
| `client-src/fields.js` | Token 防爆破 group 的 note 去掉「每日花费/额度已迁移到 Token 额度页」|
| `client-src/tabs/MemoryTab.js` / `PurposeTab.js` | 删额度相关注释/文案里「受 token 额度约束」的表述 |

### 5.5 测试与夹具

| 文件 | 改动 |
| --- | --- |
| `scripts/test-token-budget.mjs` / `-service` / `-bridge` | 删除（3 个）|
| `scripts/test-audit.mjs` | 清单删这 3 项 |
| `scripts/audit-bridge-harness.mjs` | 删 `import * as tokenBudget`、shim 返回对象里的 `bridgeDailyUsage, learnerBudgetBlock`、以及 spread `...tokenBudget`（这三处会让 **所有** 用 harness 的测试在 evalmachine 里 `ReferenceError`）|
| `scripts/test-token-guard.mjs` | 删每日额度快照 5 条断言；`client` 断言改读 client-src 源码树（打包产物会把中文转 `\uXXXX`）|
| `plugins/coreecho/scripts/test-client-contract.mjs` | Token 额度页整组断言改为「已移除」断言；`/token-budget` 断言收窄为 `api("/token-budget"`（避免误伤 `cards/token-budget.js` 的 import 路径）|

### 5.6 文档

`README.md`（11 个标签、硬闸门、花费行）、`docs/guides/UI-AND-CONSOLE.md`（2.8 节标已移除 + 保留说明）、`docs/guides/DATA-AND-CONFIG.md`（token-budget.json/token-alert.json 停写说明）、本 case、`docs/cases/README.md`、`docs/PITFALLS.md`。

## 6. 验证

- `npm run build:client` → 606.2kb，无 import 警告；重建后 `git diff` 无产物漂移（提交前复核）。
- `npm run test:client-render` → `client render smoke OK（13 个组件，11 个页面模块）`（TokenTab 删除后 14→13、12→11）。
- `node plugins/coreecho/scripts/test-client-contract.mjs` → `client contract tests OK`。
- `node plugins/coreecho/scripts/test-ui-contrast.mjs` → `✅ 界面可见性检查通过`。
- `node --check` 覆盖 lib/index.js、api-dispatch.js、scheduler.js、persona-classify.js、src/bridge.js、全部改动测试 → 全 OK。
- 全量 `npm run test:audit` → **159/181，22 FAILED**；与基线（162/184，22 FAILED）**逐名一致，NEW 为空**；脚本总数 184→181（删 3 个额度专项）。
- 未验证：真浏览器 CDP 的 `ui:tabs` / `ui:audit`（需图形桌面，留发布环节）；`test-release-manifest` 仍红属预期（清单需在提交后重生成，见遗留）。

## 7. 遗留

1. `test-release-manifest` 需在本次提交后按 5905e5f 同法重生成并单独 chore(release) 提交（清单必须指向已提交的 blob）。
2. `client-src/utils.js` 的 `parseBudgetInput/formatBudgetInput/fmtMoney/fmtTokenNum/fmtBudgetValue/budgetRatio/fmtPercent` 已无调用方，留待 P5 样式/工具收敛一并删（本 case 已在注释里标注）。
3. `state/token-budget.json`、`state/token-alert.json` 旧文件仍可能留在用户机器上，不再读取也不再写入；需要时可手动删。
4. `docs/CORE-HUB-REFACTOR.md` 等处仍有「token 额度」历史叙述，属历史记录不改。
5. 22 个 audit 红仍是长期字符串耦合基线（见 PITFALLS），与本次无关。

## 8. 发布交接块

- 分支：`refactor/remove-token-budget`，base `5905e5f`（main）。
- 提交：本 case 所在提交（refactor(client): 移除每日 token 额度子系统…），随后一条 `chore(release): 重新生成 release/install-manifest.json`。
- 产物：`plugins/coreecho/lib/client.js` 已重建（606.2kb），`git diff` 与源码同步。
- 配置兼容：`config.json` 里的 `updates`（上一轮已删）与额度相关 `limits` **保留**；额度闸门不再读取任何 `limits` 字段。
- 回滚：`_backups/remove-token-budget-20261127-114820` + `git revert` 两条提交。
- 不碰版本号：版本与发布由发布会话统一处理。