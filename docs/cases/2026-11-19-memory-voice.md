# 记忆拟人化表达：从「查档案」到「我记得好像」

> 按 `_TEMPLATE.md` 写的 case。对应 guide 见 [`docs/guides/MEMORY_VOICE.md`](../guides/MEMORY_VOICE.md)、[`docs/guides/MEMORY_CARD.md`](../guides/MEMORY_CARD.md)。

## 现象

注入的记忆块每一条都是同一个模子：

```
- 2026-11-07 [清楚] 【QQ私聊】土荳（私聊）：你的新头像 → 她回：？我头像啥时候换的 可惜我看不见…
```

于是她回话时也照着这个模子念：报日期、报来源、把「她回」原样复述。三个具体毛病：

1. **播报感**：每条都带日期 + `[清楚]` + `【QQ私聊】` + `名字（私聊）`，像念数据库。
2. **确定感不分远近**：三年前的事和昨天的事，措辞一样笃定；`clarity` 只体现成方括号里的一个词，句式没变。
3. **不会示弱**：想不起来的时候倾向于硬编细节，而不是说「我记不清了」。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 · DSH 版本 | Windows 11 · DSH 0.8.9 |
| CoreEcho 版本 | `local` @ 2026-11-19（P0 记忆系统第四阶段） |
| 安装方式 | git 安装，桥接从源码树直接跑 |
| 其它相关版本 | 记忆卡 `memory-card.json` 803 条；预渲染块 `memory-card-prompt-qq-groups.json` |

## 根因

`src/memory-card.js` 的 `recordLine`（`:2905`）是**唯一**把一条记忆变成一行文字的函数，而它只有一种模板：

```js
`- ${dateOnly} [${CLARITY_LABEL[clarity]}] 【${memoryPlaceLabel(...)}】${name}（${source}）：${text} → 她回：${reply}`
```

`clarity`（`vivid/clear/fuzzy/trace/forgotten`）只被映射成方括号里的一个中文词，**没有改变句式、没有改变时间粒度、也没有给模型任何「这条可以说不确定」的许可**。年龄（`createdAt`）完全没参与措辞。

对照 AstrBot 记忆插件的拟人化层（**取长补短，不是照搬**）：它用「置信度 + 年龄」算一个措辞档位（`level = 2 if conf < 0.58 else 1 if conf < 0.72 else 0`，再按 `age ≥ 180/540` 天取更模糊一档），配合固定句式提示「可以说『我记得好像…』『是不是…来着』」。CoreEcho 当时完全没有这一层。

## 完整逻辑（给用户看的那一遍）

**链路**：记忆维护/刷新 → `saveMemoryCardOutputs`（`:3445`）→ `renderMemoryCard`（`:3141`）→ 12 处分节渲染全部走 `lineOf(record)` → `recordLine`（`:2905`，带 `voice` 参数）→ 写预渲染块 → 唤醒时 `memoryCardPromptBlock` 读文件。

**机制**：两个输入决定档位——`clarity`（fuzzy→1、trace/forgotten→2）和年龄（≥180 天→1、≥540 天→2），取更模糊的一档；`pinned` / `anchor` / `importance ≥ 85` 豁免不降级。档位决定三件事：时间怎么写（具体日期 → 半年前后 → 很久以前）、句式（说/说过/隐约记得…提过）、句尾标注（无 / 细节有点模糊 / 只剩个大概）。

另加两行指令：块头「用你自己的话讲这些事，别照着念日期和标签；模糊的旧事带着『我记得好像…』『是不是…来着』的口气」；块尾「对方纠正你就认…真想不起来就直接说想不起来，别用编的细节填空」。

**爆炸半径**：只改渲染文本，**一条记忆都没多存也没少存**；`clarity`、`weight`、正文全部不动。`full` 模式（后台完整卡、容量统计）**永远走旧格式**，避免统计口径跟着措辞变。

**取舍**：

- **只借「置信+年龄→措辞档位」**，不借插件的独立模糊印象槽位（要额外预算和状态机）与 8 段 section 拆分（依赖大量 metadata 权重）。
- **只抹日期时间、不抹数字**：早期版本把数字一起替换成「那次」，会得到「离这里那次公里」的破句——已收窄成正则只匹配年月日与 `HH:MM`。
- **私聊不写地点标签**：`【QQ私聊】` 是最重的播报感来源，群聊保留 `【群·名字】`（有信息量）。
- **可一键回退**：`voice.enabled = false` 后逐字节回到旧格式。

**生效与重启**：`voice` 是在**渲染时**生效的，所以改了配置要等下一次记忆刷新（`saveMemoryCardOutputs`）才会体现在预渲染块里；改代码要重启桥接。

## 修法

1. `src/memory-card.js`：
   - `DEFAULT_MEMORY_CARD_CONFIG.voice = { enabled: true, timeFade: true, fadeDays: 180, compactPlace: true, instruction: true }`；
   - `normalizeVoice`（`:541`）+ **白名单 `voice`（`:516`）**——不加白名单就永远读不到（和 `memoryRoute`/`rerank` 同一个坑）；
   - `recordLine` 加 `voice` 参数，`voice` 为空走旧格式原样；
   - 新增 `voiceCoarseTime` / `voiceLevel` / `voicePlaceTag` / `voiceQuote` / `VOICE_PRECISE_RE`；
   - `renderMemoryCard` 里 `lineOf` 统一接线（12 处），块头/块尾指令行。
2. 回滚：`memoryCard.voice.enabled = false`，或 `git revert`。

## 验证

- **自动化**：`node scripts/test-memory-voice.mjs` **9/9**（默认句式/关掉逐字节回退/180+540 降档/fuzzy 抹日期/pinned+importance 豁免/地点压缩/指令可关/配置白名单/完整卡保持旧格式）；`node scripts/test-callname.mjs` 通过（断言已同步成新句式，并追加「关掉拟人化回到旧格式」双保险）；`node scripts/test-audit.mjs` **155/163**（8 个 pre-existing 与基线一致）。
- **失败路径**：`voice.enabled=false` → 旧格式；记录缺 `createdAt` → 按 0 天算不崩；配置类型错 → 兜底默认值。
- **手工集成**：`node scripts/recall-rerank-dryrun.mjs --samples=10` 用真实配置渲染，能看到 level 0/1/2 三种句式的实际差别。
- **没验证到的**：真实唤醒里模型是否真的照指令说「我记得好像…」；长会话里措辞变化会不会让模型混淆事实与印象。

## 遗留·后续

- 指令行是「请求」不是「保证」，模型仍可能念日期——这是 prompt 层固有限制。
- 粗时间只有五档；没有「去年冬天」这种更细的表达。
- 改渲染格式会让 `recall-rerank` 的 `avoidText` 子串去重失效（不报错，只是可能多注入几行）。
