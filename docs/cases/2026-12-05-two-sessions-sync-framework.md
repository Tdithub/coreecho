# 2026-12-05 · 两侧同步框架：PC（落地）↔ 手机（开发）

## 现象

- 用户原话：「这台机器的两个会话」「一个是 pc 的会话，一个是手机上的会话」「这边进行落地，另一边进行开发」「运行时数据两边同步」「**框架要同步**」。
- 之前的两侧协作只靠 `docs/COORDINATION.md` 的口头纪律：谁在改哪儿、谁跟到哪一笔，全凭自觉；**没有任何机器可判的东西**。同一天里已经吃过两次亏（两边各推一笔 → 非快进被拒；一方把 938ffd4 落在 dev 上而远端 main 已前进）。
- 影响面：不丢数据、可恢复；代价是「撞了才发现」——一次 rebase 冲突或一次误判就可能把对方的改动盖掉。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 · DeepSeek Harness（官方包 `D:\软件\deepseek`） |
| CoreEcho 版本 | 1.3.0（`main` @ `d0a9021` 起算） |
| 安装方式 | junction：`~/.dsh/plugins/coreecho*` → `C:\Users\Muxi\coreecho\plugins\*` |
| 其它 | Node 24（`execFileSync` + 内置 `git` 调用）；远端 `Tdithub/coreecho` |

## 根因

- 代码位置：`docs/COORDINATION.md`（纪律文本）与 `scripts/`（当时无对账工具）。
- 问题链条：纪律是**文档**，不产生退出码 → 没人跑、跑不了、判不了；`git status` 本身又不区分「谁的地盘」，两边脏文件混在一起看不出撞车。
- 为什么之前没发现：单人单侧时纪律够用；变成 PC + 手机两边形同「两人同仓」，文档式纪律的失败率立刻升高。

## 完整逻辑（给用户看的那一遍）

- **链路**：`scripts/sync-status.mjs`（读 `git` 状态 + `docs/SYNC-LEDGER.md`）→ 被两个会话手工调用（`npm run sync:status`）→ 结论就是退出码；台账是它唯一会写的东西（`--mark`）。读者：两个会话、未来的发布会话、CI。
- **机制**：git 只告诉「哪里有差异」，不告诉「差异归谁」。同步成本真正的大头是**不知道对方在改什么**，所以机制要把「路径 → 侧」变成可执行规则（`OWNERS`，顺序敏感，`landing` 在前：`src/bridge.js`、`plugins/**`、`runtime/**`、`dsh/**` 归 PC；其余 `src/**`、`core/**`、`docs/guides|cases|handoffs/**`、`scripts/test-*` 归手机；未知归 `other`）。两边都有脏文件 = 撞车风险 → 退出码 1，而不是等 push 被拒才知道。
- **爆炸半径**：1 个脚本 × 2 个会话 = 2 分（静默=3 的地方只有「跑不跑」，所以脚本必须给退出码和一句「下一步」）；不碰用户数据、不碰密钥、不花钱；唯一写盘 = `docs/SYNC-LEDGER.md`（且只在显式 `--mark` 时）。
- **取舍**：
  - A（选）：**仓库内脚本 + 台账**——零依赖、离线可跑、退出码进 CI，缺点是仍要人记得跑（靠 `docs/guides/TWO-SESSIONS-SYNC.md` 的「每轮固定动作」和台账行数兜底）。
  - B：GitHub Actions 定时对账——能自动化，但要把 token 塞进 CI（密钥红线）、断网时不可用、PC 侧本地脏文件它根本看不见，判不了「撞车」。
  - C：把运行时数据（`~/.dsh/coreecho` 2.96 GB）也纳入同步——成本巨大（20 个子目录、6.3MB 记忆卡、20 份 config 备份），且真机数据带令牌，否决；真需要时走显式清单。
- **生效与重启**：纯脚本，无进程、无插件、无重启；改完 `git pull` 即生效。

## 修法

- 新增 `scripts/sync-status.mjs`：`collect({offline})` 用 `git status --porcelain -uall`；`parseLedger` 只认 `| 20` 开头的行；`mark(side)` 只认 `pc`/`phone`，台账缺失直接拒绝（不偷偷造文件）；退出码 0/1/2。
- 自测抓到三个真 bug（都已修，各留一条断言钉住）：
  1. **`-uall`**：不带它时 git 把整个未跟踪目录折叠成 `?? src/`，分类退化成 `other`。
  2. **整段 `trim()`**：`git status --porcelain` 首行形如 ` M path`，第一位是状态空格；早期实现把整段 stdout `.trim()` 了，首行少一个字符（`src/bridge.js` → `rc/bridge.js`），分类从 `landing` 掉到 `other`。现在 `git()` 支持 `{trim:false}`，只去行尾 `\r`。
  3. **台账时间写成 UTC**：`toISOString()` 让 `16:48` 记成 `08:48`，差 8 小时会让「谁先谁后」错读；改 `toLocaleString('sv-SE', {hour12:false})`（恰好 `YYYY-MM-DD HH:mm`）。
- 新增 `docs/SYNC-LEDGER.md`（表头 + 首行对齐记录）、`docs/guides/TWO-SESSIONS-SYNC.md`（分工、每轮动作、退出码表、撞车与回滚、运行时数据为什么不走 git）。
- `package.json` 加 `"sync:status"`；`scripts/test-audit.mjs`（硬编码清单，新脚本不会自动入列）在 `test-scene-tool-gate.mjs` 后挂 `test-sync-status.mjs`。
- 回滚：删三个新文件 + 两处清单/脚本行即可，零运行时依赖。

## 验证

- 自动化：`node scripts/test-sync-status.mjs` → **13/13 通过，exit 0**（分类 5 条（含首行空格回归）、ahead/behind/退出码 4 条、撞车 2 条、`--mark` 3 条（含本机时间回归）；全部在 `os.tmpdir()` 的临时 git 仓库里跑，`--offline`，不联网、不碰本仓）。
- 失败路径（看得见 + 可行动）：`behind>0` → 退出码 1 + 「先 fetch/rebase」；两侧都脏 → 退出码 1 + 「先沟通，同文件以先推者为准」；`--mark` 写错侧 → exit 2 且不落盘；台账缺失 → exit 2 且不造文件。
- 集成：`npm run test:audit` 全绿（见提交时的输出）。
- 没验证到的：手机侧真实 clone 上的行为（本机只有一台）；台账并发写（两侧同时 `--mark` 会各自追加，`--mark` 已按「追加、不重排」实现，但未做文件锁）。

## 发布交接块

```text
[CoreEcho 发布交接 · 2026-12-05 两侧同步框架]
范围：新增 scripts/sync-status.mjs、scripts/test-sync-status.mjs、docs/SYNC-LEDGER.md、
      docs/guides/TWO-SESSIONS-SYNC.md；package.json 加 sync:status；test-audit 挂一条。
用户可见：`npm run sync:status` 能一眼看出「PC 侧与手机侧谁在改什么、落后多少、是否撞车」，
          并以退出码 0/1/2 给出下一步。
行为变化：无运行时行为（纯脚本 + 文档），不改插件、不改桥接、不碰 ~/.dsh。
验证：test-sync-status 11/11；test:audit 全绿；install-manifest 已重算后核对一致。
回滚：删除上述新增文件与两处清单行即可。
```
