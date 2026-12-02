# 2026-11-21 Phase 5 第一波：CORE 提示词接线块抽成依赖注入工厂

## 1. 交付

`src/bridge/core-line.js`（新，~150 行）：导出 `createCoreLine(deps)` 工厂 + `CORE_LINE_VERSION`，把原先内联在 `src/bridge.js` 的 `corePromptLine` / `appendCoreShadow` 两个函数搬进独立模块。bridge.js 净删 66 行，只留一行 `const { corePromptLine } = createCoreLine({...})` 构造。**纯搬运，行为零变化**。

## 2. 链路与机制

- **原位置**：`src/bridge.js` `appendCoreShadow`（:15925，8MB 轮转 .1）+ `corePromptLine`（:15938，依赖 12+ bridge 私有函数 + 可变闭包 `coreFailAt`），调用点 :16114 `const coreLine = corePromptLine(...)`。
- **新结构**：`createCoreLine(deps)` 把 `fs/path/coreDir/log/appendBridgeLog/readUnifiedMemorySettings/normalizeCoreTerminalConfig/readMemoryCardForRecall/selectVisibleRecords/getOwnerQQ/personRelations/personFocusV2/queryCore/coreShadowRecord/corePromptBlock` 全部作为依赖参数构造时注入；模块自身零 import、零全局读取。返回冻结的 `{corePromptLine, appendCoreShadow}`。
- **三态**（`memoryCard.core`，逻辑原样搬运）：都不开 → 零成本 `''`；`shadow:true` → 子引擎全开、跑决策但只写 `core-shadow.jsonl`、`return ''` 不注入；`enabled:true`（非 shadow）→ 按显式子引擎配置注入 prompt。失败 60s 节流 + 返回空，绝不拖垮唤醒链路。

## 3. 关键设计决定（含对设计稿的纠正）

**设计稿 §7.1 原判断「这两个函数是纯函数块、不依赖 bridge 内部状态、harness 原样跑绿不用改」——核实为错。** `corePromptLine` 依赖 `readUnifiedMemorySettings` / `readMemoryCardForRecall` / `selectVisibleRecords`（memory-card import）/ `personRelations` / `personFocusV2` / `appendBridgeLog` / `log` / `cfg.ownerQQ` / `COREECHO_DIR` / `fs` / `path` / `normalizeCoreTerminalConfig` / `queryCore` / `coreShadowRecord` / `corePromptBlock`，还有可变闭包 `coreFailAt`（失败日志节流）。

因此选**依赖注入工厂**而非直接搬函数：
- 收益：模块可独立单测（假 deps 精确断言三态 / 子引擎配置 / 影子落盘 / 节流）；bridge 与模块边界是一份显式依赖清单，第二波拆状态块可直接照此模式。
- 取舍：VM harness 必须加一行 `...coreLineModule` context 注入——因为 harness 会按行删掉 bridge 顶层 import（`scripts/audit-bridge-harness.mjs:189-205`），不注入就 `ReferenceError: createCoreLine is not defined`。「harness 原样绿」在依赖注入方案下不成立，改为「harness 加一行注入后绿 + 黄金样本逐字一致」。
- 备选（未取）：把函数留在 bridge.js 只抽内部纯计算——收益太小，bridge 没瘦下来，违背拆解目标。

## 4. 沙盒验证

- `test:core-line`（新，10 条）：常量/冻结、三态、子引擎全开 vs 按显式配置、enabled+shadow 优先级、venue 判定、好感阈值+自己人未批压 3、失败节流只记 1 次、影子写失败静默、8MB 轮转。全绿。
- `test-core-wiring`（VM harness）：运行整份 bridge.js，golden 6 场景一致。绿。
- `test-core-shadow`：金丝雀⑨跟随搬迁——从「bridge.js 含 `coreShadowRecord(`」改为「bridge.js 含 `createCoreLine(` + 抽出的 core-line.js 的 shadow 分支只记一行、`return ''`、无行为驱动」。绿。
- `test:golden-wake`：6 场景逐字一致（抽取前后输出 sha256 不变）。绿。
- 其余 core 测试（contract/service-wiring/rev-sync/perceive/brainline/bugfix/memory-consolidation/gist/forever）全绿。
- `test:audit`：**155/180**，25 个失败全部是基线清单子集（本轮 test-cua flaky 又失败，回到 25；此前几轮它恰好过是 24），零新增回归。

## 5. 踩坑

1. `package.json` 加 script 时 PowerShell 双引号里的 `\n` 是字面量，写出非法 JSON（`Error: Expected double-quoted property name`）；写临时 .cjs 用 `Bad/good` 精确替换 + `JSON.parse` 校验才修好。教训：改 package.json 用 node 校验，别用 PowerShell 内联 `\n`。
2. `test-core-shadow` 金丝雀硬编码「观测点在 bridge.js」，抽取后失效（`AssertionError: 唯一观测点应在 bridge`）——测试跟着搬到 core-line.js，守的东西（唯一观测点 + shadow 不注入）不变。这类结构断言在拆解期会随模块位置变动，属预期维护。
3. 第一版 bridge.js 里我写了 `const coreLine = createCoreLine(...)` + `const {corePromptLine} = coreLine`，但 :16114 已有局部变量 `coreLine`（提示词字符串）——虽在不同函数作用域不冲突，仍改成直接解构避免混淆。

## 6. 爆炸半径 / 生效 / 回滚

- **爆炸半径**：只动 `src/bridge.js`（删 66 行内联 → 一行构造）、`src/bridge/core-line.js`（新）、VM harness（加 2 行）、`test-core-shadow`（金丝雀搬迁）、package.json（1 script）+ 两份文档。**线上行为零变化**：三态逻辑逐字搬运，golden 6 场景逐字一致即证据；`@localpatch:bridge-core-line` 标记齐。
- **生效**：纯代码结构改动，不需要重启桥接即可保证行为不变（未重启，黄金样本是证据）；本分支尚未合入主检出。
- **回滚**：删掉 core-line.js 的 import + 构造、把 bridge.js 的两个函数内联回去、harness/test 还原——或整体 revert 本提交。

## 7. 残余 / 发布交接块

- 残余：第二波状态块（门控/鱼群/token 先提 `bridgeState` 再抽 guards.js）、第三波主链零件（prompt-*.js）未动；本波只验证「抽取流程 + 三层守门」跑通。
- 未重启桥接、未点火（能力仍默认关零接线）。

> **发布交接块（可直接转发）**
> 标题：Phase 5 第一波 · CORE 提示词接线块抽成依赖注入工厂
> 交接对象：下一会话（继续 Phase 5 第二波）
> 改了什么：src/bridge.js 净删 66 行；新增 src/bridge/core-line.js（createCoreLine 工厂）；VM harness 加 coreLineModule 注入；test-core-shadow 金丝雀跟随搬迁；package.json +test:core-line。
> 为什么：Phase 5 拆 bridge.js 第一波，验证「抽取 + 三层守门」流程，同时给 bridge 瘦身。核实后发现设计稿「纯函数块」判断错误，改用依赖注入工厂。
> 验证：core-line 单测 10 条 + VM harness + golden 6 场景逐字一致 + core-shadow 金丝雀全绿；audit 155/180 零新增回归。
> 下一步：第二波——门控/鱼群/token 先提 bridgeState，再抽 src/bridge/guards.js；继续用 golden + 金丝雀守门。
> 回滚：revert 本提交即可，线上行为未变、未重启桥接、未点火。
