# 待定区减一 + 命名口径修正（2026-12-10）

## 背景

PC 端提出两条「老欠账」：`decideWakeRhythm`（grep 正名 0 命中）与 `runRecallCase`。
查下来**性质完全不同**，分开处理。

## ① `decideWakeRhythm`：纯命名债

```text
core/wake-rhythm.js:149  export function decideWakeRhythm(...)          ← 正名
core/wake-rhythm.js:290  export const decideAttendEnforcement = decideWakeRhythm;  ← 旧名兼容
src/bridge.js:175        之前 import 的是别名，:14099 也调别名
```

功能一直没问题（同一个函数，`===` 成立），但 **grep 正名 0 命中**会让人以为它没接上——
和这两天「名字与事实不一致」的老毛病同一类（认知卡、关系档位、reviewPromptBlock 都吃过）。

修法：调用点改用正名，别名保留并标注「旧名兼容」。行为零变化。

## ② `runRecallCase`：不是接线债，是**分类错误**

```text
它住在 core/recall-eval.js，被 core/index.js 列进 CORE_PENDING（待定 2 之一）。
但待定区的语义是「判据未定，Stage G 前清零」，
而 recall-eval 不是判据未定——它是**测量工具**（跑固定 case 集、出 hit@1 报告）。
```

我先提的方案（挪进 `core/support/`）**行不通**：

```text
core/recall-eval.js 的两条依赖是机制：
  import { rankVectorMemories } from './vector-memory.js'
  import { normalizeCard, recallFullMemory, renderMemoryCard, resolveMemoryCardPaths } from './memory-card.js'
而边界 §8a 规定 support 不许依赖机制层 → 进 support 会直接破规矩。
```

正确落点是 `scripts/lib/`：

```text
scripts/lib/recall-eval.mjs   （迁入；内部 import 改成 ../../core/xxx.js?rev=）
src/recall-eval.js            （删除：不再是 core 模块，不需要 shim）
core/index.js                 （去掉 import / CORE_MODULES / CORE_PENDING 条目）
scripts/test-core-boundary    （PENDING: ['memory-route','recall-eval'] → ['memory-route']）
scripts/eval-recall.mjs / test-recall-eval.mjs  （import 路径改 './lib/recall-eval.mjs'）
```

结果：**CORE_PENDING 从 2 减到 1**（剩 memory-route），core 顶层 33→32 文件、机制 30、待定 1。

## 验证

```text
core-boundary 8 节全过（机制 30 + 待定 1 + 支撑 7 = 38）
test-recall-eval + test-attend-gate 31 通过
node scripts/eval-recall.mjs → 13/13 条 case 通过（card hit@1 75%）
rev-sync ✅ · rev 20261211-v15
```

## 教训

```text
「待定」不等于「欠接线」。先问一句「它到底是机制、工具、还是支撑」，
再决定放哪——放错类别会让清单永远清不掉，还会误导下一个人。
```
