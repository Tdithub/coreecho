# 写者互斥锁（runtime/lock.js）· 2026-12-01

## 1. 为什么需要这把锁

记忆卡的头号铁律是「唯一写者」：`runtime/index.js` 第 2 条刚性写着「只有 `tick()` / `ingest()` 写盘」。
可那是**代码**层的自觉——它管得住一个进程内部的调用顺序，管不住两个进程。

现实里的撞车路径有两条，都很短：

1. 有人把常驻宿主挂在托盘里，同时把 `--once` 挂进计划任务做「兜底」——两个进程各读一次旧卡，
   各写一次新卡，后写的把前写的记忆整段抹掉，**没有任何报错**；
2. 插件宿主（DSH 里那个）与桌面宿主同时指向同一个数据目录（换宿主的过渡期一定会发生）。

这类 bug 的特征是：数据看着是好的，只是「少了一段」，几天后才发现。所以必须在进程层兜住。

## 2. 两条路线的比较（AGENTS 1.2）

| 路线 | 做法 | 好处 | 为什么没选 |
| --- | --- | --- | --- |
| A. `flock` / 命名互斥量 | 用原生文件锁或 Windows mutex | 内核级，最稳 | Windows 上 Node 没有可靠的跨进程 `flock`；要么加原生依赖（`proper-lockfile` 之类），要么自己写 FFI——为一把锁引入依赖不划算 |
| **B. 独占创建 + 存活探测（已选）** | `fs.openSync(lockFile,'wx')` 写 pid/宿主/时间；撞锁时读出来看 pid 还活着没 | 零依赖、跨平台语义一致、残留锁能自愈、排障信息天然在文件里 | —（选它） |

B 的代价：**在网络盘（SMB）上不可靠**（`wx` 语义各家不一）。这条写进 README 与本节，不假装它通用。

## 3. 行为契约

`acquireLock(lockFile, { host, pid, now, isAlive, log })`

| 情况 | 返回 | 说明 |
| --- | --- | --- |
| 没有锁 | `{ok:true, release, info, replaced:false}` | 独占创建成功 |
| 持有者活着（且不是自己） | `{ok:false, code:'lock.busy', error, hint, holder}` | `error` 里带 pid/宿主/起始时间，`hint` 给出可操作位置 |
| 持有者已死 | `{ok:true, replaced:true}` + 日志「接管陈旧锁」 | 自愈，不需要人手工删文件 |
| 锁内容不是 JSON | `{ok:true, replaced:true}` + 日志「不可读」 | 上次被强杀时写坏的情况 |
| 同一 pid 重入 | `{ok:true, replaced:true}` | 不锁死自己 |
| 父目录不可写 / 是个文件 | `{ok:false, code:'lock.unwritable', error, hint}` | 与「忙」区分：一个是解决冲突，一个是修环境 |

细节：`release()` **只删自己的锁**（先读一遍 pid，不是自己就不动）；接管是「先 `unlink` 再 `wx` 创建」，
删失败就老实报 `lock.busy`，不假装拿到了。

`isAlive` 默认实现用 `process.kill(pid, 0)`：活着 → true，`ESRCH` → false，`EPERM`（别人的进程）→ **true**（宁可多拦一次，也不能接管一个活着的写者）。

## 4. 宿主怎么用

`desktop/main.mjs`：

- `--status`：**不拿锁**（只读不该抢写权），但在 JSON 里如实回 `locked: true/false`；
- `--once` / 常驻：先拿锁；拿不到 → `stderr` 打 `lock.busy：…（…）`，退 **1**；正常结束/信号退出时 `release()`。

插件宿主（DSH）暂不拿锁：它自己就是唯一进程，且拿锁会让「插件 + 桌面同时开」变成硬失败——
等桌面宿主真上线、迁移路径定了再决定那一侧要不要拿。

## 5. 验证（实测）

```
node scripts/test-core-lock.mjs          → core-lock OK（7 项）
node scripts/test-core-desktop-host.mjs  → core-desktop-host OK（10 项，含 3 项锁相关）
```

- 锁单测 7 项：空目录拿锁（并断言锁文件里 version/pid/host/startedAt）、活持有者 → `lock.busy` 且错误里带 pid 与宿主名、
  死持有者 → 接管 + 日志、坏内容 → 接管 + 日志、`release` 只删自己的、同 pid 重入按接管、目录不可写 → `lock.unwritable`。
- 桌面宿主 3 项：别的活进程持锁时 `--once` 退 1 报 `lock.busy` 且不篡改别人的锁；`--status` 不建锁并报 `locked:false`；
  正常跑完锁被释放、紧接着第二轮能成功（否则定时任务会永远撞锁）。

## 6. PITFALLS（新增）

- **写「目录不可写」的测试别去改权限**（Windows 上 CHMOD 语义不同，POSIX 上还有 root）。这次用「锁文件的父目录被一个普通文件占住」来制造：
  跨平台一致，而且 `mkdirSync` 会抛 `EEXIST`——第一版没接住这个异常，测试直接把宿主崩掉；现在 `mkdir` 也在 try 里，统一回 `lock.unwritable`。
- **`release()` 无脑 `unlink` 是错的**：一旦锁被接管（自己卡死后别人跑过一轮），原来那个进程退出时会把**别人的**锁删掉，
  于是第三个写者又能挤进来。必须先读 pid 再决定删不删。

## 7. 没做什么

- 不做「等待重试」（`--once` 撞锁就失败退出，语义清楚；常驻撞锁也该失败，让用户看见）；
- 不记录锁的获取/释放历史（要审计的话应该是宿主日志的事，不是锁的事）；
- 不解决「两个进程已经绕开 runtime 直接写 memory-card.json」的情况——那属于越界写，锁管不了。

## 8. 回滚

删 `runtime/lock.js` + `scripts/test-core-lock.mjs` + `test-audit.mjs` 里那一行，
并把 `desktop/main.mjs` 的 `acquireLock` 调用与 `release()`、`--status` 的 `locked` 字段撤掉即可；核心与既有行为零改动。