# 后台时不时闪一个控制台窗：缺 windowsHide 的子进程（2026-12-03）

## 一、现象

用户报：「后台时不时跳一个代码框是怎么回事」——桌面上会毫无预告地闪出一个黑底/蓝底的控制台窗口，
一两秒后自己消失。没有常驻窗口（当时枚举可见窗口只有 DSH 主窗、Edge、微信、资源管理器），
所以是「子进程被创建 → 拿到自己的控制台 → 结束」的瞬时闪窗。

## 二、根因：没有控制台的父进程，spawn 控制台程序就会开新窗

在 Windows 上，一个**控制台程序**被创建时，如果父进程已经有一个控制台，它默认「继承」那个控制台，
不产生新窗口；如果父进程**没有**控制台（GUI 进程），Windows 就会给它新建一个控制台窗口——
除非创建时带上 `CREATE_NO_WINDOW`，也就是 Node 的 `windowsHide: true`。

CoreEcho 的运行时宿主是 `DeepSeek Harness.exe`（Electron 风格的 GUI 进程，**没有控制台**），
桥接 `src/bridge.js` 也是由它 `spawn` 出去的。于是宿主/桥接里每一处忘记写 `windowsHide`
的 `spawn`/`execFile`/`execFileSync`/`spawnSync`，都会在用户桌面上闪一下窗口。

仓库里一共有 25 处这类调用没写 `windowsHide`，按触发频率分三类：

| 类别 | 位置 | 何时会闪 |
| --- | --- | --- |
| 桌面通知 | `plugins/coreecho-plus/tools/commands/notify.mjs:91`（`powershell.exe -File dw-toast.ps1`）、`:197`（自定义命令） | 配置 `bili.config.json` 的 `notify.type = "desktop"` 时，每发一条桌面通知闪一个 PowerShell 窗 |
| 媒体处理 | `src/bridge.js:7746/7761/7798/7818/7833/7838/7862`（ffmpeg 取帧、拼九宫格、探时长）、`tools/commands/bili-watch.mjs` 4 处、`tools/commands/debrief.mjs:261`、`tools/lib/ffmpeg.mjs:76` | 收到 QQ 图片/视频/表情、B站 看片抽帧时 |
| 零碎工具 | `src/bridge.js:1787/1790`（netstat 端口探测）、`src/voice-packs.js:277/312`（tar 解包）、`plugins/coreecho/lib/embedding-packs.js:257`（unzip）、`plugins/coreecho-plus/lib/cua/helper.js:258`（Set-Clipboard）、`:270`（`cmd /c start`）、`tools/bili.mjs:78`（`spawnSync` 子命令，`stdio: 'inherit'`） | 启动探测、装语音包、装 embedding 包、CUA 打开应用、B站 CLI |

## 三、修法

只加参数，不改逻辑：给上面每一处补 `windowsHide: true`。

两个注意点：

1. `windowsHide` 只隐藏**控制台窗口**，不影响子进程本身的行为——
   桌面 toast 照样弹（WinRT 通知），`cmd /c start` 照样把目标应用拉起来，
   ffmpeg 照样把帧写进文件。所以这是纯「看得见的噪音」修复。
2. `stdio: 'inherit'` 的那几处（`bili.mjs:78`、`bili-watch.mjs` 抽帧）也照加：
   inherit 只是让子进程共用父进程的句柄，并不阻止 Windows 给「没有控制台的父进程」新建窗口。

顺带把诊断口径写进团队习惯：**诊断脚本里跑 `powershell`/`cmd` 也必须带 `windowsHide: true`**，
否则排查 bug 的过程本身就在用户桌面上闪窗（这次排查期间就发生过，已向用户说明）。

## 四、验证

- `node --check` 逐个过 9 个改动文件，全部通过。
- 全量 `npm run test:audit`：**243/256 通过、13 条环境闸跳过、零 FAILED、exit 0**。
- 反证：本机探针在 `tools.pwsh`（DSH 自带、内部带 windowsHide）执行 3 秒命令期间枚举可见窗口，
  全程没有出现任何 console 类窗口 → 说明「有这个参数就不会闪」，问题确实在缺参数的那批调用上。

## 五、影响面

- 纯参数补充，无行为变化；出问题回滚只需去掉这些 `windowsHide: true`（不影响功能，只是会重新闪窗）。
- 覆盖 `src/`（2 文件）、`plugins/coreecho/`（1 文件）、`plugins/coreecho-plus/`（6 文件）。

## 六、追加：第二类来源——任务计划里的 powershell（`-WindowStyle Hidden` 挡不住）

补完 25 处 `windowsHide` 并重启桥接后，用户仍报「刚刚又突然闪了」。换成窗口级探针
（`state/win-flash-watch2.ps1`：每 100ms `EnumWindows` 枚举全部可见顶层窗口，记录
APPEAR/GONE、class、pid、存活毫秒，并过滤 `DummyDWMListenerWindow` / `Shell_TrayWnd` /
`WorkerW` 等系统噪音类）后抓到了确凿证据：

| 时刻 | 存活 | pid | class |
| --- | --- | --- | --- |
| 08:40:01 | 359ms | — | ConsoleWindowClass |
| 08:45:01.766 | 618ms | 142396 | ConsoleWindowClass |
| 08:50:01.776 | 259ms | 143212 | ConsoleWindowClass |

- **周期**：每 5 分钟一次，固定在整 5 分钟的 `:01–:02`。
- **父进程**：pid 142396 的 ppid = **1668 svchost.exe（任务计划服务）**。
- **命令行**：`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\Users\Muxi\.hindsight\watchdog.ps1"`。

根因和上一节同源但更狠：**`-WindowStyle Hidden` 是进程起来之后才隐藏窗口的**，
控制台窗口在这之前已经创建并显示过一帧——所以「带 Hidden」并不等于「不建窗口」。

修法：让 **wscript.exe**（本身没有控制台）用 `WScript.Shell.Run(cmd, 0, True)`
（第二个参数 0 = SW_HIDE）去调 powershell，控制台从头到尾不存在。两个任务的动作改成
`C:\Windows\System32\wscript.exe "<vbs>"`：

| 任务 | 启动器 | 目标脚本 |
| --- | --- | --- |
| `Hindsight Daemon Watchdog`（每 5 分钟） | `%USERPROFILE%\.hindsight\watchdog-hidden.vbs` | `.hindsight\watchdog.ps1` |
| `SurfCore Daily Backup`（每天 0 点） | `%USERPROFILE%\.dsh\surfcore\scripts\backup\daily-backup-hidden.vbs` | `daily-backup.ps1` |

启动器的可复现副本与重新应用步骤收在 [`scripts/windows/`](../../scripts/windows/README.md)；
`Hindsight Daemon Watchdog` 的原始任务 XML 备份在 `state/hindsight-watchdog-task-backup.xml`。

验证：

- 手动 `Start-ScheduledTask` 与 08:55:02 的定时运行，探针日志里**均无** `ConsoleWindowClass` 记录。
- `Get-ScheduledTaskInfo`：`LastRunTime 08:55:55`、`LastTaskResult 0`、`NextRunTime 09:00:00`
  → 任务本身照常成功，只是不再建窗口。
- `hindsight-api`（pid 115840）与它带的 python 子进程全部健在，`~/.hindsight/watchdog.log`
  最后写于 2026-11-30 15:51（该脚本平时无事不写日志）。
- 在 `~/.hindsight` 递归搜 `Register-ScheduledTask|schtasks|Daemon Watchdog` 只命中
  `watchdog.ps1` 第一行的注释 → 没有安装器会重建这个任务，手改不会被覆盖回去。

**给以后的话**：新增任何「定时跑 powershell」的计划任务，都要照这个模式包一层 wscript；
`-WindowStyle Hidden` 只能让窗口「很快消失」，不能让它「不出现」。

## 七、第三类来源：QQ 客户端自己起的 powershell（非本项目代码，未改）

闪窗修完两轮后，6 小时窗口级探针里还剩一类固定节拍：**整点过 12–14 秒**，父进程是 `QQ.exe`。

| 时刻 | pid | ppid / 父进程 | 命令行 |
| --- | --- | --- | --- |
| 09:00:14 | 143700 | 14528 / QQ.exe | `powershell "Get-CimInstance -ClassName Win32_LogicalDisk \| Select-Object Caption, FreeSpace, Size"` |
| 10:00:13 | 104980 | 14528 / QQ.exe | 同上 |
| 11:00:12 | 145632 | 14528 / QQ.exe | 同上 |
| 12:00:13 | 144684 | 14528 / QQ.exe | 同上 |
| 13:00:14 | 144720 | 14528 / QQ.exe | 同上 |
| 14:00:13 | 143284 | 14528 / QQ.exe | 同上 |

- 每小时一次，只查 `Caption / FreeSpace / Size`（盘符与剩余空间），探针里 `win=` 为空 = 抓到的时候窗口已消失（存活极短）。
- 本仓库全库搜 `Win32_LogicalDisk` **0 命中**（`src/`、`core/`、`plugins/`、`.dsh/surfcore`、`.hindsight`、DSH 安装目录、`~/.windows-mcp` 全无），所以**这不是我们发的**：是 QQ 自己的计划/遥测任务借 `QQ.exe` 当父进程拉起。
- 结论：不在本项目可改范围。要消掉只有两条路——忍（每次约 0.2–0.5 秒），或者在 QQ 设置里关掉相关统计/计划任务。**我们没有替用户改第三方客户端。**
- 排查手法留档：`state/console-watch2.ps1` 除了记命令行，还记 `ppid/父进程名/窗口句柄`（v2），这次就是靠 `ppid=14528/QQ.exe` 一眼定位到归属，而不是去翻代码。
