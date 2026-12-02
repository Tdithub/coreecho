# 无意识层的出口：安全暴露与消退上浮（2026-12-02）

## 链路和问题
设计稿 v50 的核心命题是「淡下去不是压下去」，但 v49 的 `unconscious`（压抑态）是**单向阀**：一旦记录进了无意识层，就再也出不来。

- 主动检索：core/memory-card.js 的 touchMemories 里，`forgetState === 'unconscious'` 直接 `continue`，连 `lastSeenAt` / `recallCount` 都不刷（这一条本身是对的——见 `[localpatch:unconscious]`）；
- 回冲复活：`recharge-revive` 的复活分支只看 `forgotten` / `fading`；
- 唯一出口：`intrude`（随机闯入，靠强心境把记录拉回来，且对每条记录一天只掷一次）。

于是「淡下去」在实现里变成了「压下去」，与设计稿自相矛盾。

取证：py 参考实现 emotion_memory_system.py:1072 的 recharge() 里其实写了
`if m.state in ("fade","unconscious") and m.W >= THETA1: m.state="active"`，
但 py 的 retrieve 只取 active + fade（:1764-1766）——这个分支同样不可达。也就是说 py 也把它写成了单向阀，JS 只是照抄了不可达的那一半。因此这不是「漏抄」，是要按设计稿补齐的缺口。

## 机制及取舍
两条新纯函数 + 一个门（core/，`FORGETTING_VERSION` 2 → 3）：

- `extinctionStep(record, safe, cfg) → { vn, safeCount }`：安全情境下 Vn 按 `extinctionRate` 消退且 `safeCount + 1`；威胁情境下按 `reconsolRate` 重巩固且 `safeCount` 归零（「刚又被吓到一次」= 暴露疗程从头数）。纯函数，不改入参。
- `extinctionRevival(record, cfg) → boolean`：只有 `forgetState === 'unconscious'` 才可能放行，且**同时**满足 `safeCount >= extinctionReviveCount`（默认 3）与 `Vn <= unconsciousVn × extinctionReviveVnRatio`（默认 0.5 × 0.4 = 0.2）。
- `exposeSuppressed(record, haystack, fcfg, mood, now)`（core/memory-card.js）：touchMemories 遇到压抑记录时不再无条件跳过，而是先过四道闸——
  1. `Vn > 0`（已经没有负性可淡的不用走这条）；
  2. 有当下心境，且 `moodVcn < extinctionSafeVn`（威胁心境不算「安全暴露」，不做）；
  3. 文本确实提到这件事（`textSimilarity` 过 `rechargeGateOf(...).relevant`，泛泛一句不算）；
  4. 距上次 `extinctionAt` 超过 `hitCooldownHours()`（默认 6h）。
  过闸后只写三样：`eValenceNeg`（消退一步）、`extinctionSafeCount`（累计安全提起次数）、`extinctionAt`；放行时改 `forgetState = 'fading'`、`fadeStreak = 0`、计数清零。
  **`W` / `recallCount` / `lastSeenAt` / `clarity` / `reviewStage` 一律不动**——它还没被真的记起，只是不再那么疼了。
- 上限：一次唤醒最多两条安全暴露（`let exposed = 0` + `exposed < 2`），否则一段话同时语到几条时会把整个无意识层推一遍。
- 白名单：`extinctionSafeCount` 必须进 normalized 白名单（clamp 0..1000），漏了会在 save/load 往返里被抹掉，疗程计数永远攒不满。
- 新参数落在 `DEFAULT_FORGETTING_CONFIG`：`extinctionReviveVnRatio: 0.4`、`extinctionReviveCount: 3`，都在 `forgetting` 下，与既有 `extinctionSafeVn` / `unconsciousVn` 同一把尺子。

取舍：
- **为什么需要「安全次数」这个新证据**：只按 Vn 判会误放——时间衰减（λ）也能把 Vn 降到很低，但那是「不疼了」，不是「能平静地想了」。设计稿要的是后者。所以判据是「Vn 够低 **且** 被安全地提起过 N 次」，两个条件都记在记录上，可审计。
- **为什么一次唤醒限两条**：出口是给「偶然被温柔提起」准备的，不是批量迁移工具；限流让上浮速度跟真实相处的节奏同步。
- **为什么不动 W**：W 是「这件事有多重要」，与「还疼不疼」是两件事。让暴露顺手抬 W 等于用情绪消退偷偷改写重要性，会污染遗忘链路的年龄判据。
- 否决「把 unconscious 直接并入 fading」：那等于取消压抑态，设计稿的四态状态机就废了。

## 影响、验证与回滚
改：core/forgetting-curve.js（版本 + 两函数 + 两默认值）、core/memory-card.js（import、白名单、`exposeSuppressed`、touchMemories 一处分支）、scripts/test-forgetting-curve.mjs（+3 条）、scripts/test-memory-card.mjs（+3 条）、全仓 `?rev=` 令牌（20261203-v12-memory → 20261203-v12-memory，95 文件 286 处，必须换完再 set_bundle 关开 coreecho）。

不改数据文件格式：`extinctionSafeCount` 缺省即 0，老卡不需要迁移。

验证：`node scripts/test-forgetting-curve.mjs` 34/34（新增：消退一步含威胁归零与不改入参、上浮判据四态与可配阈值与 0.2 边界容差、「时间衰减到很低但从未安全回想不得上浮」并循环疏散最终必能出层）；`node scripts/test-memory-card.mjs` 65/65（新增：安全反复提起 → 回到 fading 且 W/recallCount/lastSeenAt/reviewStage/clarity 全不动、计数过存盘往返不丢、四道闸 + 一次唤醒两条上限）；`node scripts/test-forget-v2-wiring.mjs`、`node scripts/test-memory-consolidation.mjs`（75 断言）全绿；`node scripts/test-core-rev-sync.mjs` 通过。

回滚：把 `FORGETTING_VERSION` 改回 2、删掉 `extinctionStep` / `extinctionRevival` / `exposeSuppressed` 与 touchMemories 那处分支，rev 令牌整体换回旧值。无状态迁移，已上浮的记录留在 fading（与正常淡化一致，不会坏）。

## 发布交接
默认即生效（不需要新开关）：只要 `forgetting.enabled` 为真、`emotionWeight.recharge.enabled` 为真，出口就活着；威胁心境 / 无心境 / 不相关 / 冷却未到四种情况都不会触发。
调参入口：`forgetting.extinctionReviveCount`（要「更慢地放下」就调大）、`forgetting.extinctionReviveVnRatio`（要「更疼才算过去」就调大）。
未发布。上真机后第一批该看的数：`memory-card.json` 里 `extinctionSafeCount` 分布、unconscious → fading 的条数（`extinctionAt` 非空却仍是 unconscious 的，就是正在疗程里的）。
