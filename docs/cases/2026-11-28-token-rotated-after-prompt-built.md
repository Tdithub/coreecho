# 会话令牌「过期」三次全 403：提示词先拼好，令牌后轮换

## 现象

2026-11-28 凌晨，她的 QQ 私聊（`private:2021116102`）里出现一条不对外的内部输出：

> 我被令牌挡住了，试了三次，读取、获取提示词、发送的请求全都被拒，桥接那边说会话令牌过期了。

同一条会话的 `state/bridge.log` 时间线：

```
23:31:38  [rollover] private:2021116102 … 下一轮投递开始前换会话（本轮不轮换，避免 token 失效）
23:31:59  [收尾] 冷却中，跳过回复检查
23:32:05  会话权限已变化，停用旧映射 private:2021116102 -> session-0dc6b756-ef14-427c-8378-5cf0bb2ce326
23:32:05  [rollover] private:2021116102 … 换新会话（带交接）
23:32:05  [reserved2] private:2021116102 未设置唤醒条件，发送提醒 (1/2)
23:32:59  [reserved2] AI 内部输出（不自动转发）(private:2021116102): 我被令牌挡住了，试了三次…
```

用户看到的版本是「她突然说令牌过期，什么都干不了」，而不是任何桥接报错。

影响面：**只要待决滚动（`rolloverPending`）正好在「收尾提醒」或「早安问候」投递时被执行，那一轮的提示词就是废的**——模型拿到的令牌在提示词生成后微秒级就被轮换掉，所有 `qq_*` 工具调用 403。用户侧表现为她「突然哑火」或只回一句「我被令牌挡住了」，那轮对话内容直接丢失。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 | Windows（DSH 宿主，QQ 走 SnowLuma OneBot 网关） |
| CoreEcho 版本 | 1.0.0（main 4723a5d，含 P1–P5 与三套子系统移除） |
| 安装方式 | junction `C:\Users\Muxi\.dsh\plugins\coreecho` → `C:\Users\Muxi\coreecho\plugins\coreecho` |
| 运行进程 | **改动前的旧进程**（`bridge.log` 里仍有已删除模块的 `[token-budget] 黑话学习暂停` 日志） |
| 分支 | fix/token-roll-before-prompt @ 4723a5d |

## 根因

`retireSession()` 在 `src/bridge.js:4101` 把会话令牌整个换掉：

```js
st.agentToken = crypto.randomBytes(24).toString('hex');
```

这是设计如此（会话权限一变，旧上下文里的令牌就不该再用）。问题在于**调用顺序**：

1. `src/bridge.js:18097` 的收尾提醒：

   ```js
   deliverPrompt(key, buildWakeReminderPromptV2(key)).then(...)
   ```

   `buildWakeReminderPromptV2`（`src/bridge.js:16018`）里：

   ```js
   const tokenLine = `【会话令牌】${st.agentToken}（调用二代状态工具时请在参数中带上此令牌）\n\n`;
   ```

   此刻取到的是**旧令牌 T1**，并且已经拼进字符串了。

2. 然后 `deliverPrompt` 进去第一件事（`src/bridge.js:13734`）：

   ```js
   // 所有投递路径（唤醒 / 目的 / 历史 / 分享）统一判断是否该换会话：
   // 换会话必须在建会话之前，否则这一轮还会落在旧会话上。
   maybeRollSessionV2(key);
   ```

   因为 `st.rolloverPending === true`（23:31:38 记下的），`maybeRollSessionV2` 跳过「先记 pending」的分支直接执行滚动 → `retireSession()` → 令牌变成 **T2**。

3. 结果：这条提示词里写着 T1，模型拿着 T1 调 `qq_get_context_snapshot` / `qq_get_prompt` / `qq_send_message` → 全部 403 `agent token 无效`。

**同一形状的第二处**：早安问候（`src/bridge.js:13659-13668`）先取 `greetingToken = getSocialV2State(key)?.agentToken`，再 `buildMorningGreetingPrompt({ token: greetingToken })`，最后才 `await deliverPrompt(key, promptText)` —— 同一个死法，只是触发概率低（要求待决滚动恰好撞上早安投递）。

**唤醒路径是对的**：`wakeToken` 在 `maybeRollSessionV2` 之后才取（`src/bridge.js:13752-13753`，注释写明「Build only after session creation: retries may rotate the token」），而且 `promptText` 在 `deliverPrompt` 内部第 13766 行才真正重建。

## 完整逻辑

会话滚动的既定设计（`src/bridge.js:16058-16061` 的原注释）：

> P0（2026-11-06 真机）：不能在「这一轮正要投递」时 retireSession。retireSession 会轮换 agentToken，而这一轮模型已拿到的提示词/工具参数里可能还是旧 token；结果是滚动恰好发生在会话最贵的一轮，回复直接 403 丢失。先记 pending，让当前轮照常跑完；下一次投递开始前再换（**提示词此时才构建，token 一定是最新的**）。

括号里那句「提示词此时才构建」是**假设**，唤醒路径满足它，收尾提醒和早安路径不满足——那两条在 `deliverPrompt` 之前就把令牌烤进字符串了。

爆炸半径：

- 只影响「在 `deliverPrompt` 之前拼好、且含 `agentToken` 的提示词」，目前全仓只有这两处。
- 不影响唤醒/目的/历史/分享路径（都在 `deliverPrompt` 内部或之后构建）。
- 不改变滚动时机：滚动该发生还是会发生，只是**提前到拼提示词之前**。

### 取舍：为什么不做「改了滚动时机」之外的事

考虑过三个方向，最后选最小的：

1. **把 `deliverPrompt` 改成接受 prompt 构建函数**（`() => string`，内部在滚动后再调用）。最干净，但要动所有调用点的签名和类型判断，风险面大于一行的收益。
2. **在拼提示词前直接调 `maybeRollSessionV2(key)`**。会引入副作用：该函数在「这轮不需要滚动」时会走 `st.sessionTurns += 1`（`src/bridge.js:16053-16055`），提前调一次等于同一轮唤醒数两遍，**滚动节奏会提前一半**。
3. **`rollPendingSessionV2(key)`：只在 `st.rolloverPending === true` 时才调 `maybeRollSessionV2`**。此时函数必然走「执行滚动」分支，不碰 `sessionTurns`；未待决时直接返回，零副作用。—— 选这个。

## 修法

新增一个只做「已待决滚动」的窄入口（`src/bridge.js:16026-16041`）：

```js
function rollPendingSessionV2(key) {
  const st = getSocialV2State(key);
  if (st && st.rolloverPending === true) maybeRollSessionV2(key);
}
```

两处调用点都在**拼提示词之前**：

| 文件:行 | 位置 | 改动 |
| --- | --- | --- |
| `src/bridge.js:13658-13660` | 早安问候，取 `greetingToken` 之前 | 加 `rollPendingSessionV2(key);` + 一行注释 |
| `src/bridge.js:18115-18117` | 收尾提醒，`buildWakeReminderPromptV2` 之前 | 加 `rollPendingSessionV2(key);` + 一行注释 |

滚动发生在前面之后，`deliverPrompt` 内部第 13734 行那次 `maybeRollSessionV2` 变成无害的空操作（`rolloverPending` 已是 false，新会话 `contextTokens ≈ 0` → `shouldRollSession` 判 false）。

生效方式：**必须重启桥接进程**。QQ 侧当时跑的仍是改动前的旧进程（日志里还有已删除模块的输出），修完不重启等于没修。

## 验证

- `node --check src/bridge.js` → OK。
- 相关路径测试（全绿）：`scripts/test-issue-regressions.mjs` 全部通过、`scripts/test-persona-wake-injection.mjs` 通过、`scripts/test-token-economy.mjs` **38/38 passed**。
- `scripts/test-session-rollover.mjs` 红 —— **改动前就红**（已用 `git stash` 对照确认）：断言 `bridge.includes("from './session-rollover.js'")` 被缓存失效后缀 `?rev=20261203-v12-memory` 打断，属 21 个长期基线失败之一，与本次无关。
- `npm run test:audit` → 与 main 基线（21 个 FAILED）**逐名一致、新增 0**。
- **没验证到的部分**：真机复现（需要「待决滚动 + 收尾提醒/早安」同时命中的时序），属重启后的运行期观察；以及重启后首轮真实会话的令牌是否正常（见发布交接块）。

## 遗留

- 结构上仍允许「调用方先拼含令牌的提示词、再交给 `deliverPrompt`」这种写法。更稳的做法是把滚动收进 `deliverPrompt` 的构建阶段（方案 1），留待下次碰这条路径时一并做。
- 21 个长期字符串耦合/环境基线失败与本次无关。

## 发布交接块

- 分支：`fix/token-roll-before-prompt` @ `4723a5d`（本 case 提交在其后）。
- 产物的 client 侧未改动，`lib/client.js` 无需重建。
- audit 基线：与 main 逐名一致、新增 0；提交后需在干净树上 `node scripts/release-manifest.mjs` 重生成 `release/install-manifest.json`。
- 未碰版本号（仍 1.0.0）。
- **运行期必做**：重启桥接进程后，本轮 P1–P5 与三套子系统移除才首次真机生效；重启后建议观察首轮私聊的 `[rollover]` 与工具调用是否还有 403。