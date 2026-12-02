# 每轮情绪判定：让回话的语气跟着对方这一句走

> 按 `_TEMPLATE.md` 写的 case。对应 guide 见 [`docs/guides/TURN_AFFECT.md`](../guides/TURN_AFFECT.md)、[`docs/guides/MEMORY_ROUTE.md`](../guides/MEMORY_ROUTE.md)。

## 现象

不管对方是在难过、在生气、还是在开玩笑，她的回话语气基本一个样。

具体表现：

- 对方说「今天真的撑不住了」，她还是那种轻快、爱接梗的口气。
- 对方在气头上，她照样讲道理、或者反过来说俏皮话。
- 已有的 `【此刻的心气】`（`moodPromptLine`）是**她自己**的持久情绪状态，跟对方刚说的这句话没有关系——对方再难过，她心气是「平静」就还是平静。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 · DSH 版本 | Windows 11 · DSH 0.8.9 |
| CoreEcho 版本 | `local` @ 2026-11-19（P0 记忆系统第四阶段） |
| 安装方式 | git 安装，桥接从源码树直接跑 |
| 其它相关版本 | 本地 llama.cpp 情绪模型 `qwen2.5-1.5b`（`127.0.0.1:18901`，单条 ~5s，只在记忆写入时离线打标） |

## 根因

唤醒 prompt 的组装链（`src/bridge.js:16002`）里，情绪只有一路来源：

```
roleLine + identityLine + conversationLine + … + moodPromptLine() + digestPromptLine()
```

`moodPromptLine`（`:366`）读的是**她自己**的 mood 文件，按小时衰减，强度 < 25 直接返回空。也就是说：

1. 对方的情绪**从未被判定过**——prompt 里没有任何「他这会儿什么状态」的信号。
2. 已有的 `judgeEmotionWithLocalModel`（记忆卡侧，`src/memory-card.js:996`）是**离线打标**用的：单条 ~5s、写入记忆时才跑，绝不可能放在唤醒路径上。
3. 结果：模型只能靠对话原文自己猜语气，猜得出来是运气，猜不出来就是「播报式」的平铺直叙。

对照 AstrBot 记忆插件的做法（**取长补短，不是照搬**）：它在回复生成前用**纯规则**判对方语气（六张关键词表计分取最大），再拼一段 ≤180 字的 `atmosphere_hint`，**零模型调用**。

## 完整逻辑（给用户看的那一遍）

**链路**：唤醒 → `buildWakePromptV2` → `judgeTurnTone(lastMsgRouteText)`（`:15980`）→ `affectPromptLine(verdict, mood)` → 拼在 `moodPromptLine()` 之后 → 同时写 `lastWakePromptMeta`（`affect/affectScore/affectChars`）→ 落 `state/context-telemetry-bridge.jsonl`。

**机制**：六类关键词表（`vulnerable/distressed/serious/warm/nostalgic/playful`）逐条 `includes` 计分，词长 ≥3 记 3 分、2 字记 2 分、1 字记 1 分；最高分 < 2 判 `neutral`（单个「草」不足以定性）。每类配一句接法，拼成 `【这一句的情绪】他这会儿…。…（判断用，不用念出来。）`，硬上限 180 字。另有一个交叉提醒：她自己 mood 强度 ≥ 40 且是「烦躁/疲惫」，而对方在 `vulnerable`/`warm` 时，加一句「你自己也不在状态，先压一压，别把脾气带给他。」

**爆炸半径**：0 次模型调用、0 次网络、0 次文件写（mood 只读）；最坏情况是 prompt 多 180 字。判错最多让语气偏一点，不改变任何事实、不写记忆。

**取舍**：

- **不用 llama.cpp 每轮判**：单条 ~5s 会直接拖垮唤醒；本地模型只留给记忆写入时的离线打标。
- **不用云端模型**：唤醒路径不能加网络往返，也不能多一次计费。
- **只判对方、不判自己**：自己的状态已经有「心气」那套（持久 + 衰减），再判一遍会打架。
- **只加提示、不做后处理**：不修改模型输出，不改变事实。
- **规则法的代价**：反讽、隐喻、长段铺垫判不出来；「我不生气」会被判 `distressed`（含「生气」）。接受这个代价，因为它的失败模式是「语气略偏」，而不是「事实错乱」。

**生效与重启**：现读配置，改 `memoryCard.affect.enabled` 不用重启；改代码要重启桥接。

## 修法

1. **新建 `src/affect.js`**：`TONE_ORDER` / `TONE_LABELS` / `TONE_TABLES`（`:27`）/ `TONE_GUIDANCE` / `judgeTurnTone`（`:68`）/ `affectPromptLine`（`:105`）。纯函数、零 IO。
2. **`src/memory-card.js`**：`DEFAULT_MEMORY_CARD_CONFIG.affect = { enabled: true }`、`normalizeAffect`（`:556`）、**白名单 `affect`（`:518`）**。
3. **`src/bridge.js`**：`import { judgeTurnTone, affectPromptLine } from './affect.js'`；在 `routeGuardLine` 之后插入 `affectOn` / `affectVerdict` / `affectLine`（`:15980` 附近）；base 拼接改为 `… + moodPromptLine() + affectLine + digestPromptLine()`（`:16002`）；`lastWakePromptMeta` 加三个字段。
4. 回滚：`memoryCard.affect.enabled = false`（不用重启），或 `git revert`。

## 验证

- **自动化**：`node scripts/test-affect.mjs` **8/8**（六类各命中一次/弱信号不判/平票优先级/多词累加/neutral 不出现/每种语气带接法且 ≤180/她自己烦躁时提醒压脾气/自定义上限）；`node scripts/test-audit.mjs` **155/163**（8 个 pre-existing 与基线一致）。
- **失败路径**：`neutral` → 不加提示；`[图片]`/`[语音]` 占位 → `neutral`；配置关掉 → 不判不加；mood 文件读不到 → 只用对方语气那段。
- **手工集成**：`state/context-telemetry-bridge.jsonl` 的 `layers.affect/affectScore/affectChars` 可核对真实唤醒的判定结果（重启后尚无真人唤醒，未取得样本）。
- **没验证到的**：真实对话里模型是否真的跟着提示调整语气；词表在方言/黑话上的覆盖率。

## 遗留·后续

- 词表是硬编码的，扩充要改代码（没有做成配置）。
- 判的是「对方这一句」，不是「这段对话的整体情绪」；多轮铺垫的情绪判断不出来。
- 和 `MEMORY_ROUTE.md` 的 `current_correction` 层共用同一条 `lastMsgRouteText`，两者都在 `buildWakePromptV2` 里同步计算，没有额外解析开销。
