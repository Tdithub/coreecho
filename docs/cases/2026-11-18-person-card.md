# 人物卡：开口前先认得眼前这个人（P0-a）

## 现象

- 用户看到什么（原话）：「她说得挺热闹，但感觉她不是在跟我说话，是在跟整张记忆卡说话。」
- 具体表现：
  1. 每轮提示词里只有一整块 `【记忆卡】`（全局、按时间倒序、按重要度筛），**没有**「眼前这个人是谁、跟你什么关系、你记着他几件事」这一层；
  2. 群聊里她说「你说过……」时，常常把 A 的话记成 B（记录里只有昵称 `speaker`，没有 `senderId`）；
  3. 关系档位（陌生/眼熟/熟人/亲近/自己人）只经 `affectL` 影响**单条记忆的权重**，从不作为「怎么跟他说话」的依据出现在提示词里。
- 复现步骤：任意 QQ 私聊唤醒一轮，看 `lastWakePromptMeta` 各段长度——只有 `card`，没有「人」这一段。
- 影响面：只影响提示词表达，不丢数据、不改存储；在线行为回滚只需撤掉接线。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH desktop（node 24.12.0） |
| CoreEcho 版本 | `local` @ `300ab57`（fork 自 `c77edf7`，上游 v0.8.9） |
| 安装方式 | junction：`%USERPROFILE%\.dsh\plugins\coreecho` → 仓库 `plugins/coreecho` |
| 其它相关版本 | QQ 桥接跑仓库源码 `src/bridge.js`（PID 21488）；relations 写者在仓库外 `~/.dsh/coreecho/scripts/qq-image-mcp/server.mjs` |

## 根因

- 代码位置：
  - `src/memory-card.js:2673 renderMemoryCard()`——单张全局卡，分节是 firstMet/anchors/owner/recent/…，**没有「按当前说话人成卡」的入口**；
  - `src/memory-card.js:722 normalizeRecord()`（白名单）与 `:1723 makeRecord()`——两条落库路径都**没有 `senderId`**，`ingestInboxLines()` 只搬 `speaker`（`src/memory-card.js:2138`、`:2184`），所以「谁说的」在盘上就丢了；
  - `src/bridge.js:14527 roleHintForMode()` 与 `:15695 buildWakePromptV2()`——注入只有 `memoryCardPromptBlock(key)`，没有任何「人」的段。
- 问题链条：没有 senderId → 记录无法按人归属 → 只能靠昵称字符串猜人（会串台，所以宁可不做）→ 关系档位只能退化成权重系数 → 提示词里永远没有「眼前这个人」。
- 为什么之前没发现：记忆卡一直是「一张总卡」的设计目标，评测都按「记没记住这件事」打分，不按「跟谁说的」打分；私聊一对一场景靠 `conversationKey` 恰好够用，群聊串台才暴露。

## 完整逻辑（给用户看的那一遍）

- **链路**：
  - `src/bridge.js` 两条注入路径都会调 `personCardBlockV2(key)`：唤醒主路径 `buildWakePromptV2`（`personLine` 插在 `liveLine` 之后、`memoryCardLine` 之前），工具前的角色提示 `roleHintForMode`（插在 `memoryBlock` 之前）。
  - `personCardBlockV2` → `personFocusV2(key, st)` 定「眼前这个人」→ `personRelations()` 读 `<char>/relations.json`（`src/person-card.js: relationsPathFor()` 复用 `src/memory-card.js:1927 resolveRelationsPath()`，statSync mtime+size 缓存）→ `readPurposeMemoryRecords()` 取记录 → `buildPersonCard()` 拼字符串。
  - 写者仍是仓库外进程（`~/.dsh/coreecho/scripts/qq-image-mcp/server.mjs`），本模块**只读**（wiring 测试有一条 `assert.doesNotMatch(bridge, /relationsSave\(/)` 守着）。
- **机制**：
  - 「眼前这个人」判据：私聊 `/^private:(\d+)$/` 取 QQ 号；群聊取 `st.recentMessages` 倒序第一个 `!m.isSelf && m.userId`（＝最近一个开口的群友）；桌宠与无说话人场景返回 null → 不出卡。
  - 隐私是硬规则，不是配置：只认 `record.conversationKey === focus.key`（比记忆卡的跨会话共享更紧）；群聊还要求 `String(record.senderId) === focus.uin`；`sensitive`、`forgotten`、`isSelf` 一律不选。群里不会把她跟 A 说的话搬到 B 面前。
  - 分量：`personDecayedPoints()` 21 天没互动后每满 7 天 −1（与写者侧 `decayedPoints` 同规则，只读副本）；`personEffectiveTier()` 要求 `ownerApproved===true` 才承认「自己人」，否则压回「亲近」。
- **爆炸半径**：桥接 1 个进程 × 读者只有本模块 ×（静默=3）= **3 分**；不碰用户数据写入、不发钱。失败时返回空串（＝与改造前完全一致的提示词），并 60 秒节流写一条 `[person-card]` 日志——失败可见但不刷屏。
- **取舍**：
  - A：新建 `person-cards.json` 自己维护 → 否决，等于第二份真源，与 relations.json 必然漂移；
  - B（选定）：只读复用 relations.json + 记录里的 senderId。代价是群聊要等新记录（老记录没有 senderId，宁可空着也不猜人）。
  - 另外没走「预生成卡片文件」而是按会话现算，理由同 `liveMemoryBlockV2`：人换了、关系变了立刻生效，不用等维护任务。
- **生效与重启**：桥接进程读 `src/bridge.js`。合并回 `C:\Users\Muxi\coreecho` 后**必须重启桥接**（PID 21488）才生效；插件面板（`plugins/coreecho` 走 junction）不需要重新安装。

## 修法

- 改了什么：
  - 新增 `src/person-card.js`（纯函数、无 IO 副作用）：`buildPersonCard({relations, records, focus, now, config, ownerLabel})` → `{text, stats}`；配置 `DEFAULT_PERSON_CARD_CONFIG = { enabled:true, maxChars:320, maxItems:3, itemChars:44, includeHints:true, includeEvent:true }`。
  - `src/memory-card.js` 三处补 `senderId`：`normalizeRecord` 白名单、`makeRecord`、`ingestInboxLines` 的 self/incoming 分支（注释 `[localpatch:person-card]`）。这是人物卡能按人取料的**前提**——不补，字段存盘即被白名单抹掉（reviewStage 的老坑）。
  - `src/bridge.js`：新增 `personRelations / personFocusV2 / personCardBlockV2 / notePersonCardFailure`，两处注入 + `lastWakePromptMeta.person` 与 `personCard` 统计。
- 为什么选这个方案：只加**一个只读模块 + 一条接线**，不改记忆卡的存储格式、不改 relations 的写者、不动检索排序；坏掉时整段消失，提示词自动退回改造前。
- 回滚方式：① 配置 `memoryCard.personCard.enabled = false`（立即失效，无需改代码）；② 或 `git revert` 本提交（`senderId` 字段留着无害，向后兼容）。

## 验证

- 自动化：`npm run test:person-card`（21/21）、`npm run test:person-card-wiring`（通过）、`npm run test:memory-card`（25/27，两项失败在未改造的基线上同样失败）、`npm run test:audit`（145/155，失败集与基线一致，仅多 `test-stickers.mjs` 一项——它读被 `.gitignore:7` 排除的 `config.json`，新工作树里没有，属环境差异）。
- 失败路径：relations.json 不存在/坏 JSON → 空卡 + `[person-card]` 日志；记录里没有可用 senderId（群聊）→ 只出关系行，不出「他说过」；配置写坏（maxChars 0 或 99999）→ `normalizePersonCardConfig` 夹回 80~2000。
- 手工/集成验证（真实运行时数据，只读探针）：
  ```
  私聊 private:2021116102（主人）
  【眼前这个人】土豆（主人）｜主人 · 会松懈、露出小女孩那一面；娇还是会撒，傲娇也还在
  · 认识 10 天，最近 10 天前说过话，关系 40 份
  · 你记得土豆说过：你的新头像；你还记得我是谁不；听说snowluma跑路了，以后可能不能在这里聊天了
  · 关系：主人：从零把我装起来、一直陪我折腾（10 天前）
  stats: {"reason":"ok","chars":155,"items":3,"tier":4,"points":40}
  ```
  另一私聊（Daleth，眼熟 5 份）出 84 字短卡；群聊 `group:698629870` 目前只出关系行（800 条记录里带 senderId 的 0 条，字段今天才加）。
- 没验证到的部分：群聊「他记得的事」要等新消息进库才有料——**未在真实群聊里跑过一轮唤醒**（需要发真消息，未做）。

## 遗留 / 后续

- 需要补的测试：群聊多说话人切换（A 说完 B 说，卡片跟着换）需要真实 v2 会话状态，暂由 `personFocusV2` 的静态断言 + 纯函数用例覆盖。
- 需要改的文档：`docs/guides/PERSON_CARD.md`（同批）。
- 下一步（P0-a2）：把 relations 的读写从仓库外的 `qq-image-mcp/server.mjs` 搬进仓库，让 CoreEcho 成为唯一写者；再往后 P0-b（面板上挪分量/改称呼/让她忘掉某人）、P1（召回评测集）、P2（注入可观测 + 待审隔离区）、P3（检索 TTL 缓存 + revision 失效）。
