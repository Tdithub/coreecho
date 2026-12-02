# 2026-12-02 · 知识图真正接上：落卡、睡眠期学习、喂进认知（F1）与立场小节兜底（F2）

## 链路和问题

三支柱（知识 / 情感 / 意志）里，「情感」有 liking.js 在跑，「意志」有 recall-purpose 在跑，「知识」却一直是空的：

- `core/mind-model.js:132` 的 `cognize(query, purpose, memories, V_cur, target, opts)` 只在 `:156 if (target && kg)` 成立时才产出 `out.knowledge`；
- 而 `src/bridge/cognition-line.js:110` 调 `cognize` 时**根本没传 `opts.kg`** —— 生产里知识支柱恒为空，`cognition-shadow.jsonl` 里的 `knowledge` 字段永远是 null（实测 38 条记录，知识非空 0 条）。

同一处还漏了第二件事：`personaText: ''` 是写死的，于是 `core/mind-model.js:137` 的 `deriveStanceFromPersona('')` 永远只能给中立立场。桥接里明明有 `readPersonaLayerText('full')` 可用。

## 机制及取舍

### 落卡：进记忆卡字段，不另起文件

`core/mind-model.js` 新增 `kgToJSON` / `kgFromJSON` / `learnFromRecords` / `llmExtractAsync` / `kgSnapshot`，图存在 **`card.knowledgeGraph`**（`{v, at, learned, relations, triples}`）。

**为什么不是新文件**：存储位置属于 ROADMAP §4 的人工决策点。记忆卡本来就是记忆侧的落盘中心，把图塞进卡里等于「存储位置不变」，不需要为「多一个 json 放哪」再开一次决策。代价是卡会略微变大——所以有硬上限。

三条硬边界写在代码里：

1. **上限** `KG_MAX_TRIPLES = 400`、术语 `KG_MAX_TERM_CHARS = 40`。图是给小上下文模型当线索用的，不是第二个记忆库；无限长会让提示词爆掉，也会让「知识」变噪音。
2. **只进图、绝不进权重**：`learnFromRecords` 只调 `kg.add`，一个字段都不碰记录的 `weight`/`eValence`。测试用 deepEqual 钉死入参记录一个字节都不许变（设计稿原话「本地可证伪，LLM 只负责抽取填充」）。
3. **坏数据 = 空图**：`kgFromJSON` 只收字符串三元组，数字/对象混进来直接跳过。第一版没这道闸，测试立刻抓到 `[1,2,3]` 会变成「1 是一种 2」这种脏边。

### 学习时机：睡眠巩固里同步跑模板抽取

挂在 `core/memory-card.js` 的睡眠块（`card.lastSleepDate` 闸门之后、写 `sleepAudit` 之前）：每晚（`idleMsForSleep` 满足且今天没睡过）对**最近 7 天动过的**记忆跑 `learnFromRecords`，默认最多看 200 条，结果并进已有图。

- **为什么是模板抽取不是 LLM**：睡眠巩固是同步函数，异步模型调用进不来；而模板抽取（认「X是Y」）的好处是本地可证伪——图里每条边都能指回一句原话。
- **为什么限 7 天 / 200 条**：不设限就每晚把 2000 条老记录重扫一遍，纯浪费。
- 开关：`cfg.knowledgeGraph.enabled === false` 可整块关掉；`sinceDays` / `limit` 可调。学知识抛错只记 `sleepAudit.kg.error`，不弄坏睡眠巩固本身。

**LLM 抽取（`llmExtractAsync`）留了函数但没接自动路径。** 原因要说清楚：落卡是宿主维护器的单写者职责，桥接侧异步写卡会和维护循环抢同一份文件（这条纪律是 `docs/PITFALLS.md` 里 mood 单写者的同类教训）。要开就把 LLM 抽取接在宿主维护器里，那是另一件事，不在这次的范围。

### 咬合：cognize 终于拿到图

`src/bridge/cognition-line.js` 新增两个可注入依赖：

- `kgFromCard: (card) => kg | null` —— 桥接里实现为 `card?.knowledgeGraph?.triples?.length ? kgFromJSON(card.knowledgeGraph) : null`。图是纯计算，不读文件（卡本来已经读进来了）。
- `personaStanceText: () => string` —— 桥接里实现为 `personaStanceSection(readPersonaLayerText('full') || '')`。

优先级没动：`opts.stance`（`readCurrentCharacterStance`）在就仍走 `explicit-override`；不在才由小节文本确定性推导（`stanceSource` 变 `persona-derived`）。**小节文本取不到就传空串**——`personaStanceSection` 找不到小节返回 `''`，绝不允许退化成「把整张卡喂进去」。

### LLM 抽取的两道闸

`llmExtractAsync` 解围栏 JSON、截术语、只认白名单关系词（`是一种/可以/有属性/属于`）。模型返回 `{"rel":"导致"}` 这种自造边一律丢弃——图是本地推理的真相源，混进随手关系词等于把可证伪性丢了。

## 影响、验证与回滚

影响面：
- 记忆卡多一个 `knowledgeGraph` 字段（≤400 条边，KB 级）；`sleepAudit` 多一个 `kg` 子对象。
- 认知影子记录里的 `knowledge` 从恒 null 变成「有边才有」。**`cognition.enabled` 没开，prompt 不受影响。**

验证：
- `scripts/test-knowledge-graph.mjs`：10/10（落卡形状、往返+祖先传递、坏数据成空图、400 上限与 40 字截断、模板学习去重、since/limit、不碰权重、LLM 白名单与 null 兜底、空文本不浪费调用、模板抽取本身）。
- `scripts/test-cognition-line.mjs`：12/12（新增 6 条：图进 `opts.kg` 且影子记录 knowledge 非空、无卡时 null、`kgFromCard` 抛错退化、小节作为 `personaText` 兜底、显式 stance 与大节并存、小节抛错退空串）。
- `scripts/test-memory-card.mjs`：65/65（睡眠块新增断言：写出 `knowledgeGraph`、`v===1`、`sleepAudit.kg.ran===true` 且无 error）。
- `scripts/test-memory-consolidation.mjs`：75 断言 OK。
- VM 真启动桥接：`scripts/test-audit-bridge.mjs` 全 PASS。
- 全量 `npm run test:audit`：见提交说明。

回滚：`git revert` 本提交。卡里的 `knowledgeGraph` 字段是增量字段，旧代码读到会忽略（`normalizeCard` 是浅合并），删掉也不影响任何记忆。

## 发布交接

- 图上线的第一个观察点是**边数是否长起来**：`probe-forgetting-params` 同类思路，可以直接 `node -e` 读卡里 `knowledgeGraph.triples.length`。模板抽取只认「X是Y」，中文表述里命中率可能很低——如果一周后边数还是 0，说明该走 LLM 路径而不是改模板。
- **`cognition.enabled` 仍然不要开**：`probe-cognition-shadow` 的 G1（≥50 条且 ≥3 天）还没过。图有了之后，阴影记录里的 `knowledge` 才会有内容可看。
- LLM 抽取（`llmExtractAsync`）若要接，必须落在宿主维护器里（单写者），不要在桥接侧开一条异步写卡的路。
