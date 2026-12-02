# Case：情绪预测 + 趋近/回避决策 —— predict_affect / decide

> 大纲 `emotion_memory_system v4` §14.2 输出端 / §15.2。P6。CORE API。

## 现象

- 用户看到什么：记忆卡里已经存了情绪量（eValencePos / eValenceNeg / eIntensity / eLabel / weight / confidence / knowledgeSource），但**没有一个「给定眼下情境（cue）→ 输出她会有什么感觉、想靠近还是躲开、依据是什么」的出口**。情绪数据是死的，没有变成「她面对下一件事时怎么想」。
- 用户核心要求（m00756）：「亲历情绪是核心、数据是引导不是锁、人味优先」。这块恰恰是这条原则**最该落地**的地方：把「她真正亲历过、被亲口说过的事」变成一句可审计的倾向，而不是硬性命令。
- 影响面：纯新增一个可 import 的核心 API，不动记忆卡、不接线任何自动注入路径、默认关，零线上行为变化。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 0.2.1-rc 系 |
| CoreEcho 版本 | 0.8.9（feat/emotion-memory 工作树） |
| 安装方式 | git 工作树（沙盒） |
| 其它相关版本 | node >= 22.13.0 |

## 根因

- 代码位置：输出端在设计文档 §14.2（`predict_affect`）/ §15.2（`decide`），实现行 614-639；CoreEcho 从未落过这一块。
- 为什么之前没做：输出端是「最后一环」，依赖前面 P1（confidence/knowledgeSource）、P2（联想网络）、P5（权重动态）都就位后才有料可聚合；前面几轮都在补「存/检索/衰减」，没有到「输出」。

## 完整逻辑（给用户看的那一遍）

- **链路**：任何表面（QQ / B站 / 桌宠 / 未来插件）拿「cue = 眼下要面对的情境」+「记忆卡记录」，`import { predictAffect, decide } from 'predict-affect.js'` 即可调用。上游 = memory-card.json 的记录（已带情绪量 + W + confidence）；下游 = 返回 `{ Vp, Vn, I, approach, evidence, count }`，由调用方决定怎么用（写进提示词 / 展示 / 直接给决策建议）。
- **机制（§14.2 照搬）**：
  - 检索：按 cue 相关度取 topK 条非 forgotten 记忆；cue 为空退化成「按 W×confidence 取前几」的自由回忆。
  - 聚合：`Vp = Σ(W·c·Vpos)/Σ(W·c)`、`Vn = Σ(W·c·Vneg)/Σ(W·c)`、`I = Σ(W·c·I)/Σ(W·c)`、`avoidance = Σ(W·c·Avo(label))/Σ(W·c)`、`approach = 1 − avoidance`。
  - 决策（§15.2）：`Vn > Vp 且 approach < 0.5` → 回避；`Vp ≥ Vn` → 趋近；其余 → 观望。
- **「亲历/引导不是锁」两条落地**：
  - **亲历** = W×confidence 加权。主人亲口(owner 0.95)、亲历(experience 0.9) 权重高，转述(social 0.8)/推断(inference 0.85) 低，所以她**真正经历过、被亲口说过的事**主导倾向。
  - **引导不是锁** = 输出连续倾向 approach + 软标签 action + 证据列表。evidence 每条带 id/text/knowledgeSource/confidence/weight/valence/label/clarity，她能看见「我为什么有这感觉」，也能基于当下推翻，不是命令。
- **爆炸半径**：0 进程接线（纯函数不接线）× 默认关 = 0 分；不碰密钥、不花钱、不删数据。
- **取舍**：
  - A：接线进 memory-card.js 的提示词渲染，自动往 QQ 提示词塞「当前情绪倾向」。→ 不选，因为「引导不是锁」+ 各表面语境不同（B站公开 vs QQ 私聊），自动塞反而把私密情绪泄到公开人格。
  - B（选中）：做成独立纯函数 API，任何表面想用时自己 import。→ CORE 命门（m01052「不止一个地方」）靠这个解决：别的插件不用再读 md 文件蹭，直接调函数。
- **生效与重启**：纯函数零 IO，无自动接线，无需重启即有 import 能力；要真正在某个表面用起来，需该表面后续主动调用（未做）。

## 修法

- 改了什么：
  - 新增 `src/predict-affect.js`（纯函数零 IO，无 import）：`PREDICT_AFFECT_VERSION=1`、`SURF_AVOIDANCE`（正面0.0/约定0.1/中性0.3/混合0.5/负面0.7/冲突0.9，适配自大纲 §3.3 的 7 类 → CoreEcho 6 类）、`DEFAULT_PREDICT_CONFIG`（enabled:false / topK:3 / minSimilarity:0.15），以及 `normalizePredictConfig` / `avoidanceOf` / `cueRelevance` / `livedWeight` / `predictAffect` / `decide` / `predictAndDecide`。
  - 新增 `scripts/test-predict-affect.mjs`（14 用例）+ 注册进 `scripts/test-audit.mjs`。
  - **没有**接线 memory-card.js——P6 是「可供任何表面 import 的核心 API」，不是自动注入（见取舍 B）。
- 为什么选这个方案：输出端天然是「拉取式」（有 cue 才有预测），不是「推送式」（自动改行为），所以纯函数 API 比接线更对；也守「默认关 / 纯函数 / 零 IO」一贯约定。
- 回滚方式：`git revert` 本次提交；无自动接线，删除 import 即零影响。

## 验证

- 自动化：`scripts/test-predict-affect.mjs` **14/14**；`scripts/test-memory-card-wiring.mjs` **OK**；`npm run test:audit` **161/169**（8 失败全部 pre-existing：token-economy / memory-card×2 / memory-sharing / stickers / voice-route / core-rev-sync / session-rollover / release-manifest，**本次零新增**）。
- 失败路径：cue 相关度从 Dice 改成 bigram 包含率（Dice 对称，短 cue「火锅」vs 长文本 Dice≈0.1 被误拒；包含率不对称，短 cue 命中长文本=1）。修正后 13→14 全过。
- 没验证到的部分（老实写）：**未端到端**——没拿真 803 条记录跑 `predictAffect('火锅', records)` 看聚合出的 Vp/Vn/approach 数值合不合理；cue 相关度是启发式（bigram 包含率，无 embedding），相关度口径还需真数据校准。

## 遗留 / 后续

- 需要补的测试：真数据 dry-run（像 `dryrun-metacognition.mjs` 那样，只读跑几个典型 cue 看预测结果与证据是否合理）。
- 需要改的文档：ROADMAP §5 路线表补一条 P6。
- **未接线提醒**：P6 是 API 不是自动注入。要让它在 QQ/B站/桌宠真正跑起来，需要某一表面主动调用 `predictAffect/decide`（比如「回话前先预测一下对当前话题的倾向」）——这是下一步，需要用户拍板用在哪、怎么呈现（倾向写进提示词？还是只做决策建议？）。
- **cue 相关度口径**：现在是字符 bigram 包含率（`|cue_bigrams ∩ text_bigrams| / |cue_bigrams|`），零 embedding 依赖，但和 vector-memory.js 的 bge-m3 向量召回是两套口径；将来若要更准，可换 `rankVectorMemories` 的结果当检索层，本 API 只负责聚合 + 决策。
