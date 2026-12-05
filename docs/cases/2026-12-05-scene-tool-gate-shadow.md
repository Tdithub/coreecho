# 边④：场景 → 工具闸门（A 影子版）

## 现象

- 需求来源（用户原话，转述自开发侧交接）：群里她能摸到全部工具——`cua` 的桌面点击、`web_search`、B站 CLI；
  群友一句「帮我看看电脑」就有可能触发，判错一次就是把真实能力砍掉。
- 复现步骤：无（这不是修 bug，是补一层此前不存在的边界）；影子样本可复现：打开 `tools.sceneGate.enabled` 后
  在群里让她调一次 `mcp__cua__click`，`~/.dsh/coreecho/scene-gate-shadow.jsonl` 会多一行。
- 影响面：只影响两个 QQ preset 的 agent scope（`qq-chat` / `qq-chat-v2`）；**不丢数据**，缺省关；
  判错的代价是「该场景下某个类别工具不可用」，改配置或关掉即恢复。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH NEXT 2.0.24-next（host `dsh 0.2.2-rc.5`），另有一套官方 DeepSeek Harness |
| CoreEcho 版本 | 未发布（`main@0c8ee9a` 之后） |
| 安装方式 | junction：`~/.dsh/plugins/coreecho` → `C:\Users\Muxi\coreecho\plugins\coreecho` |
| 其它相关版本 | js-yaml（preset 解析）、node 24.12.0 |

## 根因（为什么之前没有这层）

- 设计结论在 [`../handoffs/2026-12-04-full-package.md`](../handoffs/2026-12-04-full-package.md) §4.5：
  DSH 的 tools service **没有**「按会话取一份工具清单」的入口——工具注册一次就全局可见。
  真正能按步生效的钩子只有两个：`register(def, { when })`（进 schema 之前）与 `tools.guard`（执行期）。
- 于是「群里不该有桌面工具」这条规则过去只靠提示词（`你没有本地工具`）和 `qq-tool-restrict` 的静态白名单，
  白名单是**按工具名**挡的，不知道「谁在什么场景调」。
- 为什么选执行期：挂在 preset 行上的 guard，作用域就是那一个 QQ 会话；挂 bundle 级会把 QQ 的场景规则
  套到开发会话身上（连我自己的工具会被拦）。

## 完整逻辑（给用户看的那一遍）

- **链路**：`dsh/agent-presets/qq-chat*/agent.cordis.yml` 的 `- id: qq-scene-gate` 行 →
  `plugins/coreecho/qq-scene-gate.mjs`（`inject: ['tools']`）→ `ctx.tools.guard(callback)` →
  `src/scene-tool-gate.js?rev=20261204-v13` 的 `decideSceneTool()` →
  `src/info-flow.js` 的 `resolveInfoFlow` + `sceneToolPolicy`、`src/tool-registry.js` 的 `categoryOfTool`。
  下游只有 DSH 的 guard 判定（放行 / 返回 denial），不改工具注册表、不碰桥接其它路径。
- **机制**：
  1. **守卫必须同步**。`ToolGuard` 的签名是同步返回 `string | ToolGuardDenial | undefined`，
     返回 Promise 会被当成「永远拒绝」——所以「`sessionId` → QQ 会话 key」的映射不现查，
     由后台每 20 秒从桥接 `GET /api/sessions` 拉一次（3 秒超时）；查不到就**放行**（fail-open）。
  2. **三档**：`enabled=false` 根本不装守卫（零开销，缺省）；`enabled=true, shadow=true` 只记样本；
     `shadow:false` 才真拦，返回 `{ reason, info: { code: 'SCENE_TOOL_DENIED' } }`。
  3. **配置热读**：`~/.dsh/coreecho/config.json` 的 `tools.sceneGate` 每 60 秒重读一次，改开关不用重启。
  4. **工具分类修正**：MCP 工具名是 `mcp__<server>__<tool>`，registry v1 按整串匹配，`mcp__cua__click`
     会落到 `generic`。v2 先看 server（`cua` → cua 类、`web-search*` → search 类），再退回内层名字的
     `qq_` / `bili_` 规则，于是「类别」这一层才真的可信。
- **爆炸半径**：进程 1 × 读者 1（只有 QQ agent 的工具调用走这条）+ 静默 3
  （配置读失败→默认关、桥接挂→放行、样本写失败→静默）≈ 3 分；
  不写用户消息内容（样本只有时间 / 会话 key / 场景 / 工具名 / 类别），不碰密钥，不花钱。
- **取舍**：
  - A（选它的）：**执行期 guard + 影子先行**。代价是工具仍在 schema 里可见，模型「看到就能调」，
    可能被拒后改口；收益是不必先猜对场景就能拿到真实分布，判错只影响一次调用、可回滚。
  - B（没选）：注册期 `when`。连 schema 都看不到更干净，但要按步重算、实现更重，
    且拿不到「模型想调但被拦」的分布，等于用猜的定阈值。
- **生效与重启**：改 preset 行 → 需要重载 preset（新 QQ 会话生效）；改 `config.json` → 60 秒内生效；
  改 `src/*.js` → 走 junction 目录，重载插件或重启 DSH。

## 修法

- 新增 `src/scene-tool-gate.js`（66 行，纯函数零 IO）：`normalizeSceneGateConfig` / `platformOfKey` /
  `decideSceneTool` / `shadowSample`；缺省 `{ enabled: false, shadow: true }`。
- `src/tool-registry.js`：`TOOL_REGISTRY_VERSION` 1→2；新增 `bareToolName` / `mcpServerOf`；
  `categoryOfTool` 先按 MCP server 归类再退回前缀规则。
- 新增 `plugins/coreecho/qq-scene-gate.mjs`（151 行）：读配置、后台刷 `/api/sessions`、
  `ctx.tools.guard` 同步判定、样本落 `~/.dsh/coreecho/scene-gate-shadow.jsonl`、日志按
  `key|tool|档位` 10 分钟节流。
- 新增两个 preset 侧的 re-export 壳 `dsh/agent-presets/qq-chat/qq-scene-gate.mjs`、
  `.../qq-chat-v2/qq-scene-gate.mjs`，两个 `agent.cordis.yml` 各插一行（`qq-tool-restrict` 之后、`compaction` 之前）。
- `plugins/coreecho/package.json` 的 `exports` / `files` 放行 `./qq-scene-gate.mjs`（否则 profile 解析不到）。
- `scripts/build-agent-preset-patches.mjs` 的 `RELATIVE_ROW_REWRITES` 增 `'./qq-scene-gate.mjs' → 'coreecho/qq-scene-gate.mjs'`
  ——不登记的话 patch 生成会直接报「相对/绝对插件名 0.1.7 下会按 profile 目录解析」。
- 测试：新增 `scripts/test-scene-tool-gate.mjs` 并挂进 `scripts/test-audit.mjs`；
  `scripts/test-qq-preset-contract.mjs` 的期望 id 列表补 `qq-scene-gate`；
  `scripts/test-agent-preset-patches.mjs` 的「允许改写的相对名」补 scene-gate。
- 回滚方式：删 preset 里那两行 + 把 `tools.sceneGate` 删掉（或 `enabled:false`）；影子样本文件可留作分析。

## 验证

```powershell
node scripts/test-scene-tool-gate.mjs          # scene-tool-gate: OK
node scripts/test-qq-preset-contract.mjs       # 8 pass / 0 fail
node scripts/test-agent-preset-patches.mjs     # 契约通过（3 个 patch 与源一致）
node scripts/build-agent-preset-patches.mjs    # 三个 patch 已生成/最新
npm run test:audit                             # 281/294，另 13 条跳过，0 失败
```

## 影响面与失败路径

- **缺省的失败是「静默地不生效」**：`tools.sceneGate` 拼错 / 配置读不到 → `normalizeSceneGateConfig` 归零为
  `enabled:false`，即全放行。这是有意的（安全优先于拦截），但也意味着别指望「配了就等于拦住了」。
- **桥接没起来**：`/api/sessions` 拉不到 → 空表 → 放行。想排查就看启动日志有没有 `[scene-gate]` 行（只在真的
  记到样本或被拦时才打，10 分钟节流）。
- **真拦之后的模型行为**：denial 带 `reason` 与 `code: SCENE_TOOL_DENIED`，模型会收到「场景不允许 X 类工具」，
  可能改口或换工具；影子期就是拿这段来看误判率的。
- **没验证的**：影子样本目前还没有真实分布（`enabled` 仍是 false）；`shadow:false` 的拦截路径只有单测覆盖，
  没在真机上拦过；`qq-chat`（非 v2）那条 preset 也没在真机跑过。

## 2026-12-05 17:45 追查：令牌取错 → 静默全放行（已修）

把 `tools.sceneGate` 开成 `{enabled:true, shadow:true}` 之后去验「守卫到底拿不拿得到会话 key」，发现的是一条
**看起来生效、实际什么都没做**的路径：

- **现象**：`~/.dsh/coreecho/scene-gate-shadow.jsonl` 一直不生成；`[scene-gate]` 一行都没有。
- **根因**：`consoleToken()` 只找两处 —— 统一配置里的 `consoleToken`（`~/.dsh/coreecho/config.json` 没这个键）
  和 `~/.dsh/coreecho/console-token`（文件不存在）。桥接真正的令牌在**仓库根** `config.json` 的 `consoleToken`
  （`src/bridge.js:4817-4829`：优先 `config.consoleToken`，没有才自动生成到 `state/console-token`）。
  取不到 → 请求带空令牌 → 控制台 401 → `refreshSessions()` 的 `catch` 静默保留空表 → `sessions.map.get(agentId)`
  拿不到 → `if (!hit?.key) return;` 直接放行。**enabled=true 也没有任何效果**。
- **爆炸半径**：静默失败（3 分），影响面 = 所有 QQ 会话的工具面判定；不碰用户数据、不花钱。
  最坏情况是「以为拦住了、其实全放行」，比配错更危险。
- **修法**：`consoleToken()` 改成五级候选（env `COREECHO_CONSOLE_TOKEN` → 统一配置 → `<repo>/config.json`
  → `<repo>/state/console-token` → `~/.dsh/coreecho/console-token`），用 `REPO_ROOT =
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')` 定位仓库根。
  另外 `<repo>/state/console-token` 实测是 **2026-11-07 的旧令牌**（已失效），只当兜底，排在 config.json 之后。
- **验证**：真机受控探针（`state/agents/_backup_20261205/probe-scene-gate.mjs`）用真实会话 id 走守卫，
  样本按 `group:616202223 / venue=qq-group` 落盘 3 条 → 令牌链路、会话映射、判定、样本写入全通。
  回归测试 `scripts/test-scene-gate-token.mjs`（7 条断言：假桥接 + 令牌对/错两路），已挂进 `test-audit`。
- **生效**：守卫是 preset 级 ESM，改完对**新会话**生效；已开着的 QQ 会话仍在用旧模块，要重启 DSH 或等桥接换会话。
- **仍未验证**：真实 QQ 群里第一条样本（得等她真的在群里调一次工具）。
