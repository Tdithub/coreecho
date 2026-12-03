' SurfCore Daily Backup —— 无控制台启动器（理由同 hindsight-watchdog-hidden.vbs）
Option Explicit
Dim sh, cmd, rc
Set sh = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ _
    & sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.dsh\surfcore\scripts\backup\daily-backup.ps1"""
rc = sh.Run(cmd, 0, True)
WScript.Quit rc
