# 记忆系统「体检三项」处置：可见性开关、老记录回填、认知块可观测

- 日期：2026-12-07
- 范围：`core/memory-card.js`（无改动）、`scripts/backfill-satiation.mjs`（新增）、`scripts/test-backfill-satiation.mjs`（新增）、`scripts/test-audit.mjs`（登记）、`src/bridge.js`（加一行观测日志）
- 配置改动：`~/.dsh/coreecho/config.json` 的 `memoryCard.forgetting.visibility: "on"`
- 关联：`docs/cases/2026-12-06-memory-weight-novelty-split.md`（四件事修复）、`docs/cases/2026-12-07-salience-to-core.md`（显著性上移）

## 1. 现象

用户要求把「记忆系统这几批重构」做一次体检。体检结论里有三项要处置：

1. `forgetting.visibility` 默认为 `off` —— 遗忘记录照样会被 `selectVisibleRecords` 注入，等于「忘了也没忘」。
2. `27eeed5` 引入的 `satiationScale` 只对新落卡记录生效，2699 条老记录没有该字段。
3. `memoryCard.cognition` 已是 `{enabled:true, shadow:false}`，但没有任何一行日志能证明「认知块出没出」。

## 2. 根因

1. `core/forgetting-curve.js:117` 的 `normalizeForgetting` 默认 `visibility:'off'`；`core/memory-card.js:4607` 只在 `visibility === 'on'` 时才过滤 `isForgottenForVisibility(record)`。
2. `core/memory-card.js:2991-3001` 只在 `addMemoryRecord` 里算 `satiationFactor(...)` 落盘；老记录缺字段时 `retrievalScore()`（`core/memory-card.js:1685`）只能退化成纯 `weight`。
3. 认知块确实接进了提示词（`src/bridge.js:13199` 的 `base` 里拼了 `cognitionLine`），但**没有任何落日志的地方**：`lastWakePromptMeta.cognitionChars` 只存在内存里，下次唤醒就被覆盖。

## 3. 修法

1. 可见性：配置 `memoryCard.forgetting.visibility: "on"`（改的是**插件统一配置**，不是仓库配置；用 `state/agents/_backup_20261207/set-visibility.cjs` 改，避开 PowerShell `ConvertFrom-Json` 对缺键赋值的 `SetValueInvocationException`，并保留文件原有 UTF-8 BOM）。
2. 回填：新增 `scripts/backfill-satiation.mjs`，导出纯函数 `backfillSatiation(card, {eta, sameWindowH})`：
   - 按 `createdAt` 升序处理，只数「比它早、同 `eLabel`、落在 `sameWindowH` 窗口内」的记录得 `nSame`；
   - 用与落卡同一个 `satiationFactor(nSame, eta, SATIATION_FLOOR)` 算；
   - 已有 `satiationScale` 的一律跳过（幂等）；缺 `eLabel` 或 `weight <= 0` 不补；
   - 默认 dry-run，`--apply` 先备份到 `~/.dsh/_backups/` 再原子写（`tmp` + `rename`）。
3. 认知可观测：`src/bridge.js` 增模块级 `let cognitionLoggedAt = 0;`，在 `lastWakePromptMeta` 赋值之后加 10 分钟节流日志 `[cognition] 认知块 chars=…（本轮未出块）key=… reason=…`。

## 4. 完整逻辑

- **链路**：QQ 消息 → `sendWakePromptV2(key, reason)`（`src/bridge.js`）拼 `base`（含 `affectLine`/`coreLine`/`cognitionLine`）→ 作为唤醒提示词投递。认知块由 `src/bridge/cognition-line.js` 产生：`cognitionPromptBlock()` 只在 `purpose/knowledge/recalled/mood.dominant/lean` **全空**时返回 `''`；`cognitionPromptLine()` 在 `shadow !== false` 时只写影子并返回 `''`。
- **机制**：遗忘记录的可见性是一个**渲染层过滤**（`selectVisibleRecords`），不是删除；`visibility:'off'` 意味着「算出了 forgotten 但照样给它看」。`satiationScale` 是**只影响排序**的折扣（`retrievalScore = weight × satiationScale`），不参与 tier/遗忘，所以回填不影响「忘不忘」。
- **爆炸半径**：可见性 `on` 只影响注入内容（当前 `forgotten` 记录 0 条 → 无即时变化）；回填是**离线一次性写盘**，带备份，可整体回滚；观测日志每天最多几十行。
- **取舍**：回填写成 `dry-run 默认 + --apply 才写 + 先备份`（安全优先）而不是「直接改」；认知观测选「只在桥接日志里加一行」而不是「往提示词里加调试字段」（后者会影响模型输入）。
- **生效与重启**：`visibility` 与 `cognition` 由插件进程 `readUnified()` 现读，但**桥接进程需要重启**才会用上新代码里的日志行；记忆卡回填是文件级，宿主下次读卡即生效。
- **回滚**：`coreecho-config-20261207-0812.json`（配置）、`memory-card-char-mw5te5m9-2026-12-07T00-14-53.json`（卡）。

## 5. 验证

```
node state\agents\_backup_20261207\set-visibility.cjs        # visibility: (缺省 off) -> on；BOM kept: true
node scripts\backfill-satiation.mjs --apply                  # 2719 条 → 补写 2704（99.4%），已有 15，无标签 0
node -e "...统计 satiationScale..."                           # 2719/2719 都有该字段
node scripts\test-backfill-satiation.mjs                      # 10/10
node --check src\bridge.js                                    # exit 0
npm run test:audit                                            # 294/307 通过、13 跳过、0 失败
node state\agents\_backup_20261205\restart-bridge.mjs         # pid 34576 -> 39024
```

## 6. 体检发现的两个新问题（未在本批修）

1. **`retrievalScore` 在生产路径零调用**：全仓只有 `scripts/test-memory-card.mjs:912` 与 `scripts/audit-memory-refactor.mjs:43` 调它 → `satiationScale` 目前「存而不用」，新颖度拆分的「只影响检索排序」这半边还没接上。要接就得改注入排序，属行为变更，待拍板。
2. **回填几乎全落地板**：`min 0.400 / avg 0.408 / max 1.000`。24 小时内同标签记录动辄几十条，`eta=0.5` 直接把 `satiationFactor` 压到 `SATIATION_FLOOR`。也就是说在这台机器的密度下，「新颖度」这一维几乎没有区分力 —— 要么把 `eta` 调小（如 0.02~0.05），要么把窗口改成「按天计数」，否则接上排序也看不出差别。

## 7. 残余与未验证

- 认知块「为什么全空」还没定论：`cognitionPromptBlock()` 需要 `purpose/knowledge/recalled` 之一非空，棚子里 `purpose.enabled=true`，但 `purpose` 是否真的产出了假设、是否传到 `cognitionPromptLine` 还没查（新日志会给第一批证据）。
- 记忆卡容量仍是 `112.9%`（`warnChars 200000`，8.3MB），本批没有处理压缩/归档。
- `stats.ingested / stats.forgotten` 仍是历史回放累计值（6,216,540 / 6,213,772），不能用来判断当天进/出量。
