# 向量检索短 TTL 缓存 + revision 失效（P3）

> 按 `_TEMPLATE.md` 写的 case 记录；对应 guide 见 [`../guides/VECTOR_RECALL_CACHE.md`](../guides/VECTOR_RECALL_CACHE.md)。

## 现象

- 借鉴 AstrBot 记忆插件的「短 TTL 检索缓存」（取长补短）：它把检索结果按「会话/权限/top_k/时间窗口/检索模式/DB revision」做 key 缓存，命中后**仍重做可见性与 ACL**。CoreEcho 此前没有这层，唤醒路径里唯一昂贵且**每轮重跑**的「检索」= 向量召回，其中 `embedTexts()` 是 Embedding 网络调用。
- 影响面：同一会话在 ttl 内连续被唤醒时，会对同一句 query 重复打 Embedding（最贵的一段）。功能上无错，是纯成本/延迟问题，不丢数据、不改变任何注入内容。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 桌面端（本机） |
| CoreEcho 版本 | 0.8.9（`local` 分支） |
| 安装方式 | git（仓库 `C:\Users\Muxi\coreecho` + 工作树 `C:\Users\Muxi\coreecho-person-card`） |
| 其它相关版本 | Node 24；`src/vector-memory.js` 独立系统 |

## 根因

- 代码位置：`src/bridge.js` 的 `vectorRecallBlockForWake(key)`（改动后 `:14480`），以及 `src/vector-memory.js` 的 `rankVectorMemories`（改动后 `:586`）。
- 问题链条：唤醒 → `vectorRecallBlockForWake` 取最后一条非自身消息当 query → `readVectorIndex` → **`embedTexts`（Embedding 网络调用，最贵）** → `rankVectorMemories`（sensitive/平台/打分/去重/topK）→ `renderVectorRecallBlock`。这段没有缓存，同一句 query 在 ttl 内重复唤醒就会重复打 Embedding。
- 为什么之前没发现：不是 bug，是「没有这层优化」。功能一直正确，只是每轮都付一遍最贵的那段成本。

## 完整逻辑（给用户看的那一遍）

- **链路**：唤醒路径 `src/bridge.js` 的 `vectorRecallBlockForWake` 是唯一真调 `embedTexts` 的地方（recall-eval 用桩向量，不算）。上游 = 会话最后一条非自身消息；下游 = `renderVectorRecallBlock` 拼进 prompt 的 `【想起的旧事】` 块。
- **机制**：把 `rankVectorMemories` 拆成两段——
  1. `scoreVectorHits`（sensitive 排除 + 平台 scope + 打分 + 排序，**不含 entryFilter、不含 topK、不去重**）：只依赖索引 + query，跟「当前是谁」无关 → 可缓存；
  2. `finalizeVectorHits`（entryFilter 可见性 → 去重 → topK）：跟「当前是谁」有关 → 命中缓存后**仍要重跑**。
- **为什么去重必须留在可见性之后**（本次重构最关键的语义约束）：去重键 = 正文去空白前 40 字。若先按文本去重再过滤可见性，会出现「同文本两条记录，高分那条对当前会话不可见 → 去重把可见的那条顶掉 → 结果为空」的错。原代码是先 entryFilter 后去重，重构必须保持这个顺序，否则「重构悄悄改语义」。
- **revision 失效**：`vectorIndexRevision(index)` = manifest 的 `modelSpace:dimension:count:updatedAt` 拼串。索引一变（写索引是 tmp+rename 原子替换），revision 变，缓存自动作废。不需要手动清。
- **爆炸半径**：0 进程 × 0 读者 = 最低档。纯增量优化，不碰用户数据、不碰密钥、不花钱（反而省 Embedding 调用）。回滚 = 关掉 `recallCache.enabled` 或删掉缓存字段，行为回到「每轮都打 Embedding」。
- **取舍**：A 只缓存「索引结果」不做 revision → 索引更新后命中脏数据，危险；B 缓存 `scoreVectorHits` 的未去重排序结果 + revision 失效 + 命中后仍 `finalizeVectorHits` → 采纳（安全 + 语义不变）；C 连 `finalizeVectorHits` 一起缓存 → 可见性跟「当前是谁」有关，会串号，否决。

## 修法

- 改了什么（关键片段）：
  - `src/vector-memory.js`：`DEFAULT_VECTOR_MEMORY_CONFIG` 加 `recallCache: {enabled:true, ttlMs:60000, maxEntries:8}` + `normalizeVectorMemoryConfig` 白名单；新增导出 `vectorIndexRevision` / `scoreVectorHits` / `finalizeVectorHits` / `createVectorRecallCache`；`rankVectorMemories` 重写为 `scoreVectorHits + finalizeVectorHits` 组合（签名/行为不变）。
  - `src/bridge.js`：import 去掉 `rankVectorMemories`、加 `createVectorRecallCache/finalizeVectorHits/scoreVectorHits/vectorIndexRevision`；新增 `getVectorRecallCache(vectorConfig)` 懒建缓存实例（配置 ttl/maxEntries 变了就重建）；`vectorRecallBlockForWake` 内：revision=cacheKey，`enabled` 时先 `cache.get`，miss 才 `embedTexts + scoreVectorHits` 并 `cache.set`，最后统一 `finalizeVectorHits`。
- 为什么选这个方案：缓存只包住「最贵且与身份无关」的 `embedTexts + scoreVectorHits` 一段；可见性/去重/topK 每次都跑，成本几乎为零。比「整块缓存」简单且安全。
- 回滚方式：`vectorMemory.recallCache.enabled=false`（配置）回到原行为；或 `git revert` 本段提交。

## 验证

- 自动化：`node scripts/test-vector-recall-cache.mjs`（8/8）、`node scripts/test-vector-memory.mjs`（8/8）、`node scripts/test-recall-eval.mjs`（13/13）、`npm run eval:recall`（13/13，指标不变）、`npm run test:audit`（151/161，较 P2 基线 +1 即本项新测试，无新增失败）。
- 失败路径：缓存 miss → 照旧打 Embedding（无行为差异）；Embedding 失败 → 原 catch 返回空串不变；索引 revision 变 → 缓存作废重算；ttl 过期 → 作废重算。
- 手工/集成验证：`node --check` 两文件通过；`test-vector-memory-wiring.mjs` 6/7（唯一失败是既有的 `memoryCardText` 断言，与基线一致）。
- 没验证到的部分（老实写）：真实唤醒路径里「缓存命中跳过了 Embedding」的端到端没在真实 QQ 里跑（需要发真消息 + 观察日志）；`getVectorRecallCache` 按配置重建的分支只靠代码走读（没有专门用例），因为懒建逻辑在 bridge.js 内部、测试不好直接注入。

## 遗留 / 后续

- 需要补的测试：bridge.js 内 `getVectorRecallCache` 的重建分支，若后续 bridge 侧可注入再补；当前靠 `createVectorRecallCache` 的纯函数测试兜底。
- 需要改的文档：`docs/guides/VECTOR_RECALL_CACHE.md`（本次新增）、`docs/guides/VECTOR_MEMORY.md`（若需补 `recallCache` 配置段）。
