# 工作台：临时状态不落长期库（2026-12-10）

> 她原话（第 ② 条）：「临时状态别往长期库里塞。今天在聊什么、哪句没说出口，
> 过两天就没用了，留着只会脏。」

## 问题

记忆卡里最轻的一层是「感时」（staging），但**入库即入卡**：

```text
· 占记忆卡容量
· 按 W 衰减
· 可能被检索到——于是「哪句没说出口」会被当成「发生过的事」
```

她要的是：这些**根本不该进卡**。

## 分界（本模块存在的唯一理由）

| | 记忆 card | 工作台 |
| --- | --- | --- |
| 时间尺度 | 长期，值得回头翻 | 此刻/今天，过期即弃 |
| 字段 | W / stage / clarity / 效价 | **无 W、无 stage、无衰减** |
| 结束方式 | 衰减 → 分层 → 归档 | **过期即弃，不归档、不留底** |
| 可检索 | 是 | 否（不是档案，是桌面） |

## core（`core/working-memory.js`）

```text
WORKING_KINDS        topic 在聊什么 / unsaid 没说出口的 / mood 临时情绪 / pending 待接的话头
normalizeWorkingItem 空文本拒；未知 kind 归 topic；默认 TTL 36 小时（可按条指定）
pruneWorkingItems    过期即弃（记 expired）+ 超量丢最旧（记 over-cap）——丢弃要能说清为什么
collapseWorkingByKind 同类只留最新：「在聊什么」本来就只有一件事
                     （不这么做会攒一串过期话题，正是「留着只会脏」）
selectWorkingForInjection  按优先级 topic > unsaid > pending > mood，受预算，归 working 档
```

## 三个设计决定

```text
① 过期即弃，不学记忆那样衰减
   记忆需要「慢慢淡」，临时状态只需要「到点消失」。混合两者会让临时垃圾
   带着 W 在卡里游荡。

② 同类覆盖而不是追加
   「今天在聊什么」是**一个**槽位，不是流水账。

③ 独立预算档 working（weight .08 / min 100 / max 600）
   不跟 misc 抢：此刻在聊什么比「日签摘要」重要。
```

## 验证

```text
test-working-memory 6/6：
· 默认关什么都不注入
· 空文本拒、未知 kind 归 topic、TTL 可按条指定
· 过期即弃 + 超量丢最旧，丢弃原因可观测
· 同类覆盖只留最新
· 注入按优先级排 + 预算截断
· **工作台条目没有任何记忆字段**（weight/stage/confidence/效价）——它就是「不是记忆」
```

## 与另外三条的关系

```text
① 压缩伤细节  → 工作台反过来：临时的事不进档案，档案就不会被稀释
③ 记错能回头  → 工作台的东西不需要纠正（过期就没了）；要纠正的是记忆
④ 记成人话    → 工作台文本也是「人话」，走同一条标准（test-her-voice）
```

## 待接线（PC 侧）

```text
· 宿主决定存哪：建议 state/working-memory.json（**不进 memory/ 目录**，
  免得被当成记忆一起备份/迁移）
· 写入时机：开始聊某话题时覆盖 topic；有明显犹豫时写 unsaid；情绪变化写 mood
· 清理时机：每轮注入前 prune 一次（过期即弃）
· 注入：selectWorkingForInjection().text 走 working 预算档
```

## 收窄：只留 unsaid / pending（2026-12-10 追加）

PC 端指出一个真问题：`working` 档**从来没被喂过**（0 消费者，比 review 档严重一档），
而它想放的东西，桥接那边已经有零散来源：

```text
【此刻】         她正在做什么、在哪         ← self-world，已有
【此刻的心气】    当前情绪 + 强度 + 时限     ← 已有
【刚才这一会儿】  最近对话原话               ← recent 块，已有
pendingThoughts  待接的话头（带 expiresAt）  ← socialV2 状态里已有，且已过滤过期
```

所以不是「谁来产出」二选一，而是**`topic` 与 `mood` 这两个 kind 本身多余**：

```text
topic 「在聊什么」 → 被【刚才这一会儿】的原话覆盖（原话比标签准）
mood  「临时情绪」 → 被【此刻的心气】覆盖（且它自带强度与时限）
```

收窄后：

```text
WORKING_KINDS = { unsaid: '没说出口的', pending: '待接的话头' }
默认 kind：未知 → unsaid（原来是 topic）
优先级：unsaid > pending（原来 topic > unsaid > pending > mood）
来源唯一：桥接的 pendingThoughts（expiresAt 直接透传，不另设计过期策略）
```

测试里显式钉住 `'topic' in WORKING_KINDS === false` 与 `'mood' === false`，
防止以后有人又把它们加回来变成两份。

### 待接（PC）

```text
把 pendingThoughts 映射成 { kind:'unsaid'|'pending', text, at, expiresAt }
→ selectWorkingForInjection({ items, config:{enabled:true} })
一个来源，不产生第二份「刚才在聊什么」。
```
