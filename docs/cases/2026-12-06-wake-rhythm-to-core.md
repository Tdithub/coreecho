# 唤醒节律上移到核心层（2026-12-06）

## 现象

「唤醒节律」（她该不该自己开口）在 2026-12-05 落地时是这样摆的：

| 位置 | 摆法 | 问题 |
| --- | --- | --- |
| 判据 | `src/attend-gate.js`（纯函数） | 算法本身没问题，但目录在 `src/`（桥接侧） |
| 配置 | `socialV2.attendGate.*`（桥接 `config.json`） | `socialV2` 是 QQ 社交段——等于宣布「节律是 QQ 的」 |
| 执行点 | `src/bridge.js` `sendWakePromptV2` | 只有 QQ 桥接有这道门 |
| 面板 | `plugins/coreecho-qq/client-src/qq-fields.js`「二代 · 唤醒节律」 | 全局旋钮藏在扩展页 → QQ 标签 |

用户一句话点破：「设计稿里的设计全部都是核心，不是插件里的子功能，核心是全局层的。」

## 根因

不是「位置放错了」，是**归属定错了**：设计稿 `docs/CORE-CENTRIC-ARCHITECTURE.md` 里，§2.3 只把 `attend-gate.js` 登记成「§7 场地/检索门控」的一个模块、§27c 把它降级成「一个评分因子」、R21 把「安静时段 + 每日上限」当风险缓解手段——**三处都没有说「这套规矩归谁、跨不跨载体」**。于是实现时自然跟着最近的那条调用链走，最后长在了 QQ 桥上。

判据本身是纯函数、无 IO、不含平台语义；也就是说核心早就具备「一处改、处处一致」的条件，缺的是**配置的地址**和**执行点的位置**。

## 修法

1. **算法上移**：新增 `core/wake-rhythm.js`（`DEFAULT_WAKE_RHYTHM` / `normalizeWakeRhythm` / `inQuietHours` / `decideWakeRhythm` / `computeWakeScore` / `scoreFromInputs` / `wakeShadowRecord`），旧名 `*Attend*` 全部保留为别名。
2. **旧路径变薄壳**：`src/attend-gate.js` 只剩 `export * from '../core/wake-rhythm.js';`，既有 `import … from './attend-gate.js?rev=…'` 与三套测试一行不改。
3. **配置上移**：`socialV2.attendGate` → `core.wakeRhythm`（统一配置 `~/.dsh/coreecho/config.json`）；桥接读配置的地方扩成 `readUnifiedCoreSettings()` 语义 —— 实际落在既有的 `readUnifiedMemorySettings()` 缓存里加一个 `wakeRhythm` 字段（按 mtime+size 缓存，顺手复用）。
4. **兼容一版**：`core.wakeRhythm` → 旧 `socialV2.attendGate` → 默认，三级回退；读到旧键时 `log('[wake-rhythm] 配置已迁到 core.wakeRhythm…')` 只喊一次。迁移脚本把旧键内容抄进 `core.wakeRhythm` 后删掉旧键（`state/agents/_backup_20261205/migrate-wake-rhythm.cjs`）。
5. **面板上移**：8 个字段从 QQ 扩展页搬到「心智」页（`plugins/coreecho/client-src/tabs/PurposeTab.js` 的 `WakeRhythmCard`），读写 `core.wakeRhythm.*`；QQ 页不再有这一组。

## 链路（谁读这份配置）

```
~/.dsh/coreecho/config.json  core.wakeRhythm.*
   ├── src/bridge.js  readUnifiedMemorySettings().wakeRhythm  ← sendWakePromptV2 每轮现读（按文件戳缓存）
   └── plugins/coreecho/client-src/tabs/PurposeTab.js  WakeRhythmCard  ← 面板读写同一份
```

桥接只在启动时构建 `cfg`（`src/bridge.js:2183`），但节律走的是统一配置缓存，改完仍需重启桥接让进程重新加载模块与缓存文件戳。

## 验证

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 别名等价 | `import { decideWakeRhythm, decideAttendEnforcement }` | 同一个函数（`===` true） |
| 三套节律测试 | `test-attend-gate` / `test-attend-enforce` / `test-attend-replay` | 16 / 12 / 10 全过 |
| 面板渲染与契约 | `plugins/coreecho/scripts/test-client-render.mjs`、`…/test-client-contract.mjs` | exit 0 |
| QQ 扩展契约 | `plugins/coreecho-qq/scripts/test-client-contract.mjs` | exit 0 |
| 全量 | `npm run test:audit` | 287/300（13 跳过、0 失败） |

## 影响面

- 桥接：只换配置来源与 import 路径，判定逻辑与配额语义不变。
- 面板：QQ 页少一组，心智页多一组；字段写的是 `core.wakeRhythm`。
- 备份：`~/.dsh/_backups/coreecho-config-20261206-0930.json`、`coreecho-repo-config-20261206-0930.json`。

## 回滚

1. 配置：把 `core.wakeRhythm` 的内容原样写回 `socialV2.attendGate`，删 `core.wakeRhythm`（两个备份就是原文件）。
2. 代码：`git revert` 本次提交；`src/attend-gate.js` 若需恢复实现，从 `core/wake-rhythm.js` 反向拿（同名别名一版内都在）。
3. 面板：字段路径改回 `socialV2.attendGate.*` 并搬回 `qq-fields.js`。

## 残余

- 载体抽象（`WakeCarrier`，多载体共用一本节律账）**没做**：目前只有 QQ 一个真实主动出口。等 B站/桌宠真的需要「自己开口」时再上，避免空转。
- `src/bridge.js` 自身 `DEFAULT_CONFIG` 里还留着 `attendGate` 默认块（第 1397 行附近），只作为桥接配置的兼容字段存在，节律已不从那里读。
- 日志前缀 2026-12-06 统一成 `[wake-rhythm]`（原来 `[attend] 跳过唤醒 …` / 两条「保存计数失败」），**数据字段刻意不改**：`state/attend-shadow.jsonl` 的行里 `actual.blockReason` 仍是 `attend-backlog:quiet` 这类历史命名，改它要迁移 1442 行已落盘样本、回放脚本也按它解析。跨时间查日志用 `\[attend\]|\[wake-rhythm\]`。
