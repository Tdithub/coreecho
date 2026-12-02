# 人物卡（眼前这个人）

> 一句话：**每轮开口前，先给她一段「眼前这个人是谁、跟你什么关系、你记着他几件事」**。
> 它和记忆卡（`docs/guides/MEMORY_CARD.md`）是两层：记忆卡回答「我记得什么」，人物卡回答「我在跟谁说话」。

## 1. 它从哪里来

| 数据 | 来源 | 谁写 |
| --- | --- | --- |
| 关系档位 / 分量 / 认识时间 / 最近互动 / 事件 | `<角色目录>/relations.json` | `src/relations.js`（仓库内、唯一写者：拿锁 + 原子写）。仓库外的 MCP 服务 `~/.dsh/coreecho/scripts/qq-image-mcp/server.mjs` 只是薄壳——它 `import` 这个模块来执行 `relation_*` 工具 |
| 「他/她说过的事」 | 记忆卡的 records（`memory/memory-card.json`） | 记忆卡自己 |
| 称呼（主人叫法） | `memoryCard.ownerLabel` | 配置/面板 |

档位、衰减、事件分值这些**规则**只有一份：`src/relations.js`。`src/person-card.js` 里的 `PERSON_*` 常量现在是对它的别名（物理上抄不出第二份），见 `docs/cases/2026-11-18-relations-writer.md`。

路径推导见 `src/person-card.js → relationsPathFor()`，与 `src/memory-card.js:1927 resolveRelationsPath()` **同源**（都是 `<char>/relations.json`），改一处不会两边跑偏。

读取带缓存：`bridge.js → personRelations()` 按 `statSync` 的 mtime+size 判失效，文件没变就不重复解析。

## 2. 长什么样

私聊（主人）：

```
【眼前这个人】土豆（主人）｜主人 · 会松懈、露出小女孩那一面；娇还是会撒，傲娇也还在
· 认识 10 天，最近 10 天前说过话，关系 40 份
· 你记得土豆说过：你的新头像；你还记得我是谁不；听说snowluma跑路了，以后可能不能在这里聊天了
· 关系：主人：从零把我装起来、一直陪我折腾（10 天前）
```

群友（不点名注意：**不写「他/她」**，直接用名字——relations 的 `sex` 常为空，猜错性别比多写两个字更糟）：

```
【眼前这个人】Daleth｜眼熟 · 会接梗、偶尔反问一句
· 认识 10 天，最近 10 天前说过话，关系 5 份
· 关系：主动来加好友，聊得挺有礼貌（10 天前）
```

不满足条件时**整段不出现**（等于改造前），不是空块、不占字数。

## 3. 「眼前这个人」怎么定

| 会话 | 判据 |
| --- | --- |
| 私聊 `private:<uin>` | 就是这个 uin |
| 群聊 `group:<gid>` | `recentMessages` 里**倒序第一个非自己、带 userId** 的消息发言人；没有则不出卡 |
| 桌宠 / 其它 | 不出卡 |

所以群聊里 A 说完 B 接话，卡片就换成 B 的——这正是它的意义（对外一个人一个口径）。

## 4. 隐私（硬规则，不可配）

- 只认 `record.conversationKey === 当前会话`，**不跨会话共享**（比记忆卡的「互通圈」更紧）；
- 群聊还要求 `record.senderId === 当前发言人`，所以群里不会把 A 的事搬到 B 面前；
- `sensitive`（时政/娱乐圈等）、`clarity === 'forgotten'`、`isSelf`（她自己说过的）一律不进人物卡；
- relations 里的 QQ 号/群号只用于**查**，正文里只出现名字。

## 5. 配置

```jsonc
"memoryCard": {
  "personCard": {
    "enabled": true,      // 总开关；关掉立刻退回改造前的提示词
    "maxChars": 320,      // 整段上限（夹 80~2000）
    "maxItems": 3,        // 「你记得 X 说过」最多几条（0~10）
    "itemChars": 44,      // 单条摘录最多几个字（12~120）
    "includeHints": true, // 带档位行为提示（「会松懈…」这类）
    "includeEvent": true  // 带最近一条关系事件
  }
}
```

写坏的值不会炸：`normalizePersonCardConfig()` 会把越界值夹回合法区间。

## 6. 失败会怎样（可见且可行动）

| 情况 | 表现 | 记录 |
| --- | --- | --- |
| `relations.json` 不存在 / JSON 坏 | 整段不出，提示词与改造前一致 | `[person-card] 读关系失败：…`（60 秒节流） |
| 记录里没有 senderId（群聊老数据） | 只出关系行，不出「他说过」 | 无（这是正常降级，不是错误） |
| 配置越界 | 夹回合法值，照常出卡 | 无 |

`lastWakePromptMeta` 里新增两项：`person`（本段字符数）、`personCard`（`{reason, chars, items, tier, points, name}`）——排查「为什么这轮没人卡」直接看这里。

## 7. 怎么验证

```powershell
npm run test:person-card          # 21 个用例：档位/衰减/隐私/预算/坏输入
npm run test:person-card-wiring   # 静态接线断言：只读、注入位置、失败留痕
npm run test:relations            # 27 个用例：档位/事件/日程上限/写锁/原子写/坏文件
npm run test:audit                # 全量；基线有 9 项既有失败，别当成自己弄的
```

真实数据只读探针（不写盘）：把运行时 `<char>/relations.json` 与 `memory/memory-card.json` 喂给 `buildPersonCard()`，看输出的 `stats.reason` 与 `chars`。

## 8. 已知边界

- **群聊「他记得的事」需要新数据**：`senderId` 是本次才加进记录白名单的，之前的群记录只有昵称，取不到 → 宁愿空着也不猜人。
- **写者已在仓库里**（P0-a.2 完成）：规则、锁、原子写都在 `src/relations.js`；仓库外只剩薄壳，模块加载不起来时 `relation_*` 会明确报错，不会退回旧逻辑。
- **只读**：人物卡自己不写 relations（wiring 测试有 `assert.doesNotMatch(bridge, /relationsSave\(/)` 守着）；能改档案的只有 `src/relations.js` 的 `updateRelations()`。
