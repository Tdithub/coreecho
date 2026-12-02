# 2026-12-02 核心提取 P7b（第一批）：B站 / 黑话 / 表情管理端路由搬进 coreecho-plus

## 链路和问题

P5/P6 搬走了表情、黑话、B站的实现模块，但控制台用的 HTTP 路由还写在 `src/bridge.js` 里，核心仍然「知道」这些功能的接口细节。

## 机制及取舍

沿用 P4b-1 跑通的模式：路由函数放插件，**依赖按调用注入**（`sendJson` / `readBody` 是按请求创建的），返回 `true` 表示已回应，`false` 交回桥接继续派发——和搬迁前「没匹配就落到下一个 if」的行为完全一致。

| 模块 | 路由 | 注入的桥接状态 |
| --- | --- | --- |
| `plugins/coreecho-plus/lib/routes-bili.js` | `/api/bili/{status,prompt-preview,memory/refresh,share-now,dynamics/poll}` | `biliMemory` `biliDynamics` `biliShare`（可能热更新成 null，每次取当前值） |
| `plugins/coreecho-plus/lib/routes-slang.js` | `/api/slang` 及其子路径共 14 条 | 黑话数组会被整体替换（filter / 清空），所以给 `getSlangEntries` / `setSlangEntries` 存取器；学习窗口、冷却表按引用传 |
| `plugins/coreecho-plus/lib/routes-stickers.js` | 管理端 `GET /api/stickers`、`POST /api/stickers/{sync,note,remark}` | 表情条目与同步时间给 getter |

- 内存态**不搬**：桥接的消息管线、学习会话、同步定时器也在读写它们，搬走会变成双头写。
- 智能体侧（带 `x-agent-token`）的表情鉴权分支和 socialV2 表情路由留到 socialV2 那批一起搬。
- `scripts/audit-bridge-harness.mjs` 同步注入三个路由模块（VM 会删掉桥接顶层 import，P4b-1 的教训）。

## 影响、验证与回滚

- 新增三份纯假依赖单测：`test-bili-routes`（9）、`test-slang-routes`（12）、`test-sticker-routes`（6），已登记 audit。
- 全量 `npm run test:audit` 零 FAILED；`plugins/coreecho` `npm test` 全绿；`test-audit-bridge` / `test-audit-regressions` / `test-stickers` 通过。
- 回滚：revert 本提交即可。
