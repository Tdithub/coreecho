# 记忆权重模型 · 新颖度/重要度拆分 + 压测四件事修复

> 日期 2026-12-06 · 承接 [`2026-12-06-year-stress.md`](./2026-12-06-year-stress.md)（一年压力仿真）
> 状态：四件事已修三件 + 新颖度拆分 + 渲染缓存；剩 tier 阈值重定 + schema O(n²) 待办

## 0. 一句话结论

```text
weight 从「一个标量扛四个职责」改成「重要度单一职责」——
新颖度(satiation) 单独存、只影响检索排序，不再乘进 weight。
```

这是压测暴露的根因：真实语料里 satiationFactor 99.4% = 0.4 地板，把 weight 拖到 0.4，
tier `activeMinW=0.5` 顺手把 80% 记录踢出 active——「新」和「重」是两回事，却共用了同一个数。

## 1. 压测四件事（根因 + 修复）

| # | 问题 | 根因 | 修复 |
|---|---|---|---|
| 1 | satiationScale 存活 FAIL（0 条） | `satiationScale`/`retrievalBoost` 没进 `normalizeRecord` 白名单，load→save 往返被抹 | `ebed679` |
| 2 | 衰减 3%/天（半衰 23 天） | 白天 `refreshForgetting`(0.01) + 夜里 `sleepConsolidate`(0.01) 两写点叠加 | `876eede` |
| 3 | 遗忘不影响可见性 | `visibleFor` 只看隐私不看 `forgetState`，forgotten 仍进注入块 | `5e66848` |
| 4 | 维护成本 40s/5000 条 | `memoryCardStatus` 每轮全卡渲染 ×3 + forgetting 全扫 | 第一段 `2e3164b` |

## 2. 核心设计决策：新颖度 从 重要度 拆开（`27eeed5`）

### 2.1 拆分前（问题）

```text
weight = computeWeight0 × satiationScale + peakEnd + retrievalBoost
                          ↑ 新颖度乘进了重要度
```

- `satiation`（饱和）= **新颖度**：同标签第 2 条见怪不怪，是「检索偏好」，不是「这事不重要了」。
- `peakEnd`（峰终）/ `retrievalBoost`（间隔重复回冲）= **重要度**：情绪峰值、被想起过 → 记忆确实更牢。
- 之前把「新颖度」乘进了「重要度」，导致 tier / 遗忘 / 注入全被新颖度拖垮。

### 2.2 拆分后（设计契约）

```text
weight（重要度） = computeWeight0(I/A/R) + peakEnd + retrievalBoost
   → 驱动 tier 分层、遗忘曲线、注入块顺序（「这件事多重」）

satiationScale（新颖度） ∈ [0.4, 1]，单独存字段
   → 只在「检索排序」时乘（「同标签重复内容别老被想起」）

retrievalScore(record) = weight × satiationScale
   → 仅供检索排序（predict-affect 召回），不进卡、不改 weight
```

**关键口径**：检索排序用 `retrievalScore`（打折），但情绪聚合仍用 `livedWeight = weight × confidence`
（不打折）——新颖度只影响「取哪些」，不影响「取到后贡献多大」。

### 2.3 落到代码

```text
core/memory-card.js
  · addMemoryRecord + 3 个重算点（refreshAffectWeights / refreshEmotionFade / refineEmotionWeights）
    一律 weight = computeWeight0 + peakEnd + retrievalBoost（去掉 ×satiationScale）
  · 新增 retrievalScore(record)

core/predict-affect.js
  · 召回排序 sort 叠加 satiationScale；聚合仍用 livedWeight
```

## 3. 待办（PC 端回测要点）

```text
① tier activeMinW 重定 —— 依赖拆分后重跑曲线
   · 拆分前（PC 端复测）：tier active 5.2%，建议 activeMinW 0.5→0.4
   · 拆分后 weight 不再被 satiation 拖，active 比例会再变，最终值要重跑一次再定

② 半衰口径 —— 2026-12-07 拍板定稿：接受实测 58 天。
   sleepEmoDecay 每夜剥离情绪 → I 变小 → λ 变大 → 间接加速衰减，这是设计稿 §13.1 的
   有意咬合（情绪淡了记忆散得快），不调 λ0 去凑纸面 69。全仓口径统一写 58。

③ buildSchemas 图式聚类 O(n²) —— 5000 条时的真大头（817 条就要 1.3s，二次方放大）
   · 建议增量 / 降频 / 分桶，先 profile 确认

④ refreshForgetting 全扫 —— 每记录 stepForgetting，可增量（只跑到期的）
```

## 4. 回滚 / 验证

```text
回滚：逐 commit revert 即可（每处都是独立小改，互不依赖）：
  ebed679（白名单）· 876eede（睡眠停衰减）· 5e66848（可见性 shadow，默认 off 零行为）·
  27eeed5（新颖度拆分）· 2e3164b（渲染缓存）

验证：npm run test:audit → 280/306 passed（5 条 FAILED 为既有环境失败：CRLF / 缺 config.json / 网络健康）
```

## 5. 设计原则沉淀（供后续参照）

```text
记忆系统真正要补的不是更多机制，而是把三个正交维度在代码里显式分层：

  强度   forgetState（active/fading/forgotten/unconscious）—— 记不记得住
  可见性 visibleFor（隐私/平台/隔离/敏感）—— 谁能看到
  容量   淘汰 / maxRecords —— 卡里放不放得下

之前三条线缠在一个 weight + 一套过滤里，改一处就塌另一处（本次四件事全是这个病的症状）。
```
