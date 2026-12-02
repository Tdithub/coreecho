# 召回评测集（记得住吗）

> 一句话：**给「她到底记不记得住」配一把尺子**——13 条 case，每条写清「问什么、必须召回谁、绝不能召回谁」，
> 跑出 hit@k / MRR。改权重、改阈值、改分节顺序之后，位移当场可见。
> 它跟 `docs/guides/MEMORY_CARD.md`（怎么记）与 `docs/guides/PERSON_CARD.md`（跟谁说话）是第三件事：**记得准不准**。

## 1. 量的是哪三道路

| 表面 | 走的真实函数 | 量什么 | 不量什么 |
| --- | --- | --- | --- |
| `vector` | `src/vector-memory.js → rankVectorMemories` | 排序口径：字面重合 vs 新近/重要、`sensitive` 过滤、同文本去重、平台 scope、`minScore` 阈值 | **不量 embedding 模型质量**（用桩向量） |
| `full` | `src/memory-card.js:1582 → recallFullMemory` | 关键词命中数量与整串兜底、空 query 的时间兜底、top-k 截断 | 不量衰减与清晰度 |
| `card` | `src/memory-card.js:2684 → renderMemoryCard` | 分节取舍、节内上限、隐私可见性（注入版 vs 完整卡） | 不量提示词语气 |

三道路的分数口径都是**确定性纯函数**（没有模型参与）——所以评测可以离线、零成本、进 `test:audit`。

## 2. 一条 case 长什么样

`scripts/fixtures/recall-cases.jsonl`，一行一个 JSON：

```jsonc
{"id":"vec-lexical-beats-recent","surface":"vector","query":"夜宵 鱼丸","k":2,
 "expect":["m-yuwan"],"forbid":["m-newer"],
 "docs":[{"id":"m-yuwan","text":"土豆请我吃夜宵，鱼丸那笔账还记着","importance":60,"createdAt":"2026-11-10T00:00:00+08:00"}, …],
 "now":"2026-11-18T12:00:00+08:00"}
```

- `id`：case 名，失败报告里就用它。
- `surface`：`vector` / `full` / `card`。
- `expect`：**必须进前 k** 的 doc id（`card` 用正文子串）。空数组 = **护栏 case**（一条都不该召回），不混进命中率。
- `forbid`：绝不能出现。`vector`/`full` 按 **doc id**（`validateRecallCase` 会校验 id 确实在 `docs` 里）；`card` 按整块文本子串。
  > 为什么排序类按 id：同一段文本的另一条记录会被子串写法一起判进来，禁项就成了误报源。
- `now`：这条 case 自己的时间。**会覆盖调用方的 now** → 结果不随「今天是哪天」漂。
- `card` 另有 `card.records`（先过 `normalizeCard` 再喂 `renderMemoryCard`，口径与线上读盘一致）、`platform`（`qq`/`bili`/`all`）、`runtimeSharing`（主人私聊 key 与群白名单是运行时注入的，`normalizeMemorySharing` 不会留它们）。

`card` 的**位次 = 第几条记忆行**（`- ` 开头的行）。表头与分节标题不算，否则 hit@1 永远被 `【记忆卡 · 你自己的记忆】` 压成 0。

## 3. 怎么跑

```powershell
npm run eval:recall                     # 全量，打印每表面 hit@1/hit@3/hit@k/MRR/护栏；有失败退出码 1
npm run eval:recall -- --surface=card   # 只看一条路
npm run eval:recall -- --cases=scripts/fixtures/recall-cases.jsonl --json
npm run eval:recall -- --live --conversationKey=private:2021116102   # 只读真角色数据，打印卡片实际内容（不断言）
npm run test:recall                     # 单测 13 条：桩向量/口径/坏 case 报错/指标算术/fixture + 指标快照
```

`--live` 的路径推导：`DSH_HOME||~/.dsh` → `DSH_MEME_HOME||<home>/coreecho` → `characters/current.json` 的 `dir` → `<dir>/memory`。
它**只读**，不改角色数据。

## 4. 现在的基线（改之前先记下来）

```
| 表面 | case | 通过 | 有期望 | hit@1 | hit@3 | hit@k | MRR | 护栏 |
| vector | 5 | 5 | 3 | 100.0% | 100.0% | 100.0% | 1.000 | 2/2 |
| full | 4 | 4 | 4 | 100.0% | 100.0% | 100.0% | 1.000 | 0/0 |
| card | 4 | 4 | 4 | 75.0% | 100.0% | 100.0% | 0.875 | 0/0 |
合计：13/13
```

`card` 的 hit@1 = 75% **不是 bug**：`card-group-news-only-owner-private` 期望的记录落在「## 群里的近况（仅主人私聊可见）」，
这块按设计**追加在正文之后**，所以它是第 2 条记忆行。这条 case 用 `hit@3` 与 MRR 兜住，把分节顺序如实写进基线，而不是把指标调好看。

## 5. 失败会怎样（可见且可行动）

| 情况 | 表现 |
| --- | --- |
| case 写坏（缺字段/未知 surface/forbid 不在 docs 里） | `第 N 行 <case id>：…`，**逐行报错、不整份作废** |
| 期望的没进前 k | `期望的 <id> 没进前 k：实际 a, b, c` |
| 护栏被击穿 | 列出「不该召回却出现了」的条目 |
| fixture 指标漂了 | `test-recall-eval.mjs` 里的**指标快照**失败（改口径必须同时改快照，改不动就会红） |

## 6. 加一条 case 的规矩

1. 先想清楚它属于哪条道路——**别用 `vector` 测分节，别用 `card` 测余弦**；
2. 素材写死、`now` 写死，不许依赖真实角色目录与「今天」；
3. 有意为之的现状（例如上面那条 hit@1 75%）要写进 `k` 与指标快照，**不要为了让指标好看而删 case**；
4. 只加 case 就不用动代码；动了 `src/recall-eval.js` 的口径，`docs/cases/2026-11-18-recall-eval.md` 与本文一起更新。

## 7. 已知边界

- 桩向量（`stubEmbed`：FNV-1a 哈希进 64 维 + L2 归一化）**只保证可复现**，不代表真 embedding 的语义检索质量；模型质量由 `test-embedding-*` 那组覆盖。
- `--live` 不断言：真数据每天在变，写进断言只会得到随机红。要做端到端回归，等 P2 的注入可观测日志落地后用日志回放。
- 评测**不接进桥接**：它是开发期工具，线上角色的记忆注入不经过这条路径，所以改了它不需要重启任何进程。
