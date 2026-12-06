# 选择性编码的显著性上移到核心：从「闸门接上但没信号」到「核心自算」

> 日期 2026-12-07 · 承接 [`2026-12-06-memory-weight-novelty-split.md`](./2026-12-06-memory-weight-novelty-split.md)
> 状态：已落地并推送；核心改动要 **DSH 重启** 才生效（见 §5）

## 0. 一句话结论

```text
显著性(salience) 原来靠调用方注入，桥接只能给 novelty → 恒 0.3 ≥ θ → 一道永不生效的闸门。
现在由核心在 addMemoryRecord 里自算：0.3·novelty + 0.2·I + 0.2·R，θ 由 0.25 提到 0.40。
```

## 1. 现象

- `stats.skippedLowSalience` 从上线起一直是 `undefined` —— 闸门从没挡过任何一条。
- 12-06 23:39 起 inbox 行开始带 `"salience":0.3`（桥接侧补丁），但**仍然是 0 条被挡**。
- 卡片容量 105.9%，2699 条记录里 owner 2275 条，日志里 85% 是「打卡式闲聊」。

## 2. 根因（两层）

### 2.1 第一层：没人写 salience

`core/memory-card.js` 的 ingest 闸门要求 `input.salience`，但写 inbox 的桥接只传了文本；
`perceive` 只在 brainline 路径算，算完留在 3 天窗口，不回写 inbox。

### 2.2 第二层（真正的坑）：写了也没用

12-06 我在**桥接**侧补了 `inboxSalienceOf()`，用 `perceive` 算 —— 但桥接这条通道只有文本：

```text
perceive 四因子 = 0.3·novelty + 0.3·surprise + 0.2·intensity + 0.2·relevance
桥接能给的：只有 novelty（同会话最近 10 条文本相似度）
于是 salience ≡ 0.3·novelty ∈ [0, 0.3]，θ=0.25 → 只有 novelty < 0.833 才挡 → 实测 0 条
```

**闸门确实接上了，但拿到的信号只剩一个因子**，它退化成了「重复消息过滤器」。

## 3. 修法：把显著性算在核心

### 3.1 落点

`core/memory-card.js` 新增导出 `salienceOfInbox(input, card)`，在 `addMemoryRecord` 的
selectiveEncoding 分支里调用（`record.salience` 同时落盘，便于观测）。

```js
// 口径与 src/perceive.js 对齐：W_N 0.3 / W_I 0.2 / W_R 0.2
// surprise 需要 lastRetrieved，ingest 路径拿不到 → 该因子不参与（不假装知道）
const emo = ruleEmotion(text, { isOwner, direct });
const novelty = 1 - max(textSimilarity(text, 同会话最近 10 条));
salience = 0.3 * novelty + 0.2 * emo.I + 0.2 * emo.R;
```

优先级：`input.salience`（宿主/perceive 显式注入）> 核心自算。**取消「没传就放行」**——
那条注释本意是「宁可多记」，实际后果是闸门永远不挡。

### 3.2 白名单

`normalizeRecord` 加 `salience` 字段。这是本仓库踩过多次的坑（`#1`、`v27b-flashbulb-persistence`）：
load→save 往返会抹掉不在白名单里的字段，闸门调 θ 时会突然变回「全放行」。

### 3.3 撤回桥接侧补丁

`src/bridge.js` 删掉 `inboxSalienceOf` / `perceive` import / `salience` 参数 —— 留在那里会让每条
inbox 行带上 0.3，而**注入值优先级更高**，反而把核心自算覆盖掉（0.3 < 0.40 → 全挡）。

## 4. θ 的选定（只读模拟）

用 `salienceOfInbox` 重算近 26 小时真实 inbox（326 条，脚本 `state\agents\_backup_20261207\sim-core-salience.mjs`）：

| θ | 挡掉比例 | 主人挡 | 非主人挡 |
| --- | --- | --- | --- |
| 0.25 | 6.1% | — | — |
| 0.30 | 6.7% | — | — |
| 0.35 | 12.6% | — | — |
| **0.40** | **50.9%** | **14/157（8.9%）** | **152/169（90%）** |
| 0.45 | 62.6% | — | — |

分布：p25 0.380 / p50 0.385 / p75 0.460 / max 0.538；主人中位 0.460，非主人 0.380。
选 **0.40**：群聊闲聊大部分被挡，主人对话 91% 保留。

## 5. 生效与重启

| 改动 | 谁读它 | 怎么生效 |
| --- | --- | --- |
| `core/memory-card.js`（自算 + 白名单） | DSH 宿主（插件进程内 import） | **重启 DSH** |
| `src/bridge.js`（撤回补丁） | 桥接 node 进程 | 重启桥接（已做：pid 38644 → 5760） |
| `memoryCard.selectiveEncoding.theta` | 宿主每轮 `readUnified()` 现读 | 下次 ingest 即生效 |

## 6. 验证

```powershell
node scripts\test-selective-encoding.mjs     # 8/8
node scripts\test-memory-card.mjs            # 73/73
npm run test:audit                           # 293/306，13 跳过，0 失败
```

重启 DSH 后看：`~/.dsh/coreecho/characters/<id>/memory/memory-card.json` 的
`stats.skippedLowSalience` 开始增长；新记录 `salience` 字段落在 0.2–0.55。

## 7. 回滚与残余

- 回滚：`memoryCard.selectiveEncoding.enabled = false` 即恢复「全记」；代码侧 `git revert` 本提交。
- 残余：`surprise` 因子在 ingest 路径恒为 0（缺 `lastRetrieved`），权重 0.3 未参与 ——
  这是**已知且写明**的偏差，不是静默丢失。
- `stats.ingested`/`forgotten` 仍是历史回放累计（6.2M），观测意义有限，待单独重做。

### 6.1 重启后实测（2026-12-07 01:52）

`	ext
重启前：inbox 行 salience=0.3（桥接补丁写的），skippedLowSalience=undefined
重启后：inbox 行不再带 salience（桥接补丁已撤）；
        新记录带核心自算值（0.6308 / 0.6714）；
        stats.skippedLowSalience = 1（闸门第一次真正挡下消息）
`

据此确认三件事同时生效：桥接停写、核心自算、闸门在挡。
