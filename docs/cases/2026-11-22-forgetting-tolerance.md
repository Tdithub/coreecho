# 2026-11-22 forgetting v2：W 主导 + 闪光耐受 + 永久残底

> 需求原话（用户 m03428，2026-11-22 02:01）：
> 「forgetting（W 主导遗忘 + 逐标签衰减）——以 w 主导，这个遗忘主要是低权重的曲线，
> 高权重会被闪光类提升增加耐受，按文档设计来」

## 1. 交付

| 文件 | 改动 | 说明 |
|---|---|---|
| `src/forgetting-curve.js` | `FORGETTING_VERSION` 1→2，+97/−14 | ① 七细标签 `g` 表（英文 + 中文别名，六粗档保留）；② 闪光耐受；③ 永久记忆残底 `wFloor`；新增 `wFloorOf()` |
| `scripts/test-forgetting-curve.mjs` | +96/−12，18→23 个 `test()` | 七细标签、闪光 λ 打 3 折（exp 与 power 两形态）、残底不跌破、残底不抬升、配置钳制、`wFloorOf` 判定理由 |
| `scripts/dryrun-forgetting.mjs` | +46 | 新增 `[7]` 段：走真实 `stepForgetting` 路径对比「有/无残底」、统计永久记忆条数、闪光耐受的保留率增量；`[8]` 只读确认 |
| `package.json` | +1 | 新增 `test:forgetting-curve`（之前测试文件存在但没挂 npm script） |
| `docs/CORE-CENTRIC-ARCHITECTURE.md` | 2 行 | §2.3 gap 表：§22 W_FLOOR 标已完成、§27b 衰减侧标已完成 |

## 2. 链路机制

原曲线（v1）已按大纲实现 λ / exp·power / 淡化池状态机，但只做了「低权重往下掉」这一半。
用户要的另一半是「高权重有耐受」，v1 根本没接 —— 闪光灯记录 `flashbulb:true`、
`flashDecayFactor:0.3` 是 `src/memory-consolidation.js` 里的纯函数产物，`forgetting-curve.js`
从来没读过这两个字段。补齐后：

```
低权重记录：W ← W·(1−λ)            λ = λ0·e^(−ρ·I)·g(label)        ← 曲线照旧
闪光类记录：W ← W·(1−λ·0.3)        （power 形态则把指数 d 乘 0.3）  ← 耐受
永久记录：  W ← max(衰减结果, min(0.2, W_旧))                      ← 残底，只兜底不抬升
            且 state 恒为 active（永不进淡化池/遗忘）
普通记录：  可一路掉到 θ2 以下，连续 mFade 步判遗忘
```

要点：

1. **两层各司其职**：曲线管「低权重往下掉」，残底管「高权重不归零」。
   残底不是「给高权重再加一个 boost」，而是**不让它跌破 0.2** —— 加 boost 会让 W 虚高，
   地板才是「她不会彻底忘了这件事」的正确表达。
2. **闪光耐受落在速率参数上**：exp 形态乘 λ；power 形态乘指数 d（因为 power 的「掉多少」
   由 d 决定，乘 W 没用 —— 乘性衰减里乘 W 等于不改变相对速率）。
3. **永久记忆判定**（`wFloorOf`）：`pinned` / `anchor`（首次互动锚点）/ `flashbulb` /
   `importance ≥ 85`，四条任一命中。前两条原本就在 `refreshForgetting` 里被跳过或
   语义上永不遗忘，这次把它们统一成一条可配置的判据。
4. **只兜底不抬升**：已经低于地板的历史记录（手工改过、老数据）保持原值，不凭空涨回去 ——
   `Math.max(decayed, Math.min(floor, before))`。
5. **七细标签是「乘子」不是「绝对值」**：大纲 §3.3 的 joy 1.0 … disgust 1.2 照抄，
   但绝对量级仍由 λ0 决定，标签只调快慢 —— 与「符号只调通路、不进 W」同一纪律。

## 3. 沙盒验证

- `npm run test:forgetting-curve` → **23/23 通过**（原 18 条全绿，新增 5 条）。
  - 闪光：`λ_eff = λ × 0.3`（精确断言）；exp 30 天后闪光 6.0 → 闪光 5.86 vs 普通 5.66；
    power 形态 200 天同样保留更多；`flashbulb:false` 时与旧行为逐位相同。
  - 残底：`pinned/anchor/flashbulb/importance:90` 四条各跑 `steps:3650` 天，
    W 均不低于 0.2 且 `state === 'active'`、`streak === 0`；普通记录
    `0.12 × 0.995^400 ≈ 0.016` → `state === 'fading'`、`streak === 1`。
  - 不抬升：`{weight:0.05, pinned:true}` 走一步后 `≤ 0.05`。
- `npm run test:memory-card` → 36/36 通过（`refreshForgetting` 未改，兼容性回归）。
- 真卡只读试算（822 条，`characters/char-mw5te5m9/memory/memory-card.json`，
  `node scripts/dryrun-forgetting.mjs 365 exp`）：

| 项 | 数值 |
|---|---|
| 永久记忆（pinned/anchor/flashbulb/importance≥85） | 7 / 781 条 |
| 365 天后 W 合计 | 1072.5 → 234.7（保留 21.9%） |
| 365 天后落档 | 活跃 781 / 淡化池 0 / 遗忘 0 |
| 有残底 vs 无残底 | W 合计 243.0 vs 243.0（这 7 条本来就还在 0.2 以上，地板暂未触发） |
| 若全部当闪光灯 | W 合计 234.7 → 674.5（多保留 187.3%） |

- 只读确认：跑完卡文件字节未变 ✅

## 4. 重要发现：θ 阈值与真实 W 刻度不匹配（已拍板 A）

真卡 781 条非 pinned 记录的 **W 均值 1.37**（不是 0~10 的中段），一年衰减后 **最低 0.169**；
而 `θ1=0.1` / `θ2=0.05` 是按 0–10 刻度定的 —— 意味着：

- 一年内**没有任何一条**会掉进淡化池或遗忘档（要再约 1.5~3 年才够）；
- 但 W 在 21.9% 保留率下已经明显拉开排序差距 —— 「遗忘是排序上的淡出，不是删除」
  （`DEFAULT_FORGETTING_CONFIG.lambda0` 注释里 2026-11-19 的拍板）语义是成立的。

两条路：
- **A（按文档原样）**：θ1/θ2 不动。遗忘只负责「淡出排序」，不追求制造「遗忘档」；
  想让某个记录彻底消失，走主动 forget/归档，不靠衰减。
- **B（校准成真实刻度）**：把 θ1 提到 ~0.4、θ2 提到 ~0.25，一年后会有大批记录进淡化池。
  这只改 `forgetState` 标签与后续检索偏置，不删记录 —— 但会改变她「觉得自己记得什么」的
  自我叙事，属于行为级变化，需要单独灰度。

**用户 2026-11-22 拍板 A**（原话：「> A（推荐）」）。θ1/θ2 保持 0.1/0.05，遗忘的职责
固定为「排序上的淡出」，**不制造遗忘档**；要彻底忘掉某条记录走主动 forget/归档。

## 4.1 观察档（只算不写，2026-11-22 新增）

拍板 A 只回答了「阈值不动」，没回答「现在要不要真开」。按项目一贯纪律
（先 shadow 观察、不直接点火，见 2026-11-21-core-shadow.md），本轮补了一档
**遗忘观察档**：每天算一次「假如开了会怎样」，**一个字段都不写**。

| 层 | 落点 | 行为 |
|---|---|---|
| 纯函数 | `src/forgetting-curve.js` 的 `shadow` 开关 | 与 `enabled` 互斥，`enabled` 优先 |
| 试算 | `src/memory-card.js` 的 `shadowForgetting(card,cfg,now)` | 与真实路径同样跳过 pinned/已遗忘；逐条走 `stepForgetting` 但**不改记录**；返回 `would{records,decayed,fading,forgotten,permanent,retained,minWeight,samples}` |
| 节流 | `refreshForgetting` | `lastForgetShadowDate` 一天一次，不占 `lastForgetDate`（两者日戳独立） |
| 落盘 | `plugins/coreecho/lib/memory-card.js` 的 `appendForgettingShadow` | 写 `<角色>/memory/forgetting-shadow.jsonl`，一天一行，1MB 滚 `.1`，失败只 warn |

边界：
1. 样例最多 3 条，**只含 id / 衰减前 W / 衰减后 W / state，不含正文**；
2. 试算**不改** `weight` / `fadeStreak` / `forgetState` / `updatedAt`（测试用整卡 JSON 相等锁死）；
3. 失败/不可写只记日志，不影响维护主流程；
4. 观察档不写 `lastForgetDate`，将来真开 `enabled` 不会「以为今天已经跑过」。

生产配置 `memoryCard.forgetting = { enabled:false, shadow:true }`（备份
`~/.dsh/coreecho/backups/config.json.bak-forgetting-shadow-20261122-0218`）。
**行为仍然零变化**：`enabled!==true` 且 `shadow===true` 时只做试算 + 写一行观测。

## 5. 爆炸半径

纯函数 + 默认关。生产配置 `memoryCard.forgetting` 是
`{ enabled:false, shadow:true }`（观察档，2026-11-22 开），线上行为**零变化**：
`refreshForgetting` 在 `enabled!==true` 时不碰任何记录，只多写一行
`forgetting-shadow.jsonl`（聚合数字 + 3 条无正文样例）。真正会改行为需要
配置 `enabled:true` + 宿主 reload。

## 6. 回滚

回滚观察档：把配置里的 `shadow` 改回 `false`（或 `enabled:false, shadow:false`），
下次维护就不再试算；`forgetting-shadow.jsonl` 可直接删（纯观测，无读取方）。
回滚 v2 本体：`git revert` 本提交即可（纯函数 + 测试 + 文档，无 schema 迁移；
记录上的 `flashbulb` 字段即使被写上也只是被旧版本忽略）。

## 7. 残余

1. **闪光标记还没人打**：`applyFlashbulb` 仍零调用方，记忆卡 ingest 不写 `flashbulb:true`，
   所以闪光耐受目前只是「能力在位」，真实记录一条都没有标记。观察档的「全当闪光灯」
   对照组可以用它估上限，但标不到真实记录上。
2. **观察档还没有读取方**：`forgetting-shadow.jsonl` 目前只有写、没有汇总脚本/界面；
   攒几天数据后要补一个 `--report`（照 `scripts/summarize-core-shadow.mjs` 的格式）。
3. **power 模式**只在沙盒验证过，真卡试算默认跑 exp。
4. **RIF / advance**（§11/§23）仍然缺，本轮没碰。
5. 记忆卡维护日志的「新增 QQ 579 条」措辞问题（命中≠新增）仍未修。

## 发布交接块（可直接转发）

```
【coreecho 改动待发布】forgetting v2 —— W 主导遗忘 + 闪光耐受 + 永久残底 + 观察档
分支 local/direct，提交：<commit>，源文件 7 个
1) src/forgetting-curve.js：FORGETTING_VERSION 2；
   - 七细标签 g 表（joy/calm/anger/sadness/fear/disgust/surprise + 中文别名）
   - 闪光耐受：flashbulb 记录 λ（power 形态为 d）× flashDecayFactor(0.3)
   - 永久残底 §22：pinned/anchor/flashbulb/importance≥85 不跌破 wFloor(0.2)，状态恒 active
   - 新导出 wFloorOf(record,cfg) -> {permanent,floor,reasons}
   - 新开关 shadow（只算不写，与 enabled 互斥、enabled 优先）
2) src/memory-card.js：shadowForgetting() 试算 + refreshForgetting 观察档分支 +
   createEmptyCard 加 lastForgetShadowDate；维护返回 forgetting{shadow,skipped,would}
3) plugins/coreecho/lib/memory-card.js：appendForgettingShadow() 写
   <角色>/memory/forgetting-shadow.jsonl（一天一行，1MB 滚 .1，失败只 warn）
4) scripts/test-forgetting-curve.mjs 18→23 条（七细标签/闪光/残底/不抬升/钳制）
5) scripts/test-forgetting-shadow.mjs 新增 7 条（只算不写/一天一次/enabled 优先/无正文）
6) scripts/dryrun-forgetting.mjs 新增残底与闪光对照段（只读）
7) package.json 挂 test:forgetting-curve、test:forgetting-shadow
行为影响：零（enabled:false + shadow:true，只多写一行观测）
生效方式：观察档改配置即生效（每次维护现读）；真要衰减需 memoryCard.forgetting.enabled=true
          改 src/*.js 需重启宿主进程，光重启桥接不够
回滚：配置 shadow:false 即停观察；v2 本体 revert 单提交
已拍板：θ1=0.1/θ2=0.05 保持文档原值（用户 2026-11-22 选 A）——
        遗忘只做「排序上的淡出」，不制造遗忘档；要彻底忘掉走主动 forget/归档
```