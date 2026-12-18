# 改 plugins 到底要不要重启宿主：判据必须是三目录合一（2026-12-12）

## 现象

- 用户看到什么（原话尽量保留）：验收「旧快照守卫」落地时，同一天里出现三种互相矛盾的说法——
  - 12:43 之后桥接起过一次，于是判「守卫已生效」；
  - 13:24 的提交 `e8814f7` 里 `plugins/**` 只改了 rev 串（117 行新增、非 rev 0 行），于是判「DSH 宿主不用重启」；
  - 15:09 才发现 `core/` 与 `src/` 在这笔里都有实质改动，**宿主里跑的仍是旧代码**。
- 复现步骤：拿一个「插件目录只动了 rev」的提交，只看 `git diff <基线> HEAD -- plugins/`，数非 rev 行 → 得 0 → 得出「不用重启宿主」。
- 影响面：判错的代价是「以为新代码在跑、其实没有」，所有基于它做的验收结论全部作废；而一旦反过来每次无脑重启宿主，这台机器上**三个 agent 窗口会一起掉会话**（宿主是共享的）。丢的不是数据，是三个人的上下文。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH Electron 主进程 pid **42920**，起于 2026-12-12 **11:51:04** |
| CoreEcho 版本 | git 检出 `C:\Users\Muxi\coreecho`，HEAD 随当天提交滚动（15:19 时为 `4e0df0b`，rev v34） |
| 安装方式 | git（worktree 另建，主检出即运行体） |
| 其它相关版本 | 桥接进程 pid **62140**，起于 14:51:41（吃的是 `core/` + `src/bridge.js`，不吃插件） |

## 根因

- 代码位置（文件:行）：
  - `plugins/coreecho/lib/memory-card.js:32`、`:33`、`:35`、`:36` —— `import … from '../../../core/index.js?rev=20261212-v34'`
  - `plugins/coreecho/lib/memory-card.js:37` —— `import … from '../../../src/user-model-maintain.js?rev=20261212-v34'`
- 问题链条：插件不是独立进程，而是**跑在宿主进程里**的模块；它用相对路径直接 import `core/` 与 `src/`。`?rev=` 只是缓存击穿参数，不改变「加载哪个文件」。所以 `core/`、`src/` 的任何实质改动都会顺着这条 import 进宿主——只查 `plugins/` 目录等于只查了三个入口里的一个。
- 为什么之前没发现：`plugins/` 是「插件目录」，直觉上认为它就是插件代码的全部；而 rev bump 恰好又会把 `plugins/**` 改得满屏是 diff，看上去「改动都在插件里」，掩盖了真正改了行为的 core/src。

## 完整逻辑（给用户看的那一遍）

- **链路**：宿主（pid 42920，一个 Electron 主进程，三个窗口都是它的子进程）→ 加载 `~/.dsh/profiles/desktop` 下的插件 → `plugins/coreecho/lib/*.js` → `?rev=` 形式的 import → `core/index.js`、`src/*.js`。上游是 git 检出的文件，下游是宿主内存里的模块表。
- **机制**：ESM 的模块缓存以 URL 为键，rev 变了只影响「要不要重新解析」，**不影响解析到哪个文件**；真正决定行为的是 `core/`、`src/` 里那些文件的当前内容。rev 只是用来避免旧 URL 被缓存的记账手段。
- **爆炸半径**：进程数 1（就是宿主本身，没有隔离）× 读者数 3（三个 agent 窗口都吃它）× 静默=3 → **9 分**。碰不碰用户数据：不碰；但是否花钱/掉上下文：重启宿主会掉三个人的会话。
- **取舍**：
  - A 每改必重启宿主 —— 稳，但每次断三个人，且盘上「只改了 rev」的提交占绝大多数，成本远大于收益；
  - B 按可查判据重启 —— 今天选的这条：判据写成命令，谁都能复算，不靠记忆；
  - 为什么不取「窗口自己判断」：今天已经证明三个窗口对同一笔提交给出过三种结论。
- **生效与重启**：`core/` + `src/` + `plugins/` 三者**任一**有非 rev 改动 → 宿主需重启；三者都只有 rev 串变化 → 不用。桥接进程是另一条线，只吃 `core/` + `src/`（不吃 plugins），重启它 10 秒、不影响窗口。

## 修法

不改代码，落一条判据（可复算、可贴进交接）：

```powershell
cd C:\Users\Muxi\coreecho
# 基线 = 宿主进程启动时刻「之前」最后一笔提交
$base = git rev-list -1 --before="2026-12-12 11:51:04" HEAD
foreach ($d in 'plugins','core','src') {
  # -a --text：src/bridge.js 在索引里是 -text，普通 diff 会把它整文件当新增（今天曾刷出 16721 行）
  # --ignore-cr-at-eol：Windows autocrlf=true，不忽略 CR 会把换行当成行为改动
  $plus = git -c core.autocrlf=false diff --ignore-cr-at-eol -a --text $base HEAD -- $d | Select-String '^\+[^+]'
  $non  = $plus | Where-Object { $_.Line -notmatch 'rev=2026\d{4}-v\d+' }
  "$d : 新增 $($plus.Count) 行，非 rev $($non.Count)"
}
```

非 rev 合计 > 0 → 需要重启宿主。

**别用裸 `git diff` 数行。** 2026-12-12 16:02 复算时，同一基线 `fdc52853`、裸 diff 把 `src/bridge.js`（`git ls-files --eol` = `i/-text`）整文件算成新增，src 非 rev 变成 **16721**。加上 `--ignore-cr-at-eol -a --text` 后回到下面那组数。结论方向不变（仍然要重启），但引用数字必须带这组开关，否则三个窗口会再次各报一个数。

- 为什么不只查 `plugins/`：反例见下，`plugins/` 为 0 时另两个目录可能不为 0。
- 为什么基线取「宿主启动前那笔」而不是某个 tag：宿主读的是启动那一刻的盘上内容，早于它的提交它都不可能见过。
- 回滚方式：无（纯文档）。

## 验证

- 自动化：判据本身是命令，不是测试；`npm run test:audit` 与本案无关（不涉及代码）。
- 失败路径：如果判据算成 0 但行为确实变了 → 说明改动经 `?rev=` 之外的路径进宿主（例如宿主侧的 `dsh` 预设、或 `~/.dsh/profiles` 里的副本），此时要查的是 profile 而不是仓库。
- 手工/集成验证（2026-12-12 16:02 复算，基线 `fdc52853`，HEAD `c0ee5a7`，命令带 `--ignore-cr-at-eol -a --text`）：

```text
plugins : 新增 117 行，非 rev 0
core    : 新增 183 行，非 rev 98
src     : 新增 281 行，非 rev 67
→ 非 rev 合计 165 > 0，宿主需要重启
```

  **反例（必须一起记住）**：同一时刻只看 `plugins/` 得 0，结论是「不用重启」——错。上一轮就是这么岔的。
- 口径沿革（方向都是「要重启」，数字不要混引）：
  - 15:09 口算 `0 / 90 / 14`（双向改行，还没进 `d3de42b`）；
  - 15:19 case 初稿 `0 / 83 / 28`（只数 `+` 行，HEAD 更早）；
  - 16:02 上表 `0 / 98 / 67`（忽略 CR、bridge.js 当文本，HEAD `c0ee5a7`）。
  裸 diff 不忽略 CR、又不把 `src/bridge.js` 当文本时，src 非 rev 会假性涨到 **16721**——那不是行为改动。
- 没验证到的部分：没有实际重启宿主做 A/B（那会掉三个窗口的会话），所以「重启后守卫确实进宿主」只是推理，不是实测。等有人真重启时，看 `state/` 之外的那份 `memory-card-guard.jsonl` 与 `[memory]` 行即可补上。

## 遗留 / 后续

- 需要补的测试：可以考虑 `scripts/needs-host-restart.mjs`，把「宿主启动时间 → 基线 → 三目录非 rev 行」做成一条命令，省掉每次手敲与口径分歧。**未做**，需开发落地窗口点头（`scripts/` 归它）。
- 需要改的文档：`docs/guides/12-LESSONS-ARCHITECTURE.md` §8（生效与重启）里如果能补这一句判据，下次就不用重新推。
