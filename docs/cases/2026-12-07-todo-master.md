# 待办总表（2026-12-07 晚 · 开发侧整理）

> 来源：全仓 docs/cases 核对 + 当日全部会话记录。按「谁的活 + 优先级」分五块。
> 用法：PC 端照第一、二块推进；第三块等用户拍板；第四块开发侧排队；第五块验证闭环。

## 0. 2026-12-08 13:20 复核（以本节为准，下面各节是 12-07 的历史快照）

```text
已完成（都在 main，HEAD 9e75486）：
  · P0-1/2/3/3b/3c 全部接线（cognition-line 消费 conclusion；purpose-engine:2110 走 cognizeOutreach；
    bridge.js:10497 调用 / :14587 反馈记账；keep / let-go / inventory 三入口）
  · 3e 攒批问：src/bridge/stage-pending.js + 插件 pending 查询（失败回退事件流）
  · 3f 跨日节流判据修正（d50013a）
  · stage 点火并复验：12-08 12:48，第 1 跳 5 条 proposed、第 2–6 跳 0 增长（75d0c70）
  · rev 指纹守卫：core 内容变了却没 bump rev 直接红（9e75486，scripts/rev-fingerprint.json）
  · 灰度：现网 config 里 12+1 个开关已基本全开（encodeModulation/tier/schema/spontaneity/
    memoryRoute/selectiveEncoding/consolidation/metacognition/quarantine/reconsolidation/
    liking/orchestration/rerank/emotionWeight，stage 自 12-08 起为 true）；
    没有 memoryCard.purpose 顶层键属正常——目的开关在 memoryCard.rerank.purpose.enabled

仍未做（按建议顺序）：
  1. 运行中：5 条 pendingDemotion 等她表态（12-11 12:46 超时按 3 天落档）
  2. stage 首日观察（12-09 看：晋升→掉出是否抖动；长期层 72 条是否有货）
  3. 验证闭环：stage-recalib 后用同一份一年仿真重跑（晋升上界 / 无 ping-pong）
  4. 4b memoryCard.core 与模块开关双份控制收拢（schema/liking 双重计算）
  5. V_cur 归属已定（卡 moodValence、插件维护单写）；剩「其他平台只读」逐平台核对
  6. 开发侧排队：伙伴边界 / tier activeMinW 跟齐 1.6·0.8 / buildSchemas O(n²) / refreshForgetting 增量
  7. bridge.js 拆分（16447 行；先拆目的机制 → src/bridge/purpose-runtime.js）
  8. 审计 13 条跳过与 4 条环境失败判定（cua DLOPEN / mcp-stdio / plus-bundle / embedding）
  9. 新守卫的实弹演练：故意改一行 core 不 bump rev，确认 rev 指纹真的红
```

## 一、PC 端（bridge 接线）——详单见 docs/cases/2026-12-07-bridge-todo.md

```text
P0 接线（core 函数已备好，只差调用；接上后今天做的整套才真正上线）
  1.  cognition-line 消费 out.conclusion（direction/reason，不用自己 switch purpose）
  2.  主动搭话走 cognizeOutreach（现在 selectPurpose → 直发，绕过认知决策）
  3.  主动搭话反馈 → noteOutreachFeedback 好感 delta 记账
  3b. refreshMemoryStages 的 stamp.notices 注入认知块「正在变模糊」+ keep 入口
  3c. 记忆自主权三操作入口：stageInventory（盘点）/ keepMemoryRecord（保留）/
      letGoMemoryRecord（逐档放）

P1 一致性
  4. liking.enabled 灰度点火——cognize 能感受好感、检索不按它偏置，行为分裂
  5. V_cur 心境持久化定归宿主（建议 bridge 单写，其他平台只读）

P1 补（2026-12-08 PC 端核对发现）：
  4b. memoryCard.core 并行决策树 {affect,venueGate,predict,schema,liking,telemetry,enabled}
      与模块开关双份控制——schema/liking 费用上双重计算、行为以 core 那份为准。
      不是 bug，但长期应收拢成单一开关来源（各模块开关只做读侧别名）。

P2 可维护性
  7. bridge.js 拆分（16221 行 / 447 函数；建议先拆目的机制 → src/bridge/purpose-runtime.js）
  8. 「purpose」一词两义（主动搭话 vs 回想目的），注释分开
  9. 审计剩余 4 条环境失败待判定（cua-service DLOPEN / mcp-servers-stdio /
      plus-bundle / embedding-runtime-log 2 条）
```

## 二、灰度点火（12+1 个全 ❌ 未开）

```text
第二批：encodeModulation → tier → schema → liking → spontaneity → memoryRoute
第三批：selectiveEncoding → consolidation → purpose → metacognition →
        quarantine → reconsolidation
stage 开关拍板（2026-12-08 凌晨）：先接观测，再开。 ✅ 已点火（12-08 12:48 重启后复验：5 条 proposed 后六跳安静）
  ① PC 端先落盘 stamp.stage.notices（每条 {id,gist,from,to,reason,weight} + 时间戳，
     jsonl append、不回写，与 ops-log 同纪律）——确认能看到数字
  ② 再 memoryCard.stage.enabled=true，盯第一天 stage-demotions
  开启后第一天的预期（设计行为，不是 bug，别误报）：
    · 存量按 W≥1.6 推断，头部少量直接 long，其余 staging
    · 睡眠重放上限分层生效，W 分布整体上移（睡眠参与晋升；long 上限 9.7）
    · 沉默 30 天的记录集中掉层（历史欠账一次性结算），第二天起稳定
  判定：长期层有货、掉层第二天起不频繁就留；出现晋升→掉出→再晋升抖动就关，
       先回调 longMinW/sinkW（机制上 flash 一次性/沉默压W/grace 三重防抖已钉，
       再抖说明阈值要再校）
  已过 90 天模拟（晋升总数 2、无 ping-pong）+ 钉子测试两条
  清单文档同步：补 stage 行 + 修 purpose（→memoryCard.rerank.purpose.enabled）
  和 fade（→memoryCard.emotionWeight.fade/recharge）两处错误路径（PC 端真机核对）
依赖注意（清单已写）：consolidation 依赖 brainline 先跑；selectiveEncoding 等真实 I/R
```

## 三、拍板结果（2026-12-07 晚，四项全清）

```text
① 半衰口径 —— ✅ 拍板：接受实测 58 天。间接衰减是 §13.1 有意咬合（情绪淡→记忆散快），
   不调 λ0 凑 69。代码注释 + weight-novelty-split 文档已统一写 58。
② 流存储分离 —— ✅ 拍板：第一步（场景指针）已落地：platform + conversationKey + sceneAt
   （事件时刻，永不被想起刷新）；白名单持久化 + 老数据回填 createdAt。
   第二步（拆 memory-stream.jsonl 流文件）暂缓——等 stage 灰度观察一周再议。
③ selectiveEncoding I/R —— ✅ 已过时：salience 核心自算（0.3·novelty + 0.2·I + 0.2·R）
   已是真信号，GRAYSCALE 里「I/R 固定 0.5」注释已更新。灰度可认真开。
④ retrievalScore 零调用 —— ✅ 已解决：PC 端 5847d26 已把 applySatiationScale 接进
   检索排序分，satiation「存而不用」清零。
```

## 三-2、插件侧行为逻辑回收（P7 纪律，2026-12-08 用户拍板）
```text
纪律：core+src 是一整套行为逻辑，插件只是输入输出的点——
判断/阈值/口径/状态机住 core，插件需要就加门面出口，不许插件里复算。
现状复核（2026-12-08）：
  ✓ core 无插件依赖（仅注释提及）；判据上移已做（wake-rhythm/salienceOfInbox）
  ✗ 反例：plugins/coreecho/lib/memory-card.js diffStageDemotions——
    插件侧复算掉层口径（当时理由「改 core 要 bump rev 麻烦」；
    现在 rev-sync §6 指纹守卫已上岗，理由不成立）
  → 退役它：吃 stamp.notices（a8892a9 起 core 已放出），删插件复算（PC 端文件）
边缘项：攒批问话的「攒几条/何时问」目前住 bridge/插件——
  时机策略按 P7 也该 core 化（轻优先级，攒批逻辑稳定后再收）
```

## 三-2b、「叶」的取舍触发端（2026-12-08 记，**暂缓**：先做注入优化）
```text
旧人格卡芯骨叶里最有野心的一句：「用得多的排前面，长期不用、或被回想判定不对的往后退，
这是她的取舍」——当年没有引擎，现在引擎有了（skill-panel 的 usage/退役），
但缺**触发端**：谁来发起评估、多久一次、判据从哪来。

要补的三件：
① 触发：维护器日级一次扫一遍技能（用了几次/多久没用/失败几次），
   产出「该退的」「该升的」候选清单——纯函数，可放 core；
② 判据：什么叫「用得顺手」？建议三档信号：
   · 显式成功（她按技能做成事，且对方反馈正常）
   · 显式失败（工具报错/被拒/明显没用）
   · 沉默（用了但没结果——不计数，靠时间衰减自然降权）
③ 她自己的取舍权：评估结果不是自动执行，而是给她一份「这些经验我不太用了」的清单，
   她可以保、可以退——和记忆的 keep/letGo 同构（意志处置，不是系统替她决定）。

注意：与「技能学习/搭桥」（三-2 的第 2、3 条）是同一条链的两端：
  学进来（草稿→待验证→已验证） / 退出去（用进退废）。建议一起设计。
```

## 三-3、QQ 侧平行系统排查（2026-12-08 记，**暂缓**：先做注入优化）
```text
背景：她反馈注入里【沉睡前强制等待】等块不是 CoreEcho 的设计。排查 coreecho-plus
（10,769 行）发现四套与 core 平行的系统，按危害排：

① bili-memory.js（882 行）+ slang-learner.js（382 行）：两套平行记忆/学习
   分别写 state/bili-memory.json、state/slang.json，不进 core 的 memory-card。
   后果：她检索只查 core 卡 → B站见闻与黑话「学了但想不起来」。
   方向：并进 core（喂同一张卡 + schema/assoc），或至少做读取通道。

② 潜水/唤醒双轨：core/wake-rhythm（我们）vs 插件 routes-socialv2-session.js（1015 行）
   判据两处各算且互不知情——插件还会硬拦「刚聊完不许回潜水」。
   后果：她抱怨的「被拒两次」很可能就是一个拦一个放。
   方向：core 出判定，插件只执行（同 judgeRest 的分工）。

③ 沉睡前等待：规则在插件（preSleepWaitSatisfied/RemainingMs），文案在 bridge。
   judgeRest 只能改措辞，改不了插件让不让睡。需插件认 core 判定。
   （已做的部分：core/wake-rhythm judgeRest 就绪，等插件接线）

④ 表情策略：选择逻辑在插件 sticker-semantics（562 行），core 不知情（危害小）。

验收方式：每一条都要能回答「改完后她的检索/唤醒结果是否变化」，不接受只改文案。
```

## 四、开发侧排队

```text
① 伙伴边界 +「主人→伙伴」（暂缓等开工；范围与三卡点见
   docs/cases/2026-12-07-partner-boundary-pending.md）
② tier activeMinW 重定（stage 阈值已按真实分布校准 1.6/0.8，
   memory-tier.js 的 7 天窗/0.5 阈值是否跟齐）
③ buildSchemas O(n²)（817 条 1.3s，5000 条真大头）
④ refreshForgetting 增量化
```

## 五、验证闭环（PC 端）

```text
stage-recalib（ee47813）落地后，用同一份一年仿真重跑：
  预期：晋升事件 1.4 万 → 有上界（不同记录曾进 long ~256 条是抖动 → 应稳定）
        W 峰值可达 longMinW（重放上限 2×weight0 生效）
        flash 无 ping-pong（一次性直通）
        沉默降级不再回弹（W×0.8 压制）
```

## 今日已收口（对照用，勿重做）

```text
认知闭环三断点（好感反哺回想/净好感/决策全目的）
proactive + reactive 合一（outreachPurpose + cognizeOutreach）
反馈→好感 delta 记账（applyLikingFeedback）
立场 12 维 + 心境 V_cur 进决策
四层记忆（记忆卡↔感时(枢纽)↔量子↔归档）+ 90 天模拟
意志反哺（掉层提示 / keep 保留 / letGo 逐档放 + 浮起豁免）
阈值校准 + 三处防抖（PC 端一年仿真 A 方案）
计数器重做（当日报表 + 当前态派生）· rev 漂移归一 + bump-rev 脚本
审计 env-skip 收口（7 条 → exit 77）· 伙伴边界待办笔记
```
