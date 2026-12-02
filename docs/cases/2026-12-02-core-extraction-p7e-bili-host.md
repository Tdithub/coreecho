# 2026-12-02 核心提取 P7e：B站 生物钟 / 自动化快照 / 扫码登录 / 工作区搬进 coreecho-plus

## 链路和问题

P7d 把 B站 CLI 工具链搬走后，核心宿主 `plugins/coreecho/lib/` 里还有四个纯 B站 模块，并且它们 import 工具链纯函数，形成「核心 → 插件」的依赖：

- `scheduler.js`（76 KB）：B站 生物钟，60 秒 tick、夜间排程、提示词组装、会话权限；
- `automation.js`：设置页「额度与自动化」只读快照；
- `bili-qr-login.mjs`：B站 扫码登录；
- `bili-workspace.js`：B站 专用会话工作区。

## 机制及取舍

- `git mv` 到 `plugins/coreecho-plus/host/`（新目录：插件提供给宿主调用的接线模块，和插件自己的 `lib/` 区分开）。
- 四个模块对 `../tools/lib/*` 的引用变成同包引用；对宿主 `paths` / `store` / `persona` / `memory-card` 的引用改为 `../../coreecho/lib/...`（插件读宿主设施是允许方向）；对 `src/` 核心模块深度不变。
- 宿主 `plugins/coreecho/lib/index.js` 的四处 import 改指 `../../coreecho-plus/host/`。这是剩下的「宿主装配点」：宿主仍负责启停调度器（`startSchedulerNow`），因为它要拿 DSH `ctx.sessionController`。
- 行为不变：无 `import.meta` / `__dirname` 位置耦合（已核）。

## 影响、验证与回滚

- 12 个根测试与 4 个插件测试改指（源码正则读路径与 import 路径）；`test-plus-bundle` 加 P7e 断言（141 passed）。
- 全量 audit 零 FAILED；`plugins/coreecho` `npm test` 全绿。
- 回滚：revert 本提交。
