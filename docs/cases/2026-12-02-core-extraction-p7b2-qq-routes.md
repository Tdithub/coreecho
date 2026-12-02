# 2026-12-02 核心提取 P7b-2：QQ 网关 HTTP 路由（socialV2 / social / send）搬进 coreecho-plus

## 链路和问题

P7a 搬走了 QQ 网关的模块，P7b-1 搬走了 B站/黑话/表情管理端路由，桥接 `src/bridge.js` 里还剩约 75 条 QQ 社交引擎路由（socialV2 63 条、旧 social 4 条、统一发送 /api/send/{group,private,reply}）。这些是 QQ 插件的接口，不属于核心。

## 机制及取舍

- 七个连续路由块原样搬成七个模块：`plugins/coreecho-plus/lib/routes-{social,socialv2-session,socialv2-send,socialv2-media,socialv2-wait,socialv2-query,send}.js`。每个导出 `handleXxx(deps)`（返回 true=已回应、false=交回桥接）和 `XXX_ROUTES` 路由表；模块本身**零 import**，依赖全部按调用注入。
- 抽取用 acorn 做作用域分析（临时脚本，不入库）：自由变量 = 要注入的依赖；顶层 `return;` → `return true;`；桥接里会被**整体重新赋值**的 `let`（`currentMode` `state` `sessionEpoch` `groupPolicyCache` `stickerEntries` `stickerSyncedAt` `slangEntries` `selfUserId` `selfDisplayName` `imageInputSupport` `initialPromptsWritable` `lastForcedAgentStickerSync`）不按值传，改走 `bridgeVars` getter/setter——按值传会在 `await` 之后读到旧值（模式切换、表情同步、会话重置都在别处改它们），第一版就因此挂了 wait 的「中途改权限」两条测试。
- 留在桥接：前置鉴权闸门（agent token 白名单、管理端专用路径）、`/api/send/voice` 操作者语音通道（m01984 语音留核心）、所有内存态与发送管线。
- 顺手发现的老 bug：`/api/socialV2/sticker-image` 不支持看图分支的日志引用了未定义的 `index`（被 try/catch 吞掉，日志从没写出来过）；搬家时作用域分析把它暴露出来，改记表情 id。

## 影响、验证与回滚

- VM harness（`scripts/audit-bridge-harness.mjs`）注入七个模块 + `context-snapshot`：原来 `buildContextSnapshot` 只在 snapshot 分支里惰性引用，现在调用点立即取值，VM 里缺它就全 500。
- 15 个接线测试用正则查桥接源码（某条出口接了某闸门），代码搬走后改用 `scripts/lib/bridge-source.mjs` 的 `readBridgeSource()`（桥接 + routes-*.js 拼接），断言一字未改；`test-repeat-guard` 的「守卫在记账之前」改为从守卫位置往后找。
- 新增 `plugins/coreecho-plus/scripts/test-qq-route-modules.mjs`（23 项：导出/零 import/桥接与 harness 接线/桥接无残留分支/bridgeVars 存取器），已登记 audit。
- 全量 audit 零 FAILED；`plugins/coreecho` `npm test` 全绿。
- 回滚：revert 本提交。
