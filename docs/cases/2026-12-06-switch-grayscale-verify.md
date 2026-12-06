# 开关灰度验收：把「装上了」和「真的在跑」分开

## 现象

2026-12-05 到 12-06 陆续开了 8 个开关（唤醒节律真门、夜间静音、本地判断、场景闸门、三维编码、检索采样、联想重激活渲染、表情进提示词）。单测全绿，但**没有一个能在真机上说清"它今天确实生效过"**：

- `[wake-rhythm] 跳过唤醒` 0 条、`[本地判断]` 0 条
- 场景闸门影子 3 条，全是 12-05 我用探针写的
- 检索采样 / 联想重激活 / 表情进提示词：**根本没有日志出口**，永远验不了

人肉 grep 三个文件（`state/bridge.log`、`state/attend-shadow.jsonl`、`~/.dsh/coreecho/scene-gate-shadow.jsonl`）逐行对照，每次改开关都要重来一遍，而且极易把「还没触发」误读成「坏了」。

## 根因

**配置、判据、证据在三个地方，没有一处对齐**：配置在统一配置 JSON，判据在 `src/bridge.js` / `core/`，证据在日志或影子文件。中间任何一环没接上（配置键名写错、日志前缀改过、影子文件换过名），失败都是静默的。

## 修法

`scripts/verify-switches.mjs`（零依赖，`npm run verify:switches`）：一次读三处，每开关一行判定。

判定五档，关键是**不把"没证据"和"坏了"混为一谈**：

| 判定 | 含义 |
| --- | --- |
| `OFF` | 配置没开 |
| `NO-PROBE` | 开了，但这条路径没有任何可观测出口 → 必须补日志，否则永久验不了 |
| `WAIT` | 开了、有出口，本轮启动后还没出现证据 → 等一次触发 |
| `PASS` | 本轮启动后出现该开关专属证据 |
| `FAIL` | 配置自相矛盾，或已知必坏条件（如场景闸门拿不到 `consoleToken` → 全会话表为空 → 全放行） |

三个实现上的坑（都是这次踩出来的）：

1. **日志行没有日期**（只有 `HH:MM:SS`），所以「本轮启动」只能按**位置**取（最后一次「桥接已启动」之后的切片），不能按时间取；再按「今天的这个时刻」还原 epoch，晚于现在则算昨天那轮。
2. **影子文件里有历史**：不加时间过滤会把 12-05 的探针样本读成 `PASS`（第一版就这么错了，场景闸门假绿）。改成「`at >= startEpoch`」后变成诚实的 `WAIT`。
3. **记忆卡百分比不能自己算**：告警里的 `105.9%` 是 `memory-card.js:5170` 按「卡片正文字数 / `warnChars`」算的，跟文件字节（JSON 序列化 8 MB）不是一个量纲。第一版直接拿 `JSON.stringify(card).length / warnChars` 算出 2540%，纯属自造指标。改成照抄日志里最后一条告警。

## 验证

```
npm run verify:switches
# 桥接本轮启动 10:33:01｜DSH 抖动 44 次不可用 / 45 次就绪
# 记忆卡文件 7.7 MB｜最近容量告警 记忆卡容量告警（105.9%）
# ✅ 三维编码   PASS  5 条
# ✅ 检索采样   PASS  150 条   ← 注入日志里的 sampling 字段
# ⏳ 唤醒节律真门 / 本地判断 / 场景闸门 / 联想重激活 / 表情进提示词   WAIT
npm run verify:switches -- --json   # 机器读，exit 0 = 无 FAIL
```

## 三个 NO-PROBE 的观测出口（2026-12-06 11:3x 补齐）

| 开关 | 出口 | 实现 |
| --- | --- | --- |
| `memoryCard.retrieval.sampling.enabled` | **注入日志**（本来就有，是我找错了） | `core/memory-card.js:5265` 只在真抽样时写 `sampling` 字段 → `characters/<char>/memory/memory-injection-log.jsonl`；`verify-switches` 新增 `injectionEvidence()` 按 `at >= 本轮启动` 筛 |
| `memoryCard.rerank.reactivate.line` | 桥接日志 `[重激活] 引导行已注入 rho=… gamma=… phase=…` | `src/bridge/core-line.js` 在 `corePromptBlock(out, …)` 之前判 `out.reactivation.renderLine`，10 分钟节流 |
| `socialV2.sticker.includeInPrompt` | 桥接日志 `[sticker] 提示词附带表情摘要（候选 N 个，上限 M）` | `src/bridge.js` 的 `stickerLine` 拼好之后，模块级 `stickerLoggedAt` 节流 10 分钟 |

三条都只加日志、不改行为；节流状态放模块级变量而非 `st.` 字段，避免被 `saveSocialV2State()` 带进持久化状态。

## 影响面

只读脚本：读配置、日志、影子文件，不写任何东西；不改判据、不改配置。退出码供将来接 CI 或桌面清单用。

## 残余

- 三个观测出口是**桥接进程里的代码**，要重启桥接才会出现新日志行（`node state\agents\_backup_20261205\restart-bridge.mjs`）。
- 真机 `WAIT` 项要等真实触发；`DSH 不可用 44 次` 说明桥接探的地址在抖，唤醒会入队，验证时要先看这行。

