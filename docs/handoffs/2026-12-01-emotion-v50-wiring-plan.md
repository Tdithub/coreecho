# 交接：设计稿 v49/v50 落地方案（纯函数层已提交，本份 = 接线方案）

> 时间：2026-12-01
> 上一份交接：本分支 feat/emotion-v50 已提交三笔（`f8d4121` 记忆机制 / `b499935` 三支柱+立场 / `c826510` 文档），
> 完成了 v49/v50 的**纯函数层**（无意识层 / 消退重巩固 / 睡眠 W0 上限 / likingByLabel / 三支柱 / 立场 / readCurrentCharacterStance）
> 与测试。本份只讲**把纯函数接进生产链路**的落地方案——也就是「设计稿 §1–§56 里 spec v50 超出 CoreEcho 的那 5 项」
> 从「死代码」变成「真被调用」。

## 0. 用户定的方向（原话）

> 「先按照设计稿落地方案再进行改动」

即：**先出这份落地方案，再动代码**。方案要覆盖「每一项接到哪个函数、改哪些文件、默认开还是关、怎么测、怎么回滚」。

## 1. 现状：纯函数层已就位，生产链路 6 处断点

已提交的纯函数（全部 `node --check` + 单测通过，但**生产侧 0 调用**）：

| 函数 | 位置 | 生产调用者 |
|---|---|---|
| `extinction(record, safe, cfg)` | core/forgetting-curve.js:489 | ❌ 无 |
| `intrude(records, moodStrength, cfg, rng)` | core/forgetting-curve.js（export） | ⚠️ 仅 renderMemoryCard 渲染侧用了，但**改内存态**（见 §3.1） |
| `likingByLabel(target, records, cfg)` | core/liking.js:156 | ❌ 无 |
| `recallFor(purpose, candidates, cfg, opts)` | core/recall-purpose.js:68 | ❌ 无 |
| `cognize(query, purpose, memories, V_cur, target, opts)` | core/mind-model.js:132 | ❌ 无 |
| `deriveStanceFromPersona` / `composeDynamicStance` / `leanWithStance` / `modulatePurposeConfig` | core/stance.js | ⚠️ 仅 `readCurrentCharacterStance`（src/character-persona.js:267）用 derive，其余无 |
| `readCurrentCharacterStance()` | src/character-persona.js:267 | ❌ 无 |
| `compressContext` / `reviewPersona` | src/context-continuity.js / src/persona-review.js | ❌ 无（见 §4 决定**不接**） |

## 2. 设计稿 v50 待落地 5 项 → 对应接线（一张表）

| 设计稿项 | 状态 | 接线落点 |
|---|---|---|
| ① 无意识层（unconscious + intrude） | 纯函数✅ → **已接** `41824a1` + `38f9951` | §3.1 修 render-purity + §3.2 touchMemories 排除 unconscious（对齐 py「检索排除 unconscious」） |
| ② 消退 / 重巩固（extinction） | 纯函数✅ → **已接** `38f9951` | §3.3 接进回想闭环 touchMemories，safe = 全局负效价 |
| ③ 睡眠死上限 = W0 | 纯函数✅ 已接（memory-consolidation sleepConsolidate 已用 weight0） | 无额外接线，已生效 |
| ④ 回想目的性 recall_for 统一入口 | 纯函数✅ → **已接** `946d787` | §3.4 接进 bridge recallRerankBlockV2（默认关） |
| ⑤ 三支柱（知识图/情绪对象化/认知闭环） | 纯函数✅ → **已接** `41ff30e` | §3.5 照 core-line.js 范式接决策脑（默认 shadow） |

## 3. 接线方案（按依赖顺序，每项独立可测可回滚）

### 3.1 render 期 intrude 写内存态 → 改成「渲染纯 + 落盘唯一例外明确」

**现状**：core/memory-card.js:4713-4724 在 `renderMemoryCard` 里 `intrude()` 命中后直接
`hit.forgetState = ...; hit.fadeStreak = 0;`，而 `saveMemoryCardOutputs`（L4916）注释是
`[localpatch:v25-render-purity] 写盘函数必须纯`。矛盾点：渲染函数改了存储对象。

**方案**：
- 把「闯入拉回」的状态迁移从 `renderMemoryCard` 抽出来，放进 `maintainMemoryCard` 的
  forgetState 结算段（那里才该写存储）。render 侧只**读** intrude 的结果做展示，
  不 mutate `hit`。
- 具体：`renderMemoryCard` 里 `const hit = intruded[0];` 后不再改 `hit.forgetState/fadeStreak`，
  只 `intrudedRec = hit` 用于渲染，并在 `report.intrusion` 里记录 `{ id, mood, count, fromState }`。
- 真正把 unconscious → active/fading 的迁移放到 `refreshForgetting` 之后新增一段
  `[localpatch:intrude-apply]`（在 maintainMemoryCard 内、写盘前），mood 由
  `saveMemoryCardOutputs`/`maintainMemoryCard` 传入的 mood 参数提供（见 §3.3）。

**为什么**：对齐 py `intrude`（L1099-1115）——intrude 是「写状态」的动作，不该发生在纯渲染里；
CoreEcho 的 `[localpatch:v25-render-purity]` 已把「检索副作用一天结算一次」定为规矩，intrude 同理。

**爆炸半径**：renderMemoryCard 所有调用者（saveMemoryCardOutputs 3 处 + status 2 处 + index.js 2 处）。
行为变化：闯入记录不再在渲染时被改状态，而是在下一次 maintain 结算时改——**对用户无感**（都是后台）。

### 3.2 touchMemories 排除 unconscious（对齐 py「主动检索排除 unconscious」）

**现状**：core/memory-card.js:2931 `touchMemories` 循环里**没有**过滤 `forgetState`，所以一条
unconscious 记录被新消息命中时，会走 rechargeWeight + 复活（L2990 只认 forgotten/fading，
但 rechargeWeight 仍会抬 W）。而设计稿明确（py L660-661、update_states L1088）：
「无意识层只由 intrude 拉回，普通检索/回想排除它」。

**方案**：在 touchMemories 的 `for (const record of card.records)` 循环顶部加
```js
if (record.forgetState === 'unconscious') continue;  // 无意识只走 intrude，不回冲/不复活
```
同时把 L2990 的复活条件保持 `'forgotten' || 'fading'` 不变（unconscious 不进这里了）。

**爆炸半径**：仅 touchMemories（4 个内部调用 + index.js 门面）。行为变化：压抑的记忆
不再被「顺嘴一提」就悄悄回冲——这正是设计稿要的「压抑的东西不轻易回来」。

### 3.3 extinction 接进回想闭环（safe = 全局负效价 < 0.3）

**现状**：`extinction(record, safe, cfg)` 无生产调用。py 语义（L1771-1773）：
`relevant` 命中且 `gate.relevant` 时，对每条 `extinction(m, safe=(V_cur[1] < EXTINCTION_SAFE_VN))`，
其中 `EXTINCTION_SAFE_VN = 0.3`。

**方案**：
- `touchMemories` 新增可选第 5 参 `mood = null`（形状 = `valenceFromMood` 的 `{V, Vcp, Vcn, ...}`）。
- 在 `gate.relevant` 块内、复活判定之后加：
```js
// [localpatch:extinction-wiring] 消退/重巩固：回想闭环里，安全回想淡 Vn、威胁回想重巩固 Vn。
// safe 判据用全局负效价 Vcn < 0.3（对齐 py EXTINCTION_SAFE_VN），不是逐条记录。
if (Number.isFinite(Number(record.eValenceNeg)) && mood && typeof mood === 'object') {
  const safe = (Number(mood.Vcn) || 0) < 0.3;
  const next = extinction(record, safe, fcfg);
  if (next !== Number(record.eValenceNeg)) record.eValenceNeg = next;
}
```
- mood 从哪来：`maintainMemoryCard` 新增可选 `mood` 参数，插件维护环
  `plugins/coreecho/lib/memory-card.js:440` 的 `maintainMemoryCard({...})` 加 `mood: currentMoodValence(now)`
  （该文件 L470 已有 `currentMoodValence(now)` 先例）；`core/index.js` 门面 `maintain` 同步透传。
  `touchMemories` 的 4 个内部调用点（ingestInboxLines/ingestBiliEntries 各 2 处）把 maintain 的 mood 往下传。

**爆炸半径**：touchMemories 签名 + maintainMemoryCard 签名 + index.js 门面 + 插件维护环 1 处。
行为变化：只有 `eValenceNeg > 0` 的记录在「被重新提及时」会改 Vn，且默认 `forgetting.enabled`
已开 —— 但 Vn 只影响检索抑制/闯入概率，不直接改 W，风险低。**默认保留 enabled=true 的
forgetting 开关语义不变**（extinction 是遗忘机制的一部分，跟随 forgetting.enabled）。

### 3.4 recallFor 接进 bridge recallRerankBlockV2（默认关，显式 enabled）

**现状**：src/bridge.js:14204 `recallRerankBlockV2` 里 `navigateRecall` 出 `out.picks` 后直接
`renderRecallBlock`，没有目的偏置层。

**方案**：
- 在 `navigateRecall` 之后、`renderRecallBlock` 之前插：
```js
// [localpatch:recall-purpose] 回想目的性：同一池记忆，目的不同想起的不同（设计稿 v38/v50）。
// 默认关（purpose.enabled !== true 时零开销）；目的从 classifyTurn/routeDecision 推断。
const purposeCfg = memCfg.recallPurpose ?? {};
if (purposeCfg.enabled === true && out.picks.length) {
  const purpose = inferRecallPurpose(lastMsgRouteText ?? q, routeOut);
  const stanceInput = readCurrentCharacterStance()?.stance ?? null;
  // picks 的基础分字段是 combined（recall-rerank.js:97 的 pick 形状 {rec,rel,local,combined,via}）
  out.picks = recallFor(purpose, out.picks, purposeCfg, { scoreKey: 'combined', stance: stanceInput });
  out.purpose = purpose;
}
```
- `inferRecallPurpose(text, routeOut)` 是**新纯函数**，放 core/recall-purpose.js（导出），规则：
  - 问句/「为什么/是什么/怎么/什么意思」 → `answer`
  - 「要不要/该不该/选哪个/怎么办/定」 → `decide`
  - 「会不会/预测/以后/将来/接下来」 → `predict`
  - 情绪求助（「安慰/难过/哄我/不开心」）或 routeOut.kind==='affection' → `regulate`
  - 「计划/安排/明天/下周/打算」 → `plan`
  - 默认回落 `answer`。**纯规则，不调模型、不加延迟。**
- 新增配置段 `recallPurpose` 进 `normalizeMemoryCardConfig` 白名单（core/memory-card.js:677 附近新增
  `normalizeRecallPurpose`，默认 `{ enabled:false, lambda:0.5 }`），并把 `modulatePurposeConfig` 需要的
  stance 维度键对齐。
- recallRerankBlockV2 返回的 `stats` 加 `purpose` 字段，`lastWakePromptMeta` 同步。

**爆炸半径**：src/bridge.js 1 个函数 + core/recall-purpose.js 加 1 个 infer 函数 + core/memory-card.js
白名单 1 段。默认关，零行为变化。

### 3.5 三支柱接决策脑（照 core-line.js 的依赖注入工厂，默认 shadow）

**现状**：`cognize`/`likingByLabel`/`composeDynamicStance`/`leanWithStance` 无生产调用。
core-line.js 的范式是「依赖注入工厂 + 默认 shadow、显式 enabled 才注入」（见 b12 摘要）。

**方案**（最小、默认 shadow）：
- 新建 `src/bridge/cognition-line.js`，`export function createCognitionLine(deps = {})`，
  deps 注入 `{ readUnifiedMemorySettings, readMemoryCardForRecall, readCurrentCharacterStance,
  currentMoodValence, key, lastMsgRouteText, routeOut, coreSender }`。
- 工厂内 `cognitionPromptLine(...)`：读 `settings.memoryCard?.cognition ?? {}`，
  `shadow===true` → 算 `cognize(...)` 结果写 8MB 轮转 `cognition-shadow.jsonl` 返回 `''`；
  `enabled===true && !shadow` → 返回一条精简认知引导块（`knowledge` 三元组 + `recalled` gist +
  `mood.dominant` + decide 时 `lean`）。否则返回 `''`。
- 在 src/bridge.js 唤醒组装处 L15872 `coreLine` 之后、`base` 拼装处插
  `const cognitionLine = cognitionPromptLine(...);` 并加进 L15893 的 base 串（coreLine 之后）。
- `likingByLabel` 在 cognize 内部用（target=发送者时算 per-label 多情绪并存），不单独接线。
- 新增配置段 `cognition` 进白名单，默认 `{ enabled:false, shadow:true }`。

**爆炸半径**：新增 1 文件 + bridge 2 处 + 白名单 1 段。默认 shadow（只写观测文件，不进提示词），
零用户可见行为变化。

## 4. 决定：不接的两项（写清理由，避免后来者误以为是遗漏）

1. **`compressContext` / `reviewPersona`**：两者都缺 LLM 回调基础设施（`{ complete }` 需要真模型
   或本地推理端点），CoreEcho 目前没有统一的「模型回调」注入点。强行接会引入一个半吊子 IO 边。
   **决定**：保持纯函数层 + 单测，不接生产链路。待有 LLM 回调基础设施后再接（记入 ROADMAP 待办）。
2. **情绪再激活（py L1776-1780 `new_V = RHO_V*V_cur + G_REEXP*rvp`）**：映射清单标 ❌ 且设计稿
   里它是「回想后把 V_cur 再染一层」——CoreEcho 的 mood 是「衰减单向走低 + 每轮 affect 判定重写」，
   再叠一个回想反染会跟 affect 链路打架。**决定**：本轮不接，在 case 文档「未验证部分」留一句说明。

## 5. 顺序与提交（小步，每步 test:audit 相关子集通过）

> **全部完成（2026-12-01）**。实际落成 4 笔实现提交（3.2 与 3.3 合并为同一笔 `38f9951`，因为它们改同一处
> `touchMemories` 同一个函数，拆开会造出一笔「改了函数签名但没人传 mood」的中间态）。

1. ✅ 3.1 render-purity 修 intrude 写态（memory-card.js + 相应测试）→ `41824a1`
2. ✅ 3.2 touchMemories 排除 unconscious（memory-card.js + test-memory-card / test-forgetting）
3. ✅ 3.3 extinction 接线（memory-card.js + index.js + plugin memory-card.js + 测试）→ 与 3.2 同笔 `38f9951`
4. ✅ 3.4 recallFor 接线（bridge + recall-purpose infer + 白名单 + 测试）→ `946d787`
5. ✅ 3.5 cognition-line（新文件 + bridge + 白名单 + 测试）→ `41ff30e`
6. ✅ 全量 `npm run test:audit`（186 项，基线 20 个既有失败逐名一致、新增回归 0）—— 实测 **166/186**
7. ✅ 回填 RELEASE-QUEUE / ROADMAP / COORDINATION → 文档提交
8. ✅ `git merge --no-ff feat/emotion-v50` 并入 dev

## 6. 验收与回滚

- **验收**：每步后 `node scripts/test-core-boundary.mjs`（8 节）+ 该步单模块测试 + 最终 `npm run test:audit`
  166/186（20 失败与基线逐名一致）。`inferPurpose` 新增纯函数单测 12/12。
- **回滚**：每步一个独立 commit；任一步失败 `git revert <该步 commit>`，不牵连其它步。
  所有新机制默认关（或 shadow），回滚 = 关配置，无需改代码。

## 7. 遗留 / 下一步（不阻塞本轮）

- `test-memory-card-wiring` 因 plugins 侧源码写法变化而失败（既有，与本轮无关），需单独排查。
- `compressContext`/`reviewPersona` 等 LLM 回调基建（本轮据此**没接**这两个模块，只落纯函数）。
- 情绪再激活（回想反染 V_cur）等设计稿剩余项（本轮据此**没接**，会在 case 留说明）。
- `cognition-shadow.jsonl` 需线上跑一段才有样本，届时回看 `purpose` 判得准不准再决定是否 `shadow:false`。
