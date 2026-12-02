# 桌面宿主入口（desktop/main.mjs）· 2026-12-01

## 1. 这一刀为什么必要

`runtime/`（Layer 1.5）解决的是「核心怎么跑」，但它当时还**没有第二个宿主**：
唯一的调用者是 DSH 插件壳。于是「插件只是临时宿主」这句话，无法用代码证明——
只要插件壳还能自己拼路径、自己定顺序，核心就仍然是插件的一部分。

这一刀加的是**第二个真实宿主**：一个普通 node 进程，零 DSH 依赖。
它只要能起来、能按时钟跑、能把收件箱的事件落进记忆卡，就证明了一件事：
**核心离了插件壳照样活**。这不是重构洁癖，是用户 2026-12-01 定的方向
（「CoreEcho 的设计是桌面全局助手，目前只是临时当插件用」）的最小可验证形态。

## 2. 两条路线的比较（AGENTS 1.2）

| 路线 | 做法 | 好处 | 为什么没选 |
| --- | --- | --- | --- |
| A. 先做托盘/窗口 | 直接上 Electron/托盘，把 UI 当第一个宿主 | 看得见 | 界面最先长进核心，正是这次要拆的东西；UI 一上，宿主与核心的边界就再没人守 |
| **B. 先做无 UI 守护进程（已选）** | `desktop/main.mjs`：数据目录 → 配置 → runtime → 时钟 → 日志 → 优雅退出 | 边界可被测试钉住；托盘/窗口以后只做「另一种 `onResult` 消费者」 | —（选它） |

B 的代价：这一版**看不见**。但界面是后面的加法，边界是前面的减法——减法做晚了就做不动了。

## 3. 新增与修改

- **新增 `desktop/main.mjs`**（约 190 行，零外部依赖，只用 `node:fs/path/os` + `runtime/index.js`）：
  - `defaultDataDir()`：`--data-dir` > `$env:COREECHO_DATA_DIR` > `%APPDATA%\coreecho`（Windows）> `~/.coreecho`。
  - `parseArgs()`：`--once` / `--status` / `--help` / `--data-dir DIR|--data-dir=DIR`；未知参数 → 退 **2**。
  - `readConfig(dataDir, warn)`：读 `<dataDir>/config.json`，形状 `{memoryCard, core}`；缺文件 = 空配置；
    **坏 JSON 记日志后降级继续**（一个逗号不该让助手整天不在线）。
  - `createLogger(file)`：`[ISO] 消息` 追加到 `<dataDir>/state/core-desktop.log`，超 **5MB** 滚成 `.1`（只留一代），同时写 stderr。
  - 三种模式：`--status` 只读打印 `{version, dataDir, memoryDir, card, contract}`；`--once` 跑一轮，失败打 `code：error（hint）` 并退 1；
    常驻模式 `TICK_INTERVAL_MS = 60 * 1000` + `runtime.startTick({onResult})`，SIGINT/SIGTERM **先停表再退**，并用一个空 interval 钉住事件循环。
- **新增 `desktop/README.md`**：跑法、数据目录优先级、目录里每个文件「是什么 / 谁写」、三种退出码的含义、为什么先做无 UI。
- **新增 `scripts/test-core-desktop-host.mjs`（7 项，全绿）**：全部用 `spawnSync` 真跑入口（不 import 内部函数——要验的正是进程边界）。
- **改 `scripts/test-audit.mjs`**：在 `test-core-runtime.mjs` 之后挂上 `test-core-desktop-host.mjs`，带注释。

## 4. 验证（实测）

```
node --check desktop/main.mjs                     → 0
node scripts/test-core-desktop-host.mjs           → core-desktop-host OK（7 项）
```

7 项分别钉住：

1. `--help` 退 0，且帮助里写了数据目录优先级与 `--once`；
2. 未知参数退 2 并指名是哪个参数（与「跑失败退 1」区分）；
3. `--status` 输出可解析 JSON，`memoryDir` **等于** `resolveRuntimePaths(dir).memoryDir`（宿主不许自己拼路径），且**不创建**记忆卡；
4. `--once` 空目录跑通：退 0、`memory/` 建出来、日志落在 `state/core-desktop.log` 且含「一轮完成」与 `mode=once`；
5. 另一个宿主 `runtime.ingest()` 投一条「医保卡放在书房第二个抽屉」，桌面入口 `--once` 后卡里**真有**这句话；
6. `config.json` 写坏 → 仍退 0，stderr 里有 `config.json 解析失败`；
7. 记忆卡位置用目录冒充文件 → `--once` 退 1，stderr 带 `tick.maintain-failed`，日志有 `[fail]`。

常驻模式另外手跑过一次：`Start-Process` 起进程 → 5 秒后仍在运行 → 日志两行（启动 + 已进入常驻）→ 强杀清理。
日志文件本身是 UTF-8（用 node 读回原文确认）；PowerShell `Get-Content` 默认按 GBK 解码会显示乱码，那是终端编码，不是写入问题。

## 5. 边界在哪（这一层没做什么）

- 没有托盘、窗口、通知、开机自启；
- 没有命令总线（Phase 4），所以表面上还不能通过宿主下命令；
- 不做备份轮转、owner 通知、promptCache、shadow 审计行——那些是**插件壳**的宿主服务，桌面宿主以后也要各自实现（或搬进 runtime 的宿主服务层）；
- `--status` 是只读快照，不触发维护。

## 6. PITFALLS（新增）

- **`check()` 里写 `async () => {}` 等于没测**：断言在 promise 里抛，外层 `try/catch` 抓不到，测试会假绿。
  守门脚本要么全同步，要么 `await` 每个 `check`。这次第 5 项一开始就是 `async`，写完立刻改回同步（`createCoreRuntime`/`ingest` 本来就是同步的）。
- **常驻进程别指望 `unref` 的计时器撑住事件循环**：`runtime.startTick` 内部 `unref()`（对的，库不该钉死宿主），
  所以宿主要自己 `setInterval(() => {}, 60000)` 钉住，否则进程一启动就「正常退出」，看起来像成功。

## 7. 下一步（桌面核心的剩余活）

1. **宿主服务层**：把插件壳里的备份轮转 / owner 通知 / shadow 审计行抽成宿主可复用的模块，桌面与插件各接一次；
2. **托盘 + 单实例**（同一数据目录只许一个写者——记忆卡的唯一写者铁律要落到进程级）；
3. **命令总线**（Phase 4）：`dispatch.js`，让表面下发 command 而不是直接改状态；
4. **表面薄化**（Phase 3）：QQ/B站/桌宠改成附属插件，只留 `ingest` 与渲染。

## 8. 回滚

纯新增：删 `desktop/`、删 `scripts/test-core-desktop-host.mjs`、撤掉 `test-audit.mjs` 里那两行注释与一行条目即可，
不触碰任何既有行为（`desktop/` 不在任何运行路径上，`core-boundary` 也不管它）。

## 9. 交接

一句话：**现在有两个宿主了**——DSH 插件壳（生产）与 `desktop/main.mjs`（无 UI 桌面）。
两者都只通过 `runtime/index.js` 碰核心；任何一边想自己拼路径或自己定维护顺序，都应该被 `scripts/test-core-runtime.mjs`
的静态扫描和 `scripts/test-core-desktop-host.mjs` 的进程级实跑挡住。