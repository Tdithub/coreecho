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

## 八、第二轮：第 1、2 步已实施（2026-12-05 晚）

用户 m01728「我们直接测试数据可以吗，没问题我们接着下一步」→ 用现有 1445 条影子样本当测试集，跑完通过后落了第 1、2 步；第 3 步（接管）仍未做，门还是 `shadow:true`。

**1. 阈值（配置，热生效）**
- `C:\Users\Muxi\coreecho\config.json` 的 `socialV2.attendGate.actAt/dropBelow`：`0.55/0.25` → **`0.40/0.10`**；备份 `C:\Users\Muxi\.dsh\_backups\coreecho-repo-config-20261205-185323.json`。
- 生效方式：`src/bridge.js:13317` 每次唤醒现读 `cfg.socialV2?.attendGate`，不重启。

**2. `tick` 因子（代码）**
- `src/attend-gate.js` 权重表加 `tick: 0.15`，只对 `TIMER_REASONS = ['backlog','replyCheck','proactiveCheck']` 计分（`isTimerWake()` 精确匹配 + trim）。
- **为什么只这三类**：`timeout` 是「睡醒自检」、`bootstrap` 是「重启首轮」，都不代表「该自己看一眼前情」；把它们算进来会让「重启即醒」看起来像被时间证明了合理性。
- **为什么是 0.15 而不是更高**：`gap` 满分 0.10 + tick 0.15 = 0.25 < `actAt` 0.40 → **定时器自己能到 maybe，却永远不会单靠时间把自己叫醒**；要 act 必须有内容或有人。这一条已钉成断言。
- 唯一已知边界：若将来配了 `maxWakesPerDay` 且额度没用完，`0.25 + quota 0.15 = 0.40` 正好踩线 → 定时器可以自己 act。语义上「额度没用完 = 今天还没怎么醒过」，接受；断言写在 `scripts/test-attend-gate.mjs`。

**3. 回放侧配套**
- `scripts/attend-replay.mjs` 加 `withTick(r)`：老样本没有 `tick` 字段，按 `reason` 现推（`isTimerWake`）；`--weights tick=0` 可一键退回旧口径对比。
- `src/attend-gate.js` 实时与回放共用 `scoreFromInputs()`，`inputs` 里带上 `tick`，落盘可追溯。

**4. 全量 1445 条回放（测试数据结论）**

| 口径 | act | maybe | quiet | 「quiet 但醒了」 |
| --- | --- | --- | --- | --- |
| 线上（存下来的 verdict，0.55 时代） | 820 | 241 | 384 | 216（15%） |
| 现参（0.40/0.10 + tick） | 1001 | 383 | 61 | **24（1.7%）** |

**5. 验证**
- `node scripts/test-attend-gate.mjs` **16/16**：原「reason 绝不参与计算」的契约被替换成「只有定时器类 reason 参与计算」（这是本轮唯一的语义变更，写进测试而不是悄悄改）；新增「tick 抬出静默区但不越过阈值」一条。
- `node scripts/test-attend-replay.mjs` **10/10**（新增 2：定时器样本吃 tick、非定时器不受影响）。
- `npm run test:audit` **286/299**（13 跳过、0 失败）。

**6. 回滚**
- 阈值：把 `actAt/dropBelow` 改回 `0.55/0.25`（或用上面那份备份覆盖）。
- 代码：删 `tick` 权重 + `withTick()`；断言与回放同步删。行为上仍是 shadow，不会因为回滚改变任何一次唤醒。
