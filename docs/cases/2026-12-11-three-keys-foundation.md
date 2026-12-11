# 三把钥匙（地基，2026-12-11 用户定）

> 用户原话：「QQ/私聊 土豆，就是三把钥匙，可以决定精准回答和注入。
> 场景决定她在哪该怎么反应，私聊群聊就是公开和私密两种情况决定要发什么，
> 名字土豆我，或者其他人，认人是一个信息锚点，**这是最重要的钥匙**。」

## 为什么说之前没落地

| 钥匙 | 该决定什么 | 落地前 |
| --- | --- | --- |
| 场景（在哪） | 她该怎么反应 | notes 有场景规则，但只管字数与开关 |
| 公开/私密 | 她能发什么 | redactForMemory 存在，部分 |
| **认人（跟谁）** | **她先想起什么** | **完全没有**——review-anchor 里连 senderId 都不出现 |

后果：私聊土豆时，钩子行给的是「全卡按 W 的 16 条」——一半可能是群里
跟别人的事，而关于他本人的记忆反而挤不进来。会话整理（锚点）是全局的，
但注入终端没有把「现在在跟谁说话」用起来。

## 落地（core/review-anchor.js）

```text
involvesPerson(record, person)
  匹配口径：这条记忆是 TA 说的（senderId 相同）或发生在当前会话（conversationKey 相同）

memoryHooks / composeAnchorLines 接 person 参数：
  命中的记忆 = **第一梯队**（先上，按 W 排），剩余名额给别人的事
  不是过滤——她也会想起跟别人有关的事，只是「跟眼前这个人有关的」先浮现

两个实现教训（都实测过）：
  · ×1.5 加分不够：W2 的他的事 ×1.5 = 0.3，仍排在 W6 的别人的事后面——认了等于没认
    → 改成第一梯队（排序主键），不是加分项
  · memoryHooks 排对了，composeAnchorLines 合并后又按 score 重排把顺序冲掉
    → 合并层排序同样以 personHit 为先
```

## 反哺闭环（用户点的那条）

```text
记忆 → 认知模型 → 她说的话 → 新记忆 …

这个环的结构件其实都在：cognize 吃 schemas/liking、会话整理产出图式、
四支笔改记忆。缺的就是「注入端认人」这一环——
现在补上：跟 TA 说话时 TA 相关的记忆先浮现 → 她的回应带着 TA 的事 →
整理稿里写下 TA → 图式更新 → 下次更准。
```

## PC 接线（一处）

```js
composeAnchorLines({ pages, records, person: { senderId, conversationKey }, ... })
// 桥接/notes 从会话 key 解出：
//   private:10001 → senderId 10001
//   group:456    → person 传当前说话人（或 null：群聊不特定对象时照旧按 W）
```

## 验证

```text
test-review-anchor 38/38：
· involvesPerson 匹配两种口径
· 认人时他的事（W2）排第一梯队；合并层不被冲掉
· 不传 person 照旧全按 W（群聊/未知对象行为不变）
```
