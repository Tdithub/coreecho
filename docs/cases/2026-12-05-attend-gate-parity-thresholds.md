# 分歧 B 的真相：配置里的阈值还停在 parity 之前（0.55/0.25），而门从来没有接管过

- 日期：2026-12-05
- 触发：用户问「其他影子功能有没有分析结果」，随后追问「b 那部分具体怎么调 / 你此前是设计对了吗，还是另做了一套」。
- 状态：**诊断完成，参数未改**（改配置属于影响行为，等拍板）

## 一、先把两个「分歧」分开

首份 attend-shadow 报告（1442 条，2026-11-16 → 2026-12-05）里有两类不一致：

| 分歧 | 定义 | 条数 | 性质 |
| --- | --- | --- | --- |
| A | 判 act（建议醒）但实际被挡 | 3 / 818 | 正常——正是反事实样本，说明门很宽容、影子更积极 |
| B | 判 quiet（建议静默）但实际醒了 | 216 / 1442 | **看着像误判，其实是两件事叠在一起** |

## 二、分歧 B 的真实构成（逐条算过）

216 条的画像（全部 `actual.blocked=false`）：

- `direct=0` 与 `owner=0`**全部为 0**——真·没人点名；
- `gap` 中位 0.784、p90 = 1.0（即多数是「距上次醒 8 分钟以上」）；
- reason 分布：`backlog` 109、`replyCheck` 66、`proactiveCheck` 17、`bootstrap` 19、`speaker:<某人>` 5。

按权重表（`src/attend-gate.js:35-42`）：direct 0.40 / noteworthy 0.20 / quota 0.15 / gap 0.10 / owner 0.10 / fatigue −0.20。
**无人点名时 p 的上限就是 gap 的 0.10**，于是「没人叫我，但定时器到点了」这类样本必然落在 quiet 或 maybe——不是算错，是**权重表里没有「到点该看一眼」这一项**。

同时：`bridge.js` 里 `recordAttend()` 只有 6 个调用点（`13427 llm-veto`、`13441 channel`、`13450 suspended`、`13456 mode`、`13469 fish`、`13478 false`），
**没有任何一处拿 `verdict` 去 `return`**。也就是说 `enabled:true` 目前只影响「记不记」，不影响「醒不醒」。所谓「quiet 但放行」是设计内行为，不是 bug。

## 三、真问题：配置覆盖把 parity 修正盖回去了

`config.json` 的 `socialV2.attendGate` 写的是 `{enabled:true, shadow:true, actAt:0.55, dropBelow:0.25, gapRefMinutes:10}`。

而 2026-12-04 的 parity 修正做的是**两件事**：
1. 代码默认 `actAt 0.55→0.40`、`dropBelow 0.25→0.10`（因为额度常数 0.15 被移除，阈值要同步减 0.15 才是同一语义）；
2. 额度因子在 `maxWakesPerDay=0` 时贡献 0。

第 2 件在跑（`inputs.quotaActive=false`、`inputs.quota=0`），第 1 件**没生效**——配置里的 0.55/0.25 优先级高于代码默认。
后果：今天这道门的语义 = 「parity 之前的严」，act 只占 57%（818/1442），而按新语义应当是 85% 左右。

用存下来的 `p` 反推线上阈值可验证：act 行 `p` 最小值 0.55、maybe 行最大 0.548、quiet 行最大 0.25——三档边界精确落在 0.55 / 0.25。

## 四、新增 `scripts/attend-replay.mjs`（离线回放，只读）

拿同一批历史样本换参数重算，不再需要 `dayCount/maxDay` 这类当时态：

```
node scripts/attend-replay.mjs                       # 基线 = 线上 config.json
node scripts/attend-replay.mjs --since 2026-12-04    # 只看新样本（跨代阈值混着算会失真）
node scripts/attend-replay.mjs --act-at 0.4 --drop-below 0.1
node scripts/attend-replay.mjs --weights noteworthy=0.3,gap=0.2
```

自测发现两处自己的坑（都留了断言）：`--act-at 0.4` 这种空格写法原来越过参数解析；`inputs.direct` 存的是 0/1 数字而内存里是布尔，`=== true` 判假 → 回放 p 全掉。

## 五、实测三种口径（同批样本）

| 口径 | act | maybe | quiet | 「quiet 但醒了」 |
| --- | --- | --- | --- | --- |
| 线上现状（0.55/0.25，12-04 之后 107 条） | 32 | 59 | 16 | 16（15%） |
| 阈值回 0.40/0.10 | 91 | 9 | 7 | 7（6.5%） |
| 0.55/0.25 + `gap` 权重 0.25 | 32 | 59 | 16 | 16 |

结论：**只调阈值能把「quiet 但醒了」从 15% 压到 6.5%，但压不到 0**——剩下那 4 条 `backlog` 的 p 依然低，因为它们真的只是「没人叫、到点看一眼」。

## 六、建议的三步（按风险从低到高，前两步先不动行为）

1. **对齐阈值**：把 `config.json` 的 `actAt/dropBelow` 删掉，让它跟代码默认（0.40/0.10）。只影响影子记录口径，不改任何唤醒行为。收益：以后所有统计可比；风险≈0；回滚：把两行加回去。
2. **补一个 `tick` 因子**：`backlog / replyCheck / proactiveCheck / bootstrap / timeout` 这类「定时器到点」给 0.15 权重（或在入账时把 noteworthy 视作 true）。否则将来真接管时，定时器路径会被整片拦掉——这 216 条里 109 条是 backlog。
3. **只接管「纯定时器」那一段**：先让 `backlog` + `proactiveCheck` 在 `quiet` 时 skip 并记一行日志；`replyCheck` / `private` / 直呼 一律不接管（有人等着回）。

第 2、3 步都要改 `src/attend-gate.js` 的语义和 `bridge.js` 的判定点，属于「改行为」，必须先用回放看历史 1442 条会怎么变，再小批上线。

## 七、回滚与残余

- 本轮**没有**改 `config.json`、没有改 `src/attend-gate.js` 的权重/阈值语义（只加了 `scoreFromInputs` 让实时与回放共用一套算法，实时算出来的 `p` 与之前逐位一致：`computeAttendScore(...)` 与 `scoreFromInputs(inputs)` 同值）。
- 残余：`gap/budget` 两个 blockReason 只在 11-27 那代代码里有（176 条），现在的 `recordAttend` 不再产出——统计时要按时间段切开。
