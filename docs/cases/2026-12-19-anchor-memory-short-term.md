# 2026-12-19 记忆锚点进短时记忆，正文和原文仍留在锚点页

## 现象

- 用户 m05137 定下三层名字：`感时(staging)` → **短时记忆**；10 分钟静默缓冲层 → **感时记忆**；原来的「会话印象」→ **记忆锚点**。
- 用户 m05147 确认：「1、记忆锚点 可以。2、锚点进短时记忆 不错，但是原文还有正文按照原来的设计存储在另一个地方」。
- v44 的锚点是 `review-pages.json` 外挂的一套独立冷热页面：只有标题行由 `composeAnchorLines` 单独注入【我写下的印象】，不参与记忆卡的权重/衰减/阶段；正文在页里，`sourceText` 原文在页下作参考。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows，DSH NEXT（桌面宿主） |
| CoreEcho 版本 | package 1.3.0；rev `20261219-v45` |
| 安装方式 | 本机 git 仓库，main 直推 |
| 其它相关版本 | 桥接控制台 `127.0.0.1:3100`；本批代码提交 `2b22dea` |

## 根因

- 锚点只有 `review-pages.json` 页面，没有进入 `memory-card.json` 的 `records`；`core/review-anchor.js` 的 `composeAnchorLines` 固定给页面留一格、按页面自己的 `reviewAnchorScore` 冷热排序，和记忆卡的 `weight / stage / forgetting` 是两套账。
- 只改显示名不够：标题虽然换成了「记忆锚点」，但它仍然「永远是那一格」、不随普通记忆变淡，也不算短时记忆里的一条。
- 用户要的是：**锚点作为普通记录进短时记忆（staging），跟普通记忆一样参与权重、衰减、阶段；正文（body）和原文参考（sourceText）仍按原设计留在 `review-pages.json`，不复制进卡**。打开还是 `review_open` 按标题/id 回页里取。

## 完整逻辑（给用户看的那一遍）

- **写锚点**：`review_write` 成功照旧把正文写进 `review-pages.json`；桥接再把本段原文作为 `sourceText` 挂到同一页下面（v44 逻辑不变）。随后 `completeReviewWriteV2` 立即调一次插件 `maintain`，刚写完的锚点不用等 60 秒定时器。原文仍**不进** `memory-inbox`/感时记忆、不进普通记忆权重。
- **进短时记忆**：记忆卡维护时，`syncReviewAnchorRecords(card, reviewPages)` 把每一页同步成一条普通记录：`source:'review-anchor'`、`kind:'review-anchor'`、`sourceId=page.id`、`title/text=页标题`（只带标题）、`createdAt/lastSeenAt=page.at`、初始 `stage:'staging'`，`pinned:false`、`anchor:false`（`anchor:true` 在记忆卡里是「永不淘汰」的置顶语义，不是这个来源，绝不能用）。记录走正常的 `refreshForgetting` / `refreshMemoryStages` / 归档，权重和寿命与同批普通记忆一致；同页再次维护只更新标题，不重置已有 stage/weight。源页删了，记录不跟着删，按普通记忆继续过日子。
- **提示里长什么样**：记忆卡渲染多一个 `## 记忆锚点（我写下来的）` 分节，先给用法提示 `（想细看哪篇，说「打开」+标题，我按标题就能开）`，下面每条是 `- 日期【记忆锚点】标题`；只带标题，不复制正文/原文。QQ 提示词由记忆卡给这个分节，`notes.js` 在 QQ 场景不再重复列锚点；DSH 场景没有另注记忆卡 prompt 时仍由 `notes.js` 从记忆卡记录/未同步的新页兜底带上标题。排重：`memoryHooks` 跳过 `review-anchor` 记录，避免【这几件还记得】再列一遍。
- **长短与掉层**：锚点记录是普通 staging 记录，按原权重规则衰减、掉层、归档；权重低到记忆卡可见线以下时自然不出现（页面还在，`review_open` 仍能打开）。不再另算「页面冷热」那套退后/复活；`pendingAnchors` 旧钩子返回 `null`，掉层提示统一由记忆卡 stage 事件负责。
- **可见性**：锚点是她自己写下的全局自述，不是某段私聊；QQ 群聊和私聊都要看得到，所以记录 `private:false / isPrivate:false`，`visibleFor` 对 `review-anchor` 记录直接放行。
- **失败面**：`review-pages.json` 读不到/JSON 坏 → 插件维护返回空 pages 并记 `reviewAnchorReadError`，不阻断记忆卡其他维护；锚点页还没被同步时 DSH 的 `composeAnchorLines` 按标题兜底（已有记录的 id 不再兜底，避免沉下去又被捞回来）；`review_write` 写完但立即 maintain 失败 → 只记 `[memory-hold] … 锚点同步失败，等下一轮维护`，下一轮 60 秒定时器补上，锚点页已落盘不丢。
- **爆炸半径**：`core/memory-card.js`（同步函数 + 记录渲染 + 分节 + `visibleFor` + `maintainMemoryCard` 入参）、`core/review-anchor.js`（抬头/提示/按记录取锚点）、`plugins/coreecho/lib/memory-card.js`（把锚点页传入维护）、`plugins/coreecho-plus/host/notes.js`（QQ 不重复列、DSH 兜底）、`plugins/coreecho-plus/host/review.js`、`src/agent-toolbox.js`、`src/bridge.js` 文案与立即 maintain、`src/bridge/review-store.js` 文案。只增 `review-anchor` 记录类型；不动 `review-pages.json` 既有正文字段与 `sourceText`，不动权重算法/配置/密钥；旧锚点页在下次维护时自动补成记录。

## 修法

- `core/memory-card.js`：新增 `syncReviewAnchorRecords(card, pages, config, now)`；`maintainMemoryCard({ reviewPages = [] })` 在衰减/阶段结算前调用；`recordLine` 对 `source:'review-anchor'` 输出 `- 日期【记忆锚点】标题`；`sectionize` 新增 `memoryAnchors`；`renderMemoryCard` 新增 `## 记忆锚点（我写下来的）`（QQ 限 6 条、B站 4 条、full 全量）；`visibleFor` 放行。
- `core/review-anchor.js`：`PAGES_HEAD='【记忆锚点】'`；`composeAnchorLines` 优先取记忆卡里的 `review-anchor` 记录，按 `HOOK_DEFAULTS` 的权重/阶段过滤（`forgetState==='forgotten'` 跳过），页面只对「还没同步成记录」的页兜底；`memoryHooks` 跳过锚点记录；`sessionCloseReviewCue` 文案改「写进 review_write 就是你的记忆锚点，正文另存、原文留在页下作参考；标题作为普通记忆进短时记忆；不写，原文作为普通记忆慢慢淡下去」。
- `plugins/coreecho/lib/memory-card.js`：新增 `readReviewPages()`（`review.enabled!==true` 时返回空，读失败返回 error 不抛），`runMemoryCardMaintenance` 把它传给 `runtime.tick({ reviewPages })`，结果带回 `reviewAnchorReadError`。
- `src/bridge.js`：`review_write` 成功（拿到 id/title）后先挂 `sourceText`，再异步 `callPluginMemoryAction('maintain')` 立即同步；失败/异常只记日志。工具文案与日志统一「记忆锚点/短时记忆/感时记忆」。
- 文案改名：`plugins/coreecho-plus/host/review.js`、`src/agent-toolbox.js`、`src/bridge/review-store.js`、`memory-find.js` 等可见文案；内部 `review*` 标识符不变。
- 测试：新增 `scripts/test-review-anchor-memory.mjs`（同步/只带标题/初始 staging/不重置已有状态/`anchor` 不为 true/删页不删记录/权重过滤/页面兜底去重/渲染分节/QQ 可见性/开关关闭/读页错误/recordLine 等）；`test-memory-cues`、`test-notes`、`test-notes-qq`、`test-review-anchor`、`test-anchor-retire`、`golden-wake` 夹具跟进新抬头与分节。

## 验证

- 自动化（20:15–20:18）：
  - `node --test scripts/test-notes.mjs scripts/test-notes-qq.mjs scripts/test-memory-cues.mjs scripts/test-review-anchor-memory.mjs scripts/test-review-anchor.mjs scripts/test-anchor-retire.mjs` → **77 pass**；
  - `node scripts/golden-wake.mjs` → **6 场景逐字一致**（重录后两次自检一致；diff 仅旧【我写下的印象】组换成记忆卡里的【记忆锚点】分节与标题行）；
  - `node scripts/test-audit.mjs` → **216/216 scripts passed，exit 0**（新增脚本已登记）；
  - `npm run test:regressions` → **16 项 PASS 全过**；
  - `node scripts/bump-rev.mjs 20261219-v45` → 122 文件 419 处；`node scripts/test-core-rev-sync.mjs` 通过（`CORE_REV=20261219-v45`，指纹 40 文件）；
  - 代码提交 `2b22dea`（134 文件，+853/−529）。
  - QQ 未同步页兜底补丁（20:27–20:32）：`plugins/coreecho-plus/host/notes.js` 把 QQ 场景改为只隐藏已同步 id 的页、未同步新页仍用标题兜底；`test-notes` / `test-notes-qq` / `test-memory-cues` 夹具补 `review-anchor` 记录，`golden-wake` 重录 6 场景。复跑定向 **77 pass**、`golden-wake` **6 场景一致**、`test-audit` **216/216**、`test:regressions` **16 PASS**；提交 `f43c736` 并推送。
- 失败路径：锚点页损坏/读失败不阻断卡维护（记 `reviewAnchorReadError`）；立即 maintain 失败下一轮补；`review.enabled` 关闭后旧页不再同步回来（已在卡里的锚点按普通记忆继续走）；页面未同步时 QQ/DSH 由页兜底但已有记录的 id 不会被兜底重捞；锚点记录永不设 `anchor:true`。
- 手工/集成：见「实机补记」。

## 实机补记

- **20:24 重启（代码 `2b22dea`，pid `74608`）**：桥接启动正常；`review-pages.json` 已有 12 页，但 `memory-card.json` 687 条记录里 `review-anchor` 为 0，`plugin.log` 停在 12:23 后无新行——DSH 宿主未重启，插件仍跑旧 `memory-card.js`，60 秒维护不跑新同步逻辑。此时 QQ 提示词没有锚点（旧 notes 的 QQ 分支直接丢页）。
- **20:30–20:32 QQ 兜底补丁后（提交 `f43c736`）**：`notes.js` 在 QQ 场景改为按 `anchorIds` 查已同步记录，未同步页仍由 `composeAnchorLines` 给标题兜底；已同步页由记忆卡负责、notes 不重复。重启桥接，`state/bridge.lock` = **`41016`**（20:33 前后启动）。`GET /api/debug/prompt?key=private:2021116102&full=1`：`length=17166`，含 `【记忆锚点】`、`（想细看哪篇，说「打开」+标题，我按标题就能开）`、`· 2026-12-19 20:03 有人冒充土豆来套话（记忆锚点）`；不含旧 `【我写下的印象】`。说明旧页在插件未重载窗口也不再从 QQ 提示里消失。
- **仍卡在宿主**：DSH 宿主没重启，旧 `memory-card.js` 不会把 12 页补成 `review-anchor` 记录；因此 `## 记忆锚点（我写下来的）` 记忆卡分节、`reviewAnchors.added`、已有记录后 QQ 不再重复，都要等宿主重载 / 下个 DSH 会话再核对。宿主一旦运行新版，60 秒维护会自动补记录，无须手动迁移。

## 遗留 / 后续

- 宿主重载后核对：`review-pages.json` 12 页被补成 `memory-card.json` 的 `review-anchor` 记录（`reviewAnchors.added`）；QQ 提示词出现 `## 记忆锚点（我写下来的）` 且【记忆锚点】不再由 notes 重复给。
- 真实写锚点后的即时维护、权重衰减/掉层后锚点标题从提示里消失但页面仍可 `review_open`，待下一段真实 QQ 静默样本核对。
- DSH 宿主未重启时，宿主侧工具说明仍是旧文案；桥接侧已切换。
