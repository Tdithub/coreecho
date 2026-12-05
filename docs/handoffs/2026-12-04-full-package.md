# CoreEcho 对接全量包（2026-12-04 · rev 20261204-v13）

> 给维护/调试侧的完整交接。功能开发侧（本会话）已把机制层、外层联动、信息流、三层存储、
> 醒/睡 LLM 决策全部落地并推 main。这份是「怎么接、开哪些开关、注意什么」的一页纸。
> 测试基线见 `docs/TESTING-CHECKLIST.md`；发布流程见 `docs/RELEASE.md`。

---

## 1. 总览：一条实时信息流的完整链路

```text
QQ / B站 消息实时进来
  ↓ 感知   queryCore（core/core-terminal.js）：语气 + 场地 + 图式 + 记忆召回 + 情绪 → 倾向（纯规则）
  ↓ 世界模型 cognize（core/mind-model.js）：知识 KG + 意志 recallFor + 情感 liking（三支柱）
  ↓ 决策①  decideWake（src/wake-decision.js）：本地 27B / 云模型 → 醒 / 不醒（影子 → 否决闸）
  ↓ 决策②  assistant（src/agent-loop.js）：醒了之后，LLM 工具循环决定怎么回 / 调什么工具
  ↓ 工具面  filterToolsByScene（src/info-flow.js + tool-registry.js）：按场景切工具
  ↓ 回写    记忆卡（active 层）+ 向量记忆（vector 层）+ 归档（archive 层）
```

三层存储闭环（W 驱动）：

```text
active 层   高 W / 近 7 天 / 永久 → 记忆卡提示词（tierRecordFilter 只放 active）
vector 层  低活跃 → 向量语义检索（tierEntryFilter('vector') 只检索低活跃）
archive 层 已忘 → 归档 JSONL，不注入不检索
```

---

## 2. 新模块清单（本会话落地）

### core/（机制层，纯函数、零 IO、不 import src）

| 模块 | 关键导出 | 说明 |
| --- | --- | --- |
| memory-card.js | `addMemoryRecord`, `selectiveEncoding`, `encodeModulation` | §13 选择性编码 + 边④三维编码（默认关） |
| forgetting-curve.js | `stepForgetting`, `wFloorOf` | 舍入 round→floor 修复（E14） |
| vector-memory.js | `tierEntryFilter`, `recordsFromInboxLines` | 低活跃层：tier 透传 + 检索过滤 |
| core-terminal.js | `queryCore` | 感知入口（只读规则信号） |
| timeline.js | `linkTimeChain`, `linkCausal`, `predict` | §14 时间/因果链 |

### src/（工程层，可 import core）

| 模块 | 关键导出 | 说明 |
| --- | --- | --- |
| memory-orchestration.js | `orchestrateMemory`, `securityRecordFilter`, `tierRecordFilter` | 编排门面 + 渲染过滤 |
| memory-tier.js | `assignMemoryTier`, `partitionByTier` | W 分层（永久恒 active） |
| wake-decision.js | `decideWake`, `buildWakePrompt`, `parseWakeAnswer` | 醒/睡 LLM 决策 |
| local-models.js | `discoverLocalModels`, `buildLocalComplete` | 本地模型文件夹 |
| info-flow.js | `resolveInfoFlow`, `sceneToolPolicy`, `filterToolsByScene` | 信息流入口 |
| tool-registry.js | `categoryOfTool`, `categorizeTools` | 统一工具注册表 |
| emergency-switch.js | `emergencyState`, `countHighRisk` | 安全总闸（一键全断 + 自动熔断） |
| degradation-log.js | `recordDegradation`, `recentDegradations` | 静默降级日志 |
| scene.js / security-gate.js / person-archive.js / encode-modulation.js / retrieval-layers.js | — | 外层联动纯模块 |
| attention-gate.js / perceive.js / brainline.js | — | 感知层（§9 注意力门控） |
| agent-loop.js / agent-runtime.js / agent-toolbox.js / diary.js | `assistant`, `createAgent`, `TOOL_LIST` | 行动层/工具层 |

---

## 3. 配置开关全表（默认全关，逐条开启观察）

| 开关 | 位置 | 默认 | 开启后 |
| --- | --- | --- | --- |
| `orchestration.enabled` | `memoryCard.orchestration` | false | 外层联动编排影子（场景→人物→安全→调制→分层→归层） |
| `tier.enabled` | `memoryCard.tier` | false | W 分流：提示词只含 active 层（默认 activeMinW=0.5） |
| `selectiveEncoding.enabled` | `memoryCard.selectiveEncoding` | false | §13 低显著度消息不落卡（salience 0~1 < theta=0.3，需宿主传 input.salience） |
| `encodeModulation.enabled` | `memoryCard.encodeModulation` | false | 边④：身份+好感→R/A 编码 |
| `wakeDecision.enabled` | `socialV2.wakeDecision` | false | 醒/睡 LLM 决策（shadow 档；shadow=false 转否决闸） |
| `tier` | `vectorMemory.tier` | ''（全部） | 配 `'vector'` 后向量只检索低活跃层 |
| `emergency` | `emergency.{manualOff,autoTrip,highRiskThreshold,windowMs}` | manualOff=false | 总闸：一键全断 / 高危自动熔断 |
| `userModel.enabled` | `userModel` | false | 用户认知卡 |

**醒/睡决策两档：**

```jsonc
{ "socialV2": { "wakeDecision": {
    "enabled": true, "shadow": true,              // 影子档：只记日志，不改行为
    "endpoint": "http://127.0.0.1:11434/v1/chat/completions",
    "model": "qwen2.5-27b"
} } }
// shadow=false → 否决闸：LLM 判「不醒」就拦（llm-veto），「醒」或异常走规则
```

---

## 4. 桥接接线点（需维护侧在 bridge 完成）

### 4.1 embedding 降级日志（静默降级 #2）

```js
import { recordDegradation } from './degradation-log.js?rev=20261204-v13';
// 向量召回/embedding 的 catch 里：
if (err?.code === 'vector.model-space-mismatch') {
  recordDegradation(COREECHO_DIR, { kind: 'embedding-model-space-mismatch', detail: String(err?.message ?? '') }, fs);
}
```

### 4.2 紧急熔断事件计数（总闸 #4）

```js
// OOM / 疑似密钥泄露 / 正则死循环 / 崩溃循环处，记高危事件：
recordDegradation(COREECHO_DIR, { kind: 'oom', detail: '...' }, fs);   // kind ∈ HIGH_RISK_KINDS
// emergencyState 窗口内高危事件数 ≥ highRiskThreshold(默认3) 即自动熔断
```

> **目录陷阱（照抄必踩）**：降级日志写入/读取目录必须一致，都是 `COREECHO_DIR`
> （`path.join(DSH_HOME, 'coreecho')`）。**照抄 `STATE_DIR` 会导致 `recentDegradations` 读到空数组、
> `emergencyState` 的 autoTrip 恒 0**。bridge 里已有 `noteDegradation()` 包装（限速+脱敏+写 COREECHO_DIR+绝不抛），
> 优先用它，别自己拼 `recordDegradation`。

> **regex-loop 已登记未接线**：`regex-loop` 在 `HIGH_RISK_KINDS` 与 `DEGRADATION_KINDS` 都登记为高危，
> 但全仓还没有「正则死循环检测点」去写它（OOM/sensitive-leak/crash-loop 三类已接，正则兜底循环的检测还没建）。
> 这是**待建检测点**，不是接线漏项——检测点本身（防灾难回溯）还没实现；留着这个 kind 是对的，别删。

### 4.3 边④编码的 relationTier / likingNet 注入

```js
// 宿主在 addMemoryRecord 前算好，经 input 传入（核心不自算关系/好感）：
addMemoryRecord(card, { text, emotion, relationTier, likingNet }, cfg, now);
// cfg.encodeModulation.enabled=true 时，R += rRelation*tier + rLiking*max(0,like)，A += aThreat*max(0,-like)
```

### 4.4 本地模型文件夹（自由放模型）

```text
<state>/local-models/models.json   →  [{ "name": "qwen2.5-27b", "endpoint": "http://127.0.0.1:11434/v1/chat/completions", "model": "qwen2.5-27b" }]
                                     （或直接丢 .gguf，按文件名兜底）
buildLocalComplete(model) → complete({system, text})（OpenAI 兼容口）
```

---

## 5. 关键注意事项（务必读）

1. **rev 必须全仓一致**：`20261204-v13`（`scripts/test-core-rev-sync.mjs` 硬门禁，改文件必须带 `?rev=20261204-v13`）。
2. **core 不 import src**：边界测试强制（`test-core-boundary.mjs`）。src 可 import core，反之不行。
3. **embedding 模型 ≠ LLM**：向量记忆里跑的是 bge/qwen3-embedding（只出向量），**不能做醒/睡决策**；决策必须用生成模型（27B）。
4. **配置白名单**：`normalizeMemoryCardConfig` 等 normalize 只放行白名单键，新 config 键不写进 normalize 就永远读不到（undefined）。
5. **所有新功能默认关**：`enabled:false`，先 shadow 观察再开，可回退。
6. **舍入陷阱已修**：`stepForgetting` 权重 round→floor（E14），权重不会再卡在 θ2 边界永不 forgotten。
7. **token 撤销**：`github_pat_11A27A...`（用户多次提醒，用毕即废）。

---

## 6. 测试基线

```text
全量审计  node scripts/test-audit.mjs → 283 脚本：258 过 / 12 环境闸跳过 / 13 环境-only 失败（exit 0）
硬门禁    node scripts/test-core-rev-sync.mjs ✅  +  node scripts/test-core-boundary.mjs ✅（28 模块）
完整清单  见 docs/TESTING-CHECKLIST.md
环境闸    koffi 原生 / MCP 服务 / 网络 / CRLF，需 Windows 真机重跑
```

---

## 7. 交接完成度

```text
✅ 五项维护反馈（#1 容量 / #2 降级日志 / #3 rev+orchestration / #4 总闸 / #5 验证矩阵模板）
✅ 信息流闭环（resolveInfoFlow → decideWake → filterToolsByScene → orchestrateMemory → assignMemoryTier）
✅ 三层存储（active 提示词 / vector 语义 / archive 归档）
✅ 三维编码边④（身份+好感 → R/A）
✅ 统一工具注册表（QQ/B站 按名字归类 + 场景过滤）
✅ 醒/睡 LLM 决策（影子 + 否决闸，接进 bridge）
✅ 一年多模拟测试 + 舍入陷阱修复
⬜ 发版验证矩阵（发版时按 docs/RELEASE.md 一·六 填环境）
⬜ 桌宠前端（等做出来再接 Agent 工具层）
```

---

## 8. 变更记录

| 日期 | 变更 | 提交 |
| --- | --- | --- |
| 2026-12-04 | selectiveEncoding 从 importance 改回 salience 口径（§13 设计原意），theta 默认 0.3 | `73f9e94` |
| 2026-12-04 | tier 默认 activeMinW 1.0 → 0.5（1.0 砍 71% 太狠） | `73f9e94` |
| 2026-12-04 | wiring-points §1/§2 示例目录 STATE_DIR → COREECHO_DIR + 目录陷阱警告 | `91f84cd` |
| 2026-12-05 | full-package §4.1/§4.2 同修目录陷阱 + regex-loop 未接线说明 | `39fcd6d` |

**三件事拍板（2026-12-05，与维护侧对齐）：**

```text
① full-package §4 STATE_DIR 陷阱 —— 已修（改 COREECHO_DIR + 警告）
② regex-loop 未接线 —— 保留 kind（对的风险类别），记「检测点未建」待办，不是漏项
③ agent.enabled —— 建议开 shadow（shadow=true），攒「她会不会把事情交出去」的观测样本
```

