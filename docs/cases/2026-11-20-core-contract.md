# CORE 只读契约（Phase 0）：任何表面与子插件都只能读、不能改

> 一句话：把 `queryCore` 包成**版本化、冻结、零写通道**的 Service（`src/core-contract.js`），
> 让「其他插件对 core 只读不改」从口头约定变成机制；同时把入站信息收敛成统一信封，
> 使**任何来源**（QQ / B站 / 桌宠 / 未来 `ext:<id>`）进来都有一份可读判断。

## 现象

- 用户看到什么：不是 bug，是**设计债务**。用户原话（2026-11-20）：
  「三步走：① 瘦身把其余功能做成子插件；② 按两份文档继续完善 core；③ 集合操作工具，
  指令优先从 core 出发，**其他插件对 core 只读不改**」。
- 现状缺口：
  1. `src/core-terminal.js` 的 `queryCore` 虽已是纯函数只读入口，但**没有任何对外的 Service**：
     coreecho 全仓（`plugins/coreecho/lib/*.js` 与 `qq-mode/*.js`）**零 `ctx.provide`**
     （已用 Select-String 确认）。别的插件想用 core 的判断，只能 import 源码路径或去读它私有的磁盘文件。
  2. `plugins/coreecho/lib/extensions.js` 的 `ExtensionHost.createApi()` 已经把
     `memory` / `align` / `bridge` **裸句柄**和 `config.set` 一起交给扩展——
     这是写通道，与「只读不改」直接冲突。
  3. 没有统一信封：谁来都能自己拼 `{message, context}`，`venue` 猜错就等于隐私口径错。
- 复现步骤：`grep -r "ctx.provide" plugins/coreecho/lib/` → 0 命中；
  `grep -n "config.*set\|rawState" plugins/coreecho/lib/extensions.js` → 有 `set`。
- 影响面：不丢数据（本 Phase 只增不改行为）。风险在**后续** Phase：没有契约时会有人从
  扩展里直接改记忆卡 / 配置，出现双头写。这个 Phase 就是把门先装上。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH 桌面版（profile `desktop`） |
| CoreEcho 版本 | 0.9.0（HEAD `865f772`，分支 `local`） |
| 安装方式 | git 源码仓库 `C:\Users\Muxi\coreecho` + profile 链接 |
| 其它相关版本 | Node ≥ 22.13（本机 v24.12.0）；无新增依赖 |

## 根因

- 代码位置：
  - `src/core-terminal.js`（HEAD 版 `queryCore`，175 行）——**有决策，无门面**。
  - `plugins/coreecho/lib/extensions.js:createApi()` ——**有门面，无边界**（给了裸句柄 + `config.set`）。
  - `plugins/coreecho/lib/index.js`（4429 行）——只 `ctx.get(...)`，**从不 `ctx.provide`**。
- 问题链条：判断逻辑在 core 内部长得很好，但**没有稳定边界**。于是：
  ① 每个新表面都要自己 import 内部分析函数 → 实现细节被复制、口径开始漂移；
  ② 扩展拿到裸句柄后可以直接写记忆卡 → 与 `memory-card.js`「唯一写者」冲突（双头写）；
  ③ 没有信封 → `venue`（公开/私密）靠各调用方自己判断，一处猜错就是隐私事故。
- 为什么之前没发现：core 一直是「一个插件自己用自己」的形态，内部调用不需要契约；
  直到用户提出「万物连于 core」才暴露出**跨边界**的需求。

## 完整逻辑（给用户看的那一遍）

- **链路**：`表面（QQ/B站/桌宠/ext）→ ctx.get('coreecho') → core-contract.terminal.decide(envelope)`
  → `queryCore` → 只读结果（含判断来源与置信度）→ 表面自己决定怎么用。
  宿主侧读快照由 `createCoreService({readCard, readConfig, log})` 注入，
  契约本身**不碰盘、不碰网络**（纯函数）。
- **机制**：三层保证「只读」是机制而不是自觉——
  ① 返回值 `Object.freeze`，**连 `terminal` 子树一起冻**（否则消费方能把 `decide` 换掉）；
  ② `FORBIDDEN_SERVICE_KEYS` 明列 13 个写通道名，`assertReadOnlyService()` 逐层扫（含 `terminal.*`）；
  ③ 信封 `surface` 缺失即抛结构化错误——「谁在说话」决定隐私口径，猜不得；
  非法 `venue` 落到**最保守**的 `private`，`relation` 给不出就留 `null`（不猜 0，0=陌生会静默放宽）。
- **爆炸半径**：进程 1（宿主）× 读者 0（本 Phase 尚未接线到任何表面）× 静默 3 = 0 分。
  不碰用户数据、不碰密钥、不花钱。**这是刻意选的最小半径起手**：先立契约，后逐个点亮。
- **取舍**：
  - A. 直接给扩展/表面 `queryCore` 源码 import（最省事）→ 否：无版本、无边界、无法拒绝写通道。
  - B. `ctx.provide` + 冻结 Service + 信封收敛（本方案）→ 选它：一次成本，之后每次接入都免费；
    且 `assertReadOnlyService` 可在宿主启动时跑，**违规立刻可见**。
  - C. 顺便把 Phase 2（点亮 perceive/salience + 峰终）一起做 → 否：改行为与立边界混在一个提交里，
    出问题时无法判定是"边界错了"还是"参数错了"。
- **生效与重启**：本 Phase **不改任何线上行为**（`decide` 尚未被任何表面调用，
  `terminal.enabled` 默认仍是 `false`，`meta.disabled=true` 正常返回）。
  `ctx.provide` 接线留到 Phase 1/3，届时需重启 DSH（profile 重载）。

## 修法

- 新增 `src/core-contract.js`（251 行，`// [localpatch:core-contract]`）：
  - `CORE_CONTRACT_VERSION = '1.0.0'`（破坏性改动必须升它）；
  - `CORE_SURFACES = ['qq','bili','pet']` + 扩展面 `/^ext:[a-z][a-z0-9_-]{1,31}$/`；
  - `CORE_VENUES = ['public','semi-public','private']`、`CORE_KINDS = ['message','event','command','signal']`；
  - `CoreContractError(code, error, hint)` —— 对齐 AGENTS §1.7；
  - `normalizeEnvelope(input)` / `makeEnvelope(partial)` —— 收敛 + 冻结 + 不动入参；
  - `decide(envelope, {card, config})` —— 转发 `queryCore`，附加 `contractVersion` /
    `terminalVersion` / `envelope` 回显 / `meta.decisionSource`（谁参与了判断）；
  - `createCoreService({readCard, readConfig, log})` —— 冻结的只读 Service，
    读快照失败**降级成「关着的终端」答复 + 留日志**（不炸调用方，但失败可见）；
  - `FORBIDDEN_SERVICE_KEYS` + `assertReadOnlyService(service)` —— 只读自检。
- 未改任何既有文件的逻辑：`core-terminal.js` / `memory-card.js` / `bridge.js` 一行未动。
- 为什么不再简单一点：只做 `export { queryCore }` 也算"暴露"，但拿不到版本、拿不到冻结、
  拿不到信封口径校验——半年后必然退化成"谁都能 import 内部函数"。

## 验证

- 自动化：`npm run test:core-contract` → **`core contract tests OK`**（已在 package.json 注册）。
  覆盖 12 组断言：版本枚举 / 信封收敛（含非法值安全默认、冻结、不动入参、结构化错误）/
  `decide` 关着（`meta.disabled`）与开着（affect.tone、decisionSource、prediction、decision）/
  纯函数（同输入同输出）/ 不动记忆卡 / 结果无 `undefined` / 服务冻结（含 `terminal` 子树）/
  无写通道 / `status()` `describe()` / 读快照失败降级且日志含原因 / 非法依赖抛结构化错误。
- 失败路径断言：缺 `surface`、未知 `surface` 都断言 `code` 与 `hint` 非空；
  读依赖抛错时断言 `meta.disabled === true` 且 `logs[0]` 含原因字符串。
- 手工/集成验证：`npm run test:audit` 全量跑（结果见下"已跑验证"）。
- **已跑验证**（三轮，逐轮收敛）：
  1. 首轮 `test:audit` = **121/179**：新 worktree 没有 node_modules，依赖 import 全崩（假失败）。
     用 `New-Item -ItemType Junction node_modules → 主检出` 补上（`.gitignore` 已含，不会误提交）。
  2. 二轮 = **153/179**，失败集合与主检出（154/179）diff **只差 `test-stickers.mjs`**：
     根因是 worktree 缺 gitignored 的本地 `config.json`（ENOENT at scripts/test-stickers.mjs:127）。
     `git check-ignore -v config.json` 确认 `.gitignore:7` 有意排除 → 从主检出补拷，重跑 **72 通过 0 失败**。
  3. 三轮（补拷后）= **154/179**，失败集合与主检出**逐项相同**——全部是基线既有失败
     （含 `test-persona-classify.mjs`，在主检出 HEAD 上同样失败）。
     **结论：26 项失败无一项由 core-contract 引入，等于零回归。**
- 基线失败不属于本案例修（P6 不顺手补屎山），已如实记录供后续 session 认领。
- 没验证到的部分（老实写）：
  - `ctx.provide('coreecho', service)` 的真实接线**尚未做**，所以"别的插件真的能 `ctx.get` 到"未验证；
  - `ExtensionHost.createApi()` 的写通道**尚未收窄**（是 Phase 1 的活）；
  - 未在真实 QQ/B站 会话上跑（本 Phase 不接线，无观察点）。
- 新 worktree 复现清单（给下一个从工作树开工的人）：
  1. `New-Item -ItemType Junction node_modules → C:\Users\Muxi\coreecho\node_modules`；
  2. `Copy-Item C:\Users\Muxi\coreecho\config.json .`（gitignored，审计套件 26+ 个脚本依赖它）。

## 遗留 / 后续

- 需要补的测试：
  - Phase 1 接线后补 `scripts/test-core-service-wiring.mjs`：宿主 `ctx.provide` 后另一插件
    `ctx.get('coreecho').terminal.decide(...)` 能拿到判断，且**改不动**（冻结 + 无写键）。
  - `assertReadOnlyService` 应在宿主 `apply()` 里跑一次并把 `ok:false` 记进 `plugin.log`
    （现在只有测试在跑）。
- 需要改的文档：
  - `docs/CORE-CENTRIC-ARCHITECTURE.md` §5 —— 待接线后把契约从"草案"改成"已实现（1.0.0）"；
  - `docs/ROADMAP.md`、`docs/HANDOFF.md` —— Phase 0 完成状态；
  - 本案例已登记在 [`README.md`](README.md) 表格。

---

## 发布交接块（可直接转发）

> **改动**：coreecho `feat/core-contract` @ `123e709`（base `865f772`），纯新增 6 文件 / +816 行，不改任何既有逻辑与线上行为。
> **是什么**：`src/core-contract.js` —— 把 `queryCore` 包成版本化（1.0.0）、冻结、**零写通道**的只读 Service + 统一入站信封 Envelope（surface 必需、venue 缺省最保守、relation 不猜 0）。
> **怎么生效**：无需重启——尚未接线；Phase 1 在宿主 `apply()` 里 `ctx.provide('coreecho', …)` 后才对其他插件可见（届时重启 DSH 生效）。
> **怎么验证**：`npm run test:core-contract`（12 组断言）+ `npm run test:audit`（154/179，失败集合与基线逐项相同，零回归）。
> **怎么回滚**：`git revert 123e709` 即可，纯新增文件，无数据迁移、无配置变更。
> **风险**：0（不接线不改行为）；已知的 26 项审计失败全部为基线既有（主检出同现），与本次无关。
