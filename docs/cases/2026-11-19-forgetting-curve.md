# 遗忘曲线：W 连续值驱动 + 淡化池状态机（大纲 §4.5 / §6）

- 日期：2026-11-19
- 分支：`feat/emotion-memory`（沙盒工作树 `C:\Users\Muxi\coreecho-emotion-memory`）
- 状态：已实现、已测、**默认关**（`memoryCard.forgetting.enabled = false`），未部署线上

## 现象

用户提「遗忘曲线可能有点问题」，要求先按设计文档给一份模型再决定要不要改。

查证后发现真正的问题比「参数不对」更根本：**CoreEcho 里 `record.weight` 从来不按时间衰减。**

- `applyDailyDecay()`（`src/memory-card.js`）只处理 clarity 档位与 suppression，而且它本身被
  `legacyDecay === true` 门控——线上这个开关是 false，等于不跑。
- `src/segment-curve.js` 只写 clarity（`record.clarity = next`），一行都不碰 weight。
- `refreshAffectWeights()` 是**重算**：`record.weight = computeWeight0({I, A, R, L})`，
  按当前情绪重新算一遍，不是衰减。
- 其余写 weight 的地方全是**往上加**：情绪饱和、检索回冲、间隔效应、峰终。

所以 W 只增不减。设计文档里「W 是遗忘的主变量」这一层，在 CoreEcho 里是缺的：
遗忘完全由 clarity 五档承担，而 clarity 看的是「维持率」，跟情绪强度没有直接关系。

## 根因

两套模型被混在了一起：

| | 设计文档（v4） | CoreEcho 现状 |
| --- | --- | --- |
| 遗忘主变量 | `W` 连续值 0~10 | `clarity` 五档（vivid/clear/fuzzy/trace/forgotten） |
| 衰减速率 | `λ = λ0·e^(−ρ·I)·g(label)`，绑情绪强度与标签 | segment-curve 的 `rate`（维持率插值 × 按人系数 × 剥离层） |
| 情绪的作用 | 直接进 λ：越有情绪越难忘；情绪先淡（§13.1）→ 保护随之失效 → 加速遗忘 | 进 clarity 的 `retention` 分数（importance 里含情绪加权），非动态 |
| 淡化池 | `θ1`/`θ2` + 连续 `M_FADE` 步的显式状态机 | clarity 的 fuzzy/trace 两档 + `decaySteps` |

结论：不是「曲线参数不对」，是**W 这条线根本没接上遗忘**。

## 完整逻辑（照文档实现）

新模块 `src/forgetting-curve.js`（纯函数、零 IO）：

1. **被动衰减**
   - `λ = λ0 · e^(−ρ·I) · g(label)`，`λ0=0.005 ρ=2.0`（**默认 0.005，非文档原值 0.02**，见「决策」）
   - `exp` 形态：`W ← W·(1−λ)`，多步用复合幂（数值等价、不做逐日循环）
   - `power` 形态：`W ← W·((τ+age)/(τ+age+1))^d`，`τ=1.0 d=0.2`（越老掉得越慢的长尾）
   - `g(label)` 映射（文档是七细标签，CoreEcho 只有六粗档，如实映射）：
     `正面 1.0 / 中性 1.0 / 混合 1.0 / 约定 1.1 / 负面 0.8 / 冲突 0.6`
     —— 冲突最顽固，与大纲里 `fear 0.6` 一致
2. **淡化池状态机**：`活跃(W≥θ1=0.1) → 淡化池 → 遗忘(连续 mFade=7 步 W<θ2=0.05)`
3. **检索回冲**：`W ← W + r·(1−W/W_MAX)`，`r=0.2`
4. **主动抑制**：`μ·Avo·(1−C)`，`μ=0.6`，只进检索 logit、**不进 W、不触发删除**
5. **干扰**：倒摄 `W·max(0,1−δ·sim)`、前摄 `δ·Σ sim·act`，`δ=0.3`

## 修法（和现有体系的分工）

刻意**不让这个模块接管 clarity**，只接管 weight：

- `clarity`（记得多清楚）仍归 `src/segment-curve.js`；
- `weight` + `fadeStreak` + `forgetState`（这件事对她还多重）归新模块。

两个头写同一个字段迟早打架，这条分工写进了模块头注释里。

接线（`src/memory-card.js`，均带 `[localpatch:forgetting-curve]`）：

1. import `DEFAULT_FORGETTING_CONFIG / normalizeForgettingConfig / stepForgetting`
2. `DEFAULT_MEMORY_CARD_CONFIG.forgetting`
3. `normalizeMemoryCardConfig` 白名单（**漏加会被整段吞掉**）
4. `normalizeRecord` 白名单加 `fadeStreak` / `forgetState`（**漏加会被存盘往返抹掉**）
5. `createEmptyCard` 加 `lastForgetDate`；`makeRecord` 加两个默认字段
6. 新增 `refreshForgetting(card, config, now)`：每天一次（`lastForgetDate` 判日，**不补跑**——
   exp 是乘性的，停机三天补三步会把记录打穿）、`pinned` 与已 `forgotten` 的跳过
7. `maintainMemoryCard` 里放在**情绪衰减之后**：情绪淡了 → λ 里的 I 变小 → 衰减加快（§13.1 的咬合）

## 验证

- 单测 `scripts/test-forgetting-curve.mjs`（18 例）：默认关 / 参数钳制 / λ 公式 / exp 复合等价 /
  power 长尾 / mode 分派 / 回冲不越上限 / 抑制不进 W / 两种干扰 / 状态机三种走向 / 单步推进。
- `scripts/test-memory-card.mjs` 新增 4 例（总 36 tests / 34 pass）：白名单可读、关着一条不动、
  开着时 pinned 不动 + 同一天幂等、连续跌破 θ2 判遗忘且 **clarity 不被改写**。
- `npm run test:audit` **165/173**，8 个失败与改动前完全一致（token-economy / memory-card×2 /
  memory-sharing / stickers / voice-route / core-rev-sync / release-manifest / session-rollover），
  **零新增**。
- 真数据只读试算 `scripts/dryrun-forgetting.mjs`（803 条，`[5]` 节给 λ0 对照）：

| λ0 | 半衰 | 365 天后 W 保留 | 判到遗忘 |
| --- | --- | --- | --- |
| 0.02（文档默认） | ≈34 天 | 3.3% | **756/764** |
| 0.01 | ≈69 天 | 5.4% | 491/764 |
| 0.005 | ≈138 天 | 21.6% | 0/764 |
| 0.002 | ≈346 天 | 53.8% | 0/764 |

30 天试算（λ0=0.005，当前默认）：W 合计 1049 → 922（保留 87.9%），0 条进淡化池，0 条遗忘；
区间 [1.051, 1.897]。

## 决策（2026-11-19，用户拍板）

用户 m02196/m02279 定：**真要开的时候先用 `λ0=0.005`**。
因此 `DEFAULT_FORGETTING_CONFIG.lambda0` 从文档原值 0.02 改为 **0.005**，并在代码里留了偏离注释
（0.02 一年会抹掉 756/764 条，0.005 一年一条不删、只在检索排序上淡出）。想回到文档原值，
配置里写 `memoryCard.forgetting.lambda0: 0.02` 即可（范围 0~0.2）。

## 遗留 / 没验证到的

1. **λ0 已定为 0.005**（见上方「决策」）：半衰 138 天、365 天后一条不删（保留 21.6%），
   旧事只在检索排序上自然变淡。观察一段时间再决定要不要往文档原值 0.02 靠。
   对应单测 `test-forgetting-curve.mjs` 已把 λ 公式断言同步为 0.005。
2. **主动抑制与干扰只出了纯函数，没接线**：检索 logit 的抑制项目前仍用既有的
   `retrieval.suppressMu`，与本模块的 `suppressionTerm` 是两套，接线要一并重构检索层，本轮不动。
3. **两套遗忘并存的观感未经真机验证**：clarity 说「模糊了」、W 说「还重」的组合会同时出现在
   注入块与检索排序里，实际读起来顺不顺，得等线上开盯一段时间。**这是「不对再回滚」的判据点。**
4. `pinned` 与 `clarity==='forgotten'` 的记录被跳过，所以 W 衰减的覆盖面比 803 条小
   （试算里是 764 条）。
5. 没做的：把 `forgetState` 反哺给注入文案（例如淡化池里的记忆说话更不确定）——留给 voice 层。
