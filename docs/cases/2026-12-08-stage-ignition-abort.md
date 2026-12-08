# 3e 攒批唤醒核对 + stage 点火实测：**停手**（掉档抖动，已回滚）

- 时间：2026-12-08 11:30–12:05
- 分支/提交：`main`，起点 `2497ab1`（含 3f 修复 `d50013a`）
- 影响面：本 case 只动了「用户配置」与「只读探针」，**没有改代码**；配置已回滚。

## 一、what（做了什么）

1. **3e 接线核对**（只读）：`src/bridge/stage-pending.js` 已在 `purposeTick` 里 `maybeAsk()`（`src/bridge.js:10648`），
   主人回应走 `handleReply`（`:14763`）；查询依赖注入的是 `callPluginMemoryAction('pending')`（`:13173`）。
   插件侧四个动作齐备：`keep/let-go/inventory/pending`（`plugins/coreecho/lib/memory-card.js:1016–1055`），
   `pending` 只读（调 `pendingDemotions`，不结算）。`node scripts/test-stage-pending.mjs` → **25 passed**。
2. **实机探针**（一次性脚本已删）：`POST /dsh-coreecho/api/memory-card` Cookie 鉴权通过；
   `inventory {stage:'long'}` 返回 71 条；`pending` 返回 `{ok:true,items:[]}`。→ **查询接口可用**。
3. **stage 点火**（用户已拍板「先接观测，再开」）：备份配置到
   `C:\Users\Muxi\.dsh\_backups\coreecho-config-20261208-115546.json`，置 `memoryCard.stage.enabled=true`，
   观察 6 个维护周期（每 60s 一跳）。
4. **发现抖动 → 立刻回滚**：`memoryCard.stage.enabled=false`，再观察 70s，`stage-demotions.jsonl` 行数 30→30 不再增长。

## 二、why（为什么停下来）

观测到的原始证据（`…\char-mw5te5m9\memory\stage-demotions.jsonl`）：

```text
每跳 5 行、连续 6 跳（03:56/03:57/03:58/03:59/04:00/04:01），全部 kind=confirmed、reason=sink、
from=staging → to=quantum，永远是同 5 条：mem_e3f9df972027e9(0.42) mem_8869b19e6638d1(0.61)
mem_8ad4e830a4c596(0.59) mem_7794943d820ada(0.77) mem_b172bede2b25e6(0.74)
```

即**沉没没有被记住**：每一跳都当成「第一次掉档」重报一遍，卡里的 `stage` 在 `staging ↔ quantum` 之间来回翻，
`memory-card.json` 每分钟被重写一次（2.4MB × 每分钟 = 无谓 IO 与备份膨胀）。

源码侧线索（未定论，留给下一轮）：

- 沉没属于降档，`core/memory-card.js:3939–3949` 应写 `record.pendingDemotion`（**不写 stage**）；
  但事件流的 `kind` 全是 `confirmed`，说明它们走的是 `:3899–3917` 的「已挂起→超时落档」分支——
  也就是**提议刚挂上就被当超时结算**。可疑点：`sc.pendingTimeoutDays` 缺省值，若为 0/undefined，
  `now - at < undefined * DAY` 恒 false → 每跳立即落档。
- 落档分支 `:3905–3915` 会 `delete record.pendingDemotion` 并写 `record.stage`（quantum 时写 `sunkAt`），
  但现场记录里**既没有 `sunkAt` 也没有 `pendingDemotion`**（`mem_e3f9df972027e9`: `{stage:'staging', weight:0.417}`），
  说明还有另一条路径在把它改回 staging 并抹掉这两个字段——`resolveStage` 的浮起分支
  用的是 `lastSeenAt > sunkAt`（`:3907` 区域）或 `age <= floatDays`（`sunkAt` 缺失时的兜底），
  而 `lastSeenAt` 在卡里是 **ISO 字符串**，`Number('2026-12-06T…')` = NaN 会走兜底。
- 这与 `core/memory-stage.js` 注释里记过的「ISO 字符串导致 age=0 无限浮起」是同一类坑（PITFALLS 已有条目）。

## 三、爆炸半径

- **只影响记忆卡层**（分层状态机），不碰桥接发送、不碰 QQ 协议、不花钱。
- 但每分钟重写 2.4MB 卡 + jsonl 膨胀 + 每日备份累积，**静默**（用户看不见），属 3 级静默故障。
- 回滚成本极低：改一个布尔值，下一跳即生效（插件每次 tick 现读 config）。

## 四、取舍

| 方案 | 收益 | 成本/风险 | 结论 |
| --- | --- | --- | --- |
| 继续开着，观察抖动是否自愈 | 0 | 每分钟重写卡、事件流被灌满、真掉档被淹没 | ❌ |
| 关掉，先修「沉没不被记住」 | 恢复干净卡 | 需下一轮定位 pendingTimeoutDays + 浮起字段 | ✅ 本次选它 |
| 调 sinkW 让这 5 条不沉 | 掩盖症状 | 阈值是仿真校准过的，动它=破坏校准 | ❌ |

## 五、生效与重启

- 配置改动：**无需重启**（`runMemoryCardMaintenance` 每跳 `readUnified()`）。
- 本次代码 0 改动，无重启必要。

## 六、验证

```powershell
$d = "$env:USERPROFILE\.dsh\surfcore\characters\char-mw5te5m9\memory"
(Get-Content "$d\stage-demotions.jsonl" | Measure-Object -Line).Lines   # 回滚后应停在同一数字
node scripts/test-stage-pending.mjs                                      # 25 passed
node scripts/test-audit.mjs                                              # 303/316, 0 failed
```

## 七、回滚与残余

- 回滚：`~\.dsh\coreecho\config.json` 的 `memoryCard.stage.enabled` 已置回 `false`；
  完整配置备份在 `~\.dsh\_backups\coreecho-config-20261208-115546.json`。
- 残余（下一轮开工点，记为 **3g**）：
  1. 沉没后 `pendingDemotion`/`sunkAt` 为何不落盘（先查 `normalizeMemoryCardConfig` 的 `pendingTimeoutDays` 缺省值、
     再查 `saveMemoryCardOutputs` 前后卡对象是否被重建）；
  2. `lastSeenAt` ISO 字符串在 `resolveStage` 浮起判定里走 NaN 兜底，是否应统一 `toMs()`；
  3. 修好后重开 stage 前，加一条钉子测试：**同一批记录连续两跳只许出一条 sink 事件**。
- **stage 现在仍然是关的**，3e 的「她参与降档决策」链路因此在实机上不会被触发（代码在，等开关）。

## 八、12:40 复盘：宿主里跑的不是新 core

手机侧用最新 core 直跑六跳是干净的，说明抖动不在源码。PC 端对上了两个事实：

1. **进程比代码老**：DSH 宿主 `pid 54940` 启动于 **03:57:59**；三处修复分别落在
   **09:49**（`2f7b470` 给 pendingDemotion/sunkAt 加白名单）、**11:01**（`40a8210` 三段式）、
   **12:30**（`9a1658c` ISO 加固）——全部晚于进程启动。
2. **rev 没 bump**：`9a1658c` 改了 `core/memory-card.js`、`core/memory-stage.js`，但全仓
   `?rev=` 仍是 `20261208-v4`。宿主内所有 import 都写成 `core/index.js?rev=20261208-v4`，
   `plugin_manager` 关开重载时 **Node 按同一 URL 命中模块缓存**，拿到的还是 11:01 那一版
   —— 改了文件也不生效。这就是「字段现场消失」的真正来源：旧白名单把 `pendingDemotion`/
   `sunkAt` 吞掉，挂起状态跨跳丢失，每跳重新结算成 `confirmed`。

处置：`node scripts/bump-rev.mjs 20261208-v5`（105 文件、357 处），
`test-core-rev-sync` / `test-memory-stage` / `test-audit`（303/316，0 失败）全绿后提交；
随后重载插件、重开 stage 再验六跳。

**遗留的守卫缺口**：`test-core-rev-sync` 只查「全仓 rev 同值」，查不出「core 代码变了 rev 没变」。
建议加一条 git 口径的检查：若 `git diff --name-only <rev提交>..HEAD` 命中 `core/*.js` 而 rev 未变，
则报错。否则这类「改了不生效」会以「灵异抖动」的形式再出现一次。

## 九、12:42 补证：插件是新的、core 是旧的（rev 缓存分裂）

对运行中的插件做版本指纹（只读 POST）：

```text
{action:"keep", id:"__nope__"}  -> 400 MEMORY_NOT_FOUND     ← 12-07 22:50 的分支在
{action:"pending"}              -> 200 {ok:true,items:[]}   ← 10:xx 的查询分支在
{action:"__bogus__"}            -> 400 未知 action           ← 新版的拒绝逻辑在
```

结论：**插件自己的 lib 是新的，被它 import 的 core 模块实例是旧的**。这排除了「整个插件没加载新代码」，
坐实了 `?rev=` 缓存分裂——插件在 10:xx 加载时用的 rev（v3/v2）早已把旧 core 缓存住了，
之后 rev 升到 v4、v5 也没有触发重载。

## 十、热重载不存在：必须重启 DSH

`plugin_manager set_plugin include:coreecho`（关→开各一次）返回：

```json
{"stage":"enable","enabled":false,"changed":true,
 "application":"restart-required","restartReason":"unmanaged-plugin"}
```

即：配置改了，但要 DSH 重启才生效——coreecho 走的是 profile include，不在可热管的插件表里。
**本次没有重启**（重启会中断当前会话），所以：

- 现状：`memoryCard.stage.enabled=false`、rev=`20261208-v5`（已推送 `bd21ed2`）、宿主仍跑旧 core。
- 重启 DSH 后的验收（一条命令，6 跳≈6 分钟）：

```powershell
# 1) 在 config.json 置 memoryCard.stage.enabled=true
# 2) 等 6 跳后看：第一跳应是 5 条 proposed，之后 0 增长
$d="$env:USERPROFILE\.dsh\surfcore\characters\char-mw5te5m9\memory\stage-demotions.jsonl"
(Get-Content $d | Measure-Object -Line).Lines
Get-Content $d -Tail 5
# 判据：新增行 kind 全是 proposed；连续两跳行数不变；卡里记录带 pendingDemotion
```

- 还有一条：桥接进程也要重启才能加载 `src/bridge/stage-pending.js`（3e 的「问她」在这一侧）。

## 十一、12:52 重启后复验：**通过**

DSH 重启（新宿主 `pid 45032`，12:45:12）→ 重新点火（`stage.enabled=true`，12:46:41）：

```text
点火前 jsonl = 30 行
第 1 跳 = 35 行（新增 5，kind 全是 proposed，带 pendingSince）
第 2 跳 = 35 行   ← 0 增长
第 3 跳 = 35 行   ← 0 增长
第 6 跳 = 35 行   ← 0 增长
卡内 pendingDemotion = 5 条（staging → quantum / sink，at 均为 12:46:42）
pending 接口 = 5 条，daysLeft: 3
```

与手机侧钉子测试口径一致：**5 条事件一批，然后安静**。192 秒内卡只在维护时正常写盘，
没有每跳重报。桥接进程（pid 47684，12:47 起）已带 `src/bridge/stage-pending.js`，
下一次 purposeTick 会把这 5 条攒成一次提问；3 天内没表态则按 `pendingTimeoutDays=3` 落档。

**stage 保持开启**（`memoryCard.stage.enabled=true`）。
