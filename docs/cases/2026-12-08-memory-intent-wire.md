# 3d 接线：自然语言表态（「这条留着」「忘了吧」「你还记得什么」）

- 时间：2026-12-08 15:00
- 分支：`main`（起点 `8a835a0`）
- 涉及文件：`src/bridge.js`、`src/bridge/memory-intent-wire.js`（新）、`src/memory-intent.js`（已在，未改）、
  `scripts/test-memory-intent-wire.mjs`（新）、`scripts/test-audit.mjs`、`scripts/audit-bridge-harness.mjs`

## 一、链路

```text
QQ 入站（主人）
  → bridge.js 私聊/群消息入口（:14756 空文本过滤之后）
     ① stage-pending 编号表态（「1 留着」）——先跑，序号无歧义
     ② memory-intent-wire.handle(text)      ← 本次新增
          预筛：core detectMemoryIntent(text, []) 只判句式（不拉卡）
          keep/letgo：GET /dsh-coreecho/api/memory-card 拉候选池（最近 200 + 长期层）
                       → 再判一次拿 targetId → POST keep / let-go
          inventory：POST inventory（stage=long, maxItems=5）→ 渲染清单
     ③ handled 就回一句并 return；false 就照旧往下（入库 / 进对话）
```

上游：`core/memory-intent.js`（f88b006，纯规则）→ `src/memory-intent.js`（shim，rev 与全仓同值）。
下游：插件 `applyMemoryCardAction` 的 `keep` / `let-go` / `inventory`（核心 `keepMemoryRecord` /
`letGoMemoryRecord` / `stageInventory`）。

## 二、机制（为什么这么接）

1. **两道判定**：第一遍不带候选池，只回答「这句话是不是表态」；命中才去拉 MB 级快照。
   普通聊天零额外 IO。
2. **匹配不到目标 = 什么都不做**：宁可没听出来，也绝不猜着删一条。`detect` 的 `targetId`
   要过 `matchThreshold=0.6` 才给。
3. **盘点只在私聊答**：长期层里可能有主人的私事，群里念清单等于公开日记；群里 `handled:false`，
   消息照常进对话。
4. **失败可见**：插件 `ok:false` 或抛异常都回「没弄成：<原因>（<hint>）」，不静默吞表态。
5. **编号优先**：刚问过「1 留着 2 放了吧」时，序号解析无歧义，先于意图识别。

## 三、爆炸半径

- 进程：桥接 1 个。**必须重启桥接**才生效（src 改动不进 DSH 宿主）。
- 读者：消息入口一处；不碰发送协议、不碰别的会话类型。
- 静默等级：动作成功有回话；失败有回话；候选池拉取失败 → 放行消息（日志可见）。
- 用户数据：会写记忆卡（keep/let-go 本来是主人明确要求的动作）；盘点只读。
- 花钱：不调模型（意图是纯规则）。

## 四、取舍

| 方案 | 收益 | 成本/风险 | 结论 |
| --- | --- | --- | --- |
| 每条消息都拉卡判意图 | 简单 | 2.4MB 快照 × 每条消息 = 不可接受 | ❌ |
| 新开插件接口 `recent` 只回 200 条 | 轻量 | 插件改动要重启 DSH 才生效；多一个面 | ❌（记在案，量大了再说） |
| 预筛 + 命中才拉整卡 + 客户端裁剪 | 普通聊天零开销 | 表态时多一次 MB 级 GET（低频） | ✅ |
| 群里也答盘点 | 交互完整 | 私事外泄 | ❌（群里不答） |

## 五、生效与重启

- **重启桥接**（`src/bridge.js` 改动）。DSH 宿主不用重启（本改动不碰 `core/*.js`）。
- 但拉到 `285555c`（rev v6 + core 新导出 `postponeDemotion`）后，**宿主也要重启**——
  那是另一件事，见 PITFALLS #161。

## 六、验证

```powershell
node scripts/test-memory-intent-wire.mjs      # 10 passed
node scripts/test-core-rev-sync.mjs           # ✅ 核心引用一致性通过
node scripts/audit-bridge-harness.mjs         # exit 0
node scripts/test-audit.mjs                   # 304/317（13 跳过），0 失败
```

真机（重启桥接后，主人私聊）：

```text
「记住我喜欢吃麻辣火锅」 → 「留住了：…」且卡里该条 keepCount+1
「吵架的事忘了吧」       → 「放下了：…」且该条 W 下降
「你还记得什么」         → 私聊给 5 条清单；群里不答
「今天天气不错」         → 无变化，正常聊天
```

## 七、回滚与残余

- 回滚：删掉 `src/bridge.js` 里 `memory-intent-wire` 的两处 import/实例/调用块（三处，均有
  `[localpatch:memory-intent-wire]` 标记），重启桥接即回到旧行为。新文件可留着不接。
- 残余：
  1. 候选池每次表态拉整张快照；如果主人频繁说「记住…」，再换成插件侧 `recent` 查询（要重启 DSH）。
  2. `走` 的话术覆盖靠 core 正则，漏了的表达＝没听出来（设计如此，不猜）。
  3. 「再看看」的推迟语义未接（远端已备 `postponeDemotion`，按用户决定先观测真实分布）。
