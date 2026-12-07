# 认知闭环 + 目的机制（core 层）—— PC 端接线说明

> 日期 2026-12-07 · 开发侧（core 层）四个功能改动，全部已推 main
> 用途：PC 端（bridge / cognition-line / purpose 结算）按这份说明消费新字段、补接线
> 状态：core 层已闭环，bridge 侧接线待做

## 0. 一句话

```text
core 层把「认知(含好感) → 决策(全目的) → 反馈 → 好感 delta」的闭环补齐了。
bridge 只需接线消费新字段，不用再改 core。
```

## 1. 四个改动（都已推 main）

### 1.1 好感反哺认知闭环
```text
文件：core/recall-purpose.js + core/mind-model.js
· recallFor(purpose, candidates, cfg, opts) 新增 opts.kappaLike / opts.likingNet：
  combined = base + λ·purposeBias + κ·net·valence
  喜欢的人正面记忆排前、讨厌的人负面记忆排前
· cognize 顺序调整：先算好感(liking) 再回想(recallFor)
· relationship 改用净好感 max(0, net)，不再 max(vp,vn)
向后兼容：kappaLike 默认 0，不传行为不变
```

### 1.2 决策覆盖全目的
```text
文件：core/mind-model.js
· cognize 对所有 purpose 都输出 out.lean + out.decision + out.conclusion
· 新增 conclusionFor(purpose, lean, recalledNet) → { direction, reason }：
  decide  = 趋近/回避
  answer  = 正面/负面
  regulate= 安抚/共情
  predict = 乐观/谨慎
  plan    = 趋近/回避
  证据不足 = 证据不足
```

### 1.3 想做 → 回想目的（proactive）
```text
文件：src/purpose-engine.js
· 新增 outreachPurpose(need, action) → recall-purpose：
  action 优先：邀请→plan / 倾诉→regulate / 索取·好奇·追问→answer
  need 兜底：关心·陪伴→regulate / 玩·装·创作·体验→plan / 学·自我·分享→answer
· 与 intent-detect 的 INTENT_TO_PURPOSE 成对（reactive 已有，proactive 本次补）
```

### 1.4 反馈 → 好感 delta 记账
```text
文件：core/liking.js
· aggregateValence 返回值追加累计量 wp/wn/sum（向后兼容）
· 新增 applyLikingFeedback(before, feedback, cfg) → { before, after, delta, contribution }
  before = 一次 aggregateValence 的返回值；feedback = 新入库的一条记忆
  contribution 区分 投票/中性/弱信号/无权重，口径与 aggregateValence 完全一致
```

## 2. PC 端要接的（bridge 侧，4 处）

```text
① cognition-line 消费 out.conclusion
   现状：cognitionPromptBlock 只读 lean/recalled/mood/knowledge
   要加：out.conclusion（direction/reason）—— 不用再自己 switch purpose

② proactive 链路
   selectPurpose 选出「想做」后 → outreachPurpose(candidate.need, candidate.action)
   → cognize(purpose, memories, target) → conclusion 驱动主动话术

③ 反馈记账（闭环最后一环）
   会话结算 / 新记忆 ingest 时：
   applyLikingFeedback(cognition 前的 aggregateValence 累计量, 反馈记忆)
   → 记一条 trace（谁、哪条反馈、好感 delta 多少）
   配上一开始的 decision-trace，整条链可审计

④ liking.enabled 灰度
   queryCore 的检索偏置（likeIndex → retrievalFactor）还是 enabled=false
   这是灰度清单第二批的活，不建议绕过灰度直接改默认
```

## 3. 验证

```text
test-mind-model / test-recall-purpose / test-purpose-engine / test-liking 全过
全量审计 282/308（12 条跳过为环境不在）
```

## 4. 设计原则（供后续）

```text
目的机制 = reactive + proactive 两条链路，共用同一条 cognize 决策链：
  reactive（回应你）:  消息意图 → INTENT_TO_PURPOSE → cognize → 决策
  proactive（主动找）: 想做(need/action) → outreachPurpose → cognize → 决策

闭环可审计 = 决策(decision-trace) + 反馈(applyLikingFeedback) 两段 trace，
让「她为什么这么想、为什么好感变了」都能追到依据。
```
