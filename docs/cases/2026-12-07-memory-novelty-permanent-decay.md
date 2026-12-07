# 长期记忆也衰减 + 新颖值入库（2026-12-07）

> 用户原话：「让长期记忆也有衰减，还有新颖值」+「先 2（归档）+ 迁移改成 core 内 + 重启一次 DSH」。

## 1. 现象

- 长期记忆（置顶 `pinned` / 重要 `importance≥85` / 锚点 / 闪回 / schema）的 `weight` 永远不会变：
  `refreshForgetting` 循环里 `if (record.pinned === true) continue;`、`if (record.marked === true) continue;`
  直接把这类记录**整条跳过**，一年后权重还是入库时的 5。
- 「新颖值」只有 `perceive()` 那条路径才写（桥接侧），走 `addMemoryRecord` 入库的记录 `novelty` 恒为 `null`；
  而选择性编码闸门读的正是 `salience`（= 0.3×novelty + …），所以闸门对入库记录**形同不存在**。

## 2. 根因（机制层，不是「哪行写错了」）

1. **所有权错位**：`weight` 的衰减者只有 `core/forgetting-curve.js:stepForgetting`，但它对「永久记忆」只做了
   `wFloorOf()` 兜底（`wFloor` 固定 0.2），而 `refreshForgetting` 又用 `continue` 把 pinned/marked 排除在循环外——
   两层叠加的结果是「永久记忆既不衰减、也没有可观测的衰减量」。
2. **新颖值只算了一半路径**：`salienceOfInbox()` 依赖 `input.novelty`，但入库路径 `addMemoryRecord()` 从不计算它，
   于是 `selectiveEncoding` 对真实流量恒为「不拦」。历史 2704 条记录的 `novelty` 全是 `null`。
3. **地板是绝对值 0.2**：永久记忆衰减到 0.2 后权重被钉住，长期看等于「永久记忆的权重不可观测也不可比较」。

## 3. 修法

| 文件 | 改动 |
| --- | --- |
| `core/forgetting-curve.js` | 新增 `permanentFloor: 0.12`（按比例，随入库权重缩放）、`permanentDecayFactor: 0.35`（永久记忆衰减得比普通慢）、`noveltySlowdown: 0`（默认关，先只做记录与回填，不拿它动 λ）；`wFloorOf()` 改为返回 `{ permanent, floor }`，`floor = permanentFloor ?? wFloor`；`rateFactors()` 统一算「永久因子 × 新颖因子」；`lambdaOf/powerDecay/decayWeight` 都吃这两个因子 |
| `core/memory-card.js` | `noveltyOfInbox()` 抽出（1 − 同会话最近 10 条最大 Dice 相似度）；`addMemoryRecord()` 入库即写 `novelty` + `noveltySource='ingest'`；新增 `ensureNovelty()`（只跟更早记录比、幂等、`chunk` 分批、标 `backfill`）；`normalizeRecord` 白名单加 `novelty`/`noveltySource`；`refreshForgetting` 删掉 pinned/marked 两条 `continue`（**可以淡、永远不被遗忘**）；`maintainMemoryCard` 里 `ensureNovelty` 排在 `refreshEmotionFade` 之后、`refreshForgetting` 之前，结果写 `card.stats.noveltyBackfill` |

**配置（默认值，都可关）**：

```json
"forgetting": { "permanentFloor": 0.12, "permanentDecayFactor": 0.35, "noveltySlowdown": 0 }
```

`noveltySlowdown=0` 是刻意的：11-19 那次实测过，`0.2` 会让「停 10 天补 10 步」的数值漂移（0.843→0.826），
在没有观测数据前不动 λ——先让 `novelty` 落盘、可回填、可统计，再决定要不要让它进衰减速率。

## 4. 验证

```bash
node scripts/test-memory-novelty.mjs      # 5/5（新增：入库即算/空文本/回填分批/pinned 衰减但恒 active/真跑 refreshForgetting）
node scripts/test-memory-card.mjs         # 75/75（pinned 断言改成「两条都衰减、pinned 更慢、恒 active」）
node scripts/test-forgetting-curve.mjs    # 34/34（0.2 地板断言改 permanentFloor）
node scripts/test-forgetting-shadow.mjs   # 7/7（一年后 >= 0.12）
node scripts/test-year-scale.mjs          # 通过（残底断言改 permanentFloor）
node scripts/test-round-trap.mjs          # 通过（同上）
node scripts/test-forget-v2-wiring.mjs    # 通过（noveltySlowdown 默认 0 时数值恢复）
node scripts/bump-rev.mjs 20261207-v16    # 全仓 rev 同值（102 文件 / 342 处）
npm run test:audit                        # 见下方交接块
```

**踩过的坑（已写进测试注释）**：`Number(null) === 0` 且 `Number.isFinite(0) === true`——
`ensureNovelty` 的「有没有值」判断必须先 `!= null` 再 `isFinite`，否则「没值」被当成「值是 0」直接跳过，回填永远 0 条。

## 5. 爆炸半径

- 读 `core/memory-card.js` 的进程：桥接（`src/bridge/memory-card.js` 宿主 shim）与桌面核心宿主；两者共享同一张卡。
- 改动只影响**新写入**与**日常维护**，不迁移旧数据：`novelty` 缺失的历史记录由 `ensureNovelty` 分批补（每轮 400 条）。
- 永久记忆的 floor 从 0.2 → 0.12：权重会真的往下走，但 `forgetState` 恒 `active`、永不被遗忘——这是用户要的语义。
- 不改任何文件格式；`novelty`/`noveltySource` 是可选字段，老卡读进来为 `undefined`，`normalizeRecord` 补默认。

## 6. 回滚

`git revert` 本批提交即可；若只想停用新语义而不回滚代码：
`forgetting.permanentFloor` 改回 `0.2`（等价旧地板）、`permanentDecayFactor` 改 `1`（永久记忆不衰减）。
`ensureNovelty` 的回填是幂等的，停用后已写上的 `novelty` 不影响任何判定。

## 7. 残余

- **归档（用户选的「先 2」）本批未做**：需要先把「冷记录移出主卡」的判据与月分档格式定下来，并做 dry-run 出数字后再动真实卡（会改用户数据，按铁律 6/10 要先问）。
- `noveltySlowdown` 默认 0：新颖值目前只参与「选择性编码闸门」与「观测」，还没进衰减速率。
- 死配置 8 项（`socialV2.tokenGuard` 等）仍在仓库 `config.json` 里，等用户点头再清。

## 8. 与手机侧 `memory-stage` 的关系（2026-12-07 16:20 用户拍板）

用户决定「按照手机端的新框架吧」→ 分层与归档**以 `core/memory-stage.js` 为准**，本 case 的两项改动
（`forgetting.permanentFloor` 慢衰、`ensureNovelty` 入库即算）不另立体系，只作为 stage 的 **W 输入**：

| 关注点 | 归谁 | 说明 |
| --- | --- | --- |
| 三态分层（staging/long/archive） | 手机侧 `memory-stage.js` | `stage` 字段是唯一分层语义，PC 侧不再自建 |
| 晋升/降级门槛（W≥7 / <5.95 滞回） | 手机侧 | `refreshMemoryStages` 默认关，灰度开 |
| 永久记忆**不掉层** | 手机侧 `isPermanent` → 恒 `long` | 与本节「permanent 也衰减」不冲突：W 会降，但不因此降层 |
| 永久记忆 W 不归零 | 本 case `permanentFloor` 0.12 | 手机侧 `needsFloor` 用 `cfg.permanentFloor ?? 0.12` 消费同一常量 |
| 新颖值（记录字段 `novelty`） | 本 case `ensureNovelty` | 手机侧 `releaseBlockedOnFreshness` 用它判断「新颖度高但被闸门挡」 |
| 归档落地 | 手机侧（未完成） | 本 case 原计划的「归档」不再单独实现 |

共存验证：`test-memory-card` **75/75**（含 §13f 新颖度参与检索排序）、`test-memory-stage` **10/10**、`test-memory-novelty` **5/5**；
`memory-stage` 默认 `enabled=false`，所以本次合并不改变线上行为。
