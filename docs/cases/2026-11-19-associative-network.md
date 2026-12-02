# 联想网络 A_ij + 传播激活检索（记忆「互相勾连」的链路）

> 按 `_TEMPLATE.md` 写的 case 记录。对应设计文档：`@C:\Users\Muxi\Downloads\emotion_memory_system(1).py` 的 **§5 联想网络**（`A_ij` 联想图 + 传播激活检索）。

## 现象

- 设计文档 §5 要求：记忆之间建**联想图** `A_ij`（相似度 ≥ `θ_sim` 建边，边权 `α_edge·sim` 封顶 `A_MAX`），检索时做**传播激活**（从命中的种子记忆沿边扩散 `HOPS` 跳，每跳 `delta_j += a_ij·act_i·decay_act`），让「相关的往事」跟着被带出来。
- 现有记忆卡 `src/memory-card.js` 只按「单条记录自己」的 `weight × (1−μ·suppression) × (1+κ·valence) × confidence` 排序注入，**记录之间没有边、没有联想扩散**——同一件事散成几条记录时，只会命中字面那一条，勾不出上下文里相关的另一条。
- 影响面：只影响「读」（检索排序多一批联想邻居）和「写」（每条新记录多存一个 `assoc` 数组），**不丢数据、不碰密钥、不花钱**。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 桌面端（本机） |
| CoreEcho 版本 | 0.8.9（`feat/emotion-memory` 工作树，HEAD `f8c4902`） |
| 安装方式 | git（仓库 `C:\Users\Muxi\coreecho` + 沙盒工作树 `C:\Users\Muxi\coreecho-emotion-memory`） |
| 其它相关版本 | Node 24 |

## 根因

- 记忆卡记录是**纯文本**（没有向量），而设计文档 §5 的「`cos(cue, vec)`」假设了向量表示。真正的向量召回走另一套 `src/vector-memory.js`（`rankVectorMemories = 0.55·cos + 0.30·lex + 0.05·importance + 0.10·recency`，依赖 embedding 服务）。记忆卡侧**没有**任何「记录 vs 记录」的相似度或联想结构，所以 §5 整段是空白。
- 落地取舍：记忆卡不引入 embedding（会拖慢每轮、加网络依赖），改用**字符二字 bigram Dice** 做文本相似度，与 `recallFullMemory` / `recall-rerank` 现有的「中文二字词」口径一致，零依赖、纯函数、可单测。

## 完整逻辑（给用户看的那一遍）

- **链路**：`makeRecord` 入库（`assoc: []` 占位）→ `addMemoryRecord` 落库后建边 → `normalizeRecord`（存盘往返白名单，去非法边）→ `applyDailyDecay`（边按日衰减 + 剪枝）→ `renderMemoryCard`（`spreadActivation` 把联想邻居注入候选池）。
- **机制**：
  - **相似度**：`textSimilarity(a,b)` = 字符二字 bigram 的 Dice 系数 ∈ [0,1]（相同=1、无交集=0）。
  - **建边**：`buildAssoc` 只存「新记录 → 既有记录」单向边（`sim ≥ thetaSim` 且跳过自己/`forgotten`），边权 `min(aMax, alphaEdge·sim)`，每条记录封顶 `maxEdgesPerRecord` 条。**不存对称边**，检索时由 `spreadActivation` 临时补反向边按无向图扩散——避免「改一边要同步另一边」的对称存储坑。
  - **传播**：`spreadActivation(seeds, records, cfg)` 从种子记忆（`{id, act}`）出发，`hops` 跳，每跳 `delta_j += a_ij · act_i · decayAct`，不回灌种子；返回 `Map<id, delta>`，注入层按 `delta` 排取 `spreadTopN` 条进候选池。
  - **衰减/剪枝**：`decayAssoc` 每日 `w -= decayEdge`，低于 `pruneBelow` 断边——边跟记录一样会老、会淡。
  - **强化**：`reinforceAssoc`（Hebbian 共检索强化）已实现为纯函数，但**暂未接线**（`touchMemories` 单次最多命中 2 条，共检索信号太弱，留到检索回冲重构时再挂）。
- **爆炸半径**：纯函数 × 零 IO。`assoc.enabled:false`（默认）时**建边 / 衰减 / 传播全部不跑**；唯一可观察变化是「新记录多存 `assoc:[]`」「旧记录 load-save 补齐 `assoc:[]`」（加性、无害）。
- **取舍**：
  - A 用 embedding 算 `cos(cue,vec)` → 否决（记忆卡是文本层，引入向量会拖慢每轮 + 加网络依赖；向量召回已有 `vector-memory.js` 独立负责）。
  - B 存对称边（`A_ij` 和 `A_ji` 都写）→ 否决（对称存储要两边同步，衰减/剪枝/强化都得改两份，易漂移）；改「只存单向 + 检索补反向」。
  - C 建边也走 enabled 开关之外 → 否决（字段是地面真值，应每条记录就位；「存下来」和「用起来」解耦，开配置不用等新记录慢慢攒）。
- **生效与重启**：`src/associative-network.js` / `src/memory-card.js` 是代码，改完要重启 DSH（插件侧）；配置 `memoryCard.assoc.enabled` 走 `normalizeMemoryCardConfig`。
- **第一版约束（如实声明）**：传播激活只在检索层开启时生效（`emotionWeight.enabled` + `retrieval.layered` 都开），因为它挂在 `renderMemoryCard` 的分层注入之后；否则 `spreadActivation` 的邻居进不了候选池。

## 修法

- 新增 `src/associative-network.js`（纯模块）：导出 `ASSOC_VERSION` / `DEFAULT_ASSOC_CONFIG` / `normalizeAssocConfig` / `textSimilarity` / `edgeWeight` / `normalizeAssocList` / `linkCandidates` / `buildAssoc` / `reinforceAssoc` / `decayAssoc` / `spreadActivation`。
- `DEFAULT_ASSOC_CONFIG = { enabled:false, thetaSim:0.5, alphaEdge:0.5, aMax:5.0, decayEdge:0.01, reinforce:0.1, hops:2, decayAct:0.5, pruneBelow:0.01, maxEdgesPerRecord:8, spreadTopN:4 }`（对齐设计文档 §10 参数：`THETA_SIM=0.5 / ALPHA_EDGE=0.5 / A_MAX=5.0 / DECAY_EDGE=0.01 / REINFORCE=0.1 / HOPS=2 / DECAY_ACT=0.5`）。
- `src/memory-card.js` 接线 10 处（均带 `[localpatch:associative-network]` 注释）：
  1. `import { DEFAULT_ASSOC_CONFIG, normalizeAssocConfig, normalizeAssocList, buildAssoc, decayAssoc, spreadActivation }`（`:36`，紧跟 metacognition import）；
  2. `DEFAULT_MEMORY_CARD_CONFIG` 加 `assoc: DEFAULT_ASSOC_CONFIG`（`metacognition` 之后）；
  3. `normalizeMemoryCardConfig` 白名单加 `assoc: normalizeAssocConfig(raw.assoc)`（`metacognition` 之后）——**漏进白名单就永远读默认值**；
  4. `normalizeRecord` 白名单加 `assoc: normalizeAssocList(raw.assoc)`（`confidence` 之后）——**漏加会在 load→save 往返被抹掉**；
  5. `makeRecord` return 对象加 `assoc: []`（`confidence` 之后）；
  6. `addMemoryRecord` push 落库后 `if (cfg.assoc?.enabled === true) record.assoc = buildAssoc(record, card.records, cfg.assoc)`；
  7. `renderMemoryCard` 加 `const assocOut = {...DEFAULT_MEMORY_CARD_CONFIG.assoc, ...(cfg.assoc ?? {})}`（`mcOut` 旁）；
  8. `renderMemoryCard` 候选池建完后 `spreadActivation` 把联想邻居 push 进池（过滤已在池/已可见/已淘汰/`forgotten`/`weight<=0`，`slice(0, spreadTopN)`）；
  9. `applyDailyDecay` 加 `assocOut`；
  10. `applyDailyDecay` suppression 衰减后 `if (assocOut.enabled && (record.assoc ?? []).length) { record.assoc = decayAssoc(record, assocOut); passChanged = true; }`。
- 回滚方式：`memoryCard.assoc.enabled=false`（默认即关，零行为变化）；或 `git revert` 本段提交。

## 验证

- 自动化：`node scripts/test-associative-network.mjs` **13/13**（版本、默认关 + 非对象输入、单键覆盖 + 越界钳制、`textSimilarity` 相同=1/无关=0/部分重叠、`edgeWeight` 封顶、`normalizeAssocList` 去重去非法、`linkCandidates` 跳过自己/forgotten + 封顶、`buildAssoc`、`reinforceAssoc`、`decayAssoc` 衰减 + 剪枝、`spreadActivation` 2 跳 + 不回灌种子 + 每跳 `decayAct`、`hops=1` 只一跳、`decayAct=0` 不扩散、无向反向边）。
- 回归：`node scripts/test-memory-card-wiring.mjs` **OK**；`node scripts/test-memory-card.mjs` **25/27**（2 个失败与改动前基线逐项一致，非本次引入）。
- `npm run test:audit` **157/165**：8 个失败逐一与改动前基线核对，全部为既有失败（token-economy / memory-card×2 / memory-sharing / stickers / voice-route / core-rev-sync / session-rollover / release-manifest），**本次新增脚本 test-associative-network 通过，无新增失败**。
- 没验证到的部分（老实写）：**没在真实 QQ 唤醒路径端到端跑过**（`assoc.enabled` 默认关，传播激活要 `emotionWeight.enabled` + `retrieval.layered` 都开才生效）；`textSimilarity` 的 bigram Dice 是「零依赖」的近似，没和 `vector-memory.js` 的余弦做过检索质量对比（要不要引入、何时引入，留给 P4 图式层一并评估）。

## 遗留 / 后续

- 需要补的：`reinforceAssoc` 已实现未接线，等检索回冲重构（让 `touchMemories` 能拿到「本次共检索的多个 id」）再挂。
- 待主人拍板：**要不要开 `memoryCard.assoc.enabled = true`**（默认关，与 `metacognition` / `curve.writeClarity` / `memoryRoute.enabled` 同款策略）。
- 后续方向（对齐设计文档 P3–P6）：P3 情绪字段填满后重开 fading affect §4 + 淡化池状态机、P4 图式层 §7（届时 `schema` 来源 + 更强的相似度才一起上）、P5 情绪饱和/峰终/间隔 §3、P6 predict_affect/decide §9。
