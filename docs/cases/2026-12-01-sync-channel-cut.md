# 2026-12-01 · 砍掉 QQ⇄B站 双向同步通道（记忆卡 + 检索召回成为唯二跨平台路径）

**版本**：dev @ 90473f7（merge sync-cut）　**耗时**：2026-12-01 一晚　**级别**：L1–L2（行为删除 + 路由 404，未动隐私闸本体）

## 现象 / 背景

用户定案链：m05130「core echo底层记忆是全局同步的，qq和b站的同步功能其实是重复的，可以不要」→ m05181「两条都砍，只留记忆卡」「现在动刀」→ m05737 问答定案两项归属：**只砍常驻简报、保留检索召回；残留数据都不清、只留清单** → m05942 方向再确认（砍的是「记忆卡里的记忆同步通道」那一节）。

背景事实（测绘报告 sync-map 全文已入本 case 行号）：记忆卡本来就是**全局单库**——`core/memory-card.js` 的 `sectionize` 按 `record.platform/scope` 分流 bili/qq/pet 三个模块，`renderMemoryCard(card,{platform:'bili'})` 写 `promptBili`、QQ 写 `promptQq`，两边读同一个 records 库，跨平台可见性由 scope + `includeQqInBili`（默认 false）决定。两条「同步通道」是在这之上叠的**第二/第三通道**：

- **QQ→B站**：`lib/memory.js syncQqToBili()` 每 30 分钟读 `state/qq-public-feed.jsonl` → 五道过滤脱敏 → 写 `memory/qq-for-bili.md`；`lib/scheduler.js qqMemoryBlockForBili()` 把它注入 B站 唤醒上下文（默认关但开着就花 token）。
- **B站→QQ**：`src/bili-memory.js` 产 `bili-memory-brief.md`，宿主 `biliToQqStatus()` 做复检/预览，桥接在**三处**把简报当【B站记忆】常驻注入（`purposeContextBlocks` / `roleHintForMode` / `buildWakePromptV2`）。

净效果：跨平台记忆只走「记忆卡 + 检索召回」两条正路，「每 30 分钟搬运脱敏」和「每轮注入一块简报」两个旁路消失。

## 环境

- 沙盒：`git worktree add C:\Users\Muxi\coreecho-sync-cut -b sync-cut dev`（基点 bcc605f）+ 根 node_modules junction 指主检出。
- 真机通道：`%USERPROFILE%\.dsh\plugins\{coreecho,coreecho-qq,coreecho-bili}` 三 junction 指沙盒 + `plugin_manager set_bundle` 停用/启用重载（PITFALLS #129）。
- live 配置事实（动手前实测）：`memory.qqToBili.enabled=false`（A 向本来就关着，11-30 砍 B站 实验关的）、`biliBridge.enabled=false`、`platforms.start.bili=true`。磁盘账：备份大头是 `memory-card` 92 份 285 MB，`qq-for-bili-*` 40 份 ≈0 MB——**砍链省的是 token 与脱敏开销，不是磁盘**；retention 缺口按用户批准并入本轮。

## 根因（为什么这是重复）

1. 记忆卡注入预算里 QQ 侧本来就含 `bili: 4` 条 B站 记录、B站 侧经 `includeQqInBili` 可放行 QQ 模块——**同一个库两个视图**，不需要文件搬运。
2. `syncQqToBili` 链的产物 `qq-for-bili.md` 与记忆卡的 `promptBili` 在 B站 唤醒上下文里同时在场，说的是同一批事。
3. 常驻简报（每轮 +1800 字上限）与 `biliRecall` 检索召回（按当前话题取 topK）功能重叠，且**同闸** `qq.biliBridge.memory.enabled`——这是本轮最大的纠缠点（见「完整逻辑」§取舍）。
4. 文档错账一处：`bili-for-qq.md` 从来没有代码写过，B→Q 真身一直是 `bili-memory-brief.md`（DATA-AND-CONFIG.md 本轮已订正）。

## 完整逻辑

**链路**：后端 `lib/memory.js`（418 行，整文件只服务两链）→ 宿主 14 处引用（定时器 `/api/config` 保存钩子 / overview 字段 / handleMemory / 路由表 / 体检项 / 平台 statusFn）→ 前端 store（biliToQqToggle 折算 + dirty 公式）+ MemoryTab「记忆同步通道」节 + 两渠道壳 ctx 透传 → 桥接三处 brief 注入 + 四处 recall（留）+ `:18653` memory.refresh 驱动（留）。

**保留链（必留，删了就毁功能）**：`src/bili-memory.js` 是 `core/memory-card.js:3696 ingestBiliEntries` 的唯一数据源 + 分享素材池（createBiliShareScheduler memory 参数）+ 自我锚点 fallback（:15767）；`biliRecall` 四处（:15854 wake / :17416/:17453/:17490 群消息）；`includeQqInBili`（记忆卡自己的 scope 闸门，与两链零交集）。

**键语义收窄（用户 m05737 定案）**：`qq.biliBridge.memory.enabled` 保留，不再管简报注入，只管 ① bili-memory 后台刷新驱动 ② 检索召回。bridge 里 `briefBlock` 唯一残留消费者 = `/api/bili/status` 的 `briefChars`（状态观测，非注入，保留）。

**取舍**：
- 墓碑 vs 空壳：`/memory` 路由直接 404（比含糊 400 诚实）；`api.memory` 门面整块摘（空壳门面会让扩展以为有记忆能力）；`platforms.setStatus('bili')` 摘除且**不留占位**——占位 `{}` 会让渠道卡假显「通道就绪」（runtime:null 走「状态读不到」分支才是真相）。
- 残留数据都不清（用户定案）：`qq-for-bili.md`、`sync-state.json`、`state/audit.jsonl`、`backups/qq-for-bili-*`（40 份）、`qq-public-feed.jsonl`（appendPublicFeed 写链保留——拔它要动 bridge 18742 行文件且 test-acceptance-abcd.mjs:56 钉其打码断言，不值）。feed 写链保留的唯一读者消失，属已知死重。
- 头部「B站」胶囊语义消亡（available=简报已生成），删除并把状态并入「生物钟」胶囊（宿主壳改三态文案）；渠道面板「B站状态」卡两行换成生物钟/上次心跳（读 `overview.scheduler`，宿主 idleSchedulerStatus）；登录态行改读 BiliTab 自己的 `/bili/accounts`。
- 隐私净效果 = **更严**：A 向整条跨平台文本流归零；留下的唯一跨库开关 `includeQqInBili` 默认 false。README「双向脱敏」承诺同步撤下。

**爆炸半径**：59 文件（+233/−1077）；`/dsh-coreecho/api/memory` 与 `/bridge action:'refresh-bili'` 从 200 变 400/404——宿主自己前端已无消费者（真机 ui-settings-editable 392 控件全可改证实），第三方若直接打这两个口会拿到 404（用户自用工具，接受）。

**生效与重启**：后端改动需重启 DSH（或 set_bundle 重载）；桥接改动需重启 QQ 桥接（本轮真机时桥接随 bundle 重载自然重启）。

## 修法

| 步 | 内容 |
| --- | --- |
| 前端 | MemoryTab 删「记忆同步通道」节 + 同步范围/双预览/审计三段（419→334 行）；store.js 删 biliToQqToggle 全链 + dirty 公式收敛（320→309）；宿主壳删「B站」胶囊、生物钟三态化；两渠道壳摘 toggle 透传、BiliTab 登录态/状态卡改源；OverviewTab B站 渠道卡删简报/复检两行、dot 改生物钟专属分支、删 fmtTime import |
| 后端 | `git rm lib/memory.js`；lib/index.js 十五处（定时器/保存钩子/handleMemory/路由/overview 字段/体检两 item/statusFn/import）；api-dispatch `memory` 行删；scheduler.js `qqMemoryBlockForBili` 删 + identityContextLines 四项；paths.js AUDIT_LOG/QQ_FOR_BILI/BILI_FOR_QQ 删；store.js UNIFIED_DEFAULTS.memory 只剩 mode（normalizeQqConfig 的 biliBridge.memory 子段**保留**=键语义收窄）；extensions.js FORBIDDEN 删 syncQqToBili 行 + memoryRead() 整删 + api.memory 门面摘 |
| 桥接 | 三处 biliBrief 注入删（purposeContextBlocks/roleHintForMode/buildWakePromptV2），biliLine 只拼 recall；四处 recall、refresh 驱动、selfCardFallback、/api/bili/status 全留 |
| 钉子 | test-person-card-wiring 数组钉去 biliBrief 位（**改不是删**——它守人物卡次序）；test-core-service-wiring memHandles 块删 + LEAK_PROBES memory 行删 + `!api.memory` 墓碑断言；test-plugin-contract must 表 syncQqToBili→writeMemory；coreecho 契约 toggle 六钉翻墓碑（**带调用形态**，裸标识符被砍链注释误伤——#143 同族反向）+ dirty 公式新字面 + `goChannelDot("bili")` 墓碑；host-smoke 清单删 /memory；ui-bili-panel 三枚→两枚 + biliStatus 硬墓碑；test-api-dispatch 顺带修 dev 既有陈旧钉（snowluma×2 + bili/notify 已迁 extensions，主检出同样红） |
| retention | pruneBackups 加单组体积线 `DEFAULT_MAX_GROUP_BYTES=100MB`（第三参 maxGroupBytes 可覆盖），治 memory-card 快照按角色分组 × 40 份无界（285 MB 实况） |

## 验证

- 静态门禁（沙盒全 EXIT=0）：build×3、client-render（11 组件 9 页面模块）、三份 client-contract、contrast、launch、plugcontract(40)、eol(8)、smoke、compat、person-card、core-service、api-dispatch、store、privacy、backup-prune。
- 全量 audit：修 pruneBackups 未定义常量前 160/181（备份炸出 14 条失败）→ 修后 **161/181**，与基线差集为空、`test-bili-interact` 维持转绿，**新增回归 0**。
- 真机（沙盒）八份：ui-tabs **50/50**（含胶囊两条反向钉）、ui-qq-panel **31/31**、ui-bili-panel **27/27**（两枚胶囊 + 无 B站 胶囊断言全绿）、ui-p0 **13/13**、ui-p21 **13/13**、ui-p22b **15/15**、ui-settings-editable **392 控件全可改**（旧 406→392，差值=被砍同步节控件数）、ui-shot 干净。console 错误全空。
- 失败路径：store 保存不再有「同步立即触发」旁路；`/memory` 404 由 dispatch 表自然掉落（无专门处理）；overview 少 `bili`/`memory` 两字段——前端消费者已全部改源或删净（grep 复核零命中）。

## 遗留 / 没验证到

- **残留数据清单**（有意不清理，用户 m05737 定案）：`~\.dsh\coreecho\memory\qq-for-bili.md`、`memory\sync-state.json`（含死键 lastAlignmentScan）、`state\audit.jsonl`（appendAudit 全仓唯一写者已删→自然停更）、`backups\qq-for-bili-*`（40 份 ≈0 MB）、`state\qq-public-feed.jsonl`（写链仍在、读者已无 = 死重，拔除需动 bridge，未做）。
- `src/character-persona.js` 的 MEMORY_FILES/paths 仍列 qqForBili/biliForQq 两键（找不到不炸，死引用未清）。
- UI-AND-CONSOLE.md 其余零星句、CHARACTER_PERSONA.md:26 目录树、ARCHITECTURE 图等 guides 散句本轮只动了主干六文件，剩余按 b116 清单下次扫。
- 检索召回的实际效果未做端到端验证（需要 B站 活跃登录 + 真话题触发；本轮只证「注入位还在、闸还在」）。
- hideConsoles 端到端仍欠（v2/v3 遗留）。
- 渠道面板整页可改扫描缺口（v3 有意接受）。
- **顺带结案**：备份体积线并入；`test-api-dispatch` 陈旧钉修复（主检出同红的 dev 既有问题）。
