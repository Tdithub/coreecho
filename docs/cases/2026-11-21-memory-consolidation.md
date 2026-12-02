# 案例：§27 三机制纯函数模块（效价翻转 / 闪光灯 / 睡眠巩固）

- 日期：2026-11-21
- 关联：设计稿 `docs/CORE-CENTRIC-ARCHITECTURE.md` §2.3 gap 表 §27a/b/c、§11 Q11；v18 规格 `D:\Downloads\emotion_memory_system (2).py`（`encode_with_update`:1140 / `encode_flashbulb`:1159 / `sleep_consolidate`:1170）
- 状态：待发布（纯函数、默认关、零接线）

## 1. 需求 / 为什么做

用户 m01618 纠正把我初判的「§27 暂缓」推翻：三机制都是核心，不是探索层——
- **效价翻转**：同 target 从「喜欢」翻成「讨厌」时，不能新增一条矛盾副本，要更新旧记忆（一致性硬伤）。
- **闪光灯**：高惊讶 + 高情绪的事记得更牢、更久——这是「每个信息权重不一样」的落地，不是锦上添花。
- **睡眠巩固**：不是衰减配角，是「core 判断要不要休眠 + 活跃度控制」的一等机制（attend-gate 的 fatigue 只是单轮权重，不是完整节律）。

## 2. 修法 / 链路机制

新增 `src/memory-consolidation.js`（[localpatch:memory-consolidation]，~250 行，零 IO），按 v18 源码一比一实现：

| 函数 | v18 对应 | 行为 |
| --- | --- | --- |
| `resolveByTarget(incoming, existing, cfg)` | `encode_with_update` | 找到同 target、效价符号相反且两边幅度都 > CONFLICT_THETA(0.3) 的旧记录 → 返回 update 决策（gist/效价/A/I/label 用新的，W+0.5、confidence+0.05、versions 追加、保留旧 id）；否则 add。纯函数，不写卡。 |
| `applyFlashbulb(record, surprise, ctx, cfg)` | `encode_flashbulb` | surprise>0.7 且 I>0.5 → 打标 + W+1.5 + 置信拉满 + 存情景快照 + 记 flashDecayFactor(0.3)；不动入参，返回新冻结副本。 |
| `flashbulbDecayFactor(record, cfg)` | forgetting-curve 的 λ 乘子 | 闪光灯记录衰减 ×0.3，普通 ×1。 |
| `shouldSleep({lastActivityAt, now, recordCount, cfg})` | —（休眠判断，活跃度控制） | 空闲 ≥30min 且有记录 → shouldSleep=true；关着/记录太少/还在活动 → false。纯判断。 |
| `sleepConsolidate(records, cfg, now)` | `sleep_consolidate` | W≥1.0 重放（+0.3、置信+0.05）；未重放 ×(1−0.02)（闪光灯 ×(1−0.02×0.3) 更慢）；全员情绪剥离 V/A/I ×(1−0.3)；不删记录。返回新记录数组 + 审计。 |

关键设计决定：
- **纯函数、零 IO、零写文件**：只算决策和新记录快照，真正写 memory-card.json 由宿主在 ingest / 维护期执行。理由同 forgetting-curve——避免双头写同一字段，也避开 `?rev=20261117-inboxids` 双实例坑。
- **复用 `W_MAX`**：从 `forgetting-curve.js` import（同刻度 10），不重复定义。
- **字段用记忆卡现有命名**：`weight` / `confidence` / `eValencePos`/`eValenceNeg`/`eArousal`/`eIntensity` / `eLabel` / `versions` / `flashbulb` / `snapshot`。
- **三条不变式**（v18 §一）：进 W 的量全非负；效价符号只在检索/抑制/决策通路；不删记录（删除归淡化池/维护器）。
- **全部默认关**：`enabled:false`，零接线 —— 先备能力，接 ingest / 维护期是后续会话的事（脑线是它们的 consolidate 输入源，先立脑线再挂三机制）。

## 3. 沙盒验证

`scripts/test-memory-consolidation.mjs`（63 断言，纯离线）：
- 常量/默认关/W_MAX 复用/配置收口；
- 效价翻转：正→负判 update、负→正、同向不合并、弱信号不判冲突、不同 target 不合并、无 target 不猜、空表 add、取最新那条、**置信封顶 1**、不动入参、冻结；
- 闪光灯：打标/快照/W+1.5/满置信/衰减因子、惊讶不够/强度不够不打标、衰减乘子 0.3 vs 1、不动入参；
- 休眠判断：空闲该睡/刚活动不睡/关着不睡/记录少不睡/坏时间戳不崩；
- 睡眠巩固：重放 1 衰减 2、W/置信数值、闪光灯衰减更慢、情绪剥离 0.3、不删记录、冻结、不动入参、lastSleepAt、审计计数、不变式 W∈[0,W_MAX]/情绪∈[0,1]、空表/非数组不崩。

全套 10 个 core/brainline 测试全绿：memory-consolidation(63) / perceive(27) / brainline(53) / brainline-bugfix(21) / forever(28) / gist(43) / core-contract / core-service-wiring / core-shadow / core-rev-sync。

`npm run test:audit` = **156/180**，24 项失败全部是基线清单子集（flaky 的 test-cua 这次恰好过了），零新增回归。

## 4. 踩坑

- 写 `normalizeConsolidationConfig` 时把 `confBoost` 那行误写成判断 `raw.conflictTheta`，第一版跑测试前自查发现并修正。
- 复查发现 confidence 用了 `round()`（按 W_MAX=10 clamp），若 confBoost 配很大会越过 1；v18 源码是 `min(CONF_MAX,...)`。改成显式封顶 1 并补边界断言（confBoost=5 时 confidence 仍 =1）。这正是「写完再读一遍」的价值——测试全绿不代表边界都对。

## 5. 爆炸半径 / 残余

- 爆炸半径：**零**。纯新增 src 模块 + 测试 + 一条 script；默认关、零接线，`src/bridge.js`、`plugins/*`、任何表面都没 import 它；不改现有运行时行为。
- 残余（明确记下，不假装完成）：
  - **未接宿主**：三机制的纯函数备好了，但 memory-card ingest 还没调 `resolveByTarget`/`applyFlashbulb`，维护期/休眠时还没调 `sleepConsolidate`；真实记忆卡不会因此产生 `versions`/`flashbulb`/`lastSleepAt` 字段。接线是后续会话的事（需改 `plugins/coreecho/lib/memory-card.js`，且要避开 ?rev= 双实例坑）。
  - **sleep 的 lambda0 用大纲 0.02 而非项目的 0.005**：睡眠是离线一次性巩固，按大纲原值；日常衰减仍走 forgetting-curve 的 0.005，两套各管一摊，不冲突。

## 6. 回滚

- 纯新增 `src/memory-consolidation.js` + `scripts/test-memory-consolidation.mjs` + 一条 script。回滚 = 删两文件 + 撤 script，无数据迁移、无状态残留、无行为变化。

## 7. 发布交接块（可直接转发）

> **改动**：新增 §27 三机制纯函数模块（src/memory-consolidation.js）——效价翻转合并（防矛盾副本）、闪光灯标记（高惊讶高情绪记得更牢）、睡眠巩固（休眠判断 + 离线重放 + 情绪剥离），一比一对应 v18 源码。
> **为什么**：用户定调三个都是核心机制；效价翻转防一致性硬伤、闪光灯是「权重不一样」的落地、睡眠巩固是「要不要休眠」的一等机制。
> **爆炸半径**：零 —— 默认关、零接线、纯函数不改任何现有行为。
> **生效与重启**：无需重启；要真启用需接宿主 ingest / 维护期（本案例未做）。
> **验证**：63 断言 + 全套 10 个 core 测试全绿；audit 156/180 零新增回归。
> **回滚**：删两个新文件 + 撤一条 script。
