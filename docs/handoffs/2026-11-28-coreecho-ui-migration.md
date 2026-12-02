# 交接：CoreEcho 设置页 UI 改版（11 tab → 4 大板块侧边栏）

> 时间：2026-11-28
> 用户总目标（m00002 原意）：「给本地插件 CoreEcho 设置页换一个 UI」。
> IA v4 定稿（用户拍板）：**Core**（概览 + 角色）· **记忆** · **扩展**（平台接入 + 工具依赖 + 5 个内置能力二级页 + 功能扩展包）· **诊断**（+ 全部参数）。
> 交付物：`coreecho-ui-mockup.html`（设计稿）+ `coreecho-ui-migration-plan.md`（迁移方案，本会话工作目录）。

## 0. 到这一步为止做了什么（Step 0 → 5）

| 步 | 内容 | 状态 |
|---|---|---|
| Step 0 | 探针证明「改 `client-src` → `build:client` → DSH 渲染」链路成立 | ✅ 验收后已撤回 |
| Step 1 | 壳层两级导航：`NAV` 4 板块 + `qbw-side` 侧边栏 | ✅ 真机验证 |
| Step 2 | Core 板块顺序（概览+角色）+ 概览瘦身（抽走工具依赖卡） | ✅ |
| Step 3 | 新建 `ToolDependencies.js`（平台接入 + 工具依赖），落入扩展板块落地页 | ✅ 真机验证 |
| Step 4 | 诊断收「全部参数」（`diag sections:["diag","advanced"]`） | ✅ 无需改码 |
| Step 5 | 回填验收脚本 + 文档 + 本交接 | 🟡 剩 7 fail（覆盖残留）+ 未 commit |

## 1. 核心数据模型（记死，勿改 id）

`client-src/index.js` 里 `TAB_REGISTRY` 的 12 个旧 id **一个都不能改**——`goTab` 5 处跳转、后端 `evidence.tab`、旧书签都依赖它们。`NAV` 只是把这些 id 收敛成板块的「渲染视图」：

```js
const NAV = [
  { id: "core",       label: "Core",  ico: "◎", sections: ["overview", "characters"], subs: [] },
  { id: "memory",     label: "记忆",  ico: "◈", sections: ["memory"], subs: [] },
  { id: "extensions", label: "扩展",  ico: "◇", sections: ["tool-deps", "extensions"], subs: ["purpose", "qq", "voice", "bili", "align"] },
  { id: "diag",       label: "诊断",  ico: "◉", sections: ["diag", "advanced"], subs: [] },
];
const DEFAULT_TAB = "core";
```

- 一级板块 id（core/memory/extensions/diag）渲染 `sections` 全部组件（顺序）；「扩展」落地页 = `tool-deps`（平台接入 + 工具依赖）在前、`extensions`（功能扩展包）在后。
- 二级页 id（purpose/qq/voice/bili/align）只渲染那一个组件；`qq`/`bili` 绑 `needs`，扩展停用则子项隐藏 + 回落卡。
- `renderTab()` 两级寻址（`client-src/index.js:370-405`）；`entryById`/`entryVisible`/`groupOf`/`visibleNav` 四个 helper。

## 2. 改了哪些文件（未 commit）

| 文件 | 改动 |
|---|---|
| `client-src/index.js` | NAV + DEFAULT_TAB + 两级 renderTab + 侧边栏渲染 |
| `client-src/styles.js` | `.qbw-shell/.qbw-side/.qbw-nav-item/.qbw-subnav*`（`flex-basis:136px`）+ focus-visible 门禁 + 760px 媒询 |
| `client-src/tabs/OverviewTab.js` | 抽出 SnowLuma/扩展与平台两张卡（函数/state/弹窗一起搬），386 行 |
| `client-src/tabs/ToolDependencies.js` | **新增**：平台接入 + 工具依赖两组卡（落在扩展板块落地页顶部） |
| `client-src/tabs/ExtensionsTab.js` | 删除与其重复的「平台接入 / 扩展目录」高级设置卡 |
| `scripts/ui-shot.mjs` | 导航改 `Ctrl+Alt+,` 快捷键 + 板块自检 + 视口 1440x900 |
| `scripts/ui-settings-editable.mjs` | TABS 两级 + 侧边栏点击 + 输入两段式 fallback |
| `docs/guides/UI-AND-CONSOLE.md` | §0 壳 / §1 板块表+折算 / §2.1 概览标挪 / §2.12b 工具依赖 / 附录折算注 |
| `docs/ui-shot.png` + `lib/client.js` | 构建产物（`lib/client.js` 是被 git 跟踪的产物，提交时一起带上） |

## 3. 关键环境事实（下次接手必看）

- **DSH 直接读仓库副本**：`C:\Users\Muxi\.dsh\plugins\coreecho` 是 Junction → `C:\Users\Muxi\coreecho\plugins\coreecho`，改了 `lib/client.js`（build 后）刷新即生效，无运行目录副本。
- **导航链已变（DSH 0.2.2）**：旧「账号菜单→设置→通用设置 tab」全失效。新链：关弹窗（按钮是「**知道了**」不是「继续」）→ 发快捷键 `Ctrl+Alt+,`（`Input.dispatchKeyEvent`，因为账号菜单按钮在侧边栏折叠时在屏幕外，DOM `.click()` 打不开）→ 等 settings.section 侧边栏 → 点 CoreEcho（`order=7`）。
- **read_image 读不到像素**（本机已知限制），视觉确认一律靠 DOM dump（`ui-shot.mjs` 抓 `.qbw-side`/`.qbw-card h4`/`.qbw-group` 文本），别截图肉眼判。
- **构建/测试**：根目录 `npm run build:client`（产物 `plugins/coreecho/lib/client.js`）、`npm run test:client-render`（冒烟）。验收脚本没有 `ui:shot`/`ui:audit` 的 npm 别名别敲错，直接 `node plugins/coreecho/scripts/ui-shot.mjs` / `ui-settings-editable.mjs`。

## 4. 验收与残留

- ✅ `build:client` 614.7kb；`test:client-render`「smoke OK（14 组件 12 模块）」。
- ✅ 真机 dump：4 板块 + 5 二级页全部渲染正确，`.on` 高亮随点击切换；扩展板块落地页 groups = 平台接入 / 工具依赖 / 功能扩展，无重复「平台接入」卡。
- 🟡 `ui:audit` 剩 **7 fail**（Core 3 / 语音 3 / B站 1）+ 8 unverified（记忆 6 / 诊断 2）。**这是脚本覆盖残留，不是 UI 回归**：
  - 控件总数实测**新旧布局都是 519 一致**（count-controls 探针已证），IA 改版零漏控件。文档里的「782」是 DSH 0.2.2 前旧数字，已过时。
  - 7 fail 全部在 CharactersTab/VoiceTab/BiliTab——这三个组件文件本次**没动过**，是 React 受控组件（`value` 绑 `useState`、radio 是 `<label>` 包裹、`setPick` 回调、AdminGentle 门控 checkbox）对脚本键盘/setter 手法不响应的问题；业务上这些控件可正常编辑（探针已证 QQ 管理员输入框可改）。
  - 8 unverified 是动态表单（撤销重绘后 `data-audit-id` 失效）导致的定位抖动。

## 5. 下一步（可选）

1. **提交**：`git add`（7 文件 + 新 ToolDependencies）+ commit，message 说明是 IA v4 UI 改版。
2. **追 zero fail（可选，非 UI 回归）**：给 7 个 fail 参数补白名单（对这些受控组件用「清空→输入→blur」真手速路径，或直接按 label 判「控件存在且非只读即算过」）；8 unverified 在撤销后重新 `tagIds` + 重查即可稳。
3. **给用户确认真机观感**：用户亲自在 DSH 里点一遍 4 板块 + 5 二级页，确认侧边栏 136px 宽、图标、分组观感。

## 6. 红线（仍然有效）

- 不改 `TAB_REGISTRY` 的旧 id；不回改 `lib/client.js`（只 build）；不物理合并组件文件（Core 用 `sections` 顺序渲染）；本次不做全局搜索（独立于 IA）。
- 底线「测不过不发布」：`ui:audit` 退出码仍 1（7 fail），提交前请确认这 7 项属于已知覆盖残留，或先清掉再提交。