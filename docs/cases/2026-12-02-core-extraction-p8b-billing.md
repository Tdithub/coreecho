# 2026-12-02 核心提取 P8b：账单报表迁入 coreecho-plus，计量留核心

## 链路和问题

计划书把 `token-ledger` `billing-report` `model-prices` 三个模块都列为「计费」待搬。动手前查依赖后发现，三个模块不是同一层。

## 机制及取舍

- **`billing-report.js` 搬走**：它只服务账单报表（`plugins/coreecho/lib/billing.js`、`scripts/billing-report.mjs`），属于附加功能。`git mv` 到 `plugins/coreecho-plus/lib/`，不留转发壳；它对 `model-prices` 的引用改为反向指核心。
- **`token-ledger.js` 留核心**：`src/context-telemetry.js:19` 用它的 `usageOfEvent` 算上下文用量，桥接 `:11606` / `:16106` 用 `sessionTotal` / `sessionContextTokens` 做会话滚动（rollover）基线。这些属于唤醒和上下文装配，是核心职责（计划书 §三 第 5 条）。
- **`model-prices.js` 留核心**：`plugins/coreecho/lib/scheduler.js:42` 的峰谷调度、`context-telemetry`、`token-ledger` 都依赖它。
- `test-plus-bundle` 的 P8 表加入 `billing-report`，`CORE_OK` 白名单加入 `model-prices`。

## 影响、验证与回滚

- 全量 `npm run test:audit`：233/246 scripts passed（另 13 条跳过：环境不在，见各自输出里的「⏭ 跳过」）.；`plugins/coreecho` `npm test` 全绿；`node scripts/billing-report.mjs` 实跑能生成账单。
- 回滚：revert 本提交即可，没有运行时路径耦合。
