# 设置页页签收敛为数据表（P3 tab registry）

> 引用：用户 m02107「接p3」；方案 [UI-CLIENT-REFACTOR-PLAN.md](../UI-CLIENT-REFACTOR-PLAN.md) §P3；上一步 case [P2b](2026-11-27-ui-client-p2b-toggle.md)、[P2a](2026-11-27-ui-client-p2a-context.md)、[P1](2026-11-27-ui-client-p1-split.md)。

## 现象

P1/P2 之后设置页已拆成 12 个文件、状态走 Context，但「有哪些页签」这件事还是三个地方手写同一份清单：

- `client-src/index.js` 的 `TABS` 数组（`[["overview", "概览"], ...]`）——11 条；
- `renderTab()` 里 11 条 `if (tab === "overview") return h(OverviewTab);` 链；
- `visibleTabs = TABS.filter(...)` 里两条硬编码 `if (id === "qq" && !qqExtensionOn)`、`if (id === "bili" && !biliExtensionOn)`。

加一个页签要改三处，且「这个页签依赖哪个扩展」这个事实没有声明，只能靠 `visibleTabs` 里两条特例表达。中心化批次 3（页签声明式）欠的就是这一层数据表。

## 环境

| 项 | 值 |
|---|---|
| 系统 / DSH 版本 | Windows，DeepSeek Harness（资源内 checkout） |
| CoreEcho 版本 | v1.0.0（未动版本号） |
| 安装方式 | git worktree，主仓库 C:\Users\Muxi\coreecho |
| 工作树 | C:\Users\Muxi\coreecho-ui-client-refactor |
| 分支 | refactor/tab-registry（base e0d9373 = main；已含 P1/P2a/P2b/移除更新子系统/移除 token 额度/token-guard） |
| 备份 | P1 起即无备份需要（纯客户端结构改动，可 git revert）；client-src 改动前快照见 `_backups/client-src-pre-P1-20261127-081951/` |

## 根因

1. P1 只做机械搬家，把组件搬出去，没有动「页签清单」这种跨页签的元数据；P2 只动状态接线。页签元数据是三处重复 + 两条特例的遗留形态。
2. 页签的真实构成有两类：普通页签（component 自足）和**依赖扩展**的页签（QQ/B站，扩展停用要隐藏 + 旧书签落进来要给出路）。后者需要「needs」这种声明式字段，否则无法从数据层表达。
3. 「扩展提供 UI」的彻底 slot 化依赖宿主能力，当前 ExtensionHost 只提供后端 `api.registerApi` 路由（`extensions/qq/index.js`、`extensions/bili/index.js` 都是纯自足后端扩展、零 import 宿主、不提供 UI），QQTab/BiliTab 组件仍内联在 client-src 打包进 `lib/client.js`。

## 完整逻辑

- **链路**：`TAB_REGISTRY`（数据表，每项 `{ id, label, component, needs? }`）→ `visibleTabs = TAB_REGISTRY.filter((entry) => !entry.needs || extEnabled(entry.needs))` → 页签条 `visibleTabs.map((entry) => h("button", ...))` → 内容区 `renderTab()` = `TAB_REGISTRY.find((t) => t.id === tab)` → `h(entry.component)`；若 `entry.needs` 且扩展停用，渲染 `EXTENSION_TAB_FALLBACK[entry.needs]` 回落卡。
- **机制**：
  - `needs` 是唯一声明式依赖关系：`extEnabled(id)` 从 `overview.extensions` 查（缺省视为启用），与 P2 的 Context 无关，仍由壳组件闭包持有。
  - 回落卡文案从 `renderTab` 里两段 if 分支搬进 `EXTENSION_TAB_FALLBACK`，文案不变（只在「旧书签直达被隐藏页签」时出现）。
  - `TABS` 与 `QQ_EXTENSION_ID`/`BILI_EXTENSION_ID` 两个常量整体删除。
- **爆炸半径**：`client-src/index.js`（注册表 + visibleTabs + renderTab + 页签 map，均在 `QQBIliWhaleSection` 内）、`test-client-contract.mjs` 4 条断言（旧数组格式 → 注册表格式）、`extensions/bili/index.js` 一行注释、`lib/client.js` 重打包。无后端改动、无数据结构改动、无新增 API。
- **取舍**：
  - **只做数据表 + 查表，不做扩展 UI slot**：ExtensionHost 目前只做后端路由，硬做 slot 要新引入「扩展 manifest 声明 UI + 宿主渲染扩展组件」协议，超出 P3 范围且与现有打包方式冲突（扩展代码不在 client bundle 里）。方案 §7.4 本就允许后延。
  - **保留 `visibleTabs` 变量名**：`scripts/test-bili-extension.mjs:82` 断言 `client.includes('visibleTabs')`，改名会误伤既有门禁且无收益。
  - **回落卡不删**：扩展停用后旧书签/跳转仍可能落到 qq/bili tab，必须给「去扩展页开启」的出路。
- **生效重启**：改的是设置页客户端代码，`npm run build:client` 重打包后刷新设置页即生效；无桥接重启需求。

## 修法

| 文件 | 改动 |
|---|---|
| plugins/coreecho/client-src/index.js | `TABS` → `TAB_REGISTRY`（11 条，qq/bili 带 `needs`）；新增 `EXTENSION_TAB_FALLBACK`；删 `QQ_EXTENSION_ID`/`BILI_EXTENSION_ID`；`qqExtensionOn/biliExtensionOn` → `extEnabled(id)`；`visibleTabs` 改 filter by needs；`renderTab` if 链 → 查表 + 回落卡；页签条 map 改 `entry.label` |
| plugins/coreecho/scripts/test-client-contract.mjs | :133 `["purpose", "目的"]` → `id: "purpose", label: "目的"`；:228 `BILI_EXTENSION_ID` → `needs: "bili"` + 新增 `needs: "qq"`；:369/:380 `h(VoiceTab)` → `component: VoiceTab` + `h(entry.component)` |
| plugins/coreecho/extensions/bili/index.js | :14 注释 `BILI_EXTENSION_ID="bili"` → `页签注册表 needs:"bili"` |
| plugins/coreecho/lib/client.js | rebuild（601.0kb） |

## 验证

- `npm run build:client` → 601.0kb，无 import-is-undefined 警告。
- `npm run test:client-render` → 「client render smoke OK（13 个组件，11 个页面模块）」（页签数 11 与移除 token 额度后一致）。
- `node plugins/coreecho/scripts/test-client-contract.mjs` → 「client contract tests OK」。
- `node plugins/coreecho/scripts/test-ui-contrast.mjs` → 「✅ 界面可见性检查通过」。
- `npm run test:audit` → 对比 main 基线 21 失败，**新增 0**（脚本总数 180 不变：P3 只改 client + 改断言，不增删测试文件）。
- **没验证到的部分**：真 Edge CDP 的 `ui:tabs`/`ui:audit` 截图对比（需图形桌面 + 真浏览器），属发布/集成阶段。
- 语义核验：`grep` 确认 `QQ_EXTENSION_ID`/`BILI_EXTENSION_ID`/`["xxx", "标签"]` 除 lib/client.js 旧产物外无残留；`TAB_REGISTRY`/`EXTENSION_TAB_FALLBACK`/`extEnabled` 各一处定义。

## 遗留

- **扩展 UI slot 未做**（P3 的理想形态）：等宿主提供「扩展 manifest 声明 UI + 渲染扩展组件」能力后，扩展往 `TAB_REGISTRY` append `{id,label,component,needs}` 即完成 slot 化。当前注册表已是数据表，接入成本低。
- P4（字段级 draft / JSON 硬失败 / 长任务超时可见）、P5（样式收敛 + 全量禁裸色）未做。
- `tabs/OverviewTab.js` 仍是单函数 761 行（P1 机械搬家不拆单函数；如需可再拆卡）。

## 发布交接块

- **分支/基点**：`refactor/tab-registry`，base `e0d9373`（= main）。
- **产物**：`plugins/coreecho/lib/client.js` 已重建（601.0kb），与源码同步。
- **门禁**：build:client / test:client-render / test-client-contract / test-ui-contrast 全绿；audit 21 失败与 main 基线逐名一致、新增 0。
- **版本号**：未动（发布时统一处理）。
- **回滚**：`git revert <commit>`（纯客户端改动，无数据迁移、无后端协议变化）；或从 `_backups/client-src-pre-P1-20261127-081951/` 取回旧 client-src（P1 前快照，仅保证可读）。