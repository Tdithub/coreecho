# P5 设置页样式收敛：写死颜色 → 主题 token，可见性门禁扩到源码

- 用户请求：m02495「继续」（P1→P5 路线图最后一段）。
- 上一步：[P4 案例](2026-11-27-ui-client-p4-form-layer.md)（表单层三条用户可见问题）。
- 方案来源：docs/UI-CLIENT-REFACTOR-PLAN.md §P5 + docs/guides/UI-AND-CONSOLE.md §四「样式散落」。

## 现象

设置页（client-src 548 处 `style: {`）里，同一个语义色被 8 个文件各写一遍：

- 危险红 `rgba(192,57,43,.12)` / `#c0392b` 出现在 components.js、VoiceTab.js、QQTab.js、memory-cards.js、index.js；
- 提示蓝 `#7fb0ff`、警示黄 `rgba(191,116,0,.16)` 同理；
- 深色主题下弹窗蒙层写死 `rgba(0,0,0,.45)`，浅色主题下明显偏重。

更麻烦的是**门禁看不见这些**：`test-ui-contrast.mjs` 之前只扫打包产物 `lib/client.js` 里的 CSS 规则（`\.qbw-modal\{...\}` 那种），而内联 `style: { color: "#c0392b" }` 根本不进那几段选择器，于是「界面可见性检查通过」这句话对内联色是空的。

## 环境

| 项 | 值 |
| --- | --- |
| 分支 | `refactor/tab-registry` @ `0c7f59b`（含 P1–P4） |
| 工作树 | `C:\Users\Muxi\coreecho-ui-client-refactor` |
| 备份 | `_backups/p5a-colors.cjs`、`_backups/p5b-utility.cjs`（两个脚本本身即回放凭据）、`_backups/client-src-pre-P1-20261127-081951/` |
| 体量实测 | `style: {` 548 处；单属性 spacing 字面量 230 处；裸色 48 处（其中 styles.js 32 处是令牌定义，正常） |

## 根因

没有任何一层强制「颜色只能来自 token」：

1. CSS 层（styles.js）有 165 个 `.qbw-*` 类且已改用 CSS 变量，但组件一律用内联 style 覆盖它；
2. 内联 style 没有 lint，写 `#c0392b` 和写 `var(--qbw-err-text)` 在构建时完全等价；
3. 门禁只 grep 产物 CSS，不 grep 源码 → 回归无感。

所以问题不是「谁写错了」，而是**没有单一颜色来源**。

## 完整逻辑

- **链路**：`client-src/components.js` 的 `Field`/`JsonCell`/`Btn` 等 → 各 tab 内联 style → esbuild 打包进 `lib/client.js` → 设置页 iframe 里按 CSS 层叠生效。内联 style 优先级最高，`.qbw-*` 里的主题变量被就地覆盖。
- **机制**：`test-ui-contrast.mjs` 的 6 条断言全部基于 `css`（`lib/client.js` 全文）里的**选择器文本**：`.qbw-modal{...}`、`.qbw-app{...}`、`.qbw-btn:hover`。内联 style 只出现在 JS 字符串里，不构成选择器，因此不会被任何一条命中。
- **爆炸半径**：P5 只动样式表达（颜色来源 + spacing 工具类），不动任何逻辑、不改接口、不改类名。回滚 = `git checkout -- plugins/coreecho/client-src plugins/coreecho/lib/client.js`。
- **取舍**：
  - 颜色：全量 token 化（收益可验证：门禁能永久钉住 → 值得做）。
  - spacing：只做**安全子集**（props 里完全没有 `className` 的 36 处，纯新增类名，无覆盖风险）；带 className 的 194 处留作 P5c，因为它们要么得改三元表达式、要么得重排属性顺序，**必须真浏览器截图验证**才能确认没丢基类。第一版按行猜 className 硬并，直接造出 12 个 `Duplicate key "className"`（后者静默覆盖前者，`qbw-card` 这类基类凭空消失）——这个错误在没有截图的情况下根本看不出来，所以退回安全子集。
- **生效方式**：纯前端产物变化，`npm run build:client` 后重载设置页即生效，无状态迁移、无重启需求。

## 修法

### P5a：颜色 → token（18 处精确替换，8 个文件）

`_backups/p5a-colors.cjs`，每处断言命中数，不符不写。styles.js 新增令牌：

`--qbw-line-faint`(.18) / `--qbw-line-mid`(.22) / `--qbw-surface-tint`(.06) / `--qbw-ok-tint` / `--qbw-err-tint` / `--qbw-warn-tint` / `--qbw-ok-border` / `--qbw-err-border` / `--qbw-warn-border` / `--qbw-warn-strong` / `--qbw-backdrop` / `--qbw-shadow-modal` / `--qbw-scan-white`

结果：`client-src` 内联裸色 **0 处**（styles.js 除外）。

### P5b：spacing 工具类（安全子集）

`_backups/p5b-utility.cjs`：从 `style: {` 的 `{` 向前后各找一次 props 对象的 `{}` 边界（`matchForward`/`matchBackward` 处理 `(){}/[]` 嵌套），**props 对象里出现 `className:` 就跳过**；否则把 `style: { marginTop: "6px" }` 换成 `className: "qbw-u-mt6"`。

styles.js 新增 `.qbw-u-mt2/mt3/mt4/mt6/mt8/mt10/mt12/mt14`、`.qbw-u-mb4/mb6/mb8/mb10`、`.qbw-u-center`、`.qbw-u-nowrap`。

结果：转换 36 处（9 文件），跳过 194 处带 className 的。工具类使用数 39（36 处 + styles.js 定义 3 行注释命中）。

### 门禁升级：`plugins/coreecho/scripts/test-ui-contrast.mjs`

新增第 7、8 条：

7. 递归扫 `client-src/**/*.js`（排除 `styles.js`）逐行查 `#hex` / `rgb(` / `rgba(`，有命中就报 `文件:行: 内容` 并 fail；
8. `.qbw-modal` / `.qbw-modal-backdrop` 选择器必须存在（防止有人拆样式后第 1 条静默失效）。

**负向实测**：临时目录放一个 `client-src/nested/bad.js`（`style: { color: "#c0392b" }`）→ exit 1 并打印
`client-src\nested\bad.js:1: const x = h("div", { style: { color: "#c0392b" } });`；真实仓库 0 命中通过。

## 验证

- `node --check` 无（纯 JSX-free 源码，由 build 代验）
- `npm run build:client` → **606.9 KB**，**0 warning**（尤其 0 个 `Duplicate key "className"`）
- `npm run test:client-render` → 「client render smoke OK（13 个组件，11 个页面模块）」
- `node plugins/coreecho/scripts/test-client-contract.mjs` → 「client contract tests OK」
- `node plugins/coreecho/scripts/test-ui-contrast.mjs` → 「✅ 界面可见性检查通过」（并做了上述负向实测）
- 手动 grep 复核：`client-src` 内联裸色 0；残留单属性 spacing 194 处（全部带 className，属 P5c 范围）

### 截图验收（2026-11-27 补做）

用 headless Edge + CDP 打真 DSH（`http://127.0.0.1:56563`）→ 账号菜单 → 设置 → CoreEcho，逐页签截深浅两色：

| 页签 | light | dark | 该页 `.qbw-u-*` 元素 |
| --- | --- | --- | --- |
| 概览 | ✅ | ✅ | 0 |
| QQ | ✅ | ✅ | 0 |
| 语音 | ✅ | ✅ | 1（`qbw-u-mt8`） |
| B站 | ✅ | ✅ | 1–337（列表渲染条数随数据变） |
| 全部参数 | ✅ | ✅ | 0 |

- 产物：`_backups/shots/p5-<页签>-<light|dark>.png`（10 张）；脚本 `_backups/p5-shot-tabs.mjs`（可重跑，`SHOT_THEME`/`SHOT_TABS` 环境变量控制）。
- **怎么确认看到的是 P5 而不是宿主缓存里的旧包**：在页面里 `fetch` 它自己加载的 `coreecho/client.js` 聚合 URL，断言正文含 `TAB_REGISTRY`（P3）与 `touched.size > 0`（P4a）→ 命中；同时 DOM 里 `.qbw-tab` 恰好 11 个、`[class*="qbw-u-"]` 有命中。
- **结论**：深浅两主题下卡片/表单/按钮/提示条的边框、文字、间距均正常，没有重叠、塌陷或串色；P5a 的 token 在 dark 下确实跟随（整页转深、文字转浅）。
- **代价说明**：为让 headless Edge 截到 P5 版本，主干 `C:\Users\Muxi\coreecho` 临时 `git checkout --detach 3a28933`（DSH 的 coreecho 是 junction 指向主干），截完立即 `git checkout main` 回到 `e0d9373`，工作树干净。`src/` 在 e0d9373 与 3a28933 之间逐字节相同，所以桥接/QQ/B站运行时没被换过。

### 没验证到的部分

- **其余 194 处带 className 的 spacing** 未动，所以也没验；它们是 P5c 的范围。
- 只在 1400×1100 视口下看，窄屏（手机宽）与缩放比例未验。

### 截图顺带发现的遗留（非 P5 引入）

- 概览「错误报告 / 限制提醒」里仍有几条**旧跑出来的**「Token 防爆破：本次醒来最多发 12 条」报告，卡片上的「去改设置」指向 `QQ → 高级设置 → Token 防爆破`——该分组已在 2026-11-27 随 token-guard 一起删掉，点了会进死路。这是删功能时没清理历史诊断数据的后果，已记入 PITFALLS，待定处置（改为指向现有设置或提供批量忽略）。

## 遗留

- **P5c（需截图验证）**：194 处带 className 的单属性 spacing，以及 548 处里其余的结构化样式（padding/gap/fontSize 等）。做法应是「先出截图基线 → 每文件单独改 → 截图 diff」，不能批量脚本硬改（本次已经用 12 个 duplicate-key 证明过）。
- **P2–P5 之外的扩展 UI slot**：`extensions/qq`、`extensions/bili` 仍只有后端 `registerApi`，客户端页签在 `TAB_REGISTRY` 里内联，真正的 slot 化要改 ExtensionHost 契约。

## 发布交接块

- 分支：`refactor/tab-registry`，基于 `main` @ `0c7f59b`（含 P1 1885ca5 / P2a a55c3f1 / P2b ddbc085 / 更新子系统移除 ddf7fc5 / 清单 5905e5f / token 额度移除 58dc900 e811c13 / token-guard 移除 e7234ff e0d9373 / P3 9f81ff7 / P4 7140965 1c2c9b1 d81be48）。
- 产物：`plugins/coreecho/lib/client.js` 已重建（606.9 KB），与源码同步。
- 门禁：build:client / test:client-render / test-client-contract / test-ui-contrast 全绿；`test-release-manifest` 需在本轮最后一个内容提交之后重生成（上一轮踩过顺序坑，见 PITFALLS）。
- 回滚：`git checkout -- plugins/coreecho/client-src plugins/coreecho/lib/client.js`（P5 全部改动集中在 14 个源文件 + 1 个门禁脚本）。
- 版本号：**不碰**（用户拍板；发布流程单独负责）。