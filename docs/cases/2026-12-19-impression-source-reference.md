# 2026-12-19 会话印象：原文留在印象下面作参考，不进感时

## 现象

- v43 把「写了印象」落定成「丢弃这段原文」：`resolveMemoryChoiceV2({written:true})` 直接清空 `memoryChoiceRaw`，印象页里只留她写的叙述，打开也只看得到叙述。
- 用户 18:02 看完说明后纠正：「丢弃这段原文」不对；「我记得原来的是整理文+原文吧，原文留在整理稿下面给以后当做参考吧」。
- 复现：一段对话静默 10 分钟 → `memory-idle` 唤醒 → `review_write` 成功 → 桥接把原文清掉；`review-pages.json` 没有原文，`review_open` 也没有原文。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows，DSH NEXT（桌面宿主） |
| CoreEcho 版本 | package 1.3.0；rev `20261219-v44`（提交见 `git log`） |
| 安装方式 | 本机 git 仓库，main 直推 |
| 其它相关版本 | 桥接控制台 `127.0.0.1:3100`；rev v44 重启结果见「实机补记」 |

## 根因

- 代码位置（v43 改前的状态）：
  - `src/bridge.js` 的 `resolveMemoryChoiceV2`：`written:true` 时清空 `memoryChoiceRaw` / `reviewCueTranscript`，原文不再有任何去处；
  - `src/bridge/review-store.js` 的 `write()` / `open()`：只存/返回印象正文，没有原文来源字段；
  - `core/review-anchor.js` 的 `normalizeReviewPage` / `expandReviewAnchor`：只保留正文，打开结果只有正文；
  - `plugins/coreecho-plus/host/review.js`：工具说明只说写印象。
- 问题链条：v43 把「不进感时」和「不留存」混成同一件事。用户要的是**原文不进入普通记忆（不进 `memory-inbox.jsonl` / 感时层），但留在印象页下面给以后参考**。
- 为什么之前没发现：v43 的验收只断言了 `memoryChoiceRaw` 清空、inbox 为空；没有断言印象页 / `review_open` 能不能回看这段原文。

## 完整逻辑（给用户看的那一遍）

- **写 / 不写两条路不变**：
  - 静默 10 分钟到点 → 原文先留在 `memoryChoiceRaw`，挂整段对话提示并 `memory-idle` 叫醒她；不写 → 回合结束照旧把原文写进 `memory-inbox.jsonl` 并立即 `maintain` 进感时（原低权重、原衰减规则）。
  - 写（`review_write` 成功）→ 原文**仍然不进** `memory-inbox.jsonl` / 感时层，不生成普通记忆；区别是现在它会作为 `sourceText` 挂在刚写好的那篇印象页下面。
- **挂在哪**：桥接在 `review_write` 成功的 `tool/result` 里，先调用 `attachReviewSourceV2(key,{id,title,transcript})`，把这一段 `reviewCueTranscript` 挂到印象页；事后页面是「正文 + `【原文参考】` + 原文」。改写的印象（同一个 id 再写）不传原文时保留原 `sourceText`；再传一次则按整段追加、不重复。
- **打开时**：`review_open` 返回的 `text` 是正文在前、`【原文参考】` 和原文在后，一起分页、算 `totalChars`；另返回 `sourceChars`、`hasSource`。只说「打开」仍只打开这一篇，不会把原文塞进系统提示。
- **不进提示 / 不参与权重**：`sourceText` 只存在于 `review-pages.json` 的页面里，不参与锚点数量/内容预算，不进任何注入，也不做情绪/记忆权重计算；原文只在她主动打开那篇时可见。
- **失败面**：印象写成功但挂原文失败（目录/文件错误、多篇同名、找不到页）→ 只记 `[memory-hold] … 原文参考 … 失败` 日志；印象仍算写成、原文仍不进感时，不会反过来变成普通记忆。原文过长截到 20 万字；`review-pages.json` 单页只多一个 `sourceText` 字段。
- **旧页**：v44 之前写过的印象没有 `sourceText`，`hasSource:false`、`sourceChars:0`，打开时和以前一样只有正文；v43 已经过去的会话不回填。
- **爆炸半径**：`src/bridge.js` + `src/bridge/review-store.js` + `core/review-anchor.js` + `src/agent-toolbox.js` + `plugins/coreecho-plus/host/review.js`；`review-pages.json` 页面新增 `sourceText` 字段（只增），不动 `memory-inbox.jsonl`、`memory-card`、权重算法、配置和密钥。最坏情况是印象页多占一份原文（每页至多 20 万字），写失败只多一行日志。

## 修法

- `core/review-anchor.js`：`normalizeReviewPage` 保留 `sourceText`（trim 后最多 200000 字）；`expandReviewAnchor` 把正文与 `【原文参考】\n<sourceText>` 合并后统一切片，返回 `sourceChars`、`hasSource`；`sessionCloseReviewCue` 的提示改成「写进 review_write 就是你的会话印象，这段原文会留在印象下面作参考；不写，它会作为普通记忆慢慢淡下去」。
- `src/bridge/review-store.js`：`write()` 支持 `sourceText` 并保留/追加旧来源；新增 `attachSource()`（按 id 或标题找页，标题不唯一时 `ambiguous-title`，重复原文不重复挂）；`open()` 返回 `sourceChars`、`hasSource`。
- `src/bridge.js`：新增 `parseReviewWriteArgs` + `reviewWriteCallArgs`（在 `tool/call` 捕获 `review_write` 的 id/title，`tool/result` 优先用返回 JSON）；新增 `attachReviewSourceV2` 与 `completeReviewWriteV2`；`tool/result` 识别写印象成功时先挂原文、再 `resolveMemoryChoiceV2({written:true})`（必须在清空 `reviewCueTranscript` 之前）；`resolveMemoryChoiceV2` 日志改成「原文留在印象页下面作参考、不进感时」。
- 工具说明：`src/agent-toolbox.js`、`plugins/coreecho-plus/host/review.js` 说明写印象时原文留在页下、打开时一起返回；`scripts/audit-bridge-harness.mjs` 暴露 `completeReviewWriteV2` / `attachReviewSourceV2` / `parseReviewWriteArgs` 供 harness 测试。
- 回滚：`git revert` 本批提交后重启桥接；v43 代码会忽略 `sourceText`，但已有原文仍留在页面文件里（不会自动删）。

## 验证

- 自动化（18:12 起，已全部完成）：
  - `node --check` 9 个改动文件通过；
  - `test-review-anchor` **44/44**（新增「原文参考：保留在页下；打开时正文在前、原文在后，一起分页」；分页限制 20 字验证跨原文切片一致；旧页 `hasSource:false`）；
  - `test-review-store` 全过（写时附原文；改口不传保留、再传追加；`attachSource` 按 id / 按标题兜底；标题歧义、找不到、重复不重挂）；
  - `test-closure-wiring` 全过（`review_write` 成功 → 印象页 `sourceText` 等于整段 transcript、打开含 `【原文参考】`、inbox 仍为空且 `memoryChoiceRaw` 清空）；
  - `test-agent-toolbox` 全过；`test-memory-cues` 7/7；
  - `node scripts/bump-rev.mjs 20261219-v44` → 122 文件 419 处；`test-core-rev-sync` 通过（CORE_REV `20261219-v44`，指纹 40 文件）；
  - `node scripts/test-audit.mjs` → **215/215 scripts passed，exit 0**（后台任务 `pwsh-87df6b15fdd24798`，18:12 完成）。
- 失败路径/分支：
  - 写印象失败/未成功不挂原文、不落 `written:true`，回合结束仍按「没写」进 inbox；
  - 挂原文失败只记日志，印象写成后仍不进感时（不会把原文退回成普通记忆）；
  - 分岔期间新消息不混进上一段原文；旧页无 `sourceText` 正常打开。
- 手工/集成：见「实机补记」。

## 实机补记

- 18:13:11 控制台 `POST /api/restart` 发出重启；18:14:03 宿主拉起新桥接，`state/bridge.lock` = `68028`（旧 pid `68452`），启动日志正常 `桥接已启动`。
- 18:14 `GET /api/debug/prompt?key=private:2021116102&full=1`：`full.length=17302`，含 `【我写下的印象】` 与 `（想细看哪篇，说「打开」+标题，我按标题就能开）`，不含旧 `【我整理过的】`；debug 后 `reviewCueShownAt` 保持 `1797673393591`（已被真实唤醒消费过，不是此次 debug 消费）。
- 旧 cue（17:43:13）已被消费，当前没有 pending 的 `reviewCue`，所以新 cue 文案「这段原文会留在印象下面作参考」在实机提示词里还看不到（由 `test-closure-wiring` / `test-memory-cues` 断言）；v44 的 `attachReviewSourceV2` 也还没有真实 QQ 写印象样本。**待下一段真实静默：`memory-idle` → 她调用 `review_write` → 看 `review-pages.json` 的 `sourceText` 与 `review_open` 的 `【原文参考】`、`memory-inbox` 仍不增该段。**
- DSH 宿主未重启（仍为 10:18:38 启动的宿主），宿主侧工具描述可能仍显示旧「会话整理」；桥接侧已切换 v44 逻辑与提示。

## 遗留 / 后续

- v44 之后真实的「静默 10 分钟 → memory-idle → 写印象」QQ 样本还没出现：单测已覆盖挂原文与打开，真机要等下一段真实静默且她写一篇。
- DSH 宿主若未重启，宿主侧工具说明仍可能显示旧「会话整理」文案；桥接侧逻辑与提示词已切换。
- 旧 v43 已写过的印象没有原文参考（只对新写的 v44 之后页面生效）。
