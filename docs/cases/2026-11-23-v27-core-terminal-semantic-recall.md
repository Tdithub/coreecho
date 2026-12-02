# Case：v27 对齐（回冲相关性门 / 书签 / 睡眠剥离校准）+ CORE 终端三处断线修复 + 终端接语义召回

## 现象

- 用户要求「阅读新的设计稿（v27）再对齐 coreecho」，随后在 CORE 终端现状勘查中要求「现在的终端还可以更近一步吗」，选定第 1 项「终端接上主链语义召回」。
- 勘查发现 CORE 终端影子观察（core-shadow.jsonl 189 行）**schemaCount 恒为 0**（卡里明明有 32 个图式）。
- 终端好感行偶发渲染「对self，有点别扭」——把对自己的账当成眼前这人的观感。
- 终端「跟着浮上来的」靠字符 bigram（`cueRelevance`），实测约 30% 消息召回为空。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | 0.2.2-rc.5 |
| CoreEcho 版本 | v19 引擎 + v27 对齐批次 |
| 安装方式 | git（C:\Users\Muxi\coreecho，junction 到 ~/.dsh/coreecho） |
| 设计稿 | 情绪加权记忆与遗忘系统-设计文稿(5).md = v27（与 (4).md 同哈希）；emotion_memory_system(4).py 自述 v25（py 落后文稿） |

## 根因

**A. v27 差异（文稿 vs 实现）**

- 回冲无相关性门：`touchMemories` 命中（token 级）就回冲 W，v27 要求只回冲 `cos≥RECHARGE_THETA=0.4` 的相关记忆、ε 弱命中不回冲。
- v26 书签 mark()/tagged() 无对应实现。
- `sleepEmoDecay` 0.3 太狠（v26 校准为 0.05）。

**B. CORE 终端三处断线**

- `src/bridge/core-line.js:112` 只传 `card: { records }`，丢 `card.schemas` → `schema.source='card'` 读不到持久化图式 → schemaCount 恒 0。
- `corePromptBlock` 从不渲染 `out.schemas` → 图式算出来也不进提示词（所以上一条一直没人发现）。
- 好感行按 `|net|` 取第一条 → 常取到 `target='self'`（`src/liking.js:68`：isSelf→'self'、tags 含 owner→'owner'、senderId→`qq:<QQ>`）。

**C. 语义召回接线**

- 向量索引 id（`vm_`）与卡记录 id（`mem_`）**不同源**（交集 0），但文本归一键（去空白截 60 字）命中 1977/2000 = 98.9% → 按文本键映射可行。
- `buildWakePromptV2` 是同步函数，向量调用不能在其内部做。
- 线上 `memory.mode='narrative'` 时主链 `vectorRecallBlockForWake` 直接 return ''，缓存永远不填 → 终端要自己 embed+回填，与主链共享同一缓存实例。
- embedding 服务（18765）当前不在线 → 语义通道必须失败退回字面。

## 完整逻辑

- **链路**：bridge 投递侧（异步）先 `coreSemanticScoreMap(query, key)` 算好语义表 → 同步 `buildWakePromptV2(..., semanticScores)` → `corePromptLine(key, msg, st, semanticScores)` → `queryCore` 塞进 `cfg.predict.semanticScores` → `cueRelevance` 取 max（字面 vs 语义）。
- **机制**：语义分是「换说法的弱证据」，字面命中是「强证据」，取 max 混合保证任一边的相关都不被另一边的 0 抹掉；语义 Map miss 等价纯字面，完全向后兼容。
- **取舍**：不改 scoreMemory（那是入库打分不是检索打分）；search_memories 不做（vectorMemory 已覆盖）；不把 Float32Array 直接传 `scoreVectorHits`（`normalizeVector` 要求 Array，需 `Array.from`——探针验证自余弦 1.0000000177）。
- **生效与重启**：全部在 `C:\Users\Muxi\coreecho\src`，桥接进程重启后才加载。

## 修法

1. `src/forgetting-curve.js`：`DEFAULT_FORGETTING_CONFIG` 加 `rechargeTheta: 0.4`；导出 `rechargeGateOf(sim, cfg)`。
2. `src/memory-card.js` touchMemories：命中后 `textSimilarity` 过 gate，相关才拿 spacing/回冲/复活等增益；ε 弱命中只刷 lastSeenAt+recallCount。
3. 书签三件套：normalizeRecord 白名单 `marked/markedAt/bookmarkTags`；`refreshForgetting` 跳过 `marked===true`；导出 `markMemory/unmarkMemory/taggedMemories`。
4. `src/memory-consolidation.js:43`：`sleepEmoDecay: 0.3 → 0.05`。
5. `src/bridge/core-line.js`：透传 `card.schemas`；新增 `who`（personFocusV2 + ownerQQ 判定）。
6. `src/core-terminal.js`：`queryCore` 读 who/semanticScores；`corePromptBlock` 渲染【一直以来的印象】图式行；好感行排除 SELF_TARGETS、按 who 精确匹配。
7. `src/bridge.js`：新增 `coreSemanticScoreMap`（共用 `getVectorRecallCache`/`vectorIndexRevision`，miss 时自己 embed+回填，异常 `logThrottled('core:semantic', 10min)` 返 null）；投递侧 await 后作第 4 参传 `buildWakePromptV2`。
8. `src/predict-affect.js`：导出 `semanticKeyOf`；`cueRelevance` 语义分取 max 混合。
- 回滚：单 commit revert 即可。

## 验证

- test-memory-card 56/56、test-forgetting-curve 28/28、test-memory-consolidation 63 断言、test-predict-affect 32/32（+7）、test-core-terminal 22/22（+2）、test-core-line 13/13（+1）；core 八文件全绿；`node --check src/bridge.js` OK。
- 真实卡+真实索引 60 条 cue：语义通路给出与字面不同的邻居（「那家店关门了」语义捞回「楼下的火锅店倒闭了」），自余弦 1.0000000177 验证向量提取正确。
- 影子对比（最近 40 条有原文）：图式行 0 → 30 条；好感行不再指向 self。
- 400 天 sim-full-subsystems issues 0。

## 遗留 / 影响

- 未重启桥接 → 改动尚未在线上生效。
- embedding 服务（18765）当前不在线：语义通道上线后自动生效，离线时自动退回字面（零回归）。
- commit：`24a8aeb fix(memory): v27 对齐与 CORE 终端增强——回冲相关性门/书签/语义召回/图式好感接线`（12 文件 +609/−24）。
- 后续候选（按性价比）：图式质心不像认知（`src/schema.js:114` centroid 就是成员记忆原话截 60 字）；群聊 who 靠推断，正解把 senderId 透到 corePromptLine；点火（shadow→enabled）暂缓（tone 184/189 neutral，判别力偏弱）。
