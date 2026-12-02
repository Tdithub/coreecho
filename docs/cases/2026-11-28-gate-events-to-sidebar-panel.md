# 限制提醒搬进左侧栏全局面板（设置页只留入口）

## 现象

- 用户看到什么（原话尽量保留）：用户（m02012）「在设置里篇幅还是太小了，放在对话的侧边栏里面吧，ui 改动还不够彻底，风格还是一样，只是换了排列」。
  具体痛点：`gate-events`（限制 / 超时）提醒只在「设置 → CoreEcho → 诊断」里以一张 `qbw-card` 呈现，用户必须先打开设置、点三次才能看到；提醒本身是「这 10 分钟别主动发言」这类**时效性**信息，等看到已经过期。
- 复现步骤：触发一条限制（如鱼群保护 `FISH_GUARD_SEND_BLOCK`）→ 不打开设置就永远看不到 → 打开设置 → 诊断板块 → 才看到那张卡。
- 影响面：只看 UI，不丢数据、不花钱；改错了最多是面板空白（可回滚到上一版 `lib/client.js`）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 0.2.2-rc.5（`settings.section` 已是侧边栏布局） |
| CoreEcho 版本 | 1.0.0 |
| 安装方式 | junction（`~/.dsh/plugins/coreecho` → `C:\Users\Muxi\coreecho\plugins\coreecho`） |
| 其它相关版本 | Edge 158（验收脚本走 headless CDP） |

## 根因

- 代码位置（文件:行）：`plugins/coreecho/client-src/tabs/DiagnosticsTab.js`（原 32-76 行轮询/确认/静音逻辑 + 原 259 行 `h(LimitReportCard, ...)`）；渲染体在 `plugins/coreecho/client-src/components.js:852-880`。
- 问题链条：数据源 `/dsh-coreecho/api/gate-events` 是**全局的**（不限某个设置页），但唯一的消费入口被钉在 `settings.section` 这个低频、需要三次点击才到达的 slot 里。DSH 有更合适的载体——`main`（中央面板）+ `sidebar.panellist`（左栏图标），与「对话」同层，点一下就切过去。
- 为什么之前没发现：此前只把提醒当成「设置项的附属说明」，没意识到它本质是**通知流**；`LimitReportCard` 的样式（`qbw-card` + 逐条 `qbw-item`）也是设置页卡片的形状，越改越像设置项。

## 完整逻辑（给用户看的那一遍）

- **链路**：`src/bridge.js` 的闸门（`FISH_GUARD_SEND_BLOCK` / `TOKEN_GUARD_SEND_LIMIT` / `SEND_RATE_LIMIT`）→ 写 `gate-events` 持久化存储 → HTTP `GET /dsh-coreecho/api/gate-events?limit=30&includeAcked=0` → 客户端 `MonitorPanel` 15 秒轮询 → 渲染。确认/静音走 `POST /gate-events {ids|all}`、`POST /timeout-mute {code}`、`POST /limit-mute {code,setting}`，**接口一个没改**，只是换了消费入口。
- **机制**：DSH 的面板是两半——`sidebar.panellist`（list slot，左栏图标，owner props `{size, active}`）和 `main`（keyed slot，中央面板）。两边的 **id / key 必须相同**，点图标时宿主按这个 id 切 `main` 的 key。`plugin-manager` 是官方先例，照它的注册形状写。
- **爆炸半径**：进程 1 个（DSH 客户端）、读者 1 个（`main` slot），静默失败=3 分（面板空着不报错）。不碰用户数据、不碰密钥、不花钱。
- **取舍**：
  - A「右侧栏 Tab」——用户否决，右侧栏是会话内的，切会话就没了，不是全局。
  - B「左侧栏全局面板」——**选了这条**：全局、一点即达、与工作区/插件同层。
  - C「两处都放」——用户否决，两处维护同一份状态容易不一致。
  - 面板内部：复用 `qbw-card`（省事但风格还是设置页）vs **重设计成通知流**（用户明确要「ui 改动还不够彻底」）→ 选重设计，独立 CSS 前缀 `cem-`，不复用 `qbw-*`。
- **生效与重启**：改 `client-src` → `npm run build:client` → `lib/client.js` → **刷新 DSH 页面**（客户端 bundle 不会热更，junction 直接读仓库产物，无需重启 DSH 进程）。

## 修法

- 改了什么（关键片段）：
  1. 新增 `plugins/coreecho/client-src/panel/MonitorPanel.js`：通知流面板。顶栏 + 状态条（`N 条未确认` / 最后检查 / 全部确认）+ 紧凑条目（左 2px 色条区分 `limit=err` / `timeout=warn` / 其它 `info`）+ 点击展开（建议、等宽证据区 `path/setting/current/limit`、确认 / 永久不再显示）+ 空态对勾圆环 + toast。CSS 用 `--dsw-alias-*` token + 兜底色，`injectCss()` 写一次 `document.head`（id `coreecho/monitor.css`）。
  2. 新增 `plugins/coreecho/client-src/panel/CoreEchoPanelIcon.js`：自绘 SVG（圆角方框 + 心电图折线），`stroke: currentColor`，`active` 时 `strokeWidth` 1.6→1.9。**不能** import harness 的 primitives 包（`practices.md` 禁止）。
  3. 新增 `plugins/coreecho/client-src/panel/panel-nav.js`：`bindPanelNav(selectPanel)` / `openMonitorPanel()` / `hasPanelNav()`。`ctx.layout` 是插件上下文里的**服务**，不是 `globalThis`，所以 `apply()` 里把 `ctx.layout?.selectPanel?.bind(ctx.layout)` 存进模块级变量，设置页组件通过 `openMonitorPanel()` 跳转。
  4. `plugins/coreecho/client-src/index.js`：`apply(ctx)` 里新增两个 `ctx.effect`：
     ```js
     ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: NS, locale: NS }, MonitorPanel), ...)
     ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: NS, order: 9, label: () => NAMES.nav, locale: NS }, CoreEchoPanelIcon), ...)
     ```
     `NS = "coreecho"`；`main` 是 keyed slot，**不接受 `label`**（首版写了，多余字段）。
  5. `plugins/coreecho/client-src/tabs/DiagnosticsTab.js`：删掉 `gateRef` / `loadGateEvents` / `ackGate` / `muteLimit` / `limitEvents` 整块与 `h(LimitReportCard, ...)`，换成一行业链接卡（「打开通知流 →」+ 降级文案「请点左侧栏的 CoreEcho 图标查看通知流」）。`components.js` 里的 `LimitReportCard` 本体**先不删**（别处 import 不会炸，`test-limit-report.mjs` 也断言 `client.includes('LimitReportCard')`）。
  6. 验收脚本：新增 `plugins/coreecho/scripts/ui-panel.mjs`（CDP 点左栏图标 → dump 标题/状态条/条目/展开详情 → 截图 `docs/ui-panel.png`）；修 `plugins/coreecho/scripts/ui-shot.mjs` 的导航作用域（见下）。
- 为什么选这个方案（有没有更简单的？为什么没选）：最省事的做法是把 `LimitReportCard` 原样塞进一个新的 `main` 面板——但用户已经明确说「风格还是一样」，所以面板必须重画。真正省掉的是**数据层**：所有接口、去重、静音、`REMOVED_SETTING_PREFIXES` 降级逻辑一行没改。
- 回滚方式：`git revert` 这一次提交即可（`lib/client.js` 是构建产物，一起回滚）；或只把 `main` / `sidebar.panellist` 两个 `ctx.effect` 注释掉，图标与面板一起消失，设置页链接卡降级成提示文案（已写好的兜底路径）。

## 验证

- 自动化：`npm run build:client` → `610.2kb`；`npm run test:client-render` → `client render smoke OK（13 个组件，11 个页面模块）`。
- `test:audit`：**157/179 通过，22 个 FAILED 与基线逐名一致、新增 0**。验证方式：`git stash push -u` 后在同一 HEAD 上重跑这 22 个脚本，全部照样失败（`test-limit-report` / `test-launch-components` / `test-persona-layers` / `test-group-policy` / `test-context-snapshot` / `test-session-rollover` / `test-memory-card-act` / `test-persona-classify` / `test-snowluma-channel-gate` / `test-release-manifest` / `test-admin-gentle-ux` / `test-bili-interact` / `test-embedding-packs-wiring` / `test-media-search` / `test-memory-card-wiring` / `test-model-settings` / `test-notify-channels` / `test-vector-memory-wiring` / `test-voice-diagnostics` / `test-voice-gates` / `test-voice-gui` / `test-voice-system`），`git stash pop` 复原。
- 失败路径（用户看到什么 / 下一步 / 失败分支断言）：接口挂了 → 面板显示空态「一切正常」而不是报错（15 秒后重试）；`ctx.layout` 不存在（老宿主 / 非 Web 平台）→ 设置页按钮不跳转，显示「请点左侧栏的 CoreEcho 图标查看通知流」。
- 手工/集成验证（贴关键输出）：`node plugins/coreecho/scripts/ui-panel.mjs`（headless Edge，1440x900，真 DSH 56360）：
  ```
  panellist: clicked (1 candidate)
  panel: mounted (.cem-root)
  api: events=10 keys=ok,events,counts,schemaVersion,gateEvents
  panel dump: { "title": "CoreEcho 通知流", "status": "10 条未确认最后检查 23:13:11全部确认",
                "empty": false, "count": 10,
                "first": [{"tone":"err","kind":"限制","msg":"鱼群保护：最近 10 分钟有 9 条不同的鱼在说话（阈值 5）…","time":"11 小时前","open":true}, …],
                "buttons": ["确认","永久不再显示"] }
  detail: { "text": "去 QQ → 高级设置 → 鱼群保护 → 调整阈值/冷却。设置位置：QQ → 高级设置 → 鱼群保护\n配置项：fishGuard.blockSends · 当前 0 / 上限 0确认永久不再显示",
            "evidence": true, "buttons": ["确认","永久不再显示"] }
  screenshot: docs/ui-panel.png 94652
  ```
  截图确认：左栏「插件 / **CoreEcho** / 自动化任务 / 更多」，中央栏是通知流，红色条目有左色条 + 展开后等宽证据区。
- 没验证到的部分（老实写）：
  - **没有真点「确认」和「永久不再显示」**（会写用户数据）。只验证了按钮渲染与详情展开。
  - 浅色 / 深色 / 窄屏三态没各截一张；`cem-*` 只用了 `--dsw-alias-*` token + 兜底色，理论上自适应，但没目视确认。
  - `npm run ui:audit`（`ui-settings-editable.mjs`）**输出 0 个可编辑控件、却报「✓ 所有非只读控件都能改动」**——这是**既有**问题（IA 改版后脚本的 `TABS` 硬编码与 `.qbw-tab` 点击全部失效，空跑即通过），基线同样如此，不是本次引入，但意味着这道门禁现在是假绿。见「遗留」。

## 遗留 / 后续

- 需要补的测试：
  1. `plugins/coreecho/scripts/ui-settings-editable.mjs` 必须按新 IA 重写：`TABS`（:29-33）改成 5 个板块 + 二级子项寻址，`.qbw-tab` 点击（:127）改 `.qbw-nav-item` / `.qbw-subnav-item`，`label==='角色'`（:130）/`'记忆'`（:134）特判跟着改。**在它修好之前，`ui:audit` 不能作为「782 个控件没少」的证据。**
  2. 面板本身没有自动化断言（`ui-panel.mjs` 是 dump 型验收脚本，没接进 `test:audit`）。
- 需要改的文档：
  1. `docs/guides/UI-AND-CONSOLE.md` 的「配置键 → 界面入口」反查表：`fishGuard.*` / `socialV2.*` 的限制提醒入口从「诊断」改成「左侧栏 CoreEcho 面板」。
  2. `docs/guides/ERROR-REPORTING.md` 里关于「概览错误报告」的描述同步。
- 代码清理：`plugins/coreecho/client-src/components.js` 的 `LimitReportCard`（852-880 行）已成死代码，但删它要同步改 `scripts/test-limit-report.mjs:14` 的断言（`client.includes('LimitReportCard')`），单独一次提交做。
