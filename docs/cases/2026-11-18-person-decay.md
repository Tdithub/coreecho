# 2026-11-18 衰减按人分档 + 曲线搬进仓库（P0-b）

## 现象

- 用户看到什么（原话）：「P0-b 衰减按人分档（targetClarity 乘 tier retention 系数，低分量的人忘得更快）」。
- 排查时发现的**既有问题**（用户没看到，但确凿）：
  1. 线上那条「每天最多降一档」的遗忘逻辑**早就不跑了**——`memoryCard.legacyDecay` 从未配置，`maintainMemoryCard` 里那条分支永不进入；
  2. 真正改清晰度的 `scripts/memory/segment-curve.mjs` 在**仓库之外**（`~/.dsh/coreecho/`，就地手改，几十个 `.bak-*`）；
  3. 那份脚本自 **2026-11-15** 起「只算不写」：`--apply` 里那行 `rec.clarity = next` 在某次改动中消失了，只剩容量淘汰。线上 802 条记录里 782 条 vivid（最老 11-07）就是证据。
- 复现步骤：`node scripts/memory/segment-curve.mjs --apply` 后看 `memory-card.json` 的 clarity 分布——纹丝不动，只有备份文件在增加。
- 影响面：只影响清晰度这一层（展示与注入排序），**不丢数据**（正文仍在，全量卡 append-only），可回滚（每晚都留 `.bak-segcurve-<ts>`）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 桌面端（web 端口本轮为 57225→64568，桥接自行发现） |
| CoreEcho 版本 | `local` 分支 @ `191eed4`（P1 合并后） |
| 安装方式 | git（工作树 `C:\Users\Muxi\coreecho-person-card`，分支 `feat/person-card`） |
| 其它相关版本 | Node v24.12.0；角色 `char-mw5te5m9`（小鲸鱼），记忆目录 `~/.dsh/coreecho/characters/char-mw5te5m9/memory` |

## 根因

- 代码位置：
  - 死分支：`src/memory-card.js:3008`（改动前行号）`if (cfg.legacyDecay === true && …) applyDailyDecay(...)`；`legacyDecay` 不在 `DEFAULT_MEMORY_CARD_CONFIG`，线上 `config.json` 的 `memoryCard` 只有 `{hitCooldownHours: 6}`。
  - 真实现：`~/.dsh/coreecho/scripts/memory/segment-curve.mjs`（223 行，硬编码角色目录，`import` 仓库的 `normalizeCurve`）。
  - 写回丢失：该脚本 `.bak-hit-rename-*` / `.bak-yearchive-*` / `.bak-yearexpiry-*` 里都有 `if (APPLY && rec.clarity !== next) { rec.clarity = next; changed += 1 }`，而 2026-11-15 06:35 之后的版本（含当前文件）没有这行。
- 问题链条：清晰度 = 注入排序与卡片取样的输入；清晰度不再下降 → 卡片看起来「什么都记得」→ 老记忆永远占着卡位（容量告警与压缩压力上升），而「按人分档」这类策略在死代码上无从落地。
- 为什么之前没发现：`applyDailyDecay` 与 `targetClarity` 有完整单测（`scripts/test-memory-card.mjs`），但单测直接调函数、不经过 `maintainMemoryCard` 的开关判断；仓库外那份脚本没有任何自动化测试（不在 `test-audit.mjs` 清单里），写回丢失只能靠肉眼比对备份文件。

## 完整逻辑（给用户看的那一遍）

- **链路**：`CoreEcho Reflect`（Windows 计划任务，每天 22:30）→ `~/.dsh/coreecho/scripts/scheduled/reflect.ps1` → 先跑 `scripts/memory/reflect.mjs`（回想/深化）→ 再跑 `scripts/memory/segment-curve.mjs --apply`。**只有这一个进程**读改 `memory-card.json` 的 clarity；桥接（PID 27012）与 MCP（PID 23484）都只读它。
- **机制**：
  1. 段（面）：按 `platform + conversationKey + 间隔` 把记录并成段——**6 分钟**硬窗（同一场对话），**30 分钟**软窗（同一个说话人、中间没人插话）。
  2. 段级维持率 `base`：从没被命中过 → `coldRetention(段第一天到现在)`；被命中过（有 `reviewStage` 与 `lastReviewedAt`）→ `reviewedRetention(距上次命中)`。两条曲线都按 config 的锚点做**对数插值**（`cold` 6 档、`hitAnchors` 5 档 + 每年 ×0.6）。
  3. 段内剥边：按 `centrality = importance×0.7 + min(20,recallCount)×1.5` 从里到外排序，第 n 层 ×`(1 − min(1 − peelFloor, n×0.08))`；`curve.peelFloor` 默认 **0.5**（历史硬编码 0.28）；**今天/昨天的段不剥**（`[localpatch:fresh-no-peel]`）。
  4. **本次新增**：按人分档系数 `coef = personRetentionCoef(档位)` —— 陌生 0.7 / 眼熟 0.85 / 熟人 1.0 / 亲近 1.2 / 自己人 1.5（查不到档位 = 1.0）。`rate = min(1, base × peel × coef)`；`pinned` 或 `importance ≥ 85` 是 immutable，`rate = 1`、不吃系数、不归档、不参与容量淘汰。
  5. 档位从 `relations.json` 现取：`people[uin]` 优先，其次 `name:<昵称>`；记录侧优先用 `record.personTier` 戳（由维护器在每轮写），没有才现算。
  6. 归档：`rate < fadeArchiveBelow(0.05)` 或「从没命中过且出生 ≥ 1 年」→ `forgotten`，**先追加进 `memory-card-full.jsonl`（`archiveReason:'curve-forgotten'`）再从卡里移除**；写回前必先备份 `.bak-segcurve-<ts>`。
- **爆炸半径**：1 个进程（每晚的 Reflect）× 1 个读者（只读的桥接与 MCP）× 静默=3 → **3 分**（最低档）。碰用户数据（记忆卡），但每次落地都有备份 + 全量卡兜底；不花钱、不碰密钥。
- **取舍**：
  - A：只改仓库里的 `targetClarity`（最小改动）——**否决**，因为它根本不在这条链路上，改了等于改死代码。
  - B：把曲线算法搬进仓库（`src/segment-curve.js`），仓库外脚本退成薄壳 —— **采纳**。收益：算法可单测、可评审、与 `normalizeCurve`/`personRetentionCoef` 同源，角色目录不再硬编码；成本：多一层动态 import（加载失败必须显式报错）。
  - 写回开关：搬进来时**顺手把丢掉的写回恢复了**，但默认 `curve.writeClarity: false` = 与线上现状（只做容量淘汰）**逐字一致**；要不要真降档由用户明确决定（见「没验证到的部分」）。
- **生效与重启**：曲线只在每晚 22:30 的 `CoreEcho Reflect` 里跑——**不需要重启任何进程**（薄壳每次运行都会重新 import 仓库模块）。桥接与 MCP 完全不参与这个改动。想手工看效果就自己跑一次（见下）。

## 修法

- 改了什么：
  - 新增 `src/segment-curve.js`（约 400 行，纯函数）：`tsOf/stageOf/coldRetention/reviewedRetention/clarityOf/centrality/buildSegments/planClarity/applyClarityPlan/runSegmentCurve/formatSegmentCurveReport`，语义逐条照搬仓库外那份，并修掉三件事：角色目录由调用方传入、`curve.writeClarity` 控制写回（默认 false）、报告里的「变动 N 条」把清晰度变化也算进去。
  - `src/memory-card.js`：`DEFAULT_CURVE.writeClarity=false`；新增 `DEFAULT_PERSON_DECAY`（`tiers:[0.7,0.85,1,1.2,1.5]`、`unknown:1`、`min:0.2`、`max:2`）、`normalizePersonDecay`、`personRetentionCoef`、`loadPersonTierIndex`、`personTierKeysOf`、`personTierOf`、`refreshPersonTiers`；`normalizeRecord` 白名单加 `personTier`/`personTierAt`；`targetClarity` 在保底之后乘 `personRetentionCoef`；`maintainMemoryCard` 在归档之后、legacy 分支之前调 `refreshPersonTiers`（记录戳），返回值加 `personTiers`。
  - `~/.dsh/coreecho/scripts/memory/segment-curve.mjs` 退成薄壳（原文件备份为 `segment-curve.mjs.bak-personcard-20261118-185400`）：解析 `characters/current.json` 拿角色目录、动态 import 仓库模块、保留 `--apply`、新增 `--write`（显式强制写回），加载失败**非零退出且不按旧逻辑继续算**。
- 为什么选这个方案：见「取舍 B」。更简单的方案（只改 `targetClarity`）不动线上真实行为，等于没做。
- 回滚方式：
  1. 只想停写回：`memoryCard.curve.writeClarity = false`（默认值，改一行配置即回到「只算不写」）；
  2. 想停分档：`memoryCard.personDecay.enabled = false`（`refreshPersonTiers` 会完全不碰字段，曲线系数全 1）；
  3. 想整体回退：把 `segment-curve.mjs.bak-personcard-20261118-185400` 拷回原位（薄壳→旧脚本），仓库侧 revert 对应提交；记忆卡本身每晚都有 `.bak-segcurve-<ts>` 可回档。

## 验证

- 自动化：
  - `npm run test:segment-curve` → **18/18**（`tsOf` 坏时间不误杀、两条曲线插值、段窗口、分档系数方向、immutable、一年过期、容量保护、写回开关、**写回与容量淘汰的先后（淘汰不许被写回刷掉）**、dry-run 不落盘、坏输入报错、报告文案）。
  - `npm run test:person-decay` → **12/12**（系数映射与夹取、`null≠0`、档位索引与 `name:` 兜底、认谁顺序、戳穿过 `loadMemoryCard → saveMemoryCardOutputs`、`targetClarity` 分档、关掉时与改造前一致、维护器接线、配置白名单）。
  - `npm run test:audit`（工作树）= **149/159**；合并后 live = **150/159**（P1 基线 148/157，本次 +2 就是上面两个新测试；9 项既有失败与基线逐项一致，工作树另有 `test-stickers.mjs` 因缺被 `.gitignore` 排除的本机 `config.json`）。
- 失败路径（用户看到什么 / 下一步 / 失败分支断言）：
  - 薄壳加载不到仓库模块：`关系档案模块没加载起来：<路径>（<原因>）。确认仓库在不在，或用 COREECHO_REPO 指到仓库根，再重跑。` + 退出码 1（断言：`node --check` + 用不存在的 `COREECHO_REPO` 实跑，退出码确为 1）；
  - 记忆卡读不到 / 坏 JSON / 没有 records：`读不到记忆卡：<路径>（角色目录指错了？）` / `记忆卡不是合法 JSON：<路径>（…）——先修文件，别硬写` / `记忆卡里没有 records 数组：<路径>`；
  - 坏时间戳（`createdAt` 缺失或非法）不会被当成「26 年前的记忆」直接清掉（`tsOf` 返回 0 且 `expired` 要求 `bornAt > 0`）。
- 手工/集成验证（贴关键输出，真卡副本上 dry-run）：
  ```
  段数 132（平均每段 6.1 条，共 802 条）
  改前：{"vivid":782,"fuzzy":1,"clear":19}
  改后：{"vivid":474,"clear":105,"fuzzy":223}
  按人分档：开启 · 关系档案（…\char-mw5te5m9\relations.json，可识别 5 条）
            档位分布 陌生 0 / 眼熟 0 / 熟人 0 / 亲近 0 / 自己人 788 / 查不到 14 · 系数分布 {"1.00":39,"1.50":763}
  清晰度会变 312 条（降 305 / 升 7，判归档 0 条）
  真卡未改动：true（mtime/size 均未变）
  ```
  薄壳实跑（`COREECHO_REPO` 指工作树）：dry-run 退出码 0；`COREECHO_REPO` 指不存在的目录 → 退出码 1 且打印可行动错误。
- **软化剥边 + 打开写回（2026-11-18 主人拍板）**：样例显示降档主因是「段内剥边」（降档 314/316 有剥边参与），不是按人系数。于是新增 `curve.peelFloor` 旋钮并跑三档对比——0.28 时 219 条 `vivid→fuzzy`、0.5 时只 2 条 `vivid→fuzzy`（深层记录只掉到 clear）、0.7 时几乎冻结。主人选定 **`peelFloor = 0.5`**，并同时**打开 `curve.writeClarity`**。落地：代码默认改 0.5；`~/.dsh/coreecho/config.json` 的 `memoryCard.curve` 显式加 `writeClarity: true` + `peelFloor: 0.5`（运行时配置，不在仓库里）。
- **真卡实跑（2026-11-18 21:23 / 21:49，等价于每晚 22:30 那一趟）**：`node ~/.dsh/coreecho/scripts/memory/segment-curve.mjs --apply`，退出码 0。
  ```
  第一次：段数 133（803 条）改前 {"vivid":783,"fuzzy":1,"clear":19} → 改后 {"vivid":492,"clear":309,"fuzzy":2}
          清晰度会变 304 条（vivid→clear 295 / vivid→fuzzy 2 / fuzzy→clear 1 / clear→vivid 6）· 归档 0 条
  第二次（修完顺序 bug 后）：改前 {"vivid":492,"clear":309,"fuzzy":2} → 改后 {"vivid":481,"clear":320,"fuzzy":2}
          清晰度会变 11 条 · 容量淘汰 2 条 · 归档 2 条（记录 803 → 801，全量卡 3445 → 3447 行）
  第三次（空跑复核）：清晰度会变 2 条 · 归档 0 条 —— 已收敛，不抖动
  ```
  备份文件每次都建（`memory-card.json.bak-segcurve-<ts>`）；无 `.tmp` 残渣。
- **实跑抓到的 bug（已修，`516da91`）**：第一次 `--apply` 的报告自相矛盾——「容量淘汰 1 条 · 归档 0 条」而条数一条没少。根因是仓库外那份历史顺序「先淘汰、后写回」：淘汰把最弱的 fuzzy 标成 `forgotten`，紧接着的写回又按计划把它刷成 `clear`，淘汰等于没发生。修法：**写回移到淘汰之前**，淘汰按写回后的清晰度挑最弱（谁都不会被刷回去）。回归用例：101 条压 1 条，`weak`（会被上抬）与 `other`（保持 fuzzy）并存 → 受害者必须是 `other`，归档 1 条、条数真的 -1。
- 观察到的行为（如实记，供以后判断该不该调）：容量保护的受害者只按「清晰度 trace/fuzzy + importance 升序」挑，`importance 78` 的 pet 主人记忆也被淘汰进了全量卡（`pinned` 与 `≥85` 才豁免，`minOwnerImportance: 65` 这条主人保护在容量淘汰里**没有**生效）。全量卡里可恢复，但**这是待主人拍板的设计问题**。
- 没验证到的部分（老实写）：
  1. 22:30 那一趟真实定时任务本身（我手工跑的等价调用；`reflect.ps1` 里前一步 `reflect.mjs` 未参与验证）；
  2. `personTier` 戳还没在真卡上出现（真卡 801 条全是 `null`）——因为写戳的 `maintainMemoryCard` 跑在常驻进程里（桥接 12:38 起、DSH 宿主 11:04 起），内存里还是改动前的 `src/memory-card.js`；**系数本身不依赖这个戳**（曲线会现场读 relations.json），但要看到戳得等下一次进程重启；
  3. 分档系数方向是对的，但「自己人 1.5 × cold 曲线」够不够慢，需要几周真实数据才能评价；
  4. 仓库外薄壳本身没有自动化测试（它不在仓库里），只做了手工调用与静态检查。

## 遗留 / 后续

- 需要补的测试：
  - 薄壳的加载失败分支（需要把 `~/.dsh/coreecho/scripts/memory/` 纳入某个仓库内测试的夹具，目前只能手工跑）；
  - `targetClarity` 的分档与「容量压缩」（`compactMemoryCard`）的相互作用——本轮只覆盖了曲线那条链路。
- 需要改的文档：
  - `docs/guides/MEMORY_CARD.md` §5（原文把已停跑的 legacy 每日衰减写成现状）本次已改；
  - `docs/guides/MEMORY_CURVE.md`（新建，本次）。
