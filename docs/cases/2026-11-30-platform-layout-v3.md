# 平台排版 v3：「平台」板块并入「扩展」，详设入口只留渠道卡那一枚

> 用户基准（原话保留）：「1、在平台和扩展里都可以打开这个入口，其实功能上有重复了，平台并入扩展里面吧
> 2、core echo底层记忆是全局同步的，qq和b站的同步功能其实是重复的，可以不要」（m05130）；
> 定案问答（m05181）：砍同步的范围 = **「两条都砍，只留记忆卡」**、并板时机 = **「现在动刀」**。
> 本 case 只覆盖第 1 点（排版）。第 2 点是行为变更，另起一刀，见「遗留」。

## 现象

- v2（同日 18:1x 批次）把平台板块收成「纯连接状态」之后，用户立刻看到新的重复：
  - **平台板块**的渠道卡上有「打开 QQ 详设 →」（跳 `coreecho-qq` 整栏面板）；
  - **扩展板块**的扩展包卡（`QQ` / `B站` 两条）上也有「详细设置 →」，`openMonitorPanel` 打开的是**同一个面板**。
  - 同一件事两个落点、还在两个不同的一级板块里，用户记不住该点哪个 → 原话「在平台和扩展里都可以打开这个入口，其实功能上有重复了」。
- 复现（改前）：侧栏五枚 = 平台 / 心智 / 记忆 / 扩展 / 维护；点「平台」只看到连接卡，点「扩展」看到启动组 + 扩展包卡，
  两边的底部各有一枚跳同一个渠道详设的按钮。
- 影响面：纯 UI 组织问题，不丢数据、不涉及密钥、不花钱。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH 0.2.1-rc.2（GUI http://127.0.0.1:61242） |
| CoreEcho 版本 | 0.1.0（沙盒 worktree `C:\Users\Muxi\coreecho-dotjump`，分支 `platform-merge-sync-cut`，基点 `dev@dc6c7d0`） |
| 安装方式 | junction（`%USERPROFILE%\.dsh\plugins\{coreecho,coreecho-qq,coreecho-bili}`，本轮三指沙盒、测完还原指主检出） |
| 其它相关版本 | 三个 bundle 各自 `lib/client.js`；node 24.12.0；PS 5.1 |

## 根因

- 代码位置：`plugins/coreecho/client-src/index.js` 的 `NAV`（五条板块）、
  `client-src/tabs/ExtensionsTab.js:78-85`（扩展包卡的第三枚「详细设置 →」）、
  `client-src/tabs/ToolDependencies.js:285`（「去平台页 →」指路钮）。
- 问题链条：v2 与拆分（P2-2c / P3-B）把「渠道详设」搬进独立 bundle 之后，**「连接状态」与「详设入口」这两件事
  被拆到了两个板块**：连接卡在平台板块，详设入口在平台卡上（第一枚）也在扩展包卡上（第二枚）。
  板块划分是按「平台 vs 扩展包」这两种概念做的，而用户心智里它们都是「渠道」——
  按实现分类而不是按用户心智分类，正是 IA v5 评审时诊断出的同一个根因在新一层的表现。
- 为什么之前没发现：验收脚本断言的是**旧形状存在**（`ui-tabs.mjs` 钉「平台落地块」与「扩展落地块」两块各自成立、
  `ExtensionsTab` 那枚按钮的 `title` 被当成 settle 判据），所以两个入口并存这件事一直是「绿」的。
  门禁只保证不回退，不保证不重复。

## 完整逻辑（给用户看的那一遍）

- **链路**：改的全是客户端（三个 `lib/client.js` 产物）+ 验收脚本 + 契约钉。后端一个没动——
  `lib/index.js` 的 `overview` 载荷、`/bridge` 的 action 分支、`platforms.statusAll()`、`/extensions` 全部照旧。
  配置物理布局零改动：`unified.platforms.start.*` 与 `unified.platforms.hideConsoles` 还是原来那几个键。
- **机制**：
  - **板块寻址与配置路径是两套东西，绝不能一起改**。`NAV`/`TAB_REGISTRY` 的 id 走
    `client-src/index.js:372-375` 的 `groupOf()`：`NAV.find(g=>g.id===id) ?? NAV.find(g=>g.sections.includes(id)||g.subs.includes(id)) ?? (moved 回落)`。
    「平台」板块删掉之后 `"platforms"` **既不是板块 id 也不是页签 id** → 任何 `setTab("platforms")` /
    `goTab("platforms")` 都会让 `groupOf()` 返回 `null` → `renderTab()` 渲染**空白页**。
    而 `["platforms","start","qq"]` 这类是 unified `config.json` 的**键路径**，跟板块无关，一个字没动
    （`QQTab.js:497`、`BiliTab.js:707`、`ToolDependencies.js:230`、保存条的 `unified?.platforms?.start?.qq === false` 全保留）。
    这条陷阱写进了 `index.js` 的注释，并被三份契约脚本各钉了一条反向钉。
  - **详设入口为什么只留渠道卡那一枚，而不是反过来留扩展包卡那枚**：渠道卡是注册表驱动的
    （`overview?.platforms`，含 `planned` 的贴吧预留位），它表达的是「这个渠道接得上吗」；
    扩展包卡表达的是「这个能力包开没开」。详设属于前者——停用扩展时扩展包卡还在但面板打不开，
    指路会指向一个不存在的东西。所以砍的是扩展包卡那枚，换成一句指路 hint（启用/停用/无内置页三种说法分开写）。
  - **胶囊跳转的落点跟着换**：头部三枚状态胶囊（QQ / B站 / 生物钟）与两个渠道壳的「QQ 桥接 / 生物钟」胶囊
    原本跳 `"platforms"`，现在全跳 `"extensions"`。`goChannelDot` 的回落链不变：`openMonitorPanel` 成功就跳渠道面板，
    失败（bundle 被停用）就 `setTab(entryId)` 落 `renderMoved` 回落卡，那张卡上的按钮也同步改成「去扩展板块看渠道卡」。
  - **`ui-settings-editable` 的 SUBS 从四条收成两条**（这是本轮唯一「减少覆盖面」的地方，必须写明）：
    `qq` / `bili` 的组件早已在 `coreecho-qq` / `coreecho-bili` 里，本壳只剩 moved 回落卡，
    二级胶囊里没有这两枚 → 留着它们只会让 `navigateTo` 空点一下、然后把「扩展」落地页的控件计到 qq/bili 名下，
    是**假覆盖**（违「不许假绿」）。渠道面板自己的可改性只由 `ui-qq-panel` / `ui-bili-panel` 的内容断言覆盖，
    「整页可改扫描」在渠道面板侧是已知缺口，见「没验证到」。
- **爆炸半径**：1 个进程（DSH 宿主）× 3 个读者（三个面板产物）× 报错=1 → 低分。
  碰不到用户数据与密钥；不花钱（生物钟开关的**显示**换了落点，启停后端没动）。
- **取舍**：
  - 方案 A（只砍扩展包卡那枚按钮，保留两个板块）：重复解决了，但用户明确说的是「平台并入扩展里面吧」，
    而且五板块里有一个只装连接卡、粒度失衡 → 否。
  - 方案 B（本轮采纳）：板块从五条收成四条，`extensions.sections = ["overview","tool-deps","extensions"]`
    → 扩展板块从上到下 = 渠道连接卡 → 一键启动组 + SnowLuma 安装 → 功能扩展包管理。
    `DEFAULT_TAB` 从 `"platforms"` 改成 `"extensions"`（进去第一眼就是连接状态）。
  - 方案 C（把扩展包管理也搬进渠道详设）：更彻底但要动后端注册表面 → 否。
- **生效与重启**：三个 bundle 的 `lib/client.js` 由宿主在插件加载时读一次 → junction 换向不会让运行中的宿主重读
  （PITFALLS #129），必须 `plugin_manager set_bundle` 停用再启用。后端零改动，桥接不需要重启。

## 修法

- 改了什么（关键片段）：
  1. `client-src/index.js`：`NAV` 删 `platforms` 那条、`extensions.sections` 改成三条；
     `DEFAULT_TAB = "extensions"`；`PAGE_META` 删 `platforms` 项、`extensions.sub` 改写、
     `memory.sub` 从「记忆卡、双向脱敏、向量召回与容量」改成「记忆卡、向量召回与容量」（第 2 点要砍同步，先把标题里的承诺撤了）；
     `NAV_ICONS` 删 `platforms` 那枚（板块 id 没了它就是死代码）；`renderMoved` 的 hint 与按钮、
     头部「生物钟」胶囊的 `onClick`/`title` 全换 `"extensions"`。
  2. `tabs/ExtensionsTab.js`：砍扩展包卡的第三枚「详细设置 →」，换成三态指路 hint；
     import 摘掉 `openMonitorPanel`（只留 `CHANNEL_PANEL`）、`useSettings` 摘掉 `goTab`（都成死引用）；
     infobox 第二句改归属说明。
  3. `tabs/ToolDependencies.js`：砍「去平台页 →」按钮与其 `qbw-actions` 容器，kv 值改「在本板块上方的渠道卡（每渠道一张）」；
     **启动组的小字从「单个渠道的启停在「平台」板块那张卡上」改成「在上方那张渠道卡上」**——
     这处是 `ui-shot` 真机抓出来的残留文案，不是推测（见「验证」）。
  4. `tabs/OverviewTab.js`：infobox 首句改「**这一节**只看渠道接得上接不上」、补「这是全仓唯一的详设入口」；
     「全局层」卡的「聚合启停」值从「在「扩展」板块」改成「往下「一键启动 CoreEcho」那一组（本板块第二节）」；
     `platformRow` 末尾无详设的 hint 改「见本板块下方「功能扩展」」。
  5. `plugins/coreecho-ui/kit/{shared-cards.js,ui.js}`：`PlatformStartCard` 的指路文案按平台分叉并说清是
     **CoreEcho 的「扩展」板块**（这张卡活在渠道面板里，说「下方」是错的）；`StatusDot` 文档注释同步。
     kit 被三份 esbuild 各打一份 → 三个 bundle 全重建。
  6. 两个渠道壳（`coreecho-qq/client-src/index.js:214-216`、`coreecho-bili/client-src/index.js:221-223`）的
     胶囊 `onClick: () => goTab("extensions")` + 新 `title`，并留注释警告 `"platforms"` 会渲染空白；
     三处「平台接入」残留文案（qq:258、bili:213、bili:264）改成「扩展」板块措辞。
  7. 钉子与验收脚本重锚（改门禁是因为被钉的形状真的换了，不是为了让门禁闭嘴）：
     - `plugins/coreecho/scripts/test-client-contract.mjs`：「去平台页 →」正向钉**翻成反向钉**，
       新增 `!=> setTab("platforms")` / `!=> goTab("platforms")` 两条，生物钟钉改成 `setTab("extensions")` + 新 `title` 原文；
     - `coreecho-qq` / `coreecho-bili` 两份契约脚本同款（各加一条 `goTab("platforms")` 的反向钉）；
     - `ui-tabs.mjs`：boards 清单五条改四条；原「平台落地块」与「扩展落地块」**合并成一整块 `extAssert`**
       （22 条 check，判据一字未改地搬，只换板块与措辞），另加四条 v3 反向钉（第二枚详设钮已砍 /
       扩展包卡改说指路 / 侧栏不再有「平台」/ 板块总数 = 4 / 「去平台页 →」已砍）；
     - 16 处 `boards?.length >= 5` → `>= 4`，六份脚本的 `clickNav('平台')`/`clickBoard('平台')` → `'扩展'`，
       胶囊落地判据 `startsWith('平台')` → `startsWith('扩展')`（`ui-p0` / `ui-p21-draft` / `ui-p22b-nav` /
       `ui-qq-panel` / `ui-bili-panel`）；
     - `ui-p22b-nav.mjs` 的 A 分支观察对象**换了第三次**（P3-B 一次、v2 一次、v3 一次）：v2 的「去平台页 →」被砍，
       改用渠道卡下方「本体引擎」那组的「去记忆页启停」（当场翻到另一个板块，能证 liveSetter）；
       不用「打开 QQ 详设 →」当见证，因为它会 `openMonitorPanel` 跳离壳，B 段就没法在壳里做；
     - `ui-settings-editable.mjs`：BOARDS 删 platforms、SUBS 收成两条（理由见「机制」）、
       `flatChar` 老布局兜底删「平台」；`ui-shot.mjs` 的 boards 清单改四条。
  8. 孤儿截图 `git rm`：`plugins/coreecho/docs/ui-platforms.png` 与 `ui-overview-start.png` 的落点已不存在，
     再留一张就是骗人的证据（PITFALLS #135 同族）。
- 回滚方式：`git revert` 合并提交即可；后端与配置零改动，不需要回滚数据。

## 验证

- 自动化（沙盒 `C:\Users\Muxi\coreecho-dotjump`，junction 三指沙盒，宿主跑的就是这一刀）：
  - 静态门禁全 EXIT=0：三包 build → `test-client-render`（11 组件 9 页面模块）→
    coreecho / coreecho-qq / coreecho-bili 三份 `test-client-contract` → `test-ui-contrast`「✅」→
    `test-launch-components`「✅」→ `test-plugin-contract`（40 passed）→ `test-eol-policy`（8 passed）→
    `test-host-smoke`「SMOKE OK」→ `test-plugin-compat`「✅」。
  - **真机八份全绿**（headless Edge 1440×1000，DSH 127.0.0.1:61242）：`ui-tabs` **50/50**、
    `ui-qq-panel` **31/31**、`ui-bili-panel` **26/26**、`ui-p0` **13/13**、`ui-p21-draft` **13/13**、
    `ui-p22b-nav` **15/15**、`ui-settings-editable` **351 个非只读控件全可改**（UNVERIFIED=[] FAILURES=[]）、
    `ui-shot` EXIT=0。console 错误全空。
  - 全量 `npm run test:audit`：**161/181**，20 条 FAILED 与 dev 基线（`audit-base-20261130.txt`）逐名比对
    （`_backups/_cmp_audit.cjs`）→ `onlyBase=[]`、`onlySand=[]` → **新增回归 0**。
  - 并入后主检出复验：三包重建 + 十道门禁 EXIT=0 + `ui-tabs` 复跑 **50/50**。
- **真机抓到的一处残留（不是靠推测）**：并入前主检出第一轮 `ui-tabs` 47/50，红三条；复跑第二轮只剩
  「扩展：扩展包卡改说「详设在上方渠道卡」」一条 → 按 PITFALLS #130 的判读规则（同项轮轮红 = 结构性，
  不重合 = 抖动），维护两条是冷启动抖动，那条胶囊/指路的是真红。`ui-shot` 的板块 dump 直接给出了证据：
  启动组的小字仍是「单个渠道的启停在「平台」板块那张卡上」——**指向一个已经不存在的板块**。
  修文案（`ToolDependencies.js:215`）后重建 + 重载 + 复跑 → 50/50。
- **验收脚本自己的两个坑**（都是探针的错，不是被测代码的）：
  - settle 判据「`.qbw-group` 里含『功能扩展』的那组 innerText 同时含 QQ 与 B站」永假：
    `ExtensionsTab.js:60-61` 的「功能扩展」group **只有标题一行**，扩展包卡是它的**兄弟节点**不是子节点；
    而 `.qbw-body` 里的 QQ/B站 h4 是渠道卡、一直在渲染，也不能当异步标志。真正只属于扩展包卡的标记
    = 每张卡底部的「配置 JSON（高级）」。
  - 修完它之后 `extAssert` 整块回来 `undefined`：新写的 `extText += (n.innerText||'') + '\n'` 在
    `evaluate()` 的模板串里**单反斜杠** → `\n` 在送进页面前塌成真实换行 → IIFE SyntaxError。
    这就是 PITFALLS **#142** 的同族复发，改成 `'\\n'` 后 50/50。**教训：#142 不是「写过一次就知道」，
    每次往 evaluate 里塞正则或转义都要重新过一遍。**
- 失败路径：渠道 bundle 被停用 → 胶囊与跳转钮落 `renderMoved` 回落卡（拆分 P2-2c 的机制，本轮复用没新写），
  回落卡上的按钮现在是「去扩展板块看渠道卡」；扩展包卡停用时指路 hint 改说「上方的渠道卡也没有详设入口，
  重新启用后即可进入」，不指向不存在的东西。QQ 启动开关关掉时渠道卡三钮置灰 + `title` 指路（后端 409 兜底，v2 的机制未变）。
- 手工/集成验证（截图）：`plugins/coreecho/docs/ui-extensions.png` = 扩展板块一节到底——
  三张渠道卡（QQ 桥接运行中 · 端口 3100 · 启动开关 开 + 启动·重启·停止 三钮；B站 通道就绪 · 生物钟；贴吧 预留）
  → 「一键启动 CoreEcho」勾选组（只有 QQ/B站 两勾 + 加载 QQ 账号 + 隐藏黑框 + 启动成功弹窗）
  → SnowLuma 安装卡 → 「功能扩展」四张包卡（只有 停用/重载 两钮，详设改成一句话指路）。
  侧栏四枚 = 心智 / 记忆 / 扩展 / 维护。`ui-dots.png` = 点「生物钟」胶囊后落在扩展板块且 B站 卡与全局层卡在页上。
- 没验证到的部分（老实写）：
  - **渠道面板（coreecho-qq / coreecho-bili）没有「整页可改扫描」**：`ui-settings-editable` 的 SUBS 收成两条之后，
    这两个面板里除 `ui-qq-panel` / `ui-bili-panel` 内容断言点名的控件之外，其余控件的可改性**没有覆盖**。
    这是本轮有意接受的缺口（宁可少覆盖也不要假覆盖），补法 = 给渠道面板各写一份可改扫描。
  - 真机全程只查文案与控件可改性，**没有真点过「一键启动」/「一键停止」**（脚本刻意避免把桥接搞乱）；
    `hideConsoles` 的端到端仍未验（v2 批次同一条遗留，没变好也没变坏）。
  - 窄屏 720 竖排降级没在 v3 形态下单独复跑（沿用 IA v5 与拆分那两次的结论）；浅色 / 深色主题未重测。
  - `docs/FOLDER_MAP.md:28` 与 `plugins/coreecho/README.md` 里描述板块的句子仍是旧的（README :58 那节甚至还是
    拆分前的「Core/记忆/扩展/诊断」四板块表）——本轮只更新了 v3 直接推翻的部分，逐条扫留到下次。

## 遗留 / 后续

- **第 2 点（砍掉 QQ⇄B站 双向同步）没动**，已在 m05181 定案「两条都砍，只留记忆卡」，但它是行为变更不是排版：
  - 前提已查清：记忆卡是**全局单库**（`core/memory-card.js:4213-4222` 的 `sectionize` 按 `record.platform`/`scope`
    分桶，两边读同一份 records），两条同步链是**第二通道**。但 `scope=bili` 的记录**就是** `src/bili-memory.js` 喂的
    （`core/memory-card.js:3696 ingestBiliEntries` ← `:4945` 调用点）→ **绝不能删 `bili-memory.js` 本体**，
    否则记忆卡的 B站 记忆失去唯一来源（它还喂 `bridge.js:18686` 的分享调度器与 tools 里十几个命令）。
  - 要砍的是：`lib/memory.js:272-297 syncQqToBili()` 链 + 宿主 30 分钟定时器（`lib/index.js:1021-1027`，
    就是 `~\.dsh\coreecho\backups\qq-for-bili-*.md` 每半小时一份在花的 token）+ `lib/scheduler.js:164-170`
    + `bridge.js` 三处【B站记忆】注入（:13087 / :14477 / :15851）+ `biliToQqStatus` 的 UI 状态面
    + `lib/extensions.js:41` 的写清单与 `test-plugin-contract.mjs:89`、`test-core-service-wiring.mjs:70/:104` 的钉。
  - 界面落点：`MemoryTab.js:150-153` 与 :252-312 整段「记忆同步通道」；`cards/memory-cards.js:270-271` 的
    `includeQqInBili` 是记忆卡自己的开关，**要留**。
- 需要补的测试：渠道面板的整页可改扫描（见上）；`ui-tabs` 现在断言「详设入口只有一枚」，
  但没有断言「贴吧这类 `planned` 平台不产生详设钮」——接第三个渠道时要一起看。
- 已知不修：`embedding-pack` 的 runtime 启停不写 `memory.mode`（v2 已记），真正的「一步到位」要等 P5。
