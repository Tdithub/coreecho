# Coopanion 指令桥（coopanion_send）：决策喂两个壳

## 现象

用户在 QQ 上让小回音「让 coopanion 做一个定时任务 / 提醒」。core（coreecho）需要把这条指令转达给 Coopanion（echo 桌宠），由 Coopanion 到点执行桌面提醒。此前 coreecho 与 Coopanion 之间没有任何运行时连接（Coopanion 是独立 Electron 应用，自己跑 LLM）。

## 环境

- coreecho 主树 `C:\Users\Muxi\coreecho`（commit 起于 529ce76）
- Coopanion `D:\软件\Coopanion`，version 0.2.22，Cortico 框架
- Coopanion console 世界端口 `17788`（`worlds.console.web.port`）
- Coopanion 桌宠端口 `7797`（`desktop-pet.port`）

## 根因 / 事实

1. **Coopanion 的 alarm（定时任务）没有对外 API**。`core/alarms.ts` 的 `Alarms` 类只在构造时读一次 `alarms.json`，之后内存维护、靠 World 每 tick 调 `takeDue()` 检查；直接写文件它感知不到（除非重启）。`alarm_set` 是 Coo 在对话里调的工具，不是外部接口。
2. **但 console 世界暴露了一个无鉴权的 WebSocket 聊天接口**：`ws://127.0.0.1:17788/ws/providers/world%3Aconsole/panels/chat`。发 `{type:'hello',name}` + `{type:'msg',text}`，消息会以 `console.message`（internal 投递 + flush）进 Coo 的处理队列，Coo 被唤醒后自己调 `alarm_set`。
3. 那个六位 PIN（`worlds.console.pin=888888`）不是连接鉴权，而是服务端**自动加进消息正文**的标记 `[console|PIN:888888]`，让模型识别「这是真控制台操作员」——所以 core 转发无需处理鉴权，Coo 天然信任。

## 完整逻辑

- 用 Node 内置 WebSocket（node >= 22 的 `globalThis.WebSocket`，无需 `ws` 依赖）连 console 世界。
- 协议：客户端先 `{type:'hello', name:'core'}`（报名字，必须先于 msg），再 `{type:'msg', text: 指令}`。
- 收 Coo 回复 = 第一个 `from !== name && !history` 的 `msg` 帧（`hello` 会触发历史回放帧，带 `history:true`，要跳过；自己的回显 `from === name` 也要跳过）。
- Coo 响应约 35-80 秒（跑 LLM + 调工具），故超时给足 90 秒、工具层 45 秒折中。

## 修法

1. `src/coopanion-bridge.js`：`sendToCoo(text, {url, name, timeoutMs, onFrame})` → `{sent, reply, timedOut, error}`。用 `globalThis.WebSocket`，open 后发 hello+msg，收 `from !== name && !history` 的 msg 帧返回 reply，超时返回 `timedOut:true`，error 返回 `sent:false`。
2. `plugins/coreecho/lib/coopanion.js`：`registerCoopanion(ctx, {enabled, log, send})`，注册 Host 工具 `coopanion_send`（参数 `message` 必填）；execute 调 `send` 转发；空 message 抛 `COOPANION_NO_MESSAGE`、`sent !== true` 抛 `COOPANION_SEND_FAILED`、超时（`sent:true, timedOut:true`）不抛错正常返回。
3. `plugins/coreecho/qq-tool-restrict.mjs`：`SAFE_EXACT` 加 `'coopanion_send'`（让 QQ 会话脑能调这个工具；它只往本机 console WS 发一条聊天消息，能力边界等价「转达一句话」）。
4. `plugins/coreecho/lib/index.js`：import `registerCoopanion` + apply 里按 `config.coopanion.enabled` 注册（默认关）。
5. `scripts/test-coopanion.mjs`：32 断言（工具开关/注册字段/execute 转发/空 message/发送失败/超时 + sendToCoo 协议用 FakeWebSocket mock 测 open 发帧/收回复过滤 history/超时/error）。

## 验证

- `node scripts/test-coopanion.mjs` 47/47 passed（A 工具 32 断言 + B sendToCoo 协议 + C 回执追踪）。
- 真机端到端（2026-11-20）：`node -e` 连 console WS 发「帮我设一个提醒：明天早上 8 点提醒我起床」→ Coopanion 收到 `[console|PIN:888888] [09:29] core: ...` → Coo 调 `alarm_set {"at":"2026-11-21 08:00"}` → `function_call_output` 返回 `已设 a3:11-21 08:00` → `alarms.json` 落盘 `{"id":"a3","at":1795219200000,"note":"控制台那边让设的起床提醒…"}`（at=2026-11-21 08:00）。完整执行链打通。

## 追加：都转发 + 执行回执（goal-6c13fba1）

用户拍板：**都转发**（提醒类请求都要转达给桌宠，不限定触发词枚举的口吻）+ **回执要加**（「就像手碰钉子知道痛，这是边界」——发出去的事必须知道成或败，不靠猜）。

1. **转发结果确定回流**：`coopanion_send` 返回 `{sent, reply, timedOut}`，preset 规则要求 core「以工具返回为准、别靠猜」如实转述——sent 且 reply 带「已设」→「桌宠也记下了」；失败/超时 →「桌宠没接上，我帮你记着」。
2. **到点执行回执**（Coo 被 alarm 唤醒后回复走桌宠气泡、不保证走 console_send，故回执信号 = 轮询 alarms.json——`takeDue()` 触发时一定从 alarms.json 移除/更新并 save）：
   - `src/coopanion-alarms.js`（纯函数零依赖）：`readAlarms` / `diffNewAlarmIds`（before/after diff 出新 alarm id，不解析 Coo 文案——模型自由发挥不可靠）/ `loadPending` / `savePending` / `splitFired`（daily 触发后 id 不变不判触发，MVP 只追踪一次性）。
   - `registerCoopanion` 增强：execute 转发前后各 `readAlarms` 一次，diff 出新 id 记进 `state/coopanion-pending.json`（`{alarmId,at,note,setAt}`），返回多带 `trackedAlarms`；`ctx.effect` 里 `setInterval`（默认 30s，`coopanion.pollIntervalMs` 可调）轮询，pending id 从 alarms.json 消失 = 已触发 → `onReceipt(alarm)`（默认写 memory-inbox「【回执】Coopanion 到点提醒了：note」）+ 移出 pending。
3. **「都转发」规则位置（设计理念对齐）**：触发规则不写在【QQ 场景规则】里，而是独立段【CORE 协作：桌宠（表面无关，任何渠道都适用）】——「你是 core（中枢）：无论消息从哪个表面进来（QQ、控制台、以后的任何壳），提醒/定时类请求都转达给桌宠」。core 的能力属于脑，不属于某个表面。

## 验证（回执追加后）

- `node scripts/test-coopanion.mjs` 47/47 passed：testAlarms（readAlarms 容错 / diff / pending roundtrip / splitFired）+ testAlarmsTracking（execute 前后 diff 记 pending 落盘 → 模拟 a2 从 alarms.json 消失 → onReceipt 收到 → pending 清空）。
- 全量 test:audit 155/179，7 个失败经 stash 对照确认为存量（基线同样 155/179），与本次改动无关。

## 遗留

1. 到点回执只写进 core 的 memory-inbox（MVP）；不主动推送 QQ 通知。
2. daily（每天重复）提醒触发后 id 不变，不判触发（MVP 只追踪一次性）。
3. `coopanion.enabled=true` 是运行目录改动（非 git），重启 DSH 后 `coopanion_send` 工具才挂上。
