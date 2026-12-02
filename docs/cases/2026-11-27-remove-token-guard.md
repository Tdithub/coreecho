# 移除「唤醒次数防爆破」整套子系统（token-guard）

> 引用：用户 m01698「唤醒次数防爆破 token-guard.js（和花费无关，没动）这个不要」；上一步 case [remove-token-budget](2026-11-27-remove-token-budget.md)（每日 token 额度，保留花费统计）。

## 现象

`src/token-guard.js`（137 行）是「唤醒次数防爆破」闸门：每日最多醒 20 次 / 私聊 10 次 / 最短间隔 2 分钟 / 每日花费上限 8 元 / 每次醒来最多发 8 条出站。它与「花费统计」（token-ledger + model-prices + CostCard）无关，用户拍板整套删。

影响面：删掉后，QQ 桥接不再对「醒来次数/间隔/每日花费/出站条数」做 token-guard 拦截；「每次醒来最多发 8 条」这一条也一并删除（`maxOutboundPerTurn`）。

## 环境

| 项 | 值 |
|---|---|
| 系统 / DSH 版本 | Windows，DeepSeek Harness（资源内 checkout） |
| CoreEcho 版本 | v1.0.0（未动版本号） |
| 安装方式 | git worktree，主仓库 C:\Users\Muxi\coreecho |
| 工作树 | C:\Users\Muxi\coreecho-ui-client-refactor |
| 分支 | refactor/remove-token-budget（base 5905e5f，已含 58dc900 token-budget + e811c13 manifest） |
| 备份 | `_backups/remove-token-budget-20261127-114820`（含删除前的 token-guard 相关文件） |

## 根因

1. 与 token-budget 同源：只在本地维护、追 GitHub/额度无收益，属于要裁掉的「额度」语义。
2. token-guard 是**三类闸门**——① 每日醒次数/间隔/花费上限（`evaluateWakeBudget`）、② 每次醒来出站条数（`evaluateOutbound`）、③ 直呼/私聊绕过（`directBypassGap/Day`）。用户要连同 ②「每次醒来最多发 8 条」一起删。
3. 它不只是 `src/token-guard.js` 一个文件，而是深深嵌在 bridge 的唤醒/发送两条主链路里（grep 命中 bridge.js 53 处），另有 status 透传、config 归一化、提示词行、doctor 体检、plugin-bridge/plugin-index 透传、fields.js「Token 防爆破」字段组、OverviewTab「叫不醒它」warnbox。

## 完整逻辑

- **链路**：`token-guard.js`（evaluateWakeBudget/evaluateOutbound/isFreeWakeReason/localDayStart/msUntilNextLocalDay）← `bridge.js`（`tokenGuardWakeBlock` 唤醒闸门 + `tokenGuardSendBlock` 5 处发送闸门 + `wakeGuardSnapshot` status + config 归一化 + 提示词行 `tokenGuardLine`）← 客户端 fields.js「Token 防爆破」组 + OverviewTab warnbox + doctor 体检。
- **机制（删的时候要分清哪些该留）**：
  - `directWake` 计算（`groupProfile` 判断大群/小群 + `isSmallGroupDirectWake`）**保留**——它被 attend-gate 影子评分和 `directBypass` 复用。
  - `directBypass`：原 `directWake && tokenGuardCfg().enabled !== false && tokenGuardCfg().directBypassGap !== false` → 简化 `directWake`（direct 唤醒越过限频，语义对齐原注释「被直接 @/叫到/提问/拍一拍时强制实时唤醒」）。
  - attend-gate 影子评分块引用了 tokenGuardCfg/localDayStart/wakeBudgetTimesOf/wakeCapFor/tokenWake，**不删 attend-gate**（独立 shadow 功能，`computeAttendScore` 的 quota 因子在 maxDay=0 时返回 1），改为中和输入：`dayCount=0; maxDay=0;` 且 `actual: { blocked: false, blockReason: '' }`。
  - `wakeBudgetTimes` / `st.tokenTurnSent` / `st.lastWakeBlock` 删完逻辑后**留作惰性死字段**（`wakeBudgetTimes` 仍参与状态文件默认/迁移/持久化/push，零读者），不清理以控爆炸半径。
  - `wakeTimes`（唤醒限频用）**保留**；`localDayStart`（token-guard 导入）随删除，但 `/api/tokens/summary` 还用 → 补本地实现（`localDayStart(now)` 返回本地 0 点毫秒）。
  - `mcPlayingNow`（[localpatch:mc-wake-gap]）与 `perGroupSpentToday`+`perGroupCostCache` 唯一调用方都是 `tokenGuardWakeBlock` → 一并删。
  - ops-log 的 `guard` 分类（`/\[token-guard\]|跳过唤醒/`）是 token-guard 专属 → 整个分类删（fish-guard/channel-gate 的「跳过唤醒」日志都含「唤醒」，会被 wake 分支先吞，guard 计数器本就没别的用途）。
- **爆炸半径**：src/bridge.js 53 处（含 5 处发送闸门、唤醒闸门、status、config 归一化、提示词行、5 个辅助函数）+ 27 个文件。
- **取舍**：attend-gate 保留但中和 vs 整删——选前者（它是独立的「值不值得醒」影子评分，quota 只是它一个输入，maxDay=0 即自动退化）。
- **生效重启**：改的是 bridge/plugin 逻辑，DSH 桥接重启后生效；客户端 settings 页需要重新 build。

## 修法

删除文件（2）：
- `src/token-guard.js`（137 行）
- `scripts/test-token-guard.mjs`

修改文件（见下表；客户端产物 lib/client.js 为 rebuild 结果）：

| 文件 | 改动 |
|---|---|
| src/bridge.js | 删 import、tokenGuardCfg/wakeBudgetTimesOf/wakeCapFor/wakeGuardSnapshot/perGroupSpentToday/mcPlayingNow/tokenGuardWakeBlock/tokenGuardSendBlock/resetTokenTurn、5 处发送闸门 tokenBlock、status wakeGuard、config 归一化白名单 `'tokenGuard'`、提示词行 tokenGuardLine、唤醒闸门 tokenWake 块、记账 freeWake/wakeBudgetTimes/lastWakeBlock/resetTokenTurn、目的机制 budgetBlock；`directBypass` 简化；attend-gate 影子中和；补本地 `localDayStart`；`wakeBudgetTimes` 持久化改惰性 |
| src/ops-log.js | 删 `guard` 分类（counters + classify） |
| plugins/coreecho/lib/index.js | 删 `wakeGuard` 透传 |
| plugins/coreecho/lib/bridge.js | 删 `wakeGuard` 透传 |
| plugins/coreecho/lib/doctor.js | 删「今日唤醒额度」块 |
| plugins/coreecho/lib/client.js | rebuild（601.9kb） |
| plugins/coreecho/client-src/fields.js | 删 cost map tokenGuard 项 +「Token 防爆破」字段组 + 两处文案引用 |
| plugins/coreecho/client-src/tabs/OverviewTab.js | 删「叫不醒它」warnbox |
| scripts/audit-bridge-harness.mjs | 删 import、默认关 tokenGuard 三行、返回对象枚举 + spread 引用 |
| scripts/golden-guards.mjs + golden/guards-side-effects.json | 删 2 个 token 用例，重录 golden（2 scenarios） |
| scripts/test-token-economy.mjs | 限频用例 reason `'question'`→`'history'`（direct 语义变化） |
| scripts/test-ops-log.mjs | guard 分类删后重写（五类） |
| scripts/test-allowlist.mjs | 删读 src/token-guard.js 断言 |
| scripts/test-session-rollover.mjs | 删 perGroup/tokenGuard UI 断言 + 示例配置 |
| scripts/test-snowluma-channel-gate.mjs | 删 `tokenGuard: { enabled: false }` |
| scripts/test-audit.mjs | 删注释 + test-token-guard 列表项 |
| plugins/coreecho/scripts/test-client-contract.mjs | 删 Token 额度页断言 |
| config.example.json | 删 tokenGuard 块（11 键） |
| docs/guides/DATA-AND-CONFIG.md、UI-AND-CONSOLE.md、MODULE-BRIDGE.md、plugins/coreecho/README.md | 同步删 tokenGuard 相关行/步骤/枚举 |
| docs/PITFALLS.md | 追加条目 + 修复 3 处历史控制字符损坏 |

## 验证

- `node --check` 15 个改动文件 + config.example.json JSON.parse 全 OK。
- `npm run build:client` → 601.9kb，无 import 警告。
- `npm run test:client-render` → 「client render smoke OK（13 个组件，11 个页面模块）」。
- `node plugins/coreecho/scripts/test-client-contract.mjs` → OK。
- `test-ui-contrast` → ✅。
- `node scripts/golden-guards.mjs` → 2 scenarios OK（重录后 check 通过）。
- `npm run test:audit` → **158/180 = 22 个 FAILED，与基线逐名一致（新增 0）**；test-token-guard 已移除、test-token-economy 修后转绿。
- 没验证到的部分：真 Edge CDP 的 `ui:tabs`/`ui:audit`（需图形桌面 + 真浏览器，属发布/集成阶段）。

## 遗留

- test-release-manifest 仍红：清单停在 5905e5f（P1/P2/P3 遗留），提交后干净树上重生成 `release/install-manifest.json` 即绿。
- 22 个长期字符串耦合/环境基线失败，与本次无关。
- `wakeBudgetTimes`/`st.tokenTurnSent`/`st.lastWakeBlock` 成惰性死字段，未清理（等一次性状态文件迁移时再清）。

## 发布交接块

- 分支：refactor/remove-token-budget @ 5905e5f（本 case 提交在其后）。
- 产物已重建（lib/client.js 601.9kb，源码同步）。
- audit 基线：158/180 = 22 失败，新增 0；提交后需 `node scripts/release-manifest.mjs` 重生成清单。
- 未碰版本号（仍 1.0.0）。
- 备份：`_backups/remove-token-budget-20261127-114820`。
