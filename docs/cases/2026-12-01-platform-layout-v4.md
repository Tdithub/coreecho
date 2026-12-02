# 平台排版 v4：渠道扩展包并进渠道卡，一渠道一张卡

> 用户基准（m07104，附两张截图）：「这一块还是没改好，渠道卡片和扩展卡片都有一个，能不能都聚合在一个卡片里，打开详设」。
> 演化线：IA v5（4→5 板块）→ 拆分 P0-P3-B（详设迁 bundle）→ 排版 v2（平台只做连接状态）→ v3（平台并入扩展，详设入口去重）→ **本篇 v4（扩展包管理也并进渠道卡，同一渠道不再两张卡）**。

## 1. 现象

v3 之后「扩展」板块里 QQ / B站 各出现两张卡：第一节渠道卡（状态 + 启停 + 「打开 X 详设 →」），第三节「功能扩展」又一张同名扩展包卡（启用/停用、重载、配置 JSON、一句「详细设置不在这一页：本板块上方的渠道卡上有…」指路）。用户视角：同一个东西出现两次，入口还要跨卡指路。

## 2. 环境

- 沙盒 `C:\Users\Muxi\coreecho-extmerge`，branch `ext-merge-card`，基点 dev@92ea352；node_modules junction 指主检出。
- 扩展状态文件 `~\.dsh\coreecho\extensions.json` 与主检出共用（STATE_DIR 在用户目录，不受 junction 影响）。

## 3. 根因

v3 只合并了「入口」（详设钮收成一枚），没合并「管理」：扩展包卡承载的启用/停用/重载/配置 JSON 与渠道卡承载的连接状态本来就是同一个东西的两面——渠道「接得上吗」由桥接/bili-memory 回答，扩展包「开没开」回答的其实是同一个渠道在她身上启不启用。两张卡是历史分层（扩展包机制先于渠道卡存在），不是两种事实。

## 4. 完整逻辑

- **机制**：`overview.extensions` 与 `api("/extensions")` 是同一个 `extensionHost.describe()`（lib/index.js:1212/:1989 → lib/extensions.js:485），字段完全一致（含 config）→ 渠道卡内嵌块直接吃 overview，不另发请求、不新增真源。
- **形态**：新建 `client-src/cards/ext-pack.js` 的 `ExtPackControls({ext, busy, setBusy, toast, reloadAll, embedded})`，从 ExtensionsTab 原样抽出（三个 POST action toggle/config/reload、busy 键、cfgInit 变化重置 draft 全部不变）；embedded 形态加虚线分隔。ExtensionsTab 按 `Object.keys(CHANNEL_PANEL)` 过滤渠道包，只剩 sts2/bili-live。
- **取舍**：A=扩展包卡保留但删指路句（两张卡还在，没解决用户问题）；B=渠道卡内嵌管理块（选定，一渠道一张卡）；C=把渠道卡并进扩展包卡（否决——渠道卡是注册表驱动，接新适配器自动多一张，扩展包卡是 manifest 驱动，语义上「连接状态」是主、「包开关」是辅）。
- **badge 与详设钮的关系**：标题行 badge 说「扩展运行中/已启用/关闭」（包态），状态点说「桥接运行中/生物钟在跑」（活态）——两件事分开讲；详设入口出现条件仍是 `hasDetail`（扩展包启用中），停用时 hint 指本卡下方的启用钮，不再指路到别处。
- **生效**：改 client-src 走 build:client；宿主读回需 set_bundle 停用/启用（PITFALLS #129）。

## 5. 修法

单提交 `437d4af`（39 files, +251/−150）：
1. 新建 `plugins/coreecho/client-src/cards/ext-pack.js`（ExtPackControls）。
2. `tabs/OverviewTab.js`：platformRow 加 ext 查找 + badge + 卡尾内嵌 + 停用 hint 改指本卡。
3. `tabs/ExtensionsTab.js`（89→49 行）：渠道包过滤、「扩展列表读取中…」占位（§1.7）、infobox 重写。
4. `tabs/ToolDependencies.js:289` kv 措辞随契约墓碑钉同步。
5. 契约钉：v4 五条正向 + 两条墓碑（'详细设置不在这一页'、'本板块上方的'）。
6. `ui-tabs.mjs`：settle 判据补「内置 · 已接入」（见 §6 教训）；新增 qqCardExtBlock / biliCardExtBlock（h4.firstChild 恰为 QQ/B站 的卡内同时有「能力：」与「配置 JSON（高级）」）与 extSectionNames（反向验一节里只剩非渠道包）。

## 6. 验证

- 静态：build×3 / render / 三份 contract / contrast / launch / plugcontract 40 / eol 8 / smoke / compat 全 EXIT=0。
- 真机（沙盒）：ui-tabs 54✓0✗、ui-qq-panel 31✓0✗、ui-bili-panel 27✓0✗、ui-p0 14✓0✗、ui-p21 13✓0✗、ui-p22b 15✓0✗、ui-settings-editable fail=0、ui-shot dump 确认合并形状。
- audit 161/181，与基线逐名差集为空，**新增回归 0**。
- 并入 dev@9537fb3 后主检出重建 + 九门禁 + ui-tabs 54✓0✗。
- **两个插曲如实记**：
  1. 真机第一轮 7 红 = settle 判据只等 `/extensions` 没等 `/overview`——两个异步源快慢不定，扩展节先到时渠道卡还是空列表，而 `registryAccess` 被「杀戮尖塔启动器（预留）」标题里的「预留」白给真值 → 判据假红（不是结构缺陷）。修法 = settle 同时要求「内置 · 已接入」（只有渠道卡「接入」行会写）。已写进 PITFALLS #145。
  2. 真机第二轮 B站 卡显示「扩展关闭」= **用户本人在 GUI 里试了新的内嵌停用/启用钮**（extensions.json 两次写痕 08:54:38 false / 08:58:25 true），不是 v4 回归；恢复后全绿。第三轮 ui-tabs 全灭是宿主 `panellist not found` 瞬态（同轮 gate-events 也 unreachable），第四轮自然恢复。

## 7. 遗留

- 「本体引擎」卡与「全局层」卡仍是独立小卡（它们不是渠道，没有可合并对象）。
- sts2/bili-live 未来若也有详设页，`CHANNEL_PANEL` 那张表就是接入口。
- 挂账不变：hideConsoles 端到端、检索召回端到端、渠道面板整页可改扫描。
