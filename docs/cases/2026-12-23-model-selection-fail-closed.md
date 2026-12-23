# 12-23 模型选不上时不要悄悄投递

## 现象与证据

共享会话里 QQ 发送工具与自然收尾工具都返回成功，之后模型响应空内容并触发重试。本机还出现 `no adapter registered for provider "ideastead"` 和 `session/model-unavailable`。两种问题不能合并成「QQ 发送失败」。

本机 CoreEcho config 显式选择 `ideastead/deepseek-v4.1-flash-1214` 且 `followDefaultModel=false`；web profile 的 DSH 默认模型则是 `custom-openai/gpt-5.6-sol`。profile setup 前后备份中的 adapter keys 同为 `custom-openai,custom-glm`，所以目前无法证明安装删掉了 ideastead adapter。bridge 的模型目录探测调用 `session/modelCatalog`，404 时回退 `session/models`；本机当前 DSH 0.3.0-rc.4 没公开这两个 RPC，日志证实后者 HTTP 404，动态 fallback 因而失效。

## 根因、修法与边界

`ensureSession` 对现有会话虽调用 `ensureChatModel`，但忽略 `failed` 后仍返回会话；新建会话则完全忽略模型选择结果。DSH 因此仍可接受 prompt 并使用自身默认模型，使 QQ 实际回复路由和 bridge config 不一致。

现在只有 `applied` 允许继续；模型 unavailable / adapter 缺失即拒绝本轮投递，保留现有会话和历史给后续恢复，返回明确的本地设置检查提示。不会自动选择另一 provider，避免把 QQ 内容送去意外的模型或产生费用。正确 provider adapter 的缺失仍需另查。

## 影响面与验证

影响一个 bridge 会话投递入口。失败路径会清晰失败，不修改 QQ 状态、不删除会话。测试：`node scripts/test-audit-bridge.mjs` 钉住现有与新会话均 fail closed；`node scripts/test-bridge-boot.mjs`、`node scripts/test-model-options.mjs`、`npm run test:audit`、`npm run test:regressions` 通过。

当前运行桥接不会自动加载工作区改动，需在确认 provider 配置可用后再单独重启验收。本修复不宣称已修复 empty response；它防止选模失败后静默错用 DSH 默认模型。

## 回滚与发布交接

按本次提交还原 `src/bridge.js` 并移除对应 fail-closed 测试与本案例即可回滚。候选 patch：模型选择未成功时停止投递；不变更 provider/model、不迁移数据。上线前应先确认正确 adapter 已加载且 `session.selectModel` 成功。
