# DSH 重启后 QQ 上她突然哑了：profile 的 MCP 脚本路径指向已搬走的 src/mcp-*.js

日期：2026-12-04　｜　影响版本：1.3.0 之后的运行环境（代码侧是**静默**失效，不是逻辑错）

## 一、现象

用户重启 DSH 宿主之后，QQ 上她突然"只会自言自语"：

- 06:07:43 她自己的原话：「桥接重启后，收发消息的工具（qq_send_message / qq_mark_read / qq_close_conversation）都不见了，只剩 B站、…」
- 06:11:08「试了下发消息，没发出去——群消息这条通道报 401 未授权」；06:12:38「还是 401。戳倒是收到了，说明进来的路是通的，出去的那条卡着」；06:17:10「还是 unknown tool，QQ 发不出去」。
- 桥接日志里全部落到 `[reserved2] AI 内部输出（不自动转发）`（当天 28 条），群里/私聊都收不到她的话。
- **最要命的是没有任何错误日志**：`plugins/coreecho` 的 plugin.log 只有「已激活 v1.3.0 … privacy=v4」，扩展 qq / bili 都正常，桥接侧也看不到工具加载失败。

另外日志里那 6 次「回复被安全策略拦截」是**另一个独立行为**，不是本 bug：那几轮她在读 CHANGELOG / RELEASE，回复里带了 Windows 路径，命中 `src/sensitive.js` 的路径规则（`auditAndSend()` → `src/bridge.js:8391-8400`），守卫按设计工作。

## 二、根因

四个 MCP server 的启动脚本路径漂了，而 DSH 拉起失败时**一句话都不说**。

- `~/.dsh/profiles/desktop/cordis.patch.yml` 里四个 MCP 条目的 `args` 仍指向
  `C:\Users\Muxi\coreecho\src\mcp-{snowluma-safe,host-server,web-search-safe,cua}.js`；
- 这四个文件**不存在**——核心提取 P7 已把它们搬进 `plugins/coreecho-plus/lib/`，而且它们从来没进过 git（`git ls-files` 只有 plugins 下四个 + 5 个测试脚本），所以迁移时「连带修位置耦合」那条门禁没覆盖到；
- 决定性证据：修补前 `Get-CimInstance Win32_Process` 里**一个 mcp-* 进程都没有**；`scripts/setup-dsh.mjs:197-200` 早就在写新路径（`plugins/coreecho-plus/lib/mcp-*.js`），只是那次搬完没人重跑它，profile 就停在旧路径上。
- 于是 DSH 的 MCP 客户端拉不起来 → 会话里 `mcp__snowluma__*` 工具集体缺席 → 模型只能报 `unknown tool`；"能收不能发"正是这个形态（收消息走桥接的 WS，发送要模型调发送工具）。

**为什么以前查不出来**：`src/dsh-health.js` 的 `checkProfileMcp()` 只检查「四个 id 在不在 profile 里」，在 → 判健康。条目在、脚本没了这种「指向空气」的故障完全静默。

## 三、修法

1. **环境（立即止血）**：把 profile 四条 `args` 指回 `C:\Users\Muxi\coreecho\plugins\coreecho-plus\lib\mcp-…js`。原文件备份 `cordis.patch.yml.bak-2026-12-03T22-25-39-754Z`。
   - DSH **会热重载 profile**：改完 06:26:14 就自己拉起了四个 MCP 进程（ppid 133488），不需要重启 DSH。
   - 踩坑：第一版替换脚本把反斜杠写成了双份，YAML 单引号里就成了 `C:\\Users\\…`（真值错）；第二版把命中行的 `\\\\` 收缩回 `\\` 才对，`remaining stale refs: 0`。
2. **代码（让这类故障不再静默）**：
   - `src/dsh-health.js`：新增 `yamlScalar()`（单/双引号/裸值三种写法都还原）与 `mcpScriptPaths(text, { ids })`（按 id 定位条目 → 找 `args:` → 取第一项）；`checkProfileMcp()` 返回值新增 `brokenScripts`（`path.isAbsolute` 且 `!fs.existsSync` 才算坏，相对路径不误报）与 `broken[].brokenScripts`；健康判定改成「没有缺失 id **且** 没有坏脚本」。
   - `src/bridge.js` 的 `auditDshHealth()`（:4402-4420）：拆出独立 L2 事件 `dsh-profile-mcp-script-missing`（reason code `DSH_PROFILE_MCP_SCRIPT_MISSING`，推荐动作是「在宿主机终端跑 `node scripts/setup-dsh.mjs <profile>`」）；原来的 `dsh-profile-mcp-missing` 改成只在「真有 id 被摘」时触发，避免把「脚本丢了」报成「缺 MCP 且列表为空」。
   - 设置页那颗「修复 DSH 注册（MCP / bundle）」按钮原来只认 `dsh-profile-mcp-missing` 事件，路径漂移这种形态它不会出现；现在 `plugins/coreecho/client-src/host-cards.js` 与生成物 `lib/client.js` 都同时认两个事件，按钮下的修复动作本来就是跑 `scripts/setup-dsh.mjs`（会写回正确的新路径），所以点一下就能修好。
   - `?rev=` 没换：`src/dsh-health.js` 只被 `src/bridge.js:151` 与 `scripts/audit-bridge-harness.mjs:42` 引用，两边每次重新求值，不存在缓存分裂。

## 四、验证

- `node scripts/test-mcp-servers-stdio.mjs`：snowluma **36 tools**（含 `qq_send_message` / `qq_reply` / `qq_mark_read` / `qq_wait_for_messages`）、snowluma-host 1、web-search-safe 2、cua 12 →「全部 MCP server 接入正常」。
- 真实唤醒验证（`POST /api/console/notify-ai`，key `private:2021116102`）：06:32:32 投递、06:32:54 日志 `工具统一发送 private:2021116102: 成功 4/4 条`。**旧会话不用重建**——DSH 每轮重新读 MCP 工具表，这一点和 11-01 那次「会话工具表创建时定死」的结论不同，已在本案例记档。
- `scripts/test-dsh-health.mjs` 新增 8) 隔离 home 造 4 条目（一条指向不存在的脚本、其余指向真实临时文件）断言：4 条路径都能解出、单引号能还原、`ok === false`、`brokenScripts` 只报那条坏的（存在的不误报）、报出 profile 名、「条目都在」不算缺 MCP；9) 接线断言 bridge 里必须有 `dsh-profile-mcp-script-missing` 与 `brokenScripts`。共 16 项断言全绿。
- `plugins/coreecho/scripts/test-client-contract.mjs` 增一条断言：源码里必须同时认 `dsh-profile-mcp-script-missing`（否则设置页的修复按钮在路径漂移时不会出现）；实测「client contract tests OK」。
- 全量 `npm run test:audit`：**261/274 通过、13 条环境闸跳过、零 FAILED、exit 0**（新断言都加在既有脚本里，分母不变）。

## 五、影响面与教训

- 只改诊断代码，不碰收发链路；关掉 MCP 或没有 profile 的机器行为不变（`brokenScripts` 为空）。
- 教训一：**「profile 里条目在」≠「MCP 起得来」**。路径漂移是静默失败，现象是模型报 `unknown tool`，从模型侧看像"工具被禁用了"。
- 教训二：核心提取的门禁是「搬家必须连带修位置耦合」，但**仓库外的 profile 不在门禁视野里**。以后凡是 relocate 被 profile/安装脚本引用的文件，要顺手跑一遍 `setup-dsh.mjs` 或用 `node scripts/dsh-health` 类的自检确认。
- 教训三：模型说「401 / 未授权」时别直接去查鉴权——`unknown tool` 与 401 在 LLM 嘴里经常混着说，先看**进程表里 MCP 在不在**。
