# 检索路由分流：什么时候该翻旧记忆、什么时候别翻（P0 记忆系统第四维度）

> 按 `_TEMPLATE.md` 写的 case 记录；对应 guide 见 [`../guides/MEMORY_ROUTE.md`](../guides/MEMORY_ROUTE.md)。

## 现象

- 借鉴 AstrBot 记忆插件的「检索路由分流」（`turn_signal.py` / `time_intent.py` / `service.py:_memory_route_decision`）——取长补短，不是照搬它的十二层：它先判这条消息**属于哪一类**，再决定走哪条检索策略。CoreEcho 此前只有一路——不管消息是「嗯」「不对，我说的是 X」「昨天我们聊了啥」，都无条件全量注入记忆卡 + 向量召回。
- 影响面：低信息消息白烧 token；纠错消息被旧记忆污染（她拿旧记忆当对方现在的意思）；状态寒暄被旧记忆答非所问。**不丢数据、不碰密钥、不花钱**：只影响「读」（这一轮注入什么），不影响「写」（记忆照常入库）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 桌面端（本机） |
| CoreEcho 版本 | 0.8.9（`local` 分支） |
| 安装方式 | git（仓库 `C:\Users\Muxi\coreecho` + 工作树 `C:\Users\Muxi\coreecho-person-card`） |
| 其它相关版本 | Node 24；真数据 dry-run 读 `C:\Users\Muxi\.dsh\coreecho\characters\char-mw5te5m9\memory\memory-inbox.jsonl` |

## 根因

- 代码位置：`src/bridge.js` 的 `buildWakePromptV2`（`routeDecision` 调用在 `:15921`）。
- 问题链条：唤醒 → `lastMsg` 取这条消息 → **无条件** `memoryCardPromptBlock(key)` + `vectorRecallBlockForWake(key)` → 拼进 prompt。没有「这条消息值不值得翻长期记忆」这一步。
- 为什么之前没发现：不是 bug，是「没有这层」；而且只靠读代码看不出来——必须拿真实 inbox 跑一遍才知道哪些消息被误分类。所以这次先写了 `scripts/memory-route-dryrun.mjs`（只读），在 1645 行真数据上迭代了三轮。

## 完整逻辑（给用户看的那一遍）

- **链路**：`src/bridge.js`（唤醒拼 prompt）→ `routeDecision(text, {enabled})`（纯规则，`src/memory-route.js`）→ `suppressMemory` 决定跳不跳记忆卡/向量召回、`guardLine` 决定往 prompt 里塞哪句「怎么用记忆」的提示。上游 = 触发唤醒的那条消息文本；下游 = 记忆卡块、向量召回块、`【记忆路由】` guard 块。
- **机制**：六层优先级 **强纠错 → 时间窗口 → 最近上下文 → 弱纠错 → 当前状态 → 低信息 → 默认**，短路返回。三个会互相抢的边界（`你记错了，是上周五` / `刚才 昨天说的那个` / `刚才那个不对吧`）靠这条顺序定死，单测锁住。
- **爆炸半径**：0 进程改动 × 只读 × 报错=1。纯规则正则，零模型、零云端、零 IO；`enabled:false`（默认）时**每条消息都走 `memory_retrieval`**，零行为变化。
- **取舍**：
  - A 照抄插件 12 层 → 否决（创作/日程/例行是 AstrBot 特有场景，CoreEcho 社交场景用不上，抄过来只是多一堆没验证的词表）；精简成六层。
  - B 用模型判类别 → 否决（每轮多一次模型调用，且要联网/花钱，和 CoreEcho「本地规则层」的定位冲突）。
  - C 让路由影响「写」（低信息消息不入库）→ 否决（会真丢数据，而且「嗯」在上下文里可能有意义）；只影响「读」。
- **生效与重启**：`memoryRoute.enabled` 是**每次唤醒现读**（走 `readUnifiedMemorySettings()` 的 mtime 缓存），所以只改配置不用重启；但 `src/memory-route.js` / `src/bridge.js` 是**代码**，改代码要重启桥接才生效。

## 修法

- 新增 `src/memory-route.js`（纯模块，零 import）：导出 `MEMORY_ROUTE_VERSION` / `DEFAULT_MEMORY_ROUTE_CONFIG` / `compactMessage` / `parseTimeWindow` / `classifyTurn` / `normalizeMemoryRouteConfig` / `routeDecision`。
- `src/bridge.js` 接线 5 处：`import { routeDecision }`（`:101`）；`routeOut = routeDecision(lastMsgRouteText, { enabled: readUnifiedMemorySettings().memoryCard?.memoryRoute?.enabled === true })`（`:15921`）；`routeGuardLine`（`:15922`）；`memoryCardText` 在 `routeOut.suppressMemory` 时置空（`:15927`）；`base` 次序插入 `routeGuardLine`（人物卡之后、记忆卡之前，`:15940`）；meta 记 `route` / `routeSuppress` / `routeGuard`（`:15953-15955`）。
- **读配置的坑（这次真实踩到）**：桥接一开始读的是 `cfg.memoryCard?.memoryRoute?.enabled`，而 `cfg.memoryCard` **恒为 undefined**——桥接自己那份 `C:\Users\Muxi\coreecho\config.json` 的 `memoryCard` 只有 `{"hitCooldownHours":6}`，完整 `memoryCard` 在**合体层** `~/.dsh/coreecho/config.json`。修法：`readUnifiedMemorySettings()`（`:14430`）的返回值补上 `memoryCard: normalizeMemoryCardConfig(raw?.memoryCard ?? {})`，路由从它读。
- `src/memory-card.js` 3 处配置接线：`import { normalizeMemoryRouteConfig }`（`:35`）；`DEFAULT_MEMORY_CARD_CONFIG` 加 `memoryRoute: Object.freeze({ enabled: false })`（`:340`）；`normalizeMemoryCardConfig` 白名单加 `memoryRoute: normalizeMemoryRouteConfig(raw.memoryRoute)`（`:474`）——**漏进白名单就永远读默认值**。
- 真数据 dry-run 迭代出三轮误判修正（每轮都是「跑真数据 → 逐条看样例 → 收紧 → 复跑」）：
  1. 「那/这 + 口语应答」被当指代、「是/原来/才是」开头的陈述被当纠错、「再来一碗」被当承接；
  2. 「是不是…」疑问被当「不是」（34 条纠错里大半）→ 弱纠错改成「只有句首 4 字内的否定/改口，或明确改口来源（我说的是/写错了）」；`不是` 加负向断言排除 `是不是/这不是/那不是/也不是/都不是`；
  3. 「这/那 + 名词」陈述被当承接（46 条里大半，如「这世界太大了」「这眼神 有点凶」「那确实」）→ 单字指代改成**必须带量词单位**（这个/那张/这句/这事）才算；「不对劲」从强纠错表删掉（真数据唯一命中是一条 B站动态「找出哪里不对劲」）；`还有`（子串）与 `换个`（命中「换个人」）从承接词表删掉/收窄。
- 为什么选这个方案：容量上，路由层是唯一能显著降低「每轮注入量」而不改记忆内容的杠杆；纯规则意味着它能在单测里被穷举，误判可以逐条修。
- 回滚方式：`memoryCard.memoryRoute.enabled=false`（一行配置，零行为变化）；或 `git revert` 本段提交。

## 验证

- 自动化：`node scripts/test-memory-route.mjs` **10/10**（含两轮 dry-run 真实误判回归）；`node scripts/test-memory-route-wiring.mjs` **5/5**（import / 入口 / suppress 控制 / guard 位置 / meta）；`node scripts/test-audit.mjs` **155/163**（与改动前基线逐项一致，无新增失败）。
- **真数据 dry-run**（`node scripts/memory-route-dryrun.mjs`，只读，1645 行 inbox / 统计 1130 条 / 跳过她自己的发言 515 条）：

  | layer | 收紧前 | 收紧后 | 占比 | 抑制长期记忆 |
  | --- | --- | --- | --- | --- |
  | memory_retrieval | 896 | **948** | 83.9% | — |
  | time_window | 26 | 26 | 2.3% | — |
  | current_state | 4 | 4 | 0.4% | — |
  | recent_context | 73 | **43** | 3.8% | 抑制 |
  | current_correction | 34 | **12** | 1.1% | 抑制 |
  | low_information | 97 | 97 | 8.6% | 抑制 |

  抑制合计 204/1130（18.1%）→ **152/1130（13.5%）**；关掉配置时 1130 条全部走 `memory_retrieval`（零行为变化）。
  收紧后剩下的 12 条纠错逐条看过：「说的是 GLM 跟 DeepSeek 比吧」「谁认亲了 我说的是这屏上全是肥鱼」「应该是狗尾巴草」「是大雨，写错了」「我错了」「不是软件」「不是啦」等确实是否定/改口；剩 43 条承接里 27 条是「刚才/聊到哪」这类真承接，「上面/为什么」这类子串命中约 16 条，属于可接受的轻度误判（guard 只是「别把旧记忆当检索目标」，比纠错 guard 温和）。
- 失败路径（单测覆盖）：`enabled:false` 时任何消息都返回 `memory_retrieval`（`reason:'route_disabled'`）；`routeDecision(null)`；空消息/纯表情 → `low_information` + 抑制；长消息（>24 字）不算状态寒暄；含「记得/记忆/之前/上次」的短句不走状态寒暄。
- 没验证到的部分（老实写）：**没在真实 QQ 唤醒路径里端到端跑过**（要重启桥接 + 真发消息，观察 `【记忆路由】` 块和 `meta.route`）；`guardLine` 对模型回话风格的实际影响没量过（只能靠 prompt 文案改对方向，没有指标）；`current_state` 只有 4 条样本，六层里它最没被数据检验过。

## 遗留 / 后续

- 需要补的测试：bridge 侧 `routeDecision` 的端到端（现在只有「纯函数单测 + wiring 静态断言」两层）；`readUnifiedMemorySettings()` 的 `memoryCard` 分支没有专门用例。
- 需要改的文档：`docs/guides/MEMORY_ROUTE.md`（本次新增）、`docs/guides/MEMORY_CARD.md`（`memoryCard.memoryRoute` 配置项）。
- 待主人拍板：**要不要开 `memoryRoute.enabled = true`**（默认关，与 `curve.writeClarity` / `quarantine.enabled` 同款策略：可见行为变化交给配置开关）。
- 后续方向（主人 m03158/m03159 提的三条）：不换 RRF，补 rerank 重排 + navigate 多步导航；拟人化表达层（想不起来坦然说、措辞随时间变淡）；每次输出带一次情绪判定。
