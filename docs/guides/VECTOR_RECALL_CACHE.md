# 向量检索短 TTL 缓存（recallCache）

> 一句话：唤醒时向量召回最贵的是 Embedding 网络调用；同一会话同一句 query 在 ttl 内重复唤醒时，
> 跳过「Embedding + 打分」，但**仍重做可见性过滤**（跟「当前是谁」有关，索引没变也会变）。
>
> 状态：✅ 2026-11-18 新增（P3）。相关 case：`docs/cases/2026-11-18-vector-recall-cache.md`。

## 1. 它是什么

向量记忆是唤醒路径里唯一「每轮都重跑检索」的地方。检索分两段：

| 段 | 做什么 | 跟「当前是谁」有关吗 | 能缓存吗 |
| --- | --- | --- | --- |
| `scoreVectorHits` | sensitive 排除 + 平台 scope + 打分（`0.55·cos + 0.30·lex + 0.05·importance + 0.10·recency`）+ 排序 | 无关 | **能** |
| `finalizeVectorHits` | entryFilter 可见性 → 去重 → topK | 有关 | **不能**（命中后仍重跑） |

缓存的 key = `<modelSpace>\u0000<query>`（同一会话同一句话才命中），
revision = `vectorIndexRevision(index)`（manifest 的 `modelSpace:dimension:count:updatedAt` 拼串）。
索引一变，revision 变，缓存自动作废——不需要手动清。

## 2. 为什么去重必须留在可见性之后（关键约束）

去重键 = 正文去空白前 40 字。假设同文本两条记录：

- A：对当前会话**可见**，分略低；
- B：同文本，对当前会话**不可见**，分略高。

如果「先按文本去重、再过滤可见性」：B 被去重保留 → 然后被可见性过滤掉 → A 也丢了 → 结果为空。
所以顺序必须是「先 entryFilter、再去重、再 topK」——这是原 `rankVectorMemories` 的既有语义，
重构时**不能**为了「缓存后省一步」而倒过来。

## 3. 配置

`config.json` → `vectorMemory.recallCache`（默认，不配即生效）：

```jsonc
{
  "vectorMemory": {
    "recallCache": {
      "enabled": true,     // 关掉 = 每轮都打 Embedding（回滚到旧行为）
      "ttlMs": 60000,      // 1 分钟；过期的缓存作废
      "maxEntries": 8      // 最多缓存 8 个 query；超了清最旧
    }
  }
}
```

归一化夹取：`ttlMs` 1s~1h（越界回落 60s），`maxEntries` 1~64（越界回落 8）。

## 4. 怎么验证

- `node scripts/test-vector-recall-cache.mjs` —— revision 失效 / ttl 过期 / 去重留在过滤后 / 组合不改语义 / 超量淘汰 / 命中跳过打分。
- `npm run test:recall-cache`（同上的口令）。
- 回归：`npm run test:audit`（本项 +1 个测试，不新增失败）。

## 5. 失败降级

| 情况 | 行为 |
| --- | --- |
| 缓存 miss（key 不对 / revision 变了 / ttl 过期） | 照旧打 Embedding + 打分，结果正常 |
| `recallCache.enabled=false` | 整个缓存实例不建，行为回到旧版 |
| Embedding 失败 | 原 catch 返回空串，不影响唤醒 |
| 索引没就绪（`readVectorIndex` 返回 null） | 早返回空串，不进缓存 |

## 6. 已知边界

- 缓存只包住「与身份无关」的打分段；可见性/去重/topK 每次都重跑（成本几乎为零）。
- 缓存实例由 bridge.js 懒建，`ttlMs`/`maxEntries` 变了会重建；`enabled=false` 时不建。
- 缓存是内存态，进程重启即清空（无所谓，本来就是短 TTL）。
- 与 AstrBot 插件的差异：它缓存到「DB revision」+ 多维度 key；CoreEcho 只缓存向量这一路，且只按「索引 revision + query」做 key——因为 CoreEcho 的其它「检索」（全量档案关键词 `recallFullMemory`、记忆卡取舍）是离线/确定性且跑在维护期，不在唤醒热路径，不值得加缓存。
