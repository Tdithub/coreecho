# 2026-12-02 · context-continuity 的定位（F3）：服务 QQ 长会话滚动，不进核心自动路径

## 要回答的问题

`core/support/context-continuity.js` 提供的是**可还原压缩 + 逐字引用校验**（`validateCompression`：
`quotes` 必须 `source.includes(quote)`）。这跟记忆卡那套「长期加权存储 + 检索召回」不是一回事：
前者压缩的是**会话原文**（能还原、能逐字核对），后者存的是**被加权过的长期印象**（不可还原、允许走形）。

两套并存本身不矛盾，矛盾的是**没人说清谁在什么时候用它**。设计稿的 F3 要求「先定它服务谁，定位不清就别接，
否则两套压缩并存 = 屎山」。这篇就是那个定位结论。

## 结论

**服务对象：QQ 长会话滚动压缩。** 不进核心自动路径，走的入口是桥接的显式 HTTP 端点。

- 入口：`POST /api/memory/review`，`{kind:'context', turns:[...], sessionKey}` → `src/bridge/review-line.js:119 compressTurns`
  → `compressContextAsync`（`core/support/context-continuity.js:47`）→ `llmLine.completeJson`。
- 返回的 summary 只含 `journal` / `intent` / `quotes` 三个字段，**不回 archive**：压缩结果落不落盘、
  落到哪个会话，是调用方（宿主滚动逻辑）的事，这一层不替它决定。
- 逐字引用校验在这里是硬闸：模型编出来的 quote 会让整次压缩判失败，而不是「凑合用一个模糊摘要」。

## 为什么不接进自动路径（三条理由）

1. **会话滚动是宿主壳的事**：阈值判定、换会话、写交接块都在 `plugins/coreecho/lib` 与桌面宿主里，
   它们手里才有「当前这一轮上下文」这个概念。核心侧没有这个概念，接了也只能靠猜。
2. **压缩要等模型**：`tick()` 是同步的四步维护（载入→维护→渲染→落盘），塞一个 await 进去就把整个循环的
   时序改掉了——这正是 W3 里 `compressContextAsync` 与 `compressContext` **故意不合并**的同一个理由
   （同步槽被 try/catch 包着，async 塞进去只会静默拿到 `"[object Promise]"`）。
3. **写回要落盘且要人来判断**：把 20 轮压成 1 段，等于替用户决定了「忘记哪些」。这个决定现在由人触发，
   等积累出「压缩后召回没变差」的证据，再谈自动。

## 什么条件下才考虑自动接（写给下一个接手的人）

- 有可量化的证据：同一批会话，压缩前后「问到旧事实还能答对」的比例不掉（这就是 `recall-eval` 的活，
  它现在还在 `core/index.js:104` 的 CORE_PENDING 里，判据未定）。
- 自动路径要落在**宿主维护环**里（异步那半边），不要落进 `tick()`。
- 自动上线后必须留影子记录：压缩了哪几轮、删掉了多少字、模型给的 quotes 全部校验通过与否。

## 影响、验证与回滚

- 本轮只改文档：`runtime/README.md` 的「已知边界」把「context-continuity / persona-review 仍缺 LLM 回调基建」
  改成现状（基建是 `llm-line` + `review-line`，入口是显式端点），并同步说清 `unconscious` 已经有出口、
  知识图落在 `card.knowledgeGraph`。零代码改动，行为零变化。
- 回滚：改文档本身就是回滚点。

## 发布交接

- 现在**没有**任何自动压缩在跑。`npm run test:context-continuity.mjs`（5 项）与
  `test-review-line.mjs` 守住的是「接上去之后不会乱压」。
- 若有一天要做「会话滚动时自动压缩」，第一步不是写代码，是把上面那条 recall-eval 判据做出来。
