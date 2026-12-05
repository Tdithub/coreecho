# 影子统计从没跑过：`surfcore → coreecho` 搬家后路径没跟着改（静默失败）

日期：2026-12-05 · 影响：出席门（attend gate）影子数据 **连续多天 0 份报告**，无任何报错
状态：已修 · 相关：`2026-12-05-scene-gate-shadow.md`（同一批「影子先跑」的落地）

## 1. 现象

- `C:\Users\Muxi\.dsh\coreecho\logs\attend-shadow-stats.log` 里逐日重复同一行：
  `还没有影子数据：C:\Users\Muxi\.dsh\surfcore\state\attend-shadow.jsonl`（12-01 → 12-04，每天 22:40:01 一条）。
- 而真实影子文件 `C:\Users\Muxi\coreecho\state\attend-shadow.jsonl` 已有 **1442 条**、462 KB（11-16 → 12-05）。
- 于是 `attend` 影子跑了近 20 天，**一次统计都没出过**——「攒够样本再决定 shadow 要不要关」这个前提根本没人验证。

## 2. 根因（两层，都是硬编码搬家前的路径）

1. `attend-shadow-report.mjs:7` 写死 `const STATE = path.join(HOME, '.dsh', 'surfcore', 'state')`；
2. 每日任务 `\SurfCore AttendStats` 的 `attend-stats.ps1` 写死 `$root = 'C:\Users\Muxi\.dsh\surfcore'`，
   `$script = $root\imports\attend-shadow-report.mjs`、`$shadow = $root\state\attend-shadow.jsonl`。

桥接搬迁后影子文件写在**仓库** `state/`（`src/bridge.js` 的 `STATE_DIR`），`.dsh\surfcore\state\` 下不存在该文件。

**为什么是静默的**：报告脚本判断「文件不存在」时 `console.log` + `process.exit(0)`；ps1 用 `2>&1` 收输出后原样写日志、不检查 `$LASTEXITCODE`。于是「找不到数据」和「今天没有新数据」在日志里长得一样，退出码也都是 0。

补充事实：`C:\Users\Muxi\.dsh\coreecho` 是 **JUNCTION → `C:\Users\Muxi\.dsh\surfcore`**，所以两份脚本/日志其实是同一份文件——两处都改等于改一处，但都指向错的 `state`。

## 3. 修法

- 新增 `scripts/attend-shadow-report.mjs`（仓库内，单一真身）：按候选顺序找文件
  `--file` → `$COREECHO_STATE_DIR` → `<repo>/state/attend-shadow.jsonl` → `~/.dsh/coreecho/state/…` → `~/.dsh/surfcore/state/…`；
  找不到时 **`[fail]` + 列出查过的路径 + `[hint]` 给下一步，`exit 2`**。
- `~/.dsh/coreecho/imports/attend-shadow-report.mjs` 改成 8 行转发壳（`import()` 仓库真身，`COREECHO_REPO` 可覆盖），老调用方继续可用。
- 每日任务侧：`scripts/ops/attend-stats.ps1`（仓库副本）+ `attend-stats-hidden.vbs` 优先调仓库副本、旧位置兜底；
  ps1 现在检查 `$LASTEXITCODE`，非 0 时往日志写 `[fail] 统计脚本退出码 N` 并 `exit N`，成功写 `[ok] 统计完成`。
- 脚本以 **UTF-8 BOM** 保存：PowerShell 5.1 对无 BOM 的 `.ps1` 按 GBK 解码，中文注释里的字会被吞掉闭合引号，
  直接 `ParserError: The string is missing the terminator`（第一次重写就是这么挂的，报错在 :34）。

## 4. 验证

```
node scripts/attend-shadow-report.mjs
# 文件：C:\Users\Muxi\coreecho\state\attend-shadow.jsonl
# 总记录：1442 … 建议：act=818 maybe=240 quiet=384 … 实际被拦：181（13%）
node scripts/test-attend-shadow-report.mjs     # 通过 9 条（夹具口径 + --tail + 不存在 --file 的回落）
powershell -File scripts/ops/attend-stats.ps1  # exit=0，日志尾行 [ok] 统计完成（退出码 0）
wscript.exe <...>\attend-stats-hidden.vbs      # 任务入口同样 exit 0
npm run test:audit                             # 284/297 通过，13 跳过，0 失败
```

首次真实报告的关键数字：`p` 中位数 0.575、被拦 181 条里 `gap=176 / budget=4 / channel=1`；
**分歧 A（建议醒但被拦）仅 3 条**（都是 11-22 凌晨对 owner 的 `budget` 拦截）；
**分歧 B（建议静默但放行）216 条**——这是当前最该看的一侧：门判 quiet 而实际还是醒了，
多是 `backlog`（p=0.1）与 `proactiveCheck`（p=0.033），说明「静默」档实际上没有压住群里的日常唤醒。

## 5. 影响面与残余

- 改动只在工具/任务侧，不碰 bridge 运行时；`.dsh` 下两份脚本已备份到 `C:\Users\Muxi\.dsh\_backups\shadow-report-20261205\`。
- 残余 1：`~/.dsh\surfcore\scripts\diary\nudge-hidden.vbs`（任务 `\SurfCore DiaryNudge`）同样是搬家前路径，未动。
- 残余 2：`~/.dsh\surfcore\scripts\ops\denied-watch.mjs`、`obs.mjs`、`status.mjs` 也在旧目录，是否同病未逐一验（都已随 junction 指向同一位置，但内部若写死 `state` 路径仍需逐一看）。
- 回滚：把 `_backups\shadow-report-20261205\` 两个 `.bak` 覆盖回去，并 `git revert` 本次提交。
