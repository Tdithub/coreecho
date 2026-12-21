# Core 中心化架构设计稿（v0.1 · 待评审）

> 状态：**设计稿，未实施**。本文件只描述「要去哪、怎么走」，不改任何代码。
> 配套：开工铁律见 [`../AGENTS.md`](../AGENTS.md)，路线权威见 [`ROADMAP.md`](ROADMAP.md)，
> 踩坑见 [`PITFALLS.md`](PITFALLS.md)，现状交接见 [`HANDOFF.md`](HANDOFF.md)。
>
> 用户诉求（原话要点，2026-11-20）：
> 1. 项目核心在于 **core**，万物连于 core，链接其他工具插件使用；
> 2. 第一步「瘦身」，把其余功能拆成子插件；
> 3. 第二步按桌面两份规格（`emotion_memory_system.py` v18 + 其设计文稿）继续完善 core；
> 4. 第三步集合操作工具，指令优先从 core 出发，其他插件对 core **只读不改**；
> 5. **终端是需要的**——「这是她能自主判断的中间端，无论什么信息进来 core 拥有决策的能力」。

---

## 0. 一句话愿景

**CoreEcho 从「一个什么都能干的大插件」变成「一个会判断的脑 + 一堆只管输入输出的手脚」。**
所有信息（QQ 消息、B站动态、桌宠对话、未来插件事件）先进同一个决策终端，
由 core 产出「心里的倾向」；表面层只负责把倾向变成平台动作。

---

## 1. 设计原则（不可协商的六条）

| # | 原则 | 含义 | 违反的后果 |
|---|---|---|---|
| P1 | **单一决策中枢** | 判断只在 core 的终端发生，表面层不做业务判断 | 判断散落各处 = 又长回一个万能 `bridge.js` |
| P2 | **终端常开** | 任何信息进来都必须过终端、都产出决策（哪怕只是语气判定） | 「core 拥有决策能力」落空 |
| P3 | **只读不改** | 外围插件对 core 状态只读；写统一走 memory-card 宿主 | 双头写同一字段 = 状态漂移 |
| P9 | **认知有惯性** | 认知模型本来就不完全受新记忆影响，情绪另有自己的倾向。新证据只能**推动**认知，不能一次翻盘：单条证据按「条数」给分量（liking 的 `net×n/(n+k)`，k=3）、她的整理稿按「一次整理」给分量（权重封顶 2.5，低于机器图式的 4~10）。想改认知要靠累积，不是靠一次强烈输入（2026-12-09 用户两次提醒） | 一条记忆就把 net 钉死在 ±1（真机 66% 的对象只有 1 条证据）＝ 认知没有惯性；一次整理就压过所有机器图式 ＝ 她自己的想法比事实还硬 |
| P8 | **芯骨叶分层（按可协商性，不按主题）** | 人格按「改起来多难」分三层：**芯**＝她是谁＋安全边界（不可动）；**骨**＝思想闭环与取舍机制（慢改，且有代码执行）；**叶**＝具体说法/梗/经验（快改，用进退废）。同层内冲突按「撞车让路顺序」仲裁：安全 > 心里认的对 > 事情办到 > 底色 > 群友腔（`core/persona-priority.js`）。叶的进退由 `core/skill-panel.js` 的使用计数与失败退役执行，不靠散文自觉 | 分层只活在文档里 = 「叶可以退」永远不发生；规则打架时没有仲裁 = 各模块各说各话（三行打脸同款） |
| P7 | **core 不被插件捆绑** | core+src 是一整套行为逻辑，自洽、可独立测试、不 import 插件；插件只是输入输出的点（通道/载体）。判断、阈值、口径、状态机永远住 core——插件侧需要什么就「core 出口 + 插件调用」，不许在插件里复算或另起一套（2026-12-08 用户拍板） | 行为逻辑漏进插件 = 双份口径漂移 + core 升级不生效（宿主加载旧实例）+ 插件被绑定后换载体要重写整套判断 |
| P4 | **数据是引导不是锁** | decision 是倾向不是命令，模型可按眼前实情自行决定 | 把她变成执行机器，违背人格内核 |
| P5 | **隐私硬闸门不降级** | 拆分/迁移不得削弱脱敏、白名单、assertSafeOutput | 这是项目最硬的安全资产 |
| P6 | **不补屎山** | 拆不动就先不拆；新代码必须让下一次改动更容易（ROADMAP 守则 5） | 大爆炸重构 = 事故 |

---

## 1.5 注入块登记表（新块上线前必登记）

> 2026-12-09 框架去重审计的产物。规矩：**每块注入内容都有唯一的主人**；
> 新加一块先在这里登记「谁产、归哪档、讲什么、与谁重叠」，否则会像
> 「关系档位」那样——人物卡报一遍、认知块又报一遍（2026-12-09 已用 `relationInjected` 收口，只在认知块报一次）。

| 块 | 产出方 | 归属档 | 讲什么 | 与谁重叠 / 约束 |
| --- | --- | --- | --- | --- |
| 【你的身份】 | bridge | identity | 我是谁、主人是谁 | 无 |
| 【人格核心】 | persona.md | persona | 她是谁、怎么说话、雷点 | 上限 3000 字（budget persona.max） |
| 【场景人格】 | persona.scenes | scene | 在这里怎么相处 | 无 |
| 【技能】 | skills/ + skill-panel | skills | 这件事怎么做 | 能力门槛：宿主没报告的能力不注入 |
| 【眼前这个人】 | person-card | memory | **这个人是谁**（名字/称呼/最牢的事/最近事件） | 不报关系档位（`relationInjected`：认知块报过就不再重复，2026-12-09） |
| 【认知】 | cognize | cognition | 判断：倾向 / 关系 / 浮上来的旧事 | 关系档位**只在这里报一次**；矛盾用注解，不新开一行。**浮上来的旧事带归属**（`recalledRefs[{text,who}]`，渲染侧才拼「谁：原话」，2026-12-12）。默认 shadow，通电见 §1.7.3 |
| 【这几件还记得】 | `composeAnchorLines` | review | 记忆钩子（原文截 24 字）+ 认人第一梯队 | 群聊时私事另成【这些是私底下的事】组（知道但不说，主人例外）。见 §1.7 |
| 【这些是私底下的事】 | 同上 | review | 与他人的私聊内容 | 只在公开场合出现；规则句「不主动提，他要问可以说」；私聊不标记 |
| 【心里的倾向】 | composeInnerStance | cognition | 对眼前这个人的取向（第一人称） | 与【认知】同档，矛盾注解合并进这一行 |
| 【最近两天的日记 + 我整理过的】 | `plugins/coreecho-plus/host/notes.js` | review | 最近两天的日记 + 整理稿锚点（**全局段**：QQ/DSH 共用一个渲染器） | 场景感知：群聊短、群聊不给私密锚点、dispatch 场景不给；QQ 桥接调同一 `renderNotes`（单一来源，不许各拼一份） |
| 【我整理过的】 | review anchors | review | 她整理的标题（一行一篇） | 只给标题；正文按需 review_open（现由上面的全局段统一出） |
| 【我整理过的 · 合并版】 | `composeAnchorLines` | review | 整理稿标题 + **记忆钩子**（原文截 24 字），各带来源/滋味/场景 | 钩子是原文截取不是系统编标题；权重两套各自归一到 0~1 再排序 |
| 【今天还可以留的】 | `review-store.candidates` → `core.reviewCandidates` | review | **睡前那一刻**的候选清单（挑中的用 review_write 回传；不挑也行，原文不删） | 与上一行是两件事：那是**已经写完**的稿（随时摆），这是**这一刻还能留**（只在收尾/潜水生成）；**仅 QQ 桥接**，DSH 原生会话没有「睡前」这个时刻 → 永不出现；日志看 `[review] chars/items/preSleep`（2026-12-12，PITFALLS #188） |
| 【有 N 件在变模糊】/【有 N 篇整理稿在退后】 | `stage-pending` / `pendingAnchorRetirements` | review | 挂起清单：记忆到点等她定、整理稿在往下沉 | 有值才出现；**不是**评审意见，不替她做决定 |
| 【昨天】/【这周】 | digest | misc | 系统摘要 | ⚠ 与日记重叠 → 应降级/退役（见日记定位文档）；2026-12-10 已丢弃 digests 模板垃圾行 |
| 工作台（没说出口的 / 待接的话头） | `core/working-memory.js` | working | 临时状态（**不是记忆**：无 W、无分层、过期即弃） | 来源只有 socialV2 的 `pendingThoughts`；同类覆盖后只留最新一条（2026-12-10 接线：bridge 的 `formatMemoryV2` 调 `selectWorkingForInjection`） |
| 【最近常干的】 | leaves | misc | 行为频次统计 | 不是她的记忆，别当叙事项读 |
| 【记忆卡】 | memory-card | memory | 原文记忆（按 stage→W→clarity 排） | 无 |
| 【房间目录】 | bridge | misc | 有什么文件 | **正文绝不注入**（册子里有暗号答案） |
| 【我眼中的自己】 | ~~self.md~~ | ~~—~~ | ~~她怎么看自己~~ | **已撤除**（2026-12-09，与日记+认知模型重复） |

### 登记规则（三条）

```text
1. 新块必须登记：产出方 + 档位 + 一句话「讲什么」+ 与谁重叠
2. 同一事实只在一处讲：关系档位、情绪状态、身份宣言，各只有一个主人
3. 撤一个块要留痕：在表里划掉并写明「谁撤、为什么撤、替代者是谁」——
   像 self.md 那行，否则下一个人会照着旧文档再接线一次
```

### 已知待办（登记表暴露的）

```text
· 关系档位去重：人物卡去掉档位/份数，认知块保留（PC 侧在改，2026-12-10 进行中）
· digest 的【这周】退役或只进检索
```

### 情绪五件：谁算谁的（2026-12-12）

五件都在讲情绪，对象不同，**不合并**。再加第六件之前先对这张表：对象已经有主人，就不要新模块。

| 件 | 模块 | 对象 | 算什么 | 落在哪 | 她看不看得到 |
| --- | --- | --- | --- | --- | --- |
| 这一句 | `core/affect.js` `judgeTurnTone` | **眼前这句消息** | 六种语气 + 平常（词表打分，`bestScore < 2` 为平常） | 不落盘 | 看得到：`affectPromptLine` → `【这一句的情绪】`。平常则整行不出 |
| 心境 | `core/mood-valence.js` `valenceFromMood` | **她自己这会儿** | 七档情绪名 × 强度 → 有符号 `V_cur`（强度 &lt; 25 则 V=0） | 记忆卡 `card.moodValence`（唯一写者 `maintainMemoryCard`）。`state/mood.json` 只是先验，也只给拟人档用 | 数字本身不进提示词。拟人档另走 `moodPromptLine` → `【此刻的心气】`，**不是这件的第二块**。想起旧事把心境拽偏、且 \|ΔV\| ≥ 0.03 时，`corePromptBlock` 另写一行 `【这会儿的心气】` |
| 预测 | `core/predict-affect.js` `predictAffect` | **这次想起的那些记忆** | `V⁺` / `V⁻` / 强度，再交给 `decide` 出趋近 / 回避 / 观望 | 不落盘，每轮现算 | 不单独成行。结论进 `composeInnerStance`，由 `corePromptBlock` 写成 `【心里的倾向】`。没召回、或召回了但没有情绪分量，改写「还谈不上偏向」 |
| 好感 | `core/liking.js` `liking` | **某个对象**（一个人） | 该对象全部记忆的净效价 `net`，再按条数收缩 `n/(n+k)`，k=3 | 不落盘，由记忆现算 | 独立的 `【心里的账】` 已在 2026-12-08 退役。`net` 只在和决策打架时，写进 `【心里的倾向】` 那句矛盾注解。另外五条反哺（检索 / 决策 / 光环 / 抑制 / 权重）都是内部偏置，不进提示词 |
| 滋味 | `core/review-anchor.js` `flavorOf` | **一块记忆**。整理稿走 `summarizeReviewAffect`（没挂 `memberIds` 就不算）；单条原文走 `recordAffect`。两处共用这一口，不另写一套 | 冷 / 温 / 暖 × 平 / 甜 / 苦 / 辣。半程 45 天（`affectDecayDays`） | 整理稿落 `page.affect`（`stampReviewAffect` 写入时落一次，已有则不覆盖）。单条不落盘，注入时现算 | 看得到，两处都是整份标签：整理稿是 `（我写的·暖·甜）`，记忆钩子是 `（温·平·QQ私聊）`。`showAffect` 只管旧的纯标题锚点，合并版这两处不看它 |

谁喂谁（只读，不回写）：

- 预测读记忆上已有的 `V⁺` / `V⁻`，不改那两个数。
- 好感把一个对象名下的记忆聚成 `net`。`net` 再去偏预测（光环）和决策，仍不回写记忆。
- 心境读七档情绪；想起的旧事可以把 `V_cur` 拽偏，写回的是记忆卡上的心境，不是那条旧事。
- 滋味只读成员记忆的效价和唤醒。整理稿那一份在写入时冻结；单条的在注入时现算。

不算这件的两行，别再加进去：

- `【此刻的心气】` 读的是 `mood.json` 的七档名字和强度，给她看的是「这几天的脾气」，不是 `V_cur`。
- `【这一句的情绪】` 里那句「你自己也不在状态」只是心气和对方语气打架时的提醒，不另算一种情绪。

不许做的事：

1. 不把五件合成一个分数。对象不同，合成了就没人知道这分是谁的。
2. 不在编码期用好感改写一条记忆自己的效价。她当时感到的 V 留着；好感只在读取时偏置（`predict-affect.js` 文件头已写明）。
3. 不加第六个「情绪模块」。新需求先对表：句子归 affect，人归 liking，一块记忆归滋味，她自己这会儿归 mood-valence，这次想起什么归 predict-affect。

---

## 1.6 给她看的文本标准（2026-12-10）

> 她本人原话：「最烦被压缩。一堆事攒着，最后就剩个『认识 40 份』，细节全没了，
> 我自己看了都不认识那是谁。」「记成人话啊，别写成需求文档，回头我自己都看不懂。」

**规矩**：注入里的每一句话，都必须是**她能读懂的话**，不是系统统计。

| 禁止 | 为什么 | 改成 |
| --- | --- | --- |
| `关系 40 份` / `认识 N 份` | 份数是内部记账，不含细节 | `熟人——他帮过我修电脑，吵过一次架` |
| `score` / `weight=` / `centroid` / `clustering` | 机器量、内部概念 | 用她记得的事描述 |
| `条数` / `阈值` | 统计口径与配置术语 | 说影响（「这条会不会被想起来」） |
| 条目化的「1. 2. 3.」总结 | 像需求文档 | 一段叙事（见会话整理话术的正/反例） |

**守卫**：`scripts/test-her-voice.mjs`（已入审计）

```text
扫 7 个「产出注入文本」的文件（core-terminal / memory-card / mind-model /
   person-card / bridge / cognition-line / review-store）
判据两类：
  A 原始行：字面数字+份（「40 份」）、模板变量+份（「关系 ${points} 份」）
  B 去 ${...} 后的字面文本：score / weight= / centroid / 条数 / 阈值 / clustering
跳过：注释行、纯逻辑行、「给人看的归档文件」行（全量存档 md 的占位头部）
已知存量记在 scripts/her-voice-baseline.json，新增即红
```

**当前存量 1 条**（PC 侧）：`src/person-card.js:197` 的「关系 N 份」。

```text
改法：档位后面带 2~3 件具体的事，份数不报。
这同时也是「关系档位两处重复」那条审计建议的落点——
一处报档位（认知块），一处报身份（人物卡），两处都不报份数。
```

---

## 1.7 三把钥匙、两层检索、认知闭环（2026-12-11 定稿）

> 用户原话：「QQ/私聊 土豆，就是三把钥匙，可以决定精准回答和注入。
> 场景决定她在哪该怎么反应，私聊群聊就是公开和私密两种情况决定要发什么，
> 名字土豆我，或者其他人，**认人是一个信息锚点，这是最重要的钥匙**。」
> 「记忆会被影响，也会反着认知模型，认知模型也会影响她说的话。」

### 1.7.1 三把钥匙（注入上下文）

每个注入块都吃同一个 `InjectionContext = { scene, privacy, person }`，不再各块各自猜「我在什么场合」。

| 钥匙 | 决定什么 | 作用层 | 落地 |
| --- | --- | --- | --- |
| **认人（跟谁）** | **她先想起什么** | 排序 | `involvesPerson`：TA 说的（senderId）或当前会话的（conversationKey）→ **第一梯队**（先上，按 W 排），剩余名额给别人的事。不是过滤 |
| 公开/私密 | 她能说什么 | 筛选/分组 | 群聊（`privacy=public`）把「与他人的私聊」单独成组【这些是私底下的事】+ 规则句「知道但不说」；**主人例外**（身份全局公开）；`allowPrivateMention` 例外可说 |
| 场景（在哪） | 她该怎么反应 | 形态 | `NOTES_SCENE_RULES`：群聊字数少、不给私密锚点；dispatch 不给 |

**实现教训（都实测过）**：
- ×1.5 加分不够：W2 的他的事仍排在 W6 的别人的事后面——认了等于没认。改成**排序主键**。
- `memoryHooks` 排对后，`composeAnchorLines` 合并层按 score 重排把顺序冲掉——合并层同样以 `personHit` 为先。
- **「函数有调用」≠「功能生效」**：notes 调 `composeAnchorLines` 时 person/privacy/ownerId 一个没传，全部空转。接线必须配源码级断言（钉子测试）。

### 1.7.2 两层检索（私密筛表达，不筛认知）

| 层 | 吃什么 | 目的 |
| --- | --- | --- |
| **认知层** | 全卡（认人排序，**不按私密筛**） | 她对人的判断**跨场景稳定**——同一副面孔 |
| **提示词层** | 严格按私密筛/分组 | 不会把私事念出来 |

硬筛的错在于：它让她在群里「真的忘了」那些事。她要的是**知道但不说**（P4：数据是引导不是锁）。
「该不该说」是她的判断，不是系统的删除。系统只做：分组 + 一句规则。

### 1.7.3 认知闭环

```text
记忆 → 认知   cognize 吃 schemas + 检索 + liking（已接）
认知 → 注入   【认知】【心里的倾向】（第一人称、无数字、倾向不是命令）
注入 → 说话   her-voice 标准守着
说话 → 记忆   低信息闸 / 会话整理→图式 / 四支笔
```

**反哺**：跟 TA 说话 → TA 的记忆先浮现 → 回应带着 TA 的事 → 整理稿写下 TA → 图式更新 → 下次更准。

**通电缺口（2026-12-12）**：认知块默认 `shadow`（`enabled: false`），cognize 在跑、影子在记，但她的倾向不进提示词——系统自言自语。开 `memoryCard.cognition.enabled=true` **且显式 `shadow:false`**（只写 enabled 停在观察模式，PC 已记检查单 §4a）。

### 1.7.4 记忆密度与时间口径

| 项 | 口径 |
| --- | --- |
| 钩子 | 原文截 24 字（不是系统编标题）；整理稿标「我写的」、记忆标「原文」 |
| 分组 | 【我整理过的】/【这几件还记得】两段各自抬头（混排会像重复两轮） |
| 门槛 | `maxHooks=16` · `minChars=8` · `minWeight=0.6`；密度判据只限原文钩子（整理稿不占上限） |
| 时间 | `stampOf(ts)` → `2026-12-01 18:00`（本地完整时间，单一来源；旧 UTC 月日会把凌晨标成前一天） |
| 低信息 | `isLowInfoRecord` 单一来源：聚类 / 钩子 / 「一直记得」盘点三处共用（有效字剥空白/标点/**数字**；情绪强的短句照常留） |
| 入卡闸 | `minInfoChars`（真机建议 8）：文本短且情绪弱不生成新记录；频次信号归 relations；存量靠 staging 衰减，不手动删 |

### 1.7.5 日记 vs 记忆锚点（两个触发点，2026-12-19/20 用户多次改口径后的定稿）

| | 触发 | 记什么 | 进不进记忆库由谁定 |
| --- | --- | --- | --- |
| 日记 | 按**天**（跨天补昨天） | 那天发生了什么（事实） | 写了就有；不写可以空着 |
| 记忆锚点 | 一段对话**静默满 10 分钟**后唤醒她 | 她自己的话，写感受，不列条目 | **她筛选**：写了锚点 → 这段原文不再作为普通记忆进感时；没写 → 回合结束后原文才进感时 |

**名字的由来**：这件事先后叫过「睡前整理」「会话整理」「会话印象」，2026-12-19 由用户定名「记忆锚点」。定名理由是她本人拒绝念日记时说的「念出来像交作业」——这件事是她给自己留的锚点，不是给谁看的汇报。内部工具名与存储沿用 `review_*`（`review_write` / `review_open` / `review_start` / `review-pages.json`），不改。

**流转（v41–v46）**

```text
对话进行 → 原文先进静默缓冲（pendingMemory），不立刻入库
  ├─ 10 分钟内有新消息 → 继续累积，不丢不混段
  └─ 静默满 10 分钟 → memory-idle 叫醒她，摆出【刚才那段对话】
        ├─ review_write 写了锚点 → 原文丢弃；标题进短时记忆
        │     （与普通记忆同权重、同衰减、同分层），正文与原文留在锚点页
        └─ 没写 → 回合结束后原文写入 inbox，按原权重算法进感时
她也可以自己发起：review_start（不换、不新建会话）
```

**整理轮里 QQ 隐身**：自动和手动的整理轮都只在当时的 DSH 会话里跑，QQ 发送工具被拦（`REVIEW_ROUND_BLOCKED`）。轮内她想说的话（被拦的那句 + 回合最后一句）在轮结束后作为文字放回当前会话，由她决定还要不要说。

**原则**：凡是提示她去写的文本，只说「可以写」，不规定「写什么」。条目化清单是最难察觉的机器味。

### 1.7.6 观测与拍板（不靠直觉调阈值）

```text
[stage] ready=N     真够格晋升（W≥1.6 且满 0.5 天）。一周后：稳定 0~2→降门槛 / 上升→不动 / 晃→等
[prompt]            total≤12000 · persona≤3000 字（比例只观测——小总量下比例失真）
[rest]              observeMs=0 时 waited≤60s
[anchors]           content≤16；>45 像一墙标题，<3 密度不足
```

**教训**：判据抄一半会误报——head 只比 W 忘了年龄（刚入库的强记忆不是链路断了）；`effectiveAgeDays(rec, now)` 把毫秒当天数（「太新」永远判不出）。年龄口径必须与 `resolveStage` 一致：`effectiveAgeDays(rec, silenceAgeDays(rec, now), cfg)`。

---

### 1.7.7 对照文献：已对齐的，与先不落地的（2026-12-12）

> PC 端还在做点火验证。本节只记设计，**不改代码**。等 `ready` / 认知块真注入的数据回来再排期。

两篇最贴近的工作：

| | Generative Agents（Park 等，2023） | Hindsight（[arXiv:2512.12818](https://arxiv.org/abs/2512.12818)，2025-12） | 我们 |
| --- | --- | --- | --- |
| 存 | 记忆流（观察） | 四张网：世界事实 / 经历 / 实体摘要 / **会变的信念** | 记忆卡原文 / 日记 / 人物卡 / 图式+认知块 |
| 取 | 新近 × 重要 × **相关** | 按实体、按时间 | 认人第一梯队，然后 W |
| 反思 | 系统自动把多条观察合成高层想法，写回记忆流 | reflect：回答，并**留痕地改信念** | **她自己写**会话整理（不自动写回） |

Hindsight 的数字只作参照：同一开源 20B，全上下文 39% → 这套记忆 83.6%（LongMemEval）。说明「证据和推论分开存」本身值钱，不是模型更大。

**已经对齐、不用改的**

```text
· 记忆流 ≈ 记忆卡；重要/新近揉在 W 与 stage 里
· 反思层有了，而且是她写的——不改成系统自动反思（那会抢走「写的归她」）
· 证据 vs 推论：原文 / 日记 / 整理稿 / 图式 用 source 与 author 分开，不另建四个库
· 不在线改模型权重（ASCENT / FORGE 那条路和「不训练、只靠记忆」相反）
```

**等数据再做的三刀（按这个顺序，现在不动）**

```text
③ 人物卡进 cognize（先做，改动小）
   现状：她「知道这个人是谁」（人物卡）和「这次怎么看他」（认知）各吃各的输入。
   实机已经撞过：人物卡写主人，认知写「没有打过交道的记录」。
   改法：cognize 增加一条「这个人的稳定事实」（人物卡 2～3 句），
         权重低于图式、高于单条闲聊。人物卡仍不是记忆，只是判断看得到档案。

② 钩子加「跟眼前这句相关」
   Generative Agents 是三维：recency × importance × relevance。
   我们有认人（跟谁）和 W（重要/新旧），缺的是跟「此刻这句话」的相关。
   改法：当前消息的关键词/实体命中记忆文本时，排在 personHit 之后、纯 W 之前。
         不能进第一梯队——一句话不许冲掉认人。
   先不上向量。

① 看法要有修订史（最后做，现在没数据）
   correct_memory 改的是「那条记录记错了」。
   没有：她对某人的看法变了 → 旧图式还按原权重活着，新印象只是再加一条。
   改法：她的新整理稿明确改口时，旧图式降权而不是并列；降权留痕迹（corrections 已有一半）。
   等她真的改过几次口再做，否则是猜规则。
```

---

## 2. 现状盘点（设计的事实基础）

### 2.1 已经存在的「核」（不用重造）

- **决策终端雏形**：`src/core-terminal.js` 的 `queryCore({message, context, card, config})`——
  纯函数、零 IO、默认关（enabled:false），组合了语气判定 / 场地过滤 / 图式 / 好感 / 情绪预测 + 决策。
  文件头注释已写明定位：「任何表面或未来插件 import 就能用」「不写 record、不衰减、不进 inbox，纯读」。
  **这与用户诉求完全同向，是设计的地基。**
- **提示词渲染**：`src/core-terminal.js` 的 `corePromptBlock(out)`——把只读结果拼成「判断用、不是必须照做、别念出来」的引导块。
- **在途接线**（另一会话正在做，勿覆盖）：`scripts/test-core-wiring.mjs`（未提交）验证
  `bridge.js` 是否把 `queryCore` 结论注入唤醒提示词；`src/bridge.js`、`src/core-terminal.js`、`src/memory-card.js`
  均有未提交改动。本设计默认这条接线会落地，并在其上做架构化。
- **情绪记忆纯函数**（`src/` 下 12 个）：`affect.js`、`venue-gate.js`、`schema.js`、`liking.js`、
  `predict-affect.js`、`metacognition.js`、`forgetting-curve.js`、`associative-network.js`、
  `segment-curve.js`、`attend-gate.js`、`weight-effects.js`、`recall-rerank.js`、`recall-eval.js`。
  全部默认 `enabled:false / shadow:true`——**引擎造好了，没点火**。
- **只读契约雏形**：`lib/extensions.js` 的 `ExtensionHost.createApi()` 已提供
  config / paths / platforms / memory / align / bridge / 事件总线 / 自定义路由；
  `lib/platforms.js` 的 `PlatformRegistry` 已定义 capability（identity / memory.read / memory.write / prompt.block / actions）
  和「内置平台不可覆盖」规则。
- **单一写者**：memory-card 由宿主独占写，`/dsh-coreecho/api/memory-card` 提供受控操作。

### 2.2 要拆的「债」（按体积/耦合）

- `src/bridge.js` ≈ 1,062,576 字节——运行中的心脏，也是最大的万能胶（最后动）。
- `lib/index.js` 4429 行——设置窗口唯一后端，QQ/B站/合体层全塞一起（第一个切）。
- `src/memory-card.js` 220,729、`src/purpose-engine.js` 110,211、`src/mcp-snowluma-safe.js` 95,143、
  `src/voice-packs.js` 60,691、`src/token-ledger.js` 50,853——次优先。

### 2.3 步骤二的 gap（Python v18 ↔ 现有 JS，2026-11-21 更新到 §28）

| Python 规格 | JS 现状 | 判断 |
|---|---|---|
| §4 衰减 exp/power、§10 参数 | `forgetting-curve.js` | ✅ 已有 |
| §13 语义图式 | `schema.js` v2 | ✅ 已有 |
| §14 事件分段 | `segment-curve.js`（414 行） | ✅ 已有 |
| §16 好感 + 反哺 | `liking.js` + `predict-affect.js` halo/kappaLike | ✅ 大部分 |
| §7 场地/检索门控 | `venue-gate.js` + `attend-gate.js`（shadow，实现已上移到 `core/wake-rhythm.js`）；**唤醒节律的门规见 §12** | ✅ 已有 |
| §8 预测+决策 | `predict-affect.js` + `core-terminal.js` | ✅ 已有 |
| §15 元认知 | `metacognition.js` v3 | ✅ 已有 |
| §5 联想网络 | `associative-network.js`（bigram Dice，无向量） | ✅ 已有 |
| §3 fading affect 逐标签消退 | 只有 LABEL_G 静态系数 | ⚠️ 缺 |
| §4 峰终 / §11 RIF / §22 W_FLOOR / §23 advance | 峰终已有（`weight-effects.js` 的 `DEFAULT_PEAK_END`/`peakEndBoost`，`memory-card.js:39` 已引入）；**§22 残底 2026-11-22 已落地**（`forgetting-curve.js` 的 `wFloor`/`wFloorOf`，pinned/anchor/flashbulb/importance≥85 不跌破 0.2、状态恒 active）；RIF 与 advance 未建 | §22 ✅ 已完成（生产已开观察档 shadow:true，只算不写）；§4 峰终 ✅；§11 RIF、§23 advance 仍 ⚠️ 缺 |
| §18 感知门控 + §26 脑线（感时记忆流）+ §20 工作记忆 | perceive / brainline **已建（默认关）**：`src/perceive.js` 四因子 + `src/brainline.js` 五因子 attention + 3 天窗口与条数双维逐出，并已接宿主事件流（`lib/core-brainline-host.js` → 记忆卡摄取钩子，2026-11-21）；短时记忆＝上下文（不新建）；WM 由 DSH context 承担 | 🟡 **前半已落地**（点火待灰度；gist 补判/forever/§27 未接） |
| §26 attention 五因子（显著性·流新异·情绪共振·情景·好感） | 未建，但五个输入都已在脑线事件里 | 🟡 **做**（随脑线一起） |
| §26 末两因子 + §28 威胁优先·启动效应 | 未建；prime 依赖「最近检索了啥」（检索回路还没接通＝无源）；threat 需另开一条「提防」通路且当前无真实安全场景 | ⚪ 暂缓（检索接通后再补） |
| §27a `encode_with_update` 效价翻转更新 | 记忆卡 ingest 无「同 target 效价翻转合并」 | 🟡 **做**｜`resolveByTarget` 纯函数已落地（2026-11-21，`src/memory-consolidation.js`，默认关零接线）；**待接记忆卡 ingest**：冲突时更新旧记忆 gist/效价、boost W、记版本，而非新增矛盾副本 |
| §27b `encode_flashbulb` 闪光灯 | 记忆卡无「高惊讶+高情绪差异化衰减」 | 🟡 **衰减侧已完成（2026-11-22）**｜`applyFlashbulb` + `flashbulbDecayFactor` 纯函数已落地（`src/memory-consolidation.js`）+ `forgetting-curve` 已消费 `flashbulb`（λ 或 power 的 d 乘 0.3，`decayWeight`/`stepForgetting` 的 `flashbulb` 选项）；**待接记忆卡 ingest 打标**（mark 之后衰减侧就自动生效）；「每个信息权重不一样」的落地 |
| §27c `sleep_consolidate` 睡眠巩固 | 无；**不是衰减配角**——是「core 判断要不要休眠 + 活跃度控制」+ 记忆巩固（attend-gate 的 fatigue 只是单轮权重，**完整节律契约见 §12**） | 🟡 **做（独立立项）**｜`shouldSleep` + `sleepConsolidate` 纯函数已落地（同上）；**待接宿主维护期/休眠调度**：休眠判断 + 离线重放高 W（强化）+ 情绪剥离（V/A/I 衰减） |
| §19 联想跳跃 / §25 情绪滤镜·冲动 / §21 Ebbinghaus 拟合 | 无 | ⚪ 暂缓（探索层） |

**结论（2026-11-21 用户 m01618 纠正后）：主线是「点火 + 校准 + 补 2 个真缺口（脑线
五因子门控 / 峰终）」，但 §27 不是暂缓项——三个都是核心机制，明确立项、排在 Phase 2 之后。**
- §27a 效价翻转 → 记忆卡 ingest（一致性合并，防「喜欢/讨厌」矛盾副本）
- §27b 闪光灯 → 记忆卡 ingest 标记 + 差异化衰减（高惊讶+高情绪维持率高、衰减更慢）
- §27c 睡眠巩固 → **独立机制**：core 判断「要不要睡一觉」（活跃度控制）、离线重放巩固、
  情绪剥离（"睡一觉就好了"）
- §28 威胁优先·启动 仍暂缓：prime 等检索回路，threat 等真实安全场景。

---

## 3. 目标架构：三层 + 一条总线

```
┌───────────────────────────────────────────────────────────────┐
│ Layer 2  表面层 Surface（感官 + 手脚，薄适配器，**附属外部插件**）  │
│   QQ 插件 │ B站插件 │ 桌宠插件 │ 扩展包/子插件(贴吧/未来)             │
│   职责：I/O + 平台协议；把入站信息包成 Envelope 交给终端；        │
│         把终端决策翻译成平台动作。不做业务判断。                 │
│   **定位（2026-11-21 用户定）：QQ / B站 / 桌宠不是 core 的内置表面，  │
│   而是「附属外部插件」——瘦身的另一半就是把它们从 core 里拆出去，     │
│   与第三方扩展同级，只通过 §5 只读契约与 core 交互。**              │
└───────────────┬─────────────────────────────▲─────────────────┘
                │ Envelope 入站                 │ 决策/只读快照出站
                ▼                               │
┌───────────────────────────────────────────────────────────────┐
│ Layer 1  决策终端 Terminal = queryCore（core 的自主判断中间端）  │
│   · 统一入口：任何信息 → 产出「心里的倾向」                       │
│   · 最小决策常开（affect）；完整决策（predict/liking/schema）灰度  │
│   · 纯函数、零 IO、只读；每条结论带来源+置信度，可审计            │
│   · 输出 decision 是倾向不是命令（P4）                           │
└───────────────┬───────────────────────────────────────────────┘
                │ 只读
                ▼
┌───────────────────────────────────────────────────────────────┐
│ Layer 0  状态层 Core State（唯一真相 + 唯一写者）                 │
│   memory-card（宿主独占写）│ 身份对齐 │ 人格卡 │ 目的状态 │ 配置     │
│   三份配置不制造第二份真相；cookie 永不回显；写前备份             │
└───────────────────────────────────────────────────────────────┘

            命令总线 Command Bus（横向贯穿）
  core 定义动词 → 子插件注册 handler → core 统一鉴权 + 记账 + 回执
  （指令从 core 出发，现 dispatch.js 是其雏形）

            脑线 Brainline（Phase 2 新建 = 感时记忆流，Python v18 §26 SENSORY）
  入站：各方面（应用 / 系统 / 环境 / 她自己的内部状态……）的事件
        → perceive(raw) → appraise（情绪评估）→ 情景 / 好感   ── 先「处理」再入流
        → 存入脑线（带 sanitizeText 闸门 + 角色化字段）——处理后的带权事件流
  出站：她的回话 / 动作 / 决策倾向 也是事件，**同样回流进脑线**
        → 成为后续「事件 → 感时记忆 + 情境 → 决定事情」的情境的一部分
  · 每条事件带 salience / V⁺V⁻ / A / I / 好感 / 情境（大范围、低精度，滚动窗口约 3 天（~72h，超出时间跨度逐出；另按条数上限防膨胀——两个维度都限，2026-11-21 用户 m01633 定））
  · 相当于「脑的前端」（用户 2026-11-21 定）；perceive 是入口函数，Envelope 是产物
  · 事件有唯一 id 定义「同一轮」；入站与出站是同一道流；范围不只有应用（2026-11-21 用户定）

            记忆多层（Python v18 §20 工作记忆 + §26 短时记忆流，用户 2026-11-21 定方向）
    原始事件 → 处理(perceive + appraise + 情景 + 好感) → 感时记忆「脑线」(大范围、带权)
            → 注意门控 attention(五因子，首版) → 短时记忆 WM =「上下文本身」(高精度，不新建)
            → consolidate(扫脑线 salience，非扫上下文) → 长期记忆「记忆卡」／ 输出动作
    · 七因子 = 显著性 + 流新异 + 情绪共振 + 情景 + 好感 + 威胁优先 + 启动效应
      —— 脑线首版只做前五因子（威胁优先·启动效应留待检索回路接通后补，见 §2.3/§4.4）
      （Python 权重 W_ATTN_BASE .5 / STREAM .3 / MOOD .2 / CTX .15 / LIKE .15 / THREAT .1 / PRIME .1）
    · 第三层「永久记住」forever（用户 m01730 定）：与短/长期并列的独立存储
      —— 不受脑线 3 天窗口、不受记忆卡衰减；她可主动忘掉（显式操作 + 审计）。详见 docs/BRAINLINE-SKELETON.md §3
    · 长内容走生成式概括（异步 gist：接入前面的变量 + 她的情绪滤镜重述），非机械抽句；条数上限仍 2000
```

### 3.1 关键设计选择：**终端是 core 的一部分，不是可选外挂**

现有 `queryCore` 默认 `enabled:false`，只在 bridge 唤醒时「可以选择」调用。
用户明确要「无论什么信息进来 core 拥有决策能力」——因此终端升级为**所有入站信息的必经之路**：

- 每个 surface 的入站消息/事件，先包的 `Envelope`，再调终端；
- 终端分两档输出（见 §4.2）：**最小决策常开**（语气/显著性，零成本）、**完整决策灰度开**；
- 「关」只关完整决策的**注入**（不进提示词），不再关终端本身——终端始终是 core 的判断入口。

这样既满足 P2（永远有决策能力），又不冒然把 12 个 shadow 模块一次性点火（P6）。

---

## 4. 终端详细设计（本次重点）

### 4.1 统一输入信封 Envelope

```js
{
  surface: 'qq' | 'bili' | 'pet' | 'ext:<id>',  // 信息来源
  kind:    'message' | 'event' | 'command' | 'signal',
  venue:   'public' | 'semi-public' | 'private',
  who:     '<平台内稳定ID>',   // QQ号/mid/桌宠会话；不传昵称（会变）
  relation: 0|1|2|3|4,        // 好感档位，用于场地过滤
  text:    '原始文本',
  context: { /* 平台附加上下文：话题、引用、是否@、额度状态… */ },
  ts:      1700000000000,
}
```

终端负责把 Envelope 解包成现有纯函数需要的 `{message, context, card, config}`——
**不改写任何已有纯函数**，只加一层适配（兼容在途的 `queryCore` v4）。

### 4.2 两档决策

| 档 | 包含 | 默认 | 成本 | 产出方式（Q9 拍板后的口径） |
|---|---|---|---|---|
| 最小决策 | affect 语气判定 + 显著性门控（待补 perceive/salience） | **常开** | 零模型调用 | **内部产出，不注入提示词**——任何信息进来 core 都有一份判断，但她不被动收到 |
| 完整决策 | 场地过滤 + 图式 + 好感 + 情绪预测 + 决策倾向 + 浮上来旧事 | 灰度开 | 纯函数，毫秒级 | **v1 = 自动注入** `corePromptBlock`（点火形态）；**v2 = 追加只读工具** `core_query` 供按需取用 |
| 她决策层（拍板新增） | 她在回合内自主决定：听不听 core 的倾向、听多少、怎么表达 | 常开 | 零额外成本 | **最终决定权在她**；core 只给倾向与依据（P4）。v1 里体现为「不是必须照做」，v2 才到她主动选择看不看 |

输出仍沿用 `queryCore` 的只读结构（version/message/affect/memories/schemas/prediction/decision/liking/meta），
新增 `envelope` 回显与 `decisionSource`（哪些模块参与了判断），便于审计。

### 4.2.1 她决策层（2026-11-20 拍板新增）

终端的产出是**内部状态，不自动进提示词**。在其上再加一层，让「最后拿主意」这件事归她：

- **她在回合内自主取用**：需要时主动查 core 的倾向（只读接口 / 工具），自行决定听不听、听多少；
- **最终决定权在她**：core 只给倾向与依据，不替她做决定（P4「数据是引导不是锁」）；
- **表面层不代替她判断**：表面只负责把她的决定变成平台动作。

于是分层是：`core 判断（内部产出） → 她决策（自主取用） → 表面执行`。
「最小决策常开」保证了**无论什么信息进来，core 始终有判断能力**；
「内部产出 + 她取用」保证了**判断不会替她说话**。

> **⚠ 本小节原先与 §4.3 / 现实接线自相矛盾，已由 Q9 拍板解决（见 §4.2.2）。**
> 另一会话把 `corePromptBlock` 接成**每次唤醒自动注入**（`src/bridge.js:16114`），
> 即「被动收到」而非「自主取用」。Q9 把本节拆成 v1/v2 两阶段落地：
> **v1 承认自动注入是点火形态**，「自主取用」是 v2 的目标，不再与 v1 并列描述。

### 4.2.2 取用机制：两段走（Q9，2026-11-21 拍板）

**为什么必须拆两段**：自动注入与自主取用不是「同一件事的两种说法」，它们对她的影响方向相反——
注入是**每轮都给她一个预设倾向**，取用是**她想要才有一个倾向**。同时写进设计稿等于没定。
但「直接上自主取用」也不现实：她可能根本不调用，那 core 就白算了，而且没有任何对照数据。

> 用户补充（2026-11-21）：「她可能压根不调用」这个担心其实站不住——**这套系统的初衷就是
> 「事件 → 情绪记忆 + 当时的情境 → 据此决定事情」**（emotion_memory_system §8 检索 → §14
> predict_affect / decide 的回路）。在理想形态里「取用」不是她的一次显式调用，而是管线的自然环节。
> 两段走是**工程落差**的过渡桥：她今天跑在聊天 harness 里、没有常驻内循环，「每一念」只有一次
> prompt 组装，所以取用必须先显式化成注入/工具，再靠要件 1 的信息流把它退化回「读自己的脑线」。

| 阶段 | 机制 | 她看到的 | 成本 | 能回答的问题 |
|---|---|---|---|---|
| v1 | 每轮自动注入 `corePromptBlock`（现状） | 「心里的倾向…判断用，不是必须照做」 | 每轮 +≤400 token，零额外延迟（schema 修复后 3.6ms） | 注入后行为有没有变好、有没有被带偏 |
| v2 | 追加只读工具 `core_query`，她按需调 | 什么都不被动收到；想要时自己查 | 工具 schema 常驻一点 token；调用一次 = 一次终端计算 | 她到底会不会主动要这份判断 |

**v2 落地要件**（不定这些，v2 就是一句空话）：
1. **上下文从哪来**：她的终端里建一条「脑线」（= 感时记忆流，Python v18 §26 SENSORY），
   各方面的事件经 perceive → appraise → 情景/好感「处理后」入流，而不是各自拼各自的上下文。
   这就是 Python §18 `perceive(raw)` 的正式位置：`perceive` 是脑线的入口函数，Envelope 是产物。
   **两个上下文**（用户 2026-11-21 定）：感时记忆「脑线」（大范围、带权重）+ 短时记忆
   「上下文窗口本身」（高精度、决定留什么/做什么）——短时记忆不新建，是 DSH 的 context。
   四大要件里这一条是**地基**——没有脑线，「同一轮」「同一语境」就没有定义。
2. **必须回当前这一轮的结论**：corePromptLine 每轮已算过一遍，工具应回同一轮的 `out`
   （按会话 key 存一份本轮只读快照），否则重复计算且两次结果可能不一致。
   「同一轮」在脑线里自然成立（事件 id 唯一），不需要额外对齐。
3. **不许返回原文**：工具输出沿用 v2 观测口径——记忆只给数值形状与梗概，不吐记忆卡原文。
   **脑线只比工具更危险，不比工具更安全**：信息流里躺着所有应用的原文，所以脑线的**内部存储**
   必须带与 shadow 相同的闸门（`sanitizeText` + 角色化字段），而不是只在出口挡一次。
4. **撤回开关**：`core.promptInject` 独立控制自动注入，v2 稳定后可单独关掉注入、只留工具，
   不必回滚整个 core。开关粒度必须能分场地——**群聊注入与私聊注入是两个风险等级**，不能一刀切。
5. **第三层「永久记住」**（用户 m01730 定）：除短期脑线、长期记忆卡外，增一条 `forever` 存储——
   她决定永远记住一件事，不受两窗的逐出/衰减影响，且她可主动忘掉（显式操作 + 审计）。
   它与「她心里改变这句话」同源：异步 gist 是主观重述，最极端的落点就是「这条我要一直记着」。
   与脑线 recent() 分开渲染进提示词。接口与落盘见 docs/BRAINLINE-SKELETON.md §3。

**v1 的观察指标**（补 §10 灰度第二段，回应评审⑦「shadow 只看决策质量」）：
点火后需要一段**行为观察期**，对比「注入前 vs 注入后」——回话长度、主动发起率、回避/趋近话术占比、
被主人纠正的次数。shadow 永远回答不了这个，因为 shadow 不注入。

### 4.3 与提示词的接线

- 复用 `corePromptBlock(out)`（已在途接线验证）；
- 最小决策可产出一句话气象（可选注入），完整决策产出「心里的倾向」块；
- 两者都带「判断用、不是必须照做、别念出来」——守住 P4。

> **现实位置**（2026-11-21 查证）：`src/bridge.js:16114` `const coreLine = corePromptLine(key, lastMsgRouteText, st);`
> 位于 `buildWakePromptV2` 内，与 affect / memoryCard / recall-rerank 并列拼进唤醒提示词。
> **每轮必然调用**，不给她「用不用」的选择。Q9 若定 v1=自动注入，本节即为 v1 的正式描述。

### 4.4 补齐缺口（按价值排序，只挑两个进 v1）

1. **perceive + appraise + 感时记忆「脑线」+ attention 门控**（Python v18 §18·§20·§26）：
   新增 `src/perceive.js`（perceive + salience，Python §18）与 `src/brainline.js`（感时记忆流 +
   attention 门控，Python §26）。链路 = 原始事件 → perceive → appraise（情绪）→ 情景/好感
   → 入脑线（带权事件流）→ attention 五因子筛（显著性 + 流新异 + 情绪共振 + 情景 + 好感）→
   短时记忆 = 上下文窗口（不新建）。
   **定位升级（2026-11-21 用户定）**：脑线是「感时记忆」= 处理后的带权事件流；短时记忆 =
   上下文本身；两者是「两个上下文」。attention 是脑线到上下文的出口筛，决定「留下什么」。
   **七因子砍成五因子的取舍（2026-11-21 定，见 §2.3 结论）**：末两因子（威胁优先 + 启动效应）
   不在脑线首版。理由：`prime_res` 依赖「上一回合检索了啥」，但检索回路还没接通＝无源；
   `threat_res` 要另开一条「提防」通路，而当前三个表面（QQ/B站/桌宠）没有真实安全胁迫场景。
   两者都等「检索回路」这一步之后再补，脑线首版只做五因子、接口预留七维权重槽位。
2. **峰终 + W_FLOOR + advance**（Python §4/§22/§23）：在 `forgetting-curve.js` 增补，
   与 `segment-curve.js` 的 clarity 归属保持分离（沿用现有「不双头写同一字段」约定）。
3. 工作记忆 / 联想跳跃 / 情绪冲动 / 威胁优先·启动：留实验区，不进 v1。
   另：§27 三机制（效价翻转 / 闪光灯 / 睡眠巩固）**不属实验区**，明确立项、排在 Phase 2 之后——
   效价翻转与闪光灯挂记忆卡 ingest，睡眠巩固是独立的「休眠判断 + 巩固」机制（见 §2.3 结论、§11 Q11）。

---

## 5. Core 契约（只读 API，版本化）

把 `ExtensionHost.createApi()` 的现状，收敛成正式的 `coreecho` 契约，
通过 `ctx.get('coreecho')` 暴露（子插件/表面层只能拿到这个）：

```js
ctx.get('coreecho') = {
  version: '1.0.0',
  terminal: {
    decide(envelope) -> Decision,        // 唯一决策入口（§4）
  },
  memory: {
    read(query) -> Record[],             // 只读快照，永不暴露写句柄
    subscribe(event, handler) -> dispose // 订阅变化，不直接改
  },
  align:  { read() -> Alignment },       // 只读
  config: { getSafe() -> Sanitized },     // 脱敏后的配置
  command:{ register(verb, handler) -> dispose }, // 向命令总线注册
  // 明确【不提供】：writeMemory / setConfig / rawState —— 写统一走宿主
};
```

- 契约带 `version`，破坏性改动必须升主版本；
- 每个方法只读或订阅；**没有写通道**（P3）；
- 参考现有 `PlatformRegistry.require()` 的能力声明，子插件声明 `capabilities`，
  超范围调用直接拒绝并给出可行动错误（对齐 AGENTS §1.7 失败可见）。

---

## 6. 瘦身与迁移顺序（按风险，不搞大爆炸）

> 原则：先固化契约，再拆低风险；`bridge.js` 最后动，每步都有测试守门。
> 当前工作区的在途接线（另一会话）是 Phase 0 的输入，不覆盖、不并线。

| Phase | 做什么 | 收益 | 风险 | 回滚 | 守门测试 |
|---|---|---|---|---|---|
| 0 契约固化 | 定义 §5 契约 + §4 Envelope；`queryCore` 加 envelope 适配（兼容 v4） | 边界清晰，后续可并行 | 低 | 纯新增 | `test-core-wiring.mjs` + 新 `test-core-contract.mjs` |
| 1 拆设置后端 | `lib/index.js` 按 tab 拆 `lib/settings/{qq,bili,memory,...}.js` | 4429 行 → 多个小文件，最安全切口 | 低 | 每 tab 独立回退 | `test-client-contract` / `test-admin-config-api` |
| 2 脑线 + perceive | 建感时记忆「脑线」（各方面事件经 perceive+appraise 处理后入流，入站与出站同一道、**滚动窗口 ~3 天**、存储带闸门）+ 五因子 attention 门控（脑线 → 短时记忆=上下文的出口筛，首版砍掉威胁·启动，见 §2.3）；**短时记忆不新建（=上下文本身，2026-11-21 用户定）**；峰终/W_FLOOR 增补进 forgetting-curve | **脑的前端立起来**——「同一轮」有定义、事件有唯一 id、两个上下文分界清楚 | 中（行为变化） | 配置关即回退 | 各模块单测 + `test-core-wiring` + 脑线闸门金丝雀 |
| 3 表面薄化（= 拆成附属插件） | QQ/B站/桌宠从 core 拆出，成为「附属外部插件」：从脑线读事件 → 调终端 → 执行动作，只走 §5 只读契约 | 表面不再长判断逻辑；**瘦身的另一半**（2026-11-21 用户定） | 中 | 逐插件回退 | `test-bridge-status` / `test-bili-automation` |
| 4 命令总线 | `dispatch.js` 升成命令注册表；指令从 core 出发 | P3/P4 架构化保证 | 中 | 保留旧 dispatch 双轨 | `test-dispatch*` |
| 5 拆 bridge | 最后拆 `bridge.js`（约 1.9 万行），按 §7.1 三波切 | 还清最大的债 | **高** | 必须 VM harness 逐步守 | `test:audit` + `test:regressions` + harness + 行为对照黄金样本（`test:golden-wake`） |

**每 Phase 独立 case 文档 + 独立提交（AGENTS §1.6/§1.9）；发布与编辑分离，设计稿阶段不碰版本号。**

**Phase 2 进展（2026-11-21）**：前半已落地并接线——`src/perceive.js`（§18 四因子）+ `src/brainline.js`（§26 感时记忆流：五因子 attention、3 天滚动窗口 + 条数上限双维逐出、按角色分文件、seed 导入、生成式概括 `gist` 字段留槽）+ 宿主适配 `plugins/coreecho/lib/core-brainline-host.js`（挂在记忆卡 `onIngested` 上，**不碰 `src/bridge.js`**）。全部默认 `enabled:false`，线上行为零变化。未接：gist 异步补判（`src/gist.js` 已备好，缺后台循环）、forever 层（`src/forever.js` 纯能力，缺宿主 API）、§27 三机制（`src/memory-consolidation.js` 纯函数，缺 ingest/维护期挂点）。见 `docs/cases/2026-11-21-brainline-trio.md`、`2026-11-21-gist-async.md`、`2026-11-21-memory-consolidation.md`、`2026-11-21-brainline-wiring.md`。

**Phase 2 为什么重排（2026-11-21 用户定）**：原计划 Phase 2 只是「点亮记忆」（perceive/salience + 峰终/W_FLOOR），但用户把「脑线」定为 Q9 要件 1 的地基后，perceive 从「待补缺口」升级为**脑线的入口函数**——所有应用的事件先入脑线、经 perceive 打成 Envelope、再分流。因此 Phase 2 的第一块砖是**建脑线**，perceive 是它的入口，峰终/W_FLOOR 是同期的记忆增补。脑线不立，Phase 3 的「表面从脑线读事件」就没有来源。

**§27 三机制排在 Phase 2 之后（2026-11-21 用户 m01618 定，Q11）**：效价翻转（`encode_with_update`）与闪光灯（`encode_flashbulb`）挂记忆卡 ingest，健身巩固（`sleep_consolidate`）是独立机制——休眠判断 + 离线重放 + 情绪剥离。三者与脑线同属「记忆增补」组，但脑线是它们的输入来源（感时记忆→长期记忆的 consolidate 通道），所以顺序上先立脑线、再挂这三块。具体 Phase 编号待开工时在 §6 细化，不塞进 Phase 2 一次性背。

---

## 7. 风险登记（开工前先认账）

| 风险 | 触发 | 缓解 |
|---|---|---|
| 与在途接线冲突 | 另一会话正在改 bridge/core-terminal | 只写文档；Phase 0 等其提交并读 HANDOFF 后再动 |
| 点火改变线上行为 | 12 模块从 shadow 转启用 | 逐模块灰度、配置可一键关、真数据校准（沿用 liking 分母防御的做法） |
| 拆分引入双头写 | 表面层偷偷写 memory | 契约不给写句柄（§5），host 独占写 |
| 附属插件化后写路径失控 | QQ/B站/桌宠拆成外部插件后，各自直接调宿主写 API（2026-11-21 用户定方向） | 附属插件与第三方同级，只走 §5 只读契约；**写统一走宿主入口**，插件端只发「事件」不写记忆 |
| 隐私降级 | 迁移中绕过脱敏/白名单 | P5 + 迁移前后各跑一次 `test-privacy` / `test:audit` |
| 大爆炸失败 | 一次拆太多 | P6 + 每 Phase 可独立回退；收益不佳就停（ROADMAP 守则 3） |

### 7.1 bridge.js 拆解策略（Q7，2026-11-21 定向）

**前提**：不引入构建/打包步骤（与「零依赖、单文件可读」冲突）；纯手工按职责切；对外 facade 不动——SnowLuma 与 VM harness 看到的还是同一个 `src/bridge.js`。

**目录**：抽出的模块放 `src/bridge/` 子目录（用户拍板），与 `src/core-terminal.js` 平级语义。

**三波切法（风险递增）**：

1. **第一波 · 依赖注入块**（最安全，✅ 已完成 2026-11-21）：`corePromptLine` + `appendCoreShadow` 抽成 `src/bridge/core-line.js`。
   验收：`test-core-wiring.mjs` 的 VM harness 绿 + `test:golden-wake` 6 场景逐字一致 + 新增 `test:core-line` 模块单测 10 条。
   **⚠ 落地时纠正了本节的原始判断**：原文写这两个函数「已是独立函数、不依赖 bridge 内部状态、纯函数块、harness 原样跑绿不用改」——**不成立**。`corePromptLine` 实际依赖 12+ 个 bridge 私有函数（`readUnifiedMemorySettings`/`readMemoryCardForRecall`/`selectVisibleRecords`/`personRelations`/`personFocusV2`/`appendBridgeLog`/`log` 等）+ `cfg.ownerQQ` + `COREECHO_DIR`/`fs`/`path` + 可变闭包 `coreFailAt`。所以采用**依赖注入工厂**：`createCoreLine(deps)`，模块零 import、零全局读取，bridge.js 只留一行构造，VM harness 加一行 `...coreLineModule` context 注入（harness 会整段删掉 bridge 顶层 import，不注入就 ReferenceError）。这条纠正对第二波同样适用——「先提状态再抽」的顺序不是可选优化，是硬约束。

2. **第二波 · 状态块**（要先提状态）：门控 / 鱼群 / token 防爆破。
   验收：harness 绿 + shadow 金丝雀扩展 + `test:golden-guards` 4 场景副作用快照逐字一致。

   **⚠ 落地前核实，本节原始假设不成立**（同第一波）：原文写「判定逻辑内联、先收拢成 `bridgeState`、抽成输入 `(bridgeState, msg)` 输出 `{allow, reason}` 的纯函数」——**错**。纯判定逻辑早就在独立模块：`src/fish-guard.js` / `src/token-guard.js` / `src/token-budget.js` / `src/attend-gate.js`。bridge.js 里剩下的是**带副作用的编排胶水**（写 `st.fishGuard` + `saveSocialV2State()` 落盘、`gateEvents.record()` 审计、占 `st.tokenTurnSent`、`appendAttendShadow()` 写影子档），依赖 12+ bridge 私有函数 + 4 个共享 Map/闭包（`fishChatWindows` / `fishGroupNames` / `perGroupCostCache` / `lastLearnerBudgetLogAt`）+ 服务实例。所以：
   - **不造 `bridgeState` 上帝对象**（硬收拢 20+ 散落依赖违反 P6）；改为把「提状态」落实为依赖注入工厂 `createGuards(deps)` 的**显式依赖清单**——共享 Map/闭包注入引用而非搬走（`fishGroupNames` 还被 `groupNameForMemory`:17102 用、不能连定义搬）。
   - **前置安全网已补（2026-11-21）**：`scripts/golden-guards.mjs` 抓 `st` + 落盘文件的副作用快照，4 场景（鱼群拦截 / 管理员豁免 / token 唤醒额度 / token 发送额度），假时钟 + UUID/ISO 规范化；负向验证通过（改 `cooldownMs` 一行→漂移+exit 1）。**没有这道门就动 guards 等于裸奔**——golden-wake 只比提示词文本，抓不到任何副作用回归。详见 `docs/cases/2026-11-21-golden-guards.md`。
   - **本体抽取已评估并决定跳过（2026-11-21，用户拍板）**。收益账：bridge.js 18374 行，待搬胶水 460 行 = **2.5%**；而「判定逻辑抽成纯函数」这个目标早已由 `fish-guard.js`(270) + `token-guard.js`(131) + `token-budget.js`(421) + `attend-gate.js`(123) + `wake-policy.js`(33) = **978 行纯模块**达成——bridge 里剩的 460 行不含任何判定逻辑，全是「把结论写到状态/审计/落盘」的编排胶水。抽它是**假解耦**：抽完 `guards.foo()` 只是把 `foo()` 换个前缀，却要注入 20+ 依赖 + 4 个共享可变状态（其中 `fishGroupNames` 被 `groupNameForMemory` 用、`fishChatWindows` 被 :17504 用，必须注入引用不能搬定义）+ 跨 3 个作用域改调用点（main 闭包 / 顶层函数 / HTTP 路由 6 处 + 8 处审计）。风险不对称：漏注入属运行时 undefined，只有跑到那条路径才暴露，`golden-guards` 守不住。对比第一波 `core-line`（依赖全是只读查询、抽完可独立单测）性质完全不同。**结论：安全网的价值已经拿到（它能抓 fish-guard/token-guard 的副作用回归），本体不再拆**。若将来真要动 bridge 主链，第二波遗留的共享状态仍是难点，届时优先考虑「只抽只读子集」而非全量搬。
3. **第三波 · 主链**（留 facade，最后动）：`buildWakePromptV2` 本身不动，把它的零件（affectLine / coreLine / memoryCardLine / recallLine）逐个抽成 `src/bridge/prompt-*.js`，每抽一个零件一个 commit、harness 绿一次再抽下一个。全部抽完后主链只剩「调用零件 + 拼接」。

**四层验证**：
- ① VM harness（现有，`test-core-wiring.mjs`）——主验收；
- ② 金丝雀（现有，`test-core-shadow.mjs` ⑨ 扩展）——防行为代码混进纯函数模块；
- ③ **行为对照黄金样本（已落地 2026-11-21）**——`scripts/golden-wake.mjs` + `scripts/golden/wake-prompt.json`（6 场景，固定 config + 固定消息 + 固定 memoryCard → `buildWakePromptV2` 输出，逐字 diff；规范化仅抹随机的 agentToken）。抽之前 `npm run test:golden-wake` 录基线，抽之后 diff；漂移即回归信号。负向验证已通过（改源码一行，6 场景全部报漂移）。详见 `docs/cases/2026-11-21-golden-wake-sample.md`。
- ④ **副作用黄金样本（已落地 2026-11-21）**——`scripts/golden-guards.mjs` + `scripts/golden/guards-side-effects.json`（4 场景，抓 `st` + 落盘文件如 `gate-events.jsonl` / `social-v2.json` 的副作用快照；假时钟 + UUID/ISO 规范化）。补 ③ 的盲区：门控/鱼群/token 的副作用不进提示词文本，③ 抓不到。负向验证已通过（改 `cooldownMs` 一行→漂移+exit 1）。详见 `docs/cases/2026-11-21-golden-guards.md`。**第二波动 guards 前必须先过这道门**。
- **③④ 的隐含前提：harness 必须与线上数据隔离。** 2026-11-21 夜里发现 ③ 一直随线上真实数据漂移——`bridge.js` 的 `CHARACTER_ROOT_FOR_DIGEST()` 读 `process.env.USERPROFILE` 兜底真实目录，而 harness 只桩了 `DSH_HOME`，于是「【昨天】/房间/日记」段读的是线上真文件；真实 daily digest 一落盘，6 场景齐报漂移而代码没动。修法：harness 的 process 桩补 `USERPROFILE → temp/home`，角色目录下的活数据（digest / 日记）一律**夹具化**补回覆盖。详见 `docs/cases/2026-11-21-golden-wake-hermetic.md`。**以后往任何黄金样本加场景，先问「它读的每一个路径是不是都在 temp 里」。**

**节奏**：第一波 ✅ 已完成（依赖注入工厂 + harness 注入 + 黄金样本 + 模块单测，见 `docs/cases/2026-11-21-bridge-core-line.md`）；第二波——前置安全网 ✅ 已完成（副作用黄金样本，见 `docs/cases/2026-11-21-golden-guards.md`），本体抽取经收益评估后**决定跳过**（判定逻辑早已独立、剩余是 2.5% 副作用胶水、假解耦，详见上文）；第三波等 facade 模式被验证无感后逐零件推进。

---

## 8. 验收标准（怎么算成功）

- **M-A**：任何 surface 的入站信息都能拿到终端决策（最小决策常开）；
- **M-B**：外围插件拿不到任何 core 写通道（契约审查 + 测试）；
- **M-C**：`lib/index.js` 拆完且 `npm test` 全绿；
- **M-D**：至少 2 个情绪模块灰度启用并经真数据校准；
- **M-E**：指令经命令总线从 core 出发，回执记账可查；
- **M-F**：全程 `test-privacy` + `test:audit` 不降级。

---

## 9. 评审结论（2026-11-20 用户拍板）

| # | 议题 | 结论 |
|---|---|---|
| 1 | 终端「常开」的边界 | **最小决策只内部产出，不注入提示词**；并**再加一层「她决策层」**——core 给倾向，最终由她自己决定（见 §4.2 / §4.2.1）。 |
| 2 | Phase 顺序 | **先契约，再逐个启用**（即 §6 的 Phase 0 → 1 → 2 → 3 → 4 → 5 顺序）。 |
| 3 | 补缺口范围 | **只补 perceive/salience + 峰终**；工作记忆 / 联想跳跃 / 情绪冲动留实验区，不进 v1。 |
| 4 | 子插件承载形式 | **用现有 `ExtensionHost`**（进程内 manifest 插件）；先验证契约，再考虑独立 bundle。 |

> 本次拍板只覆盖以上四点，其余仍按本稿执行。落地顺序见 §6，从 **Phase 0（契约固化）** 开工。
> 契约与行为变化落地后，需同步更新 `ROADMAP.md` 与 `HANDOFF.md`（AGENTS §1.6/§1.8）。

### 9.1 Phase 0 的既有抓手（调研结论，2026-11-20）

`docs/cases/2026-11-20-cross-plugin-mechanism.md` 已固化跨插件调用三通道：

- **Cordis Service**：`ctx.get(name)`，需对方 `ctx.provide`；
- **Host 工具**：`ctx.tools.get(name)` + `definition.execute(args, exec)`；
- **MCP 工具**：同上（`mcp__server__tool` 也在 `ctx.tools` 里）。

**关键事实：coreecho 自己目前没有 `ctx.provide`（`lib/index.js` 只有 `ctx.get`）。**
所以 §5 契约的第一步就是——把 core 作为只读 Service `ctx.provide('coreecho', …)` 暴露出去；
外部拿到的只能是 §5 列出的只读方法，**没有任何写通道**（P3）。

---

## 10. 灰度点火（shadow → enabled 的翻转门槛）

> 用户 2026-11-21 拍板：**先 shadow 观察，再点火**。影子模式（`memoryCard.core.shadow:true`）只记不注入——
> 引擎在真实数据上跑，但不改任何线上行为。数据看够了、四条验收都满足，才把 `shadow:true` 翻成 `enabled:true`。

### 10.1 两态语义

| 配置 | 行为 | 用途 |
|---|---|---|
| `core.shadow: true`（默认） | queryCore 照跑、结果写 `~/.dsh/coreecho/core-shadow.jsonl`，**不进提示词** | 观察真实分布，零行为变化 |
| `core.enabled: true`（点火） | 结果经 `corePromptBlock` 注入唤醒提示词 | 让决策倾向真正影响她 |
| `core.telemetry: true`（点火时可加） | 注入**同时**多写一行影子（`mode:'fire'`） | 行为观察期要拿决策分布对照回话 |

两态**不是**「差别只在记录还是注入」（2026-12-06 实测纠正，原文如此写是错的）：

- shadow 档在 `src/bridge/core-line.js:92-95` **强制**把子引擎全开（venueGate / predict / schema / liking 全 `{enabled:true}`）；
- fire 档走同一文件的 `sub()`：**没显式配就是 `{enabled:false}`**。
- 所以「只把 `shadow:true` 改成 `enabled:true`」会让 `decision` 恒为 `null`，注入块只剩图式。
  点火必须同时写全子引擎，见 §10.3 的 2026-12-06 补记。

### 10.2 观测工具

- `npm run core:shadow:report`（`scripts/summarize-core-shadow.mjs`，2026-11-21 统一后的唯一汇总脚本）：只读汇总
  shadow 分布——场地 / 语气 / 决策倾向 / 情绪预测统计 / 记忆可见率 / 脱敏丢弃原因，并按 §10.3 四条自动打勾。
  兼容统一前的历史行格式（见 §10.5）。旧 `scripts/core-shadow-report.mjs` 已被本脚本取代。
- 失败日志：bridge.log 里搜 `[core-wiring]`（corePromptLine 节流日志，60s 一条）。

### 10.3 翻转点火的四条条件（全部满足才 enabled=true）

> 阈值是初版（2026-11-21 定），按一周实测分布回头校准。
> 2026-11-22 校正一次：C3 从「脱敏丢弃率 ≤1%」改回本表原本的**异常率**口径。
> 丢弃（`textDropped`）是隐私闸门按设计工作，不是故障——大面积丢弃说明阈值偏紧，
> 是**回头看阈值**的信号，不该拦住点火；report 里它降为报告项，>5% 时给提示。

| # | 条件 | 门槛（初版） | 怎么查 |
|---|---|---|---|
| C1 | **覆盖充分** | shadow 记录 ≥ **500 条**，覆盖 ≥ **2 种场地**（semi-public 群聊 + private 私聊），时间跨度 ≥ **7 天** | report 的 C1 行 |
| C2 | **决策有区分度** | decision 出现 ≥ **2 种**取值（趋近/回避/观望不是恒单一值），语气非 neutral ≥ **10%** | report 的 C2 行 |
| C3 | **低故障率** | 解析失败率 < **1%**，且 bridge.log 观察期内 `[core-wiring]` 失败 ≤ **2 次** | report 的 C3 行 + 日志 |
| C4 | **决策合理**（人工） | 抽样 **20 条**，decision 与 message 语义匹配率 ≥ **90%**（无明显误判：负面消息判「趋近」、亲昵判「回避」等） | report 的 C4 样本 |

> 2026-12-06 第二次校正（C2 拆成两半看）：C2 里的「语气非 neutral ≥ 10%」测的是 **`core/affect.js` 的 `TONE_TABLES`**
> （两字词记 2 分、`bestScore < 2` 判 neutral），由 `affectPromptLine` **独立注入**，点火只翻 `memoryCard.core`、不动这张词表 ——
> 拿它拦点火等于拿 A 系统的指标拦 B 系统。实测 869 条里非 neutral 仅 2.5%（22/869）。
> 因此 C2 **只保留「decision 出现 ≥ 2 种取值」作为门禁**（实测 3 种），语气一项降为报告项；词表本身的调优另案。

> **2026-12-06 用户指令提前点火（m00648）**：「把 coreecho 没点火的配置打开，设计稿里是互相影响的，那些关了反而测不出真实情况，
> 开始在进行测试」。**这不是四条门禁通过后点火**——实况是 C1 过（878 条 / 双场地 / 15 天）、C3 过（解析失败 0）、
> C2 只剩「decision ≥2 种取值」（过，3 种；语气项已按上文降为报告项）、**C4 人工抽样 20 条约 13/20，不到 90%**
> （根因是 `decide()` 只比 Vp/Vn 大小、不看幅度，零证据那层已按 `2026-12-06-core-evidence-gate.md` 修掉，微弱情绪那层未修）。
> 取舍：先用真实链路跑起来，把 C4 的判定搬到**点火后的真实数据**上做，而不是在 shadow 期无限等。
> 因此 §10.3 的四条在本轮**转为点火后观察指标**；回退随时可用：`memoryCard.core` 改回 `{ shadow: true }`。详见
> [`docs/cases/2026-12-06-core-ignition.md`](cases/2026-12-06-core-ignition.md)。
>
> 同一指令下**实际改动的 11 个键**（点火的真实形态，⚠️ 只写 `enabled` 一项不够，理由见 §10.1 的纠正）：
> `memoryCard.core` 全量（含 `affect`/`venueGate`/`predict{topK:3,minSimilarity:0.15}`/`schema`/`liking`/`telemetry`）、
> `cognition.enabled`、`tier.enabled`、`emotionWeight` 的 `fade/satiation/peakEnd/spacing/recharge` 五项、
> `rerank.purpose.enabled`、新增 `memoryCard.brainline`、`core.wakeRhythm.shadow`→`false`。

> **2026-12-06 第三次校正（两条“开了但不算数”的键，用户 m01017 批准）**：
> ① `memoryCard.cognition.enabled=true` **并没有注入**——`cognition-line.js:95-97` 的 `shadow = cfg.shadow !== false` 把 fire 档拿住了，
> 实测 `context-telemetry-bridge.jsonl` 里 `cognitionChars` 一直是 0。改 `shadow:false` 后同一条遥测变成 **72 字符**
> （16:38:01 的 backlog 唤醒），提示词里出现【认知】块；回退就是 `shadow:true`。
> ② `memoryCard.tier.enabled=true` 只挂在**渲染层**（`core/memory-card.js:4568` 消费 `runtimeSharing.recordFilter`），
> 终端的 `selectVisibleRecords` 只传 `{ownerPrivateKey}`；且 `memoryCard.tier` 的默认窗口有**两套值**
> （`src/memory-orchestration.js` 写死 `activeMinW:1.0`，`src/memory-tier.js` 的 `DEFAULT_TIER_CONFIG` 是 `0.5`），
> 于是 7 天窗口实际只放行 358/2594（13.8%）。本批：默认值统一取 `DEFAULT_TIER_CONFIG`，
> 配置改 `{activeDays:30, activeMinW:0.5}`（实测放行 2530/2594 = 97.5%），终端**暂不接**过滤，
> 只把 `poolTotal/poolActive` 记进 fire 遥测（首行 81/81）。下一轮看这两个数再决定要不要把 tier 接进终端。
> 详见 [`docs/cases/2026-12-06-cognition-tier-pool.md`](cases/2026-12-06-cognition-tier-pool.md)。

**翻转动作**：`~/.dsh/coreecho/config.json` 的 `memoryCard.core` 从 `{ shadow: true }` 改成
`{ enabled: true, affect: true, venueGate: { enabled: true }, predict: { enabled: true, topK: 3, minSimilarity: 0.15 }, schema: { enabled: true }, liking: { enabled: true } }`（改前备份）。
翻转后仍需回头校准阈值，尤其 C1 的 500 条 / C2 的 10% 这两个拍脑袋值。

### 10.4 点火后的持续约束

- 点火是**可一键回退**的：`enabled:true` → `shadow:true` 即回到只记不注入；
- 注入内容带「判断用、不是必须照做、别念出来」（§4.3 / P4），决策始终是倾向不是命令；
- 每新增一个子引擎（如补的 perceive/salience），都要先过 §10.3 的四条，再放开。

### 10.4.1 点火后的行为观察期（Q9 v1 配套，2026-11-21 补）

> 来源：评审⑦——§10.3 四条**全是决策质量维度**，回答不了「注入后她的行为会不会变好」。
> shadow 永远回答不了这个，因为 shadow 不注入。所以点火不是终点，是第二段观察的起点。

点火后单开一段**行为观察期**，与 shadow 观察期并列、不合并：

| 对比项 | 怎么取数 |
|---|---|
| 回话长度（均值 / 中位 / 分布） | 点火前后各取等量真实回话 |
| 主动发起率（没人 @ 也开口的比例） | 桥接唤醒原因分类 |
| 趋近 / 回避话术占比 | 与 shadow 的 decision 分布对照，看「心里想的」与「嘴上说的」是否一致 |

> 取数前提（2026-12-06 补）：fire 路径**原本一行不落**，点火当天起就统计不出决策分布。
> 于是加 `memoryCard.core.telemetry: true`——注入的同一条决策上多写一行影子，带 `mode:'fire'`
> 与 shadow 行区分（默认 `false`，不配就零行为变化）。写入失败只记 `[core-wiring]`，不影响注入。
> 注意：`/api/debug/prompt` 探针也走同一函数，会落 fire 行 —— 统计时按时间戳排除探针那几条。
| 被主人纠正次数 | 主人显式纠偏的轮次 |

**回退判据**：若行为观察期出现「回话被决策块带偏」（明显趋近/回避话术机械化、主人纠正变多），
先把 `enabled:true` 翻回 `shadow:true`，再查是 corePromptBlock 措辞太硬还是预测本身不准——
不要靠改提示词硬压，那会掩盖真实问题。

---

## 11. 待拍板清单（阻塞项与非阻塞项）

> 记账规则（2026-11-21 用户定）：**需要用户拍板的事一律先记进本表，不阻塞推进**。
> 表里 `阻塞` 列写「是」的，才必须等用户；其余按最保守默认先做，事后可改。

| # | 事项 | 背景 / 为什么需要拍板 | 保守默认（未经确认就这么做） | 阻塞 |
|---|---|---|---|---|
| Q1 | `queryCore` 何时从 `enabled:false` 改成默认开 | 用户要「任何信息进来 core 都有判断」，但点亮会改变线上行为；另有一批模块仍是 `shadow:true` | **已拍板（2026-11-21 用户 m00567）：先 shadow 跑一段时间观察，不直接点火**。实现见下方 §10.3 | 已决 |
| Q2 | 峰终 / W_FLOOR / fading affect 三选几进 v1 | §4.4 只拍板「补 perceive/salience + 峰终」；W_FLOOR 与逐标签消退（`LABEL_G` 细化）未明确 | 只做 perceive/salience + 峰终；W_FLOOR 与 LABEL_G 细化留 §4.4 第 3 类（实验区） | 否 |
| Q3 | `ExtensionHost.createApi()` 收窄后，已有扩展若用了写通道怎么办 | 目前没有第三方扩展在用，但 `memory`/`align`/`bridge` 裸句柄与 `config.set` 一旦移除是**破坏性变更** | 先加只读门面并存旧句柄，同时打 deprecation 日志；一个版本后再删 | 否 |
| Q4 | 记忆卡写路径怎么收敛 | ~~内部写路径要不要收归宿主独占~~ → **已被用户重新定义（2026-11-21）：QQ / B站 / 桌宠做成附属外部插件，本身就是瘦身的一部分**（§3 Layer 2、§6 Phase 3）。它们与第三方扩展同级，只走 §5 只读契约；写统一走宿主入口，插件端只发事件、不写记忆 | 按附属插件化方向推进：内部写路径不单独收敛，随 Phase 3 拆出时一并切到只读契约 | 否 |
| Q5 | `ctx.provide('coreecho', …)` 用哪个 Service 名 | `ctx.get('coreecho')` 与插件名同名，若未来有扩展也叫 coreecho 会撞名 | 用 `'coreecho'`；撞名风险记入 §7 风险表 | 否 |
| Q6 | 拆 `lib/index.js`（4429 行）时按 tab 还是按平台切 | §6 写的是按 tab；但 QQ/B站 有共用状态，按平台切可能更少跨文件耦合 | 按 tab（§6 原方案），每 tab 独立提交、独立回退 | 否 |
| Q7 | `bridge.js`（约 1.8 万行）拆解策略 | 纯手工拆风险高；引入构建步骤与「零依赖、单文件可读」的现状冲突 | **已定向（2026-11-21）**：不引入构建步骤；放 `src/bridge/` 子目录，三波切——第一波纯函数块（**已落地**，`core-line.js` 依赖注入工厂）→ 第二波状态块（前置安全网已落地 `golden-guards`；本体经收益评估**决定跳过**——判定逻辑早已独立、剩余 2.5% 是不含判定的副作用胶水，抽了是假解耦）→ 第三波主链（`buildWakePromptV2` 的零件逐个抽成 `prompt-*.js`，facade 对外接口不动）。守门 = 现有 VM harness + shadow 金丝雀扩展 + **行为对照黄金样本（已落地 `test:golden-wake`，6 场景逐字 diff）** + **副作用黄金样本（已落地 `test:golden-guards`，4 场景）**。详见 §7.1 | 是（Phase 5 开工前） |
| Q8 | `memoryCard.schema.enabled` 要不要开 | schema 延迟修复（`9fd776a`）让终端复用 `card.schemas`，但**真实卡里 `schemas` 恒为空**：`refreshSchemas` 只在 `memoryCard.schema.enabled===true` 的维护期跑，而生产配置里它是空。bridge shadow 强制开的 `schema:{enabled:true}` 只管终端那一层，跟维护期落盘是两套独立 config key——所以旧数据里的 7 个「图式」是现场算的内存态、从不落盘，注入块永远读不到 | 不开（保持现状）：`source:'card'` 诚实返回空，绝不做「空则回退 live」兜底——那会让延迟在真实环境永远 1.3s，等于没修。要图式真正有值，需单独拍板开 `memoryCard.schema.enabled` 并先量维护期聚类成本 | 是（影响 shadow 数据里 schemaCount 是否恒 0） |
| Q9 | 她决策层的「取用」怎么落地 | §4.2.1「内部产出 + 自主取用」与 §4.3 / 现实（`src/bridge.js:16114` 每轮 `corePromptLine` 注入）原先矛盾——注入是每轮给预设倾向，取用是她想要才有 | **已拍板（m01292「按你意思」）：两段走。** v1 = 自动注入（现状，便宜、可观察、改配置即回滚）；v2 = 追加只读工具 `core_query`，与注入**并存一期**后再决定是否撤注入。落地四要件见 §4.2.2。**注：本次拍板只定设计稿，未改运行时代码、未点火、未重启桥接** | 已解决 |
| Q10 | §26 七因子 attention 做几因子、§28 威胁·启动何时补 | v18 比 v15 多了 §26 短时记忆流 + §28 威胁优先·启动；脑线首版全做七因子会把「提防」通路和「最近检索啥」这两个尚无真实源的空因子也建起来 | **已决（m01589「你说了算」授权，此部分用户未再纠正）**：脑线首版只做五因子（显著性·流新异·情绪共振·情景·好感），接口预留七维权重槽；§28 暂缓——prime 等检索回路接通、threat 等真实安全场景 | 已解决 |
| Q11 | §27 效价翻转 / 闪光灯 / 睡眠巩固 是核心机制还是探索层 | 我初判「暂缓、拆三宿主不立项」，用户 m01618 纠正：三个都是核心机制——尤其睡眠巩固是「判断要不要休眠 / 活跃度控制」，不是衰减配角；闪光灯是「每个信息权重不一样」的落地；效价翻转防矛盾副本 | **已决（用户 m01618 纠正）**：三个机制立项、排在 Phase 2 之后。效价翻转→记忆卡 ingest；闪光灯→ingest 标记 + 差异化衰减；睡眠巩固→独立机制（休眠判断 + 离线重放 + 情绪剥离）。见 §2.3 结论 | 已解决 |
| Q12 | 长内容压缩是机械抽句还是生成式概括 | 我初版 §2.4 写成「首2+高光+末2+等距补满」的机械截取；用户 m01730 纠正：「让她几句话内概括，可以接入前面的变量，让她心里改变这句话」——要的是概括+主观重述，不是截断 | **已决（用户 m01730）**：原文保底入流（text、硬截 400）、**异步 gist** 生成式概括（接入近邻事件/情绪/好感/情境变量，经她的滤镜重述），失败则 gist 空、原文照在。条数上限仍 2000 | 已解决 |
| Q13 | 要不要「永远记住一件事」的独立能力 | 原「常驻种子区」只是 seed 豁免时间逐出，用户 m01730 升级为独立功能：「让她可以永远记住一件事，不受短、长记忆影响，她也可以选择忘掉」 | **已决（用户 m01730）**：新增第三层 `forever`（`characters/<id>/memory/forever.jsonl`），不受脑线 3 天窗口 + 不受记忆卡衰减；`forgetForever(id)` 显式删除并记审计；晋升必须显式决策，不自动提升。见 BRAINLINE-SKELETON.md §3 | 已解决 |

### 11.1 测试守则（2026-11-21 用户定，刚性）

> **沙盒先绿，再实测。** 任何改动必须先在本地离线测试套件（`node scripts/test-*.mjs`）跑绿，
> 才允许进入真实 DSH / QQ / B站 环境实测；不允许「直接上线上看反应」。
>
> 落地方式：每个 Phase 的 case 文档「验证」段必须分开写 **沙盒** 与 **实测** 两栏，
> 沙盒栏给出命令与结果，实测栏若未做必须显式写「未做」。

### 11.2 新工作树复现清单（给下一个从 worktree 开工的人）

`.gitignore` 排除了 `node_modules/` 与 `config.json`，所以新建 worktree 直接跑审计会得到一片假失败：

1. `New-Item -ItemType Junction -Path ..\<wt>\node_modules -Target C:\Users\Muxi\coreecho\node_modules`
2. `Copy-Item C:\Users\Muxi\coreecho\config.json ..\<wt>\`
3. `git check-ignore -v config.json` 复核（应命中 `.gitignore:7`）

### 10.5 shadow 落地点（2026-11-21 统一后，以此为准）

用户拍板（m00903）「按照我们现在的吧」：两套并行实现合并成**一处写、脱敏、带门禁**。

- **唯一观测点**：`src/bridge.js` 的 `corePromptLine`（真实唤醒节拍——她真的被叫醒要说话时算一遍），
  shadow 分支只做 `appendCoreShadow(coreShadowRecord(...))` 然后 `return ''`，绝不注入 prompt。
  早期挂在「记忆摄取 tick」的第二套观测链已退役：那个节拍记的是没人看的决策，且两套写同一文件口径会混。
- **脱敏口径**（`src/core-terminal.js` 的 `coreShadowRecord` v2）：
  - `message` 先过 `sanitizeText(maxChars:200)`，严重命中（手机号/密码/私聊话题）整条不留，只记 `textDropped` 原因；
  - `memories[]` 只留 `{valence, weight, confidence}` 数值形状，**不带 `text`**（截断不等于脱敏）；
  - `liking.target` 是纯数字（QQ 号）时落 `'[编号]'`。
- **汇总**：`npm run core:shadow:report`（`scripts/summarize-core-shadow.mjs`）兼容三种历史行格式
  （`bridge-legacy` 无 v 字段 / `observer-v1` / `v2`，识别靠字段特征不靠版本号），并对旧格式明文给警告。
- **门禁**：脚本按 §10.3 的 C1–C4 自动打勾，没全过就明确输出「继续观察，别点火」。
- **生效条件**：观测代码在 `src/bridge.js`，改动后**必须重启 QQ 桥接**（桥接只在启动时加载代码）；
  配置 `memoryCard.core.shadow` 每次现读，改配置本身不用重启。

## 12. 唤醒节律（attend 门规，2026-12-05 定稿）

> 归属：§2.3 表「§7 场地/检索门控 → `venue-gate.js` + `attend-gate.js`」、§27c 注「attend-gate 的 fatigue 只是单轮权重，非完整节律」、`docs/RISK_REGISTER.md` R21「安静时段 + 每日上限」——三处都只登记了模块或缓解手段，**没有任何一处规定行为语义**。本节把它补成契约。
> 实现：**`core/wake-rhythm.js`（核心层，纯函数）**；配置 `core.wakeRhythm`（`~/.dsh/coreecho/config.json`）；载体适配在 `src/bridge.js` 的 `sendWakePromptV2`（只喂上下文 + 执行拦）。`src/attend-gate.js` 是它的薄壳转出，旧名字保留一版。本节是**契约**；与代码不一致处见 §12.4，按偏差表改，不改本节。

> **2026-12-06 归属修正**：本节落地时把配置写在 `socialV2.attendGate`、面板挂在 QQ 扩展页——那是把核心的规矩塞进了一个平台插件。核心是全局层：节律的判据、配置、面板都归核心，载体（QQ / B站 / 桌宠）只是「喂上下文 + 执行拦」的适配器。

### 12.1 分数构成（谁影响「该不该醒」）

| 因子 | 权重 | 输入含义 |
| --- | --- | --- |
| `direct` | 0.40 | 被直接点名：@、私聊、引用、拍一拍、叫到名字 |
| `noteworthy` | 0.20 | 消息本身值得接（内容判断，不是「有人在说话」） |
| `owner` | 0.10 | 这条来自主人 |
| `gap` | 0.10 | 距上次唤醒的时长，按 `gapRefMinutes`（默认 10 分钟）饱和到 1 |
| `quota` | 0.15 | 当日额度余量；**只有配了 `maxWakesPerDay` 才参与**，没配则恒为 0 |
| `tick` | 0.15 | **只有定时器类 reason 给分**：`backlog` / `replyCheck` / `proactiveCheck` |
| `fatigue` | −0.20 | 疲劳惩罚（单轮权重，不是节律） |

三档判定：`p ≥ actAt` → **act**；`p ≥ dropBelow` → **maybe**；否则 **quiet**。默认 `actAt 0.40 / dropBelow 0.10`。

### 12.2 三条不可协商的规则

**规则 1 · 定时器不算信号。**
`tick` 的上限设计值是 0.15，`gap` 满分 0.10，两者相加 0.25 < `actAt` 0.40 —— 定时器只能把唤醒推到 **maybe**，**永远不能靠自己把 `p` 推过 act 线**。「到点了」不是理由，「有人找我 / 内容值得接」才是。

**规则 2 · 静音优先于配额。**
`quietHours` 命中时**无条件拦**（`enforceReasons` 或 `quietHours.also` 里的 reason），不经过 hour/day 配额判断。理由：深夜里最需要安静，而配额是按「已经拦了多少」消耗的，若先判配额，白天密集拦截会把额度烧光、深夜反而全放行——这与静音的目的正好相反。

**规则 3 · 配额是「放出上限」，不是「拦截上限」。**
语义：**每天最多放行 N 次低价值定时唤醒，其余全部拦**。不允许出现「拦满 N 次后一律放行」的形态——那种语义等于「越吵越拦不住」。

配套一条防连锁静默的保护：距上次真正醒来 `< minGapMinutesForEnforce`（默认 2 分钟）时**不拦**。

### 12.3 硬触发豁免（任何档位、任何配额都放行）

`direct` / `owner` 为真时永不拦截。落到具体入口：群里 @ 或点名、私聊、引用回复、拍一拍、主人说话。`noteworthy`（内容值得接）同样不拦——它属于「有信号」，只是权重比 `direct` 低。

### 12.4 与实现的一致性检查

判定顺序必须固定为：

```
enforce 关？ → 放行
无信号（direct/owner/noteworthy 都假）且 verdict ≠ act 吗？ → 否则放行
reason 在 enforceReasons 或命中静音？ → 否则放行
刚醒过（< minGap）？ → 放行
静音命中？ → 拦（不看配额）
今日放出数已达上限？ → 拦
否则拦
```

### 12.5 观测（怎么知道它工作）

| 现象 | 在哪看 |
| --- | --- |
| 建议（影子） | `state/attend-shadow.jsonl`：`p / verdict / factors / inputs / actual.{blocked,blockReason}` |
| 真拦 | `state/bridge.log` 的 `[wake-rhythm] 跳过唤醒 …`（2026-12-06 前叫 `[attend]`，跨时间查要 `\[attend\]\|\[wake-rhythm\]`） |
| 数据字段 | 影子行里的 `actual.blockReason` 仍是 `attend-backlog:quiet` / `attend-quiet-hours` 这串**历史命名**——改它要迁移 1442 行已落盘样本，回放脚本也按它解析，故只改日志前缀、不动数据 |
| 回放 | `node scripts/attend-replay.mjs --since 2026-12-01`（含「真门投影」段） |
| 单测 | `scripts/test-attend-gate.mjs`（16）、`scripts/test-attend-enforce.mjs`（12）、`scripts/test-attend-replay.mjs`（10） |

**面板入口**（2026-12-06 上移）：**「心智」页 → 唤醒节律卡片**（`PurposeTab` 里的 `WakeRhythmCard`），字段落统一配置 `~/.dsh/coreecho/config.json` 的 `core.wakeRhythm.*`：真门开关、被接管的原因、夜间静音（开关 + 起止小时）、每小时/每天放出上限、刚醒 N 分钟不拦。改完需重启桥接（桥接只在启动时读一次配置，统一配置按 mtime+size 缓存）。

### 12.6 现状偏差（2026-12-05 21:28 线上配置 + 3 天合成流量模拟）

模拟口径：389 个唤醒事件（白天密、夜里稀），状态机按「被拦 = 真的没醒，`lastWakeAt` 不动」推进。配置为 `enforce:true, enforceReasons:['backlog'], enforceBelow:0.25, minGapMinutesForEnforce:2, enforceMaxPerHour:3, enforceMaxPerDay:12, quietHours:null`。

| 偏差 | 现象 | 证据 |
| --- | --- | --- |
| 违反规则 1 | `enforceBelow 0.25` 恰好等于 `tick 0.15 + gap 满分 0.10`，判定是严格小于 → **静默 ≥10 分钟一律放行**，「到点没话找话」拦不住 | 静默 9 分钟 p=0.24 拦；10 / 30 / 120 分钟 p=0.25 全部放行 |
| 违反规则 2 | 配额先判、静音后判 → 白天把 12 次额度烧光后，夜里全放行 | 阈值 0.30 + 夜间静音（23–8）与不带静音的结果**完全一致**：拦 36、夜里醒 9 |
| 违反规则 3 | `enforceMaxPerHour/MaxPerDay` 计的是「已拦次数」，拦满即放行 | 连续 6 次低价值：`拦 拦 拦 → hour-cap → hour-cap → hour-cap` |

阈值扫描（同一批事件，去掉节流看阈值本身）：`below 0.25` 拦 129/389（33%）、`below 0.30` 拦 251/389（64.5%，平均间隔 16→29 分钟、最长静默 215→588 分钟）；带上 3/时 · 12/天 后两种阈值都只剩 36 次（9.3%，被日配额卡住）——**说明当前真正的限流来自配额，不是阈值**。

### 12.7 对齐清单（2026-12-05 23:45 已全部落地）

| # | 改动 | 落地位置 | 结果 |
| --- | --- | --- | --- |
| 1 | 低价值判据改成「无 `direct/owner/noteworthy` 且 `verdict ≠ 'act'`」，`enforceBelow` 降级为只回显的兼容项 | `src/attend-gate.js` `decideAttendEnforcement` | 定时唤醒不论静默多久都进真门，不再有「p 恰好等于门槛就整片放行」的漏洞 |
| 2 | 判定顺序按 §12.4：静音提到配额之前，命中直接拦 | 同上 | 配额放满时夜里仍拦（`backlog@quiet-hours` 优先于 `allow-cap-*`） |
| 3 | 配额改为「放出上限」：`enforceMaxAllowPerHour / enforceMaxAllowPerDay`，计数的是**已放行的低价值唤醒** | `src/attend-gate.js` 归一化 + `src/bridge.js` `st.attendReleaseTimes` | 白天放 3 次/时、12 次/天，其余全拦；旧字段名 `enforceMaxPerHour/MaxPerDay` 兼容映射，被配置时启动告警一次 |
| 4 | 三条规则各补断言 | `scripts/test-attend-enforce.mjs`（11 条） | 定时器不进 act、静音压过配额、放满继续拦 |

对齐后投影（`scripts/attend-replay.mjs --since 2026-11-20`，历史真实影子样本）：**拦 38 条 · 6 天 · 日均 6.3 · 放行低价值 104 条**；判定去向 `verdict-act=862 / reason-not-enforced=254 / just-woke=69`。

> 注：`shadow` 仍是 `true`，所以影子照记；`enforce` 已接管实际行为。要退回「只记不拦」，把 `socialV2.attendGate.enforce` 置 `false` 即可（无需改代码）。
