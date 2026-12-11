# 无信息短句入卡闸（2026-12-11）

> PC 真机数据：staging 628/1305 条正文短于 8 字——「好」「晚安」「明天」占着头部位次和算力。
> PC 提议：入卡时就过滤（只在索引端过滤 = 垃圾堆在仓库门口）。

## 628 条怎么来的

```text
findDuplicate 的去重窗口只有 2 天（source+speaker+text+conversationKey 一致且 2 天内）
→ 「晚安」隔两天再说是新记录 → 几个月攒几百条
```

## 三个口径（本闸的设计依据）

```text
① 拦「无信息短句」，不拦「有情绪的短句」
   文本 < minInfoChars 且情绪弱（双效价 <0.3 且强度 <0.6）才跳过
   「想你」两个字但情绪强 → 照常入卡

② 频次信号不丢
   「连着 130 天说晚安」是关系信号——归 relations 的份数/互动次数承接，
   记忆卡不需要 628 条正文。拦掉 ≠ 丢信息。

③ 存量 628 条不手动删（淡化池纪律）
   staging 自然衰减下沉；先观察自然清理够不够
```

## 实现（`core/memory-card.js`）

```text
memoryCard.minInfoChars（默认 0 = 关；真机建议 8）
addMemoryRecord 里、findDuplicate **之前**：
  拦了就不占条目、不占位次（去重只能合并，阻止不了新增）
  stats.skippedLowInfo 计数留痕（不存正文，与 skippedLowSalience 同口径）
```

## 真机开启

```json
{ "memoryCard": { "minInfoChars": 8 } }
```

重启后生效；`skippedLowInfo` 的增长速度就是被拦的量，几天后可与 628 对比。

## 验证

```text
test-memory-card 81/81（新增 1 条）：
· 「好」「晚安」被拦且留痕；卡里 0 条
· 「想你」（情绪强）照常入卡；正常长句不受影响
· 空文本不走此闸（另有校验）；默认关（0 = 不拦）
```
