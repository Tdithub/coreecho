// Safe audit suite: fixtures and mocks only, never production QQ/DSH.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));

// 跳过用专门的退出码（见 scripts/lib/test-gate.mjs）：77 = 「环境不在，明确跳过」。
// 既不算 passed 也不算 failed —— 但**必须在总行里报出来**，否则又会回到「静默通过」。
const SKIP_EXIT = 77;
const tests = [
  'test-audit-bridge.mjs', 'test-audit-protocol.mjs', 'test-audit-protocol-helpers.mjs',
  'test-audit-security.mjs', 'test-audit-security-mcp.mjs',
  'test-audit-setup.mjs', 'test-audit-setup-guards.mjs',
  // QQ scoped 工具：晚注册的全局危险工具也要补装 Schema 限制。
  'test-qq-tool-restrict-events.mjs',
  // DSH Desktop 安装目录里的 node 解析；bridge/scheduler/setup 共用同一个入口。
  'test-node-path.mjs',
  // DSH 会话队列（inbox 投影）解析：0.2.0 把队列从 control baseline 的
  // `value.queues[<id>]` 挪进了 `value.projections[<id>].values.inbox`。
  // 认错形状的后果不是"少清几条"，而是**每一次退役会话都抛错**、旧任务继续跑，
  // 且只留下一行日志 —— 必须有登记期断言钉住（活 DSH 侧的实测见
  // scripts/test-dsh-session-retire.mjs）。
  'test-dsh-inbox-projection.mjs',
  'test-md-to-plain.mjs', 'test-slang-learn.mjs', 'test-mux-reconnect.mjs',
  // DSH 端口漂移兜底：401/200+SERVER 才算 DSH、别的 Web 服务不算、回环之外不覆盖。
  'test-dsh-port.mjs',
  // 老/内嵌宿主只给 /api/events 快照：remote.mux 404 才降级，正常用户仍走推送。
  'test-events-fallback.mjs',
  // 鱼群保护：QQ 的鱼名/密度/连续刷屏判定 + B站的鱼楼层/聚拢/点赞纯逻辑（不发真请求）。
  'test-fish-guard.mjs',
  // QQ 鱼群触发记录：social-v2 的 fishGuardLog/当前冷却/lastFishGuard → 设置页表格。
  'test-qq-fish-guard.mjs',
  // 人的黑名单（deny.users）：无论在哪个群/私聊都不响应；拦截点必须早于入库与唤醒，
  // 且旧控制台保存白名单时不得清空它（2026-10-23 用户要求）。
  'test-blacklist.mjs',
  // 跨平台自我识别 + 来源判断：转发聊天记录不能被说成 B站 内容；B站 侧要认得出
  // 自己的 QQ 资料卡（QQ 号打码）；桥接落的 self-identity.json 能被插件读到。
  'test-self-identity.mjs',
  // 早安问候：08:00 重启丢枪的补发/重试逻辑 + reserved2 必须真调发送工具的提示词。
  'test-greeting.mjs',
  // 孤立代理项：截断劈开 emoji → 提示词进模型 API 就 400（桌宠对话一直 400 的根因）。
  'test-safe-text.mjs',
  // 出站 outbox：连接失败入队、上线补发、去重、策略失败不反复重试。
  'test-outbox.mjs',
  // 出站身份闸：B站 评论/私信/动态/分享发送前拦主人/别人的账号标识（只许自己互认）。
  'test-identity-guard.mjs',
  // 观看历史：追加/去重/轮转/旧记忆回填/评分合并，以及 debrief·watch·角色迁移的接线契约。
  'test-watch-history.mjs',
  // 观看历史的「操作」：评论分类（主评论/鱼群聚拢/回复/搭话）、收藏、动态、挂到哪次观看。
  'test-watch-actions.mjs',
  // B站 选题器：偏好权重/配额/轮转搜索/去重（含观看历史）纯逻辑。
  'test-feed-core.mjs',
  // 「一键抓取偏好关键词」：抽词/停用词/标签直取/包含合并/已有偏好排除。
  'test-pref-scan.mjs',
  // B站 扫码登录：鱼号/主人号归属校验（不能互相覆盖、新用户可绑定）。
  'test-bili-qr-login.mjs',
  // B站 每日分享 → 自己的动态：和四类动态共用 daily-dynamic.json，至少隔 gapMin 分钟。
  'test-share-dynamic.mjs',
  // 生物钟 C：每窗至少 1、全天 ≤12、相邻最小间隔、skip 不结束全天、错过不补。
  'test-night-schedule.mjs',
  // 上线补历史消息（socialV2.history）：默认开、水位/去重/黑名单、桥接启动补看离线消息、
  // history 唤醒提示与快照标记（VM 夹具网关，不连真 QQ）。
  'test-history-catchup.mjs',
  // 目的机制（主动找主人）：从近期 QQ+B站 记忆提炼目的、安静时段/每日上限/重试/去重，
  // 以及真实 bridge.js 里的预览/投递/发送回执/回合回执接线（VM 夹具，不连真 QQ）。
  'test-purpose-engine.mjs', 'test-purpose-wiring.mjs',
  // 对话收尾判断：自己/对方继续意愿、话题闭环、未答提问先答、收尾≠潜水、
  // 冷却只压普通概率唤醒；以及真实 bridge.js 的 close 接口/提示词/重开接线
  // （VM 夹具，不连真 QQ）。
  'test-conversation-closure.mjs', 'test-closure-wiring.mjs',
  // 平台启动开关：QQ/B站 各自「是否启动」的唯一真相 + 旧 bridge.autoStart 迁移
  // （2026-10-24 用户要求；只碰临时 DSH_HOME，不启停真实桥接）。
  'test-platform-start.mjs',
  // B站 会话权限：workspace-write 在 C:\Users\Mieksido 起不了命令 → 自动切 danger-full-access。
  'test-scheduler-permission.mjs',
  // B站生物钟会话归组：新会话 workspaceId，旧版无工作区服务才退回专用 cwd。
  'test-bili-workspace.mjs',
  // B站评论/@监听的 TDZ 回归：程序错误不能被 catch 吞成网络错误。
  'test-bili-listen-error.mjs',
  // B站收件箱坐标：@ 一级评论补 root=source；resolveLatestReply 按 source rpid 找。
  'test-bili-reply-coordinates.mjs',
  'test-token-economy.mjs', 'test-qq-model-view.mjs', 'test-qq-preset-contract.mjs',
  'test-reply-wait.mjs', 'test-preset-prompt.mjs', 'test-role-card.mjs',
  // 管理员身份（QQ ⇄ B站 同一个人）+「对管理员温柔 / 绝不回嘴」提示词：
  // 号码规范化、旧字段推导、保存冲突、QQ/B站 两份提示词（B站 不得带 QQ 号）；
  // 以及真实 bridge.js 源码里的接线（唤醒 / 角色提示 / 消息标记）。
  'test-admin-identity.mjs', 'test-admin-prompt-wiring.mjs',
  // 管理员温柔模式：默认关闭 / 开启风险弹窗 / 关闭时上下文取舍 / 丢弃上下文重置。
  'test-admin-gentle-ux.mjs',
  // 通知通道：桌面 toast 转义 / 捕获 stderr；QQ 推送只走控制台专用端点。
  'test-notify-channels.mjs',
  // 语音提示词：不再写死默认关闭；按当前状态/VOICE_* 错误码判断。
  'test-voice-prompt-fix.mjs',
  // 黑话学习：waiter 先注册、缺 turn/start 兼容、超时不再误判会话。
  'test-learner-turn-wait.mjs',
  // 四类动态：空前缀不加；旧默认前缀不复活；DSH_HOME/COREECHO_BILI_CONFIG 同源。
  'test-bili-prefix-config.mjs',
  // wait 积压：立即返回、有界批量、群聊不整段倒给模型。
  'test-v2-wait-batch.mjs',
  // 备份轮转：真实带扩展名/横线时间戳文件名必须正确分组，keep 必须生效。
  'test-backup-prune.mjs',
  // 媒体兜底：p.qpic/gxh 候选、失败标签兜底、非多模态文字路径。
  'test-media-fallback.mjs',
  // 人格层读取：tone 必须读 persona.tone.md，不能回落核心。
  'test-persona-layer-read.mjs',
  // B站 shots 缓存：超期/超量清理，不碰新文件/未知文件。
  'test-shots-cache.mjs',
  // 作息时间窗：跨午夜、全角冒号、非法时间；listenTick 不再同名 L。
  'test-time-window.mjs',
  // QQ @：@我 + @别人不能一票否决；self_id 缺失回退 selfUserId。
  'test-qq-at.mjs',
  // 模型设置：客户端 → 宿主代理 → 桥接；保存不是已应用，selectModel 回执才是。
  'test-model-settings.mjs',
  // QQ 工作区跟随 DSH 默认模型 + 不认 reasoningEffort 的模型回退。
  'test-dsh-model-follow.mjs',
  // 跟随开关的宿主代理路由（2026-11-03：前端有、宿主漏注册 → 404）。
  'test-dsh-follow-route.mjs',
  // 设置页连续保存：成功必须回传/同步 stamps，warning 不能当 error。
  'test-config-save-stamps.mjs',
  // B站沉默逛 + 评论年龄闸：工具硬拦、带 code/hint。
  'test-bili-interact.mjs',
  // 记忆卡：重要度评分 / 主人锚点 / 每日模糊与遗忘 / 80·90·100% 容量 / 提示词裁剪 / 隐私 scope。
  'test-memory-card.mjs', 'test-memory-card-throttle.mjs', 'test-memory-card-wiring.mjs', 'test-memory-sharing.mjs',
  // 旧快照不许覆盖新卡：盘上更新 + 内存更少 → 拦，一个文件都不写，留一行证据（PITFALLS #187）。
  'test-stale-card-write-guard.mjs',
  // 人物卡：眼前这个人是谁（档位/份数/关系事件）+ 只带当前会话里他自己的事；sensitive 与别处记忆不上卡。
  // 衰减曲线（按人分档）：分档系数乘进维持率、tsOf 坏值不误杀、immutable 豁免、一年过期、容量保护、写回由 curve.writeClarity 控制。
  'test-person-card.mjs', 'test-person-card-wiring.mjs', 'test-relations.mjs',
  'test-person-decay.mjs', 'test-segment-curve.mjs',
  // 召回评测集：三道路（向量召回 / 全量档案关键词 / 记忆卡取舍）的期望命中、hit@k 与 MRR。
  'test-recall-eval.mjs',
  // 注入可观测 + 待审隔离区：memory-injection-log.jsonl 写了什么、矛盾/低置信记忆默认不进注入、完整卡保留、关掉零行为变化。
  'test-injection-observe.mjs',
  // 向量记忆：独立存储/索引/检索/敏感过滤/客户端错误；memory.mode 只影响读取。
  'test-vector-memory.mjs', 'test-vector-memory-wiring.mjs', 'test-vector-memory-plugin.mjs',
  'test-vector-memory-bridge.mjs',
  // 向量检索短 TTL 缓存：revision 失效 / ttl 过期 / 去重留在可见性过滤后 / 组合不改语义。
  'test-vector-recall-cache.mjs',
  // 检索路由分流：按消息类型（时间窗口/最近上下文/纠错/状态寒暄/低信息/长期记忆）决定要不要注入长期记忆 + 给什么 guard。
  'test-memory-route.mjs', 'test-memory-route-wiring.mjs',
  // 元认知：知识来源（亲历/推断/转述）+ 置信度（检索乘权 / 命中回冲，默认关）。
  'test-metacognition.mjs',
  // 联想网络 A_ij：建边/边衰减剪枝/传播激活检索（大纲 §5，默认关）。
  'test-associative-network.mjs',
  // 情绪动态衰减（fading affect bias）：I/V⁺/V⁻ 按 label 每日消退，负性更快（大纲 §4，默认关）。
  'test-emotion-fade.mjs',
  // 图式层 schema：反复经历聚成稳定认知节点，注入「稳定认知」节（大纲 §7，默认关）。
  'test-schema.mjs',
  // 伙伴「自我」聚合（P0）：图式(世界观)+立场(价值观)+人格(身份)+状态 → 自我对象 + 可注入文本。
  'test-self-model.mjs',
  // 存储权重三效应：情绪饱和 / 峰终 / 间隔重复（大纲 §4.1/§4.2/§4.4，默认关）。
  'test-weight-effects.mjs',
  // 情绪预测 + 趋近/回避决策：cue → 相关记忆按 W×confidence 加权聚合 → 倾向 + 证据（大纲 §14.2，默认关）。
  'test-predict-affect.mjs',
  // 隐私闸门 venue-gate：场地三档（public/semi-public/private）× 记录天花板，守注入/召回前最后一道过滤（默认关）。
  'test-venue-gate.mjs',
  // CORE 终端：语气判定 + 场地过滤 + 图式 + 情绪预测/决策 合成只读入口（默认关）。
  'test-core-terminal.mjs',
  // 好感维度 liking：面向对象的效价聚合（target × W×confidence 双效价，默认关）。
  'test-liking.mjs',
  // 遗忘曲线：W 连续值驱动（λ=λ0·e^(−ρI)·g(label)）+ 淡化池状态机（大纲 §4.5/§6，默认关）。
  'test-forgetting-curve.mjs',
  // [spec-sync-2026-12-01] 默认值 ↔ 设计稿对账：把 v30/v33 已经改过、但代码停在旧值的参数
  // （SLEEP_EMO_DECAY 0.05→0.002、FLASH_DECAY_FACTOR 0.3→0.5、G_LABEL 收敛）钉成断言；
  // 用户拍板值（λ0=0.01、forgetting.enabled=true）单独锁，防止被"对齐设计稿"改回去。
  'test-spec-defaults.mjs',
  // [localpatch:emotion-reactivation] 设计稿 v24 回想闭环第④步「情绪再激活」：
  //   new_V = clamp(RHO_V·V_cur + G_REXP·mean(唤起), 0, 1)。守三件事：算术（两通道分开夹紧）、
  //   口径（只算 rel≥0.4，全低于门槛退回全部 picks）、以及「没想起东西就原样返回」。
  //   同时钉住工程约束：不带 mood / enabled:false 时 reactivation 必须为 null。
  'test-emotion-reactivation.mjs',
  // [localpatch:mood-single-writer] V_cur 的单写者：回想算出的 after 由谁落盘、从哪读回来。
  // 守五件事：归一（Vcp/Vcn·Vp/Vn·裸 V）/ 只写一次（差 <1e-4 不写，否则 60 秒一跳写 6MB 卡）/
  // 读卡优先（mood.json 只是先验）/ 邮箱 only-once / 全仓只有 core/memory-card.js 赋值 moodValence。
  'test-mood-single-writer.mjs',
  // [localpatch:core-runtime] Layer 1.5 宿主无关运行时：核心能不能脱离 DSH 插件活。
  // 静态钉住 runtime/ 不许 import plugins//src/bridge；临时目录里真跑 ingest→tick→decide→renderBlock；
  // decide 只读不写盘；tick 失败必须返回 code/error/hint。
  'test-core-runtime.mjs',
  // [localpatch:desktop-host] 第二条腿：核心脱离 DSH 也能活。用子进程真跑 desktop/main.mjs 的
  // --help/--status/--once（坏配置降级、坏卡退 1 带 code），并断言桌面宿主自己认得收件箱事件。
  'test-core-desktop-host.mjs',
  // [localpatch:single-writer] 写者互斥：同一数据目录只许一个写者。独占创建 + 存活探测 + 陈旧锁接管，
  // 只删自己的锁；只读的一方不拿锁。
  'test-core-lock.mjs',
  // [localpatch:three-pillars] 设计稿 v50 三支柱纯函数层（知识图 / 意志 recallFor / 情感多标签）
  // + 价值立场 stance + 上下文连续 + 人格卡候选审查。recall-purpose 引 stance、mind-model 引两者。
  'test-recall-purpose.mjs', 'test-mind-model.mjs', 'test-context-continuity.mjs', 'test-persona-review.mjs', 'test-cognition-line.mjs',
  // [localpatch:user-model] 用户认知卡：跨会话聚合主人证据，稳定/近期/假设三分，范围阶梯与显式确认慢更新。
  'test-user-model.mjs', 'test-user-model-maintain.mjs', 'test-user-model-miner.mjs',
  // [localpatch:agent-toolbox] 助手工具层 + 行动层多步循环（设计稿 v44–v48）：13 工具安全执行器 + agentic 循环。
  'test-agent-toolbox.mjs', 'test-agent-loop.mjs',
  // [localpatch:attention-gate] §9 注意力门控 7 因子已并入 brainline.js 内部（唯一实现，带滞回带）；
  // attention-gate.js 删除（双实现收口）。attend-gate/enforce 是唤醒门控（§12），与 §9 无关，保留。
  'test-attend-gate.mjs', 'test-attend-enforce.mjs',
  // [localpatch:agent-runtime] 助手服务装配：配置门控 + 真实依赖注入，作为生产接线入口（默认关）。
  'test-agent-runtime.mjs',
  // [localpatch:standalone-tool] 独立命令执行实测：createAgent 注入真实 deps，write_diary/read_diary 真跑。
  'test-standalone-agent-tool.mjs',
  // [localpatch:decision-trace] 决策链 trace（P3）：场景→感知→世界模型→醒睡→行动 依据收成一份可回放结构。
  'test-decision-trace.mjs',
  // [localpatch:terminal-process] 终端唯一处理入口：场景→感知→场景闸工具→工具→回复→trace 一整条。
  'test-terminal-process.mjs',
  // [localpatch:intent-detect] 消息意图识别（命令/询问/倾诉/分享/寒暄）：规则兜底 + 可注入模型。
  'test-intent-detect.mjs',
  // [localpatch:memory-stage] 记忆分层状态机：感时→长期→归档 + 90 天模拟。
  'test-memory-stage.mjs',
  // [localpatch:t7-observability] 收尾→安静那一行必须收尾当刻就写（无限期潜水也要有）。
  'test-rest-wire.mjs',
  // [localpatch:schema-on2] 图式聚类倒排索引：一致性逐位对照 + 性能基准。
  'test-schema-on2.mjs',
  // [localpatch:memory-intent] 记忆操作意图识别：keep/letGo/盘点 规则 + 目标匹配。
  'test-memory-intent.mjs',
  // [localpatch:skill-panel] 技能板块：开关/场景/能力门槛/预算。
  'test-skill-panel.mjs',
  // [localpatch:skill-catalog] 技能卡读盘：front-matter/目录/坏文件隔离/与 core 拼接。
  'test-skill-catalog.mjs',
  // [localpatch:skill-catalog] 技能层接线：bridge 真的读盘并按场景选段、默认关不读盘。
  'test-skill-catalog-wiring.mjs',
  // [localpatch:persona-priority] 撞车让路顺序：五轴仲裁（旧人格卡「芯骨叶」接入）。
  'test-persona-priority.mjs',
  // [localpatch:prompt-budget] 注入预算分配：封顶/保底/注水/截断。
  'test-prompt-budget.mjs',
  // [localpatch:prompt-budget-wire] 预算接线：bridge 真的调它、默认关时不改输出。
  'test-prompt-budget-wiring.mjs',
  // [localpatch:persona-budget-fit] 人格卡装不进 persona.max 时会被静默切尾——超了必须红。
  'test-persona-budget-fit.mjs',
  // [localpatch:text-repair] 提示词文本修复：重复压缩/标点折叠/截断。
  // [localpatch:cases-index] docs/cases 索引守卫：修完 bug 必须登记（README 的规矩）。
  'cases-index-check.mjs',
  // [localpatch:pitfalls-index] PITFALLS 模式索引不许过期（否则新人按模式找不到新坑）。
  'pitfalls-index.mjs',
  // [localpatch:rev-merge-driver] rev 冲突消解驱动：只消解仅差 rev 的冲突。
  // [localpatch:her-voice] 给她看的文本标准：禁止机器量/需求文档腔漏进注入。
  // [localpatch:working-memory] 工作台：临时状态不落长期库（过期即弃）。
  'test-working-memory.mjs',
  // [localpatch:working-wire] 工作台接线：pendingThoughts → selectWorkingForInjection，
  // 且端到端确认那条「没说出口的」真的进了唤醒提示词、只进一条。
  'test-working-wire.mjs',
  // [localpatch:prompt-volume] T1 验收：唤醒提示词的体积行（默认静默，超阈值才打）。
  'test-prompt-volume.mjs',
  // [localpatch:t7-t9-observability] T7/T9 验收的**接线**层：收尾→安静耗时行 + 分层抖动行。
  // 判据本身在 core（test-attend-gate / test-memory-stage），这条只管「事实喂进去了、打不打按 core」。
  'test-digest-wiring.mjs',
  // [localpatch:memory-correction-tool] 第四支笔入口：注册 + QQ 白名单 + action 分支。
  'test-memory-correction-tool.mjs',
  // 纠正后的旧记录不再参与判断/强化；跨链合成回归。
  'test-correction-propagation.mjs',
  // 当前过滤每次只建一份淘汰集合；语义等价，ID 读取为线性。
  'test-correction-state-linear.mjs',
  'test-correction-note-retry.mjs',
  'test-her-voice.mjs',
  'test-rev-merge-driver.mjs',
  'test-text-repair.mjs',
  // [localpatch:self-memory] 她自己写的记忆层登记 / 归整 / 上限。
  'test-self-memory.mjs',
  // [localpatch:room-tidy] 房间笔记上限 + 归档：只搬不删、边界文件不动、预演不落盘。
  'test-room-tidy.mjs',
  // [localpatch:memory-find] 她「自己翻」的检索判据。
  'test-memory-find.mjs',
  // [localpatch:memory-find] 接线：memory_find 真的能翻到（记忆原文/整理稿/房间册子），退三层找房间。
  'test-memory-find-wiring.mjs',
  // [localpatch:review-anchor] 会话整理 + 锚点：只注入标题、按需展开。
  'test-review-anchor.mjs',
  // [localpatch:review-anchor-memory] v45 记忆锚点进短时记忆：只同步标题，正文/原文仍在锚点页。
  'test-review-anchor-memory.mjs',
  // [localpatch:review-store] 宿主侧整理本子：落盘/改口/打开记账/按标题打开/分页，正文不进注入。
  'test-review-store.mjs',
  'test-review-schema.mjs',
  // [localpatch:review-wake] 锚点+候选到底进没进提示词：从 roleHint / 唤醒提示词反查，
  // 顺带锁住 loadConfig 的透传段（漏一段 = 配置写了也没用，还可能静默少一段）。
  'test-review-inject.mjs',
  // [localpatch:review-round] v46：整理轮只进当前 DSH 会话、对 QQ 完全不可见，轮里还想说的话以文字送回。
  'test-review-round.mjs',
  // [localpatch:pasted-structure] 2026-12-11：粘贴物（整段日记/聊天记录）入库时会被当成
  // 一条记忆，正文与标题都以日记表头开场（钩子里长出一条日记残片）。守两件事：
  // 剥结构要留下内容；注入块过期（卡比投影新）要自愈，否则「卡里干净了提示词还是旧的」。
  'test-pasted-structure.mjs',
  // [localpatch:notes-global] 2026-12-10 收编：日记摘要 + 整理稿锚点改由 DSH 全局段注入
  // （host/notes.js），这一段是全端唯一来源，所以单独一支守它（顺序/空 config/坏文件/注册参数）。
  'test-notes.mjs',
  // [localpatch:notes-qq] 2026-12-10：renderNotes 的单测证明不了「桥接真拼进唤醒提示词」，
  //   QQ 那条路单独守次数（日记一份 / 锚点只在主人私聊一份 / 关了就整段不出现）。
  'test-notes-qq.mjs',
  // [localpatch:memory-intent-wire] 3d 接线：预筛不拉卡、匹配到才动、群里不答盘点、失败可见。
  'test-memory-intent-wire.mjs',
  // [localpatch:memory-cues] 2026-12-11 开发侧任务 2/3/4：收尾提示、跨天补写、记忆钩子。
  //   三件事的共同坑都是「core 判据对、接线没挂」——表现和「不该提」一样（提示词里没有那行字），
  //   所以每条都断言两遍：core 判据 + 源码里的调用点。
  'test-memory-cues.mjs',
  // 2026-12-07：掉层提示的功能断言（diffStageDemotions/stageCountsOf 真实调用，不是源码字符串）
  'test-memory-stage-demotions.mjs',
  // [localpatch:stage-pending] 3e 降档触发侧：攒批提议（优先插件 pending 查询，失败回退事件流）→ 她表态 → keep/let-go。
  'test-stage-pending.mjs',
  'test-bridge-retry-clock.mjs',
  // [localpatch:stage-self-decide] 清单进没进提示词：从唤醒提示词反查（闭包里够不着 / 坏文件 / 超 max）。
  'test-stage-prompt.mjs',
  // [localpatch:anchor-retire] 掉层提示要覆盖「散记 + 锚点」两侧：整理稿退后以前是静默的。
  'test-anchor-retire.mjs',
  // [localpatch:stage-postpone] 「再看看」顺延窗口：core 纯函数（顺延/上限/keep 清挂起）。
  'test-stage-postpone.mjs',
  // [localpatch:outreach-cognition] 主动搭话认知决策链（想做→回想目的→认知→决策→反馈记账）。
  'test-outreach-cognition.mjs',
  // [localpatch:device-state] 载体在线状态：工具→载体映射 + 离线载体工具闸掉。
  'test-device-state.mjs',
  // [localpatch:self-state] 自身状态（心境+醒睡+自我+目的）：归一化 + 醒睡门控 + 目的覆盖。
  'test-self-state.mjs',
  // [localpatch:agent-task] 行动层挂成工具：影子默认（只记它想调哪个工具）、权限分级、模型走本地注册表。
  'test-agent-task.mjs',
  'test-agent-shadow-report.mjs',
  // [localpatch:timeline] 设计稿 §14 时间链/因果链/预测：prev/next 时间链表 + caused_by 因果链 + predict 推演。
  'test-timeline.mjs',
  // [localpatch:selective-encoding] §13 选择性编码：importance < theta 不编码（默认关）。
  'test-selective-encoding.mjs',
    'test-config-read.mjs',
  'test-memory-novelty.mjs',
  'test-card-summary.mjs',
  'test-backfill-satiation.mjs',
  // [localpatch:memory-outer] 记忆外层联动（场景层/人物档案/三维编码/信息安全/检索分层/三层存储）。
  'test-scene.mjs', 'test-person-archive.mjs', 'test-encode-modulation.mjs', 'test-security-gate.mjs', 'test-privacy-gate.mjs', 'test-retrieval-layers.mjs', 'test-memory-tier.mjs',
  // [localpatch:memory-orchestration] 外层联动编排门面（接线入口）：按优先级串起 6 个模块。
  'test-memory-orchestration.mjs',
  // [localpatch:diary] 日记本（自我叙述层）：本子原语 + 写/读两个工具，写不写由她自己决定。
  'test-diary.mjs',
  'test-diary-hint.mjs',
  // [localpatch:diary-md] 定位文档 §四的判据：一天一篇、以日期为主键、按区间翻、同追加不新开节。
  'test-diary-md.mjs',
  // [localpatch:day-digest] 2026-12-18：写日记的参照（当天私聊 + 群聊摘要 + B站流水，按本地日筛）。
  'test-day-digest.mjs',
  // 群名落盘（2026-12-18）：以前群名只在进程内缓存，重启就只剩群号；现在落进
  // social-v2.json 的 groupName，跨重启给摘要/记忆入库/写日记参照用。
  'test-group-name-persist.mjs',
  // [localpatch:fix-list] 维护侧反馈五项：安全总闸 / 容量淘汰政策 / 降级日志 / rev 与编排白名单。
  'test-emergency-switch.mjs', 'test-compact-policy.mjs', 'test-degradation-log.mjs',
  // [localpatch:year-scale] 一年多模拟：淡忘/残底/归层/归档的长期行为。
  'test-year-scale.mjs',
  // [localpatch:wake-local] 实时醒/睡门控（queryCore+cognize+LLM）+ 本地模型文件夹。
  'test-wake-local.mjs',
  // [localpatch:wake-model] 醒/不醒判定的两路模型：本机 18901 本地小模型优先 → DSH 云模型兜底。
  'test-wake-model.mjs',
  // [localpatch:info-flow] 终端信息流：场景+时间+来源+人格场景+工具策略。
  'test-info-flow.mjs',
  // [localpatch:encode-modulation] 边④三维编码接线（身份+好感→R/A）。
  'test-encode-modulation-wiring.mjs',
  // [localpatch:tool-registry] 统一工具注册表：按名字归类，供场景过滤。
  'test-tool-registry.mjs', 'test-scene-tool-gate.mjs', 'test-scene-gate-token.mjs',
  // [localpatch:scene-gate-general] 守卫抽成通用工厂 + 挂到只读调度子 agent（声明式场地，无会话 key 也判）。
  'test-dispatch-scene-gate.mjs',
  // [localpatch:attend-gate] 影子统计脚本：候选路径回落（别再写死 ~/.dsh/surfcore/state）+ 分歧口径。
  'test-attend-shadow-report.mjs',
  // [sync] 两侧（PC 落地 / 手机 开发）同步对账：路径归类、ahead/behind、撞车判定、台账记账。
  // 全程 `--offline` + 临时 git 仓库，不碰本仓、不联网。
  'test-sync-status.mjs',
  // [ops] 运行时路径/令牌的唯一出口（runtime-paths）+ 影子样本离线回放（attend-replay）：
  // 前者防「写死 surfcore 路径 → 每天静默 401」，后者让阈值调整先回放历史样本再上线。
  'test-ops-runtime-paths.mjs', 'test-attend-replay.mjs',
  // [localpatch:vector-tier] 向量低活跃存储层：tier 透传 + 检索过滤。
  'test-vector-tier.mjs',
  // [localpatch:round-trap] 舍入陷阱修复：权重能跌破 θ2 到达 forgotten。
  'test-round-trap.mjs',
  // 分类优先情绪判定：模型只说 label，效价查表（修掉中性话的微负效价噪声）。
  'test-categorical-judge.mjs',
  // 检索回冲（§4.3）：盖到 touchMemories 命中时 W ← W + r·(1−W/W_MAX)，忘得越多回冲越猛（默认关）。
  'test-recharge.mjs',
  // Embedding 可选安装包：manifest/校验/安装/卸载、插件 API、Node runtime、安装清单隔离。
  'test-embedding-packs.mjs', 'test-embedding-packs-plugin.mjs', 'test-embedding-runtime.mjs',
  'test-embedding-packs-wiring.mjs', 'test-embedding-cloud-env.mjs',
  // 角色人格：多角色目录隔离 / 切换 epoch / 快照回档 / 旧数据迁移（含凭证不进角色包）。
  'test-character-store.mjs',
  // B站 工具链路径：有角色时行为账本进角色包，cookie/表情包仍在账号目录。
  'test-bili-state-paths.mjs',
  // 体检修复回归：无令牌智能体调用面、send-burst 失败回滚、唤醒限频重试、
  // 定时器类暂存唤醒补发、collector 生命周期、ownerQQ 覆盖语义、预设名校验、
  // wake triggers 白名单、memory-update 边界、wait 租约归一化、md/黑话/表情/账本；
  // 本轮新增：/api/send/* 失败路径的作用域错误（R15）、reserved2 落库丢表情识别字段（R16）。
  'test-audit-regressions.mjs',
  // 表情语义层：编号分配、情绪识别、本地注意力编码、语境匹配、注入文本；
  // 以及表情库/工具面接线（编号可当 stickerId、收藏时带 emotion/content）。
  'test-sticker-semantics.mjs', 'test-stickers.mjs',
  // 图片/表情链路（动图/表情包字段、CDN 优先与 emoji_id 兜底）+ 联网搜索
  // （DSH 同一路 DeepSeek 搜索、Bing RSS 兜底、凭据优先级与端点安全；
  //  本轮新增：空结果 note 必须在写缓存之前生成，否则缓存命中丢掉提示）。
  'test-media-search.mjs',
  // web_search 凭据：DSH 0.2 records、账号凭据 endpoint 钉死官方域名。
  'test-web-search-credentials.mjs',
  // GitHub issue 回归：#22 模式 user 层优先 / #11/#19 回合判忙租约 / #29 机器人身份注入。
  'test-issue-regressions.mjs',
  // 二代「会话初始提示词」：只在首次唤醒注入、管理面隔离、损坏文件只读降级、
  // 以及控制台「立即唤醒」不得顶掉首次 bootstrap（否则初始提示词永远发不出去）。
  'test-v2-initial-prompt.mjs',
  // 令牌账本 / 价目表 与 体检修复回归（纯函数，无外部依赖）
  'test-token-usage.mjs', 'test-hardening.mjs',
  // 语音发送（纯函数 + 端点存在性；真发语音只在 --live 或 CLI 里做）
  'test-voice.mjs',
  // 音量：参数校验 + 真的调用 ffmpeg 调音量 + 自算 RMS 验证增益
  'test-voice-volume.mjs',
  // 边界：并发/异常输入/上传限额/越权（纯函数段 + 可选的 live 段）
  'test-voice-edge.mjs',
  // 语音图形界面（参数解析/鉴权/路径穿越/文件名净化；live 段需普通终端）
  'test-voice-gui.mjs',
  // 控制台静态契约（跑不了 Playwright 的环境下的替代回归）
  'test-console-static.mjs',
  // 语音系统整体结构检查（入口/依赖/端点/开关/文档一致性）
  'test-voice-system.mjs',
  // 本地 TTS 客户端（落盘复用 / 502 detail / 服务未启动 / wav 头算时长）
  'test-voice-tts.mjs',
  // 真实 bridge.js 的 text→TTS→record 链路（假网关 + 本地假 TTS，不发 QQ）
  'test-voice-route.mjs',
  // SnowLuma 账号/token 自发现（换 QQ 账号后 token 会变，写死的工具会 401）
  'test-snowluma-conn.mjs',
  // 体检 SnowLuma 必须读 bridge.snowluma（运行态），不能拿 config.snowluma 冒充。
  'test-doctor-snow-state.mjs',
  // 启动器与编码（乱码根因：.cmd 里的非 ASCII 会被 cmd 按 ANSI 解码）
  'test-encoding.mjs',
  // 控制台乱码机制（UTF-8 字节被按 GBK 解码）+ chcp 修复
  'test-console-encoding.mjs',
  // 🔴 铁律 L7（仿真会话不得拥有本地执行能力）：注册期断言——
  //    preset 挂了守卫、守卫的 restrict 名单覆盖全部已知本地工具、且执行期一律拒绝。
  //    这是唯一挡住"绕过桥接直连 OneBot HTTP"的东西（见 QSH_PLAN.md §0.1/§5.2），
  //    所以必须在每次回归里跑，而不是一次性验收。
  'test-preset-local-tools.mjs',
  // qq-mode-console 的 settings 契约：0.2.0 删除了 ctx.settings.register()，
  // 命名空间改为由 loader entry id + 导出的 Config 推导。断言三点前提都在，
  // 并且那条已删除的 API 不会被照旧注释加回来。
  'test-qq-mode-plugin.mjs',
  // schemastery 3.18.3+ volatile 包装：settings/测试边界必须拆成纯值。
  'test-schema-volatile.mjs',
  // SnowLuma 上游健康（被误诊成「qq-bridge 注入失败」的那个失败形态）：
  //   · good 必须取自心跳 status.good / get_status —— 取自 get_login_info 会**静默失效**
  //     （SDK 不校验 data 载荷，good 会永远停在 null，整条权威信号变成死分支）；
  //   · 静默检测不得冒充 hook 检测（心跳是 SnowLuma 本地定时器无条件发的）；
  //   · 客户端库版本不得低于 bot_status 出现的版本。
  'test-snowluma-upstream-health.mjs',
  // B站分享卡片（PITFALLS #22）：B站小程序在 QQ 侧下架，默认必须是
  // com.tencent.structmsg 链接卡；旧 card:true 不能继续发下架的小程序卡。
  'test-bili-card-ark.mjs',
  // preset 装配防漂移（2026-10-26 审计补登）：bundle patch（plugins/coreecho/presets/*.patch.yml）
  // 必须与权威源 dsh/agent-presets/<preset>/ 逐字一致，且守卫行只用「profile 可解析」的裸说明符。
  // ⚠️ 这条以前**不在任何门禁里**（也没有 npm script），结果 qq-chat-v2.patch.yml 悄悄落后于源：
  // 工作树里的源已经有「对话收尾」段，装进 DSH 的那份没有。教训见 PITFALLS #71。
  'test-agent-preset-patches.mjs',
  // 插件 → 核心模块的引用一致性（PITFALLS #68）：`?rev=` 必须三处一致、不许裸引用，
  // 并把"改了热重载也不生效"的核心模块清单打出来（2026-10-26 新增）。
  'test-core-rev-sync.mjs',
  // 隐私扫描的判据本身（2026-10-26）：编译出的正则必须带 g —— 否则每条规则每个文件
  // 只看到第一个命中（fail-open），还会空转成"扫描不完整"。PITFALLS #74。
  'test-privacy-scan.mjs',
  // 群刷屏短指令：#sl 等非主人纯指令不唤醒；中文话题标签不误伤。
  'test-command-spam.mjs',
  // 语音包默认安装源（2026-10-26）：必须从仓库位置解析、不许硬编码盘符，
  // 且 8765/8767 两个端口与启停脚本名不能漂移（语音路由全靠它们）。
  'test-voice-packs-default.mjs',
  // 离线语音包导入：校验/复制/配置保留/pyvenv 改写/回滚边界（临时夹具，不碰真实包）。
  'test-voice-pack-import.mjs',
  // 云端语音包凭据边界（2026-10-29）：新装必须清空预置的火山 AppID/AccessKey，
  // 重装保留用户自己填的；没配好时 start() 要拒绝并指路（PITFALLS #79）。
  'test-voice-cloud-credentials.mjs',
  // 主人提问回答编码（2026-10-29）：DSH 单选不允许 selected+custom 并存 →
  // 单选走 custom-only、多选保留 selected；[仅主人] 只收窄谁能答，不是授权凭证。
  'test-question-answers.mjs',
  // 主人特权操作审计（2026-10-29）：1MB×5 轮转、跨文件读尾、写入失败可见、90 天清理。
  'test-owner-audit.mjs',
  // 检查更新三态（2026-10-29 事故）：无 git / 无安装记录时按版本号判断；
  // 取不到远端版本号必须是 unknown，不能显示"最新"。
  // 语音三闸门 + 配置双写（2026-10-29 复盘）：工具常注册、拒绝带 code/hint、保存带戳防覆盖。
  // 安装清单只能含 git 跟踪文件（2026-10-30：脏清单导致 zip 更新 100% 失败）。
  // 语音失败分类/换路/自检接线（2026-10-30 P0+P1）。
  // 白名单归一化 + 启动补唤醒（2026-10-31 主人私信被忽略 / 积压不唤醒）。
  // 称呼按人归属（2026-10-31 主人被叫成对象的称呼）。
  'test-allowlist.mjs',
  // DSH 升级后 profile MCP / 会话 preset 审计（2026-11-01 升级后没有 qq_* 工具）。
  'test-dsh-health.mjs',
  // 验收报告 A–D：结构化 403 / 密钥打码 / 目的历史 / 超时 code。
  'test-acceptance-abcd.mjs',
  // dev 通道 / Pre-release 发布链路（2026-11-01）。
  'test-dev-publish.mjs',
  // 主题/对比度约束（深色、浅色都不能低对比）。
  'test-theme-tokens.mjs',
  'test-voice-diagnostics.mjs',
  'test-release-manifest.mjs',
  'test-release-manifest-verify.mjs',
  'test-release-manifest-coverage.mjs',
  'test-voice-gates.mjs',
  // CUA（电脑操作）：PNG 编码 + 组合键解析纯函数，显示器/截图/窗口/鼠标只读能力（无桌面容错跳过）。
  'test-cua.mjs',
  // CUA backend + 注册层：开关 / 注册 provider+tool+prompt / execute 集成（真实 helper）/ renderResult。
  'test-cua-service.mjs',
  // 调度中枢：coreecho_dispatch 工具，开关 / 注册 / execute 起只读子 agent / 结果写 memory-inbox（注入 mock）。
  'test-dispatch.mjs',
  // 决策脑接线：corePromptBlock/coreShadowRecord 纯函数 + memoryCard.core 白名单 + bridge 注入（关/开/shadow 只记不注入）。
  'test-core-wiring.mjs',
  // Coopanion 指令桥：coopanion_send 工具 + sendToCoo 协议（FakeWebSocket mock），开关 / 注册 / execute 转发 / 超时 / error。
  'test-coopanion.mjs',
  // 版本号单一真相：根/插件 package.json 一致、无硬编码、CHANGELOG 有当前版本。
  'test-version.mjs',
  // 插件冲突体检：已知第三方工具是否被 QQ 策略拒绝、压缩接管冲突、未知插件必须标 unknown。
  'test-plugin-compat.mjs',
  // 管理员输入框：border-box + max-width，避免 width:100% 加 padding 后超框。
  'test-admin-input-css.mjs',
  // 闸门事件中心 + 单轮止血：L0-L3 分级、去重/确认、步数/重复错误/预算熔断。
  'test-gate-events.mjs',
  // SnowLuma 断线/发送失败暂停：主动唤醒不得创建 DSH 会话（零 token）。
  'test-snowluma-channel-gate.mjs',
  // 一键启动/停止接线：QQ/B站/桌宠/语音多选、语音本地/云端分支、结构化失败。
  'test-launch-components.mjs',
  // 人格卡分层：核心/场景/日常、QQ群聊/私聊、预算裁剪、v1/v2 小节过滤。
  'test-persona-layers.mjs',
  // Phase 0A：遥测只读、模型调用去重、工具结果大小、报告聚合。
  'test-context-telemetry.mjs',
  // Phase 1A：按 wakeId 归属、bridge/plugin 去重、路径/交付/成本聚合。
  'test-context-call-chain.mjs',
  // Phase 3：启动补唤醒限量（默认 3，可配置 1~20）。
  'test-backlog-cap.mjs',
  // 唤醒硬直接：question 不再绕过每日配额。
  'test-wake-policy.mjs',
  // 群分层：小群积极、大群严格、手动覆盖、设置页。
  'test-group-policy.mjs',
  // 上下文快照：合并读取 + brief/caps/refs + tool profile。
  'test-context-snapshot.mjs',
  // 会话滚动 + 合并窗口：换会话阈值、交接块、分场景窗口、接线钉子。
  'test-session-rollover.mjs',
  // 会话映射：重复 sessionId 必须全部重建，防止上下文串成一条。
  'test-session-map.mjs',
  // 记忆卡手动操作：toast 不能阻断 reload，不能引用 item。
  'test-memory-card-act.mjs',
  // 限制失败：结构化错误 + 概览 L1 报告 + 本限制提醒。
  'test-limit-report.mjs',
  // Action Planner 第一版：close 幂等；step guard 按 assistant step。
  'test-action-planner.mjs',
  // SnowLuma 未启动时不能弹断线告警。
  'test-snowluma-startup-warning.mjs',
  // 人格语气/智能拆分：只出草稿，用户编辑保存。
  'test-persona-classify.mjs',
  // A+B 账单：角色/会话 Markdown + 自动写入服务。
  'test-billing-report.mjs',
  'test-billing-service.mjs',
  // B站分享去重：新鲜池空时不得回退旧素材（2026-10-26 修复的"同一条反复发"）。
  'test-bili-share-dedup.mjs',
  // 唤醒人格卡注入：二代唤醒必须带人格卡正文，且与 qq_get_prompt 同源（2026-11-01 A1）。
  'test-persona-wake-injection.mjs',
  // 插件宿主的装配级冒烟：mock ctx 真装配 plugins/coreecho/lib/index.js，把 17 条
  // 主 API + 两条扩展路由全打一遍，顺带钉住「脱敏 / 管理员身份对齐 / 平台开关」三组不变式。
  // 它长期不在本清单里 → 2026-11-25 才发现 ownerQQ 读侧不收敛（同一个人被 /config
  // 报成数字和字符串两个值），修好后把它和 /config 的断言一起挂进来，别再烂第二次。
  '../plugins/coreecho/scripts/test-host-smoke.mjs',
  '../plugins/coreecho/scripts/test-admin-config-api.mjs',
  '../plugins/coreecho/scripts/test-register-optional-tools.mjs',
  '../plugins/coreecho/scripts/test-diary-tools.mjs',
    '../plugins/coreecho/scripts/test-inbox-preperceive.mjs',
  // 拆分 P2-2c（2026-11-30）：QQ 详设的字段表随 QQTab 搬进独立 bundle coreecho-qq，
  // coreecho 的契约脚本再也拿不到 client.QQ_FIELDS → 那 7 处运行时断言分裂到渠道自己的
  // 契约脚本里。它必须显式进清单才不会跑（本清单是硬编码数组，新脚本不会自动入列），
  // 分母随之 179 → 180，基线 157/179 → 158/180。
  '../plugins/coreecho-qq/scripts/test-client-contract.mjs',
  // 拆分 P3-B（2026-11-30）：B站 详设的字段表随 BiliTab 搬进独立 bundle coreecho-bili，
  // coreecho 的契约脚本再也拿不到 client.BILI_FIELDS / QQ_BILI_SHARE_FIELDS →
  // 那 7 处运行时断言分裂到渠道自己的契约脚本里，同样必须显式进清单。分母 180 → 181。
  '../plugins/coreecho-bili/scripts/test-client-contract.mjs',
  // 核心提取 P5（2026-12-02）：表情/黑话搬进统合插件 coreecho-plus（不留转发壳）。
  // 钉「src 不许再有这些模块 / 本包只依赖核心通用模块 / BUNDLE_NAMES 登记」。分母 +1。
  '../plugins/coreecho-plus/scripts/test-plus-bundle.mjs',
  '../plugins/coreecho-plus/scripts/test-bili-routes.mjs',
  '../plugins/coreecho-plus/scripts/test-slang-routes.mjs',
  '../plugins/coreecho-plus/scripts/test-sticker-routes.mjs',
  '../plugins/coreecho-plus/scripts/test-qq-route-modules.mjs',
  // 全量卡月分档的路径对齐：宿主 activeMemoryPaths() 必须覆盖内核 resolveMemoryCardPaths()
  // 的每个键（2026-11-22 起缺 fullDir/injectionLog → 月归档读不到、注入日志静默停摆，
  // 2026-11-25 才修）。这条断言是那次事故的唯一机械守卫。
  'test-memory-paths-align.mjs',
  // 行尾与二进制契约（2026-11-26）：仓库根 .gitattributes 必须存在，索引里文本
  // 必须是 LF、二进制必须 -text、文本 blob 不许有孤立 CR（孤立 CR 会让 git 把
  // 整个文件判成二进制，从此不再规范化 —— 本仓库曾有 6 个真文本文件中招）。
  'test-eol-policy.mjs',
  // ── 2026-12-02：把「绿但从不进清单」的那批补进来（清红之后才知道，覆盖缺口是更大的病）──
  // 背景：本清单是硬编码数组，新脚本不会自动入列；磁盘上有 240 条 test-*.mjs，过去只有 188 条
  // 在跑。全跑一遍后 41 条绿、11 条红（红的多是「要 DSH 在跑 / 要网关在线 / 要多模态模型 /
  // 要 live 数据」的环境红，见文件末注释）。下面只挂**不依赖外部服务、跑完不留状态**的。
  // 内核三层（core/ 底下任何一个坏了，往后所有接线都白搭）：
  'test-core-boundary.mjs',
  'test-core-contract.mjs',
  // 桥接入口冒烟：真的 spawn src/bridge.js 跑到 outbox 初始化（不连 QQ/DSH）。
  // 2026-12-08 事故：import 被吞 → ReferenceError，所有子模块单测都绿。
  'test-bridge-boot.mjs',
  // [localpatch:boot-once-guard] 启动冒烟只跑到 outbox 就退，抓不到「拼提示词时才构造」的
  //   core-line 依赖漏 import（2026-12-09 事故）。这条静态钉住那份硬契约。
  'test-bridge-deps-declared.mjs',
  // Phase 3 第一块砖：表面契约（surface/ 只许 import core-contract，不许碰 bridge/plugins/runtime）
  'test-surface-contract.mjs',
  // Phase 3 第一个真适配器：桌宠（能力子集 / 纯映射 / 四种失败可见 / 异步真 await / 宿主双闸）
  'test-surface-pet.mjs',
  // Phase 3 第二个真适配器：QQ（目标只来自事件的会话键 / out 与 seed 不回 / 群聊不许当私聊 /
  // 六种失败可见 / 宿主 --surface qq 与「--live 缺门面就拒」）
  'test-surface-qq.mjs',
  'test-qq-console-send.mjs', // mock-only: 正式发送端点、授权、重定向和令牌泄露守卫
  'test-core-line.mjs',
  // 统一纯文本模型注入点（W1）：凭据/候选/冷却/窗口配额/超时/JSON 解析全走注入，零真实请求。
  'test-llm-line.mjs',
  // 角色卡审阅 / 上下文压缩的编排层（W3）：默认只发价值立场小节、整份卡片要双确认、
  // 结果不落盘、注入点抛错不外溢——假 llmLine，零真实请求。
  'test-review-line.mjs',
  // 知识图持久化与学习（F1）：落卡往返、坏数据成空图、上限截断、模板学习不碰权重、
  // LLM 抽取的白名单与 null 兜底——纯函数，零 I/O。
  'test-knowledge-graph.mjs',
  'test-core-shadow.mjs',
  'test-core-shadow-report.mjs',
  // 记忆数学（权重/衰减/巩固/回想采样/唤起）：这几条是设计稿公式的唯一机械守卫。
  'test-affect.mjs',
  'test-perceive.mjs',
  'test-recall-rerank.mjs',
  'test-recall-sampling.mjs',
  'test-memory-consolidation.mjs',
  // 容量/淘汰契约（2026-12-04 一年模拟后补）：触顶后丢谁、保护池、fading 优先级、
  // 保护池占满时新记忆「自我淘汰」，以及模拟器 --maxRecords/--perDay 开关的守卫。
  'test-memory-capacity.mjs',
  'test-forgetting-shadow.mjs',
  'test-forget-v2-wiring.mjs',
  // 脑线三层（原始事件 → attention → 记忆卡）与永不遗忘层：
  'test-brainline.mjs',
  'test-brainline-host.mjs',
  'test-brainline-bugfix-regression.mjs',
  'test-gist.mjs',
  'test-forever.mjs',
  'test-forever-host.mjs',
  'test-spontaneity.mjs',
  // 收件箱互斥：两个进程同时写 inbox 会丢事件，这条是那条不变式的守卫。
  'test-inbox-lock.mjs',
  // 契约与配置面：插件契约、模型选项、运维日志、月归档分档、向量等待。
  'test-plugin-contract.mjs',
  'test-model-options.mjs',
  'test-ops-log.mjs',
  'test-full-monthly.mjs',
  'test-v2-wait.mjs',
  // 语音/图像/卡片渲染：纯格式化，不起服务。
  'test-voice-preview.mjs',
  'test-vision-guard.mjs',
  // 2026-12-03：看图候选不再钉常量表，改成读 DSH 供应商配置（patch 解析 / 候选顺序 / 跳过原因 / 接线）。
  'test-vision-providers.mjs',
  'test-memory-voice.mjs',
  'test-bili-card.mjs',
  // 2026-12-02：原属 KNOWN_EXEMPT（钉了字面量 moved: "coreecho-bili"），断言改成钉
  // CHANNEL_PANEL.bili 之后转绿，正式入列。
  'test-bili-extension.mjs',
  // 唤醒批处理的两道闸（重复唤醒 / 已读账本）：都曾因 `?rev=` 后缀假红，2026-12-02 修好。
  'test-repeat-guard.mjs',
  'test-reply-ledger.mjs',
  // 向量侧：本地假服务器（127.0.0.1 + createServer），不碰外网，故可进清单。
  'test-embedding-runtime-log.mjs',
  'test-embedding-cloud-dimension.mjs',
  // ── 2026-12-02：需要真实环境的这几条也入列，但**用 exit 77 跳过**而不是 exit 0 ──
  // 约定见 scripts/lib/test-gate.mjs：跳过要打印原因、不计入 passed、导入时就把话说清。
  // 不设 COREECHO_LIVE=1 时它们一律跳过；设了才真跑（那时失败就是真失败）。
  'test-forward.mjs',              // 离线断言常跑；活端点那段只在 COREECHO_LIVE=1 时跑
  'test-console.mjs',              // 要控制台在 127.0.0.1:3100
  'test-console-ui.mjs',           // 要 playwright
  'test-dsh-auth.mjs',             // 要 DSH 在跑（活 Cookie 契约）
  'test-dsh-session-retire.mjs',   // 要 DSH 在跑（真退役会话）
  'test-dsh-v2-wait.mjs',          // 要 DSH 在跑（纯逻辑见 test-v2-wait.mjs）
  'test-onebot-connection.mjs',    // 要 SnowLuma 网关
  'test-mcp-web-search.mjs',       // 真请求外网
  'test-vision-media.mjs',         // 自检本机 live 配置 + 桥接端点
  'test-bili-memory.mjs',          // 读本机 live B站 记忆/分享池
  'test-bili-dynamics.mjs',        // 要桥接跑出来的 state 基线
  // 反向守卫第一次跑就抓出来的 5 条孤儿（2026-12-02）：全是绿的、全在本地跑、
  // 只是从来没人把它们写进上面这份数组。
  'test-core-service-wiring.mjs',  // 宿主 Service 装配（它的 terminalVersion 断言曾写死 4，
                                   // 接情绪再激活 4→5 时它红着，但没人看得见）
  'test-mcp-exec.mjs',
  'test-mcp-host.mjs',
  'test-mcp-safe.mjs',
  'test-mcp-servers-stdio.mjs',
  // 沉睡前观察窗（2026-12-09）：判据在 core/wake-rhythm.js 的 judgeRest，但四个消费点
  // 各写一遍 300000 就等于把契约当注释 —— 这条钉住「同一份配置在提示词/收尾提醒/两条
  // 路由里必须给出同一段时长」，以及 canRest 时提示词真的放行。
  'test-preesleep-contract.mjs',
  // 沉睡前观察的「被拒计数」（2026-12-09）：被拦一次必须当场落盘（否则桥接一重启就
  // 回到永远等不到第二次拒绝），连着被拒两次后第三次真放行，且放行即清零。
  'test-preesleep-reject.mjs',
  // ── 仍未入列（写进 KNOWN_EXEMPT，是待修清单不是永久豁免）──
  //   test-bili-extension      真·陈旧断言：宿主页签表没把 B站 指向 coreecho-bili 面板
  //   test-setup-dsh-idempotent 真·陈旧断言：profile bundles / link 依赖登记
];
// ── 反向守卫（2026-12-02）：名单是手写的，手写的名单会漏 ───────────────────────
// 现象（docs/cases/2026-12-02-audit-coverage-gap.md）：磁盘上有 240 条 test-*.mjs，
// 名单里只有 188 条 —— 52 条从来没人跑过，其中包括 core-boundary / affect /
// recall-rerank / memory-consolidation 这批内核守卫。内核被改坏，审计照样全绿。
// 所以这里反过来查一遍：磁盘上有、名单里没有 → 直接判失败（而不是等别人发现）。
// 例外必须写进 KNOWN_EXEMPT，并给出**为什么**：这张表是待修清单，只许变短。
const KNOWN_EXEMPT = new Map([
  ['test-audit.mjs', '审计器自身：挂进自己 = 无限递归'],
  ['test-setup-dsh-idempotent.mjs', '真·陈旧断言（profile bundles / link 依赖登记）待修 —— 要动 DSH 安装目录，单开 case'],
]);

// [localpatch:audit-lanes] 两档跑（2026-12-09 用户拍板）：
//   默认 core 档：只跑不依赖外部环境的测试，失败即红 —— 真回归不会被环境噪音淹没；
//   --full 全量档：core 失败仍红，其余失败只报 ⚠、不改变退出码（除非 --strict）。
// 分档依据：静态扫测试文件内容 —— 引用 plugins/、config.json、spawn/net/sdk/fetch 的归 full。
// 为什么用静态扫描而不是手写名单：名单会随文件增加而腐烂，扫描跟着代码走。
const FULL_LANE_PATTERN = /(\.\.\/plugins\/|config\.json|node:net|node:http|node:child_process|spawnSync?\s*\(|execFileSync?\s*\(|@snowluma|playwright|\bfetch\s*\()/;
function laneOf(test) {
  try {
    const src = fs.readFileSync(path.join(root, 'scripts', test), 'utf8');
    return FULL_LANE_PATTERN.test(src) ? 'full' : 'core';
  } catch {
    return 'full';
  }
}

// 已知需要外部环境的测试：一律归 full 档，哪怕静态扫描没扫出来。
// （2026-12-09 实测：plus-bundle 是原生模块 DLOPEN 失败、mcp-servers-stdio 要连外部 MCP 服务，
//   两处内容里都没有 spawn/fetch 关键字，被误判进 core 档——主审计因此一直红 2 条。）
const ALWAYS_FULL = new Set([
  'test-plus-bundle.mjs',        // 原生构建产物（ERR_DLOPEN_FAILED）
  'test-mcp-servers-stdio.mjs',  // 需要外部 MCP 服务在线
  'test-cua.mjs', 'test-cua-service.mjs',       // 需要桌面/截图能力
  'test-embedding-runtime-log.mjs',             // 需要向量运行时
  'test-snowluma-upstream-health.mjs',          // 需要上游服务
]);

const wantFull = process.argv.includes('--full');
const strict = process.argv.includes('--strict');
// 静态扫描判错方向的补丁表：内容里出现 config.json 字样、但其实全程只用临时 home 的测试，
// 必须留在 core 档——否则它只在 --full 里跑，等于日常根本没人守。
const ALWAYS_CORE = new Set([
  'test-dispatch-scene-gate.mjs', // 临时 DSH_HOME + 假 ctx，不碰真配置/网络
  // 故意的非 hermetic：读本机 persona.md 守「人格卡装得进 persona.max」（超了会被静默切尾）。
  // 无网络、无 spawn；机器上没有当前角色包就自动跳过。要的是每次 core 审计都守这条。
  'test-persona-budget-fit.mjs',
]);
const lanes = new Map(tests.map((t) => {
  const base = path.basename(t);
  if (ALWAYS_CORE.has(base)) return [t, 'core'];
  return [t, ALWAYS_FULL.has(base) ? 'full' : laneOf(t)];
}));
const coreCount = tests.filter((t) => lanes.get(t) === 'core').length;
const selected = wantFull ? tests : tests.filter((t) => lanes.get(t) === 'core');
console.log(`审计档位：${wantFull ? 'full（全量）' : 'core（默认）'} —— 选 ${selected.length}/${tests.length} 个脚本`
  + `（core ${coreCount} · full ${tests.length - coreCount}）`);

let failed = 0;        // core 失败：红
let envFailed = 0;     // 非 core 失败：全量档下只报
let skipped = 0;
for (const test of selected) {
  console.log(`\nRunning ${test}`);
  const result = spawnSync(process.execPath, [path.join(root, 'scripts', test)], {
    cwd: root, stdio: 'inherit', timeout: 60000,
    env: { ...process.env, QQ_BRIDGE_TEST_LIVE: '0' },
  });
  if (result.status === SKIP_EXIT) {
    skipped++;
    continue;
  }
  if (result.status !== 0 || result.error) {
    const lane = lanes.get(test);
    if (lane === 'core') {
      failed++;
      console.error(`FAILED [core] ${test}: ${result.error?.message || `exit ${result.status}`}`);
    } else {
      envFailed++;
      console.error(`WARN [env/full] ${test}: ${result.error?.message || `exit ${result.status}`}`);
    }
  }
}

// 反向守卫：磁盘上有、名单里没有、也没在豁免表里 → 红。
const listed = new Set(tests.map((t) => path.basename(t)));
const onDisk = fs.readdirSync(path.join(root, 'scripts')).filter((f) => /^test-.*\.mjs$/.test(f));
const orphans = onDisk.filter((f) => !listed.has(f) && !KNOWN_EXEMPT.has(f)).sort();
if (orphans.length) {
  failed++;
  console.error(`\n未入列的测试（磁盘上有、名单里没有）：${orphans.join(', ')}`);
  console.error('  要么挂进上面那份 tests 数组，要么写进 KNOWN_EXEMPT 并说明为什么、打算哪天修。');
}

const passed = selected.length - failed - envFailed - skipped;
console.log(`\nAudit suite[${wantFull ? 'full' : 'core'}]: ${passed}/${selected.length} scripts passed`
  + `${skipped ? `（另 ${skipped} 条跳过：环境不在，见各自输出里的「⏭ 跳过」）` : ''}`
  + `${envFailed ? `（另 ${envFailed} 条非 core 失败已隔离，未计入红）` : ''}.`);
if (envFailed && wantFull && strict) failed += envFailed;
process.exitCode = failed ? 1 : 0;
