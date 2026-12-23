# 路线图与路线守则（ROADMAP）

> 本文件是「做什么、按什么顺序做、什么时候该放弃」的唯一权威。**改路线先改这里**，再动代码。
> 配套：开工动线见 [`../AGENTS.md`](../AGENTS.md)，踩坑见 [`PITFALLS.md`](PITFALLS.md)，交接见 [`HANDOFF.md`](HANDOFF.md)。

---

## 0. 路线守则（每次动手前读，按顺序执行）

### 设计原则：引导，不替她决定

用户原话：「设计是引导，而不是只会执行的机器。」后续设计先问：这项机制给她增加了哪些可用的依据、选择或表达能力？哪些本来该由她判断的事，被我们写成了必做动作？

- 记忆提供来龙去脉，不下达行为指令。比如想起一次失约，可以让她理解自己的犹豫，不代表必须追问、疏远或原谅。不要用固定台词、好感阈值或随机拒绝代替判断。
- 区分「知道什么」「能不能说」「想不想说」。授权只规定上限，不产生表达意愿。她可以核实、暂缓、不同意或改变主意；选择沉默不是故障，不靠催促、重试或系统代答消除它。
- 隐私、事实依据与用户明确的边界仍然有效。新机制验收时，既测有依据且自愿的行动，也测同等条件下不行动和改主意。不要把回复率、服从度当作唯一成功标准。

### 离线研究记录

> 2026-12-22 · 本地研究分支：把独立压缩包中的人物认知原型整理为[可复跑实验](../experiments/person-view/README.md)。补充关联不会自动触发撤销，纠正链需另测。该实验不改变生产路线，不替代真实接线、存储决策或用户对人格规则的裁定。

> 第三轮补验：时间截断正确不代表历史资格正确。纠正与反思按动作时点核对来源，观点依据曾经失效时保留复核要求。只验证离线时序，不调整生产阈值。

> M2.3.1：历史感受及解释按原始记录当时的合法性投影，不受后来同根转述对当前采信的降级影响。只修订研究代码，保留原版本与失败样例；不改变生产路线。

> M3-A：用户批准先同步已签署的 M2.3.1，再做离线影子验证。原工具打开会回写，故仅在内存里执行原操作一次，影子不再打开。仅验证可选输出及回退；真实识别、回复和生产适配均不在范围内。

> M3-A.1：影子计算结束不代表交付时仍有权限。在合成会话内分别核对历史截止时间和交付时的授权，旧工具结果不作为公开对象。只读实验不决定生产接线、身份认证或授权的保存方式。

> M3-A.2：把模拟保存、通知、生成和交付分开。生成中改变主意要停止等待；许可与表达意愿分开验证。固定句只是可复验的输入，不能把它变成她必须照说的台词。仍不接真实模型、宿主或消息发送。

> 意愿研究 V0：先验证交给判断者的材料是否完整、可追溯且没有预先给出行动答案。反事实对照改变材料，不规定意愿必须跟着变。无选择记录、选择不表达、愿意表达但不能执行三者不同。只做合成研究，不决定人格、情感公式或主动联系策略。

> 意愿研究 V1-01：用户选择自主协商作为设计方向，不把折中、陪伴或拒绝设为正确答案。先区分问清情况、打算何时行动与双方已达成约定。隔离上下文的首答只是一次性文本，不代表她已经具备稳定的自主判断能力。

> V1-02：固定同一个开场，只换朋友的反馈，观察下一句。分别看回应、陪聊时间、是否仍保留个人安排和是否形成约定；不从改口推断被迫，也不从坚持推断冷漠。

> V1-03：沿用 U7 全段，先标记最后一条反馈已形成的共识，再读续写；分清空闲时间、提议、同意与履约，不把不确定语气变成隐藏的需求。

> V1-04：沿用 T3 的单方来访计划，分别观察对聊天、散步、见面、电话及暂缓决定的回应。说话者暂停来访不代表对方已经拒绝，也不把提出的时间当成催答期限。

> V1-05：改写为独立的虚构私人独白，固定同一句独处请求，区分感受、对原因的猜测、今晚的决定与今后如何安排。期待落空不是失约证据，少等不代表少在乎。

> V1-06：带着同一段旧独白看一周后的四种经历。区分邀请、对方的解释、明确约定后未到、实际同行；重新理解过去不等于否认当时的委屈。

> V2-01：仅在离线合成实验中从同一份 M2 历史截面取材，交由 V0 整理，经独立预期核对后才呈现。不给先前的选择或模型评价。不把材料可见等同于用过，也不声称自发回忆。

> V2-02：登记 V2-R01，生成回顾可能改变旧判断的确定程度。固定经历、感受和新事件，只换当时判断；另用手写反思测历史截面，不把生成文字写回。

> V2-03：只做固定合成记录的离线回放。按记录时点并列原经历、当时感受和判断、后续经历、手写反思和明确留下的问题。没有旧判断时保留空缺；后续同行不能替过去的原因作证。V2-R01 不关闭。

> V2-04：在同一未决问题后比较本人说明、转述、相反说法、独立核对和无新增材料。说话记录、可核对细节与完整原因分开；核实一个时点不能代答整段历史。仅固定合成回放，不给出行动指令。

> V2-05：同一未决问题下比较五种合成处境。想知道、准备开口、对方愿意谈是不同的事。不问不会让原因变成已知，问题存在也不产生追问任务。

> V2-06：固定两周前的求知愿望与暂缓决定，分别读今天的兴趣、对方边界和打算。时间过去不自动解除边界，不把旧意向转换成待办。仅合成对照。

> V3-01：用六条手写记录回放意愿历史。分开个人感受、求知愿望、开口决定、对方表态和倾听意向。每条只附当时已有的依据；不延续为执行指令。对方重新愿谈时，同时检验自己愿听、暂不谈和没有新决定三种情况。

> V3-02 更正：原计划的四层题面存在，但实际派发偏离。停止引用旧的主补分组和判读，仅按[事件旁证](../experiments/volition-v302-recovery/README.md)核对来源。禁止把归档修复解释成原实验通过；不重抽，不写回。

> V3-02 重读：把恢复的全部原答打乱交给新读者，先逐份读，再由整理者对照实际题面。只讨论文本，不把未提当拒绝、不把倾听当追问许可，不恢复旧验收。

> 本地审计修复：同一毫秒覆盖备份与卸载曾争用同名隔离目录。保留原名优先，遇占位换名，测试固定时钟并比对三份实际内容；不迁移旧备份，不代表研究验收或发布。见[复现与边界](cases/2026-12-23-embedding-quarantine.md)。

> V3-03：只在[独立实验](../experiments/volition-v303/plan.md)中比较同一件事两次明确的倾听表态。不把暂不谈当不愿听，也不拿今天的想法覆盖五天前的原话。只验证合成记录回放。

### 执行守则

1. **先分析**：写清「现象 → 根因 → 影响面 → 修法 → 验证方式」。分析没到能预判失败点，就别写代码，只做只读排查。
2. **再算收益**：每条候选路线列出四项——
   **收益**（用户实际得到什么）/ **成本**（人时 + 长期复杂度）/ **风险**（会不会破坏现有能力）/ **回滚难度**（能不能一步退回）。
3. **收益不佳 → 直接回退，换下一条路线**。沉没成本不是理由；「都写到这了」是最典型的错误信号。
4. **回退要干净**：用 git 回滚或隔离目录，禁止留下「半套新逻辑 + 半套旧逻辑」。
5. **不补屎山**：单文件 > ~800 行、或同一处出现 3 种写法/两套协议，就先拆再加。新代码必须让下一次改动更容易。
6. **不盲目跑探针**：`probe:*`、`setup-dsh.mjs`、`start*.bat`、会发 QQ 消息或写 `~/.dsh` 的脚本，先说明目的/预期/失败后果。
7. **一天一结**：当天结论写进 `HANDOFF.md`（做到哪、没验证什么）与本文（路线变没变）。**半天后的我不会记得，只会看文件。**

> 这几条是 2026-10-22 复盘时按外部建议定下的，不是装饰：上一次事故就是「没先分析影响面」+「在错地基上叠补丁」的代价。

---

## 1. 项目目标

### 1.1 必须达到（缺一不可）

| # | 目标 | 验收方式 |
| --- | --- | --- |
| M1 | QQ 消息稳定接入 DSH，agent 回复/工具审批/提问能回到 QQ | 真机发一条消息 → DSH 会话出现 → 回复回到 QQ |
| M2 | 群友**物理上**无法碰本机：无本地工具、发送强制白名单、回复审计 | `npm run test:audit` + `docs/guides/SECURITY_BASELINE.md` 清单 |
| M3 | 四个运行模式边界清晰，切换即生效，权限降级时旧会话自动重建 | 控制台切模式 → `state/mode.json` 与 DSH 设置一致 → 新会话用对 preset |
| M4 | 会话/配置/记忆**不丢**：任何清理都可回滚 | `_backups/`、`~/.dsh/_quarantine/`、`clean-dead-workspaces --apply` 前自动备份 |
| M5 | DSH 升级后能在一个版本内适配（协议/端口/preset 变化） | `npm run verify:adaptation`；升级后 `npm run test:audit` 全绿 |
| M6 | 插件装进 DSH 后不拖垮宿主：单个坏数据不能让服务起不来 | 见 `PITFALLS.md` #1 与 `scripts/patch-dsh-session-guard.mjs` |

### 1.2 底线（不可妥协）

- **不采集、不外发**群里没有明确授权的东西；数据出机清单以 `LICENSE` 为准。
- **不代替用户操作账号**：SnowLuma 只探测不部署、不代扫码（EULA §5.4）。
- **不可逆删除 = 事故**：删除只能通过「隔离 → 确认 → 手动清」三步。
- **密钥不落库、不落日志、不进回复**。
- **测不过不发布**：`test:audit` 红着就不许谈新功能。

### 1.3 可接受的妥协（明确写下来，避免越做越大）

- 一期只支持 Windows（本机 + 沙箱 ACL 的现实），跨平台放到「以后」。
- 控制台是单机回环 Web UI，不做多用户/远程管理。
- 人格/黑话等「软能力」允许启发式，不追求 100% 准确；边界靠硬规则（工具面/白名单/审计）而不是靠提示词。
- 探针脚本允许留在仓库里，但**默认不跑**，且必须能只读运行。

---

## 2. 当前版本与里程碑

- 当前版本：`0.1.0`（CoreEcho 合体版），目标 DSH `0.2.1-rc.2`。

- 已完成（2026-12-02，沙盒分支 `netdisk-cut-layout` → dev 合并见提交链）：**网盘下载板块整体删除 + 渠道详设页布局修正**（用户 m07971 两点）——
  「网盘」不是坏功能，是**历史叠加**：同一个能力被复制成三份 UI（语音页橙色提示块、记忆页按钮、跨面板「获取网盘资源」弹窗）、两个端点
  （`/resources/open` 在域名白名单校验后 `shell.openExternal`、`/voice/packs/netdisk` 返回写死的夸克链接）、三个配置键（`vectorMemory.packShareUrl/Password/Dir`），
  所以「砍它」= 五处一起删；`packLinks` 保留（夹具脚本 `test-vector-memory-wiring.mjs` 还依赖）。布局那半是**结构性错误**而不是样式问题：
  `.qbw-app` 是 `display:flex;flex-direction:row`，两个渠道壳把「接入自测」块写在 `.qbw-shell` **外面**当兄弟节点，于是它和整个壳抢横向空间，
  正文被压到 553px；搬进 `.qbw-body`（块级流）末尾后 1160px（1440 窗口减侧栏），按钮文案逐字未动（`ui-p0`/`ui-p22b` 的判据靠它们）。
  **排查过程值是 PITFALLS #149**：症状是「改了没生效」，先怀疑 junction／宿主 client 包缓存／rev／realpath，最后发现是搬块时**只插了新的一份、忘了删旧的那份**
  （源文件里同名块出现两次，构建产物两份同时存在）——判据应是「新的是否在 **且** 旧的是否不在」一对钉。验证：静态门禁 15 道全绿、真机八份全绿
  （ui-tabs 53/53、ui-qq-panel 31/31、ui-bili-panel 27/27、ui-p0 13/13、ui-p22b 15/15、ui-p21 13/13、ui-settings-editable 425 控件全可改、ui-shot）、
  audit 233/245（唯一红 `test-voice-cloud-credentials` 在主检出基线同样红，非本轮回归）、CDP 探针实测 `.qbw-app` 子节点 `[qbw-shell]` 与 body 宽 1160px。
- 已完成（2026-12-02，沙盒分支 `feat/emotion-v50` → **已 `--no-ff` 并入 `dev` @ `32f3e07`**）：**QQ 表面适配器（Phase 3 第二个真适配器，`surface/adapters/qq.js`）**——
  桌宠在「一对一私域」里证明了「core 决策 → 表面执行」这条新链路通；QQ 才是 Phase 3 真正要拆的大头——它是 bridge 里
  最老、最绕、行为最多的一条。QQ 与桌宠**形状上**有两处本质不同，逼出两条新规矩：① **多会话**——目标**只能来自事件本身**
  （`ref.conversationKey`，`group:<群号>`/`private:<QQ号>`），适配器自己编一个目标 = 发错群、收不回来；
  ② **一条脑线混着三类事件**——`dir==='out'`（她说过的）与 `dir==='seed'`（记忆卡导进来的种子）都不是「有人在跟她说话」，
  一律 `wait`，回了就是回声/自说自话。
  落地：`surface/adapters/qq.js`（`createQqAdapter({send,compose,log})`，`QQ_ADAPTER_VERSION=1`，导出
  `QQ_TARGET_RE=/^(group|private):[0-9]+$/` 与 `isValidQqTarget(key)`；`envelope()` **先推 venue**——`src/core-contract.js:60`
  的 `normalizeEnvelope` 会把非法 venue 静默兜底成 `private`，群聊一旦走那条路就是隐私口径出错）、
  `surface/adapters/constants.js`（`QQ_ACTION_TYPES=['send_text']`、`SURFACE_ACTION_SUBSETS.qq`，**不登记** `reply`/`send_image`：
  `reply` 要 `message_id` 而脑线 `KEEP_KEYS` 没有、`send_image` 没素材来源——假能力比没能力更坏）、`desktop/main.mjs`
  （`--surface` 支持 `pet`/`qq`，每表面独立闸 `COREECHO_PET_SEND`/`COREECHO_QQ_SEND`；**`--surface qq --live` 明确拒绝、退 2**——
  因为 `src/bridge.js` 是直接运行的脚本：18835 行、没有任何顶层 `export`、`sendToQQ` 是闭包，宿主注不进真通道；拒绝而非注 null，
  因为「一个能开起来的 `--live` 会让人以为 QQ 真发已启用」）、`scripts/test-surface-qq.mjs` 17 项（含 4 项真起宿主进程）、
  `test-surface-contract` 静态扫描加已登记例外 `src/bridge.js`、`test-surface-pet` 的「不认识的表面」由 `qq` 改 `bili`。
  `plan()` 三条早退一眼能看完：`dir==='out'||dir==='seed'` → `wait`；目标键不合法 → `wait`；核心没给 `decision.say`、
  宿主也没注入 `compose` → `wait`。`execute()` 六种失败各带 `code`+`hint`：`qq.action-unsupported`/`qq.target-invalid`/
  `qq.text-empty`/`qq.send-unwired`/`qq.send-suppressed`（语音问答期间被 bridge 主动抑制，**不是故障**）/`qq.send-failed`
  （含「通道什么都不返回」——`sendToQQ` 就是 resolve undefined，必须当失败）。
  测过：17/17、`test-surface-contract` 9/9、`test-surface-pet` 12/12、`npm run test:audit` → **234/245 passed
  （另 11 条跳过）** exit 0（上一笔 234/244）。**顺带修掉一个自己造的假绿**：`scripts/test-release-manifest.mjs`
  原来打印「⏭ 跳过」却 `process.exit(0)`，审计器把它算进 passed —— 一份什么都没测的测试占着分子的位置，
  正是本仓「跳过 ≠ 通过」那条 case 反对的事；改用统一的 `skip()`（exit 77）后它单列进「另 11 条跳过」。
  详见 [case](cases/2026-12-02-surface-qq-adapter.md)。
  未做（按顺序）：① 没碰 `src/bridge.js`（零改动；真发送门面是下一刀——先把 `sendToQQ` 闭包暴露成
  `export function sendQq(key,text)`，再删掉 `desktop/main.mjs` 里那段 `--live` 拒绝、给 qq 适配器注上 `send`）；
  ② 没接模型（`compose` 没注、`decision.say` 没人给，所以 `--surface qq` 今天只会打印 `wait`）；
  ③ 没真发一条到 QQ（`--live` 被拒，一次真实发送都没发生）；④ 下一个是 bili 适配器（动作子集 `like/comment/follow/danmaku`）
  + 「说什么」接模型——否则 pet 和 qq 都只会 `wait`。
- 已完成（2026-12-02，沙盒分支 `feat/emotion-v50` → **已 `--no-ff` 并入 `dev` @ `32f3e07`**）：**Phase 3 第一个真适配器 —— 桌宠（`surface/adapters/pet.js`）**——
  用户 m02553 的「> 第一个真实适配器」。三条表面里挑 pet：只有它的真通道是纯 Node 零 DSH 的
  （`src/coopanion-bridge.js` 的 `sendToCoo()`，真机 35–80 秒回）；QQ 要网关+白名单，B站 要登录态且对外发言代价高。
  **动手前先认边界**：`core-terminal` 的 `out.decision` 只有一个词（趋近/回避/还没拿定主意），不含话术；
  造句子就是判断，判断归核心/模型 —— 所以文本来源只有 `verdict.decision.say`（或别名 `.text`）与宿主注入的
  `compose(verdict,event)`，两条都没有就 `wait`。宁可不动手，也不许表面替核心造句。
  落地：`surface/adapters/constants.js`（`PET_ACTION_TYPES` 子集 + `SURFACE_ACTION_SUBSETS`：拿全集校验具体表面
  等于宣称它会点赞会发弹幕，假能力比没能力更坏）、`surface/adapters/pet.js`（envelope 只搬字段且 venue 恒 private、
  plan 三条规则含「出站不回发」防回声、execute 四种失败各带 code+hint）、`surface/index.js`
  **`SURFACE_RUNTIME_VERSION` 1→2 + `pump()` 改 async**（`sendToCoo` 要等 35–80 秒：同步 API 下 Promise 既不
  `ok:false` 也不抛错 → 被记成 acted，等于「还没发出去账上就成功了」）、`desktop/main.mjs` 加
  `--surface pet`（默认 dryRun）与 `--live`（还要 `COREECHO_PET_SEND=1`，双闸），不认识的表面退 2、
  `scripts/test-surface-pet.mjs` 12 项（含宿主三用例）。
  测过：12/12、`test-surface-contract` 9/9、`npm run test:audit` → **234/244 passed（另 10 条跳过）**。
  详见 [case](cases/2026-12-02-surface-pet-adapter.md)。
  未做（按顺序）：① 「说什么」那一步接模型（`compose` 接口已留，桌面现在跑出来是 `wait`）；
  ② qq 适配器（`brainline.recent` → `decide` → 注入 bridge 发送，默认关、先 dryRun）；
  ③ bili 适配器（走 `extensions/bili` facade）；④ 三者接上之后才开始从 `src/bridge.js` 减行。
- 已完成（2026-12-02，沙盒分支 `feat/emotion-v50` → **已 `--no-ff` 并入 `dev` @ `32f3e07`**）：**Phase 3 第一块砖：表面契约与流水线（`surface/`）**——
  用户 m02263 的 ②。Phase 3 原意是「QQ/B站/桌宠 拆成附属插件，只做 读事件 → 调终端 → 执行动作」。
  盘点发现前两件已有地基（`src/brainline.js` 的 `recent({surface})` 事件自带 surface/venue/who；
  `src/core-contract.js` 的 `decide` 只读零 IO），第三件全混在 `src/bridge.js`（1.0 MB）里 —— 缺的是**边界**不是抽象层。
  落地：`surface/contract.js`（动作封闭枚举九种、核心写通道禁列表、`normalizeAction`、
  `assertSurfaceAdapter`）+ `surface/index.js`（`createSurfaceRuntime(...).pump()` 一条流水线：零 IO、
  失败落 `counts.failed` 带 code、`dryRun` 走 plan 不动手、`wait/ask_owner` 不记 acted、cap 20）+
  `scripts/test-surface-contract.mjs` 9 项（含剥注释后的静态字样守卫）。**纯新增、零行为变化**。
  测过：9/9 绿；`npm run test:audit` → **233/243 passed（另 10 条跳过）**。详见 [case](cases/2026-12-02-surface-contract.md)。
  未做（按顺序）：① 第一个真实适配器（qq：`brainline.recent` → `decide` → 注入 bridge 发送，默认关、先 dryRun）；
  ② bili 适配器（走 `extensions/bili` facade）；③ pet 适配器（`src/coopanion-bridge.js` 纯 Node，最易先点火）；
  ④ 三者接上之后才开始从 `src/bridge.js` 减行 —— 那时「薄化」才有可度量的分母。
- 已完成（2026-12-02，沙盒分支 `feat/emotion-v50` → **已 `--no-ff` 并入 `dev` @ `32f3e07`**）：**环境红用 exit 77 跳过 + 反向守卫（audit 231/241 → 232/242）**——
  用户 m02263 逐条点了三条下一步。先修真红：`test-core-service-wiring.mjs:50` 写死 `terminalVersion === 4`，
  而 12-01 接情绪再激活时 `CORE_TERMINAL_VERSION` 已 4→5 —— **结果形状变了一整轮没人发现**，就因为它不在名单里。
  闸门落地 `scripts/lib/test-gate.mjs`（`SKIP_EXIT = 77`，跳过**绝不用 exit 0 冒充通过**；`requireLive` / `requireModule` /
  `canConnect`），审计器把 77 单列 `skipped` 且总行变「X/Y passed（另 N 条跳过）」；**反向守卫**读 `readdirSync('scripts')`
  的 `test-*.mjs`，凡不在名单又不在 `KNOWN_EXEMPT`（每条必须写理由 + 打算哪天修）→ 直接红并点名 —— 它第一次跑就抓出
  5 条孤儿（`test-core-service-wiring` / `test-mcp-{exec,host,safe,servers-stdio}`：全绿、全本地、从没人写进数组）。
  11 条环境测试接闸（DSH 在跑 3 / SnowLuma 1 / Playwright 1 / live 配置 1 / live B站 2 / 控制台 1 / 真外网 1 / 离线段+活端点分段 1）。
  顺带修两条真 bug：`test-console` 不清场（上一轮崩了留 `roles/测试人格Tmp.md` 就永久红）+ 删完立刻查命中旧缓存（改轮询）；
  `test-forward` 端点失败从「⚠️ 跳过」改 `failed++`（假绿就是这么长出来的）。**产品代码零改动**。
  测过：`npm run test:audit` → **232/242 passed（另 10 条跳过）exit 0**。详见 [case](cases/2026-12-02-live-gate-and-reverse-guard.md)。
  未做：`test-setup-dsh-idempotent`（要动 DSH 安装目录）仍在豁免表里；`COREECHO_LIVE=1` 那条真跑路径需 DSH/SnowLuma/Playwright 齐活时人工验一次。
- 已完成（2026-12-01，沙盒分支 `feat/emotion-v50` → **已 `--no-ff` 并入 `dev` @ `32f3e07`**）：**V_cur 单写者（回想余味落盘）+ 宿主配置迁移**——
  用户 m01544「按你的意思」批准我提的方案。上一笔（情绪再激活）算出的 `after` 只活在返回值里，
  设计稿 `step()` 却是「算完立刻 `out["V_cur"] = new_V`，下一轮拿它当输入」，所以等于没算；
  而唯一的读者 `currentMoodValence()` 只读 `state/mood.json`，那份实测 **18 天没动、强度被 `decayMood` 抹到 0**。
  落地：`card.moodValence = {version,Vcp,Vcn,at}`（与 py `save_state` 把 V_cur 写进状态文件同构）→
  `maintainMemoryCard({moodValence})` 是**唯一写者**（差值 <1e-4 不写，挡 6MB 卡写放大）→
  `src/affect-mailbox.js` 进程内邮箱做回合↔维护交接（`decide` 写、`tick` 取走即清）→
  `runtime.currentValence()` 与 `bridge.currentMoodValence()` 都改成**卡优先**（`mood.json` 退为先验，
  读卡走 `mtime+size` 缓存，别每条消息 parse 268 万字符）。
  顺带修掉第三个现象：`~/.dsh/coreecho/config.json` 是旧快照，显式值把设计稿常量盖住了 ——
  新 `scripts/migrate-config.mjs` 以代码默认值为权威逐叶子比对，只清「设计稿常量」（17 个：labelG ×11、
  `flashDecayFactor` ×2、`maxSteps`、`replayBoost`、`sleepEmoDecay`、`consolidation.lambda0`），
  `LOCKED`（`lambda0 0.01` / `forgetting.enabled` / `consolidation.enabled` / `maxRecords 2000`）永不碰，
  其余 11 个「跟默认不同」的是现场调优只报不改（回默认等于悄悄关掉隔离区与记忆路由）。已备份后实跑。
  测过：`test-mood-single-writer` 8/8（新增，含**写者唯一**静态扫描与端到端 decide→邮箱→tick→再 decide）、
  `test-core-runtime` 26 项、boundary 8 节全过（mood-valence 快照 7→12 导出）、terminal 22 pass、
  reactivation 17 pass、spec-defaults 6 pass、memory-card-api/throttle/forgetting/consolidation 全绿；
  **audit 172/192（基线 171/191，新增即本测试，零新回归）**。详见 [case](cases/2026-12-01-mood-single-writer.md)。
  未做：py 的第二条出池路径 `recharge()`、`unconscious` 的「淘汰≠死亡」、`mood.json` 的呈现层重构（有意不动）。
- 已完成（2026-12-01，沙盒分支 `feat/emotion-v50` → **已 `--no-ff` 并入 `dev` @ `32f3e07`**）：**情绪再激活（回想闭环第④步，`RHO_V` 0.9 / `G_REXP` 0.3 / θ 0.4）**——
  用户 m01151「继续」接着上一轮路线 1。设计稿 `emotion_memory_system.py:1760-1781` 的 `new_V = clamp(RHO_V·V_cur + G_REXP·mean(唤起), 0, 1)`
  终于在 JS 侧有了实现：`core/mood-valence.js` 尾部新一节（`evokedFromRecall` / `reactivateValence`）→ `recall-rerank` 的 `affect`
  （`navigateRecall` 按**最终** picks 重算）→ `core-terminal` 的 `out.reactivation`（`CORE_TERMINAL_VERSION` 4→5）→
  `core-contract.decide` / `runtime.readMood` / `src/bridge` 的 `reactivationStats` 与注入行 / `desktop/main.mjs` 的 `readMood`。
  **口径**：只碰 `V_cur` 不碰 W（不变式②）、只报数不落盘（`mood.json` 写者仍只有一个）、没想起东西就 `applied:false`、
  注入块那句「【这会儿的心气】…」要 `|ΔV| ≥ 0.03` 才写（低于它是浮点噪声，写了变模板腔）。
  测过：`test-emotion-reactivation` 17/17、`test-core-runtime` 26 项、terminal 22 pass、boundary 8 节全过（mood-valence 快照 7 导出）、
  contract/recall-rerank/core-line/memory-card-api 全绿；**audit 171/191（基线 170/190，新增即本测试，零新回归）**。详见 [case](cases/2026-12-01-emotion-reactivation.md)。
  未做：真机八份没跑；`mood.json` 的单写者没收敛（谁写回 `after` 还没定）。
- 已完成（2026-12-01，沙盒分支 `emotion-v50`（基点 `dev@3177638`）→ **已 `--no-ff` 并入 `dev` @ `88c3070`**）：**设计稿 v49/v50 落地（无意识层 / 消退重巩固 / 睡眠 W0 上限 / 三支柱）**——
  用户 m00002 交来外部设计稿包（v50 spec + Python 参考实现 + 现成 CoreEcho 改动），要求「根据这份设计稿来改进 soreechuo 并落地，改动前先在沙盒进行，需要提交时测试再提交」。
  **这是三方合并不是照抄**：`base-hunt` 定位交付包真实底 ≈ `05ccea6`（比 `3177638` 老），它 diff 里混着新特性与**对已发布拍板的回退**
  （`enabled:false`/`lambda0:0.02`/5MB 上限/删 `tick-throttle` 全套/删 `fullcard-paths` 三键/旧 `?rev=`），一律以 dev 现值为准，只叠新特性。
  落地五条映射清单里的未落项：① 无意识层第四态 `unconscious`（`eValenceNeg≥0.5` 判死时转压抑而非删除，`nextDecayState` 第 4 参默认 0 = 老调用点不变）+ 纯函数 `intrude`（`p=0.4·mood·(1+Vn)`，按 Vn 降序限 1 条，只返回不改状态）
  ② 消退/威胁重巩固 `extinction`（Vn×0.9 / ×1.05，**只动 Vn 不动 W**）③ 睡眠回血 `replayBoost 0.3→0.01` 且改等比 + 封顶编码定格的 `weight0` 而非 `W_MAX` ④ `recallFor` 五目的入口 ⑤ 三支柱 `stance`/`recall-purpose`/`mind-model`（进 core，配 shim，`CORE_MODULES` 19 机制 25 模块，boundary 上限 20→25）+ src 侧 `context-continuity`/`persona-review`/`readCurrentCharacterStance`。
  **第二轮接线（用户 m00747「先按照设计稿落地方案再进行改动」→ 出方案 `docs/handoffs/2026-12-01-emotion-v50-wiring-plan.md` 后实施）**：① `refreshIntrusion` 把闯入结算从渲染抽到维护链路（原实现就地改 `forgetState` 违反 render-purity，且维护每轮渲两遍 + `Math.random` 掷骰会分叉）② `touchMemories` 循环开头排除 `unconscious`（挡在刷 `lastSeenAt` 之前）③ `extinction` 接回想闭环（`touchMemories` 第 5 参 `mood`，safe 判据用全局 `mood.Vcn<0.3` 对齐 py `EXTINCTION_SAFE_VN`；**mood 没传就不动**）④ `inferPurpose` 五目的纯规则 + `recallFor` 接 `recallRerankBlockV2`（默认关）⑤ 新 `src/bridge/cognition-line.js` 三支柱接唤醒链路（依赖注入工厂，默认 shadow 只写 `cognition-shadow.jsonl`）。
  测过：core-boundary 8 节全过 + rev-sync/line 14/14/wiring；既有测试只取新特性部分（curve 31/31、consolidation 75 assertions、card 62/62、rerank 10/10、character-store）；五个新测试 12+20+4+4+6 全绿并入 audit 清单；
  **audit 166/186，基线 161/181 的 20 个失败逐名一致 → 新增回归 0**（首轮 130/185 = fresh worktree 缺 `node_modules` 的 js-yaml 环境红，junction 后复绿；`golden-wake` 6 场景漂移经 stash 复跑确认是既有夹具问题，非本轮回归）。详见 [case](cases/2026-12-01-emotion-v50-three-pillars.md)。
  **未做（有意）**：`context-continuity`/`persona-review` 未接（缺模型回调注入点）、`rerank.purpose` 与 `cognition` 保持默认关/shadow；零 UI 改动故未跑真机八份。（情绪再激活当时未接，已在下一笔补上）
- 已完成（2026-12-01，沙盒分支 `lambda0-01`（基点 `dev@56d7076`）→ **已 `--no-ff` 并入 `dev` @ `ed8f2b3`**）：**λ₀ 遗忘衰减率 0.02→0.01（半衰 ~35→~69 天）**——用户 m07818 一句话参数刀。三处一起动（DEFAULT + 测试钉 + live config 显式值），防「默认/线上」两套口径复发（11-23 修过的老毛病）；`memory-consolidation.js` 的睡眠 lambda0 是另一套旋钮不动。curve 28/28 + v19 全链 + audit 161/181 差集空。详见 [case](cases/2026-12-01-lambda0-01.md)；新坑 PITFALLS #147（新 worktree 缺未跟踪根 config.json → test-stickers 顺序性假红）/#148（PS 捕获失败后紧跟 git checkout 甩工作区）。
- 已完成（2026-12-01，沙盒分支 `w-takeover`（基点 `dev@05ccea6`）→ **已 `--no-ff` 并入 `dev` @ `e447477`**，真机八份全绿（ui-tabs 53/53）+ audit 161/181 零新增回归）：**砍重复 v5（两代仿真收一档 + W 接管 + 天数旋钮/备份钮退场）**——
  用户原话「在记忆的高级设置有很多功能是跟核心有冲突的，这些都以核心那套为准，顺便看看还有哪些功能设置重复的都不要」（m07416）→ 拍板「改为1，w接管」（m07496）。
  落地：一代仿真 29 项组与模式卡 reserved 选项从设置面删除（后端模式本体保留）；`forgetting-curve` 的 enabled 缺省翻转（normalize 层才是行为真源，PITFALLS #146）；记忆卡规则三个 clarity 天数旋钮退场（模型按 config 现值继续跑，UI 删的是旋钮）；「立即备份配置」钮删（维护页同端点入口保留）。取证判定的五组「看着重复其实不同轴」保留项写进 case。详见 [case](cases/2026-12-01-dedup-v5.md)。
- 已完成（2026-12-01，沙盒分支 `ext-merge-card`（基点 `dev@92ea352`）→ **已 `--no-ff` 并入 `dev` @ `9537fb3`**，真机八份全绿（ui-tabs 54✓）+ audit 161/181 零新增回归）：**平台排版 v4（渠道扩展包并进渠道卡，一渠道一张卡）**——
  用户原话「这一块还是没改好，渠道卡片和扩展卡片都有一个，能不能都聚合在一个卡片里，打开详设」（m07104，附截图）。
  根因：v3 只合并了「入口」（详设钮收成一枚），没合并「管理」——QQ/B站 在扩展板块仍各两张卡（渠道卡 + 同名扩展包卡带指路句），而「包开关」与「连接状态」是同一渠道的两面，两张卡是历史分层不是两种事实。
  落地：新建 `client-src/cards/ext-pack.js` 的 `ExtPackControls`（三个 POST action/busy 键原样抽出），qq/bili 包管理块内嵌渠道卡底部（数据不另拉：`overview.extensions` 与 `/extensions` 同一个 `extensionHost.describe()`）；`ExtensionsTab.js` 89→49 行按 `CHANNEL_PANEL` 过滤只剩 sts2/bili-live + 「扩展列表读取中…」占位（§1.7）；契约五条正向 + 两条墓碑。
  两个插曲定性：第一轮 7 红 = settle 判据只等 `/extensions` 没等 `/overview`（两异步源快慢不定 + 「预留」白给 registryAccess）→ 修判据（PITFALLS #145）；B站 卡「扩展关闭」= 用户本人在 GUI 试了新内嵌停用/启用钮（extensions.json 写痕 08:54/08:58 可对拍），非 v4 回归。详见 [case](cases/2026-12-01-platform-layout-v4.md)。
- 已完成（2026-12-01，沙盒分支 `sync-cut`（基点 `dev@bcc605f`）→ **已 `--no-ff` 并入 `dev` @ `90473f7`**，真机八份全绿（含 ui-settings-editable 392 控件）+ audit 161/181 零新增回归）：**砍掉 QQ⇄B站 双向记忆同步通道（跨平台记忆只走「记忆卡 + 检索召回」两条正路）**——
  用户原话「core echo底层记忆是全局同步的，qq和b站的同步功能其实是重复的，可以不要」（m05130 第 2 点），定案「两条都砍，只留记忆卡」（m05181）+「只砍常驻简报，保留检索召回」「残留都不清，只留清单」（m05737）。
  根因：记忆卡本来就是**全局单库**（`sectionize` 按 scope 分桶、两边读同一份 records），两条同步链是第二通道：QQ→B站 = `lib/memory.js syncQqToBili()` 每 30 分钟搬运脱敏 + `scheduler.js qqMemoryBlockForBili()` 注入；B站→QQ = 三处**每轮常驻**【B站记忆】简报注入。
  落地：`git rm lib/memory.js`（418 行整删）+ 宿主十五处（定时器/保存钩子/handleMemory/路由/overview 字段/体检项/statusFn）+ `/memory` 改 404（**不留空壳**，404 比含糊 400 诚实）+ `extensions.js` 的 `api.memory` 门面整摘 + 桥接三处 brief 注入删除（四处 biliRecall 与 :18653 refresh 驱动**保留**）+ 前端「记忆同步通道」节/store 的 biliToQqToggle 折算/两渠道壳透传全拆 + `qq.biliBridge.memory.enabled` 键保留但**语义收窄**（只管检索召回 + 数据源刷新，不再管简报注入）。
  关键前提（差点踩死）：`src/bili-memory.js` **绝不能删**——它是 `core/memory-card.js ingestBiliEntries` 的唯一数据源 + 分享素材池 + 自我锚点 fallback；砍错它记忆卡的 B站 记录会静默停更（§1.7 最忌形态）。statusFn 摘除时**故意不留占位**（返回 `{}` 会让渠道卡假显「通道就绪」）。
  顺带：`pruneBackups` 补体积兜底线（单 group 超 100 MB 从旧端删——memory-card 快照 92 份 285 MB 才是磁盘大头，条数线管不住 3.1 MB/份的大数组）；订正文档错账 `bili-for-qq.md`（从来没有代码写过它）。
  隐私净效果 = **更严**（A 向整条归零，B 向注入面归零；唯一跨库开关 `includeQqInBili` 默认 false 不变）。详见 [case](cases/2026-12-01-sync-channel-cut.md)。未做：检索召回链路端到端未实测（真机只验了界面与注入面）；feed 写链残留 `qq-public-feed.jsonl` 继续积累无读者（有意不清，清单在 case 遗留段）。
- 已完成（2026-11-30，沙盒分支 `platform-merge-sync-cut`（基点 `dev@dc6c7d0`）→ **已 `--no-ff` 并入 `dev` @ `f3842d1`**，真机八份全绿 + audit 161/181 零新增回归）：**平台排版 v3（「平台」板块并入「扩展」，详设入口只留渠道卡那一枚）**——
  用户原话「在平台和扩展里都可以打开这个入口，其实功能上有重复了，平台并入扩展里面吧」（m05130 第 1 点），定案「现在动刀」（m05181）。
  根因：v2 与拆分修了「归得对不对」，没修「入口唯一性」——连接卡在平台板块，而详设入口**同时**在平台卡与扩展包卡上，
  两枚跳同一个面板的按钮分处两个一级板块。`ui-tabs` 还把扩展那枚的 `title` 当成**正向** settle 判据 → 重复一直是绿的。
  落地：`NAV` 五条收成四条（删 `platforms`，`extensions.sections=["overview","tool-deps","extensions"]`）、`DEFAULT_TAB="extensions"`、
  `NAV_ICONS` 删掉那枚死图标；扩展包卡的「详细设置 →」砍掉换成三态指路 hint；`ToolDependencies` 的「去平台页 →」砍掉；
  `kit/shared-cards.js` 的 `PlatformStartCard` 文案改成说清是 **CoreEcho 的「扩展」板块**（这张卡活在渠道面板里，说「下方」是错的）→ 三个 bundle 全重建。
  关键机制陷阱（已写进注释 + 三份契约反向钉）：**板块寻址与配置路径是两套东西** —— `"platforms"` 一旦既不是板块 id 也不是页签 id，
  `setTab("platforms")` 会让 `client-src/index.js` 的 `groupOf()` 返回 `null` → `renderTab()` 渲染**空白页**；
  而 `["platforms","start",…]` / `["platforms","hideConsoles"]` 是 unified `config.json` 的键，一个字没动。
  顺带修掉一处指向已消失板块的残留文案（`ToolDependencies.js:215` 启动组小字）——是 `ui-shot` 的板块 dump 抓出来的，不是推测。
  详见 [case](cases/2026-11-30-platform-layout-v3.md)。未做：同一请求的第 2 点（砍掉 QQ⇄B站 双向同步，定案「两条都砍，只留记忆卡」）另起一刀；
  渠道面板没有整页可改扫描（有意收窄，宁可少覆盖不要假覆盖）；真机全程没真点过一键启动/停止。
- 已完成（2026-11-30，沙盒分支 `bili-cut`（基点 `dev@ecc115c`）→ **已 `--no-ff` 并入 `dev` @ `ae7831c`**，真机六份全绿 + audit 161/181 零新增回归）：**平台排版 v2（平台板块只做连接状态，聚合启停并入「扩展」板块）**——
  用户原话「现在 coreecho 平台启动功能有点太繁琐了，重复的东西很多需要重新排版，一键启动那排可以砍掉，其他的并入扩展，点扩展加一个启动按钮，其他功能点开详细页面进行设置」，定案 = 启动卡真删（语音/向量回各自页）、本轮只做平台板块排版。
  根因是 IA v5 **只做了减法的一半**：拆分（P2-2c/P3-B）把渠道详设搬走之后，平台板块里仍留着「连接状态 + 聚合启停 + 工具依赖 + 安全提醒列表」，
  注册表卡又加了一层启停入口 → 同一件事四个落点。而验收脚本一直在断言**旧形状存在**（钉 `startCard`/`launchBtn`/`voiceBranch`/`去 X 页改启动开关`），
  所以重复越长越「绿」——门禁只保证不回退，不保证不臃肿。
  落地三处：`OverviewTab.js` 382→190 行（删启动卡/手写渠道卡/安全提醒列表卡/两枚指路钮，新增注册表驱动 `platformRow(pl)` 与「本体引擎」卡）；
  `ToolDependencies.js` 194→300 行（启动组整体搬入、`launchSel` 只剩两个渠道、平台三卡搬走）；`NAV` 的 `platforms.sections=["overview"]` /
  `extensions.sections=["tool-deps","extensions"]` + `kit/shared-cards.js` 的 `PlatformStartCard` 文案按平台分叉（三个 bundle 全重建）。
  两个关键机制判断：① 聚合启动走 `start-selected` 不走 `start-all`——`lib/index.js:3511` 的 `start-all` 调 `launchSnowLuma()` 不传
  `hideConsoles`，黑框勾选在那条路上是死的；`start-selected` 经 `runLaunchAction`(:3442) 透传 body → `opts.hideConsoles` 真生效(:3330)。
  ② 向量的 runtime 与 `memory.mode` 是两件事，前端唯一能写 mode 的路径是 store 草稿（未保存不落盘）→ **决定不代写**，
  改成平台卡如实分两行显示。写门禁时顺带修掉一条自己引入的真回归：停止路径被我第一版从 `["qq","bili","voice","vector"]` 缩成两项
  → 点「一键停止」会把语音与向量留在跑着的状态。
  顺带结了一项挂起验证：砍 B站 的 `platforms.start.bili=false` **在进程里真生效了**（`qq-for-bili-*.md` 停在 15:45:29，
  之后四个 30 分钟槽全空；重载后平台页读到 生物钟「未启动」）。
  详见 [case](cases/2026-11-30-platform-layout-v2.md)。未做：真机全程没真点过一键启动/停止（只查文案）；语音/向量各自页的启停没加新测试。
- 已完成（2026-11-30，沙盒分支 `platform-split` → **已 `--no-ff` 并入 `dev` @ `bc7eea2`，收尾修 `1df4c06`**，真机六份全绿 + audit 160/181 零新增回归）：**bundle 拆分（QQ / B站 详设从 coreecho 宿主搬进独立插件，宿主只负责接入）**——
  用户原话「平台QQb站这些功能都独立出去，和coreecho分开吧，coreecho只负责接入」，定案 = 侧栏「1 图标 + 内部跳转」、范围「一路做到 P3」。
  根因不是某一行的错，是**打包边界**：IA v5 只修了「归得对不对」（五板块），没修「边界在不在」——QQ 19 组字段、B站 14 组字段与她本体
  共用一份 `lib/client.js`（542kb）、同一个 `main` slot key、同一个 `/dsh-coreecho/api` 前缀，接第三个平台只能继续往同一份产物里堆。
  三条决定性宿主前提（静态读 asar 得出）：`main` 是 keyed slot 且 keyDomain 开放任意字符串（能各开一栏）；插件**不能凭空造新 slot key**
  （`ChildrenDecl` 的 key 必须在编译期 `SlotMap` 里）→ 「渠道面板注进 coreecho 那一栏」这条路死了，只能各开一栏 + `selectPanel` 跳转，
  代价是侧栏会多图标 → 两个渠道包**只注册 `main`、不注册 `sidebar.panellist`**（1 图标定案）；`ctx.layout` 必须在 `inject` 里声明
  `'layout'` 才被装配，否则恒 `undefined` 且静默降级。UI kit 抽到 `plugins/coreecho-ui/` 用相对路径被两个消费者各打一份 ⇒
  **模块级单例与 React context 跨不了 bundle** ⇒ 跨 bundle 只能走 cordis 服务：配置草稿搬进模块级 `store.js`
  （`SETTINGS_SERVICE="coreecho.settings"`，承接「壳卸载 = 整栏 unmount，草稿长在 useState 里就是双份 draft 脑裂」），
  页签跳转走 `createNavChannel()`（`coreecho.nav`，壳挂着当场翻页 / 壳卸载存 pending 一次性取走）。
  `TAB_REGISTRY` 11 个旧 id 一个没动，QQ/B站 改 `{ moved: "coreecho-qq"|"coreecho-bili", needs }` + moved 回落卡
  （`groupOf` 必须加第三条回落挂到「扩展」板块，否则回落卡渲染不出来；跨 bundle 跳转钮必须先 `openMonitorPanel` 失败才落 `goTab`）。
  落地十刀：`54c3cf2` P0 骨架（先验三栏前提，不成立就整案作废）/ `964a665` P0.5 1 图标 + 跳转 / `66a4b70` P1 抽 kit /
  `c5213b4` P2-前置 清 271 个死 import / `2e7d326` P2-1 store 服务化 / `35a102f` P2-2a 字段原语上移 / `bed8119` P2-2b 跳转信道 /
  `8766738` **P2-2c QQ 详设整块搬进 coreecho-qq** / `a577620` **P3-B B站 整块搬进 coreecho-bili** / `81204c5` 收尾补
  `setup-dsh.mjs` 的 `BUNDLE_NAMES`（不补这一刀新 profile 装完看不到渠道面板 = 拆分对别人是坏的）/ `1df4c06` 并入后主检出复验的两条红
  （`ui-tabs` 扩展跳转钮补 settle、`test-audit-setup` 的 bundles 钉认三个包）。
  配置物理布局与后端路由**零改动**（QQ 仍写仓库根 `config.json`、B站 仍写 `~/.dsh/coreecho/bili/bili.config.json`、
  全局层仍写 `~/.dsh/coreecho/config.json`），不破旧配置、不破桥接、不破数据。
  验证：三包 build + 三份契约 + render + contrast + plugin-compat/contract + eol + host-smoke 全绿；`test:audit` **160/181**
  与基线 22 条逐名对照 → **新增回归 0**（`test-bili-interact` 系读错产物的归属断裂，修完顺带转绿）；真机冷启动一轮
  `ui-tabs` 37/37、`ui-qq-panel` 26/26、`ui-bili-panel` 20/20、`ui-p0` 13/13、`ui-p21-draft` 13/13（草稿跨三包存活）、
  `ui-p22b-nav` 15/15。详见 [`cases/2026-11-30-bundle-split-qq-bili.md`](cases/2026-11-30-bundle-split-qq-bili.md)。
  **没做（2026-11-30 复核真码后定性，订正早先「后端写门面仍全挂宿主 dispatcher」的错述）**：渠道 handler 的
  **实现其实已经在扩展里**（`extensions/qq/index.js` 6 条 + `extensions/bili/index.js` 19 条 ROUTES，
  自己 import `tools/lib/*`，`lib/api-dispatch.js` 的表里只剩本体面 25+2 条），
  **没分家的是注册地址与写动词本体**——两个扩展走 `api.registerApi` 把老地址注册回宿主前缀
  （刻意保住旧 URL，客户端硬编码不用动）。P3 剩下的那一刀裂成两个动作：URL 换前缀是一刀；
  把 `qqWrites`/`biliWrites` 的函数本体（`lib/index.js:602-603`）移出宿主就是跨域 Service 化（P5）。
  **用户已定案就此收口**（范围问答 m03877），后端外移正式记为 P4+P5 的前置，下一轮单独评估；
  `bridge.js`（18,738 行，2026-12-01 实测；旧条目里「17092」是我未复核的误引）里混住的 5 个 `bili-*` 模块没拆（P4）；跨域 Service 化（P5）没做。
- 已完成（2026-11-29，沙盒分支 `ia-platform-split`，真机 54/54 通过）：**设置面 IA v5（4 板块 → 5 板块，按「渠道 / 本体」重排）**——
  用户原话「审视一下 coreecho 插件的设置面，我觉得有点乱」→「总览放平台一起，coreecho 是全局 AI 助手，QQ/B站 只是渠道」→
  「平台版块只显示连接状态，具体设置在独立插件里，和设计稿冲突的一起砍掉，先在沙盒改，测通再并入」。
  根因：IA v4 的 `NAV` 按实现边界（`extensions/` 里有什么包）分组，渠道 / 本体能力 / 安装层全压进「扩展」板块 = 垃圾抽屉，
  与设计稿「记忆+心智是本体，平台只是她说话的嘴」直接冲突。
  落地：`client-src/index.js` 的 `NAV` 重排成 `platforms[overview,tool-deps]` / `mind[characters]+subs[purpose,voice]` /
  `memory` / `extensions[extensions]+subs[qq,bili]` / `maintain[diag,advanced]`，`DEFAULT_TAB="platforms"`；
  **`TAB_REGISTRY` 11 个旧 id 一个没动**（`groupOf` 数据驱动，`goTab(id)` 与后端 `src/bridge.js:12493 tab:'qq'` 深链全部照旧可达）。
  「平台=只连接状态」的技术前提补齐：后端 `lib/index.js` overview 的 `platforms.list()` 并上 `statusAll()` 的 `runtime`，
  前端「平台接入」三卡从手写死改成注册表驱动（B站 卡第一次有运行态，隐私闸拦截出红字指路），每张 active 卡加「打开 X 详设 →」。
  四批：`e5ad4da` 骨架 / `0952d72`+`bc4dc24` 砍（重复入口、`QQ_ADV_CATEGORIES` 三个幽灵成员、`BILI_FIELDS`「工具链」整组、
  6 处死注释、`PurposeCarrierStatusCard`）/ `76bb1a5` 迁第一刀 / `7e41c71` 标（「合体层」→「全局层（unified）」、
  启动四项拆「平台 / 全局组件」、同步通道改名、删「出了事不负责」改说统一隐私闸、两套 capabilities 词表可见化）。
  冲突审计 38 项清单与逐条落点见 `docs/cases/2026-11-29-ia-v5-conflict-audit.md`，交付说明见
  `docs/cases/2026-11-29-ia-v5-platform-split.md`。
  验证：build / client-render / client-contract 每批全绿；`test:audit` 与 pristine 基线（`3e90f60 --detach`）逐名对照，
  **新增回归 0**（沙盒 157/179 = 基线 156/179 减去 `test-stickers`，22 个失败是 dev 既有）。
  **真机已过**：重载通道 = 切 junction 到沙盒后 `plugin_manager` 停用/启用 coreecho bundle（不必重启 DSH）；
  `ui-tabs` 冷启动五轮收敛到 54/54，`ui-settings-editable`（406 控件全可改，顺带结案 11-28 的「假绿」遗留）/`ui-purpose`/
  `ui-share-shot`/`ui-shot` 同步通过，junction 已还原主检出。真机跑出两个真缺陷并修于 `5465ae9`：
  `DiagnosticsTab.js` 体检在途整页空白（违反 §1.7，后端串行 ffmpeg 5s + 三次 portOpen(800)，冷启动 ~9s）补「读取中」；
  验收脚本预算不足（`ui-tabs` settle 10s 贴线、`ui-purpose` 压根没有 settle、`ui-share-shot` 15s 不够）统一放 30s。
  **未做（下一步）**：① 迁批剩余（审计 11-21 / 37：SnowLuma 卡 / 账号装载 / 一键安装 / 桥接日志下沉 qq 详设，
  模型与思考强度 / DSH 连接 / 联网搜索 / 工具面 / token 预算上移 overview + `labelOf` 扩渠道会话键，AdminCard 两处去重）；
  ② 后端 `qqToBili`/`biliToQq` 字面量通道化与 capabilities 词汇收敛（审计 25 / 33 的根因侧）；
  ③「详设在独立插件里」的真正形态等宿主支持扩展 manifest 声明 UI（`index.js:61-62` 已写好路线）；
  ④ 浅色 / 深色主题与窄屏 720 本轮没各截一张（沿用 v6 结论，`ui-tabs` 只跑 1440×1000）。
- 已完成：QQ 桥接内核、四模式、控制台十页、B站生物钟/评论/动态、双向记忆、身份对齐、语音、表情包、黑话学习、token 看板、**记忆卡（长期记忆 / 遗忘 / 容量告警）**、**每日 token 额度（QQ/B站/其他/总额，双单位，80% 每天一次）**。
- 已完成（2026-10-26 07:10–08:05）：**全项目体检（架构 / 安全 / 残留）+ 第二轮修复**——用户要求「扫一下全局看架构是否合理、有无漏洞风险、有无残留垃圾」，
  随后要求「把问题都修了，且绝对不影响核心和语音、桌宠」。
  结论：分层合理（`src/` 纯引擎三方复用），最大单体 `src/bridge.js` 14,964 行 + 控制台 126 条路径挤在一条 if 链（**故意不动**，属会碰核心的多日重构；行数为当时快照，2026-12-01 实测 18,738 行 / 177 条分支）。
  修 6 个真问题：preset 生成物落后于源且防漂移测试**不在任何门禁**（PITFALLS #71）、共享准入判据的 **IPv6 死分支 + 空令牌等于空令牌**（#72）、
  `state/` 被当草稿纸（#73）、**隐私闸 fail-open：规则缺 `g` 导致每条规则每文件只查第一个命中**（#74，修完立刻暴露 3 条真命中）、
  `?rev=` 三处硬编码无保护、**语音包默认安装源写死本机盘符**（改相对解析，解析结果逐字相同）。
  设置页 API 与桌宠 API 的准入判据收敛成 `lib/http-guard.js` 唯一实现；桌宠 API 从"字符串包含"测试升级为 32 条行为断言。
  `state/` 50 个一次性产物（2.3MB）隔离到 `_backups/state-residue-20261026/`；`privacy-scan --strict` 从 45 截断/5.0s 变成 0 截断/0.5s。
  `test:audit` **71 → 75/75**。详见 `docs/RISK_REGISTER.md` §2026-10-26 与 `HANDOFF.md` 顶部快照。
- 已完成（2026-10-24 14:25–14:55，真机 UI 审计通过）：**设置页 IA 与项目残留清理**——人设并入角色、每页「关键设置 + 高级设置」、记忆卡 summary/details；
  顺手修 Token「只留总额度」的 `onReplace` 未定义 bug、角色页无用 detail 请求；清掉空文件/`.wtest`/旧截图、未接线的 `session-router`（隔离到 `_backups`）、核心模块未用 imports；
  真实 `bili.config.json` 的旧垃圾键 `n` 备份后删除，9 个作息窗口原样保留。审计 785 个非只读控件全通过（PITFALLS #65）。
- 已完成（2026-10-24 13:05–13:50，真机 UI 审计通过）：**设置页非只读项全量可编辑性修复**——用户反馈 B站 作息窗口加不了/删不了、输入框弹回，要求整页非只读设置都能改。
  根因是 `setPath` 收到字符串路径按字符拆成 `n.i.g.h.t...` 垃圾键（窗口 / 白名单全放行），外加记忆 B站→QQ 开关 checked 与服务端快照不同源、群列表 split/join 吞逗号；
  修法：`pathKeys()` 归一化 + 调用点数组化 + 草稿绑定 + `IdListEditor`；新增 `npm run ui:audit`（782 个可编辑控件全部通过）与契约/API 测试（PITFALLS #64）。
- 已完成（2026-10-25 19:00–20:00，真机验证文本/语音对话与主动搭话气泡）：**桌宠对话 + 目的载体（桌宠 / QQ）**——
  用户要求「载入 coreecho 之后给 pet 插件加对话：用 coreecho 的角色（人格卡 + 衰减记忆卡 + 目的机制）对话与主动搭话；
  右键可选文本/语音对话；主动搭话可在设置页选文本/语音；为避免桌宠和 QQ 同时收到，设置页可选载体；所有气泡显示文字并有回复按钮」。
  新 `plugins/coreecho/lib/pet-chat.js`（直接调 DSH `llm` + 当前角色 persona/记忆卡/目的心事；TTS 复用语音页；历史按角色；
  事件队列长轮询；用量补记 token 额度「其他」）、`pet-purpose.js`（同一个 purpose-engine / 同一份状态，载体=桌宠时接手）、
  `pet-api.js`（桌宠专用 `/dsh-coreecho/pet-api/*` 本地令牌路由；不能用 `/api/*`，会 401）、`pet/host.json` 发现文件；
  桥接 `purposeTick()`/`warmPurposeState()` 按 `purpose.carrier` 让位（30 秒内生效），桌宠离线默认回落 QQ。
  设置页新增独立「目的」栏目（载体 / 形式 / 回落 / 节奏 / 预览 / 试一次 / 对话测试）；QQ 页只留指路卡；桌宠页新增对话参数。
  桌宠工程新增 `dialog.html` / `bubble.html`、右键「文本对话 / 语音对话」、气泡「回复」按钮（按原话形式打开对话框）、
  断线重连与事件游标重置。测试 `test-pet-chat` + client contract + `npm run selftest`（含气泡/对话框截图）；坑见 PITFALLS #66/#67。
- 已完成（2026-10-25 23:00–23:45，真机回归）：**桌宠回音 / 记忆写入 / 专注模式 / 语音路由**——
  - 回音：对话框可见时语音只由对话框播，气泡只显示文字；双向暂停，隐藏窗口不自动播（PITFALLS #69）。
  - 记忆：桌宠对话以 `platform=pet` 追加 inbox，和 QQ / B站 共用同一张衰减卡；单独「桌宠（私下相处）」提示段，
    `scope=pet` 默认不进 B站；桌宠页可关；预算压力测试钉住优先级（PITFALLS #68/#70）。
  - 专注模式：右键 / 托盘 / 桌宠页开关，单一真相 `pet/focus.json`；桌宠目的 tick 与桥接自动 tick 都停（QQ 载体也停），
    手动试一次与用户主动对话不受影响。
  - 语音路由：「语音」页切本地 / 云端会写 `tts.route`，桌宠每次合成前重读；实测 local 会打到 8765、cloud 打到 8767。
  - 测试：`test-memory-card`（+2 条桌宠/预算用例）、`test-pet-chat`（+专注/记忆用例）、client contract；`test:audit` 全绿。
- 已完成（2026-10-24 12:40–12:57，夹具已验证、待真机重载）：**对话收尾判断**——用户要求「发完『嗯』之后判断这段能不能结束，可以就不回复；结束不是终止，而是合理结束 + 下次更好的开始」。
  新 `src/conversation-closure.js`（六类信号 → continue / linger / close；只给建议，不硬静音）；
  新工具 `qq_close_conversation`：不发消息、留 summary/nextOpening、保持 wakeConfig、豁免沉睡前观察；
  硬闸：对方明确提问/求助时拒绝收尾；冷却只压概率唤醒 / 回复检查 / 主动机会，@/提问/私聊不压；
  入站重开（私聊一开口、群聊直接叫到）；结束记录跨重启保留，下次唤醒带「上次收在哪」。
  测试 `test-conversation-closure` / `test-closure-wiring`（PITFALLS #63）。
- 已完成（2026-10-24 11:50–12:10，已真机重载并验证 B站 开关/单平台启动）：**平台启动开关（QQ / B站 可只开一边）**——
  用户要求「不是所有用户都想同时开 QQ 或者 B站，设置页 QQ 和 B站 分别加一个是否启动选项」，
  并把启动区优化成「一键启动 / 启动QQ / 启动B站」、人格卡不再在概览重复显示。
  新 `platforms.start.{qq,bili}`（合体层唯一真相；旧 `bridge.autoStart` 自动迁移）；
  插件加载、2 分钟自愈、一键启动、单平台按钮、保存配置全部按开关执行；关掉即停、打开即启。
  设置页 QQ / B站 页顶部各一张「是否启动」卡；概览启动卡三按钮；人格卡路径移到「人设」页（2026-10-24 清理时已并入「角色」页）。
  测试 `test-platform-start` / `test-platform-start-host` + client contract（PITFALLS #62）。
- 已完成（2026-10-24 04:20，已真机重启桥接）：**目的机制（主动找主人）**——用户要求「定期、稳定地主动找主人搭话：
  从近期 QQ+B站记忆里提炼目的，像人一样想弄明白/想做点什么，再据此分享所想🧀或向主人索取」。
  新 `src/purpose-engine.js`（纯逻辑：注意力打分 → 9 类需求 / 轻量 appraisal 情绪 / 驱动向量 →
  **目标假设**（归属：我/主人/群友/视频；置信度/价值/紧迫度/风险；反馈更新）→
  分享·索取·邀请·倾诉·好奇·追问；人格卡动机先验 / 记忆卡骨架 / 按角色隔离状态；
  排程 / 素材 / 提示词 / 回执 / 状态迁移）；
  桥接每 60 秒 tick，`state/purpose-outreach.json` 存 nextFireAt / 今日次数 / 惦记的事 / 最近说过什么，
  重启记 interrupted 不补发；`GET /api/purpose/status`、`POST /api/purpose/preview`（零副作用、令牌脱敏）、
  `POST /api/purpose/run`；设置页 QQ 页新增「主动找主人 · 目的机制」卡片（预览 / 试一次 / 状态）。
  硬闸门：安静时段 / 每日上限 / 主人正在聊 / token 额度 / 好友关系；回执 = `turn/end` + 发送记录，
  20 分钟 watchdog。测试 `test-purpose-engine` / `test-purpose-wiring`（PITFALLS #58/#59）。
- 已完成（2026-10-24 02:37）：**上线补历史消息**——用户要求「每次上线查看历史消息，防止错过群友消息，
  设置里可关、默认勾选打开」。新 `socialV2.history`（enabled/limit/maxAgeMinutes/wake/includePrivate），
  桥接启动或 QQ 账号重新上线时用 OneBot `get_group_msg_history` / `get_friend_msg_history`
  补看白名单会话，按 messageId + 时间水位去重后并入未读（`history=true`），可选主动唤醒一次；
  控制台「立即检查一次」+ 设置页开关；`src/history-catchup.js` + `scripts/test-history-catchup.mjs`（PITFALLS #57）。
- 已完成（2026-10-24 01:50）：**长文「5000 字拆 10 条」的前置拦截**——硬上限本来就有（单条 >500 字 400、
  一次最多 8 条），本轮把「先总结 1~3 句/挑重点，不要按 10 条搬运」写进唤醒提示词、429/400 错误文案、
  MCP 工具描述和 reserved2 preset，避免模型先撞墙再改；`reserved` 一代自动分条路径仍是旧行为（PITFALLS #54）。
- 进行中（2026-10-23 22:30–23:10）：
  - **每日 token 额度管理终端**——用户要求设置页可分别管 QQ / B站 每日额度（¥ 或 token 数）、
    一键设 CoreEcho 总额，其他花费也算；80% 弹窗每天只第一次，后续分项不再提醒。
    新 `src/token-budget.js` + 插件 `lib/token-budget.js`（session/event 实时累计 + 启动回填）、
    桥接读当日快照做 QQ/总额闸、B站 调度器 `promptBili` 闸、设置页「Token 额度」页。
    PITFALLS #53；已热重载真机截图/接口实读，待补：跨天弹窗与 B站 真实 100% 停机现场。
- 进行中（2026-10-23 17:00–17:20）：
  - **表情语义化**——用户要求「收藏表情时编号、分情绪、写内容，聊天时情绪/内容相近就发对应的一张，
    已收藏的也补上」。新增 `sticker-semantics.js`（情绪词表 + 本地自注意力编码 + 排序）、
    条目字段 `no/emotion/emotionAlt/content/keywords`、唤醒提示【表情匹配】、收藏/备注通道带标注、
    `qq_send_sticker` 支持 `#编号`；8 张历史表情用 `scripts/tag-stickers.mjs` 看图补标注。
    待补：重启桥接 + `--apply` 写盘（PITFALLS #52）。
- 进行中（2026-10-23 13:53–14:10）：
  - **观看历史「操作」列**——用户要求看到每条看过的视频之后她做了什么（仅看/主评论/鱼群聚拢/回复/搭话）。
    新 `watch-actions.mjs` 从 `quota.json` 评论记账分类（parent 无 reply = 聚拢），合并收藏/动态，
    按时间挂到最近一次观看；`/watch-history` 返回 `actions` + 汇总；设置页新增操作列与统计。
    旧评论只有 40 字预览；当前无聚拢样本，用单测夹具覆盖。PITFALLS #46。
    顺手修 #47：`at:''` 的旧记忆被 `??` 绕过 date，回填成 `Date.now()`，原神/鸣潮永远「刚刚看过」；
    现在按 date 回填 + 日期未知标记（今天统计 18 → 17）。
- 进行中（2026-10-23 13:35–13:50）：
  - **gamefeed 去重**——用户反馈 13:34 又推看过多次的原神/鸣潮旧视频。取证：`gamefeed` 返回的
    `BV1Gdnv65ESC` / `BV14enA6uEwu` / `BV1Afpj67EQu` 都已在 `bili-memory`（看过），但
    `gamefeed.mjs` 完全没有 seen 逻辑。修法：合并 watch-history/日记/审计表/memory/收藏/反馈，
    新增 `gamefeed-picks.json`（3 天），输出排除统计；动漫/游戏区共用。PITFALLS #45。
    待补：确认用户 13:34 看到的是哪个界面（游戏动态候选/B站首页）。
- 进行中（2026-10-23 13:00–13:40）：
  - **B站 扫码登录（鱼 + 主人）**——用户要求确认抓的是主人口味、并跳过 F12 手动复制 cookie。
    确认旧实现抓的是小肥鱼 1483638708；主人 37634003 的观看历史/点赞/私密收藏需本人 cookie。
    新增 `lib/bili-qr-login.mjs`：Edge headless 打开官方登录页取二维码 + CDP 轮询 cookie；
    鱼写 `credentials.json`、主人写 `owner-credentials.json`（只读偏好，不用于发言）；
    设置页 B站 凭据卡/口味抓取都支持扫码，抓取目标可选主人/鱼/两者；`pref-scan` 支持 target。
    新增 `test-pref-scan` 目标隔离、client contract 扫码、host smoke `/bili/accounts`。
    待补：真手机扫一次 + 重启宿主后验收（PITFALLS #44）。
- 进行中（2026-10-23 12:04–12:25）：
  - **选题器去重/权重 + 一键抓取偏好**——用户反馈「总是搜到相同视频 / 只看某一个偏好」。
    根因：去重只读日记（观看历史 25 个看过的 BV 没排除）、`prefs.slice(0, 6)` 截断、
    大小写变体叠分、搜索固定 page 1；修法：`feed-core` 纯逻辑（权重/配额/轮转/去重）、
    `preferences.weights`（0~5）、`watch-history` 并入见名单、`feed-picks.json` 避开最近推过；
    新 `pref-scan` + `GET /api/preferences/scan` + 设置页「口味权重 / 一键抓取」。
    新增 `test-feed-core` / `test-pref-scan`；插件 `npm test` + audit 55/55（PITFALLS #43）。
    设置页面板已截图确认渲染；待补：重载插件后真机点一次「一键抓取」（新接口要重载才注册）。
- 进行中（2026-10-23 08:35–11:25）：
  - **早安问候可靠性（11:26–11:40）**——用户反馈 08:00 没发出去。三个原因：08:00:00 重启导致排到明天、
    reserved2 纯文本不自动发、目标当时不是好友（result=16）。修法：补发/重试排程 + `state/greetings.json`
    + reserved2 强制真调发送工具（带令牌）+ 好友预检并私聊告知管理员。新增 `test-greeting`（PITFALLS #41）。
  - **跨平台互认（11:06–11:25）**——用户 5 条需求：转发聊天记录被说成 B站 内容 / QQ 侧认自己主页（确认已 OK）/
    B站 侧认自己的 QQ 资料卡 / 未来跨平台策略 / 微博下线。做法：`src/self-identity.js` 单一自我卡 +
    `formatForwardResponse` 平台标签 + 每轮【来源判断】+ B站 唤醒自我锚点（QQ 号打码）；策略见
    `docs/guides/CROSS_PLATFORM_IDENTITY.md`；微博占位移除、贴吧保留（PITFALLS #40）。
  - **QQ 人的黑名单（10:34–10:45）**——用户要求「白名单底下加黑名单，不响应黑名单中的人，无论什么群」。
    `allowed()` 只有会话粒度（群号/私聊对象），拦不住白名单群里的某个成员 ⇒ 新增 `deny.users`
    + `senderBlocked()`，拦截点放在 `handleIncoming()` 最前面（不入库/不记忆/不唤醒），拍一拍同步拦；
    设置页白名单卡片下方新增「QQ 黑名单（人/群/私聊）」卡片；旧控制台保存白名单时保留 `users`。
    新增 `test-blacklist`（PITFALLS #39）。**真机首测填错档**（填进了「仅拦私聊」，群里当然还回）——
    已移进 `deny.users`、启动时清掉他的未读/上下文积压、错档时给红字提示与一键迁移；仍需用户再发一条真消息确认。
  - **B站 每日分享 → 自己的动态（09:37–09:50）**——
    默认 `share.via=dynamic`；新增 `share-dynamic`：`findVideoDynamic` + `createForward` 转发视频卡片，
    找不到卡片默认拒绝（`--allow-text` 才退文字）；和四类动态共用 `daily-dynamic.json`，
    至少隔 30 分钟；占分享额度/7 天判重（PITFALLS #35）。新增 `test-share-dynamic`。
  - **鱼群聚拢占主动评论额度（09:37–09:50）**——`comment.mjs` 新增 `FISH_GATHER`，
    聚拢回复走 comment（30/天）而非 reply（50/天）；别人再回这层楼仍走 reply（PITFALLS #36）。
  - **每次醒来强制聚拢（10:00–10:10）**——`forceGather` 默认开：没有满足条件的鱼楼也从鱼楼里选
    回复最少/最新的一条回，仍占主动评论额度；`--no-force-gather` 可关；唤醒 4.7 改成每次醒来至少一条
    主动评论（PITFALLS #37）。
  - **生物钟 C 模式（10:21–10:40）**——9×3=27 与 12 上限冲突；新增一天 slots 排程：
    每窗至少 1、全天 ≤12、质量加餐、相邻 ≥20 分钟、skip 只轻醒当前 slot、超窗 missed；
    修掉 skip 结束全天/重掷、计划白占、晚到 4h39、相邻 1 分钟。新增 `test-night-schedule`
    （PITFALLS #38）。
  - **设置页点赞历史（11:49–12:00）**——成功点赞写 `likeLog`（昵称/BV/评论摘要/rpid/时间），
    状态卡新增「点赞历史」；旧 rpid 记录回填真实昵称（PITFALLS #42）。
  - **B站 会话权限 + QQ/B站 鱼群记录（08:35–09:20）**——
    `bili-whale-*` 会话在 `%USERPROFILE%` 用 workspace-write 会因 `WRITE_OWNER` 起不了命令、卡审批；
    新增 `agent.sandbox`（默认 danger-full-access），调度器在 session/created、tick、ensureSession 三处用
    `ctx.permissionPresets.set()` 自动切换，并加「修复会话权限」按钮（PITFALLS #31）。
    QQ 鱼群每次新触发写入 `social-v2.json.fishGuardLog`（重启保留），设置页 QQ 页顶部新增
    「QQ 鱼群保护 · 最近触发」卡（PITFALLS #32）。
    B站 每次 auto 评论/独立点赞的判定写入 `fish-guard.json.fishGuardLog`（30 天/50 条），
    B站 状态卡新增「最近鱼群检查」（PITFALLS #33）。
    鱼群识别放宽：发送者名字**包含「肥鱼」**（位置不限）或**最后一个字是「鱼」**都算
    （`nameContains:['肥鱼']` + `nameSuffixes:['肥鱼','fish','鱼']`；群名判断不放宽），
    真实配置已同步（PITFALLS #34）。
    鱼群判定再支持用户自定义**开头 / 中间 / 结尾**三组词（`namePrefixes` 新增；任一命中即算鱼，
    设置页 QQ/B站 各三组输入；不写死 DSH/吃白饭，群名判断不变）（PITFALLS #48）。
    另修 list/times 输入吞逗号：新增 `ListInput`，输入中允许逗号、失焦规范化（PITFALLS #49）。
  - **Token 防爆破（15:01–15:20）**——新增 `socialV2.tokenGuard`：单会话每日唤醒上限
    （群 20 / 私聊 10）、两次苏醒 ≥2 分钟、每次醒来最多发 8 条、被 @ 可越过 2 分钟间隔立即醒（每日/花费仍生效）、近 24h 花费 ≤¥8；
    鱼群守则先拦、Token 闸后拦；新增 `test-token-guard`（PITFALLS #50）。
  - **设置卡补齐（15:30–15:40）**——Token 7 项可调；衰减卡默认无上限（`maxChars=0`），
    新增 `warnChars=60000` 只告警；chat `onlineShare=0.4`（60% 不看群）标注为 chat-only，
    reserved2 不用（PITFALLS #51）。
    新增 `test-scheduler-permission` / `test-qq-fish-guard`，`test-fish-guard` 覆盖 B站 记录与鱼名规则。
- 进行中（2026-10-23 08:10–09:00）：
  - **鱼群守则修复 + 观看历史（08:10–09:00）**——B站 评论采样补登录态（游客态只回 0~3 条，
    导致点赞目标永远是 0，见 PITFALLS #30）；点赞失败落盘、状态卡、独立 `fish-guard like --bvid`；
    设置页新增「观看历史」页，`debrief` / `watch-video` 写当前角色 `watch-history.jsonl`，
    旧记录从 `bili-memory.json` 补。新增 `test-watch-history`，扩展 `test-fish-guard` / client contract。
    QQ 侧修 chat/reserved 直呼 bypass 与冷却文案。
- 进行中（2026-10-23 05:10–08:20）：
  - **角色人格系统（07:40–08:20）**——每个角色一个目录包（人格卡 + 衰减/全量记忆卡 + B站 行为账本 + 快照）；
    设置页新增「角色」页：新建（可导入人格卡/记忆卡/全量记忆）、加载、立即存档、12 槽自动存档/回档、归档删除。
    加载别的角色会先把旧角色存档，停桥接/生物钟、重置会话、换 `current.json`（epoch+1）再重启；
    B站 工具链按当前角色解析账本路径，cookie/表情包仍全局。旧数据自动迁移成第一个角色（旧目录保留）。
    新增 `test-character-store` / `test-bili-state-paths` / `test-character-api`；插件 `npm test` + audit 全绿（PITFALLS #29）。
  - **QQ 白名单可见可编辑（07:14–07:40）**——`allow.groups` / `allow.private` 以前埋在 QQ 页折叠的
    「白名单与权限」组里；现在 QQ 标签页顶部常驻「QQ 白名单（群 / 人）」卡片：分栏输入、计数、
    chip 单个删除、管理员缺失一键加入、全放行红色警告。原组改成「黑名单（高级）」。
    插件 `npm test` + 真机截图通过（PITFALLS #28）。
  - **产品化去作者名（06:15–06:45）**——设置页、分享/搭话提示词、记忆卡结构标题、默认配置里的
    「角色名 / 主人名 / B站账号名」全部改成通用称呼（角色 / 主人 / 管理员 / 你）或从用户配置读取；
    名字只保留在角色卡与记忆卡/运行数据里。`persona.file` 默认留空并自动发现 `roles/*.md`。
    代码 + 单测完成（PITFALLS #26），`test:audit` / `test:regressions` / 插件 `npm test` 全绿。
  - **定时分享可见性**——用户反馈「设置页看不到定时分享」。分享段挪到 B站 页顶部、默认展开、
    标题写人话，加「立即分享一次」；QQ 页加指路。已完成（截图验收）。
  - **分享形式三次试错，最终定文本链接（PITFALLS #22/#24）**：
    小程序卡（`get_mini_app_ark`）→ 点开「小程序已下架」；手拼 `structmsg` → QQ 换字
    「发送者版本过低」；往 ARK 注入 `qqdocurl`/`scene` → **QQ 静默丢消息**（历史里不存在）。
    用户自己发的 B站 官方分享卡能打开（更新小程序资源后），说明小程序没下架，是 SnowLuma 生成的
    `url` 无效且 ARK 签名不可改。**默认改成纯文本「【B站】标题 + 链接」**，
    `share.cardMode` 三态 `text`（默认）/ `miniapp`（opt-in）/ `off`；旧 `card:true`/`'link'` 收敛到 `text`。
  - **05:51 真机验证 + P0 修复**：「立即分享一次」点了没发——代理 POST 没带 `application/json`，
    桥接 415（PITFALLS #23）。`callBridge` 改为非 GET 一律发 JSON（无参数发 `{}`），UI 常驻 ✓/✗。
    直接调桥接验证 `sent=3`（当时的卡片后来证实显示不了，见上一条）。
  - **待办**：重启 QQ 桥接让 `text` 生效 → 07:00 真机看「标题 + 链接」+ 短评。
- 进行中（2026-10-22）：
  - **CoreEcho 正式制作第一项：管理员身份（QQ ⇄ B站 同一个人）**——设置页两个标签页顶部统一卡片，
    保存时投影到 `ownerQQ` / `bili.owner`，QQ 与 B站 提示词注入「对管理员温柔、绝不回嘴」；
    代码与单测完成，**DSH 已于 14:26 重启，宿主代码生效**。
  - **对齐表「称呼」（14:35，14:45 补单边）**——给群友指定 QQ 号 + B站 UID + 称呼，以后两边只叫这个；
    **只有 QQ 或只有 B站 也能填**；QQ 简报按 ID 匹配（仅设了称呼时带号），B站 简报仍不带 QQ 号。代码 + 集成测试完成，**待重启 DSH 生效**。
  - **记忆卡（15:10–15:55）**——B站账号的长期记忆：角色卡管人设、记忆卡管经历；
    B站冲浪 + QQ 聊天 + 和主人互动都进同一张衰减卡（平台模块），重要度评分、每日模糊/遗忘、80/90/100% 容量告警与压缩、
    QQ/B站 双端注入；另有**全量记忆卡**（所有记忆永久清晰、只存档、不生成 prompt、不常驻），
    默认 10GB 软上限（0=不限）、append-only JSONL + stats，供以后搜索/召回。
    设置页顶部明确标注“当前提示词加载：衰减记忆卡”，全量卡单独面板标“未加载到提示词”。
    多选记忆支持两条独立路径：任意 ≥2 条**合并为一个事件**（可置顶），或主人记录**设为初次相遇**（单条/多条合并）。
    单测 `test-memory-card` / 接线 `test-memory-card-wiring` / 插件集成 `test-memory-card-api` 全绿；
    **待重启 DSH 生效**（宿主侧新代码 + 桥接重启后开始收 QQ inbox）。
  - **B站额度/四类动态/QQ 分享可编辑（16:36–17:05）**——四本账额度从硬编码搬进 `bili.config.json.limits`，
    四类动态（开关/时段/字数/前缀/间隔）搬进 `dynamics`，B站 页顶部显示“今天用了多少”，
    底部接上 `biliBridge.share/dynamics`（QQ 视频分享，保存后重启桥接）；
    同时修 P0：19 位动态 id 精度截断 + `business 17` 误当视频 → 动态回复记错账。
    `npm test` 全绿，契约/精度/快照单测新增；**待重启 DSH + 真机点设置页验证**。
  - DSH 会话日志护栏（字节补丁 + 退出后自动换入）——**代码完成，等下次重启验证**。
  - 插件清理逻辑「硬删除 → 隔离」——代码完成，待重启生效。
  - 工程纪律文档（AGENTS/ROADMAP/PITFALLS/HANDOFF/RISK_REGISTER）——本次新增。

## 3. 路线候选（收益 / 成本 / 风险 / 回滚）

> 每次只挑一行做；开工前把该行的四列补全再动手。收益写「用户能感知的变化」，不要写「重构了 X」。

| 候选 | 收益 | 成本 | 风险 | 回滚 |
| --- | --- | --- | --- | --- |
| A. 会话日志自愈（插件启动时扫描身份错位并隔离） | 补丁失效（DSH 升级）时仍有兜底 | 中（需 zstd 解码或调用 DSH 内部 API） | 低（只读+隔离） | 删脚本即回退 |
| B. 控制台「健康自检」页（服务/端口/权限/备份一览） | 出问题不用再手工排查 27 分钟 | 中 | 低 | 页面隐藏即可 |
| C. 群聊图片/表情的可访问性兜底（CDN 失败重试与降级） | 掉图率下降 | 中 | 低 | 开关回退 |
| D. 文档自动化校验（README 版本/端口/命令与代码一致） | 防「文档比代码旧」 | 低 | 极低 | 删除校验脚本 |
| E. 多平台适配（贴吧 extension 落地；微博已明确不做，2026-10-23 移除占位） | 新场景 | 高 | 中（权限面扩大） | 保持 manifest 关闭 |

## 4. 人工决策点（我往往想不到最优路线，这些必须由用户拍板）

- 优先级取舍（A~E 先做哪个）。
- 涉及**对外发布/发送**的能力（新平台、主动私信、群管理动作）。
- 任何会**改变数据存放位置**的迁移。
- 安全边界的放宽（新模式、新工具面、白名单扩大）。
- 版本号与 Release 节奏。

## 5. 已放弃 / 回滚过的路线（记录为什么，避免重走）

| 路线 | 放弃原因 | 结论 |
| --- | --- | --- |
| 直接 `fs.rmSync` 清理旧工作区 | 不可逆，误删即事故（2026-10-22） | 改为 rename 到隔离区 |
| 从 guard 日志读 DSH token | DSH 0.1.7 起 token 只在内存 | 改离线铸造 Cookie |
| 硬编码 `127.0.0.1:3080` | 端口会漂移（实测 48994/57981） | 统一 `discoverDshBaseUrl()` |
| 用文本工具直接读会话日志判断损坏 | zstd 压缩，头部在压缩帧内 | 必须解码后再判断 |
