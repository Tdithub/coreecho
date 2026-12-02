# surface/ — 表面层（Phase 3：把「用哪把钥匙执行」和「判断」分开）

表面 = QQ / B站 / 桌宠这类**对外接口**。它只做三件事，一件多的都不做：

1. `envelope(event)` — 把宿主读到的事件搬成信封补丁（纯映射）
2. `plan(verdict, event)` — 把核心的只读决策翻成一串动作（不自己判断该不该说）
3. `execute(action)` — 真执行；失败必须 `{ok:false, code, error, hint}`

**判断归核心，表面只负责执行。** 「说什么」不属于这里：那是模型/核心的活，接口留 `decision.say`
或注入 `compose`。宁可不动手（`wait`），也不许表面替核心造句。

## 文件

| 文件 | 是什么 |
| --- | --- |
| `contract.js` | 契约：动作封闭枚举 `SURFACE_ACTION_TYPES`、核心写通道禁列表 `SURFACE_FORBIDDEN_KEYS`、`normalizeAction`、`assertSurfaceAdapter` |
| `index.js` | 流水线：`createSurfaceRuntime({adapter, readEvents, decide, log, limit, dryRun})` → `await pump()` |
| `adapters/constants.js` | 各表面的能力**子集**（`PET_ACTION_TYPES` / `QQ_ACTION_TYPES` 等）。子集必须落在全集里 |
| `adapters/pet.js` | 桌宠适配器（第一个真适配器）：`createPetAdapter({send, compose, name, timeoutMs, log})` |
| `adapters/qq.js` | QQ 适配器（第二个）：`createQqAdapter({send, compose, log})`；目标只来自事件的会话键 |

## 三条刚性（静态守，见 `scripts/test-surface-contract.mjs`）

1. **零 IO**：`surface/` 只许 import 自己与 `src/core-contract.js`；不许出现 `bridge.js` / `plugins/` /
   `runtime/` / `memory-card` / `fetch(` / `WebSocket`（剥注释后扫，例外必须写理由）。
2. **不写核心**：不持有任何写通道（记忆卡 / 配置 / mood / 立场）。
3. **失败可见**：每一步抛错都收敛成 `{ok:false, code:'surface.<step>-failed', error, hint}` 并计入 `counts.failed`。

## 宿主怎么用

```powershell
node desktop/main.mjs --surface pet          # dryRun：读脑线 → 决策 → 只打印动作
node desktop/main.mjs --surface pet --live   # 真发（还需 COREECHO_PET_SEND=1）
node desktop/main.mjs --surface qq           # QQ：dryRun（今天只有这一种跑法）
```

QQ 的 `--live` **会被拒（退 2）**，不是忘了做：`src/bridge.js` 是直接运行的脚本（18835 行、
没有任何顶层 `export`，`sendToQQ` 是闭包），宿主注不进真通道。适配器本身已经写好并测好
`send(key, text)` 这条注入缝，缺的只是把 `sendToQQ` 暴露出来——那天到了，把 `desktop/main.mjs`
里的那段拒绝删掉、给适配器注上 `send` 即可，其余一行不用动。

`SURFACE_RUNTIME_VERSION` 是**形状**版本：`pump()` 从同步改 async 时 1 → 2。形状变了就 +1，
别让宿主的形状断言悄悄失效。

QQ 适配器多出来的三条规矩（都以「发错群的代价不是重试能补的」为理由）：

1. **目标只能来自事件**：`ref.conversationKey` 必须是 `group:<数字>` / `private:<数字>`
   （与 bridge 的 `sendToQQ(key, msg)` 同一套键）；拿不到就 `wait`，不自己编一个。
2. **三类事件分得清**：`dir==='in'` 才回；`out`（她自己的话）防回声、`seed`（记忆种子）
   都不是「有人在跟我说话」，一律不回。
3. **群聊不许被当成私聊**：`venue` 透传；事件没给时按会话键推（`group:` → `semi-public`），
   推不出来就**不写这个键**交给核心兜底——绝不默认成 `private`（那会把群聊当私聊）。

详见 [case](../docs/cases/2026-12-02-surface-contract.md)、[第一个真适配器](../docs/cases/2026-12-02-surface-pet-adapter.md)
与 [QQ 适配器](../docs/cases/2026-12-02-surface-qq-adapter.md)。