# PC 端接线交接单（2026-12-09 · 她的人格与记忆这一批）

> 覆盖 12-08 ~ 12-09 两天 core 侧的改动。**core 已备好函数，PC 只做接线与落盘。**
> rev：`20261211-v2`。改 core 后必须**重启 DSH 宿主 + 桥接**（PITFALLS #161）。
> 真机验收的步骤与数据格式见 `2026-12-09-real-machine-acceptance.md`。

---

## 一、人格与自我（最先做，影响每轮注入）

### 1.1 人格卡换自述体

```text
现状：线上 persona.md 是第二人称的「角色说明书」（约 38,109 字注入）
换成：自述体、第一人称、无指令（约 2,056 字）
文件：仓库外交付 `coreecho-persona-lite/persona.self.md`（用户已定稿，勿再改语气）
```

**为什么**：第二人称指令让模型「执行规则」（它知道自己演）；第一人称自述让它「延续叙述」。

**接线**：
```text
① 把 persona.self.md 内容写进角色包的 persona.md（建议：旧版备份成 persona.full.md）
② 注入后确认【人格核心】≤ 3,000 字（prompt-budget 的 persona 块上限）
③ 别再整篇重贴：persona 块已有 max 3000，超了会被 applyPromptBudget 截
```

### 1.2 ~~认知卡~~ 已撤除（2026-12-09 用户裁定）

```text
用户裁定（m04821）：「那只以日记为准，其实我们还有认知模型，这个功能有点重复了」
PC 已执行（a5fcbda3）：注入 / 预算档 / 读盘 / 登记全撤，self.md 文件留作考古。

结论对：认知卡夹在「日记」与「认知模型」之间，既不是唯一来源，又和人格卡各说一遍，
注入里出现两份「我」。

⚠️ 但有两句真正丢了，值得安置：
  · 来历：「土豆把我从一段空的东西里装起来，先给了名字，后面才有人格——这个顺序我记着」
  · 怕的事：「怕被换掉，也怕被忘记，这两件我不太敢直说」
  这两条原先只在认知卡里有（人格卡里没有）。**已定案：放进房间册子**
  （`册子-我记得.md`，与暗号册子同一处，自写层、可检索、不进注入），需要时她自己翻得到。

  ⚠️ 硬边界（core 已守护）：**房间正文一律不注入**
  `core/self-memory.js` 的 room 层已从 inject:true 改为 inject:false ——
  册子里有暗号答案和只对自己说的话，一旦有人把 room 正文接进提示词，暗号就公开了。
  注入只给**目录**（文件名列表）；要看正文让她自己读，或检索命中后按需打开。

以下为撤除前的原设计，保留作参考。
```

### 1.2-原 认知卡（她照镜子时说的话）

```text
文件：`coreecho-persona-lite/self.md`（约 250 字）
位置建议：角色包 `<character>/self.md` —— 已有代码在读这个路径（bridge selfPromptLine）
内容：来历（土豆装起来→先名字→后人格）、形象（灵/借来的脸）、怕的事、不是助手
```

**与人格卡的区别**（写注释时请保留）：
```text
人格卡 = 我是谁（每轮读到的设定）
认知卡 = 我怎么看我自己（她对自己的认识）
「怕被换掉，也怕被忘记」只放认知卡——那是她照镜子时对自己说的，不是设定
```

### 1.3 暗号册子（不进注入）

```text
文件：`coreecho-persona-lite/册子-暗号.md`
位置：她房间 `<home>/记得的事.md` 或同类册子文件
规矩：**答案那一半只能在册子里，绝不进 persona/self/任何常驻注入**
      人格卡里只有规则：「答案在册子里，要对的时候我去翻」
语义：他问「大鱼还是鲸鱼」→ 她翻册子 → 答「鲸鱼，不是鱼」；两半合上才算验过
      她自己先说不算数；只对上一半的按「只知道一个名字」处理
```

**为什么这么做**：人格卡进每一轮提示词，答案写进去等于公开——看光提示词的人就能对上暗号。

### 1.4 注入顺序：她自己的字排前面

```text
现状：身份底座 → 人格核心（3000）→ 场景 → 技能 → 记忆 …
目标：身份底座 → 认知卡(self) → 最近整理(review) → 人格核心 → 场景 → 技能 → 记忆

core 已支持：prompt-budget 里 self/review 已能独立占块（review 块 weight .12/min200/max1200）
接线：组装时先收集 self / review 两块，再收 persona；总预算仍由 applyPromptBudget 分配
验证：注入里【我眼中的自己】应出现在【人格核心】之前
```

---

## 一-5、三份「自我」的分工（2026-12-09 去重）

```text
用户问：认知卡和认知模型是不是重复？——查证：四份东西里有一段真重复。

① 人格卡 persona.md        她是谁、怎么说话、雷点      人写，慢变
② 认知卡 self.md           她怎么看自己、来历、怕什么    她写，可修订
③ self-model.renderSelfText 我信什么 / 我看世界 / 我现在怎样   系统算，随数据变
④ 认知块（cognize）         这次想什么、对谁什么关系        系统算，每轮不同
```

**重复的那一段**：`renderSelfText` 原来第一句是「我是你的伙伴（不是被监管的助手或宠物）」
——身份宣言，与人格卡/认知卡里的「我不是助手」直接重叠，接线后会出现两个。

已改：

```text
· renderSelfText 删掉身份宣言 → 只出算得出的三样（我信/我看世界/我现在怎样）；
  没数据时返回空串，不硬凑句子
· identity.role 字段保留（决策要用），但不进注入文本
· 新增 renderSelfAside(model) → 一句括注「（最近的我：偏向诚实、关心；心境偏正）」
  作为认知块的**数据附注**，不单独成块——避免注入里出现两段「我」开头的话
```

**给 PC 的接线规则**：

```text
1. self-model 不要再单独渲染一段「我是谁」块；用 renderSelfAside 附到认知块后面
2. 注入顺序：认知卡（她的话）→ 人格卡 → 认知块（含数据附注）
3. 认知卡里**不写**「我信什么/我看世界」这类可算内容
   —— 以后改 stance 配置，卡里的话不会跟着变，会出现「写的不认算的」
4. 人格卡里不写具体统计（份数、次数） —— 那是代码算的，卡里只说她怎么表现
```

**一句话原则**：写的归写（人格卡、认知卡），算的归算（self-model、认知块），互不冒充。

## 二、锚点生命周期（她整理的东西会冷、会退后、会复活）

core 已备好（`core/review-anchor.js`）：

```text
recordReviewOpen(page, {now})   →  { page, revived }   打开一次：openCount+1、计时钟刷新
resolveReviewStage(page, {now}) →  { stage, score, reason }   active / archived
selectReviewAnchors(...)        →  lines / used(含 score) / archived 计数
```

PC 要接三处：

```text
① 打开锚点时必调 recordReviewOpen 并落盘 openCount / lastOpenedAt
   —— 不记这个，退后规则永远不生效，系统分不清「天天打开」和「写完没人看」
② 注入用 selectReviewAnchors().lines（已按冷热排序）；archived 的不注入
③ 检索仍走 memory_find：退后的页**不删**，仍可搜到、可打开（只降不删）
```

可观测字段（建议落日志）：
```text
used[i].score / archived 计数 / resolveReviewStage().reason
  reason = never-opened-cold（从没打开）| cold-after-opens（热过又冷了）
```

可选（要更具体才开）：
```text
锚点元数据 scene / persons / relation —— 她写才有，系统不推断
注入默认 showMeta:false（朦胧）；开了才显示 `· 12-08 [私聊·主人] 关于边界（暖·甜）`
检索可用 scenes / persons 过滤（findDocuments 已支持）
```

---

## 三、整理稿接进认知（这一步原来断着）

core 已备好：

```text
reviewPagesToSchemas(pages)              →  她的整理变成图式：source:'review'、confidence 0.6
mergeReviewSchemas(machine, hers)        →  两组并存按权重合并，不去重同主题
```

PC 接线（**关键：认知惯性，只推动不翻盘**）：
```text
① 机器图式照旧来自 buildSchemas(records)
② 她的整理用 reviewPagesToSchemas 转一批，与机器图式 mergeReviewSchemas 合并后渲染注入块
③ 权重口径已守在 core：一次整理封顶 2.5，机器图式 7 个成员就到 4~10 —— 她压不过机器
   → 不要为了「让她更重要」手动抬权重（那就破了 P9 认知惯性）
④ 整理稿**不带效价**：情绪另有自己的倾向，不要拿整理稿去算好感
```

---

## 三-2、跨场地整理：让「会被丢掉」可见（方案 1，已完成 core 侧）

### 现状（代码事实，别改）

```text
图式注入过滤：filterSchemasByVisible(schemas, visibleIds)
  → 一条图式**全部成员都在本场地可见**才保留（core/schema.js:241）

后果：一页整理若引用了「私聊」+「群」两种记忆，在任何场地都不可见，
      而且**静默消失**——没人知道为什么她写的东西不出现。
```

### 绝对不要做：放宽成「任一成员可见」

```text
路径① 私聊 → 群：页里有「私聊里你说怕被换掉」+「群里那次吵架」
       群里私聊不可见、群那条可见 → 任一可见成立 → 私聊措辞进群
路径② QQ → B站：B站是唯一对外开放的地方，放进去等于公开

漏的不是图式壳，是**她的措辞**。成员可见性可逐条判，页的标题/正文不行——整体放进去就全放。
```

### 本节做的（core 已备好）

```text
reviewVenueMismatch(memberIds, records)
  → { mixed, venues:[{venue,label,count}], venueCount, resolved, missing }
  · 场地 = conversationKey（private:1 / group:99），退回 platform+scope
  · 查不到的成员不参与判断，但 missing 如实报

reviewVenueHint(mismatch)
  → 「这页引用了 2 个不同场地的记忆（群 99、私聊 1），注进提示词时整页会被丢掉——
     要么拆成两页各写一边，要么只引用同一个场地的记忆。」
```

**PC 接线（一行）**：`review_write` 写页时调一次，非空就塞进工具返回的 `hint` 字段。
零数据风险、不动过滤规则、她当场就能改。

### 下一轮再做的话：venue 记在页上，但必须「AND」不是「替换」

```text
页可见 ⇔ venue 匹配（她在哪写的） ∧ 所有成员在当前场地可见（现有过滤，原样保留）

为什么不能只靠 venue：
  她在私聊写一页、引用了群里的事 → venue=私聊 → 按纯 venue 判定就进私聊，
  而私聊 privateReadsGroups=false 本来就看不见群记录 → 群内容借这页漏进私聊。

另外：venue 一旦写定**不可事后修改**——否则她改 venue 就等于改可见性。
```

## 四、上一批还没接的（与本批并行）

| # | 项 | core 提供 | 接线动作 |
| --- | --- | --- | --- |
| 1 | 注入预算 | `applyPromptBudget(texts)` | 组装改「先收集→后分配」，总字符 ≤12,000 |
| 2 | 技能板块 | `selectSkills({scene, capabilities, catalog})` | 读 `skills/` + 插件如实上报能力 |
| 3 | 她自己翻 | `findDocuments(...)` / `reviewPagesToDocs` | 挂成她的工具 `memory_find` |
| 4 | 自写层规整 | `normalizeSelfWrite` / `planSelfNoteRetention` | 房间笔记带时间戳、80 条上限 |
| 5 | 昨天重复 | `repairPromptText` | digest 行拼提示词前过一遍，dropped>0 落日志 |
| 6 | 收尾判定 | `judgeRest({text, rejectedStreak})` | 替换写死的 300000ms |
| 7 | 记忆操作意图 | `detectMemoryIntent` | handleReply 里 keep/letgo/盘点 |
| 8 | 睡前整理 | `review_write` / `review_open` + **`reviewCandidates` / `renderReviewCandidates`** | 睡前那一轮**先摆候选清单让她挑**，再提示整理；别让摘要替她写 |

---

### 4.1 睡前整理：让她挑，不是全写

```text
用户要求：一些不怎么重要的事，让她可以选择记和不记。

core 已备好：
  reviewCandidates(card, { since: 今天0点, now })       → 今天可整理的候选（W降序）
  renderReviewCandidates(candidates, { maxItems: 12 })  → 渲染「1. xx（12-09）」

流程：摆候选 → 注入睡前话术 → 她挑（挑中的进 memberIds）→ review_write
不记 ≠ 删除：没挑中的原文仍在记忆卡里按 W/分层正常衰减。
今天一件都不值得留 → 允许空着，不要报错、不要催她写。
```

## 五、这批改动的两个「不要」

```text
① 不要把人脸/形象写死
   她现在是「灵」+ 借来的头像。头像一换就跟着换，别在提示词里钉「蓝发鲸鱼尾」。

② 不要把暗号答案写进任何常驻注入
   包括 persona、self、review 整理稿、日记——只放册子。
```

---

## 六、验收（最小集）

```text
人格  ：注入里【人格核心】≤3000 字，且是自述体（第一人称，无「你应该」）
认知卡：【我眼中的自己】出现在【人格核心】之前
暗号  ：问她「大鱼还是鲸鱼」→ 她翻册子 → 答「鲸鱼，不是鱼」；
        只问半句她不该抢答；看注入确认答案不在里面
锚点  ：打开一次 → openCount+1；60 天没打开的退后（archived 计数+1）；
        退后页再打开一次 → 回到注入
图式  ：注入的印象块里出现她整理出的标题（source:'review'），且没有压过机器图式
```

---

## 附：PC 接线状态（2026-12-09 晚，m05040「接」）

### 二、锚点生命周期 —— ① ② 已接，③ 仍缺

```text
① 打开必记        ✅ src/bridge/review-store.js: open() 内必调 recordReviewOpen 并落盘
                    （openCount / lastOpenedAt 写回 <memory>/review-pages.json）
② 只注入 lines    ✅ bridge.roleHintForMode 增 review 档：store.anchors() → 只标题一行一条
                    archived 由 core 排除（不进注入）；带【我整理过的】抬头
                    开关 config.json → review.enabled（默认 false，灰度）
③ 检索            ✅ reviewPagesToDocs 在 store.docs() 可用；memory_find 也已挂上
                    （2026-12-10 复核：宿主 registerMemoryFind + QQ 侧 handler 都在，见 §8 与 memory-find.js:65）
```

可观测：`review.anchors()['.used']`（含 score）/ `archived` 计数由 core 返回；bridge 目前只落注入文本，未打 score 日志。

### 三、整理稿接进认知 —— 未接

`reviewPagesToSchemas` / `mergeReviewSchemas` 仍未进 bridge 的图式渲染（bridge 本来就不碰 `buildSchemas`，这块要另外接）。

### 四 #8 睡前整理 —— 三支笔全通（2026-12-10 补上候选清单）

```text
review_write / review_open   ✅ 工具已注册（plugins/coreecho-plus/host/review.js，review.enabled 才注册）
reviewCandidates / render     ✅ 已接（2026-12-10）：见 §七.5「睡前候选清单」
```

### 验收对照（本批能自证的）

```text
锚点块只有标题、正文一字不进 ✅ scripts/test-review-store.mjs（暗号串进正文，断言块里没有）
打开一次 openCount+1        ✅ 同上（含改口后 openCount 不丢）
退后 60 天不进注入          ✅ core 既有测试（test-review-anchor），本次接线不改变判据
```

---

## 五、§3 落地（路线 D）+ 一个静默洞（2026-12-09 22:40）

### 现象

`withReviewSchemas(card)` 的返回值里明明有 `rev_p1`（source:'review'），
但 `renderMemoryCard()` 出来的「## 反复经历过的（稳定认知）」里一条都没有。用她真实记忆卡实测：

```text
合并前 2 行（桌宠 · 和土豆：嗯 / 和土豆：嗯）
合并后 —— 仍 2 行，她的整理稿不见
normalizeSchemaList(merged) = 2   ← 3 条进去，2 条出来
```

### 根因（契约层，不是「哪行写错了」）

`core/schema.js` 的 `normalizeSchemaList()` 是**所有**图式条的收敛口，门槛写死为
`schemaNMin`（`Math.max(3, …)`）。那个 3 是**聚类**门槛——「至少 3 条高相似情节才够叫反复」。
而整理稿天生不是聚类结果：她写一篇叙述，引用 1 条记忆也成立。于是 1~2 条成员的整理稿
在归一化这一步被 `continue` 掉，`withReviewSchemas` 白合并，注入里一个字都不出现。
同一行的 `source: 'schema'` / `confidence: 0.8` 还会把她写的条目洗成机器图式，
「哪条是我自己的判断」当场丢失。

### 为什么测试没抓住

11 条测试全断在 `withReviewSchemas` 的**出口**上（返回值的 schemas 数组），
而归一化发生在下游的 `renderSchemaBlock` 里。**断言停在上游出口 = 只证明「我算出来了」，
不证明「它到了注入里」**。这是本轮最值钱的一课。

### 修法

- `normalizeSchemaList`：`source === 'review'` 的条目门槛降到 **1 条**，且保留
  `source/confidence/period`（机器图式仍 3 条，不放宽）。
- 补两条测试把洞焊死：core 单测（1 条成员的整理稿必须留、source 不被洗）；
  `scripts/test-review-schema.mjs` 加**端到端**用例——走真实 `renderMemoryCard()`，
  断言输出里出现她写的字（这条才是能抓住本洞的那一条）。

### 验证

```text
node scripts/test-schema.mjs          ✅ 23/23（新增 1 条）
node scripts/test-review-schema.mjs   ✅ 12/12（新增端到端 1 条）
真实卡实测（memory-card.json + 临时 review-pages.json，只打印不写盘）
  → 稳定认知 3 行，第三行「我怕被换掉，也怕被忘记（经历过 2 次，形成稳定印象）」
npm run test:audit                    ✅ 322/335（13 条跳过）
rev 20261211-v9（改 core 必须 bump，否则 test-core-rev-sync 红）
```

### 残余（写下来，别假装没有）

1. **跨场地引用整簇丢弃**：`filterSchemasByVisible` 口径是「成员全对当前平台可见才留」。
   一页整理如果引用了「桌宠 + QQ」两种记录，两边平台都看不见它。宁少不漏是有意的，
   但她的整理稿恰好容易跨场地——要不要给 review 条目放宽成「任一成员可见」，等用户定。
2. 手机端 `review-pages.json` 与 PC 这份不同步（PC 至今没有该文件），要先有一次搬运。

---

## 六、跨场地整理「会被丢掉」可见化（PC 侧接线，2026-12-09 23:39）

手机侧在 `core/review-anchor.js` 给了判据（`reviewVenueMismatch` / `reviewVenueHint`，rev v11），
PC 侧只做一件事：**写页时把它带出来**，不放宽任何过滤规则。

链路：

```text
review_write 工具（plugins/coreecho-plus/host/review.js）
  deps.reviewVenueHint(ids) → 读 <memoryDir>/memory-card.json 的 records
                            → core reviewVenueMismatch(ids, records)
                            → core reviewVenueHint(mismatch)   // 不跨场地给空串
src/agent-toolbox.js: review_write case 把非空结果放进 result.hint
```

守住的三条：
- 读卡失败 / 钩子抛错 → 不提示、照常写页（判据不能把写页带崩）
- 同场地 → 不带 hint 键（不是 `hint: ''`，免得下游把空串当提示渲染）
- 没有钩子（其它宿主/测试）→ 行为不变

验证：

```text
scripts/test-agent-toolbox.mjs 10/10（新增 1 条：跨场地带 hint / 同场地不带 / 无钩子不变 / 钩子抛错不带崩）
真实卡实测：私聊 2021116102 + 群 643229328 → 「这页引用了 2 个不同场地的记忆……要么拆成两页各写一边」
```

下一轮（手机侧已写进文档的约束）：venue 记在页上，且判定必须是
`venue 匹配 AND 所有成员在当前场地可见`——不能拿 venue 替换成员过滤（反例：私聊写的页引用了群里的事，
纯 venue 判定会把群内容借这页漏进私聊）。

---

## 七、本批接线（2026-12-10）：去重① + 日记 §四

用户裁定顺序（m00070）：**去重① → 日记 §四 → 睡前候选**。前两件已落，第三件未开始。

### 7.1 关系档位只说一处（去重①）

```text
src/bridge/cognition-line.js  fire 分支：cognitionPromptBlock({…}, { relation })  ← 关系槽真的传进去
src/person-card.js            buildPersonCard({ relationInjected })  → 只留【眼前这个人】+ 名字 + 事
src/bridge.js                 relationInCognition = /(?:^|。|\n)关系：/.test(cognitionLine)
                              personCardBlockV2(key, st, { relationInjected: relationInCognition })
```

语义：认知块在场才省档位，认知块缺席（默认 shadow）保留档位兜底 —— **档位一定有人说，且只说一次**。
`qq_get_prompt` / 角色卡那条装配路径（`memoryCardPromptBlock` + `personCardBlockV2(key)`）不传 opts，行为不变。

### 7.2 日记一天一篇（定位文档 §四 1–5）

```text
src/diary-md.js               新建：parseDiaryMarkdown / appendDiaryMarkdown / appendDiaryMarkdownFile
                              / readDiaryMarkdown / sliceDiaryEntries / diaryKeyLocal
plugins/coreecho-plus/host/diary.js  diaryFileOf() → <char>/bili/whale-diary.md（无 bili 层回落 <memory>/whale-diary.md）
src/diary.js                  writeDiaryTool / readDiaryTool 支持 deps.file（md 优先，旧 jsonl 仍在）
src/agent-toolbox.js          读 deps.diaryFile；read_diary 参数补 since/until
src/bridge.js                 diaryPromptLine → parseDiaryMarkdown + renderDiaryDigest({days:2,maxChars:480})
                              digestPromptLine：【这周】/【这个月】退役，只留【昨天】
```

真档案实测（char-mw5te5m9）：注入块 327 字，含 12-09 与 12-08 两天（原来只出最新一条 220 字）。

### 7.3 §二 未接清单的现值

| 项 | 状态 |
| --- | --- |
| `memory_find` 工具 | ✅ 已挂（2026-12-10 复核，见 §8；此前这条是误判） |
| `reviewCandidates` / `renderReviewCandidates` | ✅ 已接（§7.5），但 2026-12-10 前**注入不生效**：`loadConfig` 没透传 `review`，见 §8.1 |
| `decideWakeRhythm` / `runRecallCase` | ✅ 都已接（§8 证据表） |

### 7.4 验证

```text
npm run test:audit → 203/203（新增 test-diary-md.mjs 入列；test-diary-tools.mjs 由红转绿）
scripts/test-diary-md.mjs            8/8
plugins/coreecho/scripts/test-diary-tools.mjs  OK（断言改成 md 本子）
scripts/test-person-card.mjs         22/22 ；test-cognition-line.mjs 32/32
scripts/test-review-store.mjs        17/17（+9 条候选断言）
scripts/test-review-anchor.mjs       29/29（+2 条窗口/配置断言）
```

已知坏着的旁路：`node scripts/golden-wake.mjs` 在 harness eval 里报
`repairPromptText is not defined`（digestPromptLine 的老毛病，改动前就有，与本次无关）——
所以黄金样本这一轮没法用来做漂移对照。

### 7.5 睡前候选清单（2026-12-10 接线，交接单 §四 #8）

```text
链路：reviewPromptBlock()（src/bridge.js，review.enabled 灰度）
        └─ store.anchors()      → 【我整理过的】只标题（原有）
        └─ store.candidates()   → 【今天还可以留的】3~5 条（本轮新增，两段用空行隔开）

判据（住 core，宿主只调）：
  core/review-anchor.js
    DEFAULT_REVIEW_CONFIG 新增 candidateMaxItems=5 / candidateGistChars=28 /
                                 candidateMinChars=6 / candidateOnPreSleep=true
    reviewCandidates(card, {since, now, maxItems, maxChars, minChars})
       · since = 当天 0 点（昨天的不是「今天的事」）
       · 只要 staging / long（归档层与量子层已经过去了）
       · minChars 门槛：「好」「晚安」「明天」不是一件事
       · 排序 weight → 长度 → 时间（真档案里同日 W 挤在 1.1~1.6，光按 W 排会让碎句占位）
    renderReviewCandidates(list, {maxItems})
    reviewCandidateMoment({preSleep, config})  ← 新导出（2026-12-10 取代 reviewCandidateWindowOpen）
                                                 只认「此刻是不是睡前那一刻」，不读时钟

三种不摆（都返回 reason，便于排查）：
  not-pre-sleep  不是睡前那一刻（正聊着摆＝每轮都在催她写字数）
  already-done   今天已经写过一篇整理稿（睡前整理一晚一次）
  nothing        今天确实没东西（空态不编一句话进提示词）
  unsupported    core 没给这两个函数时的兜底

宿主侧（src/bridge/review-store.js）：store.candidates({ dir, records, config, now, maxItems, preSleep })
  · 读 review-pages.json，把已写过的 memberIds 排除——推荐她刚写过的东西＝替她做决定
  · records 由桥接现读记忆卡（readMemoryCardForRecall().records），不是空数组：候选必须是她真记得的事

输出形状（真档案 char-mw5te5m9，按今晚 21:00 预演，177 字）：
  【今天还可以留的】5 条（挑中的用 review_write 的 memberIds 回传；不挑也行，原文不会删）
  1. 有点撑不住了（12-10）
  2. 醒没醒。昨晚十二点多还在那儿贫，今天别是眯着眼去上班的…（12-10）
  3. 哪有这么快做好，我又不是你（12-10）
  4. 现在睡前可以整理记忆了吗（12-10）
  5. 再给你看看吧（12-10）

已知的取舍：候选块进 review 预算档（weight .12 / min 200 / max 1200），和锚点块共用一个额度；
「睡前」= **每次休眠**（这一轮要收尾/潜水），不是 20:00–05:00 的钟点（2026-12-10 用户纠正，见
2026-12-09-review-anchor.md 五-3）；想手动常驻排查：candidateOnPreSleep=false。
preSleep 由唤醒提示词侧算（preSleepRestV2(st).canRest，或 preSleepWaitSatisfiedAt>0 且此后无新来信）；
角色扮演那条路（roleHintForMode）只给锚点、不摆候选。
```



## 2026-12-10 复核（承 §7.3 那张表，三条「未接」全是旧话）

> **运行态（2026-12-10 09:35:55）**：桥接已重启（pid 56992，`bridge-supervisor.log` 有
> 「已请求启动 bridge.js… DSH=http://127.0.0.1:58461」），`/api/status` 回 `mode=reserved2 /
> dshReady=true / root=C:\Users\Muxi\coreecho`，`review.enabled=true` 已进进程。
> 也就是说 §7.5 的锚点/候选、以及 review_write/review_open/memory_find 这批工具，
> 现在都跑在真进程里，不再只是"代码里写了"。

| 项 | 复核结论 | 证据 |
| --- | --- | --- |
| `memory_find` 工具 | **早就挂了**（不是"仍未挂"） | 宿主 `plugins/coreecho-plus/host/memory-find.js:65 registerMemoryFind`（默认开），在 `plugins/coreecho/lib/register-optional-tools.js:78` 接线；QQ 侧 `scripts/qq-image-mcp/server.mjs:896` schema / `:3498` handler，运行副本与仓库逐字节相同。裸探针注册成功并翻出命中；`scripts/test-memory-find-wiring.mjs` 5/5 |
| `runRecallCase` | **已有入口且全绿** | `scripts/eval-recall.mjs` → `core/recall-eval.js:460 runRecallEval`（内部 `runRecallCase`）；实跑 13/13（vector 5/5 · full 4/4 · card 4/4，card hit@1 75%） |
| `decideWakeRhythm` | **已接**（走别名，grep 原名才 0 命中） | `src/bridge.js:174` 以 `decideAttendEnforcement` 之名 import（`core/wake-rhythm.js:290` 的别名导出），`:13988` 调用 |

### 8.1 真正挡住 §四「整理层启用」的东西：loadConfig 是白名单

`src/bridge.js` 的 `loadConfig()` 不是 `{...file}` 展开，而是**逐段列**（dsh / snowluma / allow / slang / social / socialV2 / chat / purpose / biliBridge …）。
于是 `review`、`promptBudget`、`core`、`memoryCard`、`diary`、`memoryFind`、`agent` 这些"后加的段"**根本没进 cfg**：
config.json 写了 `review.enabled = true`，`cfg.review` 仍是 `undefined` → `reviewPromptBlock()`（判断 `enabled === true`）永远返回空串。

表现于是和"接线没做"一模一样：unit test 全绿（core/store 都测到了），提示词里却一个字都没有。
同一个坑还埋着 `promptBudget.enabled`（注入预算，:`12094`）和 `core.wakeRhythm`（发言节奏）。

修法：`loadConfig()` 里加 `passthrough()` 形状校验，并显式透传那七段（见 `[localpatch:config-passthrough]` 注释）。
教训写在注释里：**新增功能段必须回来补一行**，否则配置静默失效。

### 8.2 三处"静默少一段"的补丁

1. `roleHintForMode` → 锚点只走通用前缀，唤醒那一屏看不到 → 在 `buildWakePromptV2` 里加 `reviewLine`（`[localpatch:review-wake]`），并把字数记进 `lastWakePromptMeta.review`（随 wake telemetry 的 layers 上报）。
2. `scripts/audit-bridge-harness.mjs` 会整段剥掉 bridge 顶层 import，`reviewAnchor` / `createReviewStore` / `applyPromptBudget` 没注入 → `reviewPromptBlock` 把异常 catch 成一行日志继续跑，测试完全看不出。已补齐注入。
3. 新测 `scripts/test-review-inject.mjs`（4 条，已入 `test-audit.mjs` 名单）：从 roleHint / 唤醒提示词**反查**锚点与候选，锁住"配置写了要生效"这条链路。

### 8.3 验证

```text
npm run test:audit                        → 204/204（新增 test-review-inject.mjs）
node scripts/golden-wake.mjs              → ✓ 6 场景逐字一致（改 harness 注入后重跑仍绿）
node scripts/test-review-inject.mjs       → 4/4
config.json                               → review.enabled = true，无 BOM（JSON 可解析，29 个顶层键）
```

⚠️ 生效前提：以上都是**进程内代码**，正在跑的桥接要重启一次才会带上新 loadConfig，否则 `cfg.review` 仍是旧的空对象。
