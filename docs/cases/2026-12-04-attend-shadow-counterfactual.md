# attend-shadow 只看得到「醒了的」，看不到「该醒却被拦的」

2026-12-04 · attend-gate 影子模式 · 反事实样本 + 额度因子语义

## 链路和问题

`src/attend-gate.js` 把「此刻值不值得醒」折成一个 0..1 的 `p`，影子档（`shadow:true`）只往 `state/attend-shadow.jsonl` 写一行记录，不改变任何行为。写盘这件事由 `src/bridge.js` 的 `sendWakePromptV2()` 负责，而记录点原来排在**全部四个闸门之后**：

| 闸门 | 位置 | 拦掉的唤醒 |
| --- | --- | --- |
| 发送通道 | `channel-gate`（SnowLuma 未连） | 不创建 DSH 会话 |
| 失败暂停 | `wakeSuspendedUntil` | 发失败后冷却重试 |
| 模式范围 | `isSessionAllowedInCurrentMode` | 换模式后不再唤醒旧会话 |
| 鱼群保护 | `evaluateConversationFishGuard` | 保护冷却期内不醒 |

这四个分支全是 `return`，而记录又写死 `actual: { blocked: false, blockReason: '' }`。于是影子里只有「已经进了唤醒流程」的样本——**「p 很高但被闸门拦掉」这一类根本不会出现在数据里**，阈值拿什么校准？历史痕迹可以印证：11-18 到 11-27 之间还有 180 条 `blocked:true`（`blockReason` 只有 `gap` / `budget`），11-27 之后归零，不是拦截消失了，是记录点被挪到了闸门后面。

顺带查出同一个数据文件里的第二个问题：`dayCount` / `maxDay` 被写死成 `0`，而 `computeAttendScore` 在 `maxDay === 0` 时让 `quota` **恒等于 1**，0.15 的权重就变成了每次唤醒的常数抬升——act 占比从 55.8% 虚高到 74.5%（11-27 之后 401 条全是 `quota === 1`）。

## 机制及取舍

**1）反事实样本：影子先算、闸门前记。**

新增 `computeAttendShadowRecord(key, reason, st)`（`src/bridge.js`，紧接 `consumeHandoffV2` 之后），是影子记录的唯一计算点：判 `enabled/shadow`、算 `bypass`、`groupProfile`、`directWake`、近 24h 的 `dayCount`、`maxDay = socialV2.attendGate.maxWakesPerDay || 0`、`noteworthy`，再调 `computeAttendScore`，返回 `{at,key,reason,p,verdict,factors,inputs}`。

`sendWakePromptV2()` 顶部先算一次，得到 `attend`；随后定义闭包 `recordAttend(blocked, blockReason)`，每个闸门 `return` 之前各补一条：

```
recordAttend(true, 'channel');    // 通道未连
recordAttend(true, 'suspended');  // 失败暂停中
recordAttend(true, 'mode');       // 不在当前模式允许范围
recordAttend(true, 'fish');       // 鱼群保护
...
recordAttend(false, '');          // 四道闸门都过了
```

代价是 `directWake` 要算两遍（主流程那份不能挪走——它后面被 `const directBypass = directWake;` 用作限频旁路）。重复的是一次纯函数调用，换来的是一份「建议醒 vs 实际醒」可直接对账的数据，值得。

**2）额度：没有策略就没有信号。**

`computeAttendScore` 里 `quota` 改成只在 `maxDay > 0` 时参与打分（`quotaActive`），否则贡献 0 而不是 1 × 0.15。`inputs` 里留 `quotaActive` 标记，避免以后看数据的人把「没有额度策略」误读成「额度用尽」。

**3）阈值同步平移，保持和历史数据可比。**

`actAt` 0.55 → **0.40**，`dropBelow` 0.25 → **0.10**（0.55 − 0.15 = 0.40，0.25 − 0.15 = 0.10）。parity 检验：11-28 之后 `quota === 1` 的 372 条历史记录，按新算法重算 + 新阈值判定，**372/372 verdict 完全一致**，`p` 差值中位数正好 0.15。

11-27 之前的 936 条不同（15.5% 会改判）：那段时间 `maxWakesPerDay` 真的在生效，`quota` 有真值，旧 `p` 里那 0.15 不是常数，不能拿「减 0.15」去平移。这批数据只能按当时的口径看。

## 影响、验证与回滚

- 行为影响：**零**。`shadow:true` 仍只写盘，拦截逻辑一行没动；`attend-gate` 依旧不参与任何 `return` 判断。
- 数据影响：`state/attend-shadow.jsonl` 从此同时包含 `actual.blocked:true`（带 `blockReason`）与 `false` 两类样本；`p` 口径换成「无额度常数」版，跨 12-04 的两段数据不能直接混算均值。
- 单测：`scripts/test-attend-gate.mjs` 15 项（默认阈值 0.40/0.10、`quotaActive` 三态：无策略贡献 0、半额度 0.075、超额夹 0、边界与疲劳叠加）。`test-audit-bridge` 12 项、`test-reply-wait`、`test-audit-regressions` 全过。
- 回滚：只涉及 `src/attend-gate.js` 与 `src/bridge.js` 的影片段，把 `actAt/dropBelow` 与 `quota` 表达式还原即可；不会留下半截状态（没有持久化副作用，只是多写或少写记录行）。

## 发布交接

- 阈值现在**只对影子标签有意义**；真要让它参与拦截，得先把 `shadow` 关掉，并先有至少两周含反事实样本的数据。
- 下一步看数据时按 `actual.blocked` 分组比 `p` 分布：被拦样本里 `p` 高的一批，就是「闸门比门控更保守」的证据，那是调 `actAt` 或松闸门的依据。
