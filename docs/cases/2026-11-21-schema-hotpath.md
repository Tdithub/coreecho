# 案例：图式热路径延迟 —— 每轮重聚类 → 复用持久化结果（1344ms → 3.6ms）

- 日期：2026-11-21
- 分支：`feat/core-contract`，提交 `9fd776a`
- 标签：[localpatch:schema-perf]
- 关联：docs/CORE-CENTRIC-ARCHITECTURE.md §11 Q8、docs/cases/2026-11-19-schema.md

## 现象

`queryCore` 在真实记忆卡（817 条）上单次调用 **~1.3 秒**。逐个子引擎开关做消融实测：

| 配置 | 单次耗时 |
| --- | --- |
| 全开 | 1332 ms |
| 关 predict | 1339 ms |
| 关 liking | 1293 ms |
| 关 venueGate | 1334 ms |
| **关 schema** | **4.4 ms** |
| 只留 affect | 0.0 ms |

**schema 独占约 99% 耗时**。这意味着「点火」一旦把图式层打开，每次唤醒都要多等一秒多。

## 根因

`src/core-terminal.js` 第 3 步每轮 `buildSchemas(visible, cfg.schema)`：对 ≥3 条高相似记录做
贪心单遍聚类，`textSimilarity`（`src/associative-network.js` 的字符 bigram Dice）对
**每条记录 × 每个已有簇**算相似度 → O(N×C) 文本相似度。

而图式本质是「跨场地的稳定认知」，属于**维护期派生数据**：`refreshSchemas` 已经会把聚类结果
写进 `card.schemas`，热路径根本不该现场重算。

## 修法

`queryCore` 第 3 步改为读 `card.schemas`（`normalizeSchemaList`）→ `filterSchemasByVisible`
按当前场地筛一道；新增 `schema.source` 配置：默认 `'card'`，仅显式 `'live'` 才现场重聚类
（诊断/对比维护期口径用的逃生口）。

场地过滤这条不能省：图式成员里只要有一条对当前场地不可见，整簇丢弃（宁少不漏）。

## 验证（沙盒）

真实卡 817 条基准：`schema off` 5.1ms / **`source=card` 3.6ms** / `source=live` 1344.5ms → **373×**，
与「关掉 schema」同档。

新增测试两条：① 默认复用持久化图式、`live` 才现场聚类；② 复用时按场地整簇过滤。
`test-core-terminal` 16/16、`test-schema` 18/18、`test-memory-card` 36/36 全过。

踩坑：`live` 分支测试用默认 `schemaSim:0.8` 时三条夹具文本 bigram Dice 只有 ~0.5/0.33，
聚不成簇导致断言挂——这里要验证的是「走了现场重聚类」这个行为，故显式给 `schemaSim:0.2`。

## 重要残余（已记 §11 Q8，需拍板）

**真实卡 `card.schemas` 恒为空**。`refreshSchemas` 只在 `memoryCard.schema.enabled===true` 的
维护期跑，而生产配置里它是空 → 维护期从不重建图式 → `source='card'` 下终端图式输出恒为空。

bridge shadow 分支强制开的 `schema:{enabled:true}` 只是 **terminalCfg** 里的开关，与
`memoryCard.schema`（控制维护期落盘 + 注入块 `renderSchemaBlock` 门控）是**两套独立 config key**。
旧 shadow 数据里那 7 个「图式」是旧 bridge 现场算的内存态、从不落盘，注入块永远读不到。

结论：`source='card'` 返回空是**诚实的**——图式层在真实环境根本没开维护。
**绝不能做「空则回退 live」兜底**：那会让延迟在真实环境永远 1.3s，等于没修。
要图式真正有值，需单独拍板开 `memoryCard.schema.enabled`，并先量维护期聚类成本。

## 回滚

`git revert 9fd776a` 即回到每轮现场聚类（慢但行为等价）；或配置 `schema.source:'live'`。
