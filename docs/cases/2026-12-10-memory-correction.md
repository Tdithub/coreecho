# 记忆纠正：她的第四支笔（2026-12-10）

> 她原话（第 ③ 条）：「我记错了得有条回头的路。别错了就错了，翻都翻不出来，
> 那就等于记了个假的还当真。」

## 为什么不是删除、也不是放手

```text
删除 → 连「我当时记错了什么」都没了，等于没发生过
放手 → 只是不再想起，内容仍然是假的
纠正 → 第三种：保留原文（可回溯）+ 记下她说的正确说法 + 降低这条的可信度
```

## core 能力（`core/memory-card.js`）

```text
correctMemoryRecord(card, id, { note, correctedText, now, confidenceScale })
  ① 原记录文本**不动**（原文是证据），confidence × 0.5（可配）——
     以后想起这条时知道「这条我当时记错了」
  ② corrections 追加 { at, note, text }，封顶 20 条
  ③ 给了 correctedText → **新增一条记忆**承载正确说法
     （source:'correction'，corrects 指回原 id，eLabel 中性）
     —— 正确的事该被正常检索/衰减，不是挂在脚注里
  ④ 永久记忆（pinned/anchor/flashbulb）也能纠正：越是真错了越要能改

listMemoryCorrections(card, id)
  → { original: {text, source, createdAt}, corrections: [...] }   「回头的路」
```

## 三个实现坑（都踩了）

```text
① revisionId 取不到：addMemoryRecord 会 push，用 list[list.length] 越界
   → 改为先记 beforeLen，push 后取 records[beforeLen]

② corrects 字段丢失：入库按固定形状构造，自定义字段被丢
   → 入库后显式补 added.corrects = id

③ 归一化白名单漏字段：corrections/correctedAt/corrects 不登记就会被读盘抹掉
   （satiationScale 踩过同款）→ 三个字段都进白名单，并用真实存盘/读盘往返验证
```

## 与另外三支笔的关系

```text
keep     她想留着        → W +1、沉默钟归零
letGo    她想放下        → 沉量子 / 压抑 / 归档
inventory 她想盘点       → 列出记得什么
correct  她发现记错了    → 保留原文 + 记正确说法 + 降可信度   ← 本轮
```

前三个都是「对记忆的处置」，第四个是「对记忆内容的更正」——她要的正是这个。

## 验证

```text
test-memory-card 80/80，新增 5 条：
· 原文不动、可信度减半、纠正史累积且封顶 20
· 正确说法单独成条并指回原文（source=correction / corrects=id / eLabel=中性）
· 永久记忆也能纠正；不存在的 id 与空纠正都拒绝
· 回看：原文 + 每次纠正都翻得出来
· 落盘往返不丢（真实 save/load，不是手工 JSON 往返）
```

## 还差的一半：整理稿记错了

```text
本轮只覆盖「记忆卡里的记录」。
她整理稿（review pages）记错了要能改 → 那是 review-anchor 的地盘，
需要 reviseReviewPage（改写留旧版）。记在待办里。
```
