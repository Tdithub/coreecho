# 当前记忆过滤只建一次淘汰集合（2026-12-24）

## 现象

`currentMemoryRecords` 对每条记录再次调用 `isSupersededMemory`，后者又扫描整批记录。结果不变，但 ID 读取随记录数平方增长。

## 修法

同一次调用先用 `supersededMemoryIds` 建一份集合，过滤时只查这份集合，并保留无 ID 记录自身的纠正标记判断。公开函数和返回顺序不变，不跨调用缓存。

## 验证

隔离目录 `CE-OPT-001-linear-clean`，源提交 `203ad766`。新增 `scripts/test-correction-state-linear.mjs`：空值、无 ID 标记、同 ID 自指、后记录引用前记录均与原语义逐项一致；20 条合成记录每次过滤的 ID 读取不超过 3 次。

## 回滚

未集成：直接弃用本隔离候选，主仓不动。已集成后要回退：在隔离分支撤销这次完整变更（含 rev、指纹和测试登记），以主仓 git 对象 `203ad766:core/correction-state.js` 为逻辑比对依据，保留其后的其他改动并重新验证。同目录没有 `correction-state.original.js`，不要引用它。

## 交接块

```
文件：core/correction-state.js；测试：scripts/test-correction-state-linear.mjs
case：docs/cases/2026-12-24-correction-state-linear.md
建议：patch；仅性能，公开行为不变
限制：隔离副本验证，未跑服务、未读真实数据
回滚：未集成弃用本候选；已集成则在隔离分支撤销完整变更（含 rev、指纹、测试登记），以 203ad766:core/correction-state.js 比对，保留后续改动并复验
```
