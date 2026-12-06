# 2026-12-06 · 记忆 inbox 不带 salience，选择性编码等于没有闸门

## 现象

- 记忆卡「今天新增 203 条」，其中 180 条是主人聊天逐句入卡；中间那一层（选择性编码）看起来完全没起作用。
- `memory-inbox.jsonl` 2771 行里，带 `salience` 字段的 **0 行**；卡里 2683 条记录只有 1 条带 `salience`。
- `stats.skippedLowSalience` 是 `undefined`——这道闸门从上线起没挡过任何一条消息。

## 根因

三处叠加，缺一不可：

1. **写端不传**：`core/memory-card.js` 的 `appendMemoryInboxEvent()` 只把 `at/platform/kind/sender/…/text` 拼成 inbox 行，没有 `salience`。桥接两个调用点（`src/bridge.js` 的 `recordMemoryInboxEvent` / `recordSelfMemoryEvent`）也从不计算它——`src/bridge.js` 里 `perceive` / `salience` 原先零命中。
2. **读端放行**：`core/memory-card.js` 的选择性编码在 `salience == null` 时**刻意不筛**（「宁可多记，不拿错量去挡」），这是正确的 fail-open，但配合第 1 条就变成「永远放行」。
3. **开关本身关着**：`memoryCard.selectiveEncoding` 缺省 `{ enabled: false, theta: 0.3 }`，统一配置里根本没有这个键。

## 修法

- `core/memory-card.js`：`appendMemoryInboxEvent()` 增加三个可选透传字段——`salience`、`relationTier`、`likingNet`（只在有值时才写，老行为不变）。
- `src/bridge.js`：新增 `inboxSalienceOf(key, text, { isOwner })`，用 `src/perceive.js` 的 `perceive()` 对每条入站消息算显著性；每个会话保留最近 10 条文本作为「新异度」历史（`inboxRecentTexts`）。算失败返回 `undefined`，不挡消息。
- 统一配置 `~/.dsh/coreecho/config.json`：`memoryCard.selectiveEncoding = { enabled: true, theta: 0.25 }`（备份 `~/.dsh/_backups/coreecho-config-20261206153758.json`）。

## 链路

```
QQ 消息 → handleIncoming → recordMemoryInboxEvent
        → inboxSalienceOf()  ← perceive()（novelty 用同会话最近 10 条比 bigram Dice）
        → appendMemoryInboxEvent()（落 salience 到 inbox 行）
宿主维护 → ingestInbox → addMemoryRecord()
        → salience < theta ? skippedLowSalience++ 并跳过 : 正常编码
```

## 验证

- `node scripts/test-selective-encoding.mjs` → **7/7**（新增 1 条：inbox 行必须带 salience；不传时不写该键）。
- `npm run test:audit` → **293/306 通过，13 跳过，0 失败**。
- 重启桥接（pid 38644）后实盘：`23:42:09` 与 `23:42:19` 两条 owner 消息的 inbox 行已带 `"salience":0.3`。

## 影响面

- 只影响 QQ 入站消息的入库链路；B站/桌宠分支不动。
- `theta = 0.25` 保守：owner 消息本身 `direct=true`，即使 salience 低也会走「主人必记」分支；真正会被挡的是「和最近 10 条高度重复」的群聊口水。
- 回滚：删掉配置里的 `selectiveEncoding` 即恢复全放行；代码侧删掉三行透传即可。

## 残余（必须写清）

本路径只喂了 `novelty`，**`intensity` / `relevance` 仍是 0**（桥接进程没有情绪分析，`perceive` 的 `opts.emotion` 没传）。所以当前这道闸门实际只筛「重复度」，不筛「情绪强度」。要让 `salience` 变成完整的四因子分数，还得把 `ruleEmotion`（在 `core/memory-card.js` 里，属于宿主进程）的结果回传，或在桥接侧引入轻量情绪判定——这一步没做。
