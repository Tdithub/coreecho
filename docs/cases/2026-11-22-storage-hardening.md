# Case 2026-11-22：存储两处加固（inbox 锁 + full 归档按月分档）

## 现象

- 用户原话（m02623）：「先定一下存储方案，你觉得这套系统该用现在的还是其他段比较好，你觉得采用分层存储：SQLite 作为核心，配套 JSONL 和 JSON 怎么样？」
- 实测后结论：**不换 SQLite**（827 条卡全量 parse 6.6ms / 渲染 13.8ms / 完整维护一轮 196ms；全是全表操作、单进程写、tmp+rename 已原子）。真痛点是三处工程细节，不是引擎。
- 用户（m02655）：「按你的意思」→ 批准做其中两项：① inbox 跨进程写有丢行窗口 ② 归档 JSONL 单文件越来越大。
- 影响面：①丢的是流水行（可重放但会永久少一条对话）②不影响正确性，只影响启动/状态扫描耗时。都不碰用户可见数据的存储格式。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH 0.2.1-rc.5 |
| CoreEcho 版本 | local `7f2a216`（v22 benchmark 已合并） |
| 安装方式 | git worktree `coreecho-mem-import`，分支 `feat/memory-import` |
| 其它 | node_modules 用 junction 指向主仓库（gitignored） |

## 根因

### 坑 1：inbox 轮转与写入撞车会丢行

- 代码位置（改动前）：`src/memory-card.js:4758-4794` `appendMemoryInboxEvent`。
- 问题链条：桥接进程写 inbox 时，1MB 阈值触发 `rmSync('.1')` → `renameSync(inbox, '.1')`。这两步与「另一进程 readInboxLines 正在读」「桥接自己正在 append」之间没有任何互斥：
  - append 到已被 rename 走的 inode → 该行随旧句柄写入 `.1`（插件下轮会读到，尚可）；
  - 但 `.1` 在下一轮又会被 `rmSync` 掉 → **那行永久消失**；
  - Windows 上 rename 目标被读打开时还会直接抛错，导致这一轮 append 整个失败。
- 为什么之前没发现：单进程测试里轮转和写是顺序执行的，测不出竞态；生产里桥接（写）与插件（读+轮转）是两个进程。

### 坑 2：full 归档是单文件，只增不减

- 代码位置：`resolveMemoryCardPaths:842`（`fullJsonl` 单文件）、`archiveDecayedToFull:1950`（appendFileSync）、`readAllFullRecords`/`tailFullRecords`/`scanFullRecords` 全部硬编码单文件。
- 问题链条：`fullMaxRecords` 默认可观，档案只 append 从不删；`readAllFullRecords` 有 5MB 护栏，超了直接 `return null`（整份读不出来 → 全量卡渲染降级）；`fullMemoryCardStatus` 用单文件 size 算占比。
- 为什么之前没发现：现在档案 3.4MB 还在护栏内，一年后会稳定越过。

## 完整逻辑（给用户看的那一遍）

- **链路**：
  - inbox：桥接 `appendMemoryInboxEvent`（`src/memory-card.js`）→ 文件 `memory-inbox.jsonl` / `.1` / `.2` → 插件 `readInboxLines`（`plugins/coreecho/lib/memory-card.js:109`）→ 落卡。
  - full：`maintainMemoryCard`（`src/memory-card.js:4504`）→ `archiveDecayedToFull` → 追加 JSONL → `statsFromJsonl`/`loadFullStats` → 控制台状态 + `renderFullMemoryCard`。
- **机制**：inbox 是**跨进程交接**（写者桥接、读者插件），交接靠「rename 轮转」这一原子操作；一旦轮转与 append 之间有窗口，就存在丢行可能。full 归档是**只追加流水**，随月份线性增长，而读侧有一个「总量上限」护栏——单文件时代这两者必然冲突。
- **爆炸半径**：
  - inbox 锁：进程 2（桥接 + 插件）× 读者 1 × 静默=3 → **6 分**。丢行是静默的，所以按静默算。不碰密钥、不花钱。
  - full 分档：进程 2（桥接/维护器 + 控制台）× 读者 3（状态栏、全量卡渲染、召回）× 静默=3 → **18 分**（读取路径多）。但读侧全部做了旧文件兼容，最坏情况退化成「只看到旧文件」而非报错。
- **取舍**：
  - inbox 锁：A = 加 `.lock` 文件锁（选）；B = 单写者化（把轮转挪到插件进程）。选 A 的理由：B 要改跨进程契约（桥接不能再轮转），风险面更大；A 是纯增量、失败可降级（拿不到锁就跳过本轮轮转，只 append，绝不阻塞桥接）。
  - full 分档：A = 按月分文件 + 读侧合并（选）；B = 换 SQLite（否决，见 §现象）；C = 定期 gzip 归档旧文件（否决，读侧要解压，且不解决单文件增长）。
- **生效与重启**：`src/memory-card.js` 改动 → 插件进程（`plugins/coreecho`）下次 tick（60s）生效，**但已加载的模块需要重启 DSH / 插件宿主**才拿到新代码；`plugins/coreecho/lib/memory-card.js` 同理。

## 修法

### ① inbox 锁（新文件 `src/inbox-lock.js`，124 行）

- `acquireLock(lockPath, { retries, intervalMs, staleMs })`：`openSync(lock, 'wx', 0o600)` 原子创建，写 pid + ISO 时间戳；EEXIST 时若 mtime 超过 `staleMs`（默认 30s）则强制接管，否则同步 sleep 重试。
- **真 bug（测试抓到的）**：第一版用 `for (attempt...) { ... continue; }`，`continue` 不跳出循环却让 `attempt` 自增 —— `retries: 0` 时接管陈旧锁后会直接返回 null。修法是独立计数器，只统计「正常持锁冲突」的重试；stale 接管与「锁刚被释放」用 `continue` 不计数，外层 guard 上限 `retries + 4` 防死循环。
- `rotateInboxGenerations(inboxPath, { maxBytes })`：`.2` 删除 → `.1` → `.2` → inbox → `.1`，三代滚动。
- 写侧（`appendMemoryInboxEvent`）：`withLock(..., () => rotateInboxGenerations(...), { retries: 1, intervalMs: 20 })`，**拿不到锁就跳过本轮轮转**（只 append）。放弃一次轮转的代价是文件多长一会儿；拿锁阻塞的代价是桥接卡住 —— 选前者。
- 读侧（`readInboxLines`）：在锁内读 `[.2, .1, 当前]` 三代（老→新），拿不到锁退化为无锁读（读多不重，`inboxSeen` 去重）。

### ② full 归档按月分档

- `resolveMemoryCardPaths` 加 `fullDir = <memoryDir>/memory-card-full/`。
- 新 helper：`listFullFiles(paths)`（旧单文件在最前 + 月文件按名升序）、`monthlyFullFile(paths, now)`（`memory-card-full-YYYY-MM.jsonl`，写侧唯一入口）。
- 写侧：`archiveDecayedToFull` 追加到当月文件；`ensureFullArchive` 迁移旧 `memory-card-full.json` 时也进当月文件；不再新建旧单文件。
- 读侧：`statsFromJsonl` / `readAllFullRecords` / `tailFullRecords` / `scanFullRecords` / `fullMemoryCardStatus` 全部改为跨文件聚合：
  - `bytes` = Σ 所有文件 size（状态栏占比不再只看单文件）；
  - `readAllFullRecords` 改为「**总量** ≤ maxBytes 才整读」（原语义是单文件超限就整体 null，月分档后单文件大不该拖累其它月）；
  - `tailFullRecords` 从最新月往前读，凑满即停；
  - `scanFullRecords` 按预算从最新月往前扣出文件集合，再按时间顺序（旧→新）扫，抽出 `scanOneFullFile` 保持原单文件逻辑。
- 旧 `memory-card-full.jsonl` **永不删除**（历史真相），读侧兼容并排在最前。
- 没动 `src/character-persona.js` 的自拼路径（它是角色导入/导出的独立实现，写的是 legacy 单文件；读侧兼容它写出的同名文件）。

### 为什么不选更简单的

- inbox 不加锁、改用「append 前 flock」：Windows 上 node 没有跨进程 flock，O_EXCL 锁文件是唯一可移植手段。
- full 不按月分、只调大 `maxBytes`：治标，一年后同样越过；且 `readAllFullRecords` 整读一份大文件对内存不友好。

### 回滚

- `git revert <commit>`；或把 `appendMemoryInboxEvent` / `readInboxLines` 里的 `withLock(...)` 调用去掉即恢复旧行为（`inbox-lock.js` 可留着不引用）。
- full 分档：旧代码只认 `fullJsonl`，回滚后**新写进月文件的数据仍在磁盘上**，但旧代码读不到 —— 回滚前先 `cat memory-card-full/*.jsonl >> memory-card-full.jsonl` 合并回单文件（这是回滚步骤里必须写清的一条）。

## 验证

```bash
# 1. inbox 锁（6 组断言：轮转两代共存、三代零丢失、锁被占时降级、陈旧锁接管、顺序、fallback）
node scripts/test-inbox-lock.mjs
# 预期：inbox-lock tests OK

# 2. full 月分档（5 组断言：按月写、旧+新时间线合并、跨月、总量超限、旧版迁移）
node scripts/test-full-monthly.mjs
# 预期：5/5 checks passed

# 3. 记忆卡全套（含既有 archiveDecayedToFull / readAllFullRecords 断言）
node scripts/test-memory-card.mjs
# 预期：pass 52 / fail 0

# 4. 全量审计（与基线逐项比对，NEW=0）
npm run test:audit
# 预期：155/180，失败清单与 C:\Users\Muxi\_audit-base.txt 完全一致
```

实测结果：`test-inbox-lock` OK、`test-full-monthly` 5/5、`test-memory-card` 52/52、`npm run test:audit` 155/180 且 `Compare-Object` 对基线 **base=25 cur=25 无差异**。

## 残余（没验证到的，老实写）

1. **没有在真实双进程下压测 inbox 锁**：测试是单进程内模拟（另开一个写者持锁），没跑过 QQ 桥接 + 插件同时高并发写 1MB 阈值的真实场景。上线后建议观察 `memory-inbox.jsonl.lock` 是否会残留（`staleMs=30s` 会自动接管）。
2. **没重启任何进程**：改动只在沙盒里测过，生产 DSH / 桥接仍在跑旧代码。
3. **`character-persona.js` 的角色导入导出仍写 legacy 单文件**：读侧兼容，但 persona 导出的全量记录不会进月分档，长期仍会聚在单文件里。这是一个记录在案的 TODO，不是本次范围。
4. **月文件名依赖本地时区**：`monthlyFullFile` 用 `new Date(now).getFullYear()/getMonth()`，跨时区/夏令时边界会产生归属月争议（本机单时区，暂不处理）。
