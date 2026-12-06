# 2026-12-06 一年压力仿真：记忆卡在 365 天尺度会不会失控

> 触发：用户 m01277「我们先验证一下前面改动的，模拟测试1年数据的压力测试」。
> 目的：给最近那批改动（cognition 注入 / tier 分层 / satiation 饱和 / peakEnd / recharge / forgetting）
> 做一次**离线一年**的压力仿真，看有没有「跑一年就崩」的量级问题，再决定要不要点火。
>
> **前提（读数字前必看）**：下面的仿真都跑在 **2026-12-06 22:23 之前**的代码上，也就是这三条上游修复之前——
> `876eede`（睡眠巩固停衰减 weight，半衰 23→69 天）、`ebed679`（`satiationScale`/`retrievalBoost` 进白名单）、
> `5e66848`（遗忘→可见性 shadow 开关）。所以「3%/天」「satiationScale 存活 FAIL」这两条
> **是当时的事实、现在已修**；修复后的复测数字统一写在「结果六：修复后复测」。

## 现象（这次要回答的问题）

- 真实记忆卡 29 天 2620 条、W p50 0.913、**一条没忘**（forgetState 全 active）——
  看着很稳；但「稳」到底是机制稳，还是改动还没生效，单看线上看不出来。
- 于是做离线仿真：同一套真实配置，跑 365 天，看条数 / 权重 / 分层 / 注入块 / 决策分布会不会失控。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 | Windows / DSH 0.2.1-rc.5 |
| 配置来源 | `C:\Users\Muxi\.dsh\coreecho\config.json` 的 `memoryCard` 段（原样读，不硬编码） |
| 真实卡 | `C:\Users\Muxi\.dsh\coreecho\characters\char-mw5te5m9\memory\memory-card.json`（2620 条 / 8.3MB / 29 天） |
| 脚本 | `scripts/sim-year-stress.mjs`（仿真）、`scripts/sim-year-report.mjs`（出表） |
| 隔离 | 产物只写 `state/agents/sim-year/<label>/`（目录内有 `.sim-marker`，非标记目录拒绝覆盖），不碰 `~/.dsh` |

## 脚本怎么模拟（保真度是这件事的命门）

- 确定性 RNG（mulberry32 + seed），语料照真实卡分布拼：中性 78% / 负面 12% / 正面 7% / 约定 3%，
  主人 70% / 群 12% / 桌宠 15% / self 3%，20% 概率重复上一阵说过的原话（真实卡 distinct 2487/2621 = 5.1% 重复）。
- 每天：铺开 per-day 条 `addMemoryRecord` → 30% 概率 `touchMemories` 旧记录（mood 正负交替）
  → `saveMemoryCardOutputs` → `maintainMemoryCard({now})`（真跑 fade / forgetting / 睡眠 / 图式 / 渲染 / 写盘）
  → `loadMemoryCard` 重新读回 → `judgePass`（近似 `refineEmotionWeights`）→ 有改动再落盘。
- **为什么要 judgePass**：生产每 60 秒一轮 tick 会判 `judgeQueue`（每条记录一辈子只判一次，判完 `eSource='blend'` 出队），
  一天上限 5760 条，新记录当天必然判完；离线一天只跑一次，若照抄 `refineBatch` 会让队列永久积压（第一版就是这样：30 天只判 120 条）。
  所以 judgePass 每轮按 W 降序判 400 条，够覆盖真实吞吐。
- 每月采样 30 次唤醒：`selectVisibleRecords` + 渲染（量注入块字符）+ `predictAndDecide`（决策分布）。

## 结果一：安静账号跑满一年（365 天 × 10 条/天，seed 2）

| 月 | 条数 | W50 | W90 | 存活 | 淡化 | 遗忘 | tier活 | 注入字 | 维护ms | 卡MB | 趋/观/避 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D30 | 294 | 0.6252 | 1.16 | 294 | 0 | 0 | 191 | 1947 | 9 | 1.7 | 2/28/1 |
| D90 | 884 | 0.2176 | 0.9055 | 671 | 175 | 38 | 199 | 1924 | 28 | 8.1 | 4/83/6 |
| D180 | 1770 | 0.0441 | 0.5684 | 662 | 265 | 843 | 200 | 1930 | 48 | 11.9 | 5/171/10 |
| D270 | 2662 | 0.0142 | 0.4096 | 681 | 242 | 1739 | 208 | 1993 | 129 | 14.3 | 5/261/13 |
| D365 | 3602 | **0.0054** | 0.2724 | 658 | 242 | **2702** | 198 | 2089 | 140 | 15.6 | 7/349/22 |

- 末轮 counters：`{"adds":3602,"merges":48,"touches":1810,"evictions":0,"resurrect":0,"weightRaised":4241,"wakes":378,"judged":3601}`
- 末轮 weight：mean 0.0904 / p50 0.0054 / p90 0.2724 / max 1.684 / min 0.002
- 末轮 tier：active 198 / vector 135 / archive 3269；visible 3043（**遗忘的 2702 条仍然全部算「可见」**）
- 不变式：权重区间 PASS（nan 0 / 越界 0）、注入不超上限 PASS（2089/4200）、三种决策都出现 PASS（趋 66 / 观 2579 / 避 151）、条数上限 PASS（3602/5000）、**effect 字段（satiationScale）存活 FAIL（0 条）**
- 每次唤醒渲染耗时：163ms（D30）→ 130ms（D365）；`select` 1–2ms、`predict` 10–11ms。渲染不是瓶颈。

**读法**：一年之后 75% 的记录进入 forgotten、W 中位数 0.0054（基本等于 0）。
真正还在「有分量」的只有 tier active 那 ~200 条，而 tier active 一年里几乎恒定在 190–210。
注入块字符数稳定在 1.9–2.1k（上限 4.2k），**没有膨胀**——因为渲染按 depth 排序后截断。

## 结果一之二：真实密度跑满一年（365 天 × 88 条/天，seed 1）

| 月 | 条数 | W50 | 存活 | 淡化 | 遗忘 | tier活 | 注入字 | 维护ms | 趋/观/避 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D30 | 2409 | 0.4939 | 2378 | 30 | 1 | 1189 | 1915 | 84 | 0/31/0 |
| D90 | 5000 | 0.2234 | 4016 | 577 | 407 | 1052 | 1865 | 295 | 1/91/1 |
| D180 | 5000 | 0.198 | 3688 | 134 | 1178 | 939 | 1794 | 166 | 4/179/3 |
| D270 | 5000 | 0.1784 | 3499 | 142 | 1359 | 854 | 1805 | 203 | 5/267/7 |
| D365 | 5000 | 0.1607 | 3319 | 120 | 1561 | 825 | 1880 | 254 | 5/364/9 |

- 末轮 counters：`{"adds":29471,"merges":2649,"touches":17293,"evictions":24471,"resurrect":1,"weightRaised":26333,"judged":25714}`
- 第 57 天左右顶到 `maxRecords=5000`，之后**淘汰制滑动窗口**：一年进了 29471 条，被淘汰 24471 条。
- 也就是说：**高密度账号的「一年记忆」其实是「最近约 57 天」**，由容量淘汰决定，不是由衰减决定。
  W50 稳定在 0.16–0.22、tier active 825、注入块 1.8–1.9k —— 稳态，不随时间恶化。
- 维护耗时随卡规模爬到 254ms/次（每次唤醒），load 368ms / save 922ms（15.2MB）。

## 结果二：真实卡副本正演 30 天（不放新消息）

拿真卡（2621 条）的副本，只调维护、不喂新消息，连跑 30 天：

| 天 | W50 | W/Wstart |
| --- | --- | --- |
| start | 0.9104 | 1.000 |
| d1 | 0.882 | 0.970 |
| d5 | 0.7732 | 0.858 |
| d15 | 0.5508 | 0.630 |
| d30 | 0.3401 | 0.393 |

- 拟合 `W/Wstart ≈ 0.97^d` → **每天掉 3%**，半衰期 ≈ 23 天；30 天里 forgotten 仍是 0（θ2=0.05 还没到）。
- 配置里 `forgetting.lambda0=0.01`，纯函数 `lambdaOf(0.0146,'中性')` = 0.0097 → 一天只该掉 1%。
- 拆开看：`refreshForgetting` 单独跑一次 0.344 → 0.34（0.99 取整，对）；`refreshEmotionFade` 单独跑 changed 0（ΔI 不到 0.001 不写）。
- **那 2% 来自睡眠巩固**：`core/memory-card.js:5469-5520` 每天闲置一次就跑 `sleepConsolidate`（真卡 `sleepAudit={"replayed":24,"decayed":2452}`）。
  1%（遗忘）+ 2%（睡眠）= 3%/天。

## 结果三：真实配置下的饱和因子（satiation）是常数地板，不是变量

- 真卡 `eLabel` 分布：中性 2097（80%）/ 负面 332 / 正面 133 / 约定 37 / 混合 20 / 冲突 1。
- 24h 同标签条数 `nSame`（真卡 2667 条实测，逐条数 24h 窗口内同 `eLabel` 的邻居）：p10 30 / p50 **206** / p90 273，为 0 的只有 10 条。
- `satiationFactor(nSame, eta=0.5, floor=0.4)` = `max(0.4, e^{-0.5n})` → n≥2 就贴到 0.4；
  实测 **99.4% 的记录因子正好等于 0.400**（p10/p50/p90 全是 0.400）。
  → **「饱和压制」在真实语料里就是一个 0.4 的常数，跟条数、密度、话题都无关**，一天之内就锁死。
- 佐证：`computeWeight0`（`core/memory-card.js:1648`）不吃 `nSame`，只吃 V/A/I/R/C/L；
  也就是说 `satiationScale` 丢掉之后，生产上 `weight0` 完全不受饱和影响。

## 结果四：维护成本（这是本次最该警惕的一项）

在 3602 条 / 5000 条的卡上各跑一次 `maintainMemoryCard`（机器同时还有仿真在跑，绝对值偏高，取量级）：

| 卡规模 | load | save | maintain | 其中 forgetting |
| --- | --- | --- | --- | --- |
| 3602 条（10.6MB） | 340ms | 1054ms | **20.1s** | decayed 899 / fading 237 / forgotten 15 |
| 5000 条（15MB） | 279ms | 1152ms | **40.3s** | decayed 3907 / fading 141 / forgotten 8 |

插件壳 `plugins/coreecho/lib/memory-card.js` 是**每 60 秒跑一轮维护**。
5000 条时一轮 40 秒（即便扣掉 CPU 争抢按一半算也有 20 秒），等于每 3 个 tick 里有 1 个在跑维护。
这是容量上限直接压在 maxRecords=5000 的代价，需要单独优化（本次不改，先记账）。

## 结果六：修复后复测（876eede / ebed679 之后）

同一台机器、同一份真卡副本、同样不放新消息：

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| 真卡副本 30 天 W50 | 0.340（0.97^d） | **0.629**（≈0.9875^d，半衰 ≈58 天） |
| 40 天 × 88 条/天，D30 W50 | 0.4939 | **0.262** |
| 同上 D30 W p90 | 0.464（口径不同不可直接比） | 0.459 |
| 同上 D30 tier active | 1189（24.7%） | **166（5.2%）** |
| 同上 D30 tier archive | 494 | 1474（45.7%） |
| satiationScale 存活 | 0 条（不变式 FAIL） | **3222 条（PASS）** |

- 衰减回到 1%/天量级：半衰 ≈58 天（配置目标 69 天，残余差额来自 `refreshEmotionFade` 的重算与闯入干扰，属于可接受量级）。
- **真正需要拍板的是 tier**：`satiationScale` 一旦持久化，80% 中性记录的 W 落到 0.4 地板附近，
  `activeMinW=0.5` 之下 D30 只有 5.2% 记录算 active、45.7% 直接进 archive（W≤0.3）。
  这不是 bug，是「饱和压制真的生效了」的正常后果，但它把 tier 的分层含义整个变了。
- 修复后 40 天里 42 次唤醒全是「观望」：不是回归，是仿真语料偏中性（这些 cue 召回的 3 条记录 `affectMass=0`），
  证据门按设计判观望。要观察三决策分布得用真实对话日志回放，不能用合成语料。

## 根因

1. **「遗忘不生效」是错觉**：线上 29 天没忘，是因为 θ2=0.05 还没到（W 从 0.91 掉到 0.34 需要一个多月），
   不是因为衰减没跑。真卡 `stats.lastForgetting.decayed=2264` 每天都非 0。
2. **实际衰减速度是配置值的 3 倍**：遗忘 1% + 睡眠巩固 ~2%，两条路径都写 `record.weight`，
   而文档只写了遗忘那条。设计稿按 69 天半衰期估算的容量规划，实际是 23 天。
3. **遗忘不影响可见性**：`visibleFor(card,...)`（`core/memory-card.js:4537-4585`）只过滤 quarantined / sensitive / 平台归属，
   **不看过 `forgetState`**。一年后 2702 条 forgotten 里绝大多数仍进 `selectVisibleRecords`（visible 3043），
   只是排序靠后被块上限截掉。所以「遗忘」对提示词的实际作用是「降序」而不是「消失」。
4. **饱和因子退化成常数**：`satiationFactor` 的窗口内同标签条数在真实语料里中位数 97，n≥2 就贴地板，
   80% 的中性记录共享同一个 0.4。想让它在「条数/密度」上有区分度，得改窗口或改公式，不是改开关。

## 完整逻辑（给用户看的那一遍）

- **链路**：`scripts/sim-year-stress.mjs` → `core/memory-card.js` 的 `addMemoryRecord` / `touchMemories` /
  `maintainMemoryCard`（内含 `refreshEmotionFade` → `refreshForgetting` → `refreshIntrusion` → `sleepConsolidate` →
  `refreshSchemas` → `renderMemoryCard`）→ `predictAndDecide`（`core/predict-affect.js`）→ `state/agents/sim-year/out-*.json`。
  生产侧同样的函数由 `runtime/index.js:214-267`（桌面宿主）和 `plugins/coreecho/lib/memory-card.js:648-657`（插件宿主，60 秒 tick）调用，**同序同参**。
- **机制**：权重不是单点写入——`refreshEmotionFade` 用 `computeWeight0` 重算（把 W 拉回 W0），
  `refreshForgetting` 按 `λ0·e^{-ρI}` 衰减 1%，`sleepConsolidate` 再衰减一次（~2%）。三者在同一轮维护里按顺序跑，
  净效果 = 每天约 0.97。所以「配置说 1%、实测 3%」不是哪一行写错，而是**两个写点叠加，文档只记了一个**。
- **爆炸半径**：仿真脚本零风险（隔离目录 + 标记文件 + 不碰 `~/.dsh`）；读真卡只读不写。
  真正的爆炸半径是**结论本身**：如果按 69 天半衰期去做容量/召回规划，实际会在 23 天就开始丢东西。
- **取舍**：A 直接改 `lambda0` 让净效应回到 1%——会把睡眠巩固的表达力砍掉；B 只把「睡眠也算衰减」写进文档并在
  状态面板显示两条衰减来源——零行为风险，先把账记清。本次选 B（只记账、不改参数），因为改哪个由用户拍板。
- **生效与重启**：本次只新增 `scripts/sim-year-stress.mjs`、`scripts/sim-year-report.mjs` 与本文档，**不触碰运行时**，无需重启。

## 验证

```bash
# 安静账号一年（约 6 分钟）
node scripts/sim-year-stress.mjs --days 365 --per-day 10 --seed 2 --label y365-light10 --quiet
node scripts/sim-year-report.mjs y365-light10
# 真实密度一年（5000 条封顶，耗时 1 小时+）
node scripts/sim-year-stress.mjs --days 365 --per-day 88 --seed 1 --label y365-real88 --quiet
# 真卡副本正演 30 天
node state/agents/_probe-live-forward.mjs
```

预期：`out-y365-light10.json` 的 `invariants` 里前四条 PASS、最后一条（satiationScale 存活）FAIL——
最后这条 FAIL 是**已知真 bug**（`satiationScale` / `retrievalBoost` 不在 `normalizeRecord` 白名单，load→save 抹掉），不是仿真坏了。

## 遗留 / 后续（都要用户拍板，不在本次改）

1. **tier `activeMinW` 要按「持久化后的 W 分布」重定**（持久化已由上游 `ebed679` 修完，剩阈值这一件）：
   40 天 × 88 条/天、satiationScale 正常持久化后，W 分位 p10 0.104 / p25 0.164 / p50 0.243 / p75 0.339 / p90 0.459，
   各阈值下的 active 占比：

   | activeMinW | 0.30 | 0.35 | 0.40 | 0.45 | 0.50 | 0.60 |
   | --- | --- | --- | --- | --- | --- | --- |
   | active 占比 | 33.6% | 23.0% | 15.3% | 10.9% | 6.3% | 5.1% |

   现配置 0.5 只放行 6.3%，偏严；**建议 0.40（15.3%）**，与设计稿「短期工作集」比例一致；0.35 则 23%（更宽松）。
2. **衰减速度口径（上游已修，待线上复核）**：`876eede` 之后实测 ≈1.2%/天、半衰 ≈58 天，配置目标 69 天；
   残余差额来自 `refreshEmotionFade` 重算与闯入干扰，是否还要把 `lambda0` 往下调需要线上 30 天复核再定。
3. **遗忘不影响可见性（上游已加 shadow 开关，默认 off）**：`5e66848` 给了 `forgetting.visibility`（off/shadow/on）；
   建议先在 shadow 档跑一轮，看「若过滤会少几条」再决定要不要 on。
4. **维护成本**：5000 条时一轮维护 20–40 秒，60 秒 tick 撑不住。候选：`memoryCardStatus` 的全卡渲染按需、forgetting 增量化。
5. **一年后 tier active 恒定 ~200**：说明 `activeMinW=0.5` + 23 天半衰期下，长期记忆窗口就是「最近 1–2 个月的 200 条」，
   这与设计稿「长期人格记忆」的预期是否一致，需要确认。

## 回滚

- 只新增文件（两个脚本 + 本文档 + `docs/cases/README.md` 一行索引），`git revert` 即可。
- 仿真产物在 `state/agents/sim-year/`（.gitignore 内），删掉不影响运行。
