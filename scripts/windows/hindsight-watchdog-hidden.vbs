' Hindsight Daemon Watchdog —— 无控制台启动器
' 为什么需要这一层：任务计划直接跑 powershell.exe 时，Windows 会先给子进程
' 建一个控制台窗口；-WindowStyle Hidden 是进程起来之后才生效的，所以窗口仍然
' 会闪一帧（实测 259–618ms）。wscript.exe 本身没有控制台，Run(...,0,...) 用
' SW_HIDE 创建子进程，才真正不建窗口。
Option Explicit
Dim sh, cmd, rc
Set sh = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ _
    & sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.hindsight\watchdog.ps1"""
rc = sh.Run(cmd, 0, True)
WScript.Quit rc
