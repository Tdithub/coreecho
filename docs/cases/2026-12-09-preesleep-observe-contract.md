# 沉睡前观察窗：三处各写一套 300000 + 被拒计数不落盘

## 现象

- 用户看到什么（原话尽量保留）：
  - 「完成了再接上」之前的批次里定下的三条契约，落地时只做了 `judgeRest` 判据本身，**没有接线**。
  - 真机上表现为：设置潜水被拦一次之后，计数 `+1` 但没有落盘；桥接一重启就回到「永远等不到第二次拒绝」的状态。
  - `npm run test:golden-wake` 6 个场景全红，而且漂移里出现**真实日记、真实房间路径**（`C:\Users\Muxi\.dsh\coreecho\home\char-...`）——夹具本该是隔离的。
- 复现步骤：
  1. `node scripts/golden-wake.mjs`（HEAD 即可，不需要任何本地改动）
  2. 观察 `-`/`+` 两侧：`+` 侧出现 2026-12-08 的真实日记与真实主目录路径
  3. 对 `mark-read` 连打两次：第一次被拒后杀进程重启，第二次仍然只 +1（计数没跨进程存活）
- 影响面：只影响「设置潜水/收尾」这条路径的等待时长判定；不丢用户数据、不碰密钥、不花钱。可随时回滚（纯提示词与判据口径）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 10.0.26200 / DSH 桌面版（`http://127.0.0.1:52387`） |
| CoreEcho 版本 | 未发布（dev 线，`main@ca9e7de`） |
| 安装方式 | git |
| 其它相关版本 | Node v24.12.0 |

## 根因

- 代码位置（文件:行）：
  - `core/wake-rhythm.js:302-338` —— `DEFAULT_CONVERSATION_END` + `detectConversationClose` + `judgeRest`，**唯一判据**，`observeMs` 由它给。
  - `src/bridge.js:9009` 原 `preSleepWaitBlockedV2` 自己读 `w.preSleepWaitMs`；`src/bridge.js:13369` 提示词渲染又读一次；`plugins/coreecho-plus/lib/routes-socialv2-session.js:643` 与 `.../routes-socialv2-wait.js:228` 各再算一次 —— **同一个 300000 写了四遍**。
  - `plugins/coreecho-plus/lib/routes-socialv2-session.js:648` / `:812`：`st.rejectedStreak = (Number(st.rejectedStreak) || 0) + 1;` 之后**没有** `saveSocialV2State()`。
  - `src/bridge.js:332`（`CHARACTER_ROOT_FOR_DIGEST`）与 `:409`（`ROOM_DIR`）：直接 `os.homedir()`。
- 问题链条（为什么会导致上面的现象）：
  1. 时长有四个来源 → 改一处忘三处，`core` 判据给的 `observeMs` 被下游覆盖，测试也测不到真正的口径。
  2. 计数只活在内存里 → 桥接重启（`start.bat` 的 `:loop` 会在退出后 5 秒重拉）后归零，「连续被拒两次」永远走不到。
  3. `os.homedir()` 读的是**进程环境**，而 `scripts/audit-bridge-harness.mjs` 只能注入一个伪造的 `process` 对象（`:300` 设 `DSH_HOME` / `USERPROFILE`）——伪造不了 `os.homedir()`，于是真实主目录漏进夹具。
- 为什么之前没发现（测试盲区）：
  - 判据有单测，但**接线**没有端到端断言；`judgeRest` 全绿而提示词里还是 300000。
  - 计数落盘同理：只测了 `judgeRest({ rejectedStreak: 2 })` 的纯函数分支。
  - 隔离问题被 `golden-wake` 的「六个场景都漂」掩盖成「基线过期」，没人去看漂的是什么。

## 完整逻辑（给用户看的那一遍）

- **链路**：`core/wake-rhythm.js`（判据）→ `src/bridge.js` 的 `preSleepRestV2`（唯一取数口）→ 三个消费方（唤醒提示词 / 收尾提醒 / 两条 HTTP 路由）→ `state/social-v2.json`（`rejectedStreak` 落盘）。上游是「最近一条非自己发的消息」，下游是提示词文本与 400 响应体里的 `preSleepWaitMs`。
- **机制**：不是「哪行写错了」，而是**判据与口径分离**——`judgeRest` 早就把「什么时候可以休息」算清楚了，但渲染层各自重算了时长，等于把契约当注释。计数则是「内存里 +1，持久化漏了」，而持久化函数 `saveSocialV2State` 本身**已经**会写 `rejectedStreak`（`src/bridge.js:9335`），只差一次调用。
- **爆炸半径**：1 个进程 × 4 个读者 × 静默 1（口径不一致时是静默错误，不报错）= 4 分；不碰用户数据 / 密钥 / 花钱。
- **取舍**：备选 A 是「在每个消费点各自读配置」——就是现状，也是漂移来源；备选 B 是「让 `judgeRest` 直接返回字符串」——把文案塞进 core，污染判据层。选了「core 只给数、`preSleepRestV2` 一处转译」，理由是 core 保持可单测的纯函数，文案留在桥接。
- **生效与重启**：`src/bridge.js` 与 `plugins/**` 都是启动时 require，**必须重启桥接**；本次已重启（新 PID 50552，`state/bridge.log` 00:36:43 起有 SnowLuma 连接与 reserved2 模式行）。

## 修法

- 改了什么（关键片段）：
  - 新增唯一取数口（`src/bridge.js:8995`）：
    `function preSleepRestV2(st)` → 取 `st.recentMessages` 里最后一条非 `isSelf` 的 `tail||plain||text`，调 `judgeRest({ text, rejectedStreak: Number(st?.rejectedStreak) || 0, config: { observeMs: Number(w.preSleepWaitMs) || 300000, observeMsAfterClose: Number(w.preSleepWaitMsAfterClose) || 0 } })`。
  - 四个消费方改读 `preSleepRestV2(st).observeMs`；提示词三元：`canRest` 时输出「这次不必等观察窗」（对方已收尾 / 连着被拒 `reason`），否则保留原文。
  - 计数 `+1` 后补 `saveSocialV2State()`；**收尾成功时清零**（否则凭一次旧账永远免等观察窗）。
  - `src/bridge.js:332` / `:409` 改 `process.env.USERPROFILE || process.env.HOME || os.homedir()`（与 `:4507` 既有写法一致）。
- 为什么选这个方案（有没有更简单的？为什么没选）：
  - 更简单的做法是「只把三处的 300000 换成常量」——治不了「下次再有人加一处」；集中在 `preSleepRestV2` 才有单点可测。
  - 环境变量优先而不是改成 `DSH_HOME`：`DSH_HOME` 在夹具里是 `temp/dsh`，而角色根在 `temp/home/.dsh` 下，指错会**静默全空**（覆盖率归零，比报错更难查）。
- 回滚方式：`git revert` 单提交即可；无数据迁移、无 schema 变更（`rejectedStreak` 字段本来就在，只是从「有时写」变「当场写」）。

## 验证

- 自动化：`npm run test:audit`、`node scripts/test-audit-regressions.mjs`、新 `npm run test:pree-sleep`（9 + 4 项）、`node scripts/golden-wake.mjs`（6 场景逐字一致）、`test-token-economy` / `test-reply-wait` / `test-v2-wait` / `test-closure-wiring` / `test-preset-prompt` / `test-reply-ledger` / `test-core-service-wiring` / `test-qq-preset-contract` / `test-memory-card-wiring` / `test-core-line` 全绿（13/13）。
- 失败路径（用户看到什么 / 下一步 / 失败分支断言）：
  - 被拦：`400` + `code: 'PRE_SLEEP_WAIT_REQUIRED'` + `nextStep: 'qq_wait_for_messages'` + `preSleepWaitMs`（新增断言，钉住这三个字段非空）。
  - 落盘：`state/social-v2.json` 里 `conversations['group:456'].rejectedStreak` 当场为 1 / 2，清零后为 0（**真读盘**断言，不是读内存）。
- 手工/集成验证（贴关键输出）：
  - 重启前先证明不是本次引入：把我的改动 `git checkout --` 掉，HEAD 上 `golden-wake` 仍 6 红 → 属既有漂移。
  - 修完后 `node scripts/golden-wake.mjs` → `✓ 行为黄金样本通过（6 场景逐字一致）`。
  - 桥接重启：`lock = 50552`，`00:36:43 SnowLuma 已连接`、`00:36:44 DSH 已就绪（模式: reserved2）`、`恢复有限睡眠定时器`；`mcp__snowluma-host__snowluma_status` → `online: true, nickname: 蓝色小鲸鱼`；实例数 1（双实例会互抢消息）。
- **真机 5 分钟实测（2026-12-09 01:03→01:08，活桥接 127.0.0.1:3100，`private:2021116102`）**：
  - 令牌坑：一开始读 `~/.dsh/coreecho/config.json` 的 `consoleToken` → 全是 401；**桥接实际加载的是仓库根 `config.json`**（`consoleToken` 32 位，那份是 v1 形态的配置），换成它才通。
  - `unread` 200（`unreadCount:0`、`readThroughSeq:3412`）→ `wait` 200：`elapsedMs: 300022`、`waitedMs: 300004`、`preSleepWaitMs: 300000`、**`preSleepWaitSatisfied: true`**、`arrived:false`、`newMessages:0` → 状态文件 `preSleepWaitSatisfiedAt` 落上 → `mark-read` 200（`markedCount:0`，没误标任何消息）、`rejectedStreak` 保持 0。
  - 反证（同一条链路，`timeoutMs=3000`）：`preSleepWaitSatisfied:false`、`preSleepWaitSatisfiedAt` 仍是 0 —— 说明这个标志**只由「真等满 observeMs」置位**，不是随便等一下就置。
- 仍未验证的部分（老实写）：① 400 拦截面没在真机触发 —— 它要求「最近 5 分钟内有对方消息」，当时五个会话最近的一条也在 51 分钟前，自然不拦；这条目前只由 `test-preesleep-reject.mjs` 的夹具钉着。② `rejectedStreak` 的**跨进程**语义用「真读盘 + 重启后仍在」近似，没有做「被拦 → 杀进程 → 重启 → 第二次被拦即放行」的完整端到端。

## 遗留 / 后续

- 需要补的测试：`with-memory` 之外的 core 场景（`core-shadow` / `core-off`）现在共用同一份基线，若将来 CORE 段再变，仍会六个场景一起红——可考虑按段拆分基线。
- 需要改的文档：`docs/guides/12-LESSONS-ARCHITECTURE.md` 可补一条「**夹具只能伪造 `process.env`，伪造不了 `os.homedir()`**」——这已经是第二次踩（12-05 那次是 `DSH_HOME` 只桩了一半）。
- 同类待查：`src/bridge.js:8011` 的 `DESCRIBE_KEY_FILE` 仍直连 `os.homedir()`，读的是真实凭据文件（不影响提示词，但同样是隔离盲区）。
