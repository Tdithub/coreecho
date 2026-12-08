# 「再看看」接线：提议窗口顺延（POSTPONE_LIMIT 钳两次）

- 时间：2026-12-08 15:29
- 分支：`main`（起点 `e98cd71`）
- 涉及文件：`core/index.js`、`plugins/coreecho/lib/memory-card.js`、`plugins/coreecho/lib/index.js`、
  `src/bridge/stage-pending.js`、`scripts/test-stage-postpone.mjs`（新）、`scripts/test-stage-pending.mjs`、
  `scripts/test-core-boundary.mjs`、`scripts/test-audit.mjs`、`plugins/coreecho/scripts/test-memory-card-api.mjs`

## 一、链路

```text
主人对攒批问话回「再看看」
  → bridge.js 消息入口
     stagePending.handleReply(text)                      ← 先于 memory-intent
        classifyReply 识别 postpone（「再看看/再想想/再等等/过几天再/回头再说/以后再说/晚点再说」）
          · 带编号：「1 再看看 2 留着」→ 只推第 1 条
          · 不带编号且整句无别的表态：「再看看」→ 推整批
        applyAction('postpone', { id, days: 3 })
          → HTTP /dsh-coreecho/api/memory-card → 插件 applyMemoryCardAction('postpone')
              → core postponeDemotion(card, id, {days, now})
                 · pendingDemotion.at += 3 天（从原 at 推，不是从 now）
                 · postponeCount +1，上限 2（第三次回 POSTPONE_LIMIT）
        handled:true → 回一句 → return
```

## 二、机制（为什么这么做）

1. **推的是「表态窗口」而不是「记忆」**：只改 `record.pendingDemotion.at`，不动 stage/weight；
   core 的结算逻辑不变（窗口到了照样按规则落档）。
2. **上限在 core**：桥接只传意图，不信客户端。第三次「再看看」被拒 → 桥接回「得给个准话」，
   条目留在清单里，下一句「留着/放了吧」仍然有效。
3. **桥接侧本地也记账（deferUntil）**：顺延期内 `maybeAsk` 不再问（`reason:'deferred'`），
   避免「刚说再看看、第二天又来催」。
4. **推过的条目从「问过」账里摘掉**：否则到点后 collectPending 按旧 pendingSince 判"问过"，永远不再问。
5. **不说「再看看」就什么都不影响**：classifyReply 解析不出就 handled:false，消息照常走。

## 三、爆炸半径

- 进程：桥接（src）+ 插件（plugins/coreecho）两处。**生效需要重启桥接 + 重载插件**（`plugin_manager set_plugin coreecho`）。
- 核心：只新增一个 action/一个门面导出；不改任何现有 action 的语义。
- 用户数据：写 `record.pendingDemotion.at/postponeCount`（可回滚：把 at 改回即可，实际不会错删）。
- 花钱：不调模型。
- 群聊：不受影响（这条链路只对主人私聊的攒批回话生效）。

## 四、取舍

| 方案 | 收益 | 成本/风险 | 结论 |
| --- | --- | --- | --- |
| 「再看看」直接落默认档 | 简单 | 与主人意愿相反（她说再想想，系统当她同意降档） | ❌ |
| 无限顺延 | 顺从 | 提议永远挂着，记忆永远不流动 | ❌（上限 2 次） |
| 顺延但不记本地 defer | 少一个字段 | 第二天就催，等于没听 | ❌ |
| 顺延 3 天、上限 2 次、本地 defer 到点再问 | 尊重意愿又不违背流动 | 多一个 state 字段 | ✅ |

## 五、生效与重启

- 桥接：重启（`src/bridge/stage-pending.js`）。
- 插件：`plugin_manager set_plugin coreecho`（关再开）——`POSTPONE_LIMIT` 与 action 白名单都在插件侧。
- DSH 宿主：本改动没碰 `core/*.js` 的实现，只加了一个门面导出 → 宿主不重启也能跑；
  但如果你同时拉了 rev v8，**宿主也要重启**（PITFALLS #161）。

## 六、验证

```powershell
node scripts/test-stage-postpone.mjs   # 6 passed（顺延/上限/从 at 推/无挂起/keep 清挂起）
node scripts/test-stage-pending.mjs    # 32 passed（含 8 条新的解析与 defer）
node plugins/coreecho/scripts/test-memory-card-api.mjs  # OK（含 NOT_PENDING 失败路径）
node scripts/test-core-boundary.mjs    # 8 节全过（门面快照显式加了 postponeDemotion）
node scripts/test-audit.mjs            # 305/318（13 跳过），0 失败
```

真机（重启桥接 + 重载插件后，等一轮攒批问话）：

```text
「再看看」        → 「2 条过几天再问你。」
再过一天          → 不会重复问；顺延期满后才会再问
「1 留着 2 再看看」→ 留 1 条、推 1 条
第三次「再看看」  → 「1 条已经推过两次了，这回得给个准话」
```

## 七、回滚与残余

- 回滚：删掉 `classifyReply` 的 postpone 分支与 `handleReply` 的 postpone 循环（`[localpatch:stage-postpone]` 标记处），
  插件侧 action 分支可留着（不影响旧调用）。重启桥接即恢复旧行为。
- 残余：① 短语表是规则式的，「再缓缓」之类没收录＝当没看见（不猜）；② deferUntil 只在桥接侧，
  如果桥接状态文件被删，顺延期丢失 → 会再问一次（可接受）。
