# 记忆拟人化表达层（同一件事，怎么说才不像播报）

> 适用版本：`local` @ 2026-11-19 之后（P0 记忆系统第四维度「复习/遗忘」的表达侧）。
> **读完这一页就能回答：为什么她讲起旧事会用「我记得好像…」「是不是…来着」，为什么越久的事越说越虚，以及怎么一键退回原来的播报口吻。**
> 相关：[`MEMORY_CARD.md`](MEMORY_CARD.md)（卡结构、`clarity` 清晰度档位）、[`MEMORY_CURVE.md`](MEMORY_CURVE.md)（衰减曲线决定 `weight`）、[`MEMORY_RERANK.md`](MEMORY_RERANK.md)（先选出哪几条）、[`TURN_AFFECT.md`](TURN_AFFECT.md)（每轮判对方的情绪）。

## 1. 谁在决定「这句话怎么念」

| 角色 | 文件 | 说明 |
| --- | --- | --- |
| **唯一落点** | `src/memory-card.js` 的 `recordLine`（`:2905`） | 每一条记忆渲染成一行文字的唯一函数，拟人化只改这里 |
| **接线** | `src/memory-card.js` 的 `renderMemoryCard`（`:3141`，`:3154` 读 `cfg.voice`） | 12 处 `recordLine(...)` 全部改成 `lineOf(record)`，各分节不用各自传参 |
| **配置** | `~/.dsh/coreecho/config.json` → `memoryCard.voice.*` | 默认开；`normalizeVoice`（`:541`）白名单在 `:516` |
| **产出时机** | `saveMemoryCardOutputs`（`:3445`） | 预渲染卡写盘时才生效——**改了 `voice` 要等下一次记忆刷新**，不是重启桥接就行 |

> **坑（和 `memoryRoute` / `rerank` 同一个）**：`normalizeMemoryCardConfig` 的白名单里必须带 `voice`，否则读到的永远是默认值。白名单在 `src/memory-card.js:516`。

## 2. 算法：两个输入决定「说得多虚」

```
level = 0（说得清楚）
  ├─ clarity = 'fuzzy'        → level = 1
  ├─ clarity = 'trace'/'forgotten' → level = 2
  └─ 再按年龄取更模糊的一档：
       age ≥ 540 天 → level = max(level, 2)
       age ≥ 180 天 → level = max(level, 1)
豁免（不降级）：pinned = true / anchor = true / importance ≥ 85
```

| level | 日期怎么写 | 句式 | 附加 |
| --- | --- | --- | --- |
| 0 | 具体日期 `2026-11-07` | `土荳说「…」→ 我回「…」` | — |
| 1 | 粗时间 `半年前后` | `土荳说过「…」` | `（细节有点模糊）` |
| 2 | 粗时间 `很久以前` | `隐约记得土荳提过「…」` | `（只剩个大概）`，回复前缀改「我好像回了」 |

**粗时间标签**：`≥540 天` 很久以前 / `≥180 天` 半年前后 / `≥45 天` 几个月前 / `≥14 天` 前阵子 / `≥3 天` 前几天。

**只抹日期，不抹数字**：`VOICE_PRECISE_RE` 只匹配年月日与 `HH:MM`。早期版本连数字一起抹，会把「离这里 50 公里」变成「离这里那次公里」的破句——这是收窄过的。

**地点压缩**（`compactPlace`）：桌宠→`【桌宠】`、B站→`【B站】`、群→`【群·名字】`、手工→`【我记下的】`，私聊默认**不写**地点（原来每条都带`【QQ私聊】`，是最重的播报感来源）。

## 3. 两条指令行（真正让语气变过来的东西）

渲染块的开头（`headerPrompt`）多一行：

> （用你自己的话讲这些事，别照着念日期和标签；模糊的旧事带着“我记得好像…”“是不是…来着”的口气，别当成事实断言。）

块的末尾（`baseFooter`）多一行：

> （对方纠正你就认，说错很正常；真想不起来就直接说想不起来，别用编的细节填空。）

`memoryCard.voice.instruction = false` 可以只关指令行、保留句式变化。

## 4. 配置

```jsonc
{
  "memoryCard": {
    "voice": {
      "enabled": true,        // 关掉 = 逐字节回到旧格式（每条带日期+[清楚]+【QQ私聊】）
      "timeFade": true,       // 按年龄降档
      "fadeDays": 180,        // 超过这个天数开始模糊（夹 1–3650）
      "compactPlace": true,   // 压缩地点标签，私聊不写
      "instruction": true     // 是否加那两行指令
    }
  }
}
```

`full` 模式（后台看完整卡、容量统计）**永远走旧格式**，不受 `voice` 影响——避免统计口径跟着措辞变。

## 5. 怎么跑、怎么验证

```bash
node scripts/test-memory-voice.mjs     # 9 例：默认句式/关掉回退/降档/fuzzy 抹日期/豁免/地点压缩/指令可关/白名单/full 保持旧格式
node scripts/test-memory-card.mjs      # 25 pass 2 fail（2 个 pre-existing，与基线一致）
node scripts/test-callname.mjs         # 记忆行来源归属（已同步成新格式 + 关掉回退的双保险）
node scripts/test-audit.mjs            # 全量（基线 155/163）
```

手工看效果：`node scripts/recall-rerank-dryrun.mjs --samples=10` 会按真实配置渲染出「这会儿想起来的」那几行，能直接看到 level 0/1/2 的差别。

## 6. 失败时用户看到什么

| 情况 | 表现 |
| --- | --- |
| `voice.enabled = false` | 逐字节回到旧格式（日期 + `[清楚]` + `【QQ私聊】` + `她回：`） |
| 记录缺 `createdAt` | 按 0 天算（level 只看 `clarity`），不会崩 |
| 记录 `clarity = 'forgotten'` | level 2，措辞最虚；但它通常已经不出现在注入块里 |
| 配置写错类型 | `normalizeVoice` 兜底成默认值，不报错 |

## 7. 已知边界

- **只改措辞，不改存储**：一条记忆的正文、`clarity`、`weight` 都没被动过；关掉开关后产物逐字节一致。
- **不管模型到底照不照做**：指令行是「请求」不是「保证」，模型仍可能念日期。这是 prompt 层的固有限制。
- **粗时间只有五档**：「前几天/前阵子/几个月前/半年前后/很久以前」，没有更细的表达。
- **`voice` 不作用于 `renderFullMemoryCard`**（后台完整卡）和容量统计。
- **改渲染格式会让 `recall-rerank` 的去重失效**（它靠行文本子串比对），不会报错，只是可能多注入几行。
