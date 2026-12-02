# 记忆二次重排 + 多步导航：她终于能顺着眼前这句话翻旧事

> 按 `_TEMPLATE.md` 写的 case。对应 guide 见 [`docs/guides/MEMORY_RERANK.md`](../guides/MEMORY_RERANK.md)、[`docs/guides/MEMORY_ROUTE.md`](../guides/MEMORY_ROUTE.md)。

## 现象

唤醒时注入的记忆块永远是**同一批人**：重要度高、情绪强的那几条长期霸榜，跟对方刚才说了什么毫无关系。

典型表现：

- 对方问「上次那个游戏叫什么来着」，她回的是三个月前那条「第一次见面」——因为那条 `importance` 最高。
- 一个从没聊过的话题，她也照样把「现在浮上来的（重要 + 情绪强）」那 6 条念一遍。
- 越聊越像在背同一份履历：每条消息都带着同样的旧事。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 · DSH 版本 | Windows 11 · DSH 0.8.9 |
| CoreEcho 版本 | `local` @ 2026-11-19（P0 记忆系统第四阶段） |
| 安装方式 | git 安装，桥接从源码树 `C:\Users\Muxi\coreecho` 直接跑 |
| 其它相关版本 | Node 22 · 记忆目录 `~/.dsh/coreecho/characters/char-mw5te5m9/memory`（803 条记录） |

## 根因

记忆卡的「现在浮上来的（重要 + 情绪强）」这一节（`src/memory-card.js:3104-3131`）是**纯 query 无关**的：

```js
const scoreOf = (r) => weight * (1 - mu * suppression) * (1 + kappa * eValence);
records.sort((a, b) => scoreOf(b) - scoreOf(a)).slice(0, retrieveTopK);   // topK 默认 6
```

排序只看「这条记录本身有多重、情绪多强」，**完全没有当前消息**。所以：

1. 谁的重要度高，谁就永远排前面 —— 与眼前这句话无关。
2. 记忆卡是预渲染写盘、唤醒时读文件的（`memoryCardPromptBlock`），所以连「按会话不同」都做不到——同一个人所有会话看到的是同一批。

对照 AstrBot 记忆插件的做法（**取长补短，不是照搬**）：它有 rerank 二阶重排 + `navigate` 多步导航（默认 3 步、每步 6 条候选）。CoreEcho 当时两者都没有。

## 完整逻辑（给用户看的那一遍）

**链路**：唤醒 → `buildWakePromptV2`（`src/bridge.js:15975` 先跑检索路由决定「翻不翻」）→ 翻的话走 `recallRerankBlockV2`（`:14447`）→ `rerankRecall` / `navigateRecall` → `renderRecallBlock` → 插在记忆卡之后（`:16002`）。

**机制**（三步，全是纯规则）：

1. **候选池**：从可见记录里过滤掉 `clarity='forgotten'`、隔离区、`weight<=0`、没正文的；池大小 = `topN × candidateMultiplier`（3×5，夹到 32）。
2. **第一层重排**：两条通道各自 min-max 归一化后**等权 0.5/0.5** 凸组合——
   - `local = weight × (1 − mu·suppression) × (1 + kappa·valence)`（和记忆卡原来那套同一个公式）
   - `rel = lexicalScore(query, title + text + tags)`（中文二字节 bigram 重合率，复用 `vector-memory.js`）
   - 过滤 `rel < 0.15`，按 combined 降序取 `topN`（默认 3）。
3. **第二层导航**：第一层不够（条数不足或最强命中 `rel < 0.34`）且 `maxSteps ≥ 2` 时，从已命中记录里收标签票数和说话人，找「共享标签/同一说话人」的其他记录，**bonus ≥ 2 才要**，补到 `topN`。

**爆炸半径**：0 个进程、0 次模型调用、0 次网络；只读记忆卡文件（按 `mtimeMs:size` 缓存），不写任何东西。最坏情况是块变长（硬上限 700 字）。

**取舍**：

- **不换 RRF**（用户明确要求）：现有 `weight` 已经把 recency、情绪、抑制揉进去了，换 RRF 等于重算三套权重；而且融合公式是 `0.55·cos + 0.30·lex + 0.05·importance + 0.10·recency` 那套向量路径的，不是记忆卡路径的。
- **不用模型 rerank**：本地 llama.cpp 判一次 ~5s，唤醒路径不可能等；云端 rerank 要多一次计费与网络往返。
- **用 bigram 代替 embedding**：微秒级、零依赖；代价是不懂同义（见 guide §7）。
- **图谱简化成标签+说话人**：插件用 LLM 抽实体建图，重资产；先做轻量一层，真数据 68% 命中说明够用。
- **只改顺序、不减少候选**：截断发生在重排之后，不会把本来能进卡的挤掉。

**生效与重启**：改代码要重启桥接；改 `memoryCard.rerank.*` 是现读的，不用重启（但预渲染卡不会因此重排，重排发生在唤醒时，所以立刻生效）。

## 修法

1. **新建 `src/recall-rerank.js`**：`localScoreOf`（`:27`）/ `relevanceOf` / `rerankRecall`（`:64`）/ `navigateRecall`（`:93`）/ `renderRecallBlock`（`:150`），纯函数、零 IO。
2. **`src/memory-card.js`**：
   - `recordLine` 导出（`:2905`），供渲染复用；
   - `selectVisibleRecords`（`:2982`）= `visibleFor(...)` 的导出薄壳，保证和注入块同一套可见性规则；
   - `DEFAULT_MEMORY_CARD_CONFIG.rerank`（`enabled/candidateMultiplier/candidateLimit/topN/minRelevance/strongRelevance/maxSteps/perStep/maxChars`）+ `normalizeRerankConfig`（`:562`）+ **白名单 `rerank`**（`:520`）。
3. **`src/bridge.js`**：
   - `import { navigateRecall, renderRecallBlock } from './recall-rerank.js'`；
   - `recallRerankBlockV2(key, query, avoidText)`（`:14447`）：读合体层 `memoryCard`，记忆卡按 mtime 缓存，`selectVisibleRecords` → `navigateRecall` → `renderRecallBlock`，异常一律返回空块；
   - 调用点（`:15990`）：路由要抑制记忆时整块跳过；
   - base 拼接加 `recallLine`（`:16002`）；meta 加 `recall/recallPicks/recallSteps/recallCandidates`。
4. **去重**：`avoidText` 传已渲染的记忆卡文本，`renderRecallBlock` 跳过卡里已有的行（同一句记忆不注入两遍）。
5. **回滚**：`memoryCard.rerank.enabled = false`（不用重启），或 `git revert`。

## 验证

- **自动化**：`node scripts/test-recall-rerank.mjs` **10/10**（重排/门槛/开关/空 query/空池/过滤/条数上限/公式/多步扩展/maxSteps=1/渲染/截断）；`node scripts/test-audit.mjs` **155/163**（8 个 pre-existing 失败与基线逐项一致）。
- **失败路径**：记忆卡 JSON 损坏 → 跳过整块只注入预渲染卡；单字消息 → `too_short` 不跑；路由抑制 → 连候选都不算；全部低于门槛 → 不注入。
- **手工集成**：`node scripts/recall-rerank-dryrun.mjs --samples=60`（只读，拿真卡 + 真 inbox）→ **命中 41/60（68%）· 走第二层 21 次 · 平均每次注入 2.71 条**。`--samples=12` 时 75% / 4 次 / 2.56 条。
- **没验证到的**：真实 QQ 唤醒端到端（重启后无真人消息触发）；第二层在长会话里的实际观感；`avoidText` 去重在真实卡格式下的命中率（dry-run 是按块文本比对的近似）。

## 遗留·后续

- `renderRecallBlock` 的标题固定，不随层数变；如果以后要区分「直接命中 / 顺着翻到」，得改标题或加角标。
- 词面相关度不懂同义，向量模式（`memory.mode = vector/hybrid`）是另一条路，目前 `narrative` 模式下这条才是主力。
- 第二层的标签票数用 `tags` + `senderId`，没有实体图；如果以后要跨话题导航，得补实体抽取。
- 与 [`MEMORY_ROUTE.md`](../guides/MEMORY_ROUTE.md) 的边界：路由决定「翻不翻」，这里决定「翻出什么」，两者都在 `buildWakePromptV2` 里、都用同一条 `lastMsgRouteText`。
