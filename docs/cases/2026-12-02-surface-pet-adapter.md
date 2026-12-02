# 2026-12-02 桌宠表面适配器（Phase 3 第一个真适配器）

## 1 为什么做这一刀

Phase 3 的「第一块砖」（`surface/` 契约与流水线，`f8c2795`）只证明了**形状对**：事件进、动作出、
四类失败可见。但形状对不对，跟真表面能不能挂上去，是两件事——契约里写的 `execute(action)` 是不是
真能发出一条指令、异步会不会被当成同步、宿主 CLI 认不认这条路，只有拿一个**真通道**跑一遍才知道。

挑桌宠做第一个，因为它是三条表面里成本最低的那个：

| 表面 | 真通道 | 卡点 |
| --- | --- | --- |
| QQ | `src/bridge.js` 里的 OneBot 客户端（1MB 的壳） | 要连 SnowLuma 网关、要白名单、要活账号 |
| B站 | `bili_*` 工具层 | 要登录态、要真发评论（对外行为，代价高） |
| **桌宠** | `src/coopanion-bridge.js` 的 `sendToCoo()` | 纯 Node + WS，零 DSH 依赖，2026-11-20 真机验过（Coo 35–80 秒回） |

所以「第一个真适配器」= 桌宠。它的存在证明的不是「桌宠能发消息」（那早就行），而是
**「core 的决策 → 表面的执行」这条新链路真的通**。

## 2 两条路线

| | A 先做 QQ | B 先做桌宠 |
| --- | --- | --- |
| 依赖 | 要 SnowLuma 在跑、要有白名单账号 | 只要 Coopanion 在这台机器上 |
| 可测 | 测试要假网关或真网关 | 注入假 `send` 就能测全链路，真机另验一次 |
| 风险 | 发错话发到群里，收不回来 | 发错话只到自己的桌宠 |
| 判据 | 「哪种表面最能暴露契约缺陷」 | QQ 的坑（引用、@、群策略）在 bridge 里已经踩过一遍，先做它等于把老坑再踩一次 |

选 B。而且桌宠这条路上**真正缺的不是通道，是「说什么」**——这一点在动手前就看清了（见 §3）。

## 3 「说什么」不归表面

`core-terminal` 的 `out.decision` 是一个词：`趋近` / `回避` / `还没拿定主意`（`core/core-terminal.js:164`
→ `:204`）。它**不含话术**。桌宠表面要发的是「提醒我八点吃药」这种句子，这个句子不可能由表面造出来：
造句子就是判断，判断归核心/模型。

所以适配器的文本来源只有两条，都写死在 `plan()` 里，一眼能看完：

1. `verdict.decision.say`（核心显式给的话；`decision.text` 是老别名）
2. 宿主注入的 `compose(verdict, event)`——生产里接模型，测试里给假函数；它抛错只记日志、退化成 `wait`

两条都没有 → `{type:'wait'}`。**这不是没做完，这是边界**：宁可不动手，也不许表面替核心造句。
今天的真实状态是：桌面 `--surface pet` 跑出来是 `wait`，因为核心还没产 `say`——接模型补这一步是下一刀。

## 4 改了什么

| 文件 | 改动 |
| --- | --- |
| `surface/adapters/constants.js`（新） | `PET_ACTION_TYPES = Object.freeze(['send_text'])`、`SURFACE_ACTION_SUBSETS = { pet }`。**为什么每个表面要有自己的子集**：`surface/contract.js` 的 `SURFACE_ACTION_TYPES` 是全集，拿全集校验具体表面等于宣称它会点赞会发弹幕——假能力比没能力更坏。 |
| `surface/adapters/pet.js`（新） | `createPetAdapter({send, compose, name, timeoutMs, log})` → `{id:'pet', envelope, plan, execute}`。`envelope` 只搬字段（`venue` 恒 `private`）；`plan` 三条规则（出站不回发 / 有 `say` 就发 / 有 `compose` 就用它）；`execute` 四种失败各自带 `code` + `hint`。 |
| `surface/index.js` | `SURFACE_RUNTIME_VERSION` **1 → 2**；`pump()` 从同步改 **async**，`envelope/decide/plan/execute` 四步全部 `await`。 |
| `scripts/test-surface-contract.mjs` | 静态守卫改为**递归**扫 `surface/`（原来只扫顶层，加了 `adapters/` 之后等于没守）；`ALLOWED` 加 `./constants.js`、`../contract.js`；9 处 `rt.pump()` 改 `await`。 |
| `scripts/test-surface-pet.mjs`（新） | 12 项：能力子集、envelope 映射、plan 三分支 + compose 抛错、execute 四种失败、成功路径（带回 Coo 回复）、端到端（异步真被 await）、异步失败不算成功、dryRun、宿主三个用例。 |
| `desktop/main.mjs` | `--surface <id>` 与 `--live`；`--surface pet` 默认 dryRun，`--live` 还要 `COREECHO_PET_SEND=1`；不认识的表面退 2；`mode=` 日志带上 `surface:pet+live`。 |
| `scripts/test-audit.mjs` | 挂上 `test-surface-pet.mjs`。 |

### 为什么 `pump()` 必须异步（这条最容易被人图省事改回去）

`sendToCoo()` 等 Coo 回包要 **35–80 秒**。同步 `pump()` 下 `bound.execute(action)` 返回的是一个
Promise——而 Promise 既不是 `{ok:false}` 也不抛错，于是流水线会把它记成 **acted**。
也就是说：**发送还没发生，账上已经算成功了**。这是最坏的一种假绿（比失败更坏，因为没人会去查）。
改成 async 之后，失败路径（`{sent:false}` / 超时 / 抛错）都能如实落到 `counts.failed`。

版本号 1 → 2 是照 `CORE_TERMINAL_VERSION` 的老规矩：**形状变了就 +1**，否则宿主的形状断言会悄悄失效
（上一次这个教训是 `test-core-service-wiring.mjs` 写死 `terminalVersion === 4`，红了一整轮没人发现）。

## 5 验证

```
node --check surface/index.js && node --check surface/adapters/pet.js && node --check desktop/main.mjs
node scripts/test-surface-contract.mjs      # 9 pass
node scripts/test-surface-pet.mjs           # 12 pass
npm run test:audit                          # 见 §7
```

真机手验（一条 pet 事件塞进脑线，再让宿主流一遍）：
```
node <probe> <dataDir>                      # 脑线里写一条 surface=pet 的入站事件
node desktop/main.mjs --data-dir <dataDir> --surface pet
# → counts.events=1、actions[0].type=wait、actions[0].brainlineId=ev_xxx，exit 0
node desktop/main.mjs --data-dir <dataDir> --surface qq           # → 退 2：「暂只支持 --surface pet」
node desktop/main.mjs --data-dir <dataDir> --surface pet --live    # → 退 2：「还需要 COREECHO_PET_SEND=1」
```

**没验的**：真发一条到 Coo（要 `--live` + `COREECHO_PET_SEND=1` + Coopanion 在跑）。这一条留给人按
需要自己点，理由见 §6 第二条。

## 6 边界（写清楚「没做」）

1. **只有 pet**。`--surface qq/bili` 会明确退 2，不做「假装支持」。QQ/B站 的适配器各有自己的坑
   （引用回复、群策略、对外发言代价），留给后面的刀。
2. **默认不发**。桌宠是主人自己的设备，但「助手擅自往桌宠发话」也是擅自。双闸（`--live` + 环境变量）
   是故意的：想真发的人一定读得到那句提示，误触的人一定发不出去。
3. **不碰核心状态**。表面不写记忆卡、不写 mood、不改立场——`surface/contract.js` 的
   `SURFACE_FORBIDDEN_KEYS` 拿得住，静态守卫也拿得住。
4. **不造句**。见 §3。接模型补 `compose` 是下一步，不是这一刀欠的债。

## 7 audit

```
npm run test:audit
# Audit suite: 234/244 scripts passed（另 10 条跳过）
```

## 8 三个坑

1. **静态守卫的例外要写理由**：`pet.js` 的 hint 里指名 `src/coopanion-bridge.js`（桌宠的通道本身，
   纯 Node 零 DSH 依赖），撞上了禁用字样 `bridge.js`。要禁的是 1MB 的 `src/bridge.js` 插件壳。
   处理方式是**先剥掉这个已登记的例外再扫**，并在测试里写明为什么——否则下一个人会以为守卫漏了。
2. **异步执行器的返回值必须先 await 再判断**：见 §4。旧 `pump()` 里 `result.ok === false` 这个判断
   对 Promise 永远为假，静默把失败算成成功。
3. **`fs.readdirSync` 只扫顶层**：`surface/adapters/` 加进来后，原来的静态守卫就只管到了 `contract.js`
   和 `index.js`。目录结构一变，守卫要么递归要么失效——而「失效」和「通过」的输出长得一模一样。

## 9 回滚

单笔 `git revert`。不想回滚但想关掉：`desktop/main.mjs --surface pet` 不跑就等于没接
（表面只在被显式调用时才动，没有后台定时器）。