# SurfCore 定时任务：门控影子统计（只读，不碰任何状态）
# [localpatch:attend-gate] 每天 22:40 把当日统计写进 logs\attend-shadow-stats.log，攒够样本再决定 shadow 要不要关。
# 2026-12-05 修：统计脚本迁到仓库 scripts\attend-shadow-report.mjs，数据文件由脚本自己按候选路径找
#   （旧版把 root 写死成 ~/.dsh/surfcore，而真实影子文件在 <repo>\state\attend-shadow.jsonl，
#   于是每天只有一行“还没有影子数据”，报告从没真正跑过）。
$ErrorActionPreference = 'Continue'
# node 输出是 UTF-8，PowerShell 默认按 GBK 解码会把中文读成乱码
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
$node = 'C:\Program Files\nodejs\node.exe'
$root = 'C:\Users\Muxi\.dsh\surfcore'          # 运行数据目录（.dsh\coreecho 是它的 junction）
$repo = 'C:\Users\Muxi\coreecho'               # 仓库（统计脚本与影子数据的现行位置）
$log = Join-Path $root 'logs\attend-shadow-stats.log'

$script = Join-Path $repo 'scripts\attend-shadow-report.mjs'
if (-not (Test-Path $script)) { $script = Join-Path $root 'imports\attend-shadow-report.mjs' }

if (-not (Test-Path $log)) { New-Item -ItemType File -Path $log -Force | Out-Null }

$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Add-Content -Path $log -Value "`n===== $stamp =====" -Encoding UTF8

if (-not (Test-Path $script)) {
  Add-Content -Path $log -Value "[fail] 找不到统计脚本：$script" -Encoding UTF8
  Add-Content -Path $log -Value "[hint] 确认 C:\Users\Muxi\coreecho\scripts\attend-shadow-report.mjs 存在" -Encoding UTF8
  exit 1
}

$out = & $node $script 2>&1
$code = $LASTEXITCODE
foreach ($line in $out) { Add-Content -Path $log -Value ([string]$line) -Encoding UTF8 }

if ($code -ne 0) {
  # 失败必须留在日志里，别静默成“正常但没数据”
  Add-Content -Path $log -Value "[fail] 统计脚本退出码 $code —— 见上面 [fail]/[hint] 两行" -Encoding UTF8
  exit $code
}

Add-Content -Path $log -Value "[ok] 统计完成（退出码 0）" -Encoding UTF8
