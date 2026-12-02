# 2026-11-21 · Phase 5 第二波本体抽取：评估后决定跳过

## 现象

Phase 5 按设计稿 §7.1 三波推进。第一波（`core-line.js` 依赖注入工厂）+ 第二波前置安全网（`golden-guards` 副作用快照）已完成并合流。第二波本体原计划「提 `bridgeState` → 抽 `src/bridge/guards.js`」。动手前先做收益评估（AGENTS §1「先算收益再选路线」），结论是**跳过本体抽取**——这是有意的「不做」，不是拖延。

## 评估依据（实测，非推测）

| 指标 | 数值 | 来源 |
|---|---|---|
| `bridge.js` 总行数 | 18374 | `Measure-Object -Line` |
| 待搬胶水（鱼群块 12290-12434 + token 块 12436-12750） | 460 行 = **2.5%** | 同上 |
| 已在独立模块的纯判定 | `fish-guard.js` 270 + `token-guard.js` 131 + `token-budget.js` 421 + `attend-gate.js` 123 + `wake-policy.js` 33 = **978 行** | 文件行数 |
| 胶水函数被引用次数 | `reportLimitEvent` 8 处、`fishGuardSendBlock` 6 处、`tokenGuardSendBlock` 5 处、`evaluateConversationFishGuard` 6 处、`tokenGuardWakeBlock` 2 处 | `grep` src/bridge.js |
| 共享可变状态 | 4 个：`fishChatWindows`(:10100) / `fishGroupNames`(:10099) / `perGroupCostCache`(:12581) / `lastLearnerBudgetLogAt`(:12492) | 读码 |

## 机制：为什么跳过是对的

1. **目标已达成**。设计稿原话「把判定逻辑抽成输入 `(bridgeState, msg)` 输出 `{allow, reason}` 的纯函数」——这 978 行独立模块就是。bridge 里剩的 460 行**不含任何判定**，全是「把结论写进状态/审计/落盘」的编排胶水（写 `st.fishGuard` + `saveSocialV2State()`、`gateEvents.record()`、占 `st.tokenTurnSent`、`appendAttendShadow()`）。抽它不会新增任何可复用能力。

2. **假解耦**。抽完 `guards.foo()` 只是把 `foo()` 换个前缀，但要付：20+ 依赖注入 + 4 个共享可变状态单实例保证 + 跨 3 作用域改调用点（main 闭包 / 顶层函数 / HTTP 路由 6 处 + 8 处审计）。`fishGroupNames` 还被 `groupNameForMemory`(:17102) 引用、`fishChatWindows` 被 :17504 引用——不能连定义搬走，必须注入引用。

3. **风险不对称**。漏注入依赖属运行时 undefined，只有跑到那条路径才暴露，`golden-guards` 只比副作用快照、守不住这类问题。项目已在 `?rev=` 双实例、`coreLine` 同名上栽过两次。

4. **对比第一波**。`core-line` 依赖全是只读查询、抽完可独立单测（真解耦）。第二波搬的是读写共享状态 + 落盘 + 占额度的活路径，性质不同。

## 取舍

- **做**：保留 `golden-guards` 作为长期安全网。它的价值已兑现——现在能抓 `fish-guard`/`token-guard` 的副作用回归，这才是拆桥的前置条件。
- **不做**：`guards.js` 本体。省下 460 行搬家 + 20+ 依赖注入的工程量。
- **留后路**：若将来真要动 bridge 主链（第三波），这 4 个共享状态仍是难点，届时优先考虑「只抽只读子集」，而非全量搬。

## 验证

- 决策只改文档（设计稿 §7.1 三处 + 本文），不改任何代码，无测试影响。
- 合流后的主检出已验证：13 个 core 测试全绿、audit 155/180 零新增回归（见 `2026-11-21-golden-guards.md`）。

## 发布交接块

> **改了什么**：仅文档——设计稿 §7.1 记录第二波本体抽取「评估后跳过」及收益账，Q7 行同步；新增本 case。
> **为什么**：判定逻辑早已独立成 978 行纯模块，bridge 里剩 460 行（2.5%）不含判定的副作用胶水，抽它属假解耦、风险大于收益。
> **爆炸半径**：零。无代码改动。
> **生效/重启**：无需重启。
> **验证**：无代码变更，沿用合流后 13 测试全绿 + audit 155/180 的结论。
> **回滚**：删文档即可。
