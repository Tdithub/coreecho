# Case：CORE 终端 + 隐私闸门 —— 其他插件只读接入

> 「CORE 定位 = 不止一个地方」（m01052）+「别的插件只读不改，消息进来通过终端用这些能力」（m01184）。
> 一块砖：把 schema / 情绪 / 权重 / predict 这些埋在 memory-card.js 提示词渲染里的能力，抽成一个
> 任何表面（QQ / B站 / 桌宠 / 未来插件）都能 import 的只读入口，并在入口处守一道场地隐私闸门。

## 现象

- 用户看到什么：CoreEcho 的「核心能力」——语气判定、记忆召回、图式、情绪预测/决策——全都**埋在 `memory-card.js` 的提示词渲染链路里**（`renderMemoryCard` / 各 md 文件），别的插件只能读 md 文件间接蹭，没有「import 一个纯函数就能用」的出口。这违背了 CoreEcho 的定位（m00002「其他插件都可以用 CoreEcho 接入」）。
- 另一个现象：记忆/图式是**全局聚合**的（QQ + B站 + 桌宠混在一张卡），原样塞进不同表面，QQ 私事会漏进 B站（公开）人格——缺一道「按场地过滤」的闸门。
- 影响面：纯新增两个可 import 的纯函数模块，不动记忆卡写路径、不接线任何自动注入、默认关，零线上行为变化。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 0.2.1-rc 系 |
| CoreEcho 版本 | 0.8.9（feat/emotion-memory 工作树） |
| 安装方式 | git 工作树（沙盒） |
| 其它相关版本 | node >= 22.13.0 |

## 根因

- 代码位置：能力散布在 `src/affect.js`、`src/schema.js`、`src/predict-affect.js`、`src/venue-gate.js`（本 case 新增）等纯函数里，但**没有一个「编排入口」把它们串起来**；记忆卡的提示词渲染是唯一把它们组合起来的地方，且组合结果只以 md 文本形式存在。
- 隐私边界：记录元数据（`private` / `sensitive` / `conversationKey` / `platform`）一直都在，但**从没在注入/召回前被用作过滤条件**，所以「按场地该不该露这条」这件事没人管。

## 完整逻辑（给用户看的那一遍）

- **场地三档**（`venue-gate.js`，rank 越大越私密）：`public`(0) B站评论区/动态 → `semi-public`(1) QQ群 → `private`(2) QQ私聊/桌宠。
- **记录天花板 ceiling**（这条记录能出现在「最公开」的等级）：
  - `private`/`sensitive` 标记 → 2；`conversationKey` 是 `group:` → 1；`platform` 是 `bili` → 0；**其余一律 2（默认私密，宁少漏不多漏）**。
  - 规则：记录在场地 V 可见 ⇔ `ceiling(record) <= rank(V)`。实测线上 803 条全是私密（QQ私聊 685 + 桌宠 107 + 无来源事件日志 11），一开就是「公开/半公开 0 可见、私聊 803 可见」。
- **好感维度（第二道闸，V2，默认关）**：带 `private`/`sensitive` 的记录，在私密场地里还要看「对眼前这个人的好感」——`relationTier >= minTierForPrivate`（默认 3=亲近）才可见；非私密记录不受此限。好感 = relations.js 五档（陌生0/眼熟1/熟人2/亲近3/自己人4）+ record.personTier，由调用方经 `context.relation` 传入。规则（m01319 拍板）：私密场地里 private/sensitive 只给「亲近(3)/自己人(4)」看；公开/半公开永远不放 private/sensitive；默认关。
- **终端**（`core-terminal.js`）`queryCore({ message, context, card, config })` 顺序：语气判定 `judgeTurnTone` → 隐私过滤 `venueFilter`（场地+好感两道）→ 图式 `buildSchemas` → 情绪预测+决策 `predictAndDecide`（evidence 即召回的记忆）。返回 `{ version, message, affect, memories, schemas, prediction, decision, meta }`。
- **「只读不改」落地**：queryCore 不写 record、不衰减、不进 inbox；decision 是「倾向」不是命令；evidence/memories 每条带来源与置信度可审计。
- **爆炸半径**：0 进程接线（纯函数不接线）× 默认关 = 0 分；不碰密钥、不花钱、不删数据。

## 修法

- 改了什么：
  - 新增 `src/venue-gate.js`（纯函数零 IO，V2）：`VENUE_GATE_VERSION=2`、`VENUES`/`VENUE_RANK`、`RELATION_TIERS={陌生:0,眼熟:1,熟人:2,亲近:3,自己人:4}`、`DEFAULT_VENUE_GATE_CONFIG={enabled:false, relation:{enabled:false, minTierForPrivate:3}}`，`normalizeVenueGateConfig` / `recordVenueCeiling` / `venueVisible` / `relationTier` / `relationVisible` / `venueFilter(records,venue,relation,cfg)`。
  - 新增 `src/core-terminal.js`（纯函数零 IO，只 import 四个既有纯函数）：`CORE_TERMINAL_VERSION=1`、`DEFAULT_CORE_TERMINAL_CONFIG={enabled:false, venueGate:DEFAULT_VENUE_GATE_CONFIG, affect:true, predict:DEFAULT_PREDICT_CONFIG, schema:DEFAULT_SCHEMA_CONFIG}`，`normalizeCoreTerminalConfig` / `queryCore`（venueFilter 传 `context.relation` + `cfg.venueGate`）。
  - 新增 `scripts/test-venue-gate.mjs`（18 用例）+ `scripts/test-core-terminal.mjs`（12 用例），注册进 `scripts/test-audit.mjs`。
  - **没有**接线 memory-card.js 或任何表面——终端是「可供任何表面 import 的核心 API」，接线等用户定（见遗留）。
- 为什么选这个方案：合成入口天然是「拉取式」（有 message 才有结果），不是「推送式」（自动改行为），纯函数 API 比接线更对；也守「默认关 / 纯函数 / 零 IO」一贯约定。
- 回滚方式：`git revert` 本次提交；无自动接线，删 import 即零影响。

## 验证

- 自动化：`scripts/test-venue-gate.mjs` **18/18**；`scripts/test-core-terminal.mjs` **12/12**；`npm run test:audit` **163/171**（8 失败全部 pre-existing：token-economy / memory-card×2 / memory-sharing / stickers / voice-route / core-rev-sync / session-rollover / release-manifest，**本次零新增**）。
- 真数据 dry-run（`scripts/dryrun-core-terminal.mjs`，只读）：线上 803 条，ceiling 分布 公开0/半公开0/私密803；「想你了」→ warm + Vp0.19>Vn0.04 → 趋近；「我好难过」→ vulnerable；「火锅」→ 召回「今晚吃🍜」；「snowluma」→ 召回跑路记录。
- 没验证到的部分（老实写）：**未端到端接线**——终端还没被任何表面（QQ/B站/桌宠）真正调用；「亲历/引导不是锁」的效果要等接线后拿真消息看决策是否合理。

## 遗留 / 后续

- **未接线提醒**：终端是 API 不是自动接线。下一步用户拍板「对外怎么挂」：我的建议是核心保持纯函数 + 对外（别的 DSH 插件）加一层 Cordis Service（`coreecho.terminal`），跨进程/跨 agent 再包 MCP（IP/身份校验放那层，m01241）。
- **好感维度已接（V2）**：relations.js 五档好感 + record.personTier 已作为 venue-gate 的第二维度接进过滤（`context.relation` 传档位数字或档位名）；门槛规则 m01319 已拍板（私密场地 private/sensitive 只给亲近3/自己人4，默认关）。`relation.enabled:false` 时行为与 V1 完全一致。
- **好感的「who」尚未用**：当前好感门槛只判断「我够不够信任眼前这个人」，还没判断「这条 private/sensitive 记录是不是关于眼前这个人的」——即「共同经历」维度（只露与我俩有关的私事，不把别人的私事露给亲近的人）。这是下一层细化，等接线拿真数据再定。
- **IP 安全检测**：纯函数形态同进程无远端调用者，不需要；等包成 MCP/HTTP 再在那层加（复用 identity-guard.js + safe-fetch.js）。queryCore 的 context 已预留 `caller` 位。
- **空证据语义**：空记录时 decide 默认「趋近」（Vp=Vn=0），调用方看 `count=0` 自行弱化；这是 predict-affect.js 的既有行为，不是终端引入。
- **schema 琐碎簇**（P4 遗留，非终端事）：bigram 相似度把「和土豆」当共性，聚出「和土豆：好（5次）」这类按人名前缀聚的簇，正式用 schema 前要再想。
