# 2026-12-02 核心提取 P7a：QQ 网关模块迁入 coreecho-plus

## 链路和问题

QQ 网关（SnowLuma 连接、两个 MCP 服务、合并转发、模型视图、@ 解析、鱼群保护）不属于记忆/情绪/人格/语音/UI，按 m02005 的边界归入统合插件。

## 机制及取舍

- `git mv` 7 个模块进 `plugins/coreecho-plus/lib/`：`mcp-snowluma-safe` `mcp-host-server` `snowluma-conn` `forward` `qq-model-view` `qq-at` `fish-guard`，不留转发壳。
- **留核心**：`sensitive.js`（脱敏正则，桥接与 MCP 共用，属于隐私闸门——原则 P5 不降级）、`relations.js`（人际档案唯一写者，人物卡与记忆卡按同一路径读，属于人格记忆）、`md-to-plain.js`。插件反向引用。
- **位置耦合**：两个 MCP 入口原来用 `path.resolve(__dirname, '..')` 当仓库根读 `config.json` 和 `state/console-token`；搬家后改为上溯找 `name === 'coreecho'` 的 `package.json`，否则 MCP 会读不到控制台端口与令牌，所有 QQ 工具静默失败。
- `scripts/setup-dsh.mjs` 两条 MCP 启动路径改指插件。**已装用户需要重跑一次 `node scripts/setup-dsh.mjs`**。
- `test-qq-model-view` 夹具改按新布局摆放，并在夹具根放 `package.json`(name coreecho)，否则 ROOT 会上溯到真仓库读真 config。
- 桥接里的 QQ 路由（socialV2/send/social/stickers/slang/bili）还在 `src/bridge.js`，留给 P7b。

## 影响、验证与回滚

- 全量 `npm run test:audit`：233/246 通过、13 条环境闸跳过、零 FAILED；`plugins/coreecho` `npm test` 全绿；`test-mcp-servers-stdio` 四个 MCP 接入正常。
- `verify-dsh-020-adaptation` 不在 audit 清单内，且搬迁前就因缺 DSH profile 模块失败，与本次无关。
- 回滚：revert 本提交并重跑 setup-dsh。
