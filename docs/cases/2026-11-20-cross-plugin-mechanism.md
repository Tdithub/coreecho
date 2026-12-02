# 2026-11-20 跨插件调用机制调研（coreecho → 其他插件）

> 需求 m00908「给 coreecho 增加跨插件、应用操作的能力」的跨插件部分（场景待用户描述）。本文固化「coreecho 调其他插件工具/能力」的技术底座，等场景确定后按此选通道落地。

## 三通道总览

| 通道 | 入口 | 适用 | 现状 |
|---|---|---|---|
| Cordis Service | `ctx.get(name)` | 其他插件 `ctx.provide` 暴露的 Service | 多数插件**不暴露** Service（只消费） |
| Host 工具 | `ctx.tools.get(name)` + `definition.execute(args, exec)` | 其他插件 `ctx.tools.register` 的工具 | DSH 原生工具（read/write/pwsh/…）走这条 |
| MCP 工具 | 同上（`ctx.tools.get('mcp__server__tool')`） | 其他插件挂的 MCP server | dsh-mcp-client 把 MCP 工具也注册进 `ctx.tools` |

## 核心入口：`ctx.tools.get(name).execute(args, exec)`

读 DSH 源码（`@deepseek-ai/dsh-tools/lib/types/`）确认：

1. `ctx.tools.get(name, scope?, toolSet?)` → `ToolDefinition | undefined`。省略 scope = **全局 view**（`this.view(undefined)`），含所有全局注册的工具（Host + MCP）。
2. `ToolDefinition.execute(args, exec)` —— 直接调用工具 body。**这是 coreecho 跨插件调工具的唯一干净入口**。
3. `exec`（execution 对象，`pipeline.js:60-127` `createExecution` 构造）字段：`{ token, callId, rootCallId, name, signal, arguments, agent?, toolSet?, parent?, schema?, deferContext(), concludeTurn() }`。coreecho 直接调用时，工具 body 通常用 `execution?.signal`（可选链），故只需传 `{ signal }` 甚至 `{}`。
4. `ctx.tools.execute(input)` **不是**跨插件调用的入口——它是 `selectExecutor(input.agent).execute(input)`（委托给 executor 管线，走 prepare/dispatch/complete + 审批/guard，input 是 ToolBatchInput 格式），太重且需要 agent scope。

## 关键结论

- **coreecho 调其他插件工具** = `const def = ctx.tools.get(name); await def.execute(args, { signal })`。
- MCP 工具（`mcp__server__tool`）**也在 `ctx.tools` 里**（dsh-mcp-client 注册），所以 coreecho 无需自建 MCP client，直接 `ctx.tools.get('mcp__snowluma__xxx')` + `execute` 即可。
- 调 Service 需其他插件 `ctx.provide`（目前 coreecho 自己也没 provide，见 index.js 无 `ctx.provide`）。

## 待定

- 具体场景（用户 m01028「我先描述具体场景」，尚未描述）：要调哪个插件、什么能力、从哪个触发点（桌宠主动搭话？QQ 消息处理？CUA 结果后处理？）。
- 按场景选通道：若目标是 Host 工具/MCP 工具 → `ctx.tools.get` + `execute`；若目标是 Service → `ctx.get`（但需对方 provide）。
