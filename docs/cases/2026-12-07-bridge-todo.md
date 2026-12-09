# Bridge 侧待办清单（开发侧整理，2026-12-07）

> 来源：框架审视 + 本轮 core 层改造的接线需求。每条都核过代码位置（标注「现状」）。
> 分工：以下都在 bridge / cognition-line / purpose 结算（PC 端文件），core 层已把函数备好。
> 优先级：P0 = 闭环真正跑起来必需；P1 = 一致性/可维护性；P2 = 可选。

## P0 · 接线（core 已备好函数，只差调用）

### 1. cognition-line 消费 `out.conclusion`
```text
现状：src/bridge/cognition-line.js 里 grep conclusion 为空；cognitionPromptBlock 只读
      lean / recalled / mood / knowledge
要做：把 out.conclusion.{direction, reason} 渲染进认知引导块（或用它驱动话术）
      → 不用再自己按 purpose switch 解读 lean
core 侧：core/mind-model.js cognize 已对所有 purpose 输出 conclusion
```

### 2. 主动搭话走认知决策链（proactive）
```text
现状：src/bridge.js purposeTick（~10581）selectPurpose → buildPurposePrompt → send，直连
      grep cognizeOutreach 为空
要做：selectPurpose 之后插一步
        const r = cognizeOutreach(selection.candidate, memories, 'owner', { V_cur, stance, kappaLike })
        用 r.direction / r.lean 决定话术方向，再 buildPurposePrompt
core 侧：src/outreach-cognition.js cognizeOutreach()
```

### 3b. 掉层提示注入认知块 + keepMemoryRecord 调用入口（2026-12-07 补）
```text
现状：refreshMemoryStages 的 stamp.notices 已返回掉层提示快照（id/摘要/从哪层到哪层/W），
      bridge 还没消费；keepMemoryRecord 在 core 备好但没调用入口
要做：① maintain 结果里 notices 非空时，注入认知块「你注意到这些事正在变模糊」
      ② 认知层/她本人决定保留时调 keepMemoryRecord(card, id)（W+1、浮回、记账）
      ③ keep 的触发建议走终端（processTerminal 上下文），不要在维护器里自动 keep
```

### 3g. 目的系统负反馈：cooled 判定接线（2026-12-08 ✅ 已接线）
```text
core 已备好 outcome:'cooled'（说了但被晾）三件套：
  · satisfyDrives：对应 need ×0.7、connect/confide ×0.6（比 silent 的 0.85 更疼）
  · goal 置信度 −0.05，连冷 ≥2 → status rejected（这话题主人不爱聊）
  · coolStreak 连击 → planNextFire 退避 ×(1+0.5×streak) 封顶 4 倍；sent 清零

【实现口径（bridge 侧，2026-12-08）】
  · 观察窗：发出后 30 分钟（COOLED_WINDOW_MS）；到点仍无主人回应 → settlePurposeCooled('silent')
  · 单字敷衍：COOLED_TRIVIAL_RE 命中「嗯/哦/噢/啊/额/好/行/ok/收到/知道了/1/666/哈哈…」
    → settlePurposeCooled('owner-dismissive')；别的回应一律算理睬（含回一张图/表情）
  · 判定位置：入站 isOwner && kind==='private' 处调 noteOwnerReplyToPurpose——
    放在 recordMemoryInboxEvent 之前，纯图片/表情也能算理睬，不被准入挡掉
  · 结算时先还原 coolStreak=发送时快照再 applyPurposeOutcome(outcome:'cooled')，
    避免「从发出到结算之间被别的回合改了 streak」
  · state.coolStreak 持久化，重启保留
  · 未做：回复延迟超阈值的冷热分级（先只按三条件里的两条落地，延迟分级留后）

【排程修复】applyPurposeOutcome 尾部原先只有 failed/delivery-failed/interrupted 走 retry，
  cooled 会误落进 15 分钟投递重试；现改为 cooled 交给 planNextFire 的冷落退避。
```

### 3g-2. cooled 的两个联动（2026-12-08 ✅ 已接线）
```text
B（好感）：cooled 结算时调
   noteOutreachFeedback(cognition, cooledFeedbackRecord({ now, coolStreak, topic }))
   → 轻负效价（0.2~0.3）→ 好感 delta 温和为负；tauLike 让旧怨自动和解
   【已接】settlePurposeCooled 内调用，likingCfg 取配置
A（认知）：cognizeOutreach 调用时 V_cur 传 (原值 − frustrationOf(coolStreak))
   → 0.02×streak 封顶 0.2 的挫败感 → 走 MOOD_WEIGHT → 决策偏观望
   【已接】runPurposeOnce 认知块：moodV = mood?.V 有效值，否则 Vpos−Vneg；
          V_cur = clamp(moodV − frustrationOf(purposeState.coolStreak), −1, 1)
          （修复前传的是 [pos,neg] 数组，Number(数组)=NaN→0，心境从未生效）
   两函数都在 src/outreach-cognition.js 导出；分寸已在单测钉死（十次被晾好感不崩）
```

### 3g-3. C 件：目的事件入库沉淀（2026-12-08 ✅ 已接线）
```text
purposeMemoryRecord({ outcome:'cooled'|'rejected', topic, now, coolStreak }) → 记忆条目形状，
bridge 接线：ingestCooledMemory → callPluginMemoryAction('ingest-record', ...) → addMemoryRecord。
  · 插件侧新增 action==='ingest-record'（plugins/coreecho/lib/memory-card.js），
    core/index.js 导出 addMemoryRecord；record 走正常 saveMemoryCardOutputs + 全卡落盘
  · sourceId 编成 purpose-cooled:<日>:<topic>，由 findDuplicate 天然做到「同 topic 一天一条」
  · 情绪：sad + 轻负（同 B 件分寸），emotion 显式带上、skipEmotionJudge
  · rejected → eLabel 中性 + 轻负 0.15（规则判定未做，目前只沉淀 cooled；
    等 rejected 有明确触发条件后再接）
  · 之后全部自动：satiation 让反复想起的翻车腻掉、遗忘曲线让它随时间淡去、
    检索负效价压同话题——「学乖」从排程短期行为变成记忆长期行为
⚠ 需重启 DSH 宿主 + 重载插件才生效（插件无热重载，PITFALLS #161）；本轮已 bump rev v16。
```

### 3d-2. 「再看看」延长窗口（2026-12-08 备用，未接线）
```text
postponeDemotion(card, id, { days:3 })：挂起的降档提议 at 往后推 N 天。
接线点：bridge handleReply 识别「再看看/让我想想」类回复 → 调用。
钳上限 2 次（postponeCount 白名单持久化）——总得表态或让超时落档。
启用条件：真机攒批问话的回复分布里「再看看」高频出现时再接；
  3d（memory-intent）是同一条 handleReply 的另一个分支，可一起接。
```

### 3i. 技能板块接线（2026-12-08 core 已备好）
```text
她本人诉求：人格卡是一窝大杂烩（性格+技能）。技能要按场景注入、可开可关，
是「她把知识用起来」的板块。

core/skill-panel.js selectSkills({ scene, capabilities, catalog, config })：
  → { text, chars, used, omitted, enabled }
接线（bridge/插件侧）：
  ① 读角色包 skills/ 下的技能卡（形状 { id,title,scenes,requires,weight,text }）
  ② capabilities 由插件如实上报（如 qq.send / qq.sticker / bili.comment）——
     没上报的能力，对应技能不会注入（不教她做不到的事）
  ③ 配置 memoryCard? 不——单独开 skills: { enabled, maxChars, maxSkills }
  ④ 注入位置：人格块之后、记忆卡之前；与人格互不干扰
观测：used/omitted 落日志（omitted 的 missing:* 能看出插件漏报能力）
```

### 3h. 收尾判定接线（2026-12-08 core 已备好）
```text
她本人反馈：「你都说回头见了，我想安静待着还得先干等五分钟；刚才还连着被拒两次」

core/wake-rhythm.js 新增：
  detectConversationClose(text) → { closed, kind: goodnight/farewell/leave/dismiss/busy }
  judgeRest({ text, rejectedStreak }) → { canRest, observeMs, reason }
    · 对方明确收尾 → observeMs=0（不必等观察窗）
    · 连续被拒 ≥2 次 → observeMs=0（别再探头）
    · 其余 → 保持 300000（旧行为不变）
bridge 接线：渲染【沉睡前强制等待】那段时，用 judgeRest 的结果替代写死的 300000，
  并把「连着被拒两次 → 可以直接安静」写进文案；rejectedStreak 由唤醒侧计数传入。
```

### 3j. 自写层 + 自己翻 接线（2026-12-09 core 已备好）
```text
① 自写层登记（core/self-memory.js）
   · 房间笔记写入走 normalizeSelfWrite（自动带「YYYY-MM-DD HH:mm」前缀）
   · 超 80 条按 planSelfNoteRetention 搬最旧的进归档（现在没有上限）
   · 注入时用 selectSelfMemoryLayers 分作者/字数，交给 prompt-budget 的 misc 档
   · 建议补 write_self/read_self 专用工具（现在只能通用 write_file 改 self.md）
② 自己翻（core/memory-find.js）
   · 宿主读好 docs（日记/房间/自述/日签/会话归档）传进来：
     findDocuments({ query, docs, kinds, from, to, limit, cursor })
   · 结果 { hits, total, remaining, nextCursor, missing } 直接回给她
   · missing 非空时提示她换词（不要干瞪眼）
   · 建议挂成一个 she 可调用的工具 memory_find，名字与 dsh-world 对齐
```

### 3k. 睡前整理 + 锚点 接线（2026-12-09 core 已备好）
```text
① review_write(title, body, period?, memberIds?) — 她睡前写整理稿
   落盘建议：<char>/review/YYYY-MM-DD.md + 索引 jsonl（一条一行，别塞进记忆卡）
② 锚点注入：selectReviewAnchors({pages, config:{enabled:true}}) 的 lines 拼进提示词
   归 misc 预算档；默认最多 12 个锚点
③ review_open(id, offset?) — 展开正文（expandReviewAnchor），默认 4000 字/次
④ 睡前触发：回顾那一轮提示她「把今天零碎的整理成一段」，别让摘要替她写
⑤ 合并提示：planReviewRetention().mergeCandidates 在下次整理时提示她合并最旧的几篇
⑥ 打开计数：她打开锚点时调 recordReviewOpen(page,{now}) 并落盘 openCount/lastOpenedAt
   —— 不记这个，系统就分不清「天天打开」和「写完没人看」，退后规则也无从生效

⚠️ 摘要（author:generated）与整理稿（author:her）不要混：
   冲突时以她的为准，但原文底稿可查。
```

### 3f. ⚠ test-memory-card-throttle 跨日伪报变更（2026-12-08 二分定位，待 PC 端修）
```text
现象：跨日跳 crossDay.changed=true，期望 false（跨日只应刷日期渲染，不算内容变更）。
二分：checkout 到 2544d61（掉层观测接线之前）也挂——早于手机侧今天全部改动，
     推测是 a8892a9 批次（notices 聚合/插件侧 tick 改动）引入。
修法建议：runMemoryCardMaintenance 的 changed 聚合排除「观测/渲染类」stamp——
     掉层观测落盘属于观测，不算记忆内容变更。
```

### 3c. 记忆自主权三操作：盘点 / 保留 / 放手（2026-12-07 二补）
```text
core 已备好三个纯函数，bridge 需要给「她」调用入口：
  · stageInventory(card, { stage:'long' })——她主动回想时的盘点视图（id/摘要/W/沉默天数/keep次数），
    可注入认知块「你一直记得的事」或记忆流渲染
  · keepMemoryRecord(card, id, { boost })——保留（见 3b）
  · letGoMemoryRecord(card, id, { mode })——主动遗忘三档：
    sink（默认）压 W 沉量子 / suppress 走压抑通道（unconscious，intrude 还能闯入）/ archive 彻底归档
    三档都记 letGoCount/letGoAt。放手不是删除——与容量淘汰（系统行为）的区别在于这是她的意志。
接线建议：三个操作都从 processTerminal 的认知上下文触发（她说话表达意愿 → 意图识别 → 调用），
不要在维护器里自动执行。
```

### 3d. 记忆操作意图识别接线（2026-12-08 core 已备好）
```text
core/memory-intent.js detectMemoryIntent(text, candidates) → { op, targetId, confidence, reason }
  · keep（记住/别忘了/记一下）· letgo（忘了吧/不用记了/当我没说）· inventory（你还记得什么）
  · 目标匹配：短语关键词字在记录里的覆盖率 ≥0.6（中文宾语前置后置都抠）
  · letgo 优先于 keep（排除句式「不用记了」不能被 keepRe 的「记」吞掉）
接线：processTerminal 的 ingest 侧（主人消息进卡前）跑一次意图识别——
  keep+targetId → keepMemoryRecord；letgo+targetId → letGoMemoryRecord；
  inventory → stageInventory 渲染盘点块注入；none → 照常。
  targetId 为 null 时：keep 消费端可先入库再 keep；letgo 默认作用于最近相关记录。
候选池建议传「最近 200 条 + 长期层」。
```

### 3. 主动搭话反馈 → 好感 delta 记账
```text
现状：applyPurposeOutcome 只记 sent/silent/failed + lastPurpose，grep noteOutreachFeedback 为空
要做：主人回应入库后
        const fb = noteOutreachFeedback(r.cognition, feedbackRecord, likingCfg)
        把 fb.{before, after, delta, contribution} 写进 decision-trace / bridge-log
core 侧：src/outreach-cognition.js noteOutreachFeedback() + core/liking.js applyLikingFeedback()
```

## P1 · 一致性

### 4. `liking.enabled` 灰度点火
```text
现状：core/liking.js DEFAULT enabled=false；GRAYSCALE-CHECKLIST 第二批「❌ 未开」
      queryCore 的检索偏置（retrievalFactor）因此关闭；cognize 里的 liking 不受此开关影响
      → 同一套好感，cognize 能感受到、检索不按它偏置，行为分裂
要做：按灰度流程开 memoryCard.liking.enabled，观察 1 天「命中提升就留」
```

### 5. V_cur 心境持久化统一
```text
现状：mood.json 由 bridge.js / plugins/coreecho/lib 各自读写；core 的 reactivate 只读不落盘
      → QQ / B站 / 桌宠 各自记各自的心境，可能不一致
要做：定一个归宿主（建议 bridge 单写），其他平台只读；或 core 提供默认持久化由宿主覆盖
关联：本轮 core 已把 mood 接进 leanWithStance（MOOD_WEIGHT=0.3），心境现在真的影响决策
```

### 6. 新 import 的 rev 必须全仓同值
```text
现状：本轮发现 3 处漂移（attend-gate v16 / config-read v7-v1 / card-summary card1），已归一到 v14
      test-core-rev-sync 新增 §4c 抓 src→src 漂移，PC 端再推独立 rev 会报红
要做：加新 import 直接写 ?rev=20261206-v14；改 core 后用 node scripts/bump-rev.mjs <新值> 全仓 bump
```

## P2 · 可维护性

### 7. bridge.js 拆分（16221 行 / 447 个顶层 function）
```text
现状：HTTP 服务 + QQ + B站 + 目的 + 语音 + 记忆 + 特权审计都在一个文件
      src/bridge/ 已拆出 6 个（card-summary / cognition-line / config-read / core-line / llm-line / review-line）
建议：按职能继续拆，优先 目的机制（purposeTick 及周边 ~400 行）→ src/bridge/purpose-runtime.js
      拆完 grep purposeFileMtime / purposeOwnerId / purposeConversations 等入口验证
```

### 8. 「purpose」一词两义，注释里分开
```text
现状：purpose-engine 的 purpose = 主动搭话「想做」；recall-purpose 的 purpose = 回想目的
      （answer/decide/predict/regulate/plan）。两者靠 outreachPurpose 架桥
建议：注释/文档统一用「想做」和「回想目的」两个词，不再混用一个 purpose
```

### 9. 审计剩余环境失败（4 条，待逐个判定）
```text
已处理 7 条（exit 77 跳过）。仍 exit 1 的：
  · test-cua-service / test-cua：ERR_DLOPEN_FAILED（原生模块，proot 装不上）
  · test-mcp-servers-stdio：MCP "Connection closed"
  · test-plus-bundle：plugins/coreecho-plus 的构建测试
  · test-embedding-runtime-log：7 passed 2 failed（需看是哪 2 条）
要做：逐个判定是环境还是真回归；是环境就加 requireModule/requireLive 守卫
```

## 关联文档
```text
docs/cases/2026-12-07-cognition-purpose-loop.md      认知闭环 + 目的机制接线说明
docs/cases/2026-12-07-partner-boundary-pending.md   「主人→伙伴」待办（与伙伴边界一起做）
```

### 3e. 降档参与闭环（2026-12-08 core 已落地，等触发侧接线）
```text
core 侧三段式已落地（refreshMemoryStages）：
  掉档判定 → 不直接写 stage，写 record.pendingDemotion = { at, from, to, reason }
  表态     → keepMemoryRecord（拒绝提议，永不落档）/ letGoMemoryRecord（确认落档）
  超时     → 分档落档：staging→quantum 3 天 / long→staging 7 天（挂起期贴各档时间常数）
             落档时 silence 原因仍压 W ×0.8；沉没写 sunkAt（浮起判定 = lastSeenAt > sunkAt）

接口（PC 端接触发侧）：
  · stamp.notices 每条带 kind：'proposed'（挂起提议）/ 'confirmed'（超时落档）
    —— a8892a9 的 stage-demotions.jsonl 透传 kind 即可分开统计
  · 攒批唤醒：每轮用 pendingDemotions(card, { now }) 查当前挂起提议
    （返回 id/gist/from/to/daysLeft，按剩余天数升序——快超时的排前），
    取 ≤5 条（用户拍板 3–5 条攒批）生成问话；注意查询不结算，攒批前先跑一次 maintain
  · 她表态工具：keep_memory(id) / letgo_memory(id, mode) —— 工具面主人已点头
  · 挂起查询：record.pendingDemotion 非空 = 有提议在等她表态
  · keep 拒绝提议后 pendingDemotion 清空且永不落档——触发侧不用再管那条
```
