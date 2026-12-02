# 2026-11-20 CUA 深度收口：coreecho 成为 DSH 原生 computerUse 的 Windows provider

## 现象 / 需求
用户（m00908）：给 coreecho 增加「跨插件、应用操作」的能力。用户拍板：跨应用方向 = 通用桌面应用 UI，把 CUA 收口到 DSH 原生 computerUse（而非 coreecho 自己另起 MCP）。

## 环境
- DSH Desktop（Electron，`DeepSeek Harness.exe`），DSH_PROFILE=desktop，内置 node 运行时 v24.21.0。
- coreecho 插件（`C:\Users\Muxi\coreecho\plugins\coreecho`，link 本地安装，v0.8.9）。
- Windows 10/11，单屏 2048×1152。

## 根因（为什么「收口」之前没做成）
DSH 原生的 computerUse 体系分三层，但 **Windows 缺 backend**：
1. `@deepseek-ai/dsh-computer-use`（Service name `"computerUse"`）：`register(name)` 独占 provider slot，纯标记/协调。
2. `@deepseek-ai/dsh-cua`（共享 CUA 层）：`installCua(ctx, config, backend)` 定义单工具 `cua`（request.method 分发 getApp/screenshot/click/type/…），把工具注册到 tools 服务 + systemPrompt 注入 guidance。backend 抽象 = `{helperPath, createChannel, capabilities, guidance, permissionParameters}`。
3. `@deepseek-ai/dsh-cua-bundle`：**macOS 专属**（`dsh.bundle.platforms:["darwin"]` + optionalDependency `dsh-experimental-cua-macos`），提供 macOS backend。

→ 当前 Windows DSH 无 provider 注册、无 "cua" 工具（Tool listTools 已确认）。coreecho 之前用 koffi 自研的 mcp-cua（12 个独立 MCP 工具）能填空白，但协议不同（dsh-cua 是单工具 "cua"）且未接入 computerUse。

## 完整逻辑
coreecho 提供 Windows backend，深度收口到 DSH 原生 computerUse：
- helper 是独立进程（koffi 在 helper 里加载，与 DSH 宿主隔离），协议对齐 dsh-cua 的 native-client（JSONL stdin/stdout 帧）。
- coreecho 不 import `@deepseek-ai/dsh-cua`（npm 版本 0.2.1-alpha.3 与 DSH 内置 0.2.2-rc.3 错配），直接走 DSH 注入的 Cordis Service（版本天然一致）。

## 修法（3 新文件 + 1 接入 + 1 测试）
1. `src/cua/helper.js`：JSONL helper（readline 读请求帧 `{id,method,params}`，写响应帧 `{id,result}|{id,error}`，顺序处理）。实现 17 method（getCapabilities/listApps/findApps/getApp/activate/show/listWindows/mouseMove/click/drag/scroll/typeText/pressKey/sendKeyEvent/paste/screenshot + host-only 5 个），6 个 accessibility（getState/listActions/performAction/invoke/setValue/selectText）返回 `NATIVE_UNSUPPORTED`。坐标=屏幕物理像素，windowId=listWindows z 序序号（1-based），paste 用 PowerShell Set-Clipboard + Ctrl+V。
2. `plugins/coreecho/lib/cua.js`：`registerCua(ctx, {enabled, log})` —— enabled!==true 直接返回空；否则懒 spawn helper + JSONL client（pending Map 按 id 匹配），注册 `ctx.get('computerUse').register('coreecho-cua')` + `ctx.get('tools').register(tool{name:'cua'})` + `ctx.get('systemPrompt').section({name:'computer-use:coreecho-cua', order:TOOL_COMPUTER_USE=3000})`，`ctx.effect` generator 逆序清理（含 `client.dispose()`）。screenshot 走 `ctx.get('attachments').saveImages([{data: Uint8Array, mediaType:'image/png'}])` 拿 durable attachment，`output.render` 返回 `[{type:'text', metadata}, {type:'image', attachment}]`。
3. `plugins/coreecho/lib/index.js`：import `registerCua`；apply 里 `startSyncTimer()` 之后 `try { const cuaCfg = readUnified().config?.cua ?? {}; registerCua(ctx, { enabled: cuaCfg.enabled === true, log: pluginLog }); } catch { pluginLog('[cua] 注册失败：…'); }`。
4. `scripts/test-cua-service.mjs`：mock ctx + 真实 helper 集成测（开关/注册/execute getCapabilities·listWindows·screenshot/未知 method/renderResult），已加进 `scripts/test-audit.mjs` tests 数组。

## 关键约束（DSH 契约，踩坑记录）
- 工具注册：`ctx.get('tools').register(definition)` 的 `definition.parameters` 必须是 **raw JSON Schema**（`{type:'object', properties, required}`），`output` 必须 `{schema, render(function)}`，`output.schema:{}` = 不校验 value。
- 图片：DSH model content 的 image block = `{type:'image', attachment}`（**不是 base64 data**）；attachment 由 `ctx.get('attachments').saveImages([{data: Uint8Array, mediaType}])` 产出（data 是解码后 Uint8Array，不是 base64 字符串）。
- systemPrompt section：`order` 必须有限数字，text 里不能有 `{{`/`}}`（会被 interpolate）。

## 验证
- `node scripts/test-cua-service.mjs`：8 passed，exit 0（cleanup 正确关闭 helper）。
- 全量 `node scripts/test-audit.mjs`：exit 0（177/177，含新增 test-cua-service.mjs）。
- 配置 `~/.dsh/coreecho/config.json` 的 `cua.enabled=true` 已开。

## 遗留
1. **accessibility 6 method 未实现**（getState/listActions/performAction/invoke/setValue/selectText）：MVP 设 `appLevelAccessibility:false`，返回 NATIVE_UNSUPPORTED；后续补 Windows UI Automation（UIA）。
2. **需重启 DSH** 后 cua 工具才挂上（coreecho 插件代码变更 + 新 provider 注册都要重载）。
3. **坐标模型差异**：dsh-cua 用 window 坐标（windowId+window-local），本实现用屏幕物理像素（截图像素 1:1 屏幕坐标），guidance 已注明。
4. **跨插件调用场景**：用户（m01028）选了「我先描述具体场景」，尚未描述，不阻塞 CUA 收口；后续单独做。
