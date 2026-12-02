# Case: 注入可观测日志 + 待审隔离区（P2）

## 现象

- 用户要的（P2，引用 AstrBot 对比结论）：「注入可观测 + 待审隔离区」——对应插件侧的 `injection_logs` 表与 `review_queue` 待审隔离区。
- 现状：CoreEcho 记忆卡把哪些记录注进了提示词、注进了哪个块，**完全没有留痕**（`renderMemoryCard` 算完 `surfacedIds` 就丢）；也没有「矛盾/低置信记忆暂缓采用」的机制——低置信的碎话和没把握的矛盾记忆照常进注入。
- 影响面：无数据丢失、无密钥、不花钱。纯增量：加一个日志文件 + 记录上的隔离标记。爆炸半径最低档（0 进程 × 0 读者 × 报错=1 → 不扩散）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 桌面端 |
| CoreEcho 版本 | `local`（P0-b 之后，`dfe360f`） |
| 安装方式 | junction（`.dsh/plugins/coreecho` → 仓库 `plugins/coreecho`）；桥接跑仓库 `src/` |

## 根因

- 代码位置：`src/memory-card.js` 的 `renderMemoryCard()`（现 `:2859`）只返回拼好的字符串，`surfacedIds` 是局部变量、用完即弃；`saveMemoryCardOutputs()`（现 `:3140`）渲染完直接写文件，没有把「渲染了什么」记下来。
- 为什么之前没有：记忆卡的注入正确性以前只能靠「肉眼读 prompt 文件」，没有一个 append-only 的、可 grep 的留痕；隔离区则是在借鉴插件 `review_queue` 的做法之前根本没这个需求点。

## 完整逻辑（给用户看的那一遍）

- **链路**：`maintainMemoryCard()`（常驻桥接，每轮）→ `refreshQuarantine()` 重算隔离标记 → `saveMemoryCardOutputs()` 渲染并写盘，同时 `appendInjectionLog()` 把「哪些 id 进了注入」写进 `memory-injection-log.jsonl`。`renderMemoryCard()` 本身**只读**，靠可选 `options.report` 把结果吐出来，不自己写文件（保持纯函数、可单测）。
- **机制**：日志 append-only（不覆盖、不改写历史，最多裁尾）；隔离是「暂缓采用」不是「删除」——标记 `quarantined` 只影响注入版可见性（`visibleFor` 排除），完整卡（管理员）仍保留，回想/巩固到门槛后自动放回。
- **爆炸半径**：0 进程 × 0 读者 × 报错=1 = 最低档；不碰用户数据（只读记忆卡自己写的东西）、不碰密钥、不花钱。
- **取舍**：A 方案——注入日志塞进 `card.stats`（会被 save/load 往返规范化、且和「每会话分块」对不齐）→ 否决；B 方案——独立 JSONL append-only + 超上限裁尾 → 采纳（和全量卡 `memory-card-full.jsonl` 同款可恢复、可 grep）。
- **生效与重启**：`saveMemoryCardOutputs` 跑在常驻桥接进程里，改完需**重启桥接**（PID 见 `scripts/watchdog/check.ps1` 的 `Restart-Bridge`）才换新代码。日志/隔离都是「下一轮维护才写」，不存在即时切换。

## 修法

- 新增 `normalizeInjectionLog` / `normalizeQuarantine`；`DEFAULT_MEMORY_CARD_CONFIG` 加 `injectionLog{enabled:true,maxBytes:8MB}` 与 `quarantine{enabled:false,minImportance:20,conflictReviewStage:2}`；`normalizeMemoryCardConfig` 白名单放行两项。
- `normalizeRecord` 白名单加 `quarantined/quarantineReason/quarantinedAt`（漏了会被 load/save 往返抹掉）；`makeRecord` 补三个默认值。
- 新增 `shouldQuarantine()`（纯函数）与 `refreshQuarantine()`（幂等重算，仿 `refreshPersonTiers`；`enabled:false` 时一个字段不碰）。
- `visibleFor()` 加一行：`if (record.quarantined === true) return platform === 'all';`
- `renderMemoryCard()` 加 `options.report` 回传 + `held` 计数；`appendInjectionLog()`；`saveMemoryCardOutputs()` 每个块渲染后写一条日志；`maintainMemoryCard()` 在 `saveMemoryCardOutputs` 之前插 `refreshQuarantine()`，返回值加 `quarantine` 计数。
- 回滚：删掉 `src/memory-card.js` 里这 8 处改动 + 删 `scripts/test-injection-observe.mjs`；`quarantine.enabled` 默认就是 false，本身零行为变化。

## 验证

- 自动化：`npm run test:injection-observe` = 8/8；`npm run test:audit` 工作树 150/160（+1 = 本项；10 项失败与基线逐项一致：token-economy / memory-card×2 / memory-sharing / vector-memory-wiring / voice-route / core-rev-sync / release-manifest / session-rollover / persona-wake-injection + 工作树特有的 test-stickers 读被 `.gitignore` 排除的本机 `config.json`）。
- 失败路径（单测覆盖）：关掉时 `appendInjectionLog` 不写文件返回 false；`refreshQuarantine` 关掉时不碰任何字段；日志超上限裁尾（写 250 行压到 ≥100 行、最旧的被裁掉、最新的一行在最后）；隔离字段穿过 save/load 往返不丢（白名单）。
- 手工/集成验证：`test-injection-observe.mjs` 里 `saveMemoryCardOutputs` 用真实路径写入 qq 全局 + bili + `private:2021116102` 会话三行，逐行 JSON.parse 验 `platform/key/surfaced/layered/privateGroup/held/chars/ids`；`maintainMemoryCard` 打开 `quarantine` 后低置信记录 `quarantined:true, quarantineReason:'low-confidence'`。
- 没验证到的部分（老实写）：没在真实桥接进程里跑一轮维护看线上 `memory-injection-log.jsonl` 落地（要重启桥接）；没验证隔离区对「真实聊天里矛盾记忆」的召回效果（纯规则，没模型参与）；`quarantine.enabled` 默认关，线上行为未变。

## 遗留 / 后续

- 需要补的测试：隔离记录在分层注入（`layeredBlock`）里也被排除的显式断言（当前只测了分节层 `visibleFor`，分层 pool 走的是同一 `visibleFor`，但值得单独锁一条）。
- 需要改的文档：`docs/guides/INJECTION_OBSERVE.md` 已建；等打开 `quarantine.enabled` 后更新「线上现状」段。
- 待主人拍板：要不要 `quarantine.enabled = true`（默认关，和 `curve.writeClarity` 同款策略）。
