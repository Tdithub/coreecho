# coreecho-plus

CoreEcho 的统合插件：核心之外的全部功能都在这里，**只在本地使用**。

| 归属 | 内容 |
| --- | --- |
| 核心 `coreecho` | 记忆 / 情绪 / 人格（设计稿 v50 那块）、语音、设置 UI 控制台 |
| 本包 `coreecho-plus` | 表情（`lib/sticker-*.js`）、黑话（`lib/slang-learner.js`）；后续阶段：B站、QQ 网关、计费 token、检索/CUA、桌宠 |

迁移路线与门禁见 [`docs/CORE-EXTRACTION-PLAN.md`](../../docs/CORE-EXTRACTION-PLAN.md)。

## 约定

- 搬进来的模块保留原导出面；调用方（桥接、脚本、测试）改指 `plugins/coreecho-plus/lib/`，**不留转发壳**。
- 本包可以依赖核心的通用工具（如 `src/md-to-plain.js`）；反方向只允许过渡期的模块 import。
- 每搬一块都要同步 `scripts/audit-bridge-harness.mjs` 的注入，否则 VM 里桥接所有请求 500。
