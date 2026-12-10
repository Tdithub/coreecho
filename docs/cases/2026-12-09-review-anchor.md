# 睡前整理 + 锚点（2026-12-09 用户设计）

> 用户原话：「现在记忆都是机器算给她的，要不给睡前增加一个功能，让她睡前可以给自己整理记忆，
> 那么记忆不再是零碎的了、还是她自己主观的想法、是整齐的（类似一段段上下文）。
> （重新过一遍后的数据还需要按她想法修改吗还是按原来？）
> 这可能会很长、很快就挤满记忆卡，我提议这段记忆是以锚点出现在记忆系统里，
> 只有一个标题，类似超链接打开才能看到上下文。」

## 一、回答「按她想法改还是按原来」

```text
原文层（机器）  不动 —— W/分层/衰减需要细粒度；且它是唯一能回溯的底稿
整理层（她的）  按她想法改，可反复改写 —— 那是她的主观叙述
锚点层          一条标题 + 指向整理稿的引用，注入时只占一行
```

**不能覆盖原文的三个理由：**

1. 一条记忆折叠成一段叙事，衰减与召回就失去依据（W 是对单条算的）；
2. 整理可能记错或美化——模型写叙事会顺手圆场，原文是校验基础；
3. 她应该能改口，但改口要有底稿，否则三个月后「我明明不是这个意思」无从查起。

一句话：**主观层可改，客观层不可改，两层并存，锚点连接。**

## 二、锚点怎么解决「挤满记忆卡」

```text
一个锚点 = 一行标题 ≈ 20 字
100 篇整理 ≈ 2,000 字（对比：现在人格卡一个人就 38,109 字）
整理稿全文（500~2000 字/篇）一个字都不进注入，按需「打开」才取
```

实测（`test-review-anchor`）：100 篇整理稿的锚点合计 **不到 300 字**。

## 三、core 侧机制（`core/review-anchor.js`）

```text
normalizeReviewPage     规整一篇整理稿：标题超 24 字截断；缺 id/标题/正文直接拒
selectReviewAnchors     选本轮注入的锚点（只标题）：默认最多 12 个，新的在前
expandReviewAnchor      「打开」：按需取正文，支持 offset 分段，
                        默认 4000 字 / 硬上限 16000（不会一次倒出整本）
                        —— 展开不受 enabled 限制（她主动要看，不该被开关挡住）
planReviewRetention     超量不给「删」，给「下次整理时合并」的候选
                        （睡觉整理的天然下一步就是把旧的再压一篇）
```

配置默认 `enabled: false`（灰度纪律），预算归 `misc` 块，由 `prompt-budget` 统一分配。

## 三-2、锚点带「冷/暖 + 酸甜苦辣」（2026-12-09 追加）

> 用户原话：「锚点可以加上之前的数据，这样就知道这块记忆到底是冷的还是暖的（类似酸甜苦辣）」
> 没有情感的锚点只是目录；带上滋味，一行标题就能认出「这是甜的」「这是苦的」。

### 滋味怎么算（`summarizeReviewAffect`）

```text
锚点 → page.memberIds → 原文记录（宿主传进来）
warmth = Σ(w·conf·(V⁺−V⁻)·情绪强度) / Σ(w·conf)     ← 与 liking 同口径的加权净效价
再乘时间衰减：45 天半程（久远的事自然凉下来）

flavor = 原始效价方向 × 唤醒度：
  甜  正面（不论强度）
  苦  负面 + 低唤醒（难过、遗憾、心疼）
  辣  负面 + 高唤醒（生气、急了、争执）
  平  |效价| < 0.15（几乎没有方向）

温度标签：暖 > +0.15 ｜ 温 −0.15~+0.15 ｜ 冷 < −0.15
```

### 实测效果

```text
5 篇整理稿的锚点合计 98 字，一眼看得出冷暖：

  · 12-08 和他一起修电脑（暖·甜）
  · 12-07 说到边界那次（冷·苦）
  · 12-06 他加班到很晚（冷·苦）
  · 12-05 那场争执（冷·辣）
  · 12-04 平常的一天（温·平）
```

### 两个有意的区分

```text
① 「变凉」≠「变负面」
   温度随时间衰减（暖 → 温），但 flavor 按原始效价判定：
   过去的事不会因为久远就变成「冷·苦」——变凉不等于变坏。

② 没有成员数据就不带标注
   宁可少一个标签，不假装有感觉（与「没做不假装」同一条纪律）。
   showAffect:false 可关掉标注，只给纯标题。
```

### 可观测

```text
selectReviewAnchors 返回的 used[i].affect = { warmth, flavor, label, count }
→ 桥接可落日志：她的哪些记忆在变凉？哪些一直是「冷·辣」？」
   —— 这是「她记得的事有什么滋味」的第一份数据。
```

## 三-3、注入朦胧、索引具体（2026-12-09 追加）

> 用户问：场景/人物/关系要不要也加上，让标题更具体？还是保持朦胧、完全交给她写？

结论：**注入保持朦胧，检索做全维，标题完全归她。**

```text
不加进注入行的三条理由：
① 朦胧是记忆的真实质感——人回想先浮起模糊印象，不是「12-08 · 私聊 · 主人 · 边界」
② 系统强加会变成「系统的目录」，而锚点是她自己整理的本子
③ 自动推断会错，且错得没处说理；她自己写的，错了也是她的记忆（符合主观记忆定位）

但检索必须全维：她要找「和主人有关的整理」时，光靠标题猜太费劲。
```

实现（三处）：

```text
normalizeReviewPage   加可选 scene / persons / relation——**她写才有，系统不推断**
selectReviewAnchors   加 showMeta（默认 false = 朦胧）；开了才显示，且只显示她写的部分
                      格式：· 12-08 [私聊·主人·伙伴] 关于边界（暖·甜）
memory-find           加 scenes / persons 过滤 —— 只在回溯时用，不影响注入
```

锚点行的分工最终是：**她的字 + 系统的量。**

```text
· 12-08 关于边界（冷·苦）
  └时间   └ 她写的标题    └ 系统算的滋味
她写多具体就多具体（「关于边界」或「和主人聊边界」都行），系统不干预；
滋味是唯一由系统补的——客观底色 + 主观命名，冲突时以她的标题为准。
```

## 三-4、两个「现在不修就会错」的缺口（2026-12-09 已修）

### ① 锚点要独立预算档（原来和 misc 抢）

```text
问题：锚点归 misc，而 misc 上限只有 800 字，里面已经住着
      日签摘要 / 房间清单 / 此刻状态 / 我眼中的自己…
      12 个锚点 ≈ 400 字 → 谁先收集谁占，锚点会随机挤掉别的块（或反过来）

修法：prompt-budget 新增 review 块（weight 0.12 / min 200 / max 1200），
      锚点默认归它 —— 她的整理不再和她别的字互相抢食。
```

### ② 缺「整理稿 → 可检索文档」的适配层

```text
问题：memory-find 要 { kind, text, at, scene, persons }，
      整理稿是 { body, period, memberIds, scene, persons }。
      没有适配层，每个调用方各写一份，漏 at 或 scene 就静默丢过滤能力。

修法：reviewPagesToDocs(pages) —— body→text、at/scene/persons 原样带过去。
      测试钉住：经适配层后能按场景/人物精确筛。
```

## 三-5、整理稿接入认知：只推动，不翻盘（2026-12-09）

> 用户提醒：「认知模型本来就不完全受新记忆影响，情绪本来就是有别的倾向」
> 这正好是 PC 端同一天在做的事：liking 加「证据量置信收缩 net×n/(n+k)」。

### 断链（发现时）

```text
整理稿原来只有两个出口：锚点注入、按需打开。
它没有回头喂认知：buildSchemas / learnFromRecords / buildSelfModel / cognize
吃的全是 memory-card 的原文记录。

结果：她今晚想通「边界不是墙，是约定」，
明天认知图式、知识图、自我认知全都不知道——想通的事等于没想通。
```

### 接法（图式通道，本轮做了）

```text
reviewPagesToSchemas(pages)  →  source:'review' / confidence:0.6 / centroid=她写的标题
mergeReviewSchemas(machine, hers)  →  两组并存按权重合并，不去重同主题
  为什么不去重：原文说「她讨厌被管」，她的整理说「我其实只是怕孤单」——
  两者价值恰在并存。
```

### 关键：分量按「一次整理」算，不按概括了多少条

```text
一次整理即使概括 30 条记忆，weight 也只有 2.1（封顶 2.5）；
机器图式 7 个成员就到 4~10 —— 整理稿永远压不过机器从原文聚出的模式。

weight = base(1.0) + log2(1+成员数) × step(0.25)，封顶 2.5
```

**与 PC 端同一条纪律：**

| 层 | 单条证据的分量 |
| --- | --- |
| 好感（liking） | `net × n/(n+k)`，k=3：1 条证据只给 25% 分量，9 条才给 75% |
| 整理稿（review） | 按「一次整理」计数，封顶 2.5，低于机器图式典型值 |

原则已写进架构文档 **P9 认知惯性**。

### 还没接的两条通道（有意留后）

```text
② 知识图（KG）：learnFromRecords 从叙事抽三元组，需要先定抽取规则
③ 自我认知（self-model）：她整理时的自我变化（「我后来想明白了」）该被跟踪
两者都涉及「从叙事里抽什么」，比图式难，等真机数据再定。
```

## 三-6、锚点的生命周期：会冷、会退后、能复活（2026-12-09 补）

> 用户两问：「锚点会被 W 和时间影响吗，会流到其他分层吗」
> 「不打开就是缩略的标题——但系统知道她看没看吗？」
> 核实结论：原来**都不会、也不知道**。锚点是永生的，且静默被挤出前 12 名。

### 原来的三个问题

```text
① 不受 W —— 它不是记录，没有 I/A/R，硬套 W 是无源之水
② 不分层 —— staging/long/quantum/archive 一个都不进
③ 排序纯按时间 —— 只要她每天整理，第 13 天前的就被静默挤出注入，
   既没归档也没标记：无记录、无理由、无法追溯
```

### 补上的口径：**不看 W，看「她用过没有」**

```text
冷热 = 基础分 × 打开加成 × 时间衰减
  基础分   1.0 + log2(1+成员数)×0.25（封顶 2.5）
  打开加成 1 + 0.5×log2(1+openCount)，封顶 2.5×
  时间衰减 0.5^(距上次打开天数 / 60)

实测（now = 12-09）：
  天天打开的老整理（130 天前写的，昨天还打开过）→ 2.47  ← 排第一
  昨天写的没人看                                  → 0.99
  半年前那次（从没打开）                          → 0.125 → 退后
```

### 两态 + 只降不删

```text
active    进注入的 12 个名额（按冷热排）
archived  不进注入，但**仍在 pages 里**：memory_find 能搜到、expandReviewAnchor 能打开
退后原因可观测：never-opened-cold（从没打开） / cold-after-opens（曾经热过又冷了）
复活：打开一次 → lastOpenedAt 刷新到 now → 冷热立刻回升、重回 active
```

与记忆系统同构：

```text
记忆：降层还能浮起（sunkAt vs lastSeenAt）
锚点：退后还能复活（recordReviewOpen 刷新计时钟）
共同纪律：**退后可以，消失不行**——她的字不能被机器悄悄吞掉。
```

### 接线（bridge 侧）

```text
① 打开锚点时调 recordReviewOpen(page, { now }) 并落盘 openCount/lastOpenedAt
② 注入用 selectReviewAnchors 的 lines（已按冷热排好），archived 计数可观测
③ 检索仍走 memory_find（退后的页同样可达）
```

## 四、和已有东西的关系

```text
· 原文与 W/stage      —— 完全不动，机器层继续算
· memory-find         —— 「打开锚点」复用同一套按原话检索能力
· self-memory         —— 整理稿属于「她自己写的记忆层」（author: 'her'），
                         与日记/自述/房间笔记同族；但它多一个锚点索引
· 每日回顾/digest      —— 现在的回顾产出是「摘要」，整理稿是「叙事」；
                         两者可以并存：摘要是给系统的，叙事是给她自己的
· prompt-budget       —— 锚点走 misc 档，不抢记忆和最近上下文的额度
```

## 五、还需要的接线（bridge/插件侧）

```text
① 睡前整理的工具：review_write(title, body, period?, memberIds?)
   —— 她写整理稿；宿主落盘（建议 <char>/review/YYYY-MM-DD.md + 索引 jsonl）
② 锚点注入：selectReviewAnchors 的行拼进提示词，归 misc 预算档
③ 展开工具：review_open(id, offset?) → expandReviewAnchor 的正文
④ 触发：睡前回顾那一轮提示她「把今天零碎的记忆整理成一段」，而不是让摘要替她写
⑤ 保留策略：planReviewRetention 的 mergeCandidates 在下次整理时提示她合并

⚠️ 整理稿和摘要不要混：摘要是系统派生的（author: 'generated'），
   整理稿是她的（author: 'her'）。两者冲突时以她的为准，但底稿可查。
```

### 五-2、⑤ 之前那一步：候选清单已接（2026-12-10）

```text
原状态：reviewCandidates / renderReviewCandidates 在 core 里躺着，没人调用——
        她整理时要么全写（凑数）、要么不知道有什么可写。

现在（落点见 docs/cases/2026-12-09-handoff-pc-wiring.md §7.5）：
  core   reviewCandidates 增 minChars 门槛，排序 weight → 长度 → 时间
         reviewCandidateMoment({preSleep,config}) 新导出（**取代** reviewCandidateWindowOpen）
         DEFAULT_REVIEW_CONFIG 增 candidateMaxItems / GistChars / MinChars / OnPreSleep
  store  store.candidates({records, config, now, preSleep})：当天 0 点起、只要 staging/long、
         排除已写进整理稿的 memberIds、今天写过就不摆；不是睡前那一刻 → 不摆
  bridge 唤醒提示词里算「此刻是不是睡前这一刻」（preSleepMoment）传给 reviewPromptBlock
         → store.candidates（review.enabled 同一灰度；缓存按 preSleep 分键）

⚠️ 最初写的是「20:00–05:00 的钟点窗口」，2026-12-10 已被纠正（见五-3）：
   钟点是错的判据，已从 core 删掉。
```

### 五-3、为什么候选不该全天摆（2026-12-10 纠正：「睡前」= 每次休眠）

```text
原话（用户，2026-12-10）：
  「纠正一下『睡前』指的是每次休眠（或许写会话后整理更恰当？），不是固定时段，
   也就是说当前会话结束后她可以做一次记忆整理，也可以不整理。」

判据改成什么：
  只认一个事实——此刻是不是睡前那一刻（宿主判断，它是唯一看得见会话状态的地方）：
    · preSleepRestV2(st).canRest === true（对方已明确收尾 / 连续被拒放行）
    · 或 st.preSleepWaitSatisfiedAt > 0 且此后没有新来信（观察窗已满足，这一轮要收尾）
  core 不再读时钟；旧键 candidateFromHour/ToHour 静默忽略（只为旧 config.json 不炸）。
  想手动常驻排查：candidateOnPreSleep: false。

为什么不该全天摆（三条理由，都是「摆错了会变坏」）：
  ① 全天摆 = 每轮都在催她「写点东西」。候选变成待办清单，她会为了交差而凑数，
     整理稿退化成流水账——那正好是这次改造想修掉的东西。
  ② 时间点也是错的判据。她 15:00 聊完想睡，那一刻同样是睡前；21:00 正聊得起劲时
     摆清单反而是打断。所以「不是睡前」不等于「白天」，而是「正在对话中」。
  ③ 候选是**那一刻的原料**，不是常驻任务。摆在睡前一秒，它的语义才是
     「今天还能留什么，你挑」；摆在全天，语义变成「你还没整理」。

摆在哪个提示词里（这是本次最容易接错的一点）：
  唤醒提示词 buildWakePromptV2     ← 醒来那一刻拼的，那时还没睡；preSleep=算出来的（多半 false）
  收尾提醒   buildWakeReminderPromptV2 ← 「你还没收尾」时发，**这里才是真正的睡前那一刻**；preSleep=true
  角色提示   roleHintForMode        ← 只给锚点（qq_get_prompt 那条路），不摆候选
  三处共用 reviewPromptBlock({preSleep})，缓存按 preSleep 分键，互不污染。

代价（认了）：
  · 依赖宿主判断准不准：preSleep 判错，要么该摆没摆（漏一次整理），要么正聊着被插一句
    （打断）。所以判据与 preSleepRestV2 同源，不另写一套；判据抛错时退回保守判断，
    绝不因此弄坏唤醒。
  · 整理可以不做：她跳过清单不写，原文不会删——「不整理」是合法结局，系统不追责。
```

### 五-4、工具注册成功 ≠ 能用：QQ 白名单也要跟着放行（2026-12-10 真机打回）

```text
现象（用户 2026-12-10 09:46 报「还是用不了，据说不在白名单里」）：
  她睡前试了一次整理，回的是一句工具错：
    工具 "review_write" 不在 QQ 桥接白名单内，已拒绝（仅允许 QQ MCP 工具与无害模型侧工具）
  证据：state/tool-calls.jsonl 里两条 ok:false（00:44:13 / 01:45:42，同一句原文）。

为什么「注册了却调不动」：
  registerReview 只管把两支笔挂进 DSH 工具表（plugin.log 09:33:50 那条「已注册」是真的），
  但 QQ 仿真会话还有一层**执行期**硬边界 plugins/coreecho/qq-tool-restrict.mjs：
    SAFE_PREFIXES = mcp__snowluma__ / mcp__snowluma-host__ / mcp__web-search-safe__
    SAFE_EXACT    = ask_user_question / todo_write / coreecho_dispatch / coopanion_send / compress…
  guard() 对不在名单里的工具**一律拒绝**。新工具没进名单 = 一刀没动就交上去的接线。

修法（本轮）：
  把「她自己的记忆/整理本子」整组加进 SAFE_EXACT：
    review_write / review_open / memory_find / read_diary / write_diary / keep_memory / letgo_memory
  放行的理由要写进代码注释（不是「反正要用」）：这些工具**没有路径参数**，落点由宿主锁在
  <char>/memory 内，不执行命令、不碰任意文件 —— 与已在名单里的 compress 同一级别。
  仍然不放宽：本地执行 / 文件访问 / 插件装载 / 无人值守调度一个都没加。

校验：test-qq-tool-restrict-events 增断言（7 个记忆工具必须 undefined，而 review_write_v2 /
read_diary2 这类「长得像」的仍要被拒）—— 以后新增同类工具，白名单没同步就先在测试里红。
```

## 六、验证

```text
test-review-anchor 29/29：
· 默认关不注入 · 100 篇只占 <300 字 · 标题截断与三个拒绝原因
· 按需展开 + 分段 + 硬上限 · 超量给合并候选而非删除 · 端到端（注入无正文、打开才有）
· 候选时机：只认 preSleep，与钟点无关（旧钟点键传了也不复活窗口语义）
test-review-store 17/17：
· 候选三条不做/不摆理由（not-pre-sleep / already-done / 已写过的 id 不推荐）
· 碎句门槛 · since=当天0点 · 缓存与 preSleep 分键的接线断言
test-review-inject 7/7（从提示词反查，防「静默少一段」）：
· 非睡前 roleHint 只有锚点、无候选 · 关着什么都不进
· 睡前那一刻唤醒提示词有候选 · 正聊着不摆候选 · 收尾提醒带候选
test-audit 203/203 · golden-wake 6/6（逐字一致）
test-qq-tool-restrict-events：记忆/整理工具过闸 + 近似名仍被拒（2026-12-10 补）
真机（2026-12-10 10:06:36，白名单放行 + 重启 DSH 之后）：
· tool-calls.jsonl review_write ok:true
· 落盘 <char>/memory/review-pages.json：id rv-202612101006-g7et，标题「等他给我开个口子」，166 字
· 锚点渲染（store.anchors + config.review）：【我整理过的】想细看就说要打开哪一篇（review_open 按标题即可）
  · 12-10 等他给我开个口子
· review_open 按部分标题「口子」命中同一篇，openCount 0 → 1
边界：core 顶层 32 文件 / 机制 29 · rev 20261211-v11
```

## 七、收编到全局端（2026-12-10，用户拨方向后落地）

**用户的一句**（m01533）：`这个目前只在QQ生效吗，应该是全局端的，在其他场景和会话都可以用`。

设计稿 `2026-12-09-diary-positioning.md` §四 的标题本来就是「PC 端要接的」，§七 末条还写了顺序
「日记 → 整理稿锚点」。所以这次不是新需求，是把写在文档里的那半截补上。

**做法（方案 A：section 当唯一来源）**

| 层 | 文件 | 干什么 |
| --- | --- | --- |
| 全局注入 | `plugins/coreecho-plus/host/notes.js`（新） | 注册 `systemPrompt.section`：段名 `coreecho:notes`、`order 1450`、`interpolate:false`、`text` 是函数（每 step 重算）→ 输出「最近两天的日记」+「我整理过的」 |
| 接线 | `plugins/coreecho/lib/register-optional-tools.js` + `lib/index.js` | `registerNotes(ctx,{enabled, log, getReviewConfig})`；配置项 `notes.enabled !== false` 默认开 |
| 桥接让位 | `src/bridge.js` `reviewPromptBlock` / `roleHintForMode` | 锚点（`out.text`）退掉，只留睡前候选；公开日记摘要 `diaryPromptLine()` 不再拼进 QQ 提示词（只留主人私聊那本私密日记） |

**为什么 section 是对的**：`PromptSection.text` 允许函数、agent loop 每个 step 装配时求值 →
天然每轮重算（锚点会随归档/冷热变），不需要桥接那种 3 秒缓存；
`interpolate:false` 是硬要求（她写的字里出现 `{{` 会让**整轮** prompt 组装抛错，见 PITFALLS #166）。

**真机**
- 插件重载后 `plugin.log` 出现 `[notes] 已挂全局段：最近两天的日记 + 整理稿锚点`（10:56:31Z）。
- `scripts/test-notes.mjs` 6/6：顺序（日记在锚点前）、`config` 空 → 锚点整块不出（PITFALLS #167）、
  坏文件不抛、注册参数（name/order/interpolate/text 是函数）、缺服务只记日志。
- `test-review-inject` 7/7（断言从「桥接有锚点」翻成「桥接**不**再有锚点」）、`test-review-store` 17/17、
  `test-diary-md` 9/9、审计 203/203、golden 6 场景重录后逐字通过
  （diff 正好是「【最近两天的日记】整块消失 + 行号后移」两处，无其它漂移）。

## 八、分场景（2026-12-10，用户 m01917「记得我们要分场景」→ m01979 选定方案 A）

**问题**：`systemPrompt.section` 是全局的，但 `AssembleContext` 只有 `{ agent: { id }, scope, signal, modelSelection, toolSet }`
——`scope` 是 `dsh-scope` 的不透明对象（`ScopeKey = object`），从段里**读不出**「我在群里还是在她自己的房间」。

**做法：场景靠登记，不靠猜。** 新增 `plugins/coreecho-plus/lib/prompt-scenes.js`（`<repo>/state/prompt-scenes.json`）：
- 桥接 `ensureSession(key)` 登记 `qq-group / qq-private / qq-owner`（`recordSessionScene`，owner 用 `cfg.ownerQQ` 判）
- `coreecho_dispatch` 用 `activation.childId` 登记 `dispatch`
- 没登记 = `dsh`（她自己的房间）；12 小时 TTL，写之前顺手剔除过期项

**每个场景给什么**（`NOTES_SCENE_RULES`，改这里 = 改她「在哪儿看得见什么」）：

| 场景 | 日记 | 锚点 |
| --- | --- | --- |
| qq-group / qq-private | 2 天、≤420 字 | 不给（群里没人 review_open，白花 token） |
| qq-owner | 2 天、≤600 字 | 给 |
| dsh（本地会话） | 2 天、≤600 字 | 给 |
| dispatch（只读子 agent） | 整段不出 | — |

**踩到的坑（PITFALLS #168）**：`recordSessionScene` 一开始只把 `recordPromptScene(...)` 包在 try 里，
`cfg.ownerQQ` 那行在 try 外面——`test-purpose-wiring` 的沙箱里 `cfg` 不存在，直接抛，
连带 `ensureSession` 失败、全部投递变成 `delivery-failed`（203→202）。**登记辅助函数必须整体 try/catch**。

**验证**：`test-notes` 12/12（新增 6 条：群聊无锚点、主人私聊全量、dispatch 空串、额度两档不同、
登记本 TTL/坏文件、`text(context)` 真按 `agent.id` 认场景）；`test-diary-md` 9/9（守卫改成盯
`NOTES_SCENE_RULES` + `days: rule.diaryDays`）；`test-review-inject` 1/1、`test-review-store` 17/17；
审计 **203/203**；golden 6 场景逐字通过（桥接正文没动）；插件重载见
`[notes] 已挂全局段：… （按场景分：群聊短/无私密锚点，dispatch 不给）`（03:26:30Z），桥接重启 11:27:25。

## 九、QQ 那条路：DSH 的 systemPrompt 段到不了（2026-12-10，用户 m02171 贴出实机提示词）

**看到什么**：主人私聊 `private:2021116102` 的真实提示词里，**没有【最近两天的日记】，也没有【我整理过的】**；
反而有一行 `【昨天】这一天发生了什么（40 字内，具体的人/事，不要空话）。|【用第一人称…】…` ——那是生成器的格式要求。

**两个错，各自独立**：

1. **收编收过头了。** §八 把桥接侧的公开日记退掉、交给 DSH 全局段，但 QQ 的提示词是桥接在
   `src/bridge.js` 里自己拼的字符串（`base = roleLine + … + digestPromptLine() + diaryLine + …`），
   DSH 的 `systemPrompt.section` 只对 DSH 原生会话生效 → QQ 侧整段消失，本地会话却好好的。
   改法：桥接也调**同一个出口** `renderNotes({ memoryDir, reviewConfig, scene, now })`，
   场景按 key 判（`group:`→qq-group，主人私聊→qq-owner，其余私聊→qq-private），拼在 `digestPromptLine()` 之后。
   两处额度只认 `NOTES_SCENE_RULES` 一份，不会各写一套。
2. **模板被当回忆念。** `digests/2026-12-08-daily.json` 的 `line` 存的是写日记的格式要求。`latestDailyLine()`
   原来纯透传，坏行原样进提示词。加判据：`/字内|第三行|旁白视角|不要写|具体的人\/事/` 命中就整条丢弃。

**验证**：`renderNotes` 逐场景真机取数（memoryDir 指向 char-mw5te5m9/memory、review.enabled=true）：
qq-group 336 字、qq-private 336、qq-owner 392（多【我整理过的】·12-10 等他给我开个口子）、dsh 392、dispatch 0 字。
`test-diary-md` 10/10（改写「双向守卫」：桥接必须调 `renderNotes` 且按场景分档；新增「模板垃圾行」守卫）；
`test-notes` 12/12、`test-purpose-wiring` OK、`test-review-store` 17/17、审计 **203/203**、golden 6/6 逐字通过。
桥接重启见 `state/bridge.log` 11:49:51（pid 62896）。

**教训**：一个段「全局」与否，取决于**谁在拼那份 prompt**。桥接自拼的字符串是另一条装配线，
DSH 的 section 覆盖不到；改注入面之前先确认这条路径的拼装函数在哪。
