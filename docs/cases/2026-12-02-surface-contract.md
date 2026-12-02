# 2026-12-02 · Phase 3 第一块砖：表面契约与流水线（surface/）

## 1. 现状（为什么从这儿开始）

`docs/CORE-CENTRIC-ARCHITECTURE.md` §6 的 Phase 3 是「表面薄化（= 拆成附属插件）」：
QQ / B站 / 桌宠 从 core 拆出，成为**附属外部插件** —— 只做三件事：
**从脑线读事件 → 调终端拿决策 → 执行动作，只走 §5 只读契约**。

盘点后，这三件事目前只有第一件有地基：

| 件事 | 现在在哪 | 状态 |
| --- | --- | --- |
| 读事件 | `src/brainline.js` 的 `recent({surface, venue, limit})`，事件自带 `surface/kind/venue/who/relation` | 有 |
| 拿决策 | `src/core-contract.js` 的 `decide(envelope, {card, config})`（只读、零 IO） | 有 |
| 执行动作 | 全在 `src/bridge.js`（1.0 MB，表面 I/O 与判断逻辑混在一起） | **没有边界** |

所以「表面薄化」缺的不是又一个抽象层，而是**一条不许绕路的流水线 + 两条硬边界**。
没有它，任何一次「顺手在表面里加个判断」都会把 Phase 5 的债再加重一点。

## 2. 两条路线

| 路线 | 做法 | 收益 | 成本 | 风险 | 回滚 |
| --- | --- | --- | --- | --- | --- |
| A. 直接搬 qq.* 路由进 `plugins/coreecho-qq` | 一步到位把后端路由 + 发送门面搬走 | 一步到位 | 高（要动 `lib/index.js` 4429 行 + bridge 发送链路） | **高**（线上 QQ 回复路径） | 硬 |
| **B. 先立契约 + 流水线 + 静态守卫** | 新增 `surface/`（契约 + 流水线），零产品代码改动，纯新增 | 后续每个表面适配器都有统一入口与边界；越界当场红 | 低 | 低（没人调用它，行为零变化） | `git revert` |

选 B。判据：AGENTS §0.2「先固化契约，再拆低风险」；而且 A 会在表面里再造一套判断逻辑——
那正是 Phase 3 要消灭的东西。

## 3. 做了什么

新增 `surface/contract.js`（契约）：

- `SURFACE_CONTRACT_VERSION = '1.0.0'`；`SURFACE_MAX_EVENTS = 20`。
- `SURFACE_ACTION_TYPES` —— **封闭枚举**：`send_text / send_image / reply / like / comment / follow / danmaku / ask_owner / wait`。
  新动作要改表，改表就要过测试。
- `SURFACE_FORBIDDEN_KEYS` —— 表面**绝不该**持有的核心写通道（`writeMemory` / `saveCard` /
  `maintainMemoryCard` / `refreshForgetting` / `refreshIntrusion` / `setConfig` / `setRecords` / `setMood` / `applyMoodValence` …）。
  塞进去 → `assertSurfaceAdapter` 当场抛 `adapter.forbidden-keys`。
- `normalizeAction` —— 动作必带 `surface`；除 `wait/ask_owner/like/follow` 外必带 `target`；
  缺就抛 `action.type-invalid` / `action.surface-missing` / `action.target-missing`。产物冻结。
- `assertSurfaceAdapter` —— 三件必填：`id`（合法表面名）、`envelope`（脑线事件 → 信封补丁）、
  `plan`（只读 verdict → 动作数组）、`execute`（真执行；失败要返回 `ok:false + code + hint`）。

新增 `surface/index.js`（流水线）：

```js
createSurfaceRuntime({ adapter, readEvents, decide, log, limit, dryRun })
  → { version, contractVersion, surface, dryRun, pump(), status() }
```

`pump()` 一轮：`readEvents()` → `adapter.envelope(e)` → `makeEnvelope`（补 surface）→
`decide(envelope)` → `adapter.plan(verdict, e)` → `normalizeAction` → `adapter.execute(action)`。

- **零 IO**：不 import `fs`/`http`/`ws`，也不 import `bridge.js`/`plugins/**`/`runtime/**`（静态守）。
- **失败必须可见**：每步抛错落成 `counts.failed` 并带 `code`（`surface.read-failed` / `surface.act-failed`），
  `execute` 自己返回 `ok:false` 也算失败 —— 静默失败不算成功。
- **dryRun**：走完 plan 不 execute，但把「本来会发什么」交出来（点火前先看动作）。
- `wait` / `ask_owner` 记 `skipped` 不记 `acted`：把决定权交回主人不算「做了事」。

新增 `scripts/test-surface-contract.mjs`（9 项，全绿）：静态边界（`surface/` 只许 import
`./contract.js` 与 `src/core-contract.js`；剥注释后不许出现 `bridge.js`/`plugins/`/`runtime/`/`memory-card`/`fetch(`/`WebSocket`）、
契约归一（含四种免 target 动作、冻结）、适配器拒绝写通道、端到端（信封真的带着 `surface`/`venue` 到决策层）、
dryRun 与 wait 不执行、四种失败可见、cap 生效、`{events}` 包裹与空事件。

已挂进 `scripts/test-audit.mjs`（`test-core-contract.mjs` 之后）。

## 4. 验证

```bash
node --check surface/contract.js
node --check surface/index.js
node scripts/test-surface-contract.mjs     # 9 pass / 0 fail
npm run test:audit                          # 233/243 passed（另 10 条跳过）
```

## 5. 边界（这一笔**没**做的）

- **没有真实适配器**：`surface/` 现在只有契约与流水线，没有一个 `qq`/`bili`/`pet` 适配器接上脑线。
  这是有意的 —— 第一个真实适配器会带来第一处「表面到底怎么发」的判断，得单独一笔 + 单独 case。
- **没动 `src/bridge.js`**：表面 I/O 仍全在那里；「薄化」要等适配器接上之后才开始减行。
- **没接 `runtime/`**：`decide` 由宿主注入，`runtime.decide` 可以直接当它用，但接线与开关留给下一笔。
- **`ext:<id>` 表面**：契约接受（与 `CORE_SURFACES` 同一套），但没有对应的适配器与测试。

## 6. 坑

1. `new URL('..', import.meta.url)` 对 `file:///…/scripts/x.mjs` 已经**去掉文件名**，外面再包一层
   `path.dirname()` 会把根目录削成 `C:\Users\Muxi` —— 症状是「surface/ 目录不存在」。
2. 静态字样守卫必须**剥注释**再扫，否则头注释里那句「本文件不 import bridge.js」就把自己判红；
   剥的顺序是先整行 `//` 再块注释（块注释正则会被注释里的路径 `/**` 骗走，这个坑 12-01 在
   `runtime` 边界测试上已经栽过一次）。
3. `execute` 返回 `{ok:false}` 与 `throw` 必须**同一种结局**（都进 `failed`），否则「拒绝发送」
   会被记成「发送成功」——这正是 `test-forward` 当年假绿的形状。

## 7. 回滚

纯新增（`surface/` + 一条测试 + audit 名单一行），`git revert <sha>` 即可；产物零行为变化。

## 8. 下一步（Phase 3 的后续砖）

1. **第一个真实适配器**：`qq`（读 `brainline.recent({surface:'qq'})` → `decide` → `execute` 注入
   bridge 的发送函数），**默认关**、先 `dryRun` 跑一遍看动作，再点火。
2. `bili` 适配器（点赞/评论/弹幕走 `extensions/bili` 的 facade）。
3. `pet` 适配器（`src/coopanion-bridge.js` 已经是纯 Node 零 DSH，最适合第一个真点火）。
4. 三个适配器都接上之后，才开始从 `src/bridge.js` 减行 —— 那时「薄化」才有可度量的分母。