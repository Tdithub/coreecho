# 2026-12-02 核心提取 P6：B站 后端模块搬进 coreecho-plus

## 链路和问题

P5 定下单一统合插件 `coreecho-plus` 之后，B站 后端的五个模块是第二块：
`bili-api`（取视频/动态）、`bili-card`（分享卡）、`bili-dynamics`（动态同步）、`bili-memory`（B站 记忆索引与分享素材池）、`bili-share-scheduler`（定时分享）。

## 机制及取舍

- 五个文件 `git mv` 进 `plugins/coreecho-plus/lib/`，不留转发壳；`src/bridge.js`、`scripts/audit-bridge-harness.mjs` 与 8 个脚本改指新路径。
- `share-mode.js`（插件宿主 store/automation 也在用）与 `character-persona.js`（角色/记忆路径，核心）留在 `src/`，由插件反向引用；`test-plus-bundle` 的 `CORE_OK` 白名单同步加这两个。
- 没动：5 条 `/api/bili/*` 路由、`plugins/coreecho/extensions/bili`（经 `registerApi` 自挂）。它们和 QQ 路由用同一套迁法，放到 P7 一起做。
- 状态文件（`state/bili-*.json`）路径不变：模块不按自身位置推算目录，都由调用方传 `stateDir`，搬家无位置耦合。

## 顺带修的安全问题

`scripts/test-bili-card.mjs` 直连 SnowLuma `/send_private_msg`，每次全量 audit 都会给 ownerQQ 真发一条 B站链接卡（绕过 bridge，日志查不到）。
闸门 97ef714 只在 `feat/emotion-v50` 上，本分支没有 → 今天 4 次 audit 各发了一条。0ecbd32 补上 `requireLive`（未设 `COREECHO_LIVE=1` 时 exit 77）；
本次 P6 全量 audit 日志里已无 `send status`。

## 影响、验证与回滚

- 全量 `npm run test:audit`：233/246 通过、13 条环境闸跳过（多出的 2 条是新加闸的 bili-card / mcp-safe）、零 FAILED；`plugins/coreecho` 的 `npm test` 全绿。
- 回滚：revert 本提交（注意 0ecbd32 里 test-bili-card 的 import 已指向新路径，一起回滚）。
