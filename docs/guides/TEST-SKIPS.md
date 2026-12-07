# `npm run test:audit` 的 13 条跳过，到底是什么（2026-12-07 收口）

`test:audit` 现在稳定在 **298/311 通过 + 13 跳过 + 0 失败**（311 = 298 + 13，对得上）。
只要退出码是 0，这 13 条跳过就不是「没跑」而是「按设计不跑」——它们全部是**真环境测试**，
在编辑会话里跑没有意义或会真发消息/花钱。下表把它们一次说清，省得下次看见「13 跳过」又去排查。

## 一、必须真环境（设 `COREECHO_LIVE=1` 才跑）

| 测试 | 为什么默认不跑 | 跑它需要 |
| --- | --- | --- |
| `test-dsh-auth` | 真铸造 DSH Cookie + 401/200 往返 | DSH 在跑（`dsh web` 或桌面端） |
| `test-dsh-session-retire` | 真建会话 + 真退役 | DSH 在跑 |
| `test-dsh-v2-wait` | 真建 qq-chat-v2 会话并提问 | DSH 在跑 + 可用的模型额度 |
| `test-onebot-connection` | 需要 SnowLuma 的 OneBot WebSocket 网关在线 | SnowLuma 在跑且已登录 |
| `test-mcp-web-search` | 真请求外网（Web Search / Fetch 真回包） | 网络 + 搜索额度 |
| `test-vision-media` | 断言的是本机 live 配置（`dsh.model` 是否多模态）+ 桥接端点 | 本机配置 + 桥接在跑 |
| `test-bili-memory` | 断言本机 B 站记忆/分享池，没素材无从判断 | 本机 B 站登录 + 有素材 |
| `test-bili-dynamics` | 缺 `state/bili-dynamics-state.json` | 先启动一次桥接建立基线 |
| `test-bili-card` | **会向 ownerQQ 真实发送** B 站分享卡 | 明确许可 + `COREECHO_LIVE=1` |
| `test-mcp-safe` | 连真实 QQ 桥接并尝试发送 | 明确许可 + `COREECHO_LIVE=1` |
| `test-console` | 打活的 HTTP 接口 | 桥接控制台在 `127.0.0.1:3100` |
| `test-console-ui` | 依赖 playwright | `npm i -D playwright` + `npx playwright install` |

跑法（PowerShell）：

```powershell
$env:COREECHO_LIVE='1'; npm run test:audit
# 只跑某一条：
$env:COREECHO_LIVE='1'; node scripts/test-dsh-auth.mjs
```

## 二、永远不跑（发版专用）

| 测试 | 原因 |
| --- | --- |
| `test-release-manifest` | 清单是**发版产物**；编辑会话里工作树与 HEAD 必然有差异，跑它必然红。只在发布会话的 §1.8 三条门禁里跑 |

## 三、还有一条不是测试

审计里的 `⏭ 跳过桥接端点检查（离线模式…）` 是 `test-mcp-safe` 内部的一步，不是独立脚本，
所以「13 条跳过」里它被算在脚本总数外——这就是 311 = 298 + 13 的来历。

## 四、判断准则（给下次的我）

1. 看到「13 跳过」**不要**当成问题；只有 `298` 掉下来或 `0 失败` 变成非 0 才是问题。
2. 想提高覆盖：优先给「真环境才有意义」的测试加**离线替身**（harness 注入假响应），而不是把 `COREECHO_LIVE=1` 塞进 CI。
3. 任何会**真发消息/真花钱**的测试（`test-bili-card`、`test-mcp-safe`）永远不许在无人确认时跑——这是红线，不是懒。
