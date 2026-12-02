# 插件热重载拿到了旧 core：门面 import 没挂 `?rev=`

## 现象

- 用户看到的：`memory-card-full.md` 修完后仍然每分钟按旧逻辑重渲染（`> 全量 3473 条` 真实快照，而不是新代码该写的「档案 6.9 MB 超过阈值」占位）；`memory-card-full-stats.json` 的 `updatedAt` 停在 `2026-11-24T17:09:51.581Z` 不再前进。
- 复现步骤：
  1. 改 `core/memory-card.js`（如本轮的 `listFullFiles` / `monthlyFullFile` 修复），按规矩全仓 bump `?rev=20261203-v12-memory`；
  2. `plugin_manager set_plugin include:coreecho` 关 → 开（日志显示插件确实重载、bili 扩展重新加载）；
  3. 等两个维护轮次（`TICK_MS = 60s`）——行为不变，还是旧代码。
- 影响面：**所有「只改 core/、按流程只重载插件」的发布都静默不生效**；不报错、日志正常、插件 reload 返回 `applied`。数据不丢，但修复等于没上线。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11，DSH GUI `http://127.0.0.1:64257` |
| CoreEcho 版本 | `main` @ `f6d86db` + 本轮未提交改动，core rev `20261203-v12-memory` |
| 安装方式 | git 工作树 + 插件加载器 `plugin_manager`（`include:coreecho`） |
| 其它相关版本 | 记忆维护跑在 DSH 宿主进程（`plugins/coreecho/lib/index.js` 的 `TICK_MS` timer）；QQ 桥接为独立进程 |

## 根因

- 代码位置：
  - `plugins/coreecho/lib/memory-card.js:27-29`（另有 13 处同类）：`import { … } from '../../../core/index.js'` —— **没有 `?rev=`**。
  - `core/index.js:21`：`import * as memoryCard from './memory-card.js?rev=20261203-v12-memory'` —— core 内部是有 rev 的。
  - `scripts/test-core-rev-sync.mjs`：只断言了「插件对 src/ 的引用存在」「core 内部 rev 单值」「插件不直指 core/X.js」，**没有断言插件对 `core/index.js` 门面的引用必须带 rev**。
- 问题链条：
  1. DSH 宿主进程启动时，插件模块首次求值 → ESM loader 以**裸 URL** `…/core/index.js` 求值并缓存 core 门面及其内部模块（此时是当天启动时的旧代码）。
  2. 之后 `plugin_manager` 关/开只重新求值**插件自己的文件**；插件文件重新 import 的仍是同一个裸 URL → 命中旧实例，core 一个模块都没重新求值。
  3. 于是「改 core + bump rev（只改了 core 内部与 src shim 的引用）」这条链路对插件本体是断的：插件的入口 URL 没变，缓存破坏后缀根本没用上。
  4. 同一轮里 `src/character-persona.js?rev=…` 是新的（桥接重启后路径已含 `fullDir`），造成「宿主路径对了、core 仍旧」的组合，很容易误判成路径还没修好。
- 为什么之前没发现：Stage A/B 的 rev 机制是围绕 `src/*.js` re-export shim 设计的（shim 里带 rev → 再求值 core）。插件早已改成直接 import 门面，`test-core-rev-sync.mjs` 也把「走门面」当成了正确答案，却漏了「门面自己也要带 rev」。历史上多数改动同时动了 `plugins/coreecho/lib/*.js`（插件文件本身变了，自然重评），这一次只动 core/，才把洞暴露出来。

## 完整逻辑（给用户看的那一遍）

- **链路**：`core/index.js`（门面）← 16 条 import ← `plugins/coreecho/lib/*.js`（11 个文件）→ DSH 宿主进程的 ESM 模块缓存。缓存键就是完整 URL（含 query），裸 URL 与带 rev 的 URL 是**两个不同的模块实例**。
- **机制**：缓存破坏（cache busting）必须发生在**消费方写出的那条 URL 上**。只给被引用的内部模块加 rev 不够——入口 URL 不变，整棵子树还是旧的；反过来，给入口加 rev 会让整棵子树重新求值（内部 rev 仍保证 core 内部单实例）。这不是「哪行写错」，而是两层契约（插件加载器只重载插件文件 / ESM 缓存按 URL）叠加出的必然结果。
- **爆炸半径**：1 个宿主进程 × 全部记忆卡/向量/情绪等 16 条核心调用 × 静默（=3）→ 高。不碰用户数据、不花钱，但**修复不上线**，且所有「已修」的线上证据都可能是假的。
- **取舍**：
  - A（选）：插件 16 处门面 import 统一加 `?rev=<全仓同值>`，并在 `test-core-rev-sync.mjs` 加一节机械断言（门面必须有 rev、且 rev 与 src shim / core 内部同值）。成本 16 行 + 20 行断言；之后改 core 只需按老流程 bump。
  - B（未选）：改成「每次插件重载时清宿主 ESM 缓存」。不可行——DSH 不暴露 loader 缓存控制；且会连带重评其它插件的 core 实例，风险更大。
  - C（未选）：插件只 import `src/*.js` shim（shim 已带 rev）。会退回到 Stage B 之前的多入口状态，丢掉门面的单实例收口。
- **生效与重启**：改完必须 `plugin_manager set_plugin include:coreecho` 关→开（只重启桥接无效——记忆维护在宿主进程）。

## 修法

- 改了什么：
  - `plugins/coreecho/lib/{coopanion,dispatch,core-service-host,index,embedding-packs,pet-purpose,pet-chat,vector-memory,scheduler,store,memory-card}.js` 共 **16 处** `'../../../core/index.js'` → `'../../../core/index.js?rev=20261203-v12-memory'`。
  - `scripts/test-core-rev-sync.mjs`：新增 §4b「插件对 core/index.js 门面的引用必须挂 `?rev=`」，三条断言——无裸露门面 import、门面 rev 单值、门面/src shim/core 内部三处 rev 全仓同值；§5 提醒同步补一句。
- 为什么选这个方案：与仓库既有「改 core 必须 bump rev」规矩同构，把断掉的那一段接回去，而不是引入新的重载机制。
- 回滚方式：`git revert` 本 commit。回滚后回到「core 改动必须重启整个 DSH 才生效」的旧状态，无数据风险。

## 验证

- 自动化：
  - `node scripts/test-core-rev-sync.mjs` → §4b 三条全过（门面 16 条、rev `20261203-v12-memory`、全仓 1 种）。
  - 失败路径实测：临时把 `dispatch.js:16` 的 `?rev=` 去掉 → §4b 红「裸露 1 条：dispatch.js:16」、exit=1；恢复后绿。
- 失败路径（用户看到什么 / 下一步）：若将来有人新增门面 import 忘带 rev，该测试立刻红并指出 `文件:行`。
- 手工/集成验证（线上）：
  ```
  02:19  插件关/开（旧代码，门面无 rev）→ 75s 后 md 仍是「全量 3473 条」真实渲染
  02:24  带 rev 的门面关/开 → 80s 后
         memory-card-full.md  286 B  mtime 2:24:38
         > 档案 6.9 MB，已超过 md 导出阈值 5 MB。
         > …完整内容见 `memory-card-full/` 月归档…
  ```
  即：同一份 core 代码，加 rev 之前不生效、加 rev 之后一个维护轮次内生效——这就是这条 case 的判定证据。
- 没验证到的部分：
  - `memory-card-full-stats.json` 的 `bytes/updatedAt` 仍停在旧值：`ensureFullArchive` 有 stats 时只把 bytes 重算在内存里、不写盘；只有 `archiveDecayedToFull` 真追加了新的衰减归档才 `writeFullStats`。md 变占位已经证明内存侧读到了 7.22MB，stats 落盘要等下一次有新增归档的轮次（不阻塞本 case）。
  - 宿主 DSH 进程本身仍在跑启动时加载的其它旧模块（如 `src/*.js` 的某些 shim 消费方）——不属于本 case 范围。

## 遗留 / 后续

- 需要补的测试：已补（§4b）。可再考虑把「插件 lib 的 import 全部白名单化」做成 lint。
- 需要改的文档：`docs/guides/12-LESSONS-ARCHITECTURE.md` §8 的重启矩阵可加一句「只改 core/ 时，重载插件的生效前提是插件对门面的 import 带 rev（`test-core-rev-sync.mjs` §4b 守着）」。
- 同类风险：任何**新文件**里的 `import … from '…/core/index.js'` 都不会自动带 rev，靠测试兜；`core/` 之外若还有裸引用的宿主代码（`src/*.js` 已被 §4 与 boundary 覆盖），需按同样方式补。
