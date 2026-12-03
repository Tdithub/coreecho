# Windows 计划任务的「无控制台」启动器

宿主（DeepSeek Harness）是 GUI 进程，**没有控制台**。任何从它或从任务计划里直接
启动的 `powershell.exe` / `cmd.exe` 子进程，Windows 都会给它们新建一个控制台窗口。

`-WindowStyle Hidden` **不能**解决这件事：它是进程起来之后才生效的，窗口已经被创建
并显示过一帧了（实测 259–618ms，肉眼可见一次闪窗）。

真正不建窗口的办法是让 **wscript.exe**（本身无控制台）用
`WScript.Shell.Run(cmd, 0, True)`（第二个参数 0 = SW_HIDE）去调子进程。

## 本目录的两个启动器

| 文件 | 包装的计划任务 | 目标脚本 |
| --- | --- | --- |
| `hindsight-watchdog-hidden.vbs` | `Hindsight Daemon Watchdog` | `%USERPROFILE%\.hindsight\watchdog.ps1` |
| `daily-backup-hidden.vbs` | `SurfCore Daily Backup` | `%USERPROFILE%\.dsh\surfcore\scripts\backup\daily-backup.ps1` |

## 重新应用（重装 / 换机器后）

```powershell
# 把两个 .vbs 拷到各自位置（路径与任务动作里写的一致即可）
Copy-Item .\hindsight-watchdog-hidden.vbs "$env:USERPROFILE\.hindsight\watchdog-hidden.vbs"
Copy-Item .\daily-backup-hidden.vbs       "$env:USERPROFILE\.dsh\surfcore\scripts\backup\daily-backup-hidden.vbs"

# 把任务动作换成 wscript.exe
$t = Get-ScheduledTask -TaskName "Hindsight Daemon Watchdog"
Set-ScheduledTask -TaskName $t.TaskName -Action (
  New-ScheduledTaskAction -Execute "C:\Windows\System32\wscript.exe" `
    -Argument ('"' + $env:USERPROFILE + '\.hindsight\watchdog-hidden.vbs"')
) | Out-Null

$t = Get-ScheduledTask -TaskName "SurfCore Daily Backup"
Set-ScheduledTask -TaskName $t.TaskName -Action (
  New-ScheduledTaskAction -Execute "C:\Windows\System32\wscript.exe" `
    -Argument ('"' + $env:USERPROFILE + '\.dsh\surfcore\scripts\backup\daily-backup-hidden.vbs"')
) | Out-Null
```

## 验证

```powershell
Start-ScheduledTask -TaskName "Hindsight Daemon Watchdog"
Get-ScheduledTaskInfo -TaskName "Hindsight Daemon Watchdog" | Select LastRunTime,LastTaskResult
```

`LastTaskResult` 为 0 且屏幕上没有闪窗即通过（探针见
`docs/cases/2026-12-03-console-window-flash.md`）。

新增任何「定时跑 powershell」的任务都照这个模式包一层，不要指望 `-WindowStyle Hidden`。
