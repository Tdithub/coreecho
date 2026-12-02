# 记忆检索路由（什么时候该翻旧记忆、什么时候别翻）

> 适用版本：`local` @ 2026-11-19 之后（检索路由分流，P0 记忆系统四维度之一）。**读完这一页就能回答：她为什么这条消息不翻旧账、那条消息翻。**
> 相关：[`MEMORY_CARD.md`](MEMORY_CARD.md)（记忆卡结构、重要度）、[`VECTOR_MEMORY.md`](VECTOR_MEMORY.md)（向量召回）、[`PERSON_CARD.md`](PERSON_CARD.md)（眼前这个人的档位从哪来）。

## 1. 谁在决定「翻不翻」

| 角色 | 文件 | 说明 |
| --- | --- | --- |
| **算法（唯一真源）** | `src/memory-route.js` | 六层路由 + guard 文案；纯规则正则、零模型、零云端、零 IO，桥接/宿主/单测都能直接 import |
| **运行时入口** | `src/bridge.js` 的 `buildWakePromptV2`（`routeDecision` 调用在 `:15921`） | 每次唤醒拼 prompt 前跑一次；`suppressMemory=true` 就跳过记忆卡 + 向量召回，只留即时记忆/人物卡/角色卡/原始上下文；`guardLine` 追加进 prompt |
| **配置源** | `~/.dsh/coreecho/config.json` → `memoryCard.memoryRoute.enabled` | 默认关（`false`），打开才生效 |

> **读配置的坑（已修）**：桥接自己的 `config.json` 只有 `hitCooldownHours` 这类最小覆盖项，`memoryRoute` 在**合体层** `~/.dsh/coreecho/config.json` 的 `memoryCard.memoryRoute` 里。`bridge.js` 的 `readUnifiedMemorySettings()`（`:14430`）已把 `memoryCard: normalizeMemoryCardConfig(raw?.memoryCard ?? {})` 带上，`routeDecision` 从它读 `enabled`，而不是去读那个恒为 undefined 的 `cfg.memoryCard`。

## 2. 六层（优先级从高到低）

| 层 | 判定词（举例） | 抑制记忆？ | guard 作用 |
| --- | --- | --- | --- |
| 1. 强纠错 | 你记错了 / 说错了 / 搞错了 / 不是这个 / 不是这样 / 理解错 / 不对劲 / 答错了 | ✅ 抑制 | 只回应纠正本身，别召回或延续旧记忆，别把旧记忆当对方现在的意思 |
| 2. 时间窗口 | 昨天 / 上周 / 最近 N 天 / 这个月 | ❌ 不抑制 | 只围绕「这个时间范围」组织记忆，别把范围外的事硬拉进来 |
| 3. 最近上下文 | 刚才 / 继续 / 接着 / 前面 / 我们聊了什么 / 那个呢 / 还有吗 | ✅ 抑制 | 优先贴最近上下文，别主动翻旧长期记忆 |
| 3.5 弱纠错 | 不是 / 不对 / 错了 / 明明是 / 其实是 / 应该是 / 说的是 | ✅ 抑制 | 同强纠错 |
| 4. 当前状态 | 吃了吗 / 在干嘛 / 累不累 / 冷不冷（≤24 字） | ❌ 不抑制 | 只用近期且直接命中的记忆回答，别用旧长期记忆描述「现在」 |
| 5. 低信息 | 嗯 / 哈哈哈 / 抱抱 / 纯表情 / 空消息 | ✅ 抑制 | 贴着当前消息和最近对话回，不主动展开长期记忆 |
| 6. 默认 | 其它一切 | ❌ 不抑制 | 无 guard，正常检索长期记忆 |

**短路顺序（破环，已用测试锁死）**：强纠错 → 时间窗口 → 最近上下文 → 弱纠错 → 当前状态 → 低信息 → 默认。三个互相会「抢」的边界靠这条顺序定死：

- `你记错了，是上周五` → **强纠错**（「上周」只是纠正内容的一部分，纠正意图更强，先拦，不走时间窗口）；
- `刚才 昨天说的那个` → **时间窗口**（压过「刚才」的最近上下文）；
- `刚才那个不对吧` → **最近上下文**（压过弱纠错「不对吧」，先贴最近上下文再纠错）。

## 3. 默认关 + 为什么

`memoryRoute.enabled` 代码默认 `false`，且 `normalizeMemoryRouteConfig` 是 **strict true**（`'true'` / `1` 都不算开，只有显式 `true` 才开）。原因和 `curve.writeClarity` / `quarantine.enabled` 同一套策略：

- 路由层会改变「哪些消息注入长期记忆」，属于**用户可感知的行为变化**；
- 打开前先在真数据上跑 dry-run，看六层分布和误判，主人拍板后再开。

> **现状（2026-11-19）**：主人看过 dry-run 数字后拍板打开，运行时 `~/.dsh/coreecho/config.json` 已写 `memoryCard.memoryRoute.enabled = true`（改前备份 `config.json.bak-20261119-memoryroute`），桥接已重启生效。要临时关掉只需把它改回 `false` —— 这个开关每次唤醒现读，**不用重启**；只有改 `src/memory-route.js` / `src/bridge.js` 的代码才需要重启桥接。

**真数据 dry-run（2026-11-19，1645 行 inbox / 统计 1130 条）** 迭代了三轮误判修正，详见 [`../cases/2026-11-19-memory-route.md`](../cases/2026-11-19-memory-route.md)：

| 轮次 | 抓到的误判 | 修法 |
| --- | --- | --- |
| 第一轮 | 「那/这 + 口语应答」被当指代；「是/原来/才是」开头的陈述被当纠错；「再来一碗」被当承接 | 前缀表加「才/原来/其实」、去「个」；删掉「以『是』开头就算纠错」的兜底；承接词表去掉「再来」 |
| 第二轮 | 「是不是…」疑问被当「不是」（34 条纠错里大半）；长句中间的描述性否定（「试出来味道不对」） | 弱纠错收成「句首 4 字内的否定/改口」+「明确改口来源（我说的是/写错了）」；`不是` 加负向断言排除 `是不是/这不是/那不是/也不是/都不是` |
| 第三轮 | 「这/那 + 名词」陈述被当承接（46 条里大半，如「这世界太大了」「这眼神 有点凶」「那确实」）；「不对劲」「还有」子串误伤 | 单字指代改成**必须带量词单位**（这个/那张/这句/这事）；「不对劲」移出强纠错表；「还有」移出承接词表，「换个」收窄成「换个话题/换个说法」 |

收紧前后（同一次 dry-run）：`current_correction` 34 → **12** 条、`recent_context` 73 → **43** 条、抑制合计 204/1130（18.1%）→ **152/1130（13.5%）**。

## 4. 配置（`~/.dsh/coreecho/config.json` → `memoryCard`）

```jsonc
{
  "memoryCard": {
    "memoryRoute": {
      "enabled": false   // 只有显式 true 才开（strict true）；false = 零行为变化，等于没这层
    }
  }
}
```

`memoryRoute` 已进 `DEFAULT_MEMORY_CARD_CONFIG` 和 `normalizeMemoryCardConfig` 白名单（`src/memory-card.js`），手动加进 config.json 后**不会被白名单剥掉**；插件侧 `store.js` 归一化写回时也会保留它。

## 5. 怎么跑 / 怎么验证

```bash
# 单测：六层 + 优先级 + 两轮真实误判回归（10 例）
node scripts/test-memory-route.mjs

# 接线：bridge.js 里的 import / 入口 / guard 位置 / meta（5 例）
node scripts/test-memory-route-wiring.mjs

# 真数据 dry-run：拿真实 inbox 逐条跑，看六层分布和每层样例（只读，不写任何文件）
node scripts/memory-route-dryrun.mjs
node scripts/memory-route-dryrun.mjs --file=<inbox.jsonl> --samples=8 --json
#   其它参数：--include-self（连她自己的发言一起统计）/ --since=2026-11-01

# 全量（应无新增失败；基线 155/163）
node scripts/test-audit.mjs
```

验证要点：`routeDecision` 返回 `{ layer, suppressMemory, guardLine, reason }`；`enabled:false` 时**一切消息**都走 `memory_retrieval`（`reason:'route_disabled'`，零行为变化）——这是默认关的兜底，测试第一条就锁它。

## 6. 各层 guard 文案（模型在 prompt 里看到的）

| 层 | guardLine |
| --- | --- |
| 强纠错 / 弱纠错 | `对方在纠正你；只回应纠正本身，不要召回或延续旧记忆，别把旧记忆当成对方现在的意思。` |
| 时间窗口 | `对方问的是「<范围>」这段时间的事；只围绕这个时间范围组织记忆，别把范围外的事硬拉进来。` |
| 最近上下文 | `对方在问/承接最近的对话；优先贴最近上下文，不要主动翻出旧的长期记忆。` |
| 当前状态 | `对方问的是当下状态（吃了没/在干嘛/累不累之类）；只用近期且直接命中的记忆回答，别用旧长期记忆描述「现在」。` |
| 低信息 | `这条消息信息量很低；贴着当前消息和最近的对话回，不主动展开长期记忆。` |
| 默认 | （无 guard） |

`guardLine` 会以 `【记忆路由】<guard>` 的形式插在**人物卡之后、记忆卡之前**（`bridge.js` 的 `base` 次序 `… + personLine + routeGuardLine + memoryCardLine + …`），meta 里同时记录 `route` / `routeSuppress` / `routeGuard` 三字段方便观测。

## 7. 已知边界

- 只影响「读」（注入），**不影响「写」**：被抑制的消息仍然照常进 inbox、照常入库，只是这一轮不把它翻出来。
- 纯规则正则，有固定误判风险；`time_window` 用词表子串匹配，`今天天气不错` 这类也会命中「今天」（用例已记录现状，不判语气）。
- 单字指代（`这/那/它/他/她`）只在**消息开头**才算指代，避免「吉他 / 其他」被误判；但「这个呢 / 那个 bug」这类真指代靠前缀表 + `VAGUE_FOLLOWUPS` 双保险。
- 六层是**借鉴** AstrBot 插件 12 层、按 CoreEcho 自己的场景精简来的（取长补短，不是照搬）：创作 / 日程 / 例行是 AstrBot 特有场景，暂不做，留作以后。
- `guardLine` 只影响 prompt 文案，不改变 `suppressMemory` 的实际取舍——想彻底不注入，只看 `suppressMemory`。
