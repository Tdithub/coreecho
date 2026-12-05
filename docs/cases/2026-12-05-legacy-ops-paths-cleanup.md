# 同族旧路径总清理：日记保底连续 401、denied-watch 空转、status 起不来

- 日期：2026-12-05
- 触发：上一轮修完 `attend-shadow-report.mjs` 的路径漂移后，用户说「清，b看看怎么调整」——把同族脚本一起收干净，再看分歧 B 怎么调。
- 状态：已修（未发布）

## 现象

三处都在同一件事上出错——**2026-11-20 `surfcore` → `coreecho` 搬家后，脚本里的路径没跟着改**：

| 脚本 | 表面症状 | 真实后果 |
| --- | --- | --- |
| `~/.dsh/surfcore/scripts/diary/nudge.mjs` | 每天照常运行、退出码 0 | `diary-nudge.log` 里连续 `叫醒结果 ok=false status=401 {"error":"未授权：请提供控制台访问令牌"}`（11-29、11-30、12-02、12-03）→ **日记保底早就失效** |
| `~/.dsh/surfcore/scripts/ops/denied-watch.mjs` | `ENOENT config.json` 之后静默 exit | 被挡的工具事件从不通知 |
| `~/.dsh/surfcore/scripts/ops/status.mjs` | 第 6 行 ENOENT 直接抛 | 手册里写的 `node ops/status.mjs` 一直起不来 |
| `~/.dsh/surfcore/scripts/ops/obs.mjs` | 能跑 | 与仓库 `src/ops-log.js` 功能重复，已无任何引用 |

一个反直觉的点：`C:\Users\Muxi\.dsh\coreecho` 是 **JUNCTION → `C:\Users\Muxi\.dsh\surfcore`**，所以「指向 `.dsh\surfcore`」的脚本看起来「目录还在」，实际读到的是运行时目录，而不是仓库里的 `config.json`。

## 根因

1. **令牌与配置的唯一真相在仓库根**：桥接 `src/bridge.js` 优先读 `<repo>/config.json` 的 `consoleToken`（:4817-4829），而三个脚本各自写死 `C:/Users/Muxi/surfcore/config.json`（不存在）或 `<runtime>/config.json`（没有 `consoleToken` 这个键）→ 令牌空 → 401。
2. **失败不可见**：`wake()` 只把 `ok=false` 写进日志，脚本照样 exit 0；`denied-watch` 拿不到配置时 `process.exit(1)` 但没人看得到；`status` 干脆抛栈。
3. **一份代码两个副本**：`.dsh` 下的旧副本没人删，也没人管，仓库里同时存在更新的实现（`src/ops-log.js`）。

## 完整逻辑

### 1. 链路

- `scripts/diary/nudge.mjs`（每日任务 `\SurfCore DiaryNudge` → `nudge-hidden.vbs` → `node`）→ 读 `characters/current.json` 找角色目录 → 读 `bili/whale-diary.md` 判断「今天有没有 `## YYYY-MM-DD`」→ 没有就 `POST {BRIDGE}/api/console/notify-ai`，头 `x-console-token`。
- `scripts/ops/denied-watch.mjs`（任务 `\SurfCore DeniedWatch`）→ 读 `state/events.jsonl` 找被挡工具事件 → 去重表 `state/denied-notified.json` → 通知并写 `logs/denied-watch.log`。
- `scripts/ops/status.mjs`（人手跑）→ `/api/status`、`/api/dsh/model`、`/api/diag?n=200`、`/api/mood`。
- 三者共用新模块 `scripts/ops/runtime-paths.mjs`：仓库根 / 运行时根 / 配置 / 令牌 / 端口。
- 读者：三个任务计划项、`docs/guides` 里的运维手册、以及「日记保底」这条产品承诺本身。

### 2. 机制（为什么是「静默」而不是「报错」）

令牌取不到时，`fetch` 带着空头打到桥接 → 401 → 脚本把 `status=401` 当普通结果记一行 → exit 0。任务计划只看退出码，于是**连续 5 天「跑成功了」但一次也没叫醒过**。这类错误的爆炸半径是静默级（3）：用户以为功能在，实际没在。

### 3. 取舍

- 方案 A（选了）：把脚本**搬进仓库**，`.dsh` 下留 3 行转发壳，vbs 优先跑仓库副本、缺失回落转发壳。收益：代码只有一份、跟着 git 走、两台机器一致；成本：多一层 import；回滚：把 `_quarantine/legacy-ops-20261205/*.bak` 拷回去即可。
- 方案 B（没选）：只改 `.dsh` 里的路径。治不了「两个副本」这个根，下次还会漂。
- 方案 C（没选）：让桥接把令牌写进 `<runtime>/console-token` 供脚本读。多一份需要同步的秘密，且 401 依然只能靠日志发现。

### 4. 生效与重启

无需重启任何进程：三个脚本都是**按需启动**（任务计划 / 手跑）。`.dsh` 侧的转发壳在下次任务触发时生效。

### 5. 验证

```
node scripts/ops/status.mjs                       # 打印 live 状态（模式/模型/唤醒计数），exit 0
node scripts/ops/denied-watch.mjs --dry           # 「没有被挡的工具，静默（事件 已读）」，exit 0
node scripts/diary/nudge.mjs --dry                # 打印会叫醒谁、说什么，exit 0
node "C:\Users\Muxi\.dsh\surfcore\scripts\diary\nudge.mjs" --dry   # 转发壳同样 exit 0
node scripts/test-ops-runtime-paths.mjs           # 6/6（env 覆盖、令牌优先级、缺配置时的回落）
```

实测：`consoleToken()` → 32 字符（`dea633…`）、`repo`=`C:\Users\Muxi\coreecho`、`runtime`=`C:\Users\Muxi\.dsh\coreecho`、`cfg`=`<repo>\config.json`。

### 6. 失败路径（1.7）

- 缺配置/缺令牌：`[fail] …` + `[hint] 在 <cfg> 里配 consoleToken，或设 COREECHO_CONSOLE_TOKEN` + `exit 2`。
- 叫不醒：`[fail] 今天没叫醒她（status=…）` + 按 401 / ECONNREFUSED 给不同提示 + `exit 1`。
- `status` 桥接没响应：提示用 `<repo>` 当 WorkingDirectory 起 `src/bridge.js`，`exitCode=1`。

### 7. 回滚与残余

- 回滚：`Copy-Item _quarantine\legacy-ops-20261205\*.bak` 回原位；`obs.mjs.retired` 改名回来。
- 残余 1：`~/.dsh/surfcore(`=`coreecho`)\scripts\ops\attend-stats.ps1` 等 **15 个任务计划项**仍指向 `.dsh` 下的脚本（`AttendStats` 已在上一轮改调仓库副本，其余未逐个审）。
- 残余 2：`~/.dsh/surfcore/logs/` 与 `~/.dsh/coreecho/logs/` 是同一份文件（junction），历史日志连续，别按目录名判断。
- 残余 3：`~/surfcore` 这个旧仓库目录仍存在（2026-11-20 遗留），任何写死它的脚本都会「看起来能跑」。

## 影响面

- 进程数 × 读者数：0 个常驻进程（全是按需脚本）；3 个任务计划项 + 3 个手册读者。
- 不碰用户数据、不碰密钥（令牌只在内存里传给 `fetch`，不写日志）。
- 失败可见性：从「日志里一行 401」升级为「退出码非 0 + `[fail]`/`[hint]`」。

## 顺带：分歧 B 的答案（详见 `docs/cases/2026-12-05-attend-gate-parity-thresholds.md`）

本轮把 `scripts/attend-replay.mjs` 建起来了：1442 条影子样本离线重放，发现**线上 `config.json` 的 `actAt` 还是 0.55 / `dropBelow` 0.25**，而代码默认早就改成 0.40 / 0.10（额度常数那次 parity 修正只改了代码默认，配置覆盖把它盖回去了）。
