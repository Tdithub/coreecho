# 三窗口当天流程（2026-12-12 收口）

> 不替代 [`MULTI-SESSION-WORKFLOW.md`](MULTI-SESSION-WORKFLOW.md)。那份管 worktree、禁止 `git add -A`、合并进 dev。
> 这份只收今天在**同一个 `main` 检出**上撞过、手册里还没有的几条。新事项不在这里开，先进队列表。

## 1. 三窗口

| 窗口 | 写 | 不写 | 交出去的东西 |
| --- | --- | --- | --- |
| 开发落地 | `src/` `core/` `plugins/` `scripts/`、自己的 case | 台账、README 索引 | 提交 hash、测了什么、过没过 |
| 纠错 | `docs/cases/` 复盘与看板 | 代码、台账 | 口径更正、要复算的命令 |
| 审核 | 台账、跨窗口仲裁 | 代码、case 正文 | 只回「做 / 不做 / 等」 |

同一时刻只有一个窗口 push。push 前 `git fetch`，然后：

```powershell
git rev-list --left-right --count HEAD...@{u}
```

不是 `0	0` 就先 rebase 再推。rev bump 单独一笔 `chore(rev)`，不跟语义提交混。

今天的反例：`4c9354a` 挂 `chore(sync)` 却含 review-anchor 代码（bump-rev 暂存全带走）；`be0db6a` 开发落地改了台账；`f8dbf02` 把 rev bump 和文档混成一笔。

## 2. 交接只带这四样

审核不读 diff 猜。缺一项就退回，不补做。

1. 提交 hash（不是「我改好了」）
2. 动了哪三个目录、非 rev 行数（宿主要不要重启就看这个，算法见 §3）
3. 测试名和 passed 数（没跑就写没跑）
4. 没验证到的部分，一句话

## 3. 重启分两档

- **桥接**（约 10 秒，只吃 `core/` + `src/bridge.js`）：审核点头后，开发落地自己重启。
- **宿主**（今天是 pid 42920，三个窗口一起掉）：非 rev 合计 > 0 才需要。基线取宿主启动前那笔，`plugins/` `core/` `src/` 一起数。现在不点，等一段没有进行中验收的空档，由审核开口。

数行必须带开关。2026-12-12 16:02 同一基线 `fdc52853`，裸 diff 把 `src/bridge.js`（`git ls-files --eol` = `i/-text`）整文件算成新增，src 非 rev 假性 **16721**。带上下面这组才是行为改动：

```powershell
cd C:\Users\Muxi\coreecho
$base = git rev-list -1 --before="<宿主启动时刻>" HEAD
foreach ($d in 'plugins','core','src') {
  $plus = git -c core.autocrlf=false diff --ignore-cr-at-eol -a --text $base HEAD -- $d |
    Select-String '^\+[^+]'
  $non  = $plus | Where-Object { $_.Line -notmatch 'rev=2026\d{4}-v\d+' }
  "$d : 新增 $($plus.Count) 行，非 rev $($non.Count)"
}
```

只看 `plugins/` 得 0 不能判「不用重启」。完整反例与 16:02 实数 `0 / 98 / 67` 在 [`docs/cases/2026-12-12-host-restart-criterion.md`](../cases/2026-12-12-host-restart-criterion.md)。

## 4. 队列表（2026-12-12 16:08）

这张表就是当前队列。新事项先进表，不插队；插队要审核改这张表。

| 事 | 状态 | 谁 |
| --- | --- | --- |
| 守卫行为 | 临时目录 5 passed，验收过 | 关 |
| 真机第一行 guard jsonl | 还没有，等于没撞上窗口 | 等，不造 |
| 宿主重启 | 非 rev 要重启（数字以 §3 复算为准，不把口径混引） | 等空档，审核开口 |
| 桥接重启吃 `d3de42b` | 等点头 | 审核开口后开发落地做 |
| `:6033` 注释路径 | 跟实现不一致（`:6067` 写在卡旁边） | 开发落地改一行，不挡验收 |
| nudge 14:33 ⚠网络 | 等下次真唤醒 | 纠错看一眼再报 |

`:6033` 的错路径和「文件不存在 = 没拦过」写在 [`docs/cases/2026-12-12-guard-ledger-path.md`](../cases/2026-12-12-guard-ledger-path.md)。注释那一行还没改。

## 5. 现在看哪一份

都在 `main` 上，`C:\Users\Muxi\coreecho\docs\cases\`。桌面同名文件是拷贝，以仓库这份为准。行数是 `Get-Content` 的（含空行），对的是 `c0ee5a7` 那棵树。

| 文档 | 行数 | 现在怎么用 |
| --- | --- | --- |
| [`2026-12-12-acceptance-board.md`](../cases/2026-12-12-acceptance-board.md) | 174 | 19 项验收看板。还开着的项以它为准 |
| [`2026-12-11-power-on-checklist.md`](../cases/2026-12-11-power-on-checklist.md) | 166 | 12-11 通电检查单。`:109` 是 `rejectedStreak` 更正，`:76` / `:101` 是日界基线。它是快照，不再往里追加 |
| [`2026-12-12-host-restart-criterion.md`](../cases/2026-12-12-host-restart-criterion.md) | 见工作树 | 宿主要不要重启。数行必须带 `--ignore-cr-at-eol -a --text`。16:02 实数 `0 / 98 / 67`，裸 diff 会假性涨到 16721 |
| [`2026-12-12-guard-ledger-path.md`](../cases/2026-12-12-guard-ledger-path.md) | 60 | 守卫留痕在 `<角色>/memory/`，不在 `state/`。文件不存在只等于没拦过 |
| [`2026-12-12-stale-card-write-guard.md`](../cases/2026-12-12-stale-card-write-guard.md) | 94 | 守卫本身：盘更新且内存更少就拦。临时目录 5 passed |

索引在 [`docs/cases/README.md`](../cases/README.md)。这五份的正文归纠错窗口，开发落地不改。

16:13 工作区曾把验收看板、通电检查单、守卫路径、守卫本身四份整文件删掉（HEAD 仍在，索引还指着它们）。审核侧已 `git checkout --` 捞回，不提交。重启判据和索引上的 `--ignore-cr-at-eol` 改动留在工作树，等纠错窗口自己提交。
