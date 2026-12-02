# 每轮情绪判定（这一句，对方是什么状态）

> 适用版本：`local` @ 2026-11-19 之后（P0 记忆系统「开口时机」维度的补充）。
> **读完这一页就能回答：为什么她这条回话的语气会跟着对方走，为什么这件事不花模型、不加延迟。**
> 相关：[`MEMORY_ROUTE.md`](MEMORY_ROUTE.md)（同一处 `buildWakePromptV2` 里先判「翻不翻」）、[`MEMORY_VOICE.md`](MEMORY_VOICE.md)（翻出来之后怎么说）、[`MEMORY_CARD.md`](MEMORY_CARD.md)（`eLabel` 情绪标签与 `judgeEmotionWithLocalModel`）。

## 1. 谁在决定「他这会儿什么状态」

| 角色 | 文件 | 说明 |
| --- | --- | --- |
| **算法（唯一真源）** | `src/affect.js` | `judgeTurnTone`（`:68`）/ `affectPromptLine`（`:105`）/ `TONE_TABLES`（`:27`），纯规则、零模型、零 IO |
| **运行时入口** | `src/bridge.js` 的 `buildWakePromptV2`（`affectVerdict` 在 `:15980`） | 和记忆路由同一个函数里，用**同一条** `lastMsgRouteText` 判 |
| **配置** | `~/.dsh/coreecho/config.json` → `memoryCard.affect.enabled` | 默认开；`normalizeAffect`（`:556`）白名单在 `:518` |

> 和已有的「心气」（`moodPromptLine`，`bridge.js:366`）**不是一回事**：心气是她自己的持久情绪状态（读 mood 文件 + 按小时衰减，`【此刻的心气】`），这里判的是**对方这一句话**的情绪，每轮重算、不落盘。

## 2. 算法：六张关键词表 + 一个门槛

```
judgeTurnTone(text)
  ├─ 空消息 → neutral
  ├─ 逐表 includes 计分：词长 ≥3 记 3 分、2 字记 2 分、1 字记 1 分
  └─ 取最高分；最高分 < 2 → neutral（单个单字词如「草」不足以定性）
```

六类（平票时按 `TONE_ORDER` 优先级）：`vulnerable`（脆弱/难过/想哭/委屈/崩溃/心累/失眠/对不起…）> `distressed`（烦/气/生气/别烦/恶心…）> `serious`（认真说/说正事/商量/正经…）> `warm`（想你/喜欢你/抱抱/亲亲/晚安…）> `nostalgic`（以前/小时候/那时候/记得那会…）> `playful`（哈哈/笑死/绷不住/逗你/离谱/嘿嘿/草…）。

每类配一句**接法**（`TONE_GUIDANCE`），拼成一段 ≤180 字的提示：

```
【这一句的情绪】他这会儿有点脆弱、需要被接住。先接住情绪，少开玩笑，别急着讲道理。（判断用，不用念出来。）
```

**交叉提醒**：如果她自己的 mood 强度 ≥ 40 且是「烦躁/疲惫」，而对方在 `vulnerable`/`warm`，额外加一句「你自己也不在状态，先压一压，别把脾气带给他。」

## 3. 取舍

| 方案 | 结论 | 理由 |
| --- | --- | --- |
| 每轮调本地 llama.cpp 判情绪 | ❌ 不抄 | 单条 ~5s，直接拖垮唤醒；`judgeEmotionWithLocalModel` 只留给记忆写入时的离线打标 |
| 关键词表 + 分数门槛 | ✅ 采用 | 微秒级、零依赖、可解释；中文短句上六类覆盖已经够用 |
| 用云端模型判 | ❌ 不抄 | 唤醒路径不能加网络往返，也不能多一次计费 |
| 只判对方、不判自己 | ✅ 采用 | 自己的状态已经有「心气」那套（持久 + 衰减），再判一遍会打架 |
| 只加一段提示、不做后处理 | ✅ 采用 | 不修改模型输出，不改变事实；判错最多是语气偏一点 |

## 4. 配置

```jsonc
{
  "memoryCard": {
    "affect": {
      "enabled": true    // 关掉 = 不判、不加这段提示（其他行为不变）
    }
  }
}
```

## 5. 怎么跑、怎么验证

```bash
node scripts/test-affect.mjs     # 8 例：六类各命中一次 / 弱信号不判 / 平票优先级 / 多词累加 / neutral 不出现 / 每种语气带接法且 ≤180 / 烦躁时提醒压脾气 / 自定义上限
node scripts/test-audit.mjs      # 全量（基线 155/163）
```

运行时留痕：`state/context-telemetry-bridge.jsonl` 里 `layers.affect` / `affectScore` / `affectChars` 三个字段（`lastWakePromptMeta` 写入）。

## 6. 失败时用户看到什么

| 情况 | 表现 |
| --- | --- |
| 判定为 `neutral` | 不加这段提示（空串），行为完全不变 |
| 消息是 `[图片]`、`[语音]` 之类占位 | 判不出情绪 → `neutral` |
| 配置关掉 | 不判、不加 |
| 心气文件读不到 | 只用对方语气那段，不加交叉提醒 |

## 7. 已知边界

- **词表是硬的**：反讽、隐喻、长段铺垫都判不出来；「我不生气」会被判 `distressed`（含「生气」），这是词表法的固有代价。
- **只影响语气，不影响事实**：不加记忆、不改检索、不写任何文件。
- **同一句话可能命中多类**：按分数取最高，平票才看优先级；分数接近时结果是稳定的，但不一定「对」。
- **不落盘**：每轮重算，历史记录里只有 telemetry 那三个字段。
