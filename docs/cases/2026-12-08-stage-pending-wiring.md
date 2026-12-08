# 2026-12-08 · 降档三段式触发侧接线（3e：攒批问 → 她表态 → 落档）

> 上游：[`2026-12-07-todo-master.md`](2026-12-07-todo-master.md) 3e、[`2026-12-07-bridge-todo.md`](2026-12-07-bridge-todo.md)
> 「降档让她参与」契约段。手机侧（core）已由 `2f7b470` 合入；本轮只做**触发侧**（PC）。

## 1. 链路（谁在哪个进程说了算）

```
插件维护器 (DSH 进程, 60s)
  runMemoryCardMaintenance → runtime.tick → core refreshMemoryStages
     降档不再即时写：record.pendingDemotion = {at,from,to,reason}  ← 挂起提议
     stamp.notices: [{kind:'proposed'|'confirmed', id,gist,from,to,reason,weight}]
  → appendStageDemotions() 落 <卡目录>/stage-demotions.jsonl（补 kind + pendingSince）
        │
        ├─ 认知块（桥接读，只读）：kind==='proposed' 才写「正在变模糊：…」
        └─ 桥接 stage-pending（src/bridge/stage-pending.js）
             maybeAsk()   ：每轮 ≤5 条，攒批问一次「1 留着 / 2 放了吧」
             handleReply()：主人私聊表态 → keep/let-go → callPluginMemoryAction
                                                        │
                              插件 POST /dsh-coreecho/api/memory-card（Cookie 鉴权）
                              → applyMemoryCardAction → core keepMemoryRecord / letGoMemoryRecord
```

超时落档（3 天 staging→quantum、7 天 long→staging）仍在 **core 内**结算，桥接不参与，不会因为桥接没跑而卡住。

## 2. 机制（为什么这么接）

- **提议必须由 core 产、桥接只读**：桥接不写记忆卡（跨进程双写是 `mood-single-writer` 已经踩过的坑），
  所以 `pendingDemotion` 只有插件进程能动；桥接唯一的写路径是插件 HTTP API（带 Cookie 鉴权，失败关闭）。
- **为什么要 `pendingSince`**：同一提议每跳都会出现在 notices 里。桥接用 `asked[id] === pendingSince` 去重，
  问过一次就不再念；挂起时间变了（重新提议）才会再问。没有这个字段，同一件事会被反复问，等于骚扰。
- **为什么表态走 `handleReply` 而不是让模型判断**：主人回「1 留着」是**命令**，不是聊天素材。
  放在入站最前面（`recordMemoryInboxEvent` 之前）解析，命中就落地+回执+return；
  解析不了返回 `{handled:false}`，消息一字不改继续走正常流程——**绝不吃消息**。
- **为什么 keep/letgo 另给工具**：主人不在跟前时，她自己读记忆、回想一件事时也要能表态。
  同进程直调 `applyMemoryCardAction`，不走 HTTP、不用令牌。

## 3. 爆炸半径

- 进程数：DSH 插件进程（2 个新工具、1 处 notices 透传、1 处注册）+ 桥接进程（1 个模块、2 处调用点）。
- 读者：`stage-demotions.jsonl` 有两个读者（认知块、stage-pending），都只读、都容忍文件缺失。
- 失败面：`maybeAsk` 失败只记 `[stage-pending] 提问失败（不影响搭话）`，不阻塞 `runPurpose`；
  `handleReply` 失败只记日志，消息继续正常处理；`keep_memory`/`letgo_memory` 失败抛 `{code,error,hint}` 给模型（AGENTS §1.7）。
- 不碰用户数据：不删记忆、不改配置；`let-go down` 只降一档压 W（归档/真忘要 `mode=archive|suppress`，仍走 core 的白名单）。
- **默认关**：`memoryCard.agency.enabled !== true` 时不注册工具，等于没这个能力。

## 4. 取舍（两条路线）

| 路线 | 收益 | 成本/风险 |
|---|---|---|
| A. 桥接直写记忆卡文件 | 少一跳 HTTP | ❌ 跨进程双写，与 single-writer 冲突，会丢写 |
| **B. 插件 API + 工具（本轮）** | 单一写者、失败可关闭、工具面同进程 | 需要 Cookie 鉴权（已实测 200/401 边界） |

攒批时机选了「目的 tick 里」而不是独立定时器：两者抢的是同一个东西（主人注意力），共用一道闸
（机器模式/峰时/正在聊）才不会自相打扰；也没多一个常驻定时器。

## 5. 生效与重启

1. `plugin_manager set_plugin coreecho` 关再开（工具要重新 register）。
2. 重启桥接（`stage-pending.js` 是桥接进程加载的）。
3. 配置：`memoryCard.agency.enabled=true` 才注册两支笔；`memoryCard.stage.enabled=true` 才会有提议。

## 6. 验证

```bash
node scripts/test-stage-pending.mjs            # 25 passed, 0 failed（含「先问插件、失败回退事件流」6 组）
node scripts/test-cognition-line.mjs           # 21 passed, 0 failed（含「confirmed 不进认知块」）
node scripts/test-memory-stage-demotions.mjs   # 7 组全过（按新契约重写：proposed 不改 stage / 超时才落档）
node scripts/test-memory-stage.mjs             # 全过
node scripts/test-audit.mjs                    # 302/316，13 跳过；唯一红是 test-memory-card-throttle（见下）
```

- `test-memory-card-throttle.mjs` 的「跨日刷新不应伪报变更」**在改动前的基线上同样失败**（临时 stash 后复现），
  属既有红，与本轮无关；已记入 PITFALLS 待查。
- 实机：`POST http://127.0.0.1:<port>/dsh-coreecho/api/memory-card` 无 Cookie → 401；用
  `discoverDshSessionCookie(base)` 铸的 Cookie → 200 `{ok:true}`。

## 7. 回滚与残余

- 回滚：`git revert <本提交>`；或关 `memoryCard.agency.enabled`、把 `memoryCard.stage.enabled` 关回 false
  （关掉后 core 直接返回 `skipped`，不产生提议）。
- 残余：① 「她在对话里主动说『这条留着』」还没有自然语言入口，只有工具 + 攒批回执两条路；
  ② `ask` 的措辞固定，未做多轮追问（回「再看看」会被当非表态，消息照常发出去）。

## 8. 追加：提议来源改成「先问插件，再回退事件流」

**为什么改**：第一版只读 `stage-demotions.jsonl`，而 `kind=proposed` 只出现在「刚跨过阈值的**那一跳**」。
桥接的 `purposeTick` 是一小时一次、插件维护是 60 秒一次——只要那一刻桥接没在跑（或该 tick 撞上静默/机器模式），
这条提议就**永远丢**，她在 QQ 里也就永远等不到那句「这事还留着吗」。

**改成两条腿**：

| 来源 | 形状 | 命中率 | 失败时 |
|---|---|---|---|
| `requestPending()` → `POST /dsh-coreecho/api/memory-card {action:"pending"}` | 全量挂起清单（`daysLeft` 剩余天数） | 高（不依赖事件流时点） | `ok:false`/抛异常 → 回退下一个 |
| `readStageDemotions()` 事件流 | 只有那一跳的 proposed | 低 | 两条都空 → 不问 |

- 去重键：事件流用 `pendingSince`；查询接口没有时间戳，用 `daysLeft` 反推**天级稳定键**
  （`proposalsFromQuery`：`Math.round((now + daysLeft*86400000)/86400000)*1000`），
  同一天内多次调用键不变，所以「问过了就不再问」的语义在两种来源下都成立。
- `collectPending` 是**顺序**的：查询优先，`{ok:false}` 或抛异常都回退事件流——接口挂掉不等于今天不问。
- 插件侧 `pending` 分支只读不写（`pendingDemotions` 不结算），所以查询是幂等的，失败重试没有副作用。
- 门面：`pendingDemotions` 经 `core/index.js` 导出，`test-core-boundary` 的 `FLAT_EXPORTS['memory-stage']`
  快照同步加了一行（该测试就是「门面不许悄悄加口子」的闸）。

**残余**：查询结果不带 `pendingSince`，若某条提议恰好跨天且桥接当天没问成，第二天会再问一次（可接受：
最多重复一次提醒，不会丢）。
