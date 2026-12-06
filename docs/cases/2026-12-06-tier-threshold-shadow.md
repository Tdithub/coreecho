# tier 阈值先记账再改：真卡上 activeMinW 根本不是瓶颈

- 日期：2026-12-06
- 触发：用户 m01782「还是先按 shadow 跑一轮看池子变化」——一年压测给出「activeMinW 0.5→6.3%、0.40→15.3%」，
  但那组数跑在*仿真语料*上；改配置前先用真实唤醒把「换成 0.40 会放出多少条」量出来。
- 结论（先给结果）：**真卡上 0.30–0.55 这一段的 activeMinW 几乎不改变池子大小**（96.6%↔100%），
  真正决定 tier 池子的是 `activeDays`（30 天）与卡的年龄，不是权重阈值。所以「把 0.5 改 0.40」现在没有收益，
  继续按 shadow 记账等卡变老再说。

## 1. 现象

一年压测（[`2026-12-06-year-stress.md`](2026-12-06-year-stress.md)）里 postfix40 末态 3222 条记录的
active 占比随阈值变化很陡：0.30→33.6%、0.35→23.0%、**0.40→15.3%**、0.45→10.9%、0.50→6.3%、0.60→5.1%。
照这个表，现在的 0.5 只放行 6.3%，看起来「太严」，应该改 0.40。

但真卡的权重分布完全不在这条曲线上：W p10/p25/p50/p75/p90 = 0.702/0.784/0.910/1.112/1.264
（仿真 D40 是 0.104/0.164/0.243/0.339/0.459）。同一批阈值挪到真卡上，池子从 100% 只掉到 95.5%。

## 2. 机制：为什么真卡这么「胖」

- 真卡 2683 条全部落在 `activeDays=30` 窗口内（卡本身 11-07 建、到今天 29 天），
  `src/memory-orchestration.js:61-72` 的 `tierRecordFilter` 里 `ageDays > activeDays → vector` 一刀切不到任何人；
- `assignMemoryTier`（`src/memory-tier.js:32`）的 archive 条件是 `w <= archiveMaxW(0.3)`，而真卡 W p10 已经 0.70，
  几乎没人掉到 0.3 以下；
- 于是只剩 `weight >= activeMinW` 这一条在筛：0.5 时被筛掉 90 条（3.4%），0.4 时只筛掉 1 条。

真卡之所以胖，是因为「重判」把权重重新算回高位：`refineEmotionWeights` 走
`computeWeight0`（`core/memory-card.js:1648`）→ `applySatiationScale`（:1667）→ `addPeakEndAndRetrieval`（:1675），
判过的记录 `eSource='blend'` 即带 peakEnd/retrieval 加成；而仿真里语料中性、判完也拉不回高位。

## 3. 影响面

- 只读脚本 + 一行遥测字段，不改任何行为；账落在 `~/.dsh/coreecho/core-shadow.jsonl` 的 `poolShadow`。
- 读者：`scripts/summarize-tier-shadow.mjs`（新）、tier 阈值决策；`src/bridge/core-line.js` 的 fire 分支。
- 成本：每次唤醒多跑 3 次 `tierRecordFilter`（每条记录一次 assignMemoryTier），2310 条 × 3 ≈ 7k 次调用，
  实测未观察到唤醒延迟变化；失败一律 catch 成「没有 pool 字段」，绝不影响注入。

## 4. 取舍

| 路线 | 收益 | 成本 | 风险 |
| --- | --- | --- | --- |
| A 直接把 `activeMinW` 改 0.40（按仿真表） | 无（真卡只多 89 条 / 3.4%） | 一次配置改动 + 重启 | 改了也没效果，却让人以为「调过了」 |
| B 加阈值影子记账，观察真实流量（本方案） | 拿到每档真实池子 + 随时间漂移 | 一份 150 行脚本 + 3 次多余过滤 | 遥测字段变多，需顺手维护汇总脚本 |
| C 什么都不做 | 0 | 0 | 阈值争议一直悬着，下次还得重跑仿真 |

选 B：把「该不该改阈值」变成可复算的事实，而不是再跑一次仿真。

## 5. 七步逻辑

1. **链路**：`src/bridge.js:13124 corePromptLine` → `src/bridge/core-line.js` 的 fire+telemetry 分支 →
   `tierRecordFilter`（`src/memory-orchestration.js:61`）→ `assignMemoryTier`（`src/memory-tier.js:32`）；
   结果写 `appendCoreShadow`（同文件）→ `core-shadow.jsonl` → `scripts/summarize-tier-shadow.mjs`。
2. **机制**：tier 过滤本来只挂渲染层（`core/memory-card.js:4568`），终端吃全量可见记录（`src/bridge/core-line.js:106`）；
   本次不改这个事实，只在记账时对同一批 records 用不同 `activeMinW` 各数一遍。
3. **爆炸半径**：1 个进程（bridge）× 1 个读者（汇总脚本）× 静默（字段缺失不报错 → 静默度 3）；
   不碰用户数据、不花钱、不改注入内容。
4. **取舍**：见上表。
5. **生效与重启**：`src/bridge.js` 是长驻进程，**改完必须重启桥接**（`restart.bat`，2026-12-05 教训：
   `config.json` 只在启动读一次）；插件宿主不需要重载（不涉及）。
6. **验证**：
   - 单测：`node scripts/test-core-line.mjs` → 21/21（新增 2 条：阈值表三档计数、`shadowActiveMinW` 覆盖 + 脏值忽略 + 当前值不重复记）。
   - 真卡快照：`node state/agents/_probe-tier-snapshot.mjs` → 2683 条上 0.30/0.35/0.40/0.45/0.50/0.55 = 2683/2683/2682/2652/2593/2561。
   - 线上：`node scripts/summarize-tier-shadow.mjs --days 1` → 出现 `activeMinW=0.35/0.40/0.45` 三行均值；
     重启前该脚本报「带 poolShadow 的 fire 行 0」。
   - 全量：`npm run test:audit` → 293/306 passed、13 skipped、0 fail。
7. **回滚**：`git revert` 本次提交即可（纯观测）；字段消失后汇总脚本退回「还没有 poolShadow 数据」分支，不报错。

## 6. 当步数据（真卡快照，2026-12-06 23:05 前后）

卡：`~/.dsh/coreecho/characters/char-mw5te5m9/memory/memory-card.json`，2683 条。

| activeMinW | active 条数 | 占比 |
| --- | --- | --- |
| 0.30 | 2683 | 100% |
| 0.35 | 2683 | 100% |
| 0.40 | 2682 | 100%（差 1 条） |
| 0.45 | 2652 | 98.8% |
| 0.50（现值） | 2593 | 96.6% |
| 0.55 | 2561 | 95.5% |

对照：7 天窗（改前的旧默认）时同卡只放行 358/2594 = 13.8% —— 所以那条「88% 被排除」是
`activeDays` 造成的，跟 `activeMinW` 无关，用户 m01017 的判断是对的。

## 7. 遗留

1. 影子只说明「池子多大」，不说明「注入块多长」——渲染层还受 `injectMaxChars`(qq 4200)、块上限与排序截断影响；
   真换阈值前要再看 `state/context-telemetry-bridge.jsonl` 的 `coreChars`。
2. 卡还没老过 30 天：等记录跨过 `activeDays`，vector 层才会开始吃人；那时 `poolShadow` 的分叉才有意义。
   在此之前不要顺手改阈值。
3. `shadowActiveMinW` 是观测用键（可写数字或数组，最多 4 个），不进 `normalize*` 白名单也不影响行为，文档里没登记——待 `docs/CORE-CENTRIC-ARCHITECTURE.md` 下次同步时补一句。
