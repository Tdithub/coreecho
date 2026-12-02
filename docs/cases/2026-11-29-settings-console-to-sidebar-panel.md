# 设置控制台整体搬进左侧栏面板（v6 风格落地）

## 现象

- 用户（m00002）「打算重构 croeecho 的 iu，将设置的功能转移到 dsh 的侧边栏，再重设计风格」。
- 上一版（2026-11-28，见 `2026-11-28-gate-events-to-sidebar-panel.md`）只把**通知流**搬进左侧栏全局面板，设置控制台本体仍住在「设置 → CoreEcho」的 `settings.section` 里，壳是弹窗卡片（`max-width:1020px` + 描边圆角阴影 + `max-height:calc(100vh - 24px)` + sticky 底栏）。
- 用户的痛点是两条：① 设置弹窗篇幅小，改一次参数要在弹窗里跳 11 个页签；② 「ui 改动还不够彻底，风格还是一样，只是换了排列」——上一版证明了「能搬」，但没证明「搬完值得用」。
- 影响面：纯 UI 与挂载点。所有接口、草稿模型、`save()` 链路、`TAB_REGISTRY` 的 11 个旧 id 一行没改。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 0.2.2（`main` 是 keyed slot、`sidebar.panellist` 是 list slot） |
| 仓库 | `C:\Users\Muxi\coreecho`，分支 `dev`，起点 HEAD `95d0c4e` |
| 构建 | `node scripts/build-client.mjs`（**没有 npm script 条目**，要手敲）→ `lib/client.js` 641.7kb |
| 生效方式 | `.dsh\plugins\coreecho` 是 Junction → 仓库，build 完刷新页面即生效，不重启进程 |
| 验证宿主 | headless Edge 158.0.4370.45，CDP，`DSH_URL=http://127.0.0.1:50478`，1440x900 |

## 做法

- 设计先行：`workspace\coreecho-ui-mockup-v{2..6}.html` 五轮迭代，v6 由用户看过截图后批准（m00222「先按这样搬迁」）。样式参考抽出成 `workspace\v6-style-reference.css`（553 行），移植只读它，不读 1208 行的 HTML。
- **类名原地存活**（决定性约束）：`scripts/test-ui-contrast.mjs:44` 有正则 `/\.qbw-app\{[^}]*color:var\(--dsw-alias-label-primary\)/`，且一批 `qbw-` 选择器被 5 个 ui 脚本硬编码。所以 v6 观感靠**改 CSS 语义**达成，不改类名 —— 壳层从弹窗卡片变成全出血面板，`.qbw-app` 仍是 `.qbw-app`。
- 壳层改造（`client-src/styles.js` 整份重写 + `client-src/index.js` view 段重写）：
  - `.qbw-app` = flex row / `height:100%` / 无描边圆角；`.qbw-side` = 92px 纵向板块导航（深海渐变 + `::after` 鲸背剪影 `qbw-swim`）；`.qbw-shell` 退化成右列。
  - `.qbw-head` 不再 `overflow:hidden`（否则裁掉抽屉），水光移进子层 `.qbw-head-fx`；标题跟随 `PAGE_META`。
  - `.qbw-foot` 去掉 `position:sticky`，是自然底栏；`.qbw-body` padding `4px 22px 24px`，`.qbw-pane` `max-width:960px; margin:0`（靠左）。
  - 行层级：`.qbw-row` `padding:11px 10px; margin:0 -10px; border-radius:9px; hover foam 4%`；`.qbw-label` 13px/600/`label-primary`；`.qbw-hint` 11.5px/400/`label-secondary`/`opacity .82`。行内 pill/switch/chip 用 `align-self:center` 对齐（`components.js` 的 `Row` 结构没动）。
  - 控件质感：`.qbw-btn` 四层投影（inset 顶 `--qbw-foam-9` / inset 底 `--qbw-shade` / 1px 锐影 / 3px 弥散）+ hover `translateY(-1px)` + active `scale(.98)` 内阴影；`.qbw-input` 内凹槽；`.qbw-switch` 32x18 `appearance:none` + `::after` 滑块。
  - 装饰变量全部 `color-mix` 派生（`--qbw-whale-cyan/deep`、`--qbw-foam`、`--qbw-brand-soft/line`、`--qbw-shade`），只在 `styles.js` 出现十六进制（该文件是门禁豁免项）；`@media (prefers-reduced-motion: reduce)` 全局降级。
- 新文件：
  - `client-src/panel/NotificationBell.js`（约 200 行）—— 吸收 `MonitorPanel.js`（已删）。`REMOVED_SETTING_PREFIXES` / `isRemoved` / `relTime` / `toneOf` / `kindOf` / `/gate-events?limit=30&includeAcked=0` 15s 轮询 / `ack(id|all)` / `mute(ev)`（timeout 先 `/timeout-mute` 再 fallthrough `/limit-mute`）原样搬来。签名 `NotificationBell({ open, onOpenChange, onGoTab })` 受控开合，诊断页能从面板内直接把它点开。新增 `known`/`fresh` 做「轮询里新冒出的条目闪一次」+ Escape 关抽屉。
  - `client-src/panel/WhaleMark.js`（46 行）—— `WhaleMark()` 画 42x30 鲸鱼（渐变 `url(#qbwWhaleG)`，色由 `.qbw-whale-g .s1/.s2{stop-color:var(--qbw-*)}` 给，文件里零十六进制）；`WhaleParticles()` 画 3 颗水珠 + 4 颗浮游微粒 + 1 个眼高光，`.qbw-whale-fx{position:absolute;inset:0}` 与 svg 盒重合，所以粒子 `left/top` 直接就是 viewBox 坐标。
  - `client-src/panel/SettingsJumpCard.js`（33 行）—— 设置页那张跳转卡，按钮调 `openMonitorPanel()`，返回 false 时落 `.qbw-jump-msg` 降级文案。
- 挂载点换位（`client-src/index.js` `apply()`）：
  | slot | 之前 | 之后 |
  | --- | --- | --- |
  | `main` key=`coreecho` | `MonitorPanel` | **`QQBIliWhaleSection`**（设置控制台本体） |
  | `settings.section` id=`coreecho` order=7 | `QQBIliWhaleSection` | **`SettingsJumpCard`**（注册保留：宿主按 id 寻址，深链 / `settings.section.icon` 依赖它） |
  | `sidebar.panellist` id=`coreecho` order=9 | `CoreEchoPanelIcon` | 不动 |
- `tabs/DiagnosticsTab.js`：`openMonitor()` 从「跳左栏图标 + 降级文案」改成 `ctx.openNotices()` 直接开抽屉（面板内不跳自己），删 `panelMsg` state。
- 波纹：`document` 上 `pointerdown` 委托，命中 `.qbw-btn/.qbw-nav-item/.qbw-subnav-item/.qbw-bell/.qbw-chip`（跳过 disabled）就插一个 `.qbw-ripple`，600ms 后自删。气泡 14 颗写死数值（`BUBBLES`），不用 `Math.random`，保证渲染可复现。

## 验证

- 三连契约门禁：`test-client-render` OK（13 组件 11 页面模块）/ `test-ui-contrast` OK / `test-client-contract` OK。
- `test:audit`（根 `scripts/test-audit.mjs`）：**157/179 通过，23 → 22 个 FAILED 与基线逐名一致、新增 0、意外修复 0**。
  - 中途一度 156/179：`test-theme-tokens.mjs` 的 `/\.qbw-btn:disabled,\.qbw-btn2:disabled/` 断了 —— styles.js 重写时把禁用规则只写在 `.qbw-btn` 上，次要/虚线按钮禁用时还留着 hover 投影。改回三选择器共用一条规则（顺带补 `filter:none`）后复位。这条不是「为了让测试过」，是真发现了一个视觉回归。
- `ui:audit`（`scripts/ui-settings-editable.mjs`，headless Edge 真机）：`✓ 所有非只读控件都能改动（共 493 个）` + exit 0。逐板块：Core 12/12、记忆 55/55、扩展 4/4、诊断 347/347、目的 17/17、QQ 17/17、语音 5/5、B站 36/36。
  - 修掉的三类**脚本**假阳性（页面本来就好）：
    1. 按快照序号取 DOM（`byId(c.i)`）在 15s/60s 轮询重渲染下错位 → 读到别人的值（`null -> null`）或整片拿不到（`unverified 50`）。改成按 `tag/type/label/placeholder/occ` 语义定位，`snapshot()` 补上以前恒为 0 的 `data-audit-occ`。
    2. `.qbw-group` 会被重渲染重新关上（`components.js:289-301` 的 `Section` 只在 open 时渲染 `.qbw-rows`），`find()` 只认可见元素 → miss。改成 miss 时重跑 `openAll` 再找一次。
    3. 管理员「对管理员更温柔、绝不回嘴」是**受保护开关**（`components.js:483-512`：点击只 `setGentlePrompt`，要 `AdminGentleEnableModal` 里点「确认开启」才真变）。不确认就读成 `false -> false`，而且弹窗留在页面上挡住后续控件 —— 这才是 QQ 计数在 17/20 之间摆、记忆大面积 unverified 的根源。脚本现在会点确认类按钮（`/确认|只关闭/`），**绝不点破坏性的「关闭并丢弃上下文」**，没有安全按钮就记 `unverified{guarded}`。
  - 三道假绿闸（这个脚本历史上会输出「✓ 所有非只读控件都能改动」而实际 0 个控件）：① 面板没挂载 → exit 1；② 某板块 0 控件 → 记失败 + 打 `DIAG`；③ 全程 0 可测控件 → 不许报全绿。
  - 残留方差（如实记）：各板块**控件数**会在轮次之间摆（记忆 9↔55、Core 11↔12、QQ 17↔20），因为面板懒加载 + 折叠区懒展开，快照抓到的是「那一刻可见」的控件集。判定不受影响：凡找到的全 pass，未验证的有 dump 可查。
- `ui-panel`（`scripts/ui-panel.mjs`）：`panel: mounted (.qbw-app)` → `shell: config loaded (.qbw-side)` → `drawer: open (.qbw-drawer)` → `api: events=0` → 空态「海面很平静」。
  - 踩过的坑：只等 `.qbw-app .qbw-side` 会报 `panel: NOT mounted`，而同一次运行里面板 dump 是完整的 —— `.qbw-side` 要等 `/config`+`/overview` 回来才出现，属**假阴性**。改成两层就绪判据。
- 截图：`docs/ui-shot.png`、`docs/ui-panel.png`（DOM dump 为准，本机 `read_image` 读不到像素是已知限制）。

## 没验证到的部分（老实写）

- **浅色 / 深色 / 窄屏三态没有目视确认**。装饰层的 `color-mix` 派生在两种主题下各是什么效果，只做了代码级推断（`--qbw-*` 全部从 `--dsw-alias-*` 派生，理论上跟随宿主切主题）。`@media(max-width:760px)` 的竖排降级路径也没跑过真机。**→ 这条推断是错的，而且正是 P9 三个回归里两个的来源：宿主的 alias 挂在 `body` 不是 `:root`，品牌色还是墨色不是蓝。浅/深两态已由 P9 目视确认（见文末 P9 补丁），窄屏仍未跑。**
- 没有真点「确认」「永久不再显示」「保存并生效」（会写用户数据 / 重启桥接）。只验证了按钮渲染、抽屉展开、脏标记亮起。
- 跳转卡在**没有** `ctx.layout.selectPanel` 的宿主上的表现没实测（老宿主分支只走代码推断：按钮不跳，落降级文案）。
- `ui-purpose.mjs` 改了导航链但没实跑；它的三条判定（purposeCard/noCarrier/noPetChat）在新壳层下是否还成立，未确认。
- 鲸鱼粒子的落点是动画中途测的，±2px 位移属正常；「水珠是否真的从喷气口出来」只有截图级证据，没有逐帧比对。

## 回滚方式

- `git revert` 本次提交（`lib/client.js` 是构建产物，一起回滚）。
- 或只把 `apply()` 里 `main` / `settings.section` 两个 `ctx.effect` 换回来：控制台回设置弹窗，通知流回 `main`（`MonitorPanel.js` 已从工作区删除，但 git 历史里在，`git checkout HEAD -- plugins/coreecho/client-src/panel/MonitorPanel.js` 可取回）。

---

# P9 补丁（同日，commit `26e39eb`）：上线后的三处回归

## 现象

用户（m00865）「1、把 core 板块里的获取资源的模块砍了 2、实际的按钮上线后没有设计稿那种质感了，都是一层重阴影 3、深色情况下适配也消失了」。

三条都是 P8 的代价，而且第 2、3 条同源：**设计稿是在自己手工铺的 `--dsw-alias-*` 上通过的，真机的 alias 挂在 `body` 且品牌色是墨色**，两个前提一错，派生链整条崩。

## 根因与修法

| # | 根因 | 修法 |
| --- | --- | --- |
| 3 深色消失 | 宿主把 `--dsw-alias-*` 定义在 `body`（`body[data-ds-dark-theme]` 切深色），**不是 `:root`**。`probe-theme2.mjs` 实测：`html` 上五个 alias 全空，`.qbw-app` 只有靠 body 子树继承才拿得到 `#fff`。P8 的整套 `--qbw-*` 派生挂在 `:root`，于是 `var(--dsw-alias-*, 浅色兜底)` 在 html 上解析为空 → 每个变量退成硬编码浅色 hex → 深色主题下面板永远是浅色。 | 派生层从 `:root` 挪到真正处于 body 主题子树的两个根容器：`.qbw-app`（面板本体）与 `.qbw-jump`（跳转卡渲染在宿主设置弹窗里，不在面板子树内）。`@supports (color-mix)` 段与新增的 `body[data-ds-dark-theme]` 覆盖段同步挪。门禁不要求变量定义在 `:root`（`scripts/test-theme-tokens.mjs:38` 只扫「先定义再使用」，`test-ui-contrast.mjs:22-26` 只查子串存在），所以挪选择器是安全的。 |
| 2 质感塌成重阴影 | `--qbw-shade: rgba(0,0,0,.55)` 被 `box-shadow` 直接引用 = 一层死黑；v6 设计稿用的是 `color-mix(... var(--shade) 30%, transparent)` 的**实心底色 + 百分比分档**。深色下更糟：黑阴影压在暗表面上直接看不见，浮雕整层塌掉。 | `--qbw-shade` 改实心底色（浅 `#93a5bd` 蓝灰 / 深 `#020810` 近黑），强度交给 `--qbw-sh-30/45/55/60/70`（`color-mix` 混透明，`rgba` 兜底）。按钮恢复 v6 四层：顶缘 foam 高光 + 底缘暗线 + 贴地锐影 + 弥散柔影；`input`/`switch`/`meter`/`card`/`bell`/`foot`/`toast`/`drawer`/跳转卡的阴影一并从死黑换成分档软影。 |
| 附 鲸鱼美术变灰 | 装饰色（`--qbw-whale-mid/cyan/deep`、`--qbw-foam`、`--qbw-brand`）全从 `--dsw-alias-brand-primary` 派生，而真机上它是 **DeepSeek 墨色**（浅 `#0f1115` / 深 `#f9fafb`）不是蓝 —— `color-mix(墨 52%, #fff)` 出来就是灰阶。设计稿里 `--dsw-alias-brand-primary` 是 `#2f6fed`，所以稿子上看不出来。 | 照 v6 参考把装饰层改成**固定美术色**（浅色基准一套 + `body[data-ds-dark-theme]` 一套深蓝），`--qbw-brand` 也改指主题感知的海蓝；focus ring / checked switch / 展开的铃铛 / 激活 chip / tab 下划线等强调态从墨色 alias 改引 `--qbw-whale-mid`。功能色（表面/文字/描边/状态）仍然全部走 alias，只有美术色固定。 |
| 1 资源按钮 | head 的全局「获取网盘资源」和语音页 / 记忆页各自的网盘入口开的是**同一个 modal**（`ctx.onResource` → `resourceOpen`），留着只是重复。 | 只砍 head 那颗（`client-src/index.js` 的 `.qbw-head-actions` 整块删除 + 孤儿规则 `.qbw-head-actions` 从 styles.js 删）；modal 本体与每页入口保留 —— `scripts/test-client-contract.mjs:388` 与 `:479-484` 钉着「获取网盘资源（语音、向量记忆模型）」文案、四个网盘标签和 `window.open(url,"_blank","noopener")`，砍错地方三连直接红。 |

## 验证

- `build-client` → `lib/client.js` 645.4kb；`test-client-render` / `test-ui-contrast` / `test-client-contract` / `test-theme-tokens` 全绿。
- 中途 `test-theme-tokens` 掉 1 项：报未定义变量 `--qbw-sh-`。根因是**我自己写的注释里有字面量 `--qbw-sh-*`**，门禁的用法正则 `/--qbw-[a-z0-9-]+/` 匹到 `-` 就停在 `*` 前 —— 和 P8 那回 `rgba()` 写在注释里是同一类误伤（注释也会被 walk）。改注释措辞后复位。
- `probe-theme3.mjs`（同一份面板切两次主题）：浅色 `appBg rgb(255,255,255)` / `shade #93a5bd` / `whaleCyan #4fb3f0` / `foam #d8eeff`，深色 `appBg rgb(21,21,23)` / `shade #020810` / `whaleCyan #6fc3ff` / `foam #bfe3ff`；`shadow differs: true`，按钮实测四层阴影（浅 `color(srgb .576 .647 .741 / .3)` 软影，深 `rgba(2,8,16,.42/.68/.58)`）。
- 两张截图人工目视确认（`p9-light.png` / `p9-dark.png`）：深蓝鲸鱼 + 粒子、Core 高亮蓝、infobox 蓝、勾选框蓝，浅深两套都读得出层次；head 右上只剩三个状态点 + 铃铛。
- `ui:audit` 447 控件全 pass exit 0（计数因懒加载/懒展开在 447↔493 之间摆，判定不受影响）；`ui-panel` 铃铛抽屉正常（当前零事件，空态「全部已确认」）。

## P9.1 按钮阴影降档（真机浅色反馈后）

- 用户拿真机浅色截图说「阴阳变得有点重」：按钮底下暗影压太实，成了「上亮下黑」厚浮雕，比批准的 v6 稿重。
- 根因（和 P9 同源）：v6 稿的阴影百分比是照稿子自己的表面色调的；真机 `--dsw-alias-bg-layer-2 = #e9ecf2` 比稿子 `#ecf1f8` 深一档，同浓度落上去更沉。**设计稿通过 ≠ 真机通过**，这条教训第二次应验。
- 修法（只动按钮层，`styles.js`）：贴地锐影 `0 1px 2px @sh-55` → `@sh-25`；弥散 `0 3px 9px -3px @sh-45` → `0 2px 6px -2px @sh-30`（收拢）；底缘暗线 `inset 0 -1px 0 @sh-30` → `@sh-25`；hover/active 同步降档。顶缘 foam 高光 `inset 0 1px 0 @foam-9` 不动 —— 那是「亮」的另一半，去掉就平了。新增一档 `--qbw-sh-25`（浅 `rgba(147,165,189,.25)` / 深 `rgba(2,8,16,.30)` / `@supports` 段 `color-mix 25%`）。
- 验证：`build-client` → `test-ui-contrast` / `test-theme-tokens` 绿；`probe-theme3` 重跑浅/深 shadow 都变轻且 `differs: true`；`p9-light.png`/`p9-dark.png` 目视 —— 浅色收回轻浮雕，深色层次仍读得出（没被一起削平）。

## 窄屏 720 真机（兑现 P8/P9 那条「竖排降级没跑真机」）

- 第一轮探针报「面板没挂载」是**假阴性**：宿主在 <760 宽把左侧栏收成离屏抽屉，CoreEcho 条目被画到屏外（dialog 内 x=-269），而探针按「排除 dialog 内」过滤，所以找不到入口 —— 不是面板的 bug。
- `probe-narrow2.mjs`（先点「打开侧边栏」toggle 再点 CoreEcho）：720 下面板正常挂载，`media760=true`，`shellDir=column`（`@media max-width:760px` 生效），`.qbw-side` 变顶部 720×51 横条，四导航项横排各 ~68×34，`bodyBox{0,193,720,2320}` 全宽竖排，底栏可见，`hScroll=false`/`appHScroll=false`。`p9-narrow720.png` 目视确认。结论：**竖排降级路径真机成立，非回归**。

## 全量回归 + 一处数据层漂移（非搬迁引入）

- `test-audit`：157/179，22 个 FAILED 与基线（`2026-11-28-gate-events-to-sidebar-panel.md:57`）逐名一致，新增 0、意外修复 0。
- 装配冒烟 `test-host-smoke.mjs:128` 失败：断言「管理员 QQ 与 config.json ownerQQ 没对齐」。实测两个**不同的号**：`<repo>/config.json` 的 `ownerQQ = 2021116102`（桥接读它）vs `~/.dsh/coreecho/config.json` 的 `admin.qq = 230058168`（unified 唯一真相，displayName 土豆 / biliMid 325719774 / biliName 春分线以南）。不是 2026-11-25 修过的「数字 vs 字符串」类型问题（两个现在都是字符串），是真实值漂移。
- **本次搬迁无责**：四个 commit 只碰 `client-src/*` + `lib/client.js`(产物) + `scripts/ui-*.mjs` + `docs/*`，从没碰 `lib/store.js` 或 `src/admin-identity.js`。
- 处置：问过用户，认 `2021116102` 为主人（即 unified 那份 stale）。用 `saveUnified({ admin: {...before, qq:'2021116102'} })` 走 deepMerge+备份+原子写只改 `admin.qq`，`biliMid/biliName/displayName/gentle` 原样保留；回读 `strict equal = true`，`test-host-smoke` 转绿 exit 0。备份在 `~/.dsh/coreecho/backups/unified-config-2026-11-29T02-20-53-881Z.json`。

## 通知流里出现英文码串（用户真机截图，turn 10）

- 用户截图：铃铛红徽标「1」，抽屉里那条通知的正文是 `ALLOW_SELF_REMOVED` —— 一串内部码，不是给人看的话。
- **徽标计数本身没错**：`/gate-events?includeAcked=0` 确实返回 1 条未 ack（`counts.unacked=1`，id `4dfc980e`，`allowlist-reconciled` / `action:fixed` / L1）。错的是那条事件的文案。
- 根因在生产端 `src/bridge.js:4428`：白名单自愈记事件时把 `reason.message` 写成 `warnings.map(w => w.code).join(', ')`，**丢掉了同一个数组里就在旁边的可读句子 `w.message`**（`src/allowlist.js:43` / `:48` / `:52` 那句「已从私聊白名单移除机器人自己（…），它不该出现在这里」）。同一条事件的 `impact` / `recommendation` 倒是正常中文，只有 `message` 被塞了码串。消费端（`NotificationBell.js:151`、`components.js:835`、`OverviewTab.js:342`）都优先取 `reason.message`，于是码串直接上了界面。
- 修法：生产端改成 `message: warnings.map(w => w.message).join('；') || '白名单已自动纠正'`，码串挪进新字段 `reason.codes`（`gate-events.js` 的 `safeEvidence` 对 object 逐键透传，加字段安全）。
- 历史脏数据：已落盘的那条还带旧码串，`patch-gate-record.mjs`（workspace，不进 git）就地补了一行 —— 只在 `reason.message` 形如纯大写码串时才改写，改写前留 `gate-events.jsonl.pre-patch.bak`，码串保留到 `reason.codes`。API 复核：`message = "已从白名单移除机器人自己（它不该出现在授权名单里）。"`。
- 回归：`test-audit` 157/179，22 个 FAILED 与基线逐名一致、新增 0（改的是 `src/bridge.js`，不在这 22 个的覆盖里，也没把它们碰坏）。
- 顺带发现（**没改，留给用户定**）：这条是 `action:fixed` 的 L1 告知型事件，抽屉里按 info 态渲染（灰色左边条），但铃铛徽标恒定用 `--qbw-err` 红（`styles.js:266`）——「已经自动修好了」的事实用红警色标出来，语气偏重。要收的话就让徽标色跟随未 ack 事件里的最高严重度（err 红 / warn 琥珀 / info 中性），一处 CSS + 一个 className。

## 铃铛徽标的红警色降档（用户批准，turn 11）

- 上一节末尾留的那个问题，用户说「改」。
- 现象：`action:fixed` 的告知型事件（白名单已经自动修好了，只是说一声）在抽屉里按 info 态渲染（灰左边条 + 中性 tag），**但铃铛徽标恒定红**（`styles.js:266` 写死 `--qbw-err`），连脉冲环（`styles.js:264`）也恒定红 —— 不需要用户动手的事实用红警色标出来，语气偏重。
- 修法：徽标色跟随未 ack 事件里的**最高**严重度。`NotificationBell.js` 加 `severity` useMemo（遍历 `sorted`，遇 err 立即返回 err，否则 warn 覆盖 info，全 info 就 info），铃铛 className 从 `has-new` 变成 `has-new sev-${severity}`。CSS 侧新增三行：`.qbw-bell.has-new` 定义 `--qbw-bell-tone` / `--qbw-bell-tone-soft`（err 红），`.sev-warn` 覆盖成琥珀，`.sev-info` 覆盖成 `--qbw-muted` 中性灰；徽标 `background` 与 `box-shadow`、`::after` 脉冲环、`@keyframes qbw-pulsering` 全部改引这两个变量（带原值兜底）。**摇铃动画 `qbw-ring` 保持原样** —— 有东西要看就该摇，颜色才是语气。
- 真机验证（`probe-badge.mjs`，workspace 不进 git）：当前唯一未 ack 就是那条 info 事件，徽标 class = `qbw-bell has-new sev-info`、`background rgb(97,102,107)` = `--qbw-muted`（同页 `--qbw-err` 是 `#ec1313`，已不是它）、`--qbw-bell-tone` 解析成 `#61666b`、徽标文本仍是「1」（计数没受影响）。抽屉里那条正文同时是上一节修补后的中文句子。
- 踩到的坑：第一版探针 dump 出 `badge: null` —— **抓早了**，铃铛的首轮 `/gate-events` 还没回来（徽标要等 `sorted.length` 才渲染）。补一个「等 `.qbw-bell-badge` 出现，最多 12 秒」的轮询才拿到。凡是断言徽标/抽屉内容的探针都得先等它挂载，别按 `.qbw-side` 出现就算就绪。
- 门禁：build 646.3kb → test-ui-contrast / test-theme-tokens / test-client-render / test-client-contract 全绿。test-theme-tokens 要从**仓库根**跑（`scripts/test-theme-tokens.mjs` 按 cwd 解析 `plugins/coreecho/lib/client.js`，在 plugins/coreecho 下跑会拼成 `plugins/coreecho/plugins/coreecho/...` 报 ENOENT）。
- 全量回归 `test-audit` 结果见提交信息（基线 22 FAILED 逐名一致、新增 0 才算过）。

## 铃铛徽标被裁成方疙瘩 + 太大压住图标（用户截图，turn 13）

- 用户截图（256x76 头部状态点 + 铃铛）：徽标「1」看着像个红色方疙瘩，盖住了铃铛 glyph。两个毛病叠一起：① 徽标画在 `.qbw-bell` **按钮内部**，而按钮带 `overflow:hidden`（点击波纹要靠它裁），徽标 `top:-6px right:-6px` 探出按钮的部分被裁掉一角 → 看着是方的；② 尺寸本身偏大（17×17 + 2px 描边 + 10px 字），压在 17px 的铃铛 svg 上。
- 修法：徽标**挪出按钮、做成 `.qbw-bell-wrap` 的子节点**（`NotificationBell.js` 里把 badge 从按钮 children 移到按钮的兄弟，挂在 wrap 下）。`overflow:hidden` 不能去（波纹依赖），所以只能改父级。同时缩小：`min-width:14px height:14px font-size:9px line-height:14px border:1.5px`，位置 `top:-5px right:-5px`，加 `pointer-events:none`（别让它挡铃铛点击）。
- **连带修了一个严重度 bug**：上一节把 `--qbw-bell-tone` 定义在 `.qbw-bell.has-new`（按钮）上，但徽标现在是按钮的**兄弟**、不在按钮子树里，继承不到那两个变量 → 徽标 `background:var(--qbw-bell-tone, var(--qbw-err))` 永远退回兜底红色，info 态也红。把三个严重度变量的选择器从 `.qbw-bell.has-new*` 改成 `.qbw-bell-wrap.has-new*`（定义在 wrap 上，徽标和按钮都是它的后代，两边都读得到；按钮自己的 `::after` 脉冲环照样继承）。
- 真机验证（`probe-badge.mjs`，workspace 不进 git）：`badgeParent = qbw-bell-wrap has-new sev-info`、`offsetParent` 同为 wrap、`wrapPos = relative`、`badgeBg = rgb(97,102,107)` = `--qbw-muted`（不是 `#ec1313` 红）、`badgeClipped = false`。静止态几何：徽标盒 {1405,10,22,16}、铃铛盒 {1388,15,34,34}、svg glyph 盒 {1397,24,17,17}，徽标与 glyph 相交仅 **21px²**（只擦铃铛右上圆角，不压图标本体）。放大截图 `badge-zoom.png`（deviceScaleFactor 3 clip 铃铛角落）目视确认是完整圆角胶囊。
- 探针两个坑：① `getBoundingClientRect` **含 transform**，`qbw-pop` 进场动画有 1.28 倍过冲，动画中量到的盒偏大（28×20），要 sleep ~1.2s 等 `transform` 落成 `matrix(1,0,0,1,0,0)` 再量静止态；② 徽标只在 `sorted.length>0` 时渲染，未 ack 为零时 dump 全是 null —— 那是空态不是 bug，量徽标前要先确认有未 ack 事件。
- 门禁：build → test-ui-contrast / test-theme-tokens / test-client-render / test-client-contract 全绿。

## 验收脚本补课：ui-tabs 重写 + 截图清算 + README 死文档（turn 14）

搬迁把 UI 整体挪了地方，配套的真机验收脚本却还停在 P8 前。这一节补掉三件遗留。

### ui-purpose.mjs 首次真机跑通
P8 给它改过导航链但从没实跑。这次跑（`DSH_URL=http://127.0.0.1:61242 node scripts/ui-purpose.mjs`）：`panellist clicked` / `purpose tab clicked` / `purpose-check {purposeCard:true,noCarrier:true,noPetChat:true,errors:[]}` / `console-errors []` / **exit 0**。新导航链（关弹窗 → 点左栏 CoreEcho 图标 → 激活「扩展」板块 → 点 `.qbw-subnav-item`「目的」）成立，三条断言全过。这条遗留结清。

### ui-shot.mjs 真机跑通
P8 改过导航链（关「知道了」→ 点左栏 CoreEcho 图标（排除 `[role=dialog]` 内）→ 等 `.qbw-side`；boards 删掉「平台」= Core/记忆/扩展/诊断）。实跑 exit 0：逐板块 dump 出真实的扩展列表（sts2 / bili v0.4.0 / bili-live 预留 / qq v0.1.0 的运行状态与能力清单）与底部动作条「保存并生效 / 仅保存（不重启）/ 撤销改动 / 重新读取 / 已保存」，`docs/ui-shot.png` 重生成 263KB（真内容，非空白页），已作为产物提交。

⇒ 至此 P8 动过的五个 ui 脚本（ui-settings-editable / ui-panel / ui-shot / ui-purpose / ui-tabs）+ 顺带修的 ui-share-shot **全部真机验证过**，六个全绿。

### ui-tabs.mjs 整份重写
老脚本还是 P8 前的链（账号菜单 → 设置 → 以「通用设置」为锚点找 CoreEcho → 点顶层 `.qbw-tab`），P8 后 `.qbw-tabs` 已不存在，实测 9 个标签全 `not found`、截图全是 ~119KB 空白页，却照样打勾 —— 正是它缺假绿闸。重写后：
- 导航链照 ui-purpose.mjs，加**两层就绪判据**（先等 `.qbw-app` 骨架，再等 `.qbw-app .qbw-side`），图标没找到或没挂载直接 exit 1。
- 带上三道假绿闸（面板没挂载 / 某板块 0 控件 / 全程 0 控件都不许报全绿）。
- 产物换成 19 张对应新面板的截图（板块落地页 ui-core/ui-memory/ui-extensions/ui-diag + 各子页）。
- 真机调下来 **49/49，连跑两次稳定**。过程中修掉的全是**脚本侧** bug（页面本来就好），值得记的五类：
  1. 空白匹配：`.replace(/[\s▸▾]/g,'')` 剥掉空白后又拿带空格的 `'一键启动 CoreEcho'` 去 `startsWith` → 永不命中，改 `'一键启动CoreEcho'`。
  2. 折叠符号写进匹配（老脚本就有的病）：`t.includes('▸高级设置')` 在组已展开（▾）时永远匹配不上 → 统一 `replace(/[\s▸▾]/g,'').startsWith('高级设置')`。
  3. 高级设置里的字段看不见：`FieldGroups`（components.js:113-193）把每组渲染成 AreaButton，字段**只在被点开的组的 SettingsModal 里存在**，展开外层高级设置远远不够 → 新增 `openGroupViaSearch(needle)`（用那个既匹配组名又匹配字段标签的搜索框）与 `openAreaByTitle(title)`。注意「运行模式」不是字段、是 groupExtra 给「连接与身份」组额外渲染的一行（QQTab.js:530），搜不到，只能整组打开。
  4. 返回值比较写错（单独造成 2 个假 FAIL）：结果按钮点击返回 `'clicked:<组名>'`，却拿 `clicked !== 'clicked'` 判断 → 永远提前 return。改成 `!clicked.startsWith('clicked')`。
  5. 固定 sleep 扑空弹窗：弹窗由 React 状态驱动，`sleep(900)` 一次读拿 null，扑空之后它才出现 → 变成挡路的残留，连锁把后面板块点不动（B站/诊断那一轮集体失败的来源）。改成 `readModal()` 轮询 + `closeModal()` 循环点「取消」或点 backdrop 自身，**绝不用 remove() 硬删 React 节点**；切板块前 `ensureNoModal()` 清场打 WARN。
- 最后三个假 FAIL 也都是脚本竞态（卡整块由异步数据门控）：B站「点赞历史」要等 `/bili/fish-guard`（后端实测有数据 likedCount=26），诊断「体检」「路径」要等 `/diagnostics`（diag 初值 null）—— 等文本本身而不是等 h4，加 settle-wait + 失败 DIAG dump。

### ui-share-shot.mjs 顺带修
同样是 P8 前的链，换成点左栏图标 → 扩展 → B站；`if (found !== 'found') exitCode=1` 永远成立不了（滚动块返回 `'found top=… ancestors=…'`），改 `!String(found).startsWith('found')`。

### 截图清算
- 先还原误伤：早先跑**老** ui-tabs 把 6 张跟踪图刷成空白页，已 `git checkout --` 还原。
- 再删真孤儿 9 张（`git rm`）：ui-overview / ui-characters / ui-advanced / ui-tokens / ui-tokens-full / ui-align / ui-watch / ui-qq-purpose / ui-qq-purpose-settings —— 它们画的 UI 已不存在（align 板块 829b571 删、tokens 页与额度子系统 2026-11-27 删、观看历史 2026-11-25 并入 B站 页）。

### README 死文档同步
- hero 图 `ui-overview.png` → `ui-core.png`（新 Core 落地页）。
- 「设置窗口」表格整张换成「左侧栏面板：四个板块」（Core/记忆/扩展/诊断 + 扩展下二级），并标注 align 板块 2026-11-28 移除、Token 额度页 2026-11-27 移除。
- 「Token 防爆破」那条的数字口径已核实是旧的：每日上限（群 20 / 私聊 10）与 2 分钟硬间隔都已随额度子系统移除（`wakeBudgetTimes` 不被任何闸门读，bridge.js:11851；`minutesSinceLastWake` 只喂 attend-gate 影子打分，bridge.js:16122）。现役的是 `maxWakePerMinute/maxWakePerHour`（延后重试不丢弃，bridge.js:16172-16204）+ `localFilterRateWindowMs/RateMax` + `localFilterRecentReplyMs`（wake-filter.js:110-122），direct 可越过。改写这一段。
- 整节「Token 额度」压成一段移除说明（四本账 / 80%·100% / 四个 json 文件全部零读者），保留下一节仍在管的 B站 四本账 limits 与语音字数额度。
- PURPOSE_OUTREACH.md:552 的产物指针改成 ui-purpose-page.png（目的页）+ ui-qq.png（QQ 页只剩指路卡）。
- 2026-11-24 case 文档里提到的 ui-advanced.png 是历史记录，不动。

### 没动的
- `release/install-manifest.json`：`--verify-ref HEAD` 报清单 1014 / 跟踪 1019 / 问题 70，而且**早于本次搬迁就已失效**（清单还列着已删的 AlignTab.js）—— 这正是 test-release-manifest.mjs 长期躺在 22 FAILED 基线里的原因。本次**不重新生成**：重新生成会顺手修掉一个基线 FAILED，违反「意外修复 0」。当既有债记账。
- 全量 `test-audit` 仍是 157/179、22 FAILED 与基线逐名一致、新增 0。

## P9 之后仍未验证的

- ~~窄屏 `@media(max-width:760px)` 竖排降级路径仍未跑真机。~~ 已跑真机，见上「窄屏 720 真机」。
- 「深色适配」是用 `document.body.setAttribute('data-ds-dark-theme','1')` 手工切的，没走宿主自己的主题开关；两套机制等价性靠 `probe-theme2` 观察到的定义点推断（宿主确实只用这一个属性）。
- `--qbw-brand` 现在与宿主品牌色脱钩（固定海蓝）。如果哪天宿主把品牌色换成非蓝，面板的强调色不会再跟着变 —— 这是刻意的取舍：v6 的深海美术需要蓝，而宿主 alias 给不了。
