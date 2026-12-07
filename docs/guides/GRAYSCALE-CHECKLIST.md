# 灰度开关清单（GRAYSCALE-CHECKLIST）

> 用途：给「落地侧（PC 真机）」逐个打开默认关的开关时照单执行 + 回填结果。
> 原则：能 shadow 的先 shadow（只记不改行为）；不能 shadow 的开一天看指标再决定留/关；**一次只开一个**，别叠着开。
> 配置都在真机 `~/.dsh/coreecho/config.json` 的 `memoryCard` 段（brainline/agent/wake 在各自段）。

## 建议顺序（先 shadow → 后直开）

```text
第一批（有 shadow，先观察不改行为）：cognition → agent → brainline → wake-rhythm
第二批（无 shadow，低风险，开一天看数字）：encodeModulation → tier → schema → liking → spontaneity → memoryRoute
第三批（无 shadow，影响大，谨慎逐个）：selectiveEncoding → consolidation → purpose → metacognition → quarantine → reconsolidation → fade/recharge
```

## 清单

| 开关 | config 路径 | shadow? | 看什么 | 跑几天 | 留/关判定 |
| --- | --- | --- | --- | --- | --- |
| 三支柱认知 cognition | `memoryCard.cognition.enabled` | ✅ shadow:true | 认知引导块内容是否合理、有没有污染唤醒提示 | 3 天 shadow | 合理则 `shadow:false` 注入；乱则调 lambda/关 |
| 行动层 agent | `agent.enabled` | ✅ 影子默认 | 「她想调哪个工具」「会不会把事情交出去」的样本 | 3 天 | 交出去合理才开真执行 |
| 脑线 brainline | `brainline.enabled` | ✅ 离线跑 | brainline.jsonl 条数 + act/quiet/maybe 滞回分布 | 3 天 | 分布正常才接 gist/forever |
| 唤醒门控 wake-rhythm | `attend.enabled` | ✅ 影子回放 | 定时器类唤醒判定、静音优先、放出上限 | 3 天 | 判定没误判才开真门 |
| 边④编码调制 encodeModulation | `memoryCard.encodeModulation.enabled` | ❌ | `modulated:true` 比例 + W 分布对比（开前 vs 开后） | 1 天 | W 没饱和、A↑没爆负面就留 |
| 三层存储 tier | `memoryCard.tier.enabled` | ❌ | active/vector/archive 分层比例 + 检索命中变化 | 1 天 | 分层合理、检索没退化就留 |
| 四层分层 stage | `memoryCard.stage.enabled` | ❌ | `stage-demotions.jsonl` 条数 + 各层条数比例（staging/long/quantum/archive）+ `promotedBy` 分布 | 1 天 | 长期层有货、第二天掉层不频繁就留；晋升↔掉出抖动就关，先回调 `longMinW`/`sinkW` |
| 图式 schema | `memoryCard.schema.enabled` | ❌ | 图式蒸馏输出 + 注入块稳定性 | 1 天 | 图式没污染提示就留 |
| 好感 liking | `memoryCard.liking.enabled` | ❌ | 五通路调偏置后检索结果是否更贴人 | 1 天 | 命中提升就留 |
| 灵性 spontaneity | `memoryCard.spontaneity.enabled` | ❌ | 联想跳跃/情绪冲动/决策冲动触发频率 | 1 天 | 频率合理就留 |
| 检索路由 memoryRoute | `memoryCard.memoryRoute.enabled` | ❌ | 路由分流比例（dry-run 曾抑制 13.5%） | 1 天 | 抑制合理、无漏召回就留 |
| 选择性编码 selectiveEncoding | `memoryCard.selectiveEncoding.enabled` | ❌ | 被挡的 salience 分布 | 1 天 | salience 已核心自算（0.3·novelty+0.2·I+0.2·R，2026-12-07 核实），可认真开 |
| 睡眠巩固 consolidation | `memoryCard.consolidation.enabled` | ❌ | 入睡判定 + RIF 惩罚是否合理 | 1 天 | 无异常才留（依赖 brainline 先跑） |
| 目的引擎 purpose | `memoryCard.rerank.purpose.enabled`（**不是** `memoryCard.purpose`，那段不存在） | ❌ | 生成的意图数量 + 是否合理 | 1 天 | 意图不跑偏就留 |
| 元认知 metacognition | `memoryCard.metacognition.enabled` | ❌ | 元认知输出是否自洽 | 1 天 | 自洽就留 |
| 隔离区 quarantine | `memoryCard.quarantine.enabled` | ❌ | 待审隔离区条数 + 误隔离率 | 1 天 | 误隔离少就留 |
| 再巩固 reconsolidation | `memoryCard.reconsolidation.enabled` | ❌ | 消退重巩固对 W 的影响 | 1 天 | 无异常就留 |
| 淡出/回冲 fade·recharge | 主消退 `memoryCard.forgetting.enabled`（`shadow:true` 只算不写）；情绪消退 `memoryCard.emotionWeight.fade.enabled`；回冲 `memoryCard.emotionWeight.recharge.enabled`（**不是** `memoryCard.fade`） | ✅ shadowForgetting | 只算不写的衰减模拟 | 3 天 shadow | 模拟合理才开写 |

## 回填模板（PC 端每开一个填一行）

```text
开关：<名>
日期：<YYYY-MM-DD>
打开后观察：<数字/现象>
判定：留 / 关 / 待调
备注：<一句话>
```

## 注意

- 四层分层（stage）开启当天的**三条预期**，别误报成故障：
  1. 存量记录按 `W ≥ longMinW(1.6)` 推断分桶（`stageOf` 兜底），不会有记录被「一夜降级」；
  2. W 分布整体上移 = 睡眠重放限额按 `stagingCeilMult` 放宽后真的参与晋升了，属设计行为；
  3. 第一波 demotions 集中 = 长期层历史欠账（沉默 ≥ `longSilenceDays`、或 W 已跌破滞回线）一次性结算，
     第二天起应稳定；第二天还持续大批掉层才是抖动，先回调 `longMinW`/`sinkW` 再开。
  判定口径：`stage-demotions.jsonl` 是 append 的事件流（不是快照），一天几行正常；一天几十行 = 抖。
- `selectiveEncoding` 这条**不建议现在认真开**——I/R 固定 0.5 导致 salience 地板 0.2，只能挡「把话再说一遍」；等接入真实强度 I + 相关度 R 再灰度。
- `consolidation`（睡眠巩固）依赖 `brainline` 先跑起来（它是 consolidate 的判定源），顺序别颠倒。
- 一次只开一个，回填后再开下一个，避免几个开关叠加分不清是谁的效果。
