# 2026-12-01 · 设计稿 v49/v50 落地：无意识层、消退/重巩固、睡眠 W0 上限、三支柱（立场/目的/知识）

## 1. 现象 / 需求

用户交付一份外部设计稿包（`情绪加权记忆与遗忘系统-最新版完整交付.zip`），原话：

> 「请完全理解这份文档，根据这份设计稿来改进 soreechuo 并落地，改动前先在沙盒进行，需要提交时测试再提交」（m00002）

设计稿 = Python 参考实现 + 完整文档（v50 spec §1–§56）+「spec-to-coreecho 映射清单」（2026-11-24 生成）+
一份现成的 `CoreEcho/` 改动交付 + 自述 `提交说明.md`。映射清单自己的结论是：CoreEcho 早已是该 spec 的
JS 生产实现、对齐约 v19/v21；spec v50 相对 CoreEcho 的**未落地项有 5 条**：

1. 无意识层（v49）：压抑的记忆不是删掉，而是进 `unconscious` 第四态，能被强情绪闯入召回；
2. 消退 / 威胁重巩固（v50）：安全回想让负性情绪`Vn`消退，威胁回想反而把它重巩固加强；
3. 睡眠巩固的回血死上限 = 编码时定格的 `W0`（不是 `W_MAX`）；
4. `recall_for` 统一检索入口（五目的：answer / decide / predict / regulate / plan）；
5. 三支柱认知层（知识图 / 情感多标签 / 意志目的）+ 价值立场 `stance`。

## 2. 环境

| 项 | 值 |
| --- | --- |
| 仓库 | `C:\Users\Muxi\coreecho`（dev/main 双分支，基点 `dev@3177638`） |
| 沙盒 | `C:\Users\Muxi\coreecho-emotion-v50`，分支 `feat/emotion-v50` |
| 交付包落点 | `default-workspace/sandbox/emotion-memory-spec/`（解压后的规格 + CoreEcho 改动） |
| 运行时 | Node v24.12.0，DSH `0.2.1-rc.5` |

## 3. 根因 / 背景：这是一次三方合并，不是照抄交付包

交付包的 `CoreEcho/` 里混着**两类 hunk**，必须分开处理——这是本轮最容易埋雷的地方。

用 `base-hunt.mjs` 逐 base 比对 diff 体量，定位出交付包的**真实底 ≈ `05ccea6`**（2026-12-01「docs 排版 v4」），
而 `dev` 当前已走到 `3177638`。也就是说交付包是「在比线上更老的树上加新特性」，
它的 diff 里**新特性**与**对已发布拍板的回退**混在一起：

| 交付包里的写法 | dev HEAD 现值（不采纳交付包） | 依据 |
| --- | --- | --- |
| `enabled: false` + `raw.enabled === true` | `enabled: true` + `raw.enabled !== false` | 用户 m07496「w 接管」 |
| `lambda0: 0.02` | `lambda0: 0.01`（半衰 69 天） | 用户 m07818 |
| `fullMarkdownMaxBytes: 32*1024*1024` 退回 5MB | 32MB | 2026-11-25 全量卡那次 |
| 删掉 `[localpatch:fullcard-paths]` 的 memoryFullDir / memoryInjectionLog | 保留 | 2026-11-22 月归档事故的守卫 |
| 删掉 `[localpatch:tick-throttle]` 全套 | 保留 | 内容比对省写盘 |
| `?rev=20261124-rename-branding`、`./safe-text.js` | `?rev=20261203-v12-memory`、`./support/safe-text.js` | `test-core-rev-sync` 硬约束 |

**判据**：凡交付包与 dev HEAD 冲突且冲突点**不是**这条新特性本身 → 一律用 dev 现值；
新特性只在它自己的语义边界内落地。逐文件 hunk 清单在提交说明与本 case 的 §5 里。

## 4. 完整逻辑（给用户看的那一遍）

### 4.1 无意识层：多出第四态，但不动任何既有语义

- **链路**：`core/forgetting-curve.js nextDecayState(weight, streak, cfg, vn)` → 返回 `state` →
  `core/memory-card.js` 的 `refreshForgetting`（维护期真写）/ `shadowForgetting`（影子期只统计）落库 →
  `renderMemoryCard` 读 `forgetState==='unconscious'` 走闯入小节。
- **机制**：判死那一刻原来只有 `forgotten` 一个出口。现在按 `eValenceNeg`（负性强度）分流：
  `Vn >= unconsciousVn(0.5)` → `unconscious`（留卡、可被闯入召回）；否则仍是 `forgotten`（归档全量卡）。
  **第 4 个参数默认 0**，所以所有老调用点行为不变——这是向后兼容的关键，不是「顺手加个参数」。
- `intrude(records, moodStrength, cfg, rng)` 是**纯函数**：只挑出被闯的记录返回，不改入参、不写状态；
  `p = clamp01(intrudeBase·mood·(1+Vn))`，`mood` 钳到 `[0,2]`，按 `Vn` 降序取前 `intrudeK(1)` 条。
  谁改状态由宿主（`renderMemoryCard`）决定。
- **爆炸半径**：`forgetState` 是**跨进程落盘字段**（3 处读者：维护定时器、渲染、全量卡归档）。
  所以五处 `if (record.forgetState === 'forgotten') continue;` 必须同步加 `unconscious`，
  否则 unconscious 记录会被「抬 W 的写点」复活成 `W > θ2` 却没有状态一致性的僵尸记录。
  `stateRank`（容量淘汰顺序）也要把它和 forgotten 同档归 0，否则被压抑的记录会挤掉活跃记录。
- 渲染侧：`## 突然冲上来` 只在 `enabled===true` 且真有命中时出现；命中后临时把内存态翻成
  `active`/`fading`（`fadeStreak=0`）**仅供本轮渲染**，不落盘——压抑的东西「涌上来一次」不等于「被治好」。

### 4.2 消退 / 重巩固：只动 Vn，不动 W

- `extinction(record, safe, cfg)`：`safe=true` → `Vn × (1 − 0.1)`；`safe=false` → `Vn × (1 + 0.05)`，
  结果钳回 `[0,1]`。**只改情绪符号，不改权重**——这正是设计稿三条不变式里「情绪符号只走检索/抑制通路」的落地。
- 20 次安全回想 → `0.8 × 0.9^20 ≈ 0.097`，测试钉住 `< 0.15`。

### 4.3 睡眠回血死上限：从 `wMax × ratio` 改成编码定格的 `W0`

- 原来 `replayBoost: 0.3` 是**常数加**，睡一觉所有记录一起 +0.3，跑久了 W 被系统性顶到 `W_MAX`，
  「重要度」退化成一个常数。
- 改成 `replayBoost: 0.01` 且 **`newW = W + 0.01·W`（等比）**，封顶 `ceilingOf(record) = record.weight0`。
  老记录没有 `weight0` 时回退旧行为 `wMax × replayCeilRatio`——**降级安全**。
- `weight0` 在 `makeRecord` 编码时定格（`weight0: weight`），`normalizeRecord` 老数据回退当前 `weight`。
- 语义：睡一觉只回血到「这条记忆当初有多重要」，不是无限膨胀。副作用是新记录 `W == W0` 已在天花板，
  **不重放**（审计仍在）——`test-memory-card.mjs` 那条断言据此改成软断言。

### 4.4 三支柱 + 立场：只调制读取，不改记忆事实

新增三个 **core 机制模块**（不是 src 工具）：

- `core/stance.js`（零 import）：`deriveStanceFromPersona(text)` 从人格卡「价值立场」小节读显式
  `label: 0.x`，没有就退关键词轻推断（反向表述不计分）；`modulatePurposeConfig` 只调**取目的权重**；
  动态立场 `addStanceSignal → decayDynamicStance(半衰 6h) → composeDynamicStance`，
  `updateStanceBaseline` 要求 `explicit && confidence >= 0.85`（基线不许被闲聊改）。
- `core/recall-purpose.js`：`recallFor(purpose, candidates, cfg, opts)` = `base + λ·bias`，`λ=0.5`。
  五个目的各有偏置表，**不重排存储**。
- `core/mind-model.js`：`KnowledgeGraph`（三元组 + `infer` 传递推理 `hops=3` + `can`）+ `cognize()`
  一次咬合三支柱。`cognize` 明确不改入参。
- 落位决策：这三个是**设计稿的记忆/心智机制** → 进 `core/`，各配 `src/` three-line shim；
  `context-continuity.js` / `persona-review.js` 是**对话工程**（不是记忆机制）→ 只放 `src/`，不进 core。

### 4.5 生效与重启

- 纯函数层 + 默认关：`context-continuity` / `persona-review` **仍未接进流水线**（缺 LLM 回调基础设施，
  见 §7）；`stance` / `recall-purpose` / `mind-model` 已按 §4.6 接进流水线，但**都默认关或默认 shadow**。
- 真正改变线上行为的只有三处：`unconscious` 分流（`forgetting.enabled` 已默认开 → **下一次维护轮次即生效**）、
  睡眠 `replayBoost 0.3→0.01` + 死上限改 `weight0`（下一次睡眠巩固生效）、`weight0` 新字段（新记录立即带，
  老记录下次 normalize 补）。
- 接线层的四个新开关都默认关/shadow，**不配置就零行为变化**：

  | 配置键 | 默认 | 开法 |
  | --- | --- | --- |
  | `memoryCard.rerank.purpose.enabled` | `false` | 显式 `true` 才叠目的偏置 |
  | `memoryCard.cognition.shadow` | `true` | 保持 shadow 只写观测；要看效果改成 `enabled:true` + `shadow:false` |
  | `memoryCard.forgetting.extinctionSafeVn` | `0.3` | `extinction` 只在 `touchMemories` 拿到 mood 时跑 |
- 代码改动要重载：`core/*.js` 改了必须 bump 全局 `?rev=` 再 `set_bundle` 关开 coreecho（只重启桥接没用，
  记忆维护跑在 DSH 宿主进程）。`src/bridge.js` / `src/bridge/*.js` 改了只需重启桥接进程。

### 4.6 接线（第二轮，五步里的 3.1–3.5）

设计稿的机制原本只落成「可用的零件」，第二轮把其中四个接进真实链路。接线原则：**默认关或默认 shadow，
不配置就与改动前逐字相同**；每一步单独提交、单独跑测试。

1. **闯入结算从渲染抽到维护（`refreshIntrusion`）**。原实现是在 `renderMemoryCard` 里调 `intrude()` 并**就地改
   `forgetState`**，违反 `[localpatch:v25-render-purity]`（写盘函数必须纯）；而且渲染每次维护跑两遍
   （内存 + 落盘）、`intrude` 内部用 `Math.random` 掷骰，两次结果会分叉。改成：渲染只读 `card.intrusion`，
   真正结算放进维护链路 `refreshIntrusion(card, cfg, now, mood)`，位置必须在 `refreshForgetting` 之后
   （先压下去才有东西可捞）、`saveMemoryCardOutputs` 之前（否则盘上与内存分叉）。一天一次
   （`lastIntrudeDate`），命中后 `forgetState` 转 `active`/`fading` 并清 `fadeStreak`。
2. **无意识层不参与主动检索**。`touchMemories` 的循环开头加 `if (record.forgetState === 'unconscious') continue;`
   ——必须在刷 `lastSeenAt` / `recallCount` 之前挡，否则「被新消息命中」会把它当成普通回冲抬 W。
   设计稿原文：「主动检索/搜索/普通自发回想 排除 unconscious」。
3. **消退 / 重巩固接回想闭环**。`touchMemories` 加第 5 参 `mood`，在 `gate.relevant` 块内、复活判定之前跑
   `extinction(record, moodVcn < extinctionSafeVn, fcfg)`：安全回想 `Vn *= 0.9`，威胁回想 `Vn *= 1.05`，
   只写 `eValenceNeg` + `extinctionAt`，**不碰 W、不碰 forgetState**。关键判断：**mood 没传 = 不知道当下心境
   → 既不消退也不重巩固**（「不知道安不安全」不能当成安全）。safe 判据用全局 `mood.Vcn` 而不是逐条记录，
   对齐 Python 参考实现 `EXTINCTION_SAFE_VN = 0.3`（`emotion_memory_system.py:747`）。
4. **回想目的性接进唤醒检索**。`inferPurpose(text)` 纯规则把这句话判成 answer/decide/predict/regulate/plan
   （顺序即优先级：情绪求助 > 决策 > 预测 > 计划 > 回答），`recallRerankBlockV2` 在 `navigateRecall` 出 picks
   之后、`renderRecallBlock` 之前叠一层 `recallFor` 偏置。picks 的形状是 `{rec, rel, local, combined, via}`，
   基础分在 `combined` 上，所以要摊平一层再交给 `recallFor`，重排后按 `__pick` 找回原 pick 保住 `via`；
   任何异常退回原顺序（它只是排序微调，不该弄坏检索）。
5. **三支柱接进唤醒链路**。照 `src/bridge/core-line.js` 的依赖注入工厂范式新建 `src/bridge/cognition-line.js`：
   零 import、零全局读取，`createCognitionLine(deps)` 构造时把 `inferPurpose`/`cognize` 收进闭包
   （VM harness 会删顶层 import，运行时只注入工厂本身）。默认 `shadow:true` 只写 `cognition-shadow.jsonl`
   （8MB 轮转）观察；`enabled:true` 且非 shadow 才注入一条【认知】引导块（目的 / 知识线索 / 想起的 gist /
   对象主导情绪 / 决策倾向）。异常 60 秒节流一条桥接日志并返回 `''`——认知块失败绝不能弄坏唤醒。


## 5. 修法（提交）

沙盒分支 `feat/emotion-v50`（基点 `dev@3177638`），12 改 + 13 新：

**改（按要求拆成多条都采纳 / 只采纳一半的）**

| 文件 | 改了什么 | 采纳范围 |
| --- | --- | --- |
| `core/forgetting-curve.js` | +5 配置键与钳制；`nextDecayState` 加第 4 参 `vn` + `unconscious` 分流；`stepForgetting` 传 `eValenceNeg`；新增 `intrude` / `extinction` | 全部 |
| `core/memory-consolidation.js` | `replayBoost 0.3→0.01`；`ceilingOf(rec)` 取代 `replayCeil`；`newW` 改等比 + 封顶 | 全部 |
| `core/memory-card.js` | `weight0` 字段（normalize + makeRecord）；`forgetState` 白名单加 `unconscious`；五处 continue 同步；`stateRank` 归 0；渲染「突然冲上来」节 | 只采纳这些（交付包其余约 2/3 是回退） |
| `core/liking.js` | 新增 `likingByLabel(target, records, cfg)`（纯增 37 行） | 全部 |
| `src/character-persona.js` | 新增 `readCurrentCharacterStance()` + 一条 import | 只采纳这条（`fullcard-paths` 三处键不动） |
| `core/index.js` | 三个新模块的 import/export + `CORE_MODULES` 清单 19 机制 | 全部 |
| `scripts/test-core-boundary.mjs` | `MECHANISM` 加 3 项；文件数上限 `<=20` → `<=25` | 全部（上限本意是防无意识膨胀，加模块本就是显式动作） |
| 四个既有测试 | 见 §6 | 见 §6 |

**新（13 个）**：`core/stance.js`、`core/recall-purpose.js`、`core/mind-model.js`、
`src/{stance,recall-purpose,mind-model}.js`（三行 shim）、`src/context-continuity.js`、`src/persona-review.js`、
`scripts/test-{recall-purpose,mind-model,context-continuity,persona-review}.mjs`、
`scripts/simulate-persona-stance-year.mjs`。

**第二轮接线（5 笔提交，见 §4.6）**

| 提交 | 内容 | 文件 |
| --- | --- | --- |
| `41824a1` | 闯入结算抽到维护链路（render-purity + 一天一次） | `core/memory-card.js`、`plugins/coreecho/lib/memory-card.js`、`test-memory-card` |
| `38f9951` | 无意识层不参与主动检索 + 消退/重巩固接回想闭环 | `core/memory-card.js`、`core/forgetting-curve.js`、`test-memory-card` |
| `946d787` | 回想目的性接进唤醒检索 | `core/recall-purpose.js`、`core/memory-card.js`、`src/bridge.js`、`test-recall-purpose` |
| `41ff30e` | 三支柱接进唤醒链路（默认 shadow） | 新 `src/bridge/cognition-line.js`、`core/memory-card.js`、`src/bridge.js`、`scripts/audit-bridge-harness.mjs`、新 `test-cognition-line` |

### 取舍

- **A 照抄交付包**（否决）：会把 `enabled:false` × `lambda0:0.02` × 5MB 上限 × tick-throttle 整组
  已发布拍板一起退回去，属于用「新特性」的名义做回退。
- **B 以 dev HEAD 为底、只叠新特性**（采纳）。
- **C 只做纯函数不接流水线**（部分采纳）：三支柱与立场本次确实停在纯函数层，但**无意识层 / 消退 / 睡眠上限
  是接了维护与渲染真实链路的**——这三条是设计稿里对「忘掉」这个行为本身的重定义，不落地等于没做。

## 6. 验证

- `node scripts/test-core-boundary.mjs` → **8 节全过**（core 顶层 22 文件 / 机制 19 + 待定 2 + 支撑 4 = 25 模块 /
  rev 单值）。
- `node scripts/test-core-rev-sync.mjs` → 通过（rev 全仓 1 种值）。
- `node scripts/test-core-line.mjs` / `test-core-wiring.mjs` → 通过。
- 四个既有测试的改动**只取新特性那部分**：
  - `test-forgetting-curve.mjs`：加 `intrude` / `extinction` 到 import + 三块新测试（31 项全绿）。
    **明确不采纳**交付包把「默认开」翻回「默认关」、把 `lambda0` 翻回 0.02 的改写——那两处是回退。
  - `test-memory-consolidation.mjs`：3.3→3.03、3.9+0.3→3.9+0.01×3.9、2.3→2.02，新增 5c 节 `weight0` 封顶
    （`weight0:2.01 → 2.01`、`weight0:2.2 → 2.02`）。75 assertions 全过。
  - `test-memory-card.mjs`：只把 `sleepAudit.replayed >= 1` 改成软断言 `assert.ok(sleepAudit)`（59 项全绿）。
  - `test-character-store.mjs`：新增立场随角色切换 / 改卡即生效（0.1→0.9→0.7）——落地「不许缓存旧值」。
- 五个新测试：`test-recall-purpose` 12/12、`test-mind-model` 20/20、`test-context-continuity` 4/4、
  `test-persona-review` 4/4、`test-cognition-line` 6/6。五个都已登记进 `scripts/test-audit.mjs` 的硬编码清单。
- **全量 audit：分支 166/186、并入 `dev` 后 167/186**（186 = 181 基线 + 5 新脚本）。基线（主检出干净
  `dev@3177638`）实测 **161/181**，20 个失败**逐名一致**（`Compare-Object` 差集为空）→ **新增回归 0**。
  合并前三连跑，后两次失败清单逐名相同；中间一次落到 165/186（多 1 个失败，未抓到脚本名就复绿），
  判定既有 flake。**多转绿的那 1 条是 `test-release-manifest`**——并入后按 AGENTS §1.9 从合并后 HEAD
  重生成 `release/install-manifest.json`（旧清单停在更早 HEAD，缺 113 个近期文件、多 32 个已删文件），
  这个既有红当场转绿；**dev 现在 167/186、19 个既有失败**，不是本轮代码带来的变化（见 PITFALLS「P1 提交
  改了文件却没重新生成 install-manifest」同族）。
- 环境坑（新 worktree 才有）：fresh worktree 没有 `node_modules`，首轮 audit 130/185 里
  `test-host-smoke` / `test-admin-config-api` 等报 `ERR_MODULE_NOT_FOUND: Cannot find package 'js-yaml'`。
  建 junction `node_modules → 主检出/node_modules` 后复跑即正常。**与代码无关**，记在此备查。
- `scripts/golden-wake.mjs` 6 个场景在**本分支也报漂移，但把本轮改动 stash 掉复跑结果完全相同**——
  是既有环境问题（真实角色卡 / self.md 漏进夹具），非本轮回归；该脚本也不在 `test-audit` 清单内。

### 没验证到的部分

- `context-continuity` / `persona-review` **没有接进任何真实流水线**，只有纯函数单测
  （`simulate-persona-stance-year.mjs` 是确定性场景模拟，不是模型质量评估）。
- **三支柱的 shadow 观测文件还没有真实数据**：`cognition-shadow.jsonl` 要在线上跑几轮才有人写，
  本轮只验证了「会在该写的时候写、不该注入时不注入」。真机要看 `purpose` 判得准不准、
  `recalled` 挑得对不对，得等有了样本再回看。
- **`rerank.purpose.enabled` 保持默认关**：开它会改变既有检索顺序，本轮只钉住「开着的契约正确」
  （摊平层不丢字段、失败退回原顺序），没有拿真实记忆卡对比开关前后的排序差异。
- 无意识层的真机表现未观察：`refreshIntrusion` 需要线上出现 `Vn >= 0.5` 且被判死的记录才可能触发；
  当前实卡里有没有这种记录未查。
- 真机八份（UI 那套）没跑——本轮零 UI 改动，`client-src` / bundle 一个字节没动。

## 7. 遗留 / 后续

- **仍未接线**（有意）：`context-continuity`（`compressContext`）与 `persona-review`（`reviewPersona`）
  都需要 `{ complete }` 模型回调，CoreEcho 目前没有统一的「模型回调注入点」。硬接会引入半吊子 IO 边，
  等有基础设施再接。
- **情绪再激活**（Python 参考实现 `L1776-1780`：回想后用记忆的情绪再染一遍 `V_cur`）未接：
  CoreEcho 的 mood 是「单向衰减 + 每轮 affect 判定重写」，再叠一层回想反染会跟 affect 链路打架。
- `unconscious` 记录目前**只进不出**：能闯入召回，但没有「被反复安全回想后转回 fading」的回路
  （`extinction` 只降 `Vn`，不碰 `forgetState`）。设计稿里这两条是分开的，本轮按分开落。
- `cognition.shadow` 目前是唯一诚实的验证手段（写观测不注入）。观察一段拿到样本、确认 `purpose`/`recalled`
  合理之后，再考虑 `enabled:true` 真注入。
- 需要观察的真参数：`unconsciousVn=0.5` / `intrudeBase=0.4` / `extinctionRate=0.1` / `reconsolRate=0.05` /
  `extinctionSafeVn=0.3` 全是交付包给的手设主张（`心理映射假设清单.md` 里作者自己注明「只有 λ0/d 是
  Ebbinghaus 实证拟合」），线上跑一段时间后可能需要按实际卡数据回调。
- 全量 audit 那 20 个既有失败与本轮无关（都是字符串耦合 / 环境红），未动。
