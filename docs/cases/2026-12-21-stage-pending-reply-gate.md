# 2026-12-21 挂起清单的回话闸门：没问过主人，就不认「再看看」、也不替她回「8 条过几天再问你」

## 现象

- 12-20 晚私聊里土豆先聊 B 站功能，随口问了句「8条？」，她误以为在数她连发的消息，回「还真数了数，话赶话一句一句蹦出去的，没觉着有八条」。土豆随后引用她一句话：「8 条过几天再问你。都有啥」。她翻遍会话、`social-v2.json`、记忆都不认识这 8 条，只找得到自己那半句；12-21 下午还在被问「这是啥」，她答「到现在还是没想起来那 8 条是啥。光记着自己撂过话，内容没了」。
- 追下去发现：12-20 23:14:26 `state/bridge.log` 有 `[stage-pending] 表态落地：keep=0 letGo=0 postpone=8 limit=0 failed=0`——桥接把她聊天里一句「再看看」当成了对挂起清单的表态，替她顺延了 8 条，并往回复里拼了「8 条过几天再问你」。这句话既不在她的 DSH 会话里，也不在 `social-v2.json` 的 `recentMessages` 里（走的是 `sendToQQ` 直发），所以她「只记得自己撂过话，内容没了」。
- 同类的误触发还有：「都留着吧」「1 留着 2 放了吧」会被当成对清单的表态，**吞掉主人消息并替她执行 keep / let-go / postpone**，然后回一句「留住了 N 条」之类。3e 之后桥接已不再攒批问主人，`askedAt` 恒为 0，这种误触发从 12-15 起一直可能发生，直到 12-20 晚被「8 条」撞出来。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows，DSH NEXT（桌面宿主） |
| CoreEcho 版本 | rev `20261221-v46`（本次未 bump rev：只改 `src/bridge/` 与测试） |
| 安装方式 | 本机 git 仓库，main 直推 |

## 根因

- 代码位置：`src/bridge/stage-pending.js` 的 `handleReply(text)`（修前约 `:541` 起）。
- 问题链条：`handleReply` 只看 `state.items.length > 0` 就调 `classifyReply(text, state.items)`。`state.askedAt` 只在 `maybeAsk()` 真的向主人攒批发问时才写入（修前 `:520`），而 3e 之后触发侧已改成「清单只摆给她自己、桥接不再攒批问主人」，`askedAt` 一直是 0。于是主人私聊里任何一句命中关键词的话（「再看看」「都留着吧」「1 留着 2 放了吧」「以后再说」等）都被判成对清单的表态：消息被吃、`applyAction` 被替她调用、回复被拼上「N 条过几天再问你」；而被拼上的回执不走会话记录，她事后翻不到，就出现了「只记得那半句」。
- 顺带一个可读性缺陷：`maybeAsk()` 里 `if (!items.length) return ... liveItems.length ? 'deferred' : 'nothing-pending'`——当清单里还有条目、但全在顺延窗口内时 `liveItems` 为空，会误报 `nothing-pending`。
- 为什么之前没发现：`scripts/test-stage-pending.mjs` 的 `t()` helper 是同步调用 `fn()` 不 `await`，异步用例互相抢同一个 state 文件，有的用例（如首个「人工回话」用例）靠前一个用例留下的 `askedAt` 竞态通过、有的断言写成 `awaiting-answer` 掩盖了没有真问过；`askedAt=0` 这一真实生产状态从未被测过。

## 完整逻辑（给用户看的那一遍）

- **链路**：`stage-pending.js` 是桥接侧的挂起清单（短时记忆掉档提议）模块，`state/stage-pending.json` 存 `items / askedAt / asked`。`maybeAsk()` 只在满足触发条件时把清单攒批发给主人并写 `askedAt=now()`；`handleReply(text)` 在收到主人私聊消息时被 `src/bridge.js`（`isOwner && kind === 'private'` 分支，约 `:16490`）调用，负责判断「这句话是不是在回答清单」。
- **机制**：`askedAt` 是「桥接正在等主人回答」的唯一凭据。它不写，就说明没有任何一个问句在等答案；此时主人说什么都只是聊天。修法是在 `handleReply` 开头加唯一闸门：`const askedAt = Number(state.askedAt) || 0; if (!(askedAt > 0 && now() - askedAt < reAskAfterMs)) return { handled: false, reason: 'no-open-ask' };`（`reAskAfterMs` 默认 24h，与 `maybeAsk` 的「24 小时内不催」同一口径）。
- **爆炸半径**：只影响 `stage-pending` 的「主人回话被当表态」这一条路径；不碰 `promptBlock`（清单摆给她自己那路照旧）、不碰对应 `applyAction` 的真实调用、不碰记忆卡/权重/配置/密钥。行为变化：`askedAt` 不在窗口内时，主人私聊消息不再被吞、不再替她顺延/落档，正常进入她的回合；确实问过且 24h 内的回答行为不变。可即时回滚（回退两处改动）。
- **生效与重启**：桥接在启动时 ESM import `src/bridge/stage-pending.js?rev=20261221-v46`，改完要重启桥接进程才加载（DSH 宿主不用重启，桥接侧改动）。

## 修法

- `src/bridge/stage-pending.js`：
  - `handleReply` 开头加 `askedAt` 窗口闸门（`[localpatch:stage-reply-gate]` 注释说明来由），返回 `{ handled: false, reason: 'no-open-ask' }`。
  - `maybeAsk` 空列表原因按 `state.items.length` 判 `deferred` / `nothing-pending`（原来按 `liveItems.length`，全顺延时会误报）。
- `src/bridge.js`：`handleReply` 调用点上方补注释（3e 后平时恒为 false，聊天里的「再看看」不算表态）。
- `scripts/test-stage-pending.mjs`：
  - `t()` helper 改 async-aware（`const r = fn(); if (r && typeof r.then === 'function') await r;`），避免异步用例互抢 state 文件。
  - 原有「人工回话」用例补上先 `maybeAsk()` 问一次的前置；「答完清账」按实际语义断言 `nothing-pending`。
  - 新增：① 没问过主人（真实 3e 状态：`askedAt=0`、items 在）——「那些之后再看看」「宝宝再看看」「都留着吧」「1 留着 2 放了吧」全部 `handled:false`、`applyAction` 0 次、`sendToQQ` 0 次、items 原样；② 问过但超过 24h——同样不认；③ 25h 后 `maybeAsk` 重问、24h 窗口内不催、到点返回 `deferred`。
- 没做的取舍：自动回执（「N 条过几天再问你」）本身仍走 `sendToQQ` 不入她的会话/`recentMessages`；真实问询后她答「再看看」时仍会拼这句。本次只堵误触发，没改回执落账（不在用户「修」的范围；要改再单开）。

## 验证

- 定向：`node scripts/test-stage-pending.mjs` → **39 passed, 0 failed**。
- 全量：`node scripts/test-audit.mjs`（后台落 `state/_audit_check.log`）→ `AUDIT_EXIT=0`，`Audit suite[core]: 216/216 scripts passed.`。
- 失败路径：`askedAt` 为 0 / 超 24h → `handled:false`（不吞消息、不动清单）；`maybeAsk` 全顺延 → `deferred`；未问过就 `handleReply` 不会被 `applyAction`/`sendToQQ`。
- 实机：16:45:37 `POST /api/restart` 重启桥接（旧 pid 72552 退出），由宿主 `autoStartBridge` 拉起新 pid（见 `state/bridge.lock`）。新代码加载后 `[stage-pending]` 日志里误触发路径不再出现；「问过才认」的真实 QQ 样本待下一轮 `maybeAsk` 问句出现时复核。
- 没验证到的部分：没有在真实 QQ 里复现「主人说再看看」的回归（改的是只读+单测覆盖的逻辑路径）；自动回执不入她上下文的问题仍在（见上）。

## 遗留 / 后续

- 自动回执「N 条过几天再问你」不走 her 会话/`recentMessages` 的问题：下次被引用时她仍可能翻不到内容；是否让回执也落她上下文、或把顺延条目的内容带一句，待定。
- `stage-pending` 的 `askedAt` 只在 `maybeAsk` 路径写入，3e 之后自动问主人默认关闭；若将来恢复「攒批问主人」，闸门已按 `askedAt` 语义兼容。
