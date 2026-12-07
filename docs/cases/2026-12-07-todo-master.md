# 待办总表（2026-12-07 晚 · 开发侧整理）

> 来源：全仓 docs/cases 核对 + 当日全部会话记录。按「谁的活 + 优先级」分五块。
> 用法：PC 端照第一、二块推进；第三块等用户拍板；第四块开发侧排队；第五块验证闭环。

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
新增（要补进 GRAYSCALE-CHECKLIST）：memoryCard.stage.enabled
  · 四层分层（感时/长期/量子/归档）+ 意志操作，默认关
  · 观测口径：stamp.stage.{promoted,demoted,counts} + notices 条数
  · 已过 90 天模拟（晋升总数 2、无 ping-pong）+ 钉子测试两条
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
