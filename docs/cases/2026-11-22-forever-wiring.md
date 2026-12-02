# 2026-11-22 · forever 宿主最小接线 + C3 判据回归异常率

## 现象 / 起因

脑线的三层里，前两层（脑线事件账本、gist 主观摘要）已经接进宿主；第三层 **forever（永久记住）**
只有纯模块 `src/forever.js` 和它的单测，宿主里既没有落盘路径、也没有只读状态，
设置页和诊断都看不见它到底存了什么、有没有在工作。

同时 `npm run core:shadow:report` 的 C3 门禁把「脱敏丢弃率 ≤1%」当故障判据，
而丢弃恰恰是隐私闸门按设计在工作：现场 63 条 shadow 记录里丢弃 8 条（12.7%），
C3 因此长期挂红，挡住点火的判断被一个**不是故障的指标**绑架。
设计稿 `docs/CORE-CENTRIC-ARCHITECTURE.md` §10.3 原文写的是「解析失败率 <1% 且
`[core-wiring]` 失败 ≤2 次」——实现与设计稿早就漂了。

## 根因

1. forever 只有能力层没有适配层：`src/forever.js` 刻意不解析路径、不读配置（对），
   但没有任何东西负责「按当前角色解析 `forever.jsonl` + 读开关」。
2. C3 的口径在实现时被换成了 `textDropped` 占比（`GATE.C3.maxDirtyRatio`），
   与设计稿的「异常率」语义不一致，且丢掉了 `[core-wiring]` 这一半判据。

## 改法

### ① forever 宿主适配器（新文件）

`plugins/coreecho/lib/core-forever-host.js`，照 `core-brainline-host.js` 的分工：

- `createForeverHost({ log, config, paths, now })`；
- 路径 = `activeMemoryPaths().dir` + `forever.jsonl`（`docs/BRAINLINE-SKELETON.md:217` 定的位置），
  切角色换文件、改开关重建实例；
- **默认 `memoryCard.forever.enabled` 无键 = 整条不读不写**：不建文件、不读旧文件、`stats()` 只报 `enabled:false`；
- 写只有显式 `remember()` / `forget()`；**没有自动触发点**——不挂 `onIngested`、不定时、
  不把 gist 自动晋升成 forever（晋升语义等拍板）；
- 隐私沿用 `src/forever.js` 内建的 `assertSafeOutput` + `sanitizeText`，命中即 `PRIVACY_BLOCKED`，原文不落盘；
- 失败只 log 一次，然后本会话不再尝试（不把调用方带崩）。

宿主接线：`plugins/coreecho/lib/index.js` 创建 `foreverHost`（config 读 `memoryCard.forever`），
`GET /dsh-coreecho/api/memory-card` 的 GET 分支附带 `forever:{version,enabled,count,file,lastAt}`
——**不含正文**，只有计数与时间戳。

### ② C3 判据回归「异常率」

`scripts/summarize-core-shadow.mjs`：

- `GATE.C3` 从 `{ maxDirtyRatio: 0.01 }` 改成 `{ maxParseFailRatio: 0.01, maxWiringFailures: 2 }`；
- `readLines()` 改成返回 `{ rows, bad, total }`，`bad` = JSON 解析失败行数（C3 的依据）；
- 新增 `countWiringFailures(logPath)`：数 `bridge.log` 与 `bridge.log.1` 里的 `[core-wiring]` 行；
  日志不存在返回 `null`（**不当作 0**，免得把「查不到」说成「没失败」），门禁详情如实写「日志不可用（未计入）」；
- 脱敏丢弃降为报告项，`>5%` 时打一行提示（不是门禁，只是提醒回头核阈值）；
- 新增 `--log <path>` 参数（默认 `state/bridge.log`，可用 `CORE_BRIDGE_LOG` 覆盖）；
- 设计稿 §10.3 同步：C3 行改成「解析失败率 <1%，且 `[core-wiring]` 失败 ≤2 次」，并注明 2026-11-22 的这次校正理由。

## 验证

- `node scripts/test-forever-host.mjs` → **14 passed**（默认关零 IO、写后重载可读、隐私拒绝不落盘、
  `list`/`stats` 不含正文、切角色隔离、无角色目录拒写、只暴露 6 个显式入口）；
- `node scripts/test-core-shadow-report.mjs` → **6 passed**（干净数据 C3 ✅、一行坏 JSON → ❌、
  wiring 3 次 → ❌、恰好 2 次 → ✅、全丢弃仍 ✅ 但报告提示、日志缺失标「未计入」）；
- `node scripts/test-brainline-host.mjs` → 22 passed；`node plugins/coreecho/scripts/test-host-smoke.mjs` → SMOKE OK；
- 现场 `node scripts/summarize-core-shadow.mjs`（真实数据 63 条）：解析失败 0/63（0%）、
  `[core-wiring]` 失败 0/2 次 → **C3 ✅**，门禁从 1/4 变 **2/4**（C1 样本量、C2 语气多样性仍不达标）；
- 现场 `GET /api/memory-card` 实测返回 `forever:{"version":1,"enabled":false,"count":0,"file":"","lastAt":null}`，无正文字段。

## 遗留 / 边界

- forever **未注入提示词**、不参与决策、没有 `core_query` 工具、不自动晋升——这些都要先拍板语义；
- 线上 `~/.dsh/coreecho/config.json` 未改（`forever` 仍无键 = 关）；本会话未重启宿主，
  新代码要等宿主重启才加载；
- C1（500 条 / 7 天）与 C2（非 neutral ≥10%）仍未达标，别点火。
