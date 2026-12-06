# 真门接管：attend 从「只记录」变成长在唤醒路径上的一道闸

- 日期：2026-12-05
- 影响面：`src/attend-gate.js`（新增 `enforce*` 配置与 `decideAttendEnforcement`）、`src/bridge.js`（`sendWakePromptV2` 里插入拦截点）、`scripts/test-attend-enforce.mjs`（新）、`scripts/attend-replay.mjs`（加真门投影）、`config.json`（运行时配置，不进 git）
- 版本：未发布

## 现象

第 2 步（加 `tick` 因子）之后，影子数据里「判 quiet 但实际醒了」从 216 条降到 24 条，但**门依然没接管**：
`sendWakePromptV2` 里 6 个 return 点（`llm-veto` / `channel` / `suspended` / `mode` / `fish` / 最后一个 false）全都与 verdict 无关，
`enabled:true` 只决定「记不记样本」。所以「值不值得醒」算得再准，也只影响报表。

## 根因（机制，不是某行写错）

1. `recordAttend(blocked, why)` 是**记录函数**，不是**判官**：它被各闸门调用，但自己从不 return。
2. 真正决定醒不醒的是另一套散点门控（频道、暂停、模式、鱼群、频率限制），attend 的 `p` 完全不参与。
3. 于是出现了「quiet 但醒了」——不是判断错，是判断**没接线**。

## 完整逻辑（七段）

### 1. 链路

`bridge.js:13383 sendWakePromptV2(key, reason)`
→ `:13393 computeAttendShadowRecord()`（算 p/verdict，闸门之前）
→ `:13403 recordAttend()`（落 `state/attend-shadow.jsonl`）
→ **新增**：`:13417-13445` 真门判定（`normalizeAttendGate` + `decideAttendEnforcement`）
→ 命中则 `recordAttend(true, 'attend-…')` + `return`
→ 否则继续原有 6 道闸门 → `runAgentTurn`。

谁读 `state/attend-shadow.jsonl`：`scripts/attend-shadow-report.mjs`（每日 22:40）、`scripts/attend-replay.mjs`（手动）、`scripts/attend-replay.mjs --json`（机器读）。

### 2. 机制

- `shadow` 与 `enforce` 是**两个独立开关**：`shadow` 管「记不记」，`enforce` 管「拦不拦」。
  为了这个，`computeAttendShadowRecord` 的守卫从 `enabled===false || shadow===false` 改成只认 `enabled===false`，
  而落盘开关挪进 `recordAttend`（`shadow===false` 时直接 return）。行为等价，但 enforce 在 shadow 关掉时也能拿到分数。
- 判定是**纯函数** `decideAttendEnforcement({p, verdict, reason, inputs, config, now, lastWakeAt, history})`，
  所以能单测、能离线回放（`attend-replay.mjs` 的「真门投影」就是用它跑历史）。
- 三道保险收在纯函数里，不在 bridge：
  ① 只拦 `enforceReasons`（默认 `['backlog']`）；
  ② 距上次真实醒来不足 `minGapMinutesForEnforce` 分钟 → `just-woke` 放行；
  ③ 每小时 / 每天拦到上限 → `hour-cap` / `day-cap` 放行。
- **`direct` / `owner` 结构上放行**：`inputs.direct` / `inputs.owner` 命中直接返回，不进任何后续判断。

### 3. 为什么需要 `enforceBelow`（本轮发现的第二件事）

`tick` 权重 0.15 把定时器类唤醒抬进了 `maybe` 区。实测 1445 条重算：`backlog` 只剩 **2 条** quiet（还是疲劳拉满那类），
`proactiveCheck` **0 条**。也就是说「只拦 verdict==='quiet'」的真门在真实数据上等于空转（模拟拦 0 条）。

于是加了分数门槛 `enforceBelow`：`p < 0.25` 也算低价值。
0.25 的语义很干净——`backlog` 的 p 构成是 `tick 0.15 + gap 最多 0.10`，
**低于 0.25 就说明「连 gap 都没攒满」，即纯到点、没内容、没人找**。

### 4. 取舍（至少两条路线）

- 路线 A：只拦 `verdict==='quiet'`（最保守）。实测 19 天拦 0 条，等于没接。**弃**。
- 路线 B：拦 `backlog` 的 `p < 0.25`（采用）。历史投影：`minGap=2, 3/时, 12/天` → 28 条 / 8 天 ≈ 3.5 次/天，最坏 9 次。
- 路线 C：连 `replyCheck` 也拦。`replyCheck` 的语义是「刚有人在群里说话、定时看要不要回」，
  判 quiet 拦掉会漏回（有消息在、有人可能等）。**弃**——这也是为什么 `enforceReasons` 默认只有 `backlog`。

### 5. 生效与重启（**这轮踩到的坑**）

`bridge.js:2183` 是 `const cfg = loadConfig()`，**模块加载时读一次**，没有 `fs.watch`、没有 `loadConfig()` 复读。
所以：

- **改 `config.json` 必须重启桥接（或重启 DSH）才生效**，不存在「热读配置」。
  第 1 步里我说「每次唤醒都现读 cfg，不用重启」是错的——那是读**内存里的 cfg**，不是读文件。
- 代码改动（`src/attend-gate.js` / `src/bridge.js`）同样要重启桥接，`~/.dsh/plugins/coreecho` 是 junction，源码即生效，但进程得重启。

### 6. 验证

```bash
node scripts/test-attend-enforce.mjs     # 10/10
node scripts/test-attend-gate.mjs        # 16/16
node scripts/attend-replay.mjs --since 2026-12-02
# → 真门投影（enforce=on，原因 backlog，below=0.25，间隔≥2分，3/时·12/天）：会拦 9 条 · 覆盖 2 天 · 日均 4.5
npm run test:audit                        # 287/300，13 跳过，0 失败
```

真机验证（重启后）：`C:\Users\Muxi\coreecho\state\bridge.log` 里出现
`[wake-rhythm] 跳过唤醒 group:… （backlog）：backlog:quiet，p=0.2（enforce 已接管）`（2026-12-05 当时是 `[attend]`，12-06 统一前缀时改的名）；
同时 `state/attend-shadow.jsonl` 里对应行 `actual.blocked=true, blockReason="attend-backlog:quiet"`（数据字段仍是 `attend-*`，不改）。

### 6.5 生效记录（2026-12-05 20:09）

桥接**只重启桥接、不重启 DSH**（`plugins/coreecho/lib/bridge.js` 的 `restart({dshWebUrl})`：先 `stop()`
（`stop-qq-bot.bat` 收尾、清 `bridge.lock`）再 `spawn(detached)` 起新进程），pid **10480 → 19708**，
`/api/status` 的 `dshReady=true`、SnowLuma `connected=true`。

`state/bridge.log`（不是 `logs/bridge-*.log`）20:09:31 的启动行：

```
20:09:31 [bridge] 桥接已启动。按 Ctrl+C 退出。
20:09:31 [bridge] 连接 DSH 事件流…
20:09:31 [bridge] 本地控制台已启动：http://127.0.0.1:3100
20:09:31 [bridge] SnowLuma 已连接：ws://127.0.0.1:3001
20:09:31 [bridge] DSH 已就绪（模式：reserved2）
20:09:43 [bridge] [reserved2] 启动补唤醒 group:616202223（boot）：积压 13 条未读
```

`boot` 不在 `enforceReasons` 里 → 照常唤醒（符合预期）。逻辑与线上配置对齐的实证（`decideAttendEnforcement`
喂线上 `config.json` 的 `attendGate`）：

| 场景 | 结果 |
| --- | --- |
| `backlog` + quiet + p=0.20 | **block / `backlog:quiet`** |
| `backlog` + maybe + p=0.30 | pass / `not-low-value` |
| `backlog` + quiet 但 `direct=1` | pass / `direct-or-owner` |
| `replyCheck` + quiet | pass / `reason-not-enforced` |
| `proactiveCheck` + quiet | pass / `reason-not-enforced` |
| 30 秒前刚醒过 | pass / `just-woke` |

### 7. 回滚与残余

- 回滚：`config.json` 里 `socialV2.attendGate.enforce = false`（一行人停机改回即可，代码不用动）。
- 残余：`enforceBelow` 的 0.25 是基于「tick 0.15 + gap 0.10」推出来的，若以后调 `tick` 权重，这个门槛要一起重算；
  真门上线后头两天要盯「被拦之后有没有该醒却没人叫」的空窗（日志里 `just-woke` 占比高就说明 minGap 太大）。
