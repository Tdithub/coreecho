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
