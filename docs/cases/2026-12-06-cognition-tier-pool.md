# 2026-12-06 cognition 点火 + tier 池记账（两个开关从「开了但不算数」到可核对）

- 触发：用户 m00855「先对比一下每一条点火的开关，都有达到设计的原意了吗」→ 逐条验收发现
  `memoryCard.cognition` 与 `memoryCard.tier` 两个键开了却拿不到设计原意；用户 m01017 批准修法：
  ① cognition `shadow:false`；② tier 先只加 `poolActive/poolTotal` 计数、不改行为；
  ③ tier 的 `activeDays=7` 太狠（88% 记录被排除），改成 30 天或按 activeMinW。
- 提交：本文件同批（见 git log）。

## 1. 现象（验收时实测）

| 开关 | 期望 | 实测（2026-12-06 07:33Z 前后） |
|---|---|---|
| `memoryCard.cognition.enabled:true` | 认知层注入提示词 | `cognition-shadow.jsonl` 一直在写，**提示词里没有任何【认知】块** |
| `memoryCard.tier.enabled:true` | 只让活跃记忆参与 | 渲染层确实少了（4194→3512 字符），但 core 终端的召回/预测/图式仍看全量 |
| 同上（窗口口径） | 7 天窗口按设计是「活跃时间线」 | 2594 条里只有 **358 条** active（13.8%），1583 条因 W<1.0 被踢 |

## 2. 根因

1. **cognition 被自己的 shadow 挡着** —— `src/bridge/cognition-line.js:95-97`：
   `shadow = cfg.shadow !== false`、`fire = cfg.enabled === true && !shadow`；
   配置里 `shadow:true` → `:149-153` 永远走 `appendCognitionShadow(rec); return '';`。
   与 core 终端同一个坑：**fire 档不是「把 enabled 打开」，而是「把 shadow 关掉」**。
2. **tier 只挂了渲染层** —— `plugins/coreecho/lib/memory-card.js:116-135` 造的 `runtimeSharing.recordFilter`
   只有 `core/memory-card.js:4568`（渲染）消费；`src/bridge/core-line.js:106` 与 `src/bridge.js:11399`
   调 `selectVisibleRecords` 时只传 `{ownerPrivateKey}`。两个池子因此不是同一个。
3. **同一个开关有兩套默认值** —— `src/memory-orchestration.js:56` 的 `tierRecordFilter` 默认
   `activeMinW=1.0`，而 `src/memory-tier.js:15-19` 的 `DEFAULT_TIER_CONFIG.activeMinW=0.5`。
   1.0 是这次 88% 排除的直接原因（1583 条 W<1.0 全被踢）。

## 3. 改法与代码锚点

- `src/memory-orchestration.js`：`tierRecordFilter` 的三个默认值改为从 `DEFAULT_TIER_CONFIG` 取
  （单一真源，谁要别的窗口就在 `memoryCard.tier` 里显式写）。
- `src/bridge/core-line.js`：新增可选依赖 `tierRecordFilter`；telemetry 落行时多算一份池计数
  `poolTotal`（可见记录数）/ `poolActive`（套上 tier 过滤还剩几条），**不参与 queryCore**。
  过滤器缺失或抛错 → 不写字段、不影响注入（观测失败绝不吃掉决策块）。
- `src/bridge.js`：`import { tierRecordFilter } from './memory-orchestration.js?rev=20261206-v14'`，
  在 `createCoreLine(...)` 里注入。
- `scripts/audit-bridge-harness.mjs`：VM harness 删顶层 import，必须同步注入 `tierRecordFilter`，
  否则 harness 里这条链路是 `undefined`（历史踩坑：漏注入 = 静默失真）。
- 配置（`~/.dsh/coreecho/config.json`，junction → `~/.dsh/surfcore/config.json`）：
  `memoryCard.cognition = {enabled:true, shadow:false, lambda:0.5, maxChars:280}`；
  `memoryCard.tier = {enabled:true, activeDays:30, activeMinW:0.5, archiveMaxW:0.3}`。
  备份：`~/.dsh/_backups/coreecho-config-20261206-1645-点火前.json`。

## 4. 爆炸半径

- 进程：只有桥接（`src/bridge.js`）与插件宿主的**渲染**路径读这两个键；`core/memory-card.js` 不受影响。
- 读者：`cognition-line` 的返回值只进 `buildWakePromptV2` 的 base（`src/bridge.js:13150,13157`）；
  `poolActive/poolTotal` 只进 `core-shadow.jsonl` 的 fire 行，没有任何逻辑读它。
- 用户数据：只改配置两个对象 + 追加观测字段；不动记忆卡记录。
- 失败静默性：cognition 抛错 → 60 秒节流日志 + 本轮不注入（已有）；池计数抛错 → 字段缺失（本轮新增测试覆盖）。

## 5. 取舍

- **tier 直接接进终端**（把 recordFilter 传给 selectVisibleRecords）vs **先记账**：
  选了后者。理由：终端突然只看 358 条会不会「更没话说」无法离线预判，而 pool 计数能在一轮真实对话后
  给出答案（终端实际可见 vs 渲染实际注入）。代价是多一轮观察，收益是避免把「没话可说」当成效果。
- **activeDays 30 / activeMinW 0.5** vs 只调其中一个：实测四个组合（同卡 2594 条）——
  7d/1.0=358（13.8%）、30d/1.0=1014（39.1%）、30d/0.7=2378（91.7%）、30d/0.5=2530（97.5%）。
  按用户「别用 7 天硬卡」的意见取 30d/0.5；这也意味着 tier 现阶段几乎不过滤 —— 正是要观察的事实。

## 6. 生效与重启

`readUnifiedMemorySettings()` 按 `mtimeMs:size` 缓存配置（`src/bridge.js:11479-11503`），
改文件后**必须重启桥接**才换口径；插件宿主（plugins/coreecho）只影响渲染层计数，同样靠重启生效。

## 7. 验证

```
node scripts/test-core-line.mjs        # 20/20（新增 4 条：池计数 / 缺依赖回退 / 过滤器抛错 / 默认值同源）
npm run test:audit                     # 见发布交接块
# 重启后：
curl -H "x-console-token: ***" "http://127.0.0.1:3100/api/debug/prompt?full=1&key=private:<QQ>"
#   期望：出现【认知】…（cognition 真注入）
tail ~/.dsh/coreecho/core-shadow.jsonl | grep '"mode":"fire"'
#   期望：出现 poolTotal / poolActive 两个字段
```

## 8. 回滚

- cognition：`memoryCard.cognition.shadow = true`（回到只写影子）。
- tier：`memoryCard.tier` 改回 `{enabled:true}`（默认 7d/0.5）；或直接 `enabled:false`。
- 代码：`git revert` 本批提交；池计数是纯附加字段，回退后旧行仍可读。
- 备份文件：`~/.dsh/_backups/coreecho-config-20261206-1645-点火前.json`。

## 9. 残余（未验证 / 未做）

- 终端仍未吃 recordFilter —— 本批只记账。下一轮看 `poolActive == poolTotal` 的分布，再决定接不接。
- cognition 关 shadow 后不再写 `cognition-shadow.jsonl`，观测只剩「提示词里有没有【认知】」；
  若需要像 core 那样留决策账，得再加一个 `cognition.telemetry`（未做）。
- `emotionWeight.satiation` 的「生效即灾难 / 不生效即无效」仍旧待拍板（用户 m01017 未定）。
