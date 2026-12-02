# desktop/ — 桌面宿主入口（无 UI）

`main.mjs` 是 CoreEcho 作为**桌面全局助手**的第一个宿主：一个普通 node 进程，不依赖 DSH。
它只做宿主该做的事——拿数据目录、读配置、建 `runtime`、按时钟跑维护、日志、优雅退出。
托盘 / 窗口 / 通知 / 命令总线还没做（见 `docs/CORE-CENTRIC-ARCHITECTURE.md` 的 Phase 4–5）。

## 跑

```powershell
node desktop/main.mjs                          # 常驻，60 秒一轮
node desktop/main.mjs --once                   # 跑一轮就退（退出码 0 成功 / 1 失败）
node desktop/main.mjs --status                 # 只读：打印 JSON 状态，不建卡不写卡
node desktop/main.mjs --data-dir D:\echo-data  # 换数据目录（也可 --data-dir=D:\echo-data）
node desktop/main.mjs --surface pet            # 桌宠表面跑一轮：读脑线 → 决策 → **只打印**动作（dryRun）
node desktop/main.mjs --surface pet --live     # 真发给 Coo（还要 COREECHO_PET_SEND=1，双闸）
node desktop/main.mjs --surface qq             # QQ 表面跑一轮：dryRun（--live 今天会被拒，理由见下）
```

数据目录优先级：`--data-dir` > `$env:COREECHO_DATA_DIR` > `%APPDATA%\coreecho`（Windows）> `~/.coreecho`。
目录布局由 `runtime/paths.js` 决定，宿主不自己拼路径。

## 数据目录里有什么

| 路径 | 是什么 | 谁写 |
| --- | --- | --- |
| `config.json` | 宿主配置，形状 `{"memoryCard": {…}, "core": {…}}`；缺文件 = 全默认 | 人（或安装器） |
| `memory/memory-card.json` | 记忆卡（唯一真相） | `runtime.tick()` |
| `memory/inbox.jsonl` | 收件箱：各表面投递的新事件 | 表面插件 / 宿主的 `runtime.ingest` |
| `memory/prompt-qq.md` / `prompt-bili.md` | 注入块 | `runtime.tick()` |
| `state/core-desktop.log` | 宿主日志（超 5MB 滚成 `.1`，只留一代） | 本宿主 |
| `state/core.lock` | 写者互斥锁（pid / 宿主 / 起始时间）；常驻与 `--once` 先拿它 | 本宿主，见 `runtime/lock.js` |
| `state/` 其余文件 | 遗忘 shadow / 脑线 / 时钟水位 | `runtime` 与后续模块 |

## 三种退出码的含义

- `0`：正常（`--once` 跑完一轮、`--status` 打完、`--help` 打完）
- `1`：跑失败——stderr 第一行就是 `code：error`，例如 `tick.maintain-failed：…` 或 `lock.busy：…`；日志里有 `[fail]` 行
- `2`：参数用错（例如 `--nope`）

**写者互斥**：常驻与 `--once` 会先拿 `state/core.lock`，同一数据目录只许一个写者（`lock.busy` 就退 1，并告诉你持有者 pid）。
`--status` 不拿锁，只如实报告 `locked: true/false`。持有者进程已死时锁会被自动接管，不需要手工删文件。

坏 `config.json` **不**会让进程退非 0：解析失败会写进 stderr 与日志，然后按空配置继续跑——
一个逗号不该让助手整天不在线。

## 表面模式 `--surface pet`（Phase 3）

宿主也能当**表面**跑：读脑线里 `surface=pet` 的事件 → 交核心决策 → 按适配器的计划执行。
默认 **dryRun**（只打印动作，不发），要真发得同时满足 `--live` 与 `COREECHO_PET_SEND=1` 两个闸——
桌宠是主人自己的设备，双闸是为了「想发的人一定读得到提示，误触的人一定发不出去」。

输出的 JSON：`{surface, dryRun, ok, code, counts:{rounds,events,acted,skipped,failed}, actions:[{type,text,brainlineId,result}]}`。

**边界（重要）**：核心的 `decision` 只有一个词（趋近/回避/还没拿定主意），不含话术；表面不许替核心造句，
所以文本只来自 `decision.say` 或表面注入的 `compose`。今天桌面这条路跑出来是 `wait`——
接模型补「说什么」是下一步（见 [case](../docs/cases/2026-12-02-surface-pet-adapter.md)）。

`--surface` 与 `--status` 一样**不拿写锁**：这一轮不写记忆卡（只可能对外说一句话）。

## 表面模式 `--surface qq`（Phase 3）

同一条流水线，表面换成 QQ：读脑线里 `surface=qq` 的事件 → 交核心决策 → 按 `qq` 适配器执行。
每个表面有自己的闸（`pet` → `COREECHO_PET_SEND`，`qq` → `COREECHO_QQ_SEND`）——QQ 一开就是
对着真实的群/好友说话，不该跟桌宠共用一把钥匙。

**`--surface qq --live` 今天会被拒（退 2）**，这不是漏做：`src/bridge.js` 是**直接运行的脚本**
（18835 行、没有任何顶层 `export`，`sendToQQ` 是闭包），宿主注不进真通道。所以 QQ 今天只有
dryRun 一种跑法——先把「它会发什么」看清楚。适配器那侧的注入缝（`send(key, text)`）已经写好
并测好了，缺的只是把 `sendToQQ` 暴露出来。

QQ 适配器比桌宠多三条规矩（都在 `surface/adapters/qq.js` 的文件头写了理由）：
目标只能来自事件的 `ref.conversationKey`（拿不到就 wait）、`out`/`seed` 事件一律不回、
群聊不许被当成私聊。守门测试：`node scripts/test-surface-qq.mjs`（17 项，含 4 项真起宿主进程）。

## 为什么是「无 UI」

先把「核心能独立活」这件事钉死，再往上贴界面。顺序反了，界面会长进核心（这正是这次改造要拆掉的东西）。
守门测试：`node scripts/test-core-desktop-host.mjs`（7 项，全部用子进程真跑入口，不 import 内部函数）。