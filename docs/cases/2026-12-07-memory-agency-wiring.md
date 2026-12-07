# 2026-12-07 记忆自主权接线（keep / letGo / 盘点 + 掉层提示）+ P0 认知链闭环

> 本轮是「core 函数已备好，只差调用」的接线会话：P0 三条（认知结论消费、主动搭话走 cognize、
> 搭话反馈成好感 delta）＋ 3b/3c（掉层提示进认知块、三操作入口）＋ P2 注释/审计判定。

## 现象

- 用户提的九条待办里，前三条与 3b/3c 都属于「函数写完了没人调」：
  - `cognition-line` 不消费 `cognize` 的 `out.conclusion`；
  - 主动搭话走 `selectPurpose → 直接发`，绕过了 `cognizeOutreach`；
  - 搭话没有反馈回路，好感（liking）永远只有被动衰减；
  - `keepMemoryRecord` / `letGoMemoryRecord` / `stageInventory` / `demotionNotices` 生产代码零调用。
- 影响面：用户可见行为不变（认知块默认 shadow），但**她自己的记忆处置权**完全没有入口；
  且 `liking` 一边被 `cognize` 感知、一边不参与检索偏置（行为分裂）。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH `0.2.1-rc.5` |
| CoreEcho 版本 | 工作区 `dev` 线（未发布） |
| 安装方式 | git（主工作区直接改，见文末「遗留」） |
| 其它 | core rev `20261207-v17` → `20261208-v1` |

## 根因

- **进程所有权**：记忆卡的唯一写者是 **DSH 插件进程**（`plugins/coreecho/lib/index.js` 的
  `startMemoryCardTimer` → `runMemoryCardMaintenance`，60 秒一跳）；桥接进程只读卡 + 追加 inbox。
  所以任何「写卡」的入口都必须落在插件进程里，桥接只能读/传话。
- **返回值断链**：`core/memory-card.js:5819 refreshMemoryStages` 内部算了 `demotionNotices`，
  但 `maintainMemoryCard` 的返回值没把它带出去（`{changed, promoted, demoted, notices, counts}`
  只到 `stageStamp` 为止），于是「掉层那一刻」在插件/桥接两侧都看不见。
- **跨层 import 约束**：`scripts/test-core-rev-sync.mjs` 禁止插件直连 `src/memory-*.js`
  （那两个是已迁 core 的 shim），必须走 `core/index.js` 门面；而门面当时没有导出
  `keepMemoryRecord` / `letGoMemoryRecord` / `stageInventory`。
- **模型没有写卡工具**：她（QQ 侧模型）手上只有 `qq_*` MCP 工具，没有任何「记住/放下」工具，
  所以「自主权」只能落在 act 通道（面板 / HTTP）上，这是本轮的**已知边界**，不是遗漏。

## 完整逻辑（给用户看的那一遍）

- **链路**
  - 认知块：`src/bridge.js:13246 cognitionPromptLine` → `src/bridge/cognition-line.js`
    `cognitionPromptLine`（读卡 + 心境 + 人格立场 → `cognize`）→ `cognitionPromptBlock` 拼一行文字
    → 注入 prompt。
  - 掉层提示：插件 `runMemoryCardMaintenance` 拿到 `before`（维护前卡）和 `result.card`（维护后卡）
    → `diffStageDemotions` 按同 id 比 `stageOf` → 写 `<记忆卡目录>/stage-demotions.json`
    → 桥接 `readStageDemotions()`（按 mtime 缓存）→ 认知块「正在变模糊：…」。
  - 自主权：`applyMemoryCardAction(action, payload)`（插件进程，`serialize` 串行）
    → 核心纯函数 `keepMemoryRecord` / `letGoMemoryRecord` / `stageInventory`
    → `saveMemoryCardOutputs` + `saveFullMemoryCard` 落盘 → 清 `promptCache`。
  - HTTP：`plugins/coreecho/lib/index.js:1821` 的 action 白名单放行 `keep` / `let-go` / `inventory`；
    盘点原样返回清单（不塞整份快照）。
- **机制（为什么这样切）**
  - 掉层快照走**文件**而不是走函数返回值：维护跑在插件进程、认知块跑在桥接进程，中间只有文件系统；
    落盘一份 JSON 是唯一不需要改跨进程协议的办法。
  - 插件能自己复算 `diffStageDemotions` 是因为它手上有维护前/后两张卡——**不用改 core**，
    因此本轮 core 逻辑零改动（只加门面导出），`demotionNotices` 仍然是 core 的单一真源口径
    （只有往下掉才提示、一条 40 字、最多 8 条）。
  - `cognize` 的 `purpose` 形参与 `purposeState`（主动搭话目的）是两个枚举，日志里都叫「[目的]」，
    这轮在 `src/bridge.js:2246` 上方写清了两种含义（P2-8）。
- **爆炸半径**：2 个进程（桥接 / 插件宿主）× 读者（prompt 组装、面板、HTTP 路由、记忆维护）
  × 静默=3 → 属于「错了不会报错、只是她记得的东西不对」，所以每条新增路径都配了断言。
  不碰密钥、不花钱；碰用户记忆数据（keep/letGo 会改 weight/stage/letGoAt），但都是**可逆**的
  （keep 只加 W 与 keepCount；letGo 只降层，记录仍在卡里）。
- **取舍**
  - A（选）：插件侧 diff + 快照文件 → 零 core 改动、零跨进程协议、回滚=删文件；
  - B：改 `maintainMemoryCard` 把 notices 上传出 → 语义最正，但要全仓 bump rev 且依赖 runtime 透传；
  - C：桥接自己按阈值预判「快掉层」→ 会与 core 口径漂移（两个真源），弃。
  - 自主权走 act 通道（A）而不是新造 MCP 工具（B）：工具面要动 snowluma 侧，收益/成本不划算。
- **生效与重启**：改了插件 lib + core 门面 → 必须
  1) `plugin_manager set_plugin coreecho`（关再开）重载插件；
  2) 重启桥接（`src/bridge.js` 是桥接进程的入口）。
  **只重启桥接不够**：记忆维护与 act 通道都在插件进程里。

## 修法

- `core/index.js`：门面新增 `keepMemoryRecord` / `letGoMemoryRecord` / `refreshMemoryStages` +
  整个 `memory-stage` 段的纯函数与常量（`resolveStage` / `stageInventory` / `stageOf` / `demotionNotices` …）。
- `plugins/coreecho/lib/memory-card.js`：
  - 顶部改走门面 import；
  - 新增 `diffStageDemotions(before, after)` 与 `stageCountsOf(card)`；
  - 维护成功后写 `stage-demotions.json`（失败挂 `result.stageNoticesError`，不静默）；
  - `applyMemoryCardAction` 新增 `keep` / `let-go` / `inventory`（找不到记录 → `code:'MEMORY_NOT_FOUND'` + hint）。
- `plugins/coreecho/lib/index.js`：HTTP action 白名单 + 盘点直出。
- `src/bridge/cognition-line.js`：`cognitionPromptBlock` 吃 `opt.stage`（`一直记得：` / `正在变模糊：`），
  影子记录新增 `stage` 字段；开关 `memoryCard.stage.aware === false` 可整块关掉。
- `src/bridge.js`：`readStageDemotions()`（mtime+size 缓存，读不到返回 null）+ 把 `stageInventory` 注入
  `createCognitionLine`；`purpose-two-senses` 注释。
- `scripts/audit-bridge-harness.mjs`：新增 `...memoryStage` 注入（VM harness 会剥掉顶层 import，
  漏注入就是 `stageInventory` ReferenceError）。
- `scripts/test-core-boundary.mjs`：门面快照显式收录新导出（这个测试故意「不许多出来」）。
- rev：`node scripts/bump-rev.mjs 20261208-v1`（103 文件 351 处），补测试后再 bump 到 `20261208-v2`。
- 自查抓到的一个真 bug：`diffStageDemotions` 里 `if (notices.length >= maxItems) break;` 会**提前结束循环**，
  把后面记录的 `counts` 一起截断（层数与提示条数就此对不上）。改成 `continue`，并用
  `scripts/test-memory-stage-demotions.mjs` 钉住「提示受 maxItems 限制、counts 必须统计全部记录」。

## 验证

- 自动化（本机实跑，2026-12-07 23:0x，rev `20261208-v2`）：
  - `npm run test:audit` → **300/313 passed，0 failed**（exit 0），13 条按环境跳过（全是 `COREECHO_LIVE` 闸门 /
    playwright 缺失 / 需要活的 3100 控制台）。
  - `scripts/test-memory-stage-demotions.mjs` 6 组全过（真实调用 `diffStageDemotions` / `stageCountsOf`，
    含「counts 不随 maxItems 截断」这条回归）。
  - `scripts/test-cognition-line.mjs` 20/20（新增 4 条 stage 用例）。
  - `scripts/test-memory-card-act.mjs` ✅（新增 12 条接线断言：keep/let-go/inventory/demotions/路由/harness）。
  - `scripts/test-core-boundary.mjs` 8 节全过；`scripts/test-core-rev-sync.mjs` ✅（rev 全仓 20261208-v2）。
  - `scripts/test-purpose-wiring.mjs` + `test-purpose-engine.mjs` ✅（P0-2/P0-3 的接线与反馈）。
- 失败路径：keep/let-go 找不到记录 → `{ok:false, code:'MEMORY_NOT_FOUND', error, hint}`；
  快照写失败 → `result.stageNoticesError`；读快照失败 → 认知块少一段（不抛）。
- 没验证到的：真机上「她看到掉层提示后主动 keep」没有端到端证据——**因为模型没有写卡工具**，
  入口只在面板/HTTP 上（见遗留）。也没有做 60 秒维护 + 桥接并跑的联调（要重启两个进程）。

### 2026-12-08 02:59 提交与推送（手机侧批复后重拆）

- 手机侧批复：门面 13 行 ✅、拆分 ✅（但顺序改为 **rev 先行**：否则 feat 提交点上全仓 rev 分裂、
  `test-core-rev-sync` 会挂；门面变了不 bump 也会让宿主模块缓存不失效，`#156` 同款）、core 细审不需要（11 个纯 rev + 门面出口）。
- 落地两条：`20bb238` chore(rev) 103 文件 +348/−348（相对 `af0c4ef` 除 rev 行外 0 行）；
  `d26e921` feat(memory) 18 文件 +868/−129（`core/index.js` 恰好 11 行门面）。
- 恒等式：`git diff d26e921 c0af0d7` = **空** → 推送的树就是那个跑过 300/313 审计的树。
- 已 `git push origin main`（`af0c4ef..d26e921`，fast-forward），`origin/main == HEAD`，left-right `0 0`。
- 行尾：`cases/README.md`、`test-purpose-engine.mjs` 与本文档转 LF；`salience-to-core.md` / `scene-gate-shadow-sampling.md`
  内容与 blob 一致，无需提交；10 个 `.bat` 的 CRLF 由 `.gitattributes` 规定（`eol=crlf`），保持不动。

### 2026-12-08 01:58 真机生效记录（用户拍板「现在就重启生效」）

- **桥接侧（已生效）**：`powershell -File scripts\stop-qq-bot.ps1` → 以 supervisor 同款方式
  `Start-Process node src/bridge.js`（cwd=仓库，hidden）。新 pid `50292`，01:57:55 起监听 3100。
  `state/bridge.log` 实证：
  - `01:57:56 [搭话]/[目的] 已启动`；`01:57:57 [目的] 已用当前人格卡/记忆卡生成 28 个目标假设（未投递）`
    （= 新 `runPurposeOnce` 里 `cognizeOutreach` 参与了）；
  - `01:58:10 [core] 决策块 chars=70 key=group:616202223`；`01:58:11 [cognition] 认知块 chars=58 … reason=backlog`
    （= 认知块仍在正常注入，没有因为新依赖抛错）。
- **插件侧（未生效，需重启 DSH）**：`plugin_manager set_plugin include:coreecho` 关→开返回
  `application: "restart-required"`、`restartReason: "unmanaged-plugin"`（这条链路跑到插件列表外，
  热重载不覆盖）。`cordis.patch.yml` 关开一圈后**没有残留 coreecho 覆盖行**（不会把插件关死）。
  真源是 junction：`~/.dsh/plugins/coreecho` → `C:\Users\Muxi\coreecho\plugins\coreecho`，
  所以重启 DSH 后加载的就是已提交代码。
- **liking**：查真实配置 `~/.dsh/coreecho/config.json`，`memoryCard.liking.enabled` 与
  `memoryCard.core.liking.enabled` **早就是 true**（上一批已点火），无需再改；剩下「检索不按好感偏置」
  不是开关而是设计缺口（`src/bridge.js` 里 `likingCfg` 只喂 `cognize`，召回/重排链没消费它）→ 归下轮。

## 遗留 / 后续

- **她的对话内入口**：要让她在 QQ 里直接说「留住这条 / 放下这条」，需要一个工具（MCP 或
  桥接指令解析）→ 未做，属下一轮。
- **P1-4 `liking.enabled` 灰度点火**：用户已拍板「直接点火」，但落地时查配置发现两处**本来就是 true**（上一批就点了）；真正没接的是「召回/重排按好感偏置」，属设计缺口，另开一轮。
- **P1-5 `V_cur` 持久化归属**：已确认现状=记忆卡 `moodValence` 字段、唯一写者是插件维护
  （`mood-valence.js` 的 `applyMoodValence`，`[localpatch:mood-single-writer]`），桥接只写 inbox
  事件。本轮未改，判定为「已定归宿主=插件进程」。
- **P2-7 `src/bridge.js` 拆分**：现在 16.3k 行，仍在同一进程；本轮只加模块化入口（认知线已是注入式），
  未做物理拆分。
- **P2-9 审计的 4 条环境失败**：本轮实跑 cua（12 tools）✅、mcp-servers-stdio（全部 MCP 接入正常）✅、
  embedding 系列全部 ✅、plus-bundle 无失败项 → 判定为「环境/进程没起来」而非代码缺陷，现环境全绿。
- **工作区纪律**：本轮改动落在**主工作区 `main` 分支**（本地没有 `dev`，只有 `main` / `origin/main` /
  `backup-local-1812`；开工前 114 个脏文件经脚本核验**全部属本轮**——要么在白名单里，要么 diff 只有 `?rev=`），
  已提交为 `215bb9e`（114 文件 +1006/−362）。

## 接续 2026-12-08：掉层观测接成事件流 + 四层分层点火

**现象**：3b 的掉层提示只能显示「上一轮快照」——每 60 秒维护一次覆盖一份 JSON，她掉过什么、掉了多少次、
第一波历史欠账和第二天稳态的差别全被下一次覆盖冲掉；而且插件侧是拿「维护前/维护后两张卡」自己 diff，
拿不到 core 的 `reason`（沉默降级 / W 跌破滞回线 / 沉没 / 归档，四条规则四种含义）。

**根因**：`refreshMemoryStages` 内部已经用 `demotionNotices` 产出了带 reason 的明细
（`{id,gist,from,to,reason,weight}`），但 `maintainMemoryCard` 的返回值 `stage` 段只放数字
（changed/promoted/demoted/counts），明细被就地丢弃；插件只好复算，口径就分叉了。

**修法**（三处，缺一不可）：
1. `core/memory-card.js` 维护返回值 `stage` 段加 `notices: stageStamp.notices ?? []`（一行 + 注释）——明细有了唯一出口；
2. 插件 `plugins/coreecho/lib/memory-card.js`：优先吃 `result.stage.notices`，落 `stage-demotions.jsonl`
   （append-only、一条事件一行、字段 `{v,at,id,gist,from,to,reason,weight}`、1MB 滚动 `.1`、0600、写失败只 warn）；
   只有 core 还是旧模块缓存（拿不到 notices）时才退回 `diffStageDemotions`，并把 reason 标 `unknown`——不装懂；
3. 桥接 `src/bridge.js#readStageDemotions` 改读 jsonl 尾部 64KB、取最近 8 条（不把整份历史读进内存）。

**爆炸半径**：core 改一行 → 必须全仓 bump `?rev=`（103 文件/351 处，`20261208-v3`），否则宿主模块缓存
/插件热重载会拿旧 core；插件侧写文件失败不影响维护主流程（观察档），错误挂 `result.stageNoticesError`；
桥接读不到就返回 null，认知块少一段，绝不阻塞唤醒。不碰用户数据（只追加观测文件）。

**取舍**：A) core 放 notices（选它）——单一事实源，reason 不用猜，代价是一次全仓 rev bump；
B) 插件按 from→to 反推 reason（`long→staging`=silence、`staging→quantum`=sink…）——省一次 bump，
但规则一改就悄悄错，且永远说不出 `w<downW` 和 `silence` 的区别，拒绝。

**验证**：
- `node scripts/test-memory-stage-demotions.mjs` → 7 组全过（新增第 7 组：`refreshMemoryStages` 开启时
  `notices[0].reason === 'sink'`、写回 `stage`；关闭时不动 `stage`、不给提示）；
- `node scripts/test-memory-card-act.mjs` → 钉住「优先吃 notices / 落 jsonl / 带 reason / 必须 append」；
- `node scripts/test-core-rev-sync.mjs` → 全仓同值 `20261208-v3`；
- `npm run test:audit` → 299/313 passed、13 条环境跳过、**1 条既有失败**（`test-memory-card-throttle.mjs`
  「跨日刷新不应伪报记忆内容变更」——已 `git stash` 在 HEAD 上复现，与本次改动无关，另案）。

**回滚**：`memoryCard.stage.enabled=false` 即退回旧行为（不写 stage、不产 notices、认知块少两段）；
代码侧 revert 本提交即可，jsonl 观测文件留着无害。

**残余**：① 第一波 demotions 会集中（历史欠账一次结算），第三天才能判断是否稳定；
② 她的对话内「留住/放下」工具仍未接（模型侧没有写卡工具，现在只有面板/HTTP 入口）；
③ throttle 那条既有失败待查。
