# 全量记忆卡月归档读不到：宿主侧 paths 少两个键，静默失效两个月

## 现象

- 用户看到什么（原话尽量保留）：
  - 直接触发点是插件侧集成测试长期红：`plugins/coreecho/scripts/test-memory-card-api.mjs:56`
    `AssertionError [ERR_ASSERTION]: 缺少全量卡 JSONL`。
  - 顺着往下查才发现不是测试过期那么简单——**全量卡的三个下游全部静默失效**：
    1. `memory-card-full-stats.json` 的 `bytes` 停在 3413261（只有 11-22 之前那个旧单文件的大小），
       11-22 之后新增的 3.8MB 归档**完全没被统计**；
    2. `memory-card-full.md`（给人看的全量存档）只渲染 11-22 之前的记录，之后的归档一条没有；
    3. `memory-injection-log.jsonl`（注入可观测日志）最后一条停在 **2026-11-22T11:04:03.543Z**，
       之后一行没写。
- 复现步骤：
  1. 用临时 DSH_HOME + 临时 QQBOT_ROOT 起一次 `runMemoryCardMaintenance({forceDecay:false})`；
  2. 看内存目录：`memory-card-full-2026-11.jsonl` **写在目录根**，`memory-card-full/` 子目录不存在；
  3. `fullStats.bytes === 0`（新库）或等于旧单文件大小（真实库）；`memory-card-full.md` 是空态文案
     「> 还没有归档任何记忆。」。
- 影响面：不影响聊天、不丢已归档数据（月文件本身写成功了），但**全量存档的可见性全部失真**——
  用户以为全量卡只到 11-22，实际一直在写；注入审计链断掉两个月。可恢复（修好后自动补上）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH 桌面版 0.2.2-rc.5 |
| CoreEcho 版本 | 待发布（HEAD `5e47e3b` 之后） |
| 安装方式 | git 仓库 `C:\Users\Muxi\coreecho` + `~/.dsh/coreecho` junction |
| 其它相关版本 | Node v24.12.0 |

## 根因

- 代码位置（文件:行）：
  - `core/memory-card.js:839 resolveMemoryCardPaths(memoryDir)` —— 内核侧权威路径表，
    含 `fullDir: <dir>/memory-card-full` 与 `injectionLog: <dir>/memory-injection-log.jsonl`。
  - `src/character-persona.js:182 activeMemoryPaths()` —— 宿主侧路径表，**这两个键都没有**
    （`legacyMemoryPaths()` 同款缺失）。
  - `core/memory-card.js:2022 listFullFiles(paths)` —— 只有 `if (paths.fullDir)` 时才去 readdir 月文件。
  - `core/memory-card.js:2037 monthlyFullFile(paths, now)` —— `paths.fullDir ?? path.dirname(paths.fullJsonl)` 回落。
  - `core/memory-card.js:4759 appendInjectionLog(paths, …)` —— 直接 `fs.appendFileSync(paths.injectionLog, …)`，整段 try/catch 吞异常。
- 问题链条：
  1. 2026-11-22 的「存储加固」提交给内核加了**月分档**（`fullDir`）和**注入日志**（`injectionLog`）两个键，
     但只改了内核 `resolveMemoryCardPaths`，宿主侧 `activeMemoryPaths()` 没跟着加；
  2. 插件宿主做维护时用的路径来自 `plugins/coreecho/lib/memory-card.js` 的 `pathsNow()` → `activeMemoryPaths()`，
     所以 `paths.fullDir === undefined`；
  3. 写侧：`monthlyFullFile` 回落到 `dirname(fullJsonl)` = 内存目录根 → 月文件写成功（所以数据没丢）；
  4. 读侧：`listFullFiles` 因 `fullDir` 为空**永远列不到月文件** → `stats.bytes` 只算旧单文件、
     `readAllFullRecords` 看不到新归档 → `memory-card-full.md` 只渲染旧快照；
  5. `appendInjectionLog` 写 `undefined` 路径 → 抛错 → 被 `catch {}` 吞掉 → 返回 false，调用方不看返回值 → 静默停摆。
- 为什么之前没发现：
  - 三个症状**全是软失败**：没有异常冒到日志、没有用户可见的报错、月文件照写不误，所以「看起来在工作」；
  - 内核侧自己的测试（`test-full-monthly.mjs`、`test-forget-v2-wiring.mjs`）都用
    `resolveMemoryCardPaths()` 直接造 paths，**绕过了宿主侧那张表**，所以内核测试全绿；
  - 唯一会撞上的插件侧集成测试 `test-memory-card-api.mjs` 长期不在 `npm run test:audit` 清单里，没人跑。

## 完整逻辑（给用户看的那一遍）

- **链路**：DSH 宿主进程（`plugins/coreecho/lib/index.js` 的 60 秒 timer）→
  `lib/memory-card.js runMemoryCardMaintenance()` → `pathsNow()` = `src/character-persona.js activeMemoryPaths()`
  → `core/memory-card.js` 的 `archiveDecayedToFull / saveFullMemoryCard / appendInjectionLog`。
  读这些文件的人：设置页「记忆」页的全量卡状态与 md 预览、`recallFullMemory()` 检索、
  以及 `memory-injection-log.jsonl` 的下游审计脚本。
- **机制**：这是**同一份路径契约有两份实现**的问题。内核把「记忆目录下有哪些文件」定义在
  `resolveMemoryCardPaths` 里，宿主又自己手写了一份 `activeMemoryPaths`，两份靠人肉同步。
  月分档只改了其中一份 → 写侧靠 `??` 回落还能活，读侧靠 `if (paths.fullDir)` 直接静默跳过。
  不是哪一行写错了，是**契约没有机械守卫**。
- **爆炸半径**：1 个进程（DSH 宿主）× 3 个读者（全量卡状态、md 渲染、注入日志）× 静默 3 =
  **9 分**。不碰用户数据本体（月归档文件是完整的）、不碰密钥、不花钱。
- **取舍**：
  - A 只改测试（把 `:56` 的断言换成月文件）→ 测试绿了，三个下游继续坏，**否决**；
  - B 给宿主补 `fullDir`，写侧从此改到 `memory-card-full/` 子目录 → 干净，但 2026-11 会**拆成两个文件**
    （根目录已有一份 3.8MB 的 11 月归档）；
  - C（选它）= B + `monthlyFullFile` 加一条「旧位置已有当月文件就续写旧位置」的连续性守卫，
    读侧 `listFullFiles` 两处都扫并按 basename 去重排序 → 不迁移、不拆档、历史不丢，
    规范位置从下一个月（2026-12）自然生效。
- **生效与重启**：改的是 `src/character-persona.js`（核心模块）+ `core/memory-card.js`，
  按仓库铁律必须**全仓 bump `?rev=`**（`20261124-rename-branding` → `20261203-v12-memory`，89 文件 274 处）
  → `node scripts/test-core-rev-sync.mjs` → `plugin_manager set_plugin include:coreecho` 关开重载。
  **只重启桥接没用**：记忆维护跑在 DSH 宿主进程里。

## 修法

- 改了什么（关键片段）：
  1. `src/character-persona.js`：`characterPaths` 加 `memoryFullDir` / `memoryInjectionLog`；
     `legacyMemoryPaths` 与 `activeMemoryPaths` 加 `fullDir` / `injectionLog`，
     注释写清「必须与 `resolveMemoryCardPaths` 逐键对齐」。
  2. `core/memory-card.js listFullFiles`：改为**两处都扫**（`dirname(fullJsonl)` 旧位置 +
     `paths.fullDir` 规范位置），按 `path.resolve` 去重、按 `(basename, 位置优先级)` 排序
     —— 同一个月在旧位置时才用旧位置那份，不会重复。
  3. `core/memory-card.js monthlyFullFile`：旧位置已有当月文件且规范位置没有时，续写旧位置
     （同一个月不拆成两个文件）。
  4. `core/memory-card.js` 的 md 占位文案里 `memory-card-full.jsonl` 改成
     「`memory-card-full/` 月归档（旧版为 `memory-card-full.jsonl`）」。
  5. `plugins/coreecho/scripts/test-memory-card-api.mjs`：`:56` 断言改成月文件；
     新增 `paths.fullDir`/`paths.injectionLog` 必须是字符串、注入日志必须真落盘、
     `fullStatus.bytes > 0`、md 不能是空态文案；`:173` 的「关掉记忆卡不删全量存档」同步改月文件。
     顺手补 `memoryCard.ownerLabel: '主人'`（此前测试依赖 `admin.displayName`，实际渲染用的是
     `memoryCard.ownerLabel`，默认 `土豆` → `snap.promptQq.includes('主人')` 也会挂）。
  6. 新增 `scripts/test-memory-paths-align.mjs`：**唯一机械守卫**——遍历
     `resolveMemoryCardPaths()` 的每个键，要求 `activeMemoryPaths()`（有角色/无角色两条分支）
     与 `legacyMemoryPaths()` 都**存在同名键且值逐字相同**；再钉住月归档写位置、
     连续性守卫、两处合并读、注入日志可写。
  7. `scripts/test-audit.mjs`：把新测试挂进清单（182 → 183）。
- 为什么选这个方案：根因是「两份路径表靠人肉同步」，所以修完必须补一条**结构断言**，
  否则下次再加键还会漏。没有选「把 `activeMemoryPaths` 删掉直接复用内核表」——它会牵动
  7 个插件文件与角色切换语义，收益不比一条 30 行的对齐测试高。
- 回滚方式：`git revert` 本 commit；数据无需回滚（月文件本来就在旧位置，回滚后行为与修前一致）。

## 验证

- 自动化：
  - `node scripts/test-memory-paths-align.mjs` → `memory paths align: OK`
  - `node plugins/coreecho/scripts/test-memory-card-api.mjs` → `memory-card plugin integration: OK`
  - `node scripts/test-core-rev-sync.mjs` → 通过（core 内部 `?rev=` 单值 `20261203-v12-memory`）
  - `node scripts/test-core-boundary.mjs` → 8 节全过
  - `npm run test:audit` → **158/183，25 失败全是既有项**（基线 157/182、25 失败，新增失败 **0**）
  - 连带回归全绿：`test-full-monthly` / `test-forget-v2-wiring` / `test-injection-observe` /
    `test-memory-card` / `test-memory-consolidation` / `test-forgetting-curve` / `test-host-smoke`
- 失败路径（用户看到什么 / 下一步 / 失败分支断言）：
  - 若将来有人再从 `activeMemoryPaths()` 删键，`test-memory-paths-align.mjs` 立刻红并指出
    「`activeMemoryPaths()（有角色） 缺少 fullDir（内核有、宿主没有）`」——已实测：
    临时移除那两行后该测试 exit=1，恢复后 exit=0（**这条断言确实会失败，不是空跑**）。
  - 若月文件读不到，`test-memory-card-api.mjs` 会红在「全量卡 bytes 必须大于 0」或
    「全量卡 md 不能是空态（读侧没列到月文件）」。
- 手工/集成验证（贴关键输出）：
  - 用**真实线上档案的拷贝**（`~/.dsh/surfcore/characters/char-mw5te5m9/memory` 的
    `memory-card-full.jsonl` 3.3MB + `memory-card-full-2026-11.jsonl` 3.6MB + stats）跑修后代码：
    ```
    listFullFiles: ['memory-card-full.jsonl 3.3MB', 'memory-card-full-2026-11.jsonl 3.6MB']
    stats before: bytes= 3413261 records= 5807
    status after fix: bytes= 7216545 records= 5807 counts= {owner:3098, bili:23, qq:2138, other:6, total:5807}
    readAllFullRecords: null（超阈值）
    md head: > 档案 6.9 MB，已超过 md 导出阈值 5 MB。…只保留占位
    ```
    即：`bytes` 从 3.41MB 修正为 **7.22MB**（两个文件之和），记录数不变（5807，无重复）。
  - 线上重载插件后确认（见下「实测」栏）。
- 没验证到的部分（老实写）：
  - 线上重载后的真实维护轮次（`bytes` 落盘、注入日志恢复写入、md 变成占位）在写这份 case 时
    尚未发生，见「实测」栏补记。
  - **md 会变成占位**：真实档案总量 6.9MB > 线上配置的 `fullMarkdownMaxBytes = 5242880`（5MB），
    所以 `memory-card-full.md` 会从「479KB 的过期快照」变成「占位 + 指路」。这是阈值设计内的
    行为（避免复制 10GB），但也说明 5MB 对每月增长约 3.5MB 的档案偏低——是否需要抬高阈值待定。

## 遗留 / 后续

- 需要补的测试：已补 `scripts/test-memory-paths-align.mjs`（挂进 audit）。
- 需要改的文档：`docs/CORE-CENTRIC-ARCHITECTURE.md` 的路径契约一节可加一句
  「宿主侧 `activeMemoryPaths()` 由 `test-memory-paths-align.mjs` 强制与内核逐键对齐」。
- 待拍板：~~`memoryCard.fullMarkdownMaxBytes` 是否从 5MB 抬到 32MB~~ → **已拍板并落地（2026-11-25 02:40）**：默认值改为 32MB（`core/memory-card.js` `DEFAULT_MEMORY_CARD_CONFIG`），全仓 rev 同步 bump 到 `20261203-v12-memory`。**注意：** 线上 `~/.dsh/coreecho/config.json` 里早已持久化了旧的 `fullMarkdownMaxBytes: 5242880`，改默认值不会覆盖已存配置，已手动改成 `33554432`；其他人的存量配置同理需要手动改（`normalizeMemoryCardConfig` 不猜「用户是不是只是存了个默认值」）。
- 同类风险：`resolveMemoryCardPaths` 未来再加键时，`activeMemoryPaths` 仍可能漏——现在有测试兜着，
  但 `plugins/coreecho/lib/memory-card.js` 里还有几处自己拼 `path.join(pathsNow().dir, '…')`
  （如 `forgetting-shadow.jsonl`、`memory-card-prompt-qq-groups.json`），未纳入对齐测试。

## 实测（2026-11-25，线上）

- 01:53 插件关/开（`plugin_manager set_plugin include:coreecho`）：日志显示插件与 bili 扩展都重新加载了，但 **75 秒后 `memory-card-full.md` 仍是「全量 3473 条」的真实快照**（mtime 02:20:23），`memory-card-full-stats.json` 的 `updatedAt` 也没动 → 插件重载没有让 DSH 宿主里的 core 重新求值。
- 02:13 `memory-injection-log.jsonl` 尾部出现 `"at":"2026-11-24T18:13:08.696Z"`（本地 02:13）两条 qq 记录 → 注入日志已恢复写入（修前停在 `2026-11-22T11:04:03Z`）。
- 02:18:29 重启桥接（旧 PID 71428 → 新 PID 79228，删 `state/bridge.lock` 后由 `start.bat` 拉起）：3100 监听恢复，`state/bridge.log` 显示 `DSH 已就绪（模式: reserved2）`、启动补唤醒 `group:643229328`。
- 02:19 再次插件关/开：一个维护轮次后 md 仍按旧逻辑渲染（`> 更新：2026/11/25 02:20:08 · 全量 3473 条`）→ 确认「插件热重载不重评 core」。
- 查到并修掉第二个根因（详见 [`2026-11-25-plugin-core-facade-rev.md`](2026-11-25-plugin-core-facade-rev.md)）：插件 16 处 `import … from '../../../core/index.js'` 没挂 `?rev=`，ESM 缓存按裸 URL 命中启动时的旧门面。
- 02:24 门面补 `?rev=20261203-v12-memory` 后插件关/开，一个维护轮次内生效：
  ```
  memory-card-full.md  286 B  mtime 2026/11/25 2:24:38
  # 记忆卡（全量存档）

  > 档案 6.9 MB，已超过 md 导出阈值 5 MB。
  > 为避免再复制一份大文件，这里只保留占位；完整内容见 `memory-card-full/` 月归档（旧版为 `memory-card-full.jsonl`），用控制台搜索或 `recallFullMemory()` 读取。
  ```
  同目录文件状态：`memory-card-full.jsonl` 3,413,261B（旧单文件，不再增长）；`memory-card-full/memory-card-full-2026-11.jsonl` 3,803,284B；`memory-card-full-stats.json` 356B。
- 用宿主真实路径跑修后代码：`listFullFiles` 列出两个文件，`3,413,261 + 3,803,284 = 7,216,545`；`fullMemoryCardStatus` → `bytes 7216545 / records 5807` → md 按 5MB 阈值写占位，符合设计。
- `memory-card-full-stats.json` 仍是旧值（`bytes 3413261 / updatedAt 2026-11-24T17:09:51.581Z`）**不是回归**：`ensureFullArchive` 在已有 stats 时只把 bytes 重算在内存里、不写盘；只有 `archiveDecayedToFull` 真追加了新的衰减归档才 `writeFullStats`。等下一次有新增归档的维护轮次会自动追上（可复查 `lastArchiveAt` 是否晚于 11-24T17:09:51Z 且 bytes ≈ 两文件之和）。
- 没验到：
  - 「衰减归档轮次后 stats 落盘」需要真实衰减/归档事件触发，本轮观察窗口内没有，留给下次复查。
  - 阈值 5MB 已按用户拍板抬到 32MB（见「遗留」）；改后线上配置同步更新、插件重载，md 从 286B 占位恢复为真实渲染：`> 更新：2026/11/25 02:43:01 · 全量 5815 条`，文件 794,469B（7.2MB 档案 < 32MB 阈值；5815 = 两个 JSONL 合并去重后的记录数）。
