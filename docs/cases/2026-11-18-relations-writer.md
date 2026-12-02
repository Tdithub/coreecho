# 人际档案的写者搬进仓库：一份数据只有一个写者（P0-a.2）

## 现象

- 用户看到什么：不是报错，是**沉默的分叉**——记忆卡、人物卡都在读 `relations.json`，可「分量怎么涨、档位怎么升」的规则只活在仓库外的 `~/.dsh/coreecho/scripts/qq-image-mcp/server.mjs` 里。
  1. 那份文件没有版本控制（同目录躺着几十个 `server.mjs.bak-*`，全是就地手改留下的）；
  2. 它没有任何测试；同一套阈值 `[0,5,12,22,40]`、同一条 `21 天衰减` 规则，在 `src/person-card.js` 里被我**照抄了第二份**——改一边，另一边不会跟着变；
  3. 写是「读 → 改内存 → 整份覆盖」，两个人同时调 `relation_update` 就会互相吃掉对方的改动。
- 复现步骤：把 `src/person-card.js` 的 `PERSON_TIER_THRESHOLDS` 改成别的值，人物卡显示的关系立刻跟写者不一致（这就是分叉的样子）。
- 影响面：涉及唯一一份「她怎么看我」的真源。读错=说话语气不对（不丢数据）；写坏=**整份档案被覆盖**（丢数据，关系得重新攒）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH desktop（node 24.12.0） |
| CoreEcho 版本 | 工作树 `feat/person-card`，从 `local` @ `300ab57` 起（`a1d98ae` 是 P0-a 的提交） |
| 安装方式 | junction：`%USERPROFILE%\.dsh\plugins\coreecho` → 仓库 `plugins/coreecho` |
| 其它相关版本 | MCP 服务 `~/.dsh/coreecho/scripts/qq-image-mcp/server.mjs`（4,812 行，PID 23484，不在仓库里）；档案实例 `~/.dsh/coreecho/characters/char-mw5te5m9/relations.json`（2,109 字节） |

## 根因

- 代码位置（搬之前的仓库外实现）：`server.mjs` 里 `TIER_THRESHOLDS`(4250)、`EVENT_POINTS`(4271)、`MAX_DAILY_GAIN/LOSS`(4272-4273)、`tierFromPoints`(4275)、`effectiveTier`(4282)、`ensurePoints`(4288)、`decayedPoints`(4300)、`pointsToday`(4316)、`relationFile`(4328)、`relationsLoad`(4340)、`relationsSave`(4347)、`emptyPerson`(4365)、`mergeProfile`(4384)、`describePerson`(4469)、`findPerson`(4504)；工具处理器 `relation_get`(2719)、`relation_update`(2735-2843)。
- 问题链条：规则写在**离数据最近的地方**（MCP 服务进程），而数据属于 CoreEcho 的角色目录 → 谁都能改这份文件，但只有那个进程知道规矩 → 为了在提示词里用同一份数据，CoreEcho 只能**再抄一份规则**（`src/person-card.js`）→ 两份规则各自演化；同时写路径没有锁、没有版本控制、没有测试。
- 为什么之前没发现：它一直「能用」——单人单进程时没人抢写，规则没改过，所以没人注意到「仓库外那份才是真的」。

## 完整逻辑（给用户看的那一遍）

- **链路**：
  - 唯一实现：`src/relations.js`（新）——常量、档位、衰减、事件语义、资料合并、展示文案，以及**读改写三件套**：`readRelations(file)`、`writeRelations(file,db)`、`updateRelations(file, mutate)`（拿锁 → 读 → 改 → 原子写）。
  - 读者：`src/person-card.js`（提示词用）与 `src/memory-card.js`（`affectL` 用档位算权重）。人物卡的档位/衰减现在是 `src/relations.js` 的**别名**，物理上不可能再抄第二份。
  - 写者（MCP 侧）：`~/.dsh/coreecho/scripts/qq-image-mcp/server.mjs` 只剩薄壳——`loadRelationLib()` 启动时 `import(<仓库>/src/relations.js)`，`relation_get`/`relation_update` 把活整段交给仓库模块。加载失败**不静默回退**，而是抛「关系档案模块没加载起来：…确认仓库在不在，或用 COREECHO_REPO 指到仓库根」——回退就等于又变回两套实现。
- **机制**：
  - 写锁：`<relations.json>.lock` 用 `fs.openSync(lock,'wx')` 原子创建；拿不到就忙等 25ms 重试，超过 `staleMs`(10s) 的残留锁直接接管（进程崩了不会把档案永久锁死）；超时抛 `relations 正被另一个写者占用（…）；等不到锁就先别改档案——硬写会整份覆盖别人的改动`。
  - 原子写：`tmp-<pid>-<now>` + `rename`，读者永远看不到半个文件。
  - 坏文件不吞：`readRelations()` 返回 `{db, warning}`，坏 JSON 原文件**不动**，调用方把 warning 带进回复（relation_get 末尾附「档案文件有毛病：…」）。
  - 语义逐条照搬（这是搬迁，不是重设计）：事件分值 `helped 3 / tender 2 / chat 1 / miss −1 / hurt −3 / boundary −5 / overset 0`，每天 `+3 / −6` 封顶，`chat` 一天一份，`overset` 一次升一档、一天一次、必须写原因，「自己人」要 `ownerApproved`、降档自动撤销授权，事件流只留 30 条，21 天没互动后每周 −1 份。
  - **两处照搬进来的既有毛病（没顺手改）**：① `chat` 的「离上次不到 4 小时不加分」永远轮不到——前一个分支「今天已经算过一次」先命中，跨天时新的一天又直接给分（`server.mjs:2770-2773` 原本如此）；② 注释写「连续 3 天拿满 +3，第四天起每天最多 +1」，代码里没有这段逻辑。搬迁守的是「行为不变」，要改是另一件事。
- **爆炸半径**：写者 1 个进程 × 读者 2 个模块（人物卡、记忆卡权重）× 档案是唯一真源；写坏=静默覆盖（3 分）。没碰密钥、不花钱；`relations.json` 会被改写，但路径、格式（`{version:1, people, groups}`）与字段完全不变，旧进程、旧备份都还能读。
- **取舍**：
  - A：把整个 `server.mjs`（4.6k 行）搬进仓库 → 否决：那是 MCP 服务进程与 OneBot 的胶水，跟记忆/关系无关，搬进来只会让仓库变重、责任变模糊。
  - B：保留仓库外那份逻辑，只是让 `src/person-card.js` 别再抄 → 否决：分叉还在，写还是没有锁。
  - C（选定）：**规则与读写搬进仓库，仓库外的文件退成薄壳**（只保留「当前角色是哪份档案」的路径解析与工具参数翻译）。代价：MCP 进程启动时多一次 `import`，仓库路径错了 `relation_*` 会明确报错（故意的）。
- **生效与重启**：仓库改动要合并回 `C:\Users\Muxi\coreecho`（已并入 `local` @ `085ece5`）；MCP 服务进程（PID 23484，父进程 `DeepSeek Harness.exe`）**必须重启**才会加载新壳——这个进程是 DSH 启动时拉起的，本机没有发现它会自己重新拉起（同类 MCP 子进程启动时间都与宿主同为 11:04），所以「重启」实际等于重启 DSH 桌面端。未重启前它仍按内存里的旧逻辑就地写，语义相同、格式相同，所以不紧急。桥接（PID 27012）不需要重启——它读的是 `src/person-card.js`，只改了取值来源。

## 修法

- 改了什么：
  - 新增 `src/relations.js`（412 行，纯逻辑 + 文件 IO，无其它依赖）：导出常量、`readRelations/writeRelations/updateRelations/acquireRelationsLock`、`applyRelationEvent`（一次事件的完整语义）、`mergePersonProfile`（幂等，`write:false` 表示没变化不落盘）、`describePerson`、`describeRelationsOverview`。
  - `src/person-card.js`：档位/衰减/标签全部改成 `src/relations.js` 的别名或薄包装（老档案只有 `counters.lastSeen` 时多一层兜底）；`loadRelations()` 走 `readRelations()`。
  - `~/.dsh/coreecho/scripts/qq-image-mcp/server.mjs`：删掉 `TIER_*/EVENT_POINTS/MAX_DAILY_*/tierFromPoints/effectiveTier/ensurePoints/decayedPoints/localDay/pointsToday/todayKey/emptyPerson/relationsLoad/relationsSave/describePerson/findPerson`（共约 170 行规则），换成加载器 + `relationsLib()` + `tierLabel()`；`relation_get`/`relation_update` 改为调用仓库模块；`mergeProfile` 改为 `await` 薄壳（资料卡写档案）；启动时 `await loadRelationLib()`。改前备份 `server.mjs.bak-personcard-20261118-130817`。
  - 新增 `scripts/test-relations.mjs`（27 个用例，含写锁竞争、残留锁接管、原子写无残渣、坏 JSON 不动原文件、幂等不重写）；注册进 `scripts/test-audit.mjs` 与 `package.json`（`npm run test:relations`）。
- 为什么选这个方案：让**最少的人**有写权限——规则、锁、原子写、测试都在仓库里；仓库外那个进程退化成「找文件 + 翻译参数」，它坏掉的后果从「档案被覆盖」降级成「工具报错」。
- 回滚方式：`git revert` 本次提交 + 恢复 `server.mjs.bak-personcard-20261118-130817`（那份壳是旧逻辑的完整副本）；档案格式没动，回滚不需要迁移数据。

## 验证

- 自动化：`npm run test:relations`（27/27）、`npm run test:person-card`（21/21）、`npm run test:person-card-wiring`（通过）、`npm run test:audit`（**146/156**；基线 144/153，差集为 `test-stickers.mjs`——它读被 `.gitignore:7` 排除的 `config.json`，新工作树没有，属环境差异）。
- 失败路径：
  - 仓库不在 / 模块加载不起 → `relation_*` 报「关系档案模块没加载起来：<路径>（<原因>）。确认仓库在不在，或用 COREECHO_REPO 指到仓库根，再重启这个 MCP 服务」（不静默降级）；
  - 别人正拿着锁 → `relations 正被另一个写者占用（…）；等不到锁就先别改档案——硬写会整份覆盖别人的改动`；
  - `relations.json` 坏成非法 JSON → `readRelations` 返回空档案 + warning，原文件一行不动，回复里附「档案文件有毛病：…」；
  - 没给 uin 也没记过名字 → `要记谁？给我 QQ 号（或 group:群号）…`，不建空记录。
- 手工/集成验证（贴关键输出）：`node --check` 通过；薄壳里已不存在任何规则常量（`Select-String` 查 `TIER_LABELS|EVENT_POINTS|MAX_DAILY|relationsLoad|relationsSave|findPerson|todayKey|emptyPerson` 无命中）；真实档案只读探针（`readRelations` + `describePerson`）输出与搬迁前逐字一致（主人 40 份/自己人、Daleth 5 份/眼熟）。
- 合并后（`local` @ `085ece5`）在 live 树复核：`node scripts/test-relations.mjs` = 27/27、`node scripts/test-person-card.mjs` = 21/21、`node scripts/test-person-card-wiring.mjs` = all assertions passed；按薄壳**逐字**复刻的加载表达式（`pathToFileURL(path.join(COREECHO_REPO || ~/coreecho, 'src/relations.js'))`）在 live 树里 import 得到全部 10 个所需导出，`relationFile()` 解析到 `…\char-mw5te5m9\relations.json`（与搬迁前同一个文件），只读一遍后 mtime 未变。
- 重启后怎么确认薄壳真的生效（**给主人的一步**）：重启 MCP 服务后，日志 `~/.dsh/coreecho/logs/qq-image-mcp.log` 会多一行「关系档案模块已加载：C:\Users\Muxi\coreecho\src\relations.js」；再让我调一次 `relation_get`（不带参数）应打印人际档案概览。日志里若出现「没加载起来：…」就是仓库路径/模块有问题，`relation_*` 会拒绝工作（故意的）。
- 没验证到的部分：**没有在真实 QQ 里调一次 `relation_update` 验证薄壳整条链路**（需要一条真实关系事件，未做）；MCP 进程重启后 `relation_*` 是否立刻可用，要等重启完再看。

## 遗留 / 后续

- 需要补的测试：薄壳本身的「模块加载失败 → 工具报错文案」没有自动化用例（它是仓库外文件，测试跑不到）；`relation_update` 的端到端要在真实 QQ 里各事件打一遍。
- 需要改的文档：`docs/guides/PERSON_CARD.md` §1（写者归属）已更新；MCP 服务的部署事实（它不在仓库里）应写进 `docs/guides/` 的运维篇。
- 下一步：**P1 本地召回评测集**（case → 期望命中，跑 hit@k/MRR，接入测试口令）；之后 P0-b（衰减按人分档 + 面板改称呼/挪分量）、P2（注入可观测 + 待审隔离区）、P3（检索短 TTL 缓存 + revision 失效）。
