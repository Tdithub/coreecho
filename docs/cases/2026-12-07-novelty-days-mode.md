# 新颖度口径改成「按天计数」，三处同源实现收成一个（2026-12-07）

## 1. 现象

- 问「新颖性有被引入了吗」时，链路上有三处**同名不同物**的"新颖度"，各自独立：
  - `arousalOf()`（`core/predict-affect.js:120`）里的 `A = A0 + A1·novelty + A2·surprise`：桥接从不传 `novelty`，线上 2727 条 `eArousal` 中位 **0.0139**、p90 0.1575（≈常量）。
  - `satiationScale`（落卡字段）：98.1% 恰好 **0.4 地板**，整卡只有 3 个唯一值。
  - `retrievalScore()`（`core/memory-card.js:1707`）：生产路径 **0 调用**，只有测试和审计脚本在用。
- 回填 2727 条后 `avg 0.408 / min 0.400 / max 1.000`：**等于没有区分力**。
- 唯一真正被消费的地方是 `core/predict-affect.js:241-246` 的排序（`livedWeight × satiationScale × rel`），但要它生效得 `core.enabled === true` 且 `shadow === false`；线上 `core.enabled` 是 `undefined`，一直在影子模式。

## 2. 根因（为什么 eta 调不动）

`eLabel` 只有 6 类，其中 **中性占 2164/2727 = 79.4%**；同标签历史条数分位：

| 分位 | nSame |
| --- | --- |
| p10 | 11 |
| p25 | 40 |
| p50 | 97 |
| p75 | 135 |
| p90 | 159 |
| p99 | 198 |

`nSame ≥ 2` 占 **98.1%** → 只要还用「条数」，`e^{-nSame·eta}` 在任何合理 eta 下都进地板。要让条数口径有区分度，`eta` 得压到 0.005（异常值，且会把老记录全打成 0.4）。

**真正的信号是「这种情绪最近出现过几天」，不是「出现过几条」**：一天来 30 条「中性」和一天来 3 条「中性」，对"新鲜感"是一回事。

## 3. 修法

### 3.1 口径：`count` → `days`（新增，默认仍 `count`）

- `core/weight-effects.js`：`DEFAULT_SATIATION` 增 `mode: 'count'` + `sameWindowDays: 14`；`normalizeSatiation()` 认 `mode`（非 `'days'` 一律回落 `'count'`）与 `sameWindowDays`（夹在 1..90）。
- 新增 `distinctLabelDays(records, { label, at, windowDays, excludeId })`：按**本地自然日**去重计数；`at` 之前的窗口内、同 `eLabel`、排除自己。
- `core/memory-card.js` 的 `addMemoryRecord`：`mode === 'days'` 时 `nSame = distinctLabelDays(card.records, { label: record.eLabel, at: now, windowDays: sat.sameWindowDays, excludeId: record.id })`，否则保留旧条数口径。
- `scripts/backfill-satiation.mjs`：同步支持 `mode`/`sameWindowDays`，并新增 `--reset`（口径切换时全量重算，否则已有值会被跳过）。

### 3.2 三处实现收成一个

| 位置 | 原来 | 现在 |
| --- | --- | --- |
| `core/weight-effects.js` | 只有 `satiationFactor` / `SATIATION_FLOOR` | **新增 `satiationShareOf` / `applySatiationScale` / `retrievalScore`（唯一实现）** |
| `core/memory-card.js` | 自己定义 `applySatiationScale` / `retrievalScore` | 删掉定义，改为 `export { applySatiationScale, retrievalScore } from './weight-effects.js'` |
| `core/predict-affect.js` | 排序里手写 `livedWeight * Number(satiationScale) * rel` | 改用 `satiationShareOf`（并**保留 confidence/owner 系数**） |

### 3.3 参数：30 天窗口 + eta 0.05

在真实卡上跑 7 组组合（`state\agents\_backup_20261207\sim-satiation-params.cjs`，只读）：

| 组合 | avg | 地板占比 | 唯一值 | p50 |
| --- | --- | --- | --- | --- |
| 14 天 / 0.10 | 0.440 | 72.2% | 11 | 0.400 |
| 14 天 / 0.05 | 0.568 | 0% | 16 | 0.522 |
| 14 天 / 0.03 | 0.709 | 0% | 16 | — |
| 7 天 / 0.10 | 0.491 | 0% | 9 | 0.449 |
| 7 天 / 0.05 | 0.699 | 0% | 9 | — |
| **30 天 / 0.05** | **0.541** | **25.4%** | **20** | **0.497** |
| 30 天 / 0.03 | 0.662 | 0.7% | 32 | — |

选 30 天 / 0.05：保留 25% 地板给「几乎天天都是这种情绪」那批（本来就该被压低），同时给出 20 个梯度值。

## 4. 链路（谁读、谁写、下游到哪）

```
入卡：addMemoryRecord → satiationScale(mode) → 落盘 memory-card.json（只写这一字段，绝不乘进 weight）
排序：core-terminal.js → predict-affect.js(subtractFrom) → livedWeight × satiationShareOf × rel → 提示词顺序
离线：scripts/backfill-satiation.mjs --reset --apply → 同一个 satiationFactor / distinctLabelDays
```

- 上游：`core/memory-card.js` 的入卡路径（桥接 / 桌宠 / 维护都经过）。
- 下游：`core/predict-affect.js:241-246` 的排序（目前仍被 `core.enabled`/`shadow` 挡在影子模式外）；`core/memory-card.js:1894/1966` 的选卡排序（本次没猜，留作待办）。
- 其它读者：`scripts/test-memory-card.mjs`、`state\agents\_backup_2026072...`（审计脚本）只读。

## 5. 验证

```powershell
node --check core\weight-effects.js; node --check core\memory-card.js; node --check core\predict-affect.js
node scripts\test-weight-effects.mjs          # 13/13（新增 3 条：按天计数、归一、收口语义）
node scripts\test-backfill-satiation.mjs      # 12/12（新增 2 条：days 口径、--reset）
node scripts\backfill-satiation.mjs --reset --apply
# → 2727 条，avg 0.541 / min 0.400 / max 1.000，备份 memory-card-char-mw5te5m9-2026-12-07T01-38-41.json
npm run test:audit                            # 295/308 通过，13 跳过，0 失败
```

## 6. 取舍（为什么不是别的两条路）

- **A 只调 eta**：条数口径 p50=97，`eta` 要 ≤0.005 才有梯度；且会把 79% 的中性记录一起按到地板 —— 等于换个数字继续失真。放弃。
- **B 换情绪模型 / 加更多标签**：治的是「6 类太粗」，但要改 `ruleEmotion` 的词表与全部历史标签，爆炸半径大且不可回滚。暂缓。
- **C（本次）按天计数 + 收口实现**：只改计数口径，字段与契约不变；老记录用 `--reset` 一次性重算；回滚只需把 `mode` 改回 `count`（`satiationScale` 字段仍在，不会被当坏值）。

## 7. 残余与待办

1. **点火还没做**：`core.enabled` 仍是 `undefined`，排序用的 `satiationShareOf` 只在影子模式里算。要让"新颖度影响提示词顺序"真正发生，得单独拍板开 `core.enabled`。
2. `core/memory-card.js:1894/1966` 两处选卡排序是否也该用 `retrievalScore` 未核（本次只改了 predict-affect 那一处真消费点）。
3. 全新记录（无同标签历史）`nSame = 0` → 因子 1，这条永远最高分；这是设计（"新东西优先"），但如果她连续记同一类事件，第一天会全是 1。

## 8. 复核：另两处排序**不该**用检索分（2026-12-07 追加）

上一版把 `core/memory-card.js` 的 `:1894`/`:1966` 记为「待核」。核完了，结论是**不改**——两处都不是契约里的"检索排序"：

| 位置 | 实际是什么 | 该不该乘新颖度 |
| --- | --- | --- |
| `recallFullMemory()` `:2626` | 控制台/未来 MCP 工具的**关键词召回**（`scanFullRecords` 逐条扫全量卡，按匹配分排序，平手看时间） | 不该。人是来搜东西的，搜什么给什么 |
| `shrinkToTarget()` `:4407` | **容量淘汰**：按 `importance` 升序挑牺牲品（pinned / initial / ownerImportant 豁免） | 不该。淘汰看的是"这条重不重要"，不是"新不新鲜"；混进来会把老的高价值记忆先删掉 |

真正该用检索分的地方只有一处，而且已经接好了：`core/predict-affect.js:241-246` 的划词排序（`livedWeight × satiationShareOf × rel`）。

**顺手量了「如果强行把记忆卡分区排序也换成检索分」的代价**（`state\agents\_backup_20261207\check-section-order-impact.cjs`，只读真卡 2727 条）：

```
Top10: 按重要度 vs 按检索分 —— 留在榜上 4/10，换入 6 条
Top20: 留在榜上 7/20，换入 13 条
Top50: 留在榜上 30/50，换入 20 条
被挤下：主人给我起的备注名是「小回音」｜importance 95.00 × 新颖度 0.64 = 60.57
被挤下：主人给我们的万能中枢定了名字 coreecho｜importance 95.00 × 新颖度 0.55 = 52.14
挤上来：你还记得我是谁不｜importance 81.00 × 新颖度 1.00 = 81.00
```

**身份记忆被"新鲜但次要"的挤掉**——这正是拆分存在的理由（`weight` 只算重要度，新颖度只做检索打折）。所以分区排序保持 `byImportance`，不做改动。

> 这条也顺手解释了 `#` 号设计里那句「否则 tier/遗忘被新颖度拖垮」：一旦把折扣乘进 `weight`（或乘进任何"谁更重要"的排序），重要度与新鲜度就混成一个数，95 分和 81 分的差别可以被一次"今天没怎么出现这种情绪"抹平。

## 9. 点火核查（2026-12-07 10:30）——结论：**早就在点火**，缺的是「可观测」

用户说「点火」，我先只读查了一遍，避免"点一次火"点成重复施工。

**实况**：`memoryCard.core = { enabled:true, affect:true, predict:{enabled:true,topK:3,minSimilarity:0.15}, venueGate:{enabled:true}, schema:{enabled:true}, liking:{enabled:true}, telemetry:true }`，**没有 shadow 字段** → `src/bridge/core-line.js:107-110` 的 `fire = cfg.enabled === true && !shadow` 成立，`:195-233` 落 `mode:'fire'` 影子后照常 `return corePromptBlock(...)`。

**三路证据**：

1. 代码：`src/bridge.js:13189 const coreLine = corePromptLine(...)` → `:13212` 进 `base` 拼接（`+ affectLine + coreLine + cognitionLine + digestPromptLine()`），`:13236` 元数据 `coreChars`。
2. 数据：`~/.dsh/coreecho/core-shadow.jsonl` 924 行里有 **47 行 `mode:'fire'`**（12-06T05:49Z → 12-07T02:00Z），决策 `观望 21 / 回避 15 / 趋近 11`。
3. 探针：harness 里带对象配置 + 一张有记录的卡 → `wake.includes('【心里的倾向】') === true`。

**顺手补的三道观测**（这才是「接测试」的实质）：

| 补丁 | 位置 | 作用 |
| --- | --- | --- |
| e2e 断言 | `scripts/test-core-wiring.mjs` | 原来只断言"不炸"，现在断言块**必须**出现在 prompt 里 + 带「不是必须照做」边界 |
| 节流日志 | `src/bridge.js:13212` 后 | `[core] 决策块 chars=N`，10 分钟一行，空块也记 |
| verify 条目 | `scripts/verify-switches.mjs` | `memoryCard.core.enabled`：影子里有 fire 行就算 PASS |

**探针踩到的坑**（记下防复发）：`queryCore` 传平铺布尔（`predict:true`）会被 `sub()` 当 `{enabled:true}` 处理，**丢掉 topK/minSimilarity** → 零证据 → 块里只有诚实措辞。要测"有没有真证据"，必须传对象配置。

**当前开关总览**：PASS 5 / WAIT 3 / NO-PROBE 0 / OFF 1 / FAIL 0。
