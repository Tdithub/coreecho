# 已有替代后再写纯说明不再冒充新记录（2026-12-24）

## 现象

同一父记录已有替代子记录后，只提交新的说明、不提交新文本，会再次降低置信度，并可能把旧子记录编号返回给工具。工具因此说“另存了一条”。

## 修法

保留原有“说明加文本”是否已记录的判断。只有本次没有新文本时，不借用已有替代记录；因此首次纯说明仍衰减并记入历史，重复同一纯说明返回空编号且不再变化。带文本路径不变。工具只要收到 `reason=already-corrected`，无论是否仍带回旧编号，日志和返回都说“已处理，本次未新增”，并保留该编号。首次 `corrected` 仍按有无新编号提示新增。

## 验证

隔离目录 `CE-F03-final`；核心逻辑沿用 `CE-F03-v2`，本目录只补工具返回。基线 `bc50c92f`。`scripts/test-correction-note-retry.mjs` 先红后绿。

## 回滚

未集成则弃用本隔离目录。已集成后，在隔离分支撤销本次完整变更，以 `bc50c92f:core/memory-card.js` 为比对依据，保留其后改动并复验。

## 交接块

```
文件：core/memory-card.js；plugins/coreecho-plus/host/memory-correction.js
测试：scripts/test-correction-note-retry.mjs
case：docs/cases/2026-12-24-correction-note-retry.md
建议：patch；仅修正重试返回，不改去重规则
限制：隔离候选，未接入运行进程
回滚：弃用 CE-F03-final；已集成则同时撤销 v2 核心改动与本目录工具改动，以 bc50c92f 比对后复验
```
