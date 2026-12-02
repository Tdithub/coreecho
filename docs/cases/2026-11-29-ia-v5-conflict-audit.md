# IA v5 输入件：设置面 × 设计稿冲突审计（conflict-audit 子 agent 交付，2026-11-29）

> 只读审计，未改任何文件。全部证据来自沙盒 C:\Users\Muxi\coreecho-ia\。
> 契约钉子（scripts/test-client-contract.mjs / scripts/ui-tabs.mjs）逐条核对，标出「动了会让哪条测试红」。
> 本文件是 IA v5 改造的工作清单；最终交付 case 文档另写（2026-11-29-ia-v5-platform-split.md）。

定位基准（设计稿）：CoreEcho = 全局 AI 助手，QQ/B站 只是渠道；三支柱=知识/情感/意志（recallFor 统一入口）；stance 决策坐标系；部署/模型/工具链是全局行动层。

## 【砍】直接违反定位、且已被别处覆盖

1. **OverviewTab.js:253-254** — 「合体层」卡里的第二个「刷新 B站记忆」按钮走 `act("refresh-bili")`→POST /bridge，而同页 :244-247 「B站」卡已用 `api("/memory",{action:"refresh-bili"})` 做同一动作。同一功能两条 API 路径两个入口。砍 L253-254 那一行；grep `refresh-bili` 在 scripts/ 零命中 → 不会红。
2. **OverviewTab.js:250-251** — "QQ→B站记忆 / B站→QQ记忆" 两行开关摘要，与 MemoryTab.js:259-285 两张同步卡、ToolDependencies 平台接入卡三处重复。砍概览这两行（保留 L252 隐私策略版本，那是全局的）。
3. **PurposeTab.js:207-237（+ 调用点 :245）** — `PurposeCarrierStatusCard`：标题「载体状态」、badge 只写「QQ」、正文 :231 "这一句固定由 QQ 私聊发出去"。设计稿里 recallFor 是 core 层统一入口，「载体」概念本身把意志层绑死单一渠道。砍整卡 + L245 调用。
   ⚠️ 两处会红：scripts/ui-tabs.mjs:331,339 断言 h4==='载体状态' 必须存在（已随 v5 改行号，砍时同步删断言）；scripts/test-client-contract.mjs:136 用 `source.indexOf('// ── 目的机制 · 载体选择')` 作为 PurposeCardSource 切片右端——删掉 :207 那行注释会让切片变成 slice(i,-1)。砍的同时必须改这个脚本（:144 查的是 PurposeCarrierCard，少一个 Status，不受影响）。
4. **fields.js:474-476（BILI_FIELDS 最后一组「工具链」）+ fields.js:336（BILI_ADV_CATEGORIES 把「工具链」归进「额度与工具」）** — `F("toolsPath","bili.mjs 路径","留空 = 用合体插件自带的 tools/")` 把全局行动层命令工具链建模成 B站 路径字段；实体是 plugins\coreecho\tools\。UI 侧可直接砍字段和分类项，「用哪套 tools」降级成后端默认。grep toolsPath 在 scripts/ 零命中，后端只有 lib\store.js:63,581 与产物 lib\client.js:1198。
5. **VoiceTab.js:331** — 死注释"网盘入口统一在设置页顶部「获取网盘资源」"与同文件 :519 现存按钮、index.js「P9 已砍掉 head 全局按钮」三重矛盾。砍这行注释。（两个网盘按钮本体不能砍：test-client-contract.mjs:388 钉语音页、:480 钉记忆页。）
6. **死注释/过期文档头（纯文本零引用，直接砍）**：
   - index.js 头部（已随 v5 修复：新注释写 5 板块，:26-35 旧「观看历史」清单已删）。
   - QQTab.js:585-586「── B站标签页 ──」「── B站自动化：今天用了多少（只读）──」留在 QQ 文件末尾（实体 BiliTab.js:10-36）。
   - BiliTab.js:776-778「记忆卡…和下面「双向脱敏同步」分开」留在文件末尾（实体 MemoryTab.js:253-318）。
   - OverviewTab.js:369-371「QQ 鱼群保护 · 最近触发（QQ 页顶部）」留在概览末尾（实体 QQTab.js:11-55）。
   - VoiceTab.js:706「── Embedding 可选安装包 ──」文件最后一行无代码（实体 cards\embedding-pack.js:10，由 MemoryTab.js:250 用）。
   - cards\memory-cards.js:406-408「── 记忆 ──」「── 语音页：语音包安装 / 启停 / 试听 / 触发规则 ──」——语音代码不在本文件。
   - PurposeTab.js:251-253「对话收尾判断」注释块留在目的页（实体 QQTab.js:61-113 ClosureCard）。
7. **fields.js:324-325（QQ_ADV_CATEGORIES 幽灵成员）** — "群管理"、"唤醒与潜水"、"对话收尾" 都不是 QQ_FIELDS 真实组名（真实带「二代 · 」前缀，fields.js:172,208），也不在 QQTab 动态 push 的组里（:443,445,457,460 只 push「二代 · 工具开关/表情包/图片能力/语音」）。components.js:120-122 categoryOf 靠 members.includes(groupName) 匹配 → 死字符串，删掉零影响。已核实。

## 【迁】功能正当，放错板块／错归属

约束：11 个旧 id 不动，以下全部用旧 id 表述落点。

8. **NAV 归属（index.js NAV 表）—— 最高价值一迁**。已完成（v5 提交 e5ad4da）：platforms=[overview,tool-deps]、mind=characters+subs[purpose,voice]、extensions=extensions+subs[qq,bili]、maintain=[diag,advanced]。审计原提案 core=[overview,characters,purpose,voice]，被用户 m00058「总览放平台一起」否决，取 v5 版。
9. **意志层参数物理位置：PurposeTab.js:13 `setP = set(["purpose",key])` + :240/:246 解构 setQqPath** — 全部写进 qq.purpose.*。设计稿说 recallFor 是 core 层统一入口。迁到 unified.purpose.*（跨域设置写 ~/.dsh/coreecho/config.json）。后端 lib\index.js:3158,3171,3184,3194 硬编码 carrier:'qq'、lib\store.js:429-432 pet 归一要跟着读新键。**过渡做法**：UI 迁到 purpose 页（已完成，id 不变），物理键先留 qq.purpose.* 并在卡上标「待迁合体层」，避免一次动两层。
10. **语音的 QQ 物理键：VoiceTab.js:500-511** — voiceCfg=qq?.socialV2?.voice、setVoiceFlag→setQq("socialV2.voice.enabled")、:482/:608 语音包目录写 qq.voicePacks.dir、:703 触发规则。迁物理键到 unified.voice.*；UI 留 voice 页（已迁心智板块）。QQTab.js:460-472「语音」组砍重复输入只留指路——注意 fields.js:328 分类成员「语音」要同步处理。
11. **模型/部署选择：QQTab.js:214-427 ModelSettingsCard（调用点 :499）** — 调 /dsh/model、/dsh/follow-default、/dsh/effort，:424 自己警告"会同时修改 DSH 全局默认模型"。迁到 overview（与 :296-309 向量模型 select 同桌）。⚠️ test-client-contract.mjs:473-478 查字符串（ModelSettingsCard/dshModelSelect/dshEffortSelect/"会同时修改 DSH 全局默认模型"），跨文件搬只要字符串原样带走就不红。
12. **全局 DSH 连接与模型跟随：fields.js:71-81「连接与身份」组** — dsh.baseUrl/authToken/allowRemote/followDefaultModel/agentPreset/workspaceTitle/sessionCwd 全写在 QQ 配置。迁 unified（overview 或 advanced 的合体 scope）。⚠️ test-client-contract.mjs:126,118 断言 qqPaths 不含 allow.groups/allow.private/deny.*。
13. **联网搜索与 apiKey：fields.js:297-308（QQ_FIELDS「联网搜索」组）** — webSearch.provider/apiKeyEnv/apiKey(L300 kind password)/baseURL/apiSearchURL/model… 是全局能力+凭据，埋在 QQ 第 19 组。迁 overview 或 advanced unified scope。
14. **全局 agent 形态/成本/上下文/学习：fields.js:203-206（engine.mode/cost.peakOffload/wait.mode）、:239-260（context.rollover*）、:287-296（slang.*）** — 键在 socialV2.* 壳里。迁 unified；UI 落 overview（形态与成本）+ memory（黑话学习属知识支柱）。
15. **行动层工具面：QQTab.js:443（socialV2.tools.<key>）+ :118-125 ToolProfileArea（full/balanced/compact）+ fields.js:311-319 TOOL_LABELS** — 设计稿 13 工具/危险命令拦截是全局的。迁 overview；TOOL_LABELS 拆「平台工具」+「全局工具」。⚠️ fields.js:44 costBadgeOf 正则 /^socialV2\.tools\./ 与 test-client-contract.mjs:13/:20/:66 的 where 字符串（"QQ 页 · 二代 · 工具开关"等）指向 QQ 页，迁完要同步改。
16. **SnowLuma 安装/依赖：ToolDependencies.js:90-116（SnowLuma 卡 :101 launcherPath、:103 官方下载页、:104-108 检测/手动选择/start/stop）+ :19-60 检测函数 + :119-132 导入 modal** — SnowLuma 是 QQ 的 OneBot 网关（平台专属），坐在全局页。迁 qq 页。⚠️ test-client-contract.mjs:398-405 钉死五个字符串（"手动选择已安装的 SnowLuma"/"导入 SnowLuma 的安装位置"/"SnowLuma.exe —— SnowLuma2 目录里的主程序"/"不会下载、不会安装…"/browseNative("file",…"snowluma")），整块带走；fields.js:82-95「SnowLuma」12 字段本来已在 QQ_FIELDS，两边合流。
17. **QQ 账号装载 modal：OverviewTab.js:117-221 + 调用点 :313**（/snowluma/accounts、/snowluma/load、:182 SNOWLUMA_WEBUI_PASSWORD_MISSING/SNOWLUMA_WEBUI_LOGIN_FAILED/SNOWLUMA_WEBUI_AUTH、:214-216 WebUI 密码）→ 迁 qq 页。test-api-dispatch.mjs:17 只钉路由不钉页面位置，安全。
18. **一键安装 = QQ 平台初始化：DiagnosticsTab.js:44-84 + 164-215 installModal**（:181-182 主人 QQ、:183-191 群白名单勾选、:185 "装好后把她拉进群…"、:192 只有勾选的群加白）→ 迁 qq 页。全局维护页只留 :85-100 doctorFix、:101-118 backup/restore、:147-154 体检/路径。
19. **桥接日志：DiagnosticsTab.js:158-162 logBlock** — 「桥接日志」迁 qq 页，插件日志留 diag。
20. **B站/QQ 详设整包** — BiliTab.js:723-763 AdvancedSettings（FieldGroups/ FishGuardStatusCard /AutomationCard/凭据/BiliQrModal :308-431/TasteEditor :438-597/待审核）与 QQTab.js:521-582 AdvancedSettings → 已随 v5 成为「扩展」板块子页（=扩展包详设），语义就位。
21. **管理员卡两处重复：QQTab.js:501 与 BiliTab.js:710 同一个 unified.admin** — components.js:390 AdminCard 是"一处改，三处写"（test-admin-config-api.mjs:4,167-179），不是值冲突但是两个入口。迁：overview 留一份 AdminCard，QQ/B站 页各留一行只读摘要+指路。⚠️ test-client-contract.mjs:416 "核查 UID 与昵称"、:456 "保存管理员并重启桥接" 是字符串钉子。
22. **白名单/黑名单：QQTab.js:502/509（components.js:579,639）+ OverviewTab.js:231 又显示一份数量** — 卡留 qq 页（正确归属），砍概览那两行数量显示。⚠️ test-client-contract.mjs:103-126 大量钉住白/黑名单字符串与"只在卡片里编辑"（:126 断言 qqPaths 不含 allow.groups/allow.private）——别把这些字段迁进 QQ_FIELDS。
23. **鱼群保护双边两套：QQTab.js:11-55 QqFishGuardStatusCard（/fish-guard/qq，调用 :539-540）vs BiliTab.js:91-191 FishGuardStatusCard（/bili/fish-guard，调用 :725）+ fields.js:146-171 vs :411-442** — 正当的平台专属能力，不合并；已随 v5 各进 qq/bili 扩展子页。⚠️ test-client-contract.mjs:201-202,234-250 与 ui-tabs.mjs 双重钉住两套卡 → 只能迁位置不能砍任一套。
24. **角色定义里的 B站 账本：CharactersTab.js:54** "一个角色 = 人格卡 + 衰减记忆卡 + 全量记忆卡 + B站 行为账本" → 改成"各平台行为账本（当前：B站）"，实体留 characters 页。

## 【标】保留，但必须改文案/标签才符合定位

25. **MemoryTab.js:253-318「双向脱敏同步（QQ ⇄ B站）」整块** — 硬编码双边，不是设计稿的「源→目标」注册表驱动。根因在后端：lib\memory.js:102,276,316,353-368、lib\store.js:98,109、lib\index.js:56,221,594,1021,1377,1740,2232、lib\scheduler.js:166、lib\extensions.js:377 全是 qqToBili/biliToQq 字面量。UI 侧只能标：组标题改「记忆同步通道（当前：QQ ⇄ B站）」+一句"接第三个平台的适配器后这里变成通道列表"。⚠️ test-client-contract.mjs:359-366 钉住 `const biliToQq =`/`setBiliToQqToggle(e.target.checked)`/`只同步这些群`+IdListEditor/includeGroups → 文案可改，标识符不可改。
26. **index.js:263-268 / :318-328 biliToQqToggle 折进 qq.biliBridge.memory.enabled（哨兵键 unified.__biliToQqToggle）** — B站→QQ 记忆开关物理位置在 QQ 配置里。标「待迁 unified」，与 25 同批。
27. **OverviewTab.js:248-254「合体层」卡标题** — "合体层/合体插件"是旧命名残留（另见 :224、components.js:706、fields.js:475、AdvancedTab.js:35-38 scope 标签）。统一改「全局层 / unified」。纯文案；test-client-contract.mjs 未钉"合体层"（scripts 里的命中全是后端注释/断言文案，不查 UI）。
28. **OverviewTab.js:267-280 启动勾选四项 qq/bili/voice/vector（:316）** — 两个平台与两个全局组件并列。标：分成「平台」与「全局组件」两组，文案写明"平台项由对应扩展的启动开关决定"。⚠️ test-client-contract.mjs:173,180 钉「一键启动 CoreEcho」「一键停止（全部）」「语音分支」「voiceBranch」，:184 钉「去 QQ 页改启动开关」「去 B站 页改启动开关」，:182 反向钉 !一键启动（含 SnowLuma），:183 反向钉 !随 DSH 启动自动拉起 QQ 桥接 → 只许改分组不许改这些字符串。
29. **CharactersTab.js:141 sceneLabels 的 pet:"桌宠" + :305-306 场景说明提桌宠；MemoryTab.js:243 platform==="pet"?"桌宠"** — PurposeTab.js:208 已宣布宠物载体移除，人格场景没同步。标：去掉桌宠标签（保留后端读旧数据分支）或注明"已停用，仅为老人格卡兼容"。⚠️ test-client-contract.mjs:194 只钉 QQ 群聊&&QQ 私聊，:146 反向钉 !function PetTab，ui-purpose.mjs:119 反向钉 !触发载体&&!桌宠气泡/语音 → 删 pet 标签不会红。
30. **CharactersTab.js:305-306 warnbox** "不同平台之间不保证隐私完全隔离，请谨慎填写；出了事不负责。" — 与设计稿「隐私闸 lib\privacy.js 统一」直接矛盾。改成"跨平台搬运一律过统一隐私闸（lib\privacy.js），私信/私聊永不跨平台"，删"出了事不负责"。
31. **VoiceTab.js:579-595「下载链路」mirror 组（ghfast.top/gh-proxy.com/ghproxy.net）+ :596-613「安装目录」** — 全局下载配置却在语音页；:599"改完要重启桥接"重启的是 QQ 桥接。标：迁 overview（与 11/13 同区）或改文案"影响所有离线包下载（语音+向量模型）"。
32. **ToolDependencies.js:70 数据源 overview?.platforms（=lib\platforms.js:103-113 list() 静态表）而不是 statusAll()（:115-131）** — 所以 :82-84 B站 卡没有运行态点、:78-81 QQ 卡运行态其实来自别处。后端管道已在（lib\index.js:221 setStatus('bili')、:3667 /platforms → statusAll()），只差把运行态接进 overview 的 platforms 字段。**这是「平台=只连接状态」成立的技术前提，标「待接线」——本次 v5 第一批就做**。
33. **lib\platforms.js:21-27 PLATFORM_CAPABILITIES（5 项）vs extensions manifest capabilities 是两套命名空间** — qq manifest ["actions","qq.lifecycle","qq.snowluma","qq.mode","qq.guard"]、bili 8 项 bili.*、sts2 qq.command、bili-live ["actions","memory.read","memory.write"]；normalizeAdapter :40-42 静默过滤非白名单能力。extensions\README.md:60 说 api.bili.run 需要 "bili.run" 而 bili manifest 没有 → 按文档写的扩展拿不到能力。标：词汇收敛或扩命名空间；被过滤的事实要在 UI 可见（ExtensionsTab.js:46-59 现在直接打印原始 capabilities）。
34. **ExtensionsTab.js:47-49 infobox** "后续功能从这里接：杀戮尖塔启动器、B站自主直播、贴吧" — 把贴吧（平台适配器 planned，lib\platforms.js:32,:143 永不加载）当扩展讲，概念混淆；sts2 声明 platforms:["qq"]、bili-live 声明 platforms:["bili"]，扩展/平台两层在 UI 上是糊的。改标签：区分「平台适配器（渠道）」与「功能扩展（能力包）」。
35. **AdvancedTab.js:35-38 scope 三项 = QQ config.json / B站 bili.config.json / 合体 unified config** — 按物理文件为轴。唯一诚实的视图，保留，标一句"物理文件布局，非设计分层；未来按平台注册表重组"。
36. **PurposeTab.js:181-182 素材窗口 materialWindowHours(QQ 72h)/biliWindowDays(B站 7d) + :192 purpose.ownerUin + :43 "这会真的发 QQ 消息"** — 意志层取材按平台写死双边。标：改成"每个已接入平台一个窗口（当前 QQ / B站）"，与 9 同批。
37. **cards\token-budget.js:182 CostCard（挂 QQTab.js:499）+ SaveTokenEntry（:500）** — 全局 token 预算挂 QQ 页，:191 /bridge token-summary、:218 session-reset、:224-229 labelOf 只认 group:/private: 前缀。标：迁 overview；labelOf 要扩到其他渠道会话键。⚠️ test-client-contract.mjs:13,20,66,168 的 where 字符串（"QQ 页 · …"）同步改。
38. **QQTab.js:547-551「定时分享视频到群」指路卡 + BiliTab.js:42-85 QqShareSection（调用 :718，fields.js:340-353 QQ_BILI_SHARE_FIELDS 全为 biliBridge.*，value 读 qq、set 用 setQqPath）** — 方向指路正确。标：fields.js:345,352"留空 = 跟随 allow.groups"把出站目标硬绑 QQ 白名单；:347-348 miniapp"已下架不推荐"选项该砍（test-client-contract.mjs 未钉 miniapp 字符串，只钉 QQ_BILI_SHARE_FIELDS 是数组 :38）；语义上叫「源 B站 → 目标 QQ 通道」。

## 最后一节：「平台板块只显示连接状态」怎么落才不丢配置能力

现实约束：client-src/index.js:61-62 明写 ExtensionHost 只做后端 registerApi 路由、不提供 UI；qq/bili manifest 无任何 UI 声明字段；ExtensionsTab.js:46-65 只能给「启用/停用+重载+裸 JSON」。所以「详设跟着扩展走」今天不通——除非走下面这个不需要新宿主能力的折中。

**推荐方案（已按 v5 落地）**：把 qq/bili 两个旧 id 就地转义成「该平台扩展的详设子页」，把「只连接状态」放到板块落地页。

1. **连接状态 = 唯一一处注册表视角，落在 platforms 板块落地页（tool-deps 节）**。实体 = ToolDependencies.js:74-88「平台接入」三张卡（QQ :78-81 / B站 :82-84 / 贴吧 :85-88）。要做两件事才成立：① 数据源从 overview?.platforms（静态 list()）换成 statusAll() 背书的运行态（第 32 条）；② 每张卡加「打开该平台插件设置 →」按钮 goTab("qq")/goTab("bili")——id 不变，goTab/后端 evidence.tab/旧书签全部照旧。贴吧卡保持"预留、无设置入口"。
2. **qq/bili 两个子页 = 该平台扩展的详设（配置能力全在这里）**。收纳：16 SnowLuma 安装、17 账号装载 modal、18 一键安装、19 桥接日志、22 白/黑名单、23 鱼群保护、QQTab.js:521-582/BiliTab.js:723-763 两坨 AdvancedSettings、BiliTab.js:199-301 WatchHistoryCard、:308-431 BiliQrModal、:438-597 TasteEditor。
3. **平台子页顶部只留一行状态摘要+一个启停开关**。PlatformStartCard（components.js:707，调用 QQTab.js:490/BiliTab.js:702）保留——unified.platforms.start.{qq,bili} 唯一真相（:706 注释），test-client-contract.mjs:169-172 钉死。其余运行态点/端口/PID/模式/白名单数量只在 tool-deps 接入卡+overview 启动卡上看，重复显示行（OverviewTab.js:231）按 2/22 砍。
4. **全局的东西一律上移 overview**：模型与思考强度（11）、DSH 连接（12）、联网搜索 apiKey（13）、agent 形态/成本/上下文（14）、工具面（15）、语音总闸与下载链路（10/31）、token 预算（37）、管理员身份（21）。purpose/voice 已进 mind 板块（8）。
5. **等宿主支持「manifest 声明 UI」那天**：按 index.js:61-62 自己写的路线——扩展往 TAB_REGISTRY append {id,label,component,needs}，qq/bili 内联页原样换成扩展自带组件（id/needs 语义不变，纯替换实现）。在那之前 ExtensionsTab 列表给每个已启用扩展加「设置 →」按钮指向对应子页（qq/bili 有，sts2/bili-live 显示"仅 JSON"）。

**为什么不选另外两条路**：① 把详设塞进 ExtensionsTab 的 JSON 表单——ExtensionsTab.js:62-64 只有裸 textarea，塞 19+14 组字段等于重写 FieldGroups 宿主，且 test-client-contract.mjs 上百条字符串钉在 qq/bili 页组件上（:103-126,169-184,224-250,356-366,398-405,411-420），代价远超收益。② 平台页直接只剩状态、详设进 advanced 参数树——AdvancedTab 是按物理文件的裸树，用户会丢掉白名单/鱼群保护/扫码/口味权重这些需要校验和交互的配置（IdListEditor components.js:539、ListInput :21 吞逗号修复、WindowsEditor :732），等于功能倒退。

**动刀顺序（风险低→高）**：先砍 1/2/7 条和第 6 条死注释（零钉子）→ 再改 25-38 标签文案（只动字符串，避开钉子标识符）→ NAV 重排（已完成 e5ad4da）→ 9-24 搬迁（每迁一项先核对钉子字符串）→ 最后 25/26/32/33 需要后端改的（qqToBili/biliToQq 通道化、statusAll() 接线、capabilities 词汇统一）。32 例外：它是「平台=只连接状态」的前提，本次第一批做（纯前端可完成：overview 已有 /platforms 可调）。
