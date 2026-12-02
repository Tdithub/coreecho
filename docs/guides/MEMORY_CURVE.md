# 记忆曲线（清晰度怎么随时间掉，以及「按人分档」）

> 适用版本：`local` @ 2026-11-18 之后（P0-b）。**读完这一页就能回答：她为什么忘了这个人、为什么没忘那个人。**
> 相关：[`MEMORY_CARD.md`](MEMORY_CARD.md)（卡片结构、重要度、隐私）、[`PERSON_CARD.md`](PERSON_CARD.md)（眼前这个人的档位/份数从哪来）。

## 1. 谁在什么时候改清晰度

| 角色 | 文件 | 说明 |
| --- | --- | --- |
| **算法（唯一真源）** | `src/segment-curve.js` | 段级曲线 + 按人分档系数；纯函数，可单测 |
| **运行时入口（薄壳）** | `~/.dsh/coreecho/scripts/memory/segment-curve.mjs` | 只做「找仓库 / 找角色目录 / import / 打印」，**不含任何计算逻辑** |
| 定时触发 | `CoreEcho Reflect` 计划任务（每天 22:30）→ `scripts/scheduled/reflect.ps1` → `reflect.mjs` → 本曲线 `--apply` | 每晚一次，不需要重启进程 |
| 只读的邻座 | 桥接（`src/bridge.js`）、MCP（`qq-image-mcp`） | 只读 `memory-card.json`，不参与计算 |
| 历史遗留 | `src/memory-card.js` 的 `applyDailyDecay` / `targetClarity` | 只有 `memoryCard.legacyDecay === true` 才会跑（默认没有这个键 = 不跑）；`targetClarity` 仍被曲线外的压缩路径用，并且**它也会乘分档系数** |

薄壳加载失败时的行为（刻意设计）：打印 `关系档案模块没加载起来：<路径>（<原因>）…` 并以退出码 1 结束，**不会按旧脚本再算一遍**——否则仓库里外又会出现两套实现漂移。

## 2. 算法（一次运行做什么）

1. **并段**：按 `platform + conversationKey` 分组，间隔 ≤ **6 分钟**并成一段；`[localpatch:seg-adaptive]` 同一个说话人、中间没人插话时软窗口放宽到 **30 分钟**。
2. **段级维持率**
   - 没被命中过（`reviewStage === 0` 或无 `lastReviewedAt`）：`coldRetention(段第一天 → 现在)`，按 `curve.cold` 锚点做**对数插值**（时间取对数，避免线性尖角）。
   - 被命中过：`reviewedRetention(距上次命中)`，前 10 分钟 `1 − 0.02×(t/10min)`，之后按 `curve.hitAnchors` 线性插值，超出最后一档每满一年再 ×`curve.yearDecay`（默认 0.6，最多 20 年）。
3. **段内剥边**：按 `centrality = importance×0.7 + min(20, recallCount)×1.5` 从里到外排序，第 n 层 ×`(1 − min(1 − peelFloor, n×0.08))`；`curve.peelFloor`（默认 **0.5**，历史硬编码是 0.28）是剥边的「底线」——深层记录最低也保留 0.5 的段内维持率，不再一刀切到 0.28；`[localpatch:fresh-no-peel]` **今天/昨天的段不剥边**（刚聊过的事不该被段内排序削掉）。
4. **按人分档（P0-b 新增）**：`coef = personRetentionCoef(档位)`，`rate = min(1, base × peel × coef)`。

   | 档位 | 陌生 | 眼熟 | 熟人 | 亲近 | 自己人 | 查不到 |
   | --- | --- | --- | --- | --- | --- | --- |
   | 系数 | 0.7 | 0.85 | 1.0 | 1.2 | 1.5 | 1.0 |

   - 档位从 `relations.json` 现取：`people[uin]` → `name:<昵称>`（桌宠没有 QQ 号时靠名字）；记录侧优先用维护器写下的 `record.personTier` 戳。
   - `null`/缺失 = **查不到**（系数 1.0），**不是 0 档**——`Number(null) === 0` 这个陷阱在实现里有注释与用例守着。
   - `memoryCard.personDecay.enabled = false` 时：曲线不吃系数，`refreshPersonTiers` **一个字段都不碰**（连 `null` 都不写）。
5. **分档**：`rate ≥ 0.75` vivid → `≥ 0.5` clear → `≥ 0.25` fuzzy → 否则 trace。
6. **豁免与淘汰**
   - `pinned` 或 `importance ≥ 85` = **immutable**：`rate = 1`、不吃系数、不归档、不参与容量淘汰；
   - 从没被命中过且出生 ≥ 365 天 → `forgotten`（`reason: expired`）；
   - `fadeArchiveBelow > 0 && rate < fadeArchiveBelow`（默认 0.05）→ `forgotten`（`reason: faded`）；
   - 时间戳坏掉/缺失的记录**不按年龄淘汰**（`tsOf` 返回 0，`expired` 要求 `bornAt > 0`）——宁可留一条，也不能把「不知道什么时候记的」当 26 年前清掉。
7. **落地（`--apply`）**：容量保护（超过 `curve.capacityMax` 时淘汰最弱的 trace/fuzzy，immutable 豁免）→ 备份 `memory-card.json.bak-segcurve-<ts>` → `forgotten` 先追加进 `memory-card-full.jsonl`（`archiveReason:'curve-forgotten'`）→ 从卡里移除 → 写回 JSON（`stats.lastCurveAt / curveWritten / curveArchived / curveCapacityEvicted`）。

## 3. 写回开关（默认关，本机已开）

`memoryCard.curve.writeClarity`：

- **`false`（代码默认）**＝ 与 2026-11-15 之后线上现状逐字一致：`--apply` **只做容量淘汰**，清晰度一行都不改（报告里会写明「写回未开启」）；
- `true` ＝ 真按曲线降档/归档（先把要归档的写进全量卡，再动卡）。

为什么代码里默认关：那段时间写回被意外删掉，卡片一直「什么都记得」（802 条里 782 条 vivid）；恢复写回会让一批老记忆同时掉档，属于**用户可感知的行为变化**，所以做成显式开关。**本机已在 `~/.dsh/coreecho/config.json` 里显式打开**（`curve.writeClarity = true`、`curve.peelFloor = 0.5`）——主人 2026-11-18 看过三档数字后拍板，从 22:30 的 CoreEcho Reflect 起生效。

三档对比（2026-11-18 真卡副本 dry-run，固定 `peelFloor` 逐档跑）：

| peelFloor | 会变 | 降档 | vivid→fuzzy | vivid→clear | 升档 | 归档 |
| --- | --- | --- | --- | --- | --- | --- |
| 0.28（旧） | 321 | 314 | 219 | 86 | 7 | 0 |
| **0.5（已定）** | 312 | 305 | **2** | **303** | 7 | 0 |
| 0.7 | 25 | 5 | 0 | 5 | 20 | 0 |

0.5 的含义：长对话里排到深处的记录**只掉一档到 `clear`**，不再一口气掉到 `fuzzy`（旧行为的 219 条 `vivid→fuzzy` 缩到 2 条）；曲线仍在淡化，但不再「一刀切忘掉」。0.7 太保守（记忆库只增不减），0.28 就是旧毛病。当前档案里几乎都是「自己人」（coef 1.5），所以掉不掉主要还是看有没有被回忆过（`reviewStage`/`lastReviewedAt`）与段内层数，按人系数这次几乎没动手。

## 4. 配置（`~/.dsh/coreecho/config.json` → `memoryCard`）

```jsonc
{
  "memoryCard": {
    "curve": {
      "writeClarity": false,      // 是否真的写回清晰度（代码默认 false；本机 config 已设 true）
      "peelFloor": 0.5,           // 段内剥边底线（默认 0.5；0.28 = 历史硬编码，1 = 不剥边）
      "capacityMax": 600,          // 容量保护上限（条）
      "fadeArchiveBelow": 0.05,    // 维持率低于它就归档；0 = 永不归档
      "clarityVivid": 0.75, "clarityClear": 0.5, "clarityFuzzy": 0.25,
      "cold": [[0,1],[10,0.98],[1440,0.8],[10080,0.5],[43200,0.25],[259200,0.2],[525600,0.15]],
      "hitAnchors": [[10,0.98],[1440,0.784],[10080,0.7448],[43200,0.5586],[259200,0.3352]],
      "yearDecay": 0.6
    },
    "personDecay": {
      "enabled": true,
      "tiers": [0.7, 0.85, 1.0, 1.2, 1.5],  // 陌生→自己人
      "unknown": 1.0,                       // 查不到档位
      "min": 0.2, "max": 2                  // 每档夹取范围
    },
    "legacyDecay": false            // 打开才跑仓库里的「每天一档」旧逻辑（默认不跑）
  }
}
```

锚点时间单位是**分钟**（`10` = 10 分钟、`1440` = 1 天、`525600` = 1 年）。坏值会被 `normalizeCurve` 逐项夹回默认值。

## 5. 怎么跑 / 怎么验证

```bash
# 只看会怎么变（只读，不落盘）——安全，随时可跑
node ~/.dsh/coreecho/scripts/memory/segment-curve.mjs

# 真落盘：按 config 决定是否写回清晰度
node ~/.dsh/coreecho/scripts/memory/segment-curve.mjs --apply

# 一次性强制写回（不看 config，等价 --write 覆盖）
node ~/.dsh/coreecho/scripts/memory/segment-curve.mjs --apply --write

# 仓库侧单测
npm run test:segment-curve    # 曲线算法与落地 17 例
npm run test:person-decay     # 分档系数与接线 12 例
```

报告里要能看见：段数、改前/改后分布、**按人分档**行（档位分布 + 系数分布 + 能识别多少条关系）、会变多少条、变化明细、样例 12 行。实跑样例（peelFloor 0.5，写回开）：

```
段数 133（平均每段 6.0 条，共 803 条）
改前：{"vivid":783,"fuzzy":1,"clear":19}
改后：{"vivid":484,"clear":317,"fuzzy":2}
按人分档：开启 · 关系档案（…\relations.json，可识别 5 条）
          档位分布 陌生 0 / 眼熟 0 / 熟人 0 / 亲近 0 / 自己人 789 / 查不到 14 · 系数分布 {"1.00":39,"1.50":764}
清晰度会变 312 条（降 305 / 升 7，判归档 0 条）
```

## 6. 失败时用户看到什么

| 情况 | 输出 / 行为 |
| --- | --- |
| 仓库不在（或 `COREECHO_REPO` 指错） | `关系档案模块没加载起来：<路径>（<原因>）。确认仓库在不在，或用 COREECHO_REPO 指到仓库根，再重跑。` → 退出码 1，**不按旧逻辑继续算** |
| 角色目录读不到 | `characters/current.json 没有 dir：<路径>——不知道当前角色是哪个` |
| 记忆卡不存在 | `读不到记忆卡：<路径>（角色目录指错了？）` |
| 记忆卡坏 JSON | `记忆卡不是合法 JSON：<路径>（…）——先修文件，别硬写` |
| 记忆卡没有 records | `记忆卡里没有 records 数组：<路径>` |
| 关系档案读不到 / 坏 JSON | **不报错**：档位索引为空 → 全部「查不到」系数 1.0（曲线照跑） |
| 归档写入全量卡失败 | 报告里 `⚠ 归档写入失败：…`，退出码 1；卡内 `forgotten` 记录**不会**被移除（避免真丢） |

## 7. 已知边界

- 曲线每晚只有一次；白天新产生的记录要等到 22:30 才第一次参与计算。
- `personTier` 戳由维护器写；如果 `relations.json` 改了档位，卡片要等下一次维护（或手动 `--apply`）才反映。
- 「自己人 1.5」只影响**曲线**里那条记录的 `rate`；`record.weight`（情绪加权）走的是另一条 `affectL` 逻辑（`0.2×tier + 0.2×points/40`），两者不要混着解释。
- 仓库外薄壳没有自动化测试（文件不在仓库里），只做了手工调用 + 静态检查；改它之后请至少跑一次 dry-run。
- `curve.writeClarity` 打开后第一次运行会一次性降 300+ 条（本机默认 `peelFloor 0.5` 时是 305 降 / 7 升）——这是**预期**；想再温和一点就调高 `peelFloor`（0.7 时只降 5 条），想完全冻结就 `peelFloor: 1`。
