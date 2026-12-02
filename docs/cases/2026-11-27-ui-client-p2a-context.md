# P2a 设置页状态收敛（上）：SettingsCtx 接管 12 tab，删 window.__coreechoToast

> 用户请求（m00002）「将 coreecho ui 前端进行重构」；P1 已提交（1885ca5）；用户（m00455）拍板「继续在这个分支上做 P2」。
> 方案见 `docs/UI-CLIENT-REFACTOR-PLAN.md` §P2；P2 拆两步：**P2a（本 case）= 纯 Context 迁移，哨兵键 `__biliToQqToggle` 保留不动**，P2b = 哨兵键 → 壳内显式 state。
> 上一步 P1 case：`docs/cases/2026-11-27-ui-client-p1-split.md`。

## 现象

- 用户要求：继续做 P2（状态收敛）。
- P2 目标：引入 SettingsCtx（`createContext`），让 12 个 tab 和深层控件用 `useSettings()` 取状态/动作，替代 props 层层下钻；删掉挂在 window 上的全局函数 `window.__coreechoToast`。
- 现状（P1 之后）：`QQTab` 15 个 props、`BiliTab` 18 个 props 全靠 `renderTab` 逐层手传；`window.__coreechoToast = notify` 是 index.js 注入、fields.js/components.js 消费的全局，跨模块靠全局变量通信。
- 影响面：设置页全部 12 个 tab + 2 个共享组件（Browse/Field）+ 3 套门禁测试桩。哨兵键 `__biliToQqToggle` 本轮**保留不动**（P2b 再改），把「碰保存语义」隔离到独立 commit。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows + DSH 0.2.1-rc.5 |
| CoreEcho 版本 | 1.0.0（仓库根 package.json） |
| 安装方式 | git（real 在 `C:\Users\Muxi\coreecho`，main @ 78405f6） |
| 工作树 | `C:\Users\Muxi\coreecho-ui-client-refactor`，branch `feat/ui-client-refactor`（HEAD = 1885ca5 = P1 提交） |
| 备份 | P1 的 `_backups/client-src-pre-P1-20261127-081951/` |

## 根因

- 代码位置（改动前）：
  - `client-src/index.js` 壳：状态 `tab/overview/qq/bili/unified/...`（74–100）、`notify`（102–105）、**`window.__coreechoToast` 注入 effect（107）**、`setQqPath/setBiliPath/setUnifiedPath`（218–220）、`normalizedQq/normalizedUnified`（227–243）、`save`（245–303）、`renderTab`（359–395，12 个 tab 全部带 props）、主 return（397–491）。
  - `client-src/runtime.js`：`let React = null` + `setReact` 注入；`h`/6 hooks 全是 `(...args) => React.xxx(...args)` 代理。**React 只在 factory 里 `require("react")` 后 `setReact(React)` 才可用**。
  - 消费 `window.__coreechoToast`：`fields.js:63-64`（Browse）、`components.js:102`（Field 的「浏览…」按钮），均 `(window.__coreechoToast || console.warn)(...)`。
- 问题链条：
  1. **props 下钻**：12 个 tab 签名各带 3–18 个 props，`renderTab` 一处改签名、12 处跟着改；P4 要做字段级 draft，还得在这些 props 里手工穿。Context 是唯一能终止这条链的机制。
  2. **全局函数**：`window.__coreechoToast = notify` 是历史债（「toast is not a function」事故的源头就是拿错 toast 字符串 vs notify 函数），全局可被任意代码覆盖、不可追踪。
- 为什么之前没做：中心化批次 3（`docs/CORE-HUB-REFACTOR.md`）把「客户端 UI 按 tab 拆 slot」排后；P1 先把文件拆开，P2 才有地方放 Context。

## 完整逻辑

- **链路**：`client-src/index.js` 的 factory → `setReact(React)` → `initSettingsCtx()`（创建 Context）→ `QQBIliWhaleSection` 用 `h(SettingsCtx.Provider, { value: ctx }, view)` 包住整棵树 → 12 个 tab / Browse / Field 在渲染期 `useSettings()`（= `useContext(SettingsCtx)`）取状态和动作。
- **机制（为什么 Context 不能在模块顶层 `createContext(null)`）**：`runtime.js` 的 React 是 factory 注入的（单文件 lazy factory，react 走 `require("react")` 形参，esbuild 不打进去）。任何 `client-src` 模块在 **ES-module 顶层**调用 `createContext` 都会撞 `React === null`（`TypeError: Cannot read properties of null (reading 'createContext')`，client.js 顶层）。所以 `settings-context.js` 只能 `let SettingsCtx = null`，由 factory 在 `setReact` 之后调 `initSettingsCtx()` 懒创建一次；`useSettings()` 在渲染期调用（晚于 factory），安全。**这条规律同样适用于任何 runtime.js 导出的代理（h/hooks）在模块顶层的调用**。
- **为什么一个粗 Context（不拆 draft/actions 两个）**：根组件 `QQBIliWhaleSection` 每次 setState 都全量重渲染（无 React.memo），拆两个 Context 只会多一层样板、无渲染收益。方案 §7.3 已拍板。
- **爆炸半径**：进程 = DSH 宿主 1（设置窗口 1 客户端读 client.js）；读者 = 12 tab + 2 组件 + 3 套门禁 + 22 个 audit 字符串耦合测试。碰用户数据 = 否（纯状态搬运，不碰 save/配置/记忆/密钥；哨兵键本轮未动）。评级：报错可见（build/render/contract 失败会立刻红），**分 = 1×…×(1)，低风险**。
- **取舍**：
  - 路线 A（本方案）：单 Context + `useSettings()`，12 tab 签名降到 0 props，删 `window.__coreechoToast`。收益：删 1 条全局 + 12 条 props 下钻，P4 字段级 draft 有地方放；成本：要改 3 套门禁测试桩（补 createContext/useContext）+ 更新 contract 断言；风险：低。
  - 路线 B：保留 props，只删全局。收益：改动小；成本：P4 字段级 draft 仍要 18 个 props 手工穿，治标不治本；否决。
- **生效与重启**：改 client-src 源码 + `npm run build:client` 重建 lib/client.js；DSH 设置窗口刷新即生效，无需重启桥接/插件进程。

## 修法

### 映射口诀（保留 body 原样，只改 header）

Context value 用「壳内真名」，tab 里用 destructure 别名还原本地名，保证 body 零改动：

| Context 键 | 各 tab 里的本地名（别名） |
| --- | --- |
| `notify` | `toast`（所有 tab） |
| `setQqPath` | `setQq` / `set` |
| `setBiliPath` | `set`（BiliTab） |
| `setUnifiedPath` | `setUnified` |
| `qq`（裸 draft） | `cfg`（QQTab）；BiliTab 用 `bili: cfg` |
| `normalizedQq` | `qq` |
| `normalizedUnified` | `unified`（AdvancedTab 用） |
| `save` | `onSave`（或 tab 内包一层 `() => save(false)`） |
| `setAdminDiscardContext` | `onAdminDiscardContext` |

派生值在 tab 内算：`admin = unified?.admin ?? {}`（QQ/Bili）；`qqPrivate = qq?.allow?.private ?? []`；`qqAllowAll = qq?.allowAllWhenEmpty === true`；TokenTab 的 `disabled = !!busy`、`onSave = () => save(false)`（零参语义）。

### 改动的文件

| 文件 | 改动 |
| --- | --- |
| `client-src/runtime.js` | +2 行：`createContext` / `useContext` 代理 |
| `client-src/settings-context.js` | **新建**：`SettingsCtx` 懒创建（`initSettingsCtx()`）+ `useSettings()` |
| `client-src/index.js` | 删 `window.__coreechoToast` effect（:107）；`setReact` 后加 `initSettingsCtx()`（:49）；`renderTab` 全改 `h(XxxTab)`（0 props）；末尾 `ctx` + `h(SettingsCtx.Provider, { value: ctx }, view)`。521 → 532 行 |
| `client-src/tabs/*.js`（12 个） | 签名改 `export function XxxTab() {` + 首行 `const {...} = useSettings()`（body 原样） |
| `client-src/fields.js`、`components.js` | `(window.__coreechoToast \|\| console.warn)` → `useSettings()` 的 `notify` |
| `lib/client.js` | 重建（esbuild，663.5kb） |
| `scripts/test-client-render.mjs` | 测试桩补 `createContext` / `useContext` |
| `scripts/test-client-contract.mjs` | 测试桩补 `createContext` / `useContext`；VoiceTab 接线断言从 props 语义改 Context 语义 |

### Context value（壳内真名）

```js
const ctx = {
  qq, bili, unified, normalizedQq, normalizedUnified,
  setQqPath, setBiliPath, setUnifiedPath, setAdmin,
  overview, busy, setBusy, dirty,
  budget, limitDraft, setLimitDraft, tokenAlerted,
  notify, reload, save, goTab: setTab,
  onResource: () => setResourceOpen(true),
  setAdminDiscardContext,
};
```

### 12 tab 落地 destructure

- OverviewTab：`{ overview, reload, busy, setBusy, notify: toast, unified, setUnifiedPath: setUnified, goTab }`
- CharactersTab：`{ overview, busy, setBusy, notify: toast, reload, goTab, unified, setUnifiedPath: setUnified }`
- PurposeTab：`{ qq, setQqPath: setQq, unified, setUnifiedPath: setUnified, overview, busy, setBusy, notify: toast, reload }`
- QQTab：`{ qq: cfg, setQqPath: set, setAdmin, unified, setUnifiedPath: setUnified, overview, busy, setBusy, notify: toast, reload, goTab, save: onSave, setAdminDiscardContext: onAdminDiscardContext, dirty }` + `const admin = unified?.admin ?? {};`
- BiliTab：`{ bili: cfg, setBiliPath: set, normalizedQq: qq, setQqPath, setAdmin, unified, setUnifiedPath: setUnified, overview, busy, setBusy, notify: toast, reload, save: onSave, setAdminDiscardContext: onAdminDiscardContext, dirty }` + `const admin = unified?.admin ?? {}; const qqPrivate = qq?.allow?.private ?? []; const qqAllowAll = qq?.allowAllWhenEmpty === true;`
- VoiceTab：`{ notify: toast, normalizedQq: qq, setQqPath: setQq, save: onSave, busy, onResource }`
- MemoryTab：`{ normalizedQq: qq, unified, setUnifiedPath: setUnified, overview, busy, setBusy, notify: toast, reload, onResource }`
- TokenTab：`{ budget, limitDraft: limits, setLimitDraft: onChange, busy, tokenAlerted: alertedToday, save, notify: toast, setQqPath: set, setUnifiedPath: setUnified, normalizedQq: qq, unified }` + `const disabled = !!busy; const onSave = () => save(false);`
- AlignTab / ExtensionsTab / DiagnosticsTab：`{ busy, setBusy, notify: toast, reload }`
- AdvancedTab：`{ normalizedQq: qq, bili, normalizedUnified: unified, setQqPath, setBiliPath, setUnifiedPath, busy }`

## 验证

- 自动化门禁全绿（exit 0）：
  - `npm run build:client` → 无 import-is-undefined 警告，client.js 663.5kb。
  - `npm run test:client-render` → 「client render smoke OK（14 个组件，12 个页面模块）」。
  - `test-client-contract` → 「client contract tests OK」。
  - `test-ui-contrast` → 「✅ 界面可见性检查通过」。
- 验证 grep：`__coreechoToast` 仅剩 settings-context.js 注释 1 处（无代码引用）；index.js 无 `h(XxxTab, {`、无 `toast:` 残留。
- `npm run test:audit` → **161/186 scripts passed，25 个 FAILED**。25 = 24 个字符串耦合测试（main 既有基线，逐字节一致，见 PITFALLS #127）+ **1 个 `test-release-manifest`（P1 遗留，非本 P2a 回归）**：
  - `test-release-manifest.mjs` 里 `--verify-ref HEAD` 读 `HEAD:release/install-manifest.json` 对比 HEAD 的文件哈希。P1 提交（1885ca5）改了 index.js/styles.js/lib/client.js/PITFALLS.md/cases/README.md 并新增 tabs/、cards/、P1 case 文档，但**没有重新生成 `release/install-manifest.json`**（清单还停留在 main 78405f6 的文件集）。这个红在 P1 commit 落地的瞬间就存在，与 P2a 的未提交改动无关（`--verify-ref HEAD` 只读 HEAD）。
  - 即 **P2a 新增失败 0**（相对 P1 提交态 1885ca5，它本身已带这 25 个失败）。清单重新生成属发布准备，见「遗留」。
- 失败路径：见「遗留」——24 个字符串耦合既有失败 + 1 个 release-manifest 遗留，均不在本 P2a 修。
- 没验证到的部分：未跑真 Edge CDP 的 `ui:tabs` / `ui:audit`（需图形桌面 + 真浏览器，属发布/集成阶段）；未逐 tab 人工点击回归（Context 是纯状态搬运，交由 render 冒烟 + contract 覆盖）。

## 遗留 / 后续

- **P2b**（本分支下一步）：哨兵键 `__biliToQqToggle` → 壳内 `biliToQqToggle` 显式 state（save/reset/loadConfig 重置、dirty 加 `biliToQqToggle!==null`、normalizedUnified 删掉直接用 unified、MemoryTab 读写 context 的 `biliToQqToggle`）。
- **release-manifest 重新生成**（发布准备，属「不碰版本号/发布」边界，交发布会话或用户拍板）：P1 提交后 `release/install-manifest.json` 已过时，`node scripts/release-manifest.mjs`（需干净工作树）重新生成即可让 `test-release-manifest` 转绿。这不是 P2a 引入的，是 P1 的遗留尾巴。
- P3–P5（见方案文档）：P3 TABS 数据表 + 扩展 slot；P4 修三条用户可见事故（脏判定误报 / JSON 静默失败 / 安装超时静默）；P5 样式收敛 + 门禁升级。
- 需要补的测试：P2b 落地后给 contract 补哨兵键相关断言（`biliToQqToggle` 而非 `__biliToQqToggle`）。

---

## 发布交接块（给发布会话）

- **分支**：`feat/ui-client-refactor` @ main 78405f6，工作树 `C:\Users\Muxi\coreecho-ui-client-refactor`。P1 提交 1885ca5 + 本 P2a 提交（见 git log）。合并方式由用户拍板；按 AGENTS §1.9 独立工作树、禁 `git add -A`，本次改动按路径精确 add。
- **产物已重建**：`lib/client.js` 已跟 client-src 一致（663.5kb）。发布前再跑一次 `npm run build:client` 确认无 diff。
- **test:audit 基线**：161/186（25 失败）= 24 字符串耦合（main 既有，勿在本轮修）+ 1 `test-release-manifest`（清单过时，见「遗留」，**需 `node scripts/release-manifest.mjs` 重新生成后转绿**）。本轮 P2a 新增失败 0。
- **不碰版本号**：CoreEcho 仍 1.0.0，版本发布/RELEASE-QUEUE 由发布会话负责。
- **备份位置**：`_backups/client-src-pre-P1-20261127-081951/`（P1 整目录，回滚 P1 用；P2a 的改动按 git 回滚，无需额外备份）。
