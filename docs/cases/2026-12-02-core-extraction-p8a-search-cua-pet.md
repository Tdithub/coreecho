# 2026-12-02 核心提取 P8a：检索、CUA、桌宠通道搬进 coreecho-plus

## 链路和问题

这三块都不属于记忆/情绪/人格/语音/UI，按 m02005 的边界归入统合插件。它们彼此独立、依赖面小，先于 QQ 网关搬。

## 机制及取舍

- `git mv` 进 `plugins/coreecho-plus/lib/`：`web-search.js`、`mcp-web-search-safe.js`（MCP 入口）、`mcp-cua.js`（MCP 入口）、`cua/{index,win32,helper}.js`、`coopanion-bridge.js`、`coopanion-alarms.js`。不留转发壳。
- `safe-fetch.js` 留核心：桥接拉图（`safeFetchBuffer`）也用它，属于安全原语；插件反向引用。
- **位置耦合两处**：
  1. `mcp-web-search-safe.js` 的 `projectRoot()` 原来认「入口上一级目录叫 src」→ 改为逐级上溯找 `package.json` 里 `name === 'coreecho'`（最多 8 层），否则搬家后读不到仓库根 `config.json` 的 `webSearch` 段，静默退回 cwd。
  2. `plugins/coreecho/lib/cua.js` 的 helper 路径、`scripts/setup-dsh.mjs` 的两个 MCP 启动脚本路径改指插件。**已装用户需要重跑一次 `node scripts/setup-dsh.mjs`** 才会把 profile 里的 MCP 启动路径换过来，否则 web-search-safe / cua 两个 MCP 起不来。
- 测试与脚本：stdio 接入测试、安全源码断言、media-search、凭据、coopanion、cua 测试全部改指；`test-plus-bundle` 加 P8 表，MCP 入口只检查存在、不 import（import 会占住 stdio 启服务）。

## 影响、验证与回滚

- 全量 `npm run test:audit`：233/246 scripts passed（另 13 条跳过：环境不在，见各自输出里的「⏭ 跳过」）.；`plugins/coreecho` `npm test` 全绿；`test-mcp-servers-stdio` 四个 MCP 接入正常。
- `test-setup-dsh-idempotent` 本来就在已知待修清单里（要动 DSH 安装目录），本次前后同样失败，与搬迁无关。
- 回滚：revert 本提交，并重跑 setup-dsh。
