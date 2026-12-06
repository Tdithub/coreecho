# 记忆系统 · 设计与落地对照（v2 设计稿 + 落地状态）

> **本文 = 设计意图 + 落地状态**：每个设计点带状态标记，一眼看清「哪些已实现、哪些还是纸面、哪些落地但没对齐」。
> 状态图例：`✅ 已落地` / `🟡 部分落地` / `⬜ 未落地` / `⚠️ 落地但未对齐`。
> 落地口径 = 「有代码 + 有测试 + 接进生产链路（或明确默认关待灰度）」；纯模块未接线算 `🟡`。
> 详细待办与优先级见 §13、`docs/cases/2026-12-05-coreecho-autonomy-roadmap.md`。

> 定位：在「情绪加权记忆与遗忘系统-设计文稿」v50 之上，补齐**人格/场景/人物/好感**与记忆的联动，
> 以及**检索分层**。本文是记忆这一块的完整模型，供实现对照。
>
> 状态：设计稿（构思定稿中）。已有实现标 ✅，待做标 ⬜。

---

## 0. 一条铁律：优先级自上而下

```text
人格卡（她是谁，性格是底层滤镜）
   ↓
场景层（她在哪）
   ↓
人物信息档案（眼前是谁 ↔ 好感）
   ↓
记忆（三维编码 + 检索分层）
   ↓
信息安全（什么能说、什么不漏）
```

**「不同的性格对不同的事会有不一样的回应」** —— 人格卡是最高优先级：同样场景、同样的人、
同样的事，换一个性格，回应就不同。所以人格卡永远最先定，其余都是它的滤镜。

---

## 1. 人格卡（persona）—— 第一优先级 ✅

- 她是「谁」：身份、说话方式、价值观、边界。
- 是底层滤镜：决定下面每一层怎么被「她」解读。
- 现有实现：`roles/<角色>.md` + `persona-layers.js`（core/tone/scene/daily 分层）+ `stance.js`（价值立场）。✅

## 2. 场景层（venue）—— 认得自己在哪 ✅

- 场景枚举：`qq-private`（主人私聊）/ `qq-group`（群聊）/ `bili` / `pet`（桌面/桌宠）/ 其它。
- 职责：
  1. 选人格场景（`persona.scenes/{venue}.md`）✅
  2. 决定「说什么」（场景闸门 + 语气）—— 私聊能亲密、群聊要收敛、桌面是全局端
  3. 隐私边界：私聊内容只在私聊可见，群聊/B站/桌面强过滤
- 现有实现：`persona-layers.js` 的 `personaSceneFromKey`、`core/support/venue-gate.js`、记忆 `scope` 字段 ✅；显式 scene 对象 ✅（`src/scene.js` `resolveScene` → `{venue, platform, privacy}`）。

## 3. 人物信息档案（person-archive）—— 认得眼前是谁 ✅

统一「人物卡 + 认知卡 + 关系」为一张按人归档的档案，先认人 → 再按人拉起，不每次全量加载。

```text
人物信息档案（personId 为键）
├── 身份映射    土豆(QQ uin) = 土豆(B站 uid) = 同一个人（跨平台归一）✅（person-archive.js resolvePersonId，aliases 表宿主维护）
├── 关系档案    档位/份数/事件流  —— relations.js ✅
├── 人物卡      「此刻面前是谁」瞬时渲染 —— person-card.js ✅
└── 认知卡      「长期是什么样的人」稳定模型 —— user-model.js ✅（🟡 泛化 owner→任意人：函数支持 subjectId，宿主侧全量接线待做）
```

## 4. 好感系统（liking）—— 与人物档案联动 ✅（默认关）

- 🟡 人物档案 ↔ 好感：同一个人跨平台归一后，好感按 personId 聚合，而不是按平台各算一份。（`likingIndex` 按 `targetOf` 聚合已落地；「跨平台归一后按 personId 聚合」的完整链路待确认）
- 现有实现：`liking.js`（对象效价 + 五通路，检索/决策/光环/抑制/经R）✅；`relations.js` 档位已影响权重 ✅。

## 5. 三维联动 —— 身份 + 好感 → A/I/R → 记忆 ✅

同样一句话，来自不同的人，编码强度不同：

```text
亲近且好感高的人说「晚安」 → R↑（关联）→ W0↑ → 记得牢
讨厌/威胁的人说「晚安」    → A↑（唤醒）→ 注意抓取强
陌生人说「晚安」           → I/R 低 → 弱记忆易遗忘
```

- ✅「检索期」调偏置：liking 五通路（检索/决策/光环/抑制/经R）。
- ✅「编码期」按身份+好感调制 A/I/R：`core/memory-card.js` `encodeModulation`（R↑亲近 / A↑威胁），
  输入 `relationTier`/`likingNet` 由宿主前置注入（`applyInboxPerson` + `personOf` + `relationContext`），默认关。
- ✅ **weight 效果层统一模型**（2026-12-06 收口）：
  `weight = computeWeight0(I/A/R) × satiationScale + peakEnd + retrievalBoost`
  （纯 W0 → satiation 乘 → 峰终/回冲 加）。三个重算点（好感重算 `refreshAffectWeights` / 情绪淡出
  `refreshEmotionFade` / 模型重判 `refineEmotionWeights`）**必须**走 `addPeakEndAndRetrieval` 统一回乘；
  satiationScale / retrievalBoost 是持久字段（随遗忘衰减），**任何新加的效果层都要进这个入口**，
  否则会被重算点从零覆盖抹掉（satiation/peakEnd/回冲 都踩过这个坑）。

## 6. 检索分层 —— 稳定层恒定，近期层按需（防近因偏差） ✅

```text
第一轮（入口，无条件先拉 = 稳定锚，恒定注入，不参与和近期记忆竞争）
  1. 人格卡
  2. 场景层
  3. 人物信息档案（认知卡）
  4. 稳定记忆（图式 schema + 已巩固长期记忆）
第二轮（按需，目的驱动）
  5. 近期情景记忆（recallFor 五目的）
```

- 目的：**「你是谁」这类稳定认知不跟「昨天聊了啥」抢位置**，前者恒定在，后者按需进。
- 现有实现：schema.js（图式慢衰减）✅、recall-purpose.js（意志五目的）✅、user-model（认知卡）✅。
- ⬜ 缺：把这些**明确分层、固定第一轮顺序**——现在是混在一起检索的。

## 7. 信息安全 —— 场景 + 身份 + 关系共同定可见范围 ✅

```text
场景(私聊) + 身份(本人) + 关系(自己人) → scope=private，只进私聊，其它场景强过滤
场景(群聊) + 身份(群友)                → scope=qq，公开可回
```

- 现有实现：`scope`/`sensitive`/`private` 字段 + `venue-gate` + `privacy` 支撑。✅
- ⬜ 缺：安全判定与「关系/好感」联动（现在只看字段，不看人）。

## 8. 桌宠全局端 + Agent 手（外层定位） 🟡

```text
桌宠前端 = 全局端（统一入口 / Agent 的「脸」）
   ↓ 快捷对话
Agent = 手（行动层 + 统一工具调度：13 通用工具 + QQ工具 + B站工具 + 检索 + CUA + 终端）
   ↓ cognize（三支柱）
心智 = 心（本文第 1–7 节）
```

- Agent 工具层统一调度：`agent-toolbox.js`（13 工具，地基）✅；QQ/B站/检索工具「注册进同一张表」⬜。
- 桌宠不单独拥有一份记忆：复用全局 user-model + 记忆卡。

---

## 9. 现有代码映射 + 待办清单

| 设计点 | 现有实现 | 状态 |
|---|---|---|
| 人格卡第一优先级 | persona-layers + stance | ✅ |
| 场景层 | personaSceneFromKey + venue-gate + scope | ✅（⬜ 升为显式 scene 对象） |
| 人物档案身份映射 | 无跨平台归一 | ⬜ |
| 认知卡泛化 | user-model 仅 owner | ⬜（owner→personId） |
| 人物档案↔好感 | relations/liking 各自算 | ⬜（统一 personId） |
| 三维编码联动 | 好感只调检索期 | ⬜（编码期喂 A/I/R） |
| 检索分层 | schema/recall/user-model 混检索 | ⬜（稳定锚恒定 + 近期按需） |
| 信息安全联动 | scope/sensitive 只看字段 | ⬜（与关系/好感联动） |
| Agent 统一工具 | agent-toolbox 13 工具 | ⬜（QQ/B站工具注册进同一表） |

---

## 10. 一句话总览

```text
人格（她是谁）→ 场景（她在哪）→ 人物（眼前是谁+好感）→ 三维（怎么记）→ 记忆（记多牢/可见范围）
第一轮恒定的稳定锚（人格+场景+人物+图式），第二轮按需的近期情景 —— 长期认知不被新记忆淹没。
```

---

## 11. 记忆三层存储（W 驱动 + 时间维度） ✅（默认关）

```text
新信息 → 编码（时间戳/地点/人物 + W + 三维 + 场景/身份变量）
   ↓
① 活跃时间线（7 天窗口，有界上下文）—— 高活跃/近期
   ↓  W 衰减 / 过了 7 天
② 向量记忆（低活跃上下文）—— 低活跃/低 W（同时充当语义检索层）
   ↓  W 继续低 + 无反弹
③ 归档（全量卡，append-only，永不删）
```

- ✅ **W 是唯一主变量**：W 高→留在 7 天活跃时间线；衰减到阈值→降到向量层；再低+无反弹→归档。
- ✅ **向量记忆 = 低活跃存储层 + 语义索引**（方案 1 合并）：低活跃记忆住在这，检索时天然带语义能力。
  （落地：`core/vector-memory.js` `tier` + `tierEntryFilter`；`config.tier='vector'` 时只检索低活跃层。）
- ✅ **召回回冲**：被回想/反弹的 W 回冲，可从向量层回到活跃时间线（复习效应）。
  （落地：`reactivateValence` 回想闭环第④步；`forgotten` 不回冲。）

## 12. 完整变量清单 + 相互影响（反馈边）

设计稿 §2 已有三条反馈边，本文在其上加「外层变量」和「三层存储」的联动。

```text
编码期（进卡前）    W0 / 三维(A,I,R) / 双效价(V⁺,V⁻) / label→Avo / importance / pinned
                    confidence+knowledgeSource / scope+target+tags / 时间戳+地点+人物
存储·遗忘期        W / λ(衰减率) / clarity 五档 / forgetState / W_FLOOR 残底
                    闪光加成 / 峰终·间隔·饱和 / 主动抑制 / 干扰(倒摄·前摄)
检索·回想期        检索回冲 / RIF / 熟悉vs记得 / 情绪滤镜(V_cur) / 目的驱动 / 自发
组织·巩固期        图式 schema / 联想网络 A_ij / 无意识 unconscious / 睡眠巩固 / RETRO
                    消退vs威胁重巩固 / fading affect
外层（新增）       人格卡+价值立场 / 场景层 / 人物信息档案 / 好感 / 用户认知卡
```

**相互影响的边（已有 3 条 + 新增 5 条）：**

| 边 | 方向 | 说明 | 状态 |
|---|---|---|---|
| ① 记忆→事件 | 新异度→唤醒 A | `1−max sim(事件,记忆)` | ✅ 已有 |
| ② 记忆→情绪 | 重历→V_cur | 检索到的记忆重新激起情绪 | ✅ 已有 |
| ③ 情绪→检索 | V_cur→情绪滤镜 | 心境过滤检索一致性 | ✅ 已有 |
| ④ 身份/好感→三维 | 编码期 | 亲近且好感高→R↑；威胁→A↑；陌生人→I/R低 | ⬜ 新增 |
| ⑤ 场景/身份/关系→安全 | 可见范围 | 私聊+本人+自己人→scope=private 强过滤 | ⬜ 新增 |
| ⑥ 检索回冲→W→层级 | 三层流动 | 反弹回活跃时间线；无反弹→淡出归档 | ⬜ 新增 |
| ⑦ 闪光→W_FLOOR | 遗忘耐受 | 闪光记忆不跌破残底、更顽固 | ✅ 已有 |
| ⑧ 图式/人格/场景/人物 | 第一轮恒定锚 | 稳定层恒定注入，不被新记忆淹没 | ⬜ 新增（检索分层） |

---

## 13. 待办清单（更新版 · 2026-12-04，rev 20261204-v13）

| 设计点 | 状态 |
|---|---|
| 时间线 7 天活跃层（显式化） | ✅ tierRecordFilter 接进渲染（config.memoryCard.tier.enabled） |
| 向量记忆：索引 → 低活跃存储层 + 语义索引（合并） | ✅ vector-memory.js tier 透传 + tierEntryFilter（config.tier='vector'） |
| W 驱动三层流动（活跃→向量→归档） | ✅ src/memory-tier.js（纯模块 + 永久恒 active + 渲染分流） |
| 身份/好感 → 三维编码（边④） | ✅ core/memory-card.js encodeModulation 接进 makeRecord（默认关） |
| 场景/身份/关系 → 信息安全（边⑤） | ✅ src/security-gate.js（纯模块） |
| 检索分层：稳定锚恒定 + 近期按需（边⑧） | ✅ src/retrieval-layers.js（纯模块） |
| 人物档案身份映射 + 认知卡泛化 | ✅ src/person-archive.js（身份归一+按需加载+两张视图） |
| 场景层显式 scene 对象 | ✅ src/scene.js |
| Agent 统一工具层（QQ/B站工具注册进同一表） | ✅ src/tool-registry.js（按名字归类 + 场景过滤） |
| 醒/睡 LLM 决策（实时门控） | ✅ src/wake-decision.js + bridge 影子/否决闸 |
| 终端信息流入口（场景+时间+来源） | ✅ src/info-flow.js |
| 本地模型文件夹（自由放模型） | ✅ src/local-models.js |
| 安全总闸（一键全断 + 自动熔断） | ✅ src/emergency-switch.js |
| 静默降级日志 | ✅ src/degradation-log.js |
| §14 时间链 + 因果链 + 预测 | ✅ core/timeline.js |
| §13 选择性编码（salience < theta 不编码） | ✅ core/memory-card.js selectiveEncoding（input.salience，0~1） |
| 舍入陷阱（weight 卡 θ2 永不 forgotten） | ✅ core/forgetting-curve.js round→floor |

> 注：外层联动（scene/person-archive/encode-modulation/security-gate/retrieval-layers/memory-tier）已作为
> **纯模块 + 测试**落地，并由 `src/memory-orchestration.js` 编排门面串成「场景→人物→安全→调制→分层→归层」一个入口；
> 宿主已做配置门控接线：`config.orchestration.enabled=true` 时，经 `runtimeSharing.recordFilter` 把
> `securityRecordFilter` + `tierRecordFilter` 合成注入 `sectionize`（逐会话渲染挂点）——私密/桌宠记录不进公开场景（B站/群聊），
> active 层进提示词、vector 层走语义检索、archive 层归档。
> 逐场景的**场景判定**（qq-private/group/bili/pet）由 `securityRecordFilter` 按 platform+conversationKey 解析；
> 需在真机桥接的逐会话渲染侧核对后启用。测试基线见 `docs/TESTING-CHECKLIST.md`。

---

## 14. 设计稿三节细账（§11 灵性 / §13 感知 / §14 时间因果） ✅

**§11 灵性三处 —— 已落地 ✅**

| 灵性 | 落点 | 机制 | 实现 |
|---|---|---|---|
| 联想跳跃 | 检索 | LEAP_PROB 跳到「有那味儿」但不在 top-K 的记忆 | core/spontaneity.js |
| 情绪滤镜 | 检索 | MOOD_GAIN·mood·cong，心境越强越盖过权重 | §2 边③ |
| 决策冲动 | 输出 | IMPULSE_PROB 情绪冲动盖过理性 | core/spontaneity.js |

**§13 感知层 —— 🟡 落地但 I/R 未接真实强度**

```text
salience = W_N·novelty + W_S·surprise + W_I·I + W_R·R
salience < SALIENCE_THETA → 略过，不编码（选择性编码）
```

- ✅ salience 计算 + 阈值：src/perceive.js（§18 4因子 salience）+ src/brainline.js（§9 7因子门控，唯一实现，带滞回带）
- ✅ 「salience < theta → 不编码」已接进 makeRecord：core/memory-card.js `selectiveEncoding`（**input.salience** < theta 跳过，salience 0~1、theta 默认 0.3，默认关）
- ⬜ **未接真实 I/R**：前置感知 `salienceOf` 里 I/R 固定 0.5（`emotion: { I: 0.5, R: 0.5 }`），
  所以 salience 地板 = 0.2，theta=0.3 只能挡「近重复的话」。要让它真正「按分量筛」，需接入真实强度 I + 相关度 R（心境/情绪强度）——**待办**。

**§14 时间、因果与预测 —— 本轮补上 ✅（core/timeline.js）**

| 机制 | 设计稿 | 现状 |
|---|---|---|
| 时间链 | prev_id/next_id 链表 | ✅ linkTimeChain |
| 首因/近因 | 最早 K 条 W 加成 / 近因 logit 加成 | ✅ primacyBoost/recencyBoost（近因原有） |
| 因果链 | caused_by_id/causal_next_id | ✅ linkCausal |
| 预测 | predict(cue) 沿因果链(优先)/时间链推 steps 步 | ✅ predict |

---

## 15. 印象层 → 归档，以及归档后能否回想 ✅

**一条记忆的去向：**

```text
新记忆（clarity: vivid/clear, forgetState: active）
   ↓ 每日 refreshForgetting（W 衰减）+ segment-curve 清晰度衰减（每天最多降一格）
clarity: fuzzy（模糊）→ trace（只剩印象）   ← 印象层
   ↓ 同时 refreshSchemas 蒸馏 → 图式（稳定认知注入块）
clarity / forgetState = forgotten
   ↓ archiveDecayedToFull（append-only，先归档再衰减）
memory-card-full/ 月归档（JSONL，永不删，可追溯）
```

**两套衰减模型各管一摊 ✅：**

```text
clarity（segment-curve）      清晰度：vivid/clear/fuzzy/trace/forgotten（印象层褪色）
forgetState（forgetting-curve） W 淡化：active/fading/forgotten/unconscious（权重驱动）
```

**归档后能否回想 / 闪光保护：**

| 状态 | 常规回想 | 回冲抬 W | 归档 |
|---|---|---|---|
| active / fading（普通） | ✅ | ✅ | 能（衰减到 forgotten） |
| flashbulb（永久） | ✅ | ✅ | ❌ 永不归档 |
| unconscious（压抑） | 仅 intrude 闯入 | ❌ | ❌ 留卡 |
| forgotten（已归档） | 仅 recallFullMemory 全量搜索 | ❌ | 已归档 |

- ✅ **闪光记忆不归档**：`stepForgetting` 对永久记忆（pinned/anchor/flashbulb/schema/importance≥85）豁免——W 不跌破 `W_FLOOR`(0.2)、状态恒为 `active`；`flashDecayFactor`(0.5) 再让 λ 打折淡得慢。
- ✅ **归档 ≠ 删除**：记录仍留在 active 卡里（`fullArchivedAt` 标记），只是从常规检索/回冲里摘除；`recallFullMemory` / `readAllFullRecords` 按关键词扫 full 档案仍能翻出来。
- ✅ **归档后不可回冲**：回冲/复习链对 `forgotten` 记录一律 `continue`，不会再被「重新提起」抬回 W。

---

## 16. 日记本（自我叙述层） ✅

**定位：只给本子和笔，写不写、写什么、写多少，全由她自己决定。**

```text
src/diary.js       本子 + 笔：readDiary / appendDiaryEntry / renderDiary + writeDiaryTool / readDiaryTool
存储                <char>/memory/diary.jsonl（append-only，一行一条，像 full 档案）
触发                她的主动决定（目的/情绪冲动/自发回想/用户要求），系统不设定时任务
```

**与其他层的关系（视角区分）：**

| 层 | 回答什么 | 视角 |
|---|---|---|
| 记忆卡 | 发生了什么 | 客观事件 |
| 图式 | 反复出现的规律 | 抽象模式 |
| 用户认知卡 | 你是谁 | 她看主人 |
| 日记本 | 我经历了什么、我怎么感觉 | 她看自己 |

- 与 user-model 是镜像：user-model 是「她对主人的长期模型」，diary 是「她对自己的长期叙述」。
- 写日记的「动机」来自已有机理（purpose-engine / spontaneity / IMPULSE_PROB），不新造；
  写日记的「动作」是 writeDiaryTool / readDiaryTool —— 已**挂进 agent-toolbox**（13 通用 + 2 日记 = 15 工具），
  她经 `createAgent.tool('write_diary', …)` 随时可调，宿主注入 fs/diaryDir/now。
- 「时机」是软信号不是定时器：`diaryImpulse`（强情绪/重要事件/距上次时长/睡前）算出
  `worthWriting`，`diaryPromptHint` 渲染成一句提示递到她面前——写不写仍由她决定。
