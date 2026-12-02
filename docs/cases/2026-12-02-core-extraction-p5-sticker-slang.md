# 2026-12-02 核心提取 P5：表情与黑话搬进统合插件 coreecho-plus

## 链路和问题

用户 2026-12-02 定下新边界：核心 = 记忆/情绪/人格（设计稿那块）+ 语音 + 设置 UI；**其余功能统合成一个插件**，本地使用。
表情（`sticker-lib` / `sticker-semantics`）与黑话（`slang-learner`）是最小、最自洽的一块，先搬。

## 机制及取舍

- 新 bundle `plugins/coreecho-plus`（package.json / cordis.patch.yml / index.js 空壳 apply / README），`scripts/setup-dsh.mjs` 的 `BUNDLE_NAMES` 登记，`test-audit-setup` 同步。
- 三个文件 `git mv` 进 `plugins/coreecho-plus/lib/`，**不留转发壳**（语音那轮的经验：壳只会多一层同构维护）；调用点（`src/bridge.js`、`src/mcp-snowluma-safe.js`、harness、9 个脚本）直接改指新路径。
- `md-to-plain.js` 被核心（bridge / forward）与插件共用 → 判为**核心通用工具**，留在 `src/`，插件反向引用 `../../../src/md-to-plain.js`（插件 → 核心是合法方向）。原计划把它收进 `core/support`，但 `test-core-boundary` 钉死 support 只许四个文稿 0 命中的支撑模块，没必要为它破例。
- `stickers` 9 / `slang` 14 条路由没动：它们挂在 QQ 二代通道上，随 P7 QQ 网关一起迁。
- 位置耦合：`test-qq-model-view` 把 `mcp-snowluma-safe.js` 复制进临时 fixture 运行，现在要把 `sticker-semantics.js` 复制到 fixture 的 `plugins/coreecho-plus/lib/`；`test-sticker-semantics` 读源码文本、`verify-dsh-020-adaptation` 的语法检查清单改指新路径。

## 影响、验证与回滚

- 新 `plugins/coreecho-plus/scripts/test-plus-bundle.mjs`：已迁模块在 src 里不许再有 / lib 只依赖本包或核心通用模块 / 名字三处一致 / BUNDLE_NAMES 登记。
- 全量 `npm run test:audit`：235/246 scripts passed（另 11 条跳过：环境不在，见各自输出里的「⏭ 跳过」）.；`plugins/coreecho` 的 `npm test` 全绿。
- 回滚：revert 本提交。

## 发布交接

插件只在本地用；`?rev=` 令牌未换。
