# 注入可观测 + 待审隔离区

> 一句话：**记性改了，得能看见「哪条记忆进了哪段提示词」，也得能把「还没把握的矛盾/低置信记忆」先扣下，不急着让她当真说出口。**

这层补的是 P2 的两件事：
1. **注入可观测**：每次渲染提示词，把「进了哪些记忆、进的是哪个注入块」写进 `memory-injection-log.jsonl`（append-only、超上限裁尾）。
2. **待审隔离区**：矛盾（`kind==='conflict'` 且还没巩固）与低置信（和主人无关、重要度低、从没被召回、从没巩固）的记忆默认**不进注入**，只有完整卡（管理员看）还留着，等她真的回想/巩固到门槛再放回。

## 1. 它从哪里来

| 数据 | 来源 | 谁写 |
| --- | --- | --- |
| 注入日志 | `<角色目录>/memory/memory-injection-log.jsonl` | `src/memory-card.js → appendInjectionLog()`（只在渲染时 append；超上限读全文件裁尾再写回） |
| 隔离标记 | 记忆记录上的 `quarantined` / `quarantineReason` / `quarantinedAt` | `src/memory-card.js → refreshQuarantine()`（维护器每轮重算，幂等） |
| 判定规则 | `memoryCard.quarantine.{enabled,minImportance,conflictReviewStage}` | 配置（默认**关**） |

`resolveMemoryCardPaths()` 现在多返回一个 `injectionLog` 路径；`renderMemoryCard()` 接受一个可选 `options.report` 对象，渲染时把 `surfacedIds`（进了分节的）/ `layeredIds`（分层注入浮上来的）/ `privateGroupIds`（群近况）/ `chars` / `held`（隔离数）填进去。

## 2. 判定规则（`shouldQuarantine`）

只有 `quarantine.enabled === true` 时才生效；以下任一命中就隔离：

| 理由 | 条件 |
| --- | --- |
| `conflict-pending` | `kind === 'conflict'` 且 `reviewStage < conflictReviewStage`（默认 2） |
| `low-confidence` | `!tags.includes('owner')` 且 `importance < minImportance`（默认 20）且 `reviewStage === 0` 且 `recallCount === 0` |

豁免（永远不隔离）：`pinned === true`、`clarity === 'forgotten'`。隔离后一旦被回想/巩固（`reviewStage` 涨过门槛，或 `recallCount` 涨），下一轮 `refreshQuarantine` 会自动清掉隔离标记放回。

## 3. 隔离记录去哪了

- **注入版**（`platform: 'qq'|'bili'`）：`visibleFor()` 直接把 `quarantined === true` 的记录排除——不进任何分节、不进分层注入。
- **完整卡**（`platform: 'all'`，给管理员看）：保留，仍能搜到、仍能审计。
- 隔离**不删除**、**不降清晰度**、**不进全量归档**——只是「暂缓采用」。

## 4. 配置

```jsonc
{
  "memoryCard": {
    "injectionLog": { "enabled": true, "maxBytes": 8388608 },
    "quarantine": { "enabled": false, "minImportance": 20, "conflictReviewStage": 2 }
  }
}
```

- `injectionLog.enabled`：默认 `true`（`false` 时零开销，不写文件）。
- `injectionLog.maxBytes`：默认 8MB，超了留最近一半（至少 100 行）。
- `quarantine.enabled`：默认 **`false`**（零行为变化，要显式 `true` 才启用——和 `curve.writeClarity` 同一思路：默认保持现状，可见行为的变化交给配置开关）。

## 5. 跑法

```bash
npm run test:injection-observe   # 单跑 P2 的 8 个用例
npm run test:audit               # 全量（含本项）
```

## 6. 失败降级

| 失败 | 行为 |
| --- | --- |
| 日志文件写不进 / 读不了 | `appendInjectionLog` try/catch 后返回 `false`，**不影响记忆卡渲染** |
| 隔离规则重算抛错 | 不会发生（纯函数 + `Number(x)||0` 兜底）；`refreshQuarantine` 关掉时一个字段都不碰 |
| 日志超上限 | 读全文件、留最近一半、原子写回 |

## 7. 已知边界

- 日志只在 `saveMemoryCardOutputs()` 渲染时写，**不是每次读记忆卡都写**——一个维护周期写一轮（qq 全局 + bili + 每个会话各一行）。
- 隔离是「暂缓采用」，不是「判断为假」：她仍然记得，只是不主动说；等巩固/回想放回。
- `quarantine.enabled` 默认关，当前线上行为不变；要不要打开由主人决定（和 P0-b 的 `writeClarity` 同款默认策略）。
