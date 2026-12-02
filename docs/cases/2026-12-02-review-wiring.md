# 角色卡审阅与可还原压缩的接线（2026-12-02）

## 链路和问题
2026-12-01 落地 persona-review 与 context-continuity 时，两者都只交出了纯函数 + 单测，**没有任何调用方**：桥接里没有「纯文本补全」这条通路，reviewPersona 缺 { complete }、compressContext 缺 { summarize }。W1 的 llm-line 补上通路之后，这里补上调用方，同时把两个模块从 src/*.js 的实体实现归位到 core/support/（R1：src 只做 shim）。

归位判据不是拍脑袋：设计文稿全篇检索「审阅=0 / 角色卡=0 / 连续性=0 / 压缩=0」，说明它们不是记忆机制，属对话工程 → core/support/（不占「core 顶层 ≤25」预算），且机制层不许 import（test-core-boundary 第 8 节逐条强制）。链路：POST /api/memory/review → reviewLine.reviewPersonaCard / compressTurns → src/bridge/llm-line.js → 上游 chat/completions。

## 机制及取舍
新增 src/bridge/review-line.js（createReviewLine({ llmLine, log, appendBridgeLog }) → { reviewPersonaCard, compressTurns, stats }）。三条红线写进文件头，也逐条钉了测试：

1. **绝不自动跑**。只有显式 POST 才调用，唤醒/维护/心跳都不接这条线——模型读到的可能是用户私人设定，被动触发等于未经同意外发。
2. **默认只发一小节**。默认外发范围 = 人格卡的「价值立场/价值观/立场」小节（core/stance.js 新增 personaStanceSection，与 deriveStanceFromPersona 共用同一个定位正则，避免「解析」与「取文」两处规则漂移）；没有该小节就**拒绝**，绝不退化成「那就发全文」。要发整份卡片必须 scope:'full' + confirm:true，缺一个返回 confirm-required 且零请求（'yes' 这种字符串明确不算 true）。
3. **只回结果不落盘**。审阅候选状态一律 'unreviewed'，不写记忆卡、不改立场、不进提示词；日志只记 scope/chars/status/计数，不记卡片正文与引文（测试断言日志里不出现卡片独有字串）。compressTurns 也只回 { journal, intent, quotes }，连 archive 都不回，避免调用方把它当存储。

压缩这一侧的关键取舍：**同步槽与异步槽分开**。core/support/context-continuity.js 的 compressContext 是被同步 try/catch 调用的，把 async 模型塞进去只会静默拿到 "[object Promise]" 并通过校验（空 journal + 0 quote 也算 ok 的一种），所以另开 export async compressContextAsync，语义完全一致只是 await；宁可两个入口，也不做一个会静默错的入口。引文仍然必须逐字（validateCompression 原文比对），模型编的引文被 counted 进 droppedQuotes 而不是信任。

## 影响、验证与回滚
改动面：新增 core/support/persona-review.js、core/support/context-continuity.js（+ compressContextAsync）、src/bridge/review-line.js、scripts/test-review-line.mjs、本条 case；src/persona-review.js 与 src/context-continuity.js 变 shim；core/index.js 收两个模块并计入 CORE_MODULES/CORE_SUPPORT（27 模块）；core/stance.js 加 personaStanceSection；src/bridge.js 三处（import、构造一行、POST /api/memory/review 端点）；scripts/audit-bridge-harness.mjs 加 reviewLineModule 注入（VM 会删掉顶层 import，漏注入即 createReviewLine 未定义）；scripts/test-core-boundary.mjs 支撑清单加两项；scripts/test-audit.mjs 登记。

默认零成本：端点只走显式 POST，控制台端点鉴权是默认拒（新端点自动继承），没人点就没有任何请求；llm-line 无凭据时 available() 为假，端点在本地就返回 model-unavailable，不发起请求。

验证：node scripts/test-review-line.mjs 14/14（假 llmLine，零真实请求：默认只发小节且卡片禁忌段一个字都不外发、无小节拒绝、full 缺 confirm 拒绝且零请求、full+confirm 才发全文、模型不可用零请求、假引文被丢弃、真引文 unreviewed、空卡片与超长本地拒绝、注入点抛错返回 model-error 不外溢、日志不含正文、压缩 ok 路径与假引文丢弃且不回 archive、无 turns/无正文/不可用/抛错四个边界、turns 超 200 只取最近、stats 只累计计数）；test-context-continuity 5/5（含新增「同步入口绝不吃 Promise」）；test-persona-review 4/4；test-core-boundary 8 节全过 27 模块；test-audit-bridge（VM 真启动 bridge.js）全过。

回滚：删 src/bridge/review-line.js 与 core/support/ 两个模块的 compressContextAsync 之外的改动即可；若要连归位一起回滚，把 src 两个 shim 换回实体并把 core/index.js 的两项摘掉。无状态迁移、无数据文件改动。

## 发布交接
?rev= 同一发布车次沿用 20261203-v12-memory，本包不换令牌；F5 实装时统一换一次并复跑 test-core-rev-sync。真要使用需要 memoryCard.llm 至少一个凭据可用（DODO_API_KEY 或 DASHSCOPE_API_KEY）。审阅结果目前没有 UI 入口，前端要在控制台加「审阅角色卡」按钮时再议（当前只能 curl POST /api/memory/review）。未发布。
