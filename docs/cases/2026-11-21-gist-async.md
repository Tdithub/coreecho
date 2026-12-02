# 案例：gist 异步概括（脑线长内容的「她心里那句话」）

- 日期：2026-11-21
- 关联：brainline 三件套（2026-11-21-brainline-trio.md）、设计稿 `docs/CORE-CENTRIC-ARCHITECTURE.md` §4.2、骨架 `docs/BRAINLINE-SKELETON.md` §2.4
- 状态：待发布（零接线、默认关）

## 1. 现象 / 需求

用户 m01730 拍板：B站这类长内容要「压缩为短内容，让她几句话内概括，可以接入前面的变量，让她心里改变这句话」；m01709 又定「长内容会被压缩为 50 句话」。
但机械截断（首 2 + 高光 + 末 2 + 等距补满）只保住信息、不产生「她自己的理解」——脑线里 `gist` 字段一直是空的，design 里那「一句话」从没落地。

## 2. 根因 / 为什么这么做

- 三件套里的 `brainline.setGists(map)` 只负责「把概括写回去」，缺的是「概括怎么生成」。
- 用户要的是**生成式**概括：接入情绪 label/V/A/I、好感档位、当时情境、此刻心气、近邻事件，让她用第一人称说出「心里那句话」——不是摘句拼接。
- 参照仓库已有的异步模式：`src/memory-card.js:4117 collectEmotionJudgeQueue`（纯函数挑队列）+ `:4133 refineEmotionWeights`（后台补判、模型不可达静默跳过）+ `:1379 judgeEmotionWithLocalModel`（极简 node:http 零依赖）。**复用同一套配置源** `memoryCard.emotionWeight.{endpoint,model,timeoutMs}`，不新造配置、不 import memory-card.js（避开 `?rev=20261117-inboxids` 双实例坑）。

## 3. 修法 / 链路机制

新增 `src/gist.js`（[localpatch:brainline]，~220 行，零接线默认关）：

```
入站事件（gist 空）
  → collectGistQueue(events, cfg)        纯函数：筛 gist 空 + text≥minChars + 无 textDropped
                                         按 attn.p→ts 降序、slice(batch)
  → buildGistPrompt(item, ctx)           注入：情绪 label/V/A/I + who+好感档位 + 场合
                                         + 此刻心气 mood.label + 近邻事件前 3 条
  → callModel(prompt)                    依赖注入（默认 createHttpModelCaller 走本地模型）
  → parseGist(raw, cfg)                  去围栏/前缀 + sanitizeText 隐私闸
                                         + 句数 ∈ [2,5] + 截 300 字；不合规返回 null
  → refineGists → {gists:{id:text}, refined, failed}
  → brainline.setGists(gists)            原地回写 gist 字段，不动 ts/e/p/attn，不滚动 .1
```

关键设计决定：
- **入库先落原文、后台补概括**：入站零阻塞，模型不可用则 gist 留空，绝不拖慢事件流（与 `refineEmotionWeights` 同构）。
- **双道隐私闸**：提示词侧输入已脱敏的 text，产出侧 `parseGist` 再过一次 `sanitizeText(dropUnsafeLines:true)`，severe 命中整条拒收。
- **好感档位可解释**：relation 0~4 → `['刚认识','有点眼熟','算熟','亲近','自己人']`，null 不猜档位。
- **单条失败不打断整批**：一条抛错/空输出只算该条 failed，其余照常产出。
- **原地回写而不滚动历史**：`writeAll(next)` 专门给 gist 补写用，只有 `rewrite`（逐出/超 8MB）才归档 `.1`。

## 4. 沙盒验证

- 新测试 `scripts/test-gist.mjs`（43 断言，全假 callModel 离线）：
  - 常量/默认关；
  - collectGistQueue 筛选 + attn.p→ts 排序 + batch 截断 + 纯函数不动入参；
  - buildGistPrompt 注入情绪/好感档位/情境/心气/近邻（前 3）；
  - parseGist 去围栏/去前缀/句数校验/5 句截断/空拒/PII severe 不落原文；
  - refineGists 全链路 + 单条失败不打断 + 关/无 callModel 边界；
  - setGists 端到端：回写→落盘→不动 ts/e/p/attn→不滚动 .1→跨实例重载→相同 gist 不重复写→快照冻结。
- 全套 core 测试全绿：core-contract / core-service-wiring / core-shadow / core-rev-sync / perceive(27) / brainline(53) / forever(28) / gist(43)。
- `npm run test:audit` = **156/180**，24 项失败全部是基线清单子集（flaky 的 test-cua 这次恰好过了），零新增回归。三个新测试不在 audit 固定清单内，单独 `npm run` 可跑。

## 5. 踩坑（都是测试断言写错、实现无误）

1. 排序断言把 ts 降序写反——`f.ts=300` 应排在 `d.ts=100` 前。
2. `who` 被归一成空串（undefined→''）而非 undefined。
3. 近邻给了 3 条却断言「第三条不在」——`slice(0,3)` 全取，改成给 4 条断言第 4 条不在。
4. `p` 是 perceive 因子对象，严格相等比较引用必 false，改 `JSON.stringify` 比较（顺带加快照 frozen 断言）。

## 6. 爆炸半径 / 残余

- 爆炸半径：**零**。`gist.enabled` 默认关、零接线（没有宿主后台循环调它）、不 import memory-card.js，不改任何现有运行时行为。
- 残余：
  - gist 生成还没接进宿主后台循环，`gist` 字段在真实脑线里仍为空——本案例只是「备好的能力」，要真跑起来需另做一次接线（与 §27 三机制一起）。
  - `createHttpModelCaller` 是默认实现，真实环境需确认 `127.0.0.1:18901` 模型端点可达；不可达时静默跳过（gist 留空），不报错。

## 7. 回滚

- 纯新增 `src/gist.js` + `scripts/test-gist.mjs`，`src/brainline.js` 只多两个方法、`package.json` 多一条 script。回滚 = 删这三个文件 + 撤 brainline 的 `writeAll`/`setGists` + 撤 script，无数据迁移、无状态残留。

## 8. 发布交接块（可直接转发）

> **改动**：新增 gist 异步概括模块（src/gist.js），让脑线长内容在后台用「她自己的话」生成 2~5 句概括，接入当时的情绪、好感、情境、心气与近邻事件；brainline 加 `setGists` 原地回写。
> **为什么**：用户要「长内容压成短内容、让她几句话内概括、接入前面的变量让她心里改变这句话」，机械截断做不到「她的理解」。
> **爆炸半径**：零 —— 默认关、零接线、不改现有行为。gist 在真实环境仍为空，接线留到 §27 三机制一起做。
> **生效与重启**：无需重启；要真启用需改 `gist.enabled` 并接宿主后台循环（本案例未做）。
> **验证**：gist 43 断言 + 全套 core 测试全绿；audit 156/180 零新增回归。
> **回滚**：删两个新文件 + 撤 brainline 两方法 + 撤一条 script。
