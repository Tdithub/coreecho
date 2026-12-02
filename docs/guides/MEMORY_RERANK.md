# 记忆二次重排 + 多步导航（这次该翻出哪几条旧事）

> 适用版本：`local` @ 2026-11-19 之后（P0 记忆系统第四维度「检索」的收尾）。
> **读完这一页就能回答：为什么她这条消息翻出来的旧事跟眼前这句话有关，而不是又贴一遍重要度最高的那几条。**
> 相关：[`MEMORY_CARD.md`](MEMORY_CARD.md)（卡结构、重要度、清晰度）、[`MEMORY_ROUTE.md`](MEMORY_ROUTE.md)（先决定翻不翻，再决定翻什么）、[`VECTOR_MEMORY.md`](VECTOR_MEMORY.md)（向量召回那套打分）、[`MEMORY_VOICE.md`](MEMORY_VOICE.md)（翻出来之后怎么说）。

## 1. 谁在决定「这次翻出什么」

| 角色 | 文件 | 说明 |
| --- | --- | --- |
| **算法（唯一真源）** | `src/recall-rerank.js` | `rerankRecall` / `navigateRecall` / `renderRecallBlock`，纯函数、零 IO、零模型 |
| **可见性过滤** | `src/memory-card.js` 的 `selectVisibleRecords`（`:2982`） | 和渲染注入块同一套规则：私聊不进群、跨群只看同圈、隔离区不进、敏感条目不进 |
| **运行时入口** | `src/bridge.js` 的 `buildWakePromptV2`（`recallRerankBlockV2` 定义在 `:14447`，调用在 `:15990`） | 只在 `routeOut.suppressMemory === false` 时才跑；产出块插在记忆卡之后 |
| **配置源** | `~/.dsh/coreecho/config.json` → `memoryCard.rerank.*` | 默认开（`enabled: true`），阈值都可调 |

> **两个坑（都已踩过）**：
> 1. 桥接自己的 `config.json` 只有 `hitCooldownHours` 这类最小覆盖项，`rerank` 在**合体层** `memoryCard.rerank` 里 —— 所以 `normalizeMemoryCardConfig` 的白名单必须带上 `rerank`（`:520`），否则读到的永远是默认值。
> 2. 预渲染的卡里已经有的行，`renderRecallBlock` 会用 `avoidText` 跳过（`bridge.js` 传的是 `__cardCapped`）。同一句记忆注入两次纯属浪费 token。

## 2. 算法（三步，都是纯规则）

```
候选池 records
  └─ 过滤：clarity !== 'forgotten' / 非隔离区 / weight > 0 / 有正文
      └─ 第一层 rerankRecall：
           local = weight × (1 − mu·suppression) × (1 + kappa·valence)     ← 和记忆卡检索层同一套
           rel   = lexicalScore(query, title + text + tags)               ← 二字节 bigram 重合率
           combined = 0.5 · minMax(local) + 0.5 · minMax(rel)             ← 双通道等权凸组合
           过滤 rel < minRelevance（默认 0.15）→ 按 combined 降序 → 取 topN
              └─ 第二层 navigateRecall（第一层不够时才跑）：
                   从已命中的记录里收集标签票数 + 说话人
                   找「共享标签 / 同一说话人」的其他记录，bonus ≥ 2 才要
                   补到 topN（direct 优先、linked 补位）→ steps = 2
```

三个数字的来源（都不是拍脑袋）：

- **0.5 / 0.5 等权**：借 AstrBot 记忆插件 rerank 的结论——本地分和语义相关度各自 min-max 归一化后**等权凸组合**，不相加（相加等于把语义相关性算两遍）。我们这里没有 embedding，`rel` 用词面 bigram 代替。
- **0.15 门槛**：真数据 60 条样本 dry-run 调出来的。低于这个值基本是「这句话里有个『好』字」这种巧合命中，注入了反而误导。
- **bonus ≥ 2**：标签只被一条记录顺出来说明不了什么（`daily`、`owner` 这种谁都有），要求至少两条共鸣才值得翻第二层。

## 3. 取舍（为什么不换 RRF、为什么不用模型）

| 方案 | 结论 | 理由 |
| --- | --- | --- |
| 换成 RRF 融合 | ❌ 不换 | 用户明确要求保留带 recency 的加权线性；而且现有 `weight` 已经把 recency、情绪、抑制揉进去了，换成 RRF 得重算三套权重 |
| 用云端 rerank 模型 | ❌ 不抄 | 插件用宿主 Provider 做二阶重排；CoreEcho 没有这层，本地 llama.cpp 判一次 ~5s，会把唤醒拖垮 |
| 词面 bigram 相关度 | ✅ 采用 | 微秒级、零依赖、可解释；中文短句上 bigram 重合率已经够用（真数据 68% 的消息能翻出东西） |
| 多步导航用图谱 | ⚠️ 简化成标签/说话人 | 插件用 LLM 抽实体建 node/edge，重资产；先用 `tags` + `senderId` 做轻量一层，够用再说 |
| 关掉一切额外召回 | — | `memoryCard.rerank.enabled = false` 即逐字节回到只有预渲染卡的老行为 |

**只改顺序，不减少候选**：候选池 = `topN × candidateMultiplier`（默认 3×5，夹到 `candidateLimit` 32），截断发生在重排**之后**。这样重排只影响「谁排前面」，不会把本来能进卡的条目挤掉。

## 4. 配置

```jsonc
{
  "memoryCard": {
    "rerank": {
      "enabled": true,           // 关掉 = 回到只有预渲染卡
      "candidateMultiplier": 5,  // 候选池 = topN × 这个
      "candidateLimit": 32,      // 候选池上限（算力保护）
      "topN": 3,                 // 最终注入几条
      "minRelevance": 0.15,      // 词面相关度门槛，低于它宁可不注入
      "strongRelevance": 0.34,   // 第一层有这么强的命中就不翻第二层
      "maxSteps": 2,             // 最多几步（含第一层）
      "perStep": 6,              // 每层取几条
      "maxChars": 700            // 注入块硬上限字数
    }
  }
}
```

## 5. 怎么跑、怎么验证

```bash
node scripts/test-recall-rerank.mjs        # 10 例：重排/门槛/开关/导航/渲染/截断
node scripts/recall-rerank-dryrun.mjs      # 拿真卡 + 真 inbox 看会翻出什么（只读）
node scripts/recall-rerank-dryrun.mjs --samples=60
node scripts/recall-rerank-dryrun.mjs --text="上次说的那个游戏叫什么来着"
node scripts/recall-rerank-dryrun.mjs --json
node scripts/test-audit.mjs                # 全量回归（基线 155/163，8 个 pre-existing 失败）
```

真数据基线（`char-mw5te5m9`，803 条记录，inbox 最近 60 条真人消息）：**命中 41 条（68%）· 走到第二层 21 次 · 平均每次注入 2.71 条**。也就是说大约三分之一的消息「确实没有相关旧事」，此时宁可不注入。

## 6. 失败时用户看到什么

| 情况 | 表现 |
| --- | --- |
| 相关度全低于门槛 | 不注入这个块（卡照常注入，行为不变） |
| 记忆卡 JSON 读不到/损坏 | 跳过整个块，只注入预渲染卡（绝不因为读不到记忆卡而清空记忆） |
| 记录全被 `avoidText` 覆盖 | 不注入（说明卡里已经写了，重复没意义） |
| 单字消息（「好」「嗯」） | 直接不跑（`too_short`），否则会命中一大堆无关记录 |
| 路由判定要抑制记忆 | 整个块跳过（连候选都不算） |

## 7. 已知边界

- **只影响「读」，不影响「写」**：一条记录都没多存、也没少存。
- **词面相关度不懂同义**：「上次那个游戏」翻不到只写了「空洞骑士」的记录（没有共同 bigram）。这是不用 embedding 的代价；向量模式（`memory.mode=vector/hybrid`）走的是另一条路。
- **第二层会带进弱相关记录**：顺着标签翻出来的条目可能跟这句话只有间接关系，所以它排在 direct 之后、且要求 bonus ≥ 2。
- **重复检测是子串匹配**：`avoidText` 依赖 `recordLine` 渲染出来的那一行完全一致；改了渲染格式，去重会失效（不会报错，只是多注入几行）。
- **`renderRecallBlock` 的标题是固定的**：「这会儿想起来的（顺着这句话）」，不随层数变。
