# 2026-12-08 · 记忆自主权两支笔上线（keep_memory / letgo_memory）

## 现象

- 用户看到什么：她能在对话里主动说「这条留住」或「这件事我放下了」——但在此之前，模型侧**没有任何写记忆卡的工具**，
  只有后台 HTTP 入口（`applyMemoryCardAction`）。降档挂起后要等她表态，而她在对话里根本没法表态。
- 复现步骤（上线前）：
  1. 降档触发（`refreshMemoryStages` 挂起一条待定）
  2. 等她在对话里表态
  3. 结果：她只能发文字，没法真的把这条留在长期层 / 放下去
- 影响面：只影响她自己的记忆卡写入权限，不碰主人财务/密钥。**有数据后果**——`archive` 是真忘（进全量档案），
  所以默认 `mode=down` 而不是 `archive`。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 0.2.2 |
| CoreEcho 版本 | v1.3.0，rev `20261208-v16` |
| 安装方式 | git（`C:\Users\Muxi\coreecho`），`~/.dsh/coreecho` 为 junction |
| 其它相关版本 | 配置文件 `~/.dsh/coreecho/config.json` → 符号链接到 `~/.dsh/surfcore/config.json` |

## 根因

- 代码位置：
  - `plugins/coreecho-plus/host/memory-agency.js`：两支笔的实现（`registerMemoryAgency`）
  - `plugins/coreecho/lib/register-optional-tools.js:78-91`：接线点，读 `config.memoryCard.agency.enabled`
  - `plugins/coreecho/lib/index.js:35, 3879`：import 并传入 `registerMemoryAgency`
  - `plugins/coreecho/lib/store.js:105-112`：`DEFAULT_UNIFIED.memoryCard.agency`
- 问题链条：代码早就写好了，但
  1. `memoryCard.agency.enabled` **在仓库默认值和本地配置里都没有**，`readUnified()` 取到 `{}`，
     `enabled === true` 为假 → `registerMemoryAgency` 第一行 `if (enabled !== true) return () => {}` 直接返回空函数。
  2. 注册成功时**不写日志**（只有失败写），所以「到底注册上没有」在日志里看不见——这一条让我一度误判成「没注册」。
- 为什么之前没发现：默认关是有意设计（写自己记忆的权限不该默认给），所以没有任何测试或日志提示「这个功能没开」。

## 完整逻辑（给用户看的那一遍）

- **链路**：DSH 进程内加载 coreecho 插件 → `lib/index.js` 的 `registerOptionalTools(...)` →
  读 `store.js:readUnified().config.memoryCard.agency` → `registerMemoryAgency(ctx, { enabled, config, log })`
  → `tools.register({ name: 'keep_memory' | 'letgo_memory' })` → 模型工具表。
  调用时 `execute` **同进程直调** `applyMemoryCardAction('keep'|'let-go')`，不走 HTTP、不用令牌。
- **机制**：`enabled !== true` 就静默返回空函数，是刻意的「默认不给权限」。所以开关不打开时，
  既没有工具、也没有日志、也没有报错——三重静默。这正是本次踩的坑。
- **爆炸半径**：1 个进程（DSH 主进程）× 2 个工具 × 静默=3 → 6 分。碰用户数据（记忆卡），不碰密钥、不花钱。
- **取舍**：
  - A：只在本地配置文件里写 `true` —— 成本最低，但「仓库里看不到这个开关的默认值」，换机器会重蹈覆辙。
  - B（选了）：仓库 `store.js` 明写 `agency: { enabled: false }` 作为默认值，本地配置显式 `true` 覆盖。
    收益是默认值有据可查；成本是多改一处；风险低（`deepMerge` 时用户值优先）。
  - 另补：注册成功也打一行日志，让「注册上没有」这件事以后一眼可见。
- **生效与重启**：`store.js`、`memory-agency.js`、`register-optional-tools.js` 都只在插件加载时读一次 →
  **必须重启 DSH**（不是只重启桥接）。配置改动同理。

## 修法

- `plugins/coreecho/lib/store.js`：`DEFAULT_UNIFIED.memoryCard` 增加 `agency: { enabled: false }`（默认仍关，只是明写）。
- `plugins/coreecho-plus/host/memory-agency.js`：注册时收集工具名，注册结束后
  `log?.('[memory-agency] 已注册 keep_memory / letgo_memory（她自己的记忆笔）')`。
- 配置：`~/.dsh/surfcore/config.json` 的 `memoryCard.agency = { "enabled": true }`
  （`~/.dsh/coreecho/config.json` 是它的符号链接，改一处即两处）。
- 为什么没选更简单的：只在配置里改一行也能跑起来，但仓库就失去了「这个开关存在且默认关」的记录。
- 回滚：配置改回 `false` 或删掉 `agency` 键 → 重启 DSH，工具消失，没有任何数据影响。

## 验证

- 自动化：`npm run test:audit` → **310/323 passed，0 failed**，13 条环境跳过（`state/logs/audit-20261208-2127.log`）。
  `scripts/test-core-boundary.mjs` → 8 节全过（rev `20261208-v16`）。`test-memory-card-act.mjs` → ✅。
- 失败路径：`registerMemoryAgency` 在 `tools` 服务缺失时打 `[memory-agency] 未找到 tools 服务…`；
  工具调用失败走 `fail(out)`，抛带 `code` + `hint` 的 Error（AGENTS.md §1.7）。
- 手工验证（重启后 `~/.dsh/coreecho/plugin.log`）：
  ```
  [2026-12-08T14:22:02.781Z] [memory-agency] 已注册 keep_memory / letgo_memory（她自己的记忆笔）
  ```
  与 `[diary] 已注册 write_diary / read_diary`、`[agent-task] 已注册 agent_task` 并列，确认插件启动时确实挂上。
- 隔离复现（`readUnified()` + 假 `tools` 服务）：`注册结果: [ 'keep_memory', 'letgo_memory' ]`。
- 没验证到的部分：**没有在真实对话里让她真的调一次** `keep_memory` / `letgo_memory`（工具在表里、注册日志在，
  但端到端调用未实测）。`archive` 模式（真忘）也没实跑过。

## 遗留 / 后续

- 需要补的测试：一条端到端用例——真跑一次 `keep_memory`，断言记忆卡里那条的 `weight` 上升、`stage` 回到长期层。
- 需要补的测试：`letgo_memory` 的三种 mode（down / suppress / archive）各一条断言。
- 需要改的文档：`docs/RELEASE-QUEUE.md` 已登记本批次。
- **踩坑记录（值得进 PITFALLS）**：功能开关默认关 + 成功不写日志 + 无测试覆盖 = 三重静默，
  排查时会被误判成「代码没接上」。凡是「只有失败才记日志」的注册路径，都要补一行成功日志。
