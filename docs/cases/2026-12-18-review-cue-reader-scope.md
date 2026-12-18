# 会话整理提示：收尾提醒够不着读页函数，被 catch 咽成「跳过」（2026-12-18）

> 触发：验收看板第 11 张快照复核（12-18 11:50 窗）发现，看板 #12「会话整理提示」不是等样本，
> 而是被 bug 挡住：`[review-cue] 跳过：readReviewPagesForHooks is not defined` 从 12-17 08:31:56 起
> 每次收尾都报，收尾提醒（`st.reviewCueLine`）从没挂上。这是 12-11 `diary-cue`（PITFALLS #177）和
> 12-15 `cfg`（2ae1907）同一个坑的第三次复发。

## 现象

- `state/bridge.log` 每次 `closeConversationV2` 收尾都有一行
  `[review-cue] 跳过：readReviewPagesForHooks is not defined`（12-17 08:31:56 起，`bridge.log.1`
  里 15 条；12-18 早上 4 条收尾同样）；`[review]` 全 0，`review_write` 从未被触发过。
- 因为 `armReviewCueV2` 把整段包在 `try/catch` 里、catch 只打一行「跳过」，日志读起来和
  「最近写过 / 今天提过 / 太近」这些正常不提示的情况一模一样，所以 12-15 修完 cfg 之后没人再看出来。
- 看板 #12 此前记成「等样本（她没写）」；实际上是收尾提醒压根没生成 → 12-18 复核改判「被 bug 挡住」。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH NEXT |
| CoreEcho 版本 | 1.3.0（未发布批次） |
| 安装方式 | git（`C:\Users\Muxi\coreecho`，main 直推） |
| rev | `20261218-v39`（上一版 `20261218-v38`） |
| 复发前史 | PITFALLS #177（12-11 `diary-cue` 同款）；2ae1907（12-15 修了 `cfg is not defined`，只修 cfg） |

## 根因

- `armReviewCueV2(key, st, closedAt)` 是**模块作用域**函数（`src/bridge.js:596`），
  但它第 603 行调用的 `readReviewPagesForHooks()` 当时定义在 `main()` 里面（旧 `:12449`）。
  `main()` 从约 `:2508` 才开始，模块级函数能看见的只有模块级绑定，`main()` 内的函数声明够不着。
- 为什么报错后没被发现：`armReviewCueV2` 的 `catch (e)` 记成 `[review-cue] 跳过：${e.message}`；
  「跳过」既可能是「最近刚写过 / 今天提过」，也可能是 ReferenceError，肉眼扫日志容易放过。
- 为什么测试没抓到：`scripts/test-memory-cues.mjs` 的「接线」用例只用源码断言检查了
  `armBody` 里不能读 `cfg.review`、必须调 `readUnifiedReviewConfig()`，没断言
  `readReviewPagesForHooks` 在模块作用域可见、也没断言全文件只有一处定义。函数体在单测里没有真正执行。

## 完整逻辑（给用户看的那一遍）

- **链路**：`closeConversationV2`（`main()` 内）收尾 → `armReviewCueV2(key, st, closedAt)`
  → ①`readUnifiedReviewConfig()` 读 unified 的 review 段；②`readReviewPagesForHooks()` 读当前角色
  `memory/review-pages.json` 的原始页，算 `lastReviewAt`；③喂 `reviewAnchor.sessionCloseReviewCue`
  （判据住 core：最近写过、今日上限、冷却）；④要提示时写 `st.reviewCueLine` /
  `reviewCueAt` / `reviewCuesToday`；下一轮唤醒拼进提示词 → 她看到「还剩点什么就写两句」才会去
  `review_write`。
- **机制**：`readReviewPagesForHooks` 原先在 `main()` 里，`readJsonSafe(path.join(activeMemoryPaths().dir,
  'review-pages.json'), { pages: [] }, false)`；`readJsonSafe` 是模块级函数（`:871`），
  `activeMemoryPaths` 是模块级 import——挪到模块作用域不依赖 `main()` 里任何局部量。
- **取舍**：
  - 复用 `readReviewPagesForDigest`（模块级，PITFALLS #177 时已挪出来）？不行：那个按
    `USERPROFILE` 解析角色根，给测试/子进程的 `diary-cue` 用；`armReviewCueV2` 走
    `activeMemoryPaths().dir`（当前角色目录）。口径不同，所以新挪一份带注释的同名函数，
    不把两个读者合并。
  - 为什么留同名不改名：日志/看板/测试都按 `readReviewPagesForHooks` 这个名字对；改名会让
    「全文件只有一处」的断言失去历史对照。用 `[localpatch:review-cue-scope]` 注释标明位置要求。
- **爆炸半径**：`src/bridge.js` 一个读页函数从 `main()` 内移到模块作用域 + 删旧定义；
  行为只在 `armReviewCueV2` 收尾时触发——之前每次抛错被 catch 成「跳过」，修好后走真实判据
  （提示 / 不提示及其原因）。不改配置、不碰密钥、不花钱、不动记忆数据、不改 review 判据。
  重启后第一次收尾会按现有 `review-pages.json`（1 篇 active，12-10 10:06）重新判定；
  提示路径要不要给、给几次仍由 core 的 `sessionCloseReviewCue` 和 config 决定。
- **生效与重启**：改了 `src/bridge.js` → 桥接 12:05:20 控制台 `/api/restart` 重启，等宿主
  `autoStartBridge` 2 分钟轮询拉起新进程（约 1 分钟空窗），查 `state/bridge.lock`。DSH 宿主没重启；
  收尾钩子在桥接进程里跑，下一次收尾日志即可验证。

## 修法

- `src/bridge.js`：把 `readReviewPagesForHooks()` 原样挪到模块作用域（`readReviewPagesForDigest()`
  之后，约 `:541`），加 `[localpatch:review-cue-scope]` 注释说明「必须在模块作用域，main() 里同名版本够不着」；
  删掉 `main()` 里的旧定义（原 `:12449`），原位置留一行注释指向上方。全文件只剩一处定义，在
  `armReviewCueV2`（`:596`）之前、`main()`（`:2524` 起）之外。
- `scripts/test-memory-cues.mjs`：「接线：收尾那一刻 arm，且提示只摆一次」补三条源码断言：
  ① `armBody` 必须调 `readReviewPagesForHooks()`；② 全文件 `function readReviewPagesForHooks(` 只许 1 处；
  ③ 该定义必须在 `armReviewCueV2` 之前、且在 `main()` 之外。
- rev：`node scripts/bump-rev.mjs 20261218-v39`（122 文件 419 处 + CORE_REV + 指纹 40 文件）。
- 回滚：`git checkout -- src/bridge.js scripts/test-memory-cues.mjs` 后
  `node scripts/bump-rev.mjs 20261218-v38` 恢复 rev 与指纹（文档回滚随提交）。

## 验证

- 自动化：
  - `node --check src\bridge.js` 通过。
  - `node scripts/test-memory-cues.mjs` → 7/7 通过（+ 三条新断言）。
  - `node scripts/test-audit.mjs` → `Audit suite[core]: 215/215 scripts passed.`（exit 0）。
  - `node scripts/test-core-rev-sync.mjs` → 通过（rev `20261218-v39`，指纹一致）。
- 实机：12:05:20 控制台 `POST /api/restart` 退出旧进程 39312，12:07:07 宿主 `autoStartBridge`
  拉起新进程（`state/bridge.lock` = `58632`）；启动日志正常（SnowLuma 已连、13 个收藏表情已同步），
  12:07 后无 `not defined`/Error 行。**下一次真实收尾的 `[review-cue]` 行还没出现**（12:09 查
  `state/bridge.log` 最后一条仍是 08:53:55 的旧报错），所以「提醒真的挂上」待下一次收尾确认。
- 失败路径：`review-pages.json` 缺失/坏 → `readReviewPagesForHooks` 内 try/catch 返回 `[]`，
  `lastReviewAt=0`，不影响日志/收尾；`sessionCloseReviewCue` 若抛错仍被 `armReviewCueV2` 的 catch
  记成「跳过」——不过这次 catch 是最后一道网，函数作用域错误已有源码断言挡住。
- 没验证到的部分：
  - #12 真正的样本（她收到收尾提醒后动手写一篇新的整理稿）还要等下一次收尾与她的动作；
    本次只保证提醒链路能跑、不再抛 ReferenceError。
  - 修好后第一次收尾会提示还是不提示（`already-reviewed` / cooldown）取决于当前配置与时间，未预判。

## 遗留 / 后续

- 看板 #12 从「被 bug 挡住」改为「bug 已修，等一次收尾与一次真实 sample」。
- 看板第 11 张快照已记：【昨天】行滞后一天（12-18 读到 12-16）、正文残留 `[表情176]`、private 行
  冷却/无权限时长（toolbox）等未解项仍在，另记一单，不在本次范围。
- 这类「模块级函数调 `main()` 里定义」的坑已出现三次（#177 diary-cue、2ae1907 cfg、本次 review-cue），
  后续新加挂到收尾/唤醒钩子的模块级函数，先问一句「它读的东西在模块作用域吗」；测试里优先加
  「定义位置在 arm 之前且在 main 之外」这种源码断言，别只测常量文案。
