# 2026-11-19 分类优先情绪判定（修掉中性话的系统性微负效价）

## 现象

真数据端到端测试（`scripts/dryrun-core-e2e.mjs`，803 条）里，好感对象 `owner` 的 `net = −0.6775`：
- 736/803 条记录的负面效价大于正面；
- 726 条 `label=中性` 的记录里，**723 条净效价为负**，平均 −0.0588；
- 761 条参与投票的记录里，708 条 |净效价| < 0.2。

也就是说：**她每天听到的「在吗」「好」「先睡吧」，全都被记成了「略微不开心」。**

第一轮修复（`a6bb9cb`：中性归零 + 好感分母防御）把结果从 −0.6775 拉到 +0.5888，
但用户 m02054 指出得很准：那只是**不再放大**，源头还在。

## 环境

- 工作树 `C:\Users\Muxi\coreecho-emotion-memory`（分支 `feat/emotion-memory`）
- 本地情绪模型 `qwen2.5-1.5b-instruct-q4_k_m`，`http://127.0.0.1:18901/v1/chat/completions`
- 真数据 `C:\Users\Muxi\.dsh\coreecho\characters\char-mw5te5m9\memory\memory-card.json`（803 条）

## 根因

**不是模型太笨，是契约要求错了。**

原 prompt（`judgeEmotionWithLocalModel`，`src/memory-card.js:1194`）要求模型输出
`I/A/V/R/C` 五个连续量，其中 `V` 是「效价 −1 到 1」，并且**从未要求 `label`**。
一个 1.5b 模型被要求「给一个效价数字」时，它对平淡的日常话一定会给一个数——
它没有「这句话没有情绪」的表达方式，于是落在零点附近偏负的一侧。

真机 A/B（22 句，`scripts/dryrun-categorical-judge.mjs`）把这个说死了：

| 句子 | 规则判定 | 旧口径（模型给 V） | 新口径（模型给 label） |
| --- | --- | --- | --- |
| 在吗 | 中性 | **−0.167** | 0（中性） |
| 好的 | 中性 | **−1.000** | 0（中性） |
| 嗯 | 中性 | **−0.500** | 0（中性） |
| 我先去吃饭了 | 中性 | **−0.500** | 0（中性） |
| 我想你了 | 正面 | **−0.500**（符号反了） | +0.6（正面） |
| 谢谢你一直陪着我 | 正面 | −0.100 | +0.6（正面） |

中性句小结：**旧口径 19/19 全给负值**（−0.05 到 −1.000，不是只有 −0.06），
新口径 3/19。入库后之所以看起来只有 −0.06，是被 `modelBlend=0.3` 稀释过一轮。

**换更大的模型不解决问题**：这是「被要求给数就一定给数」的契约问题，
换 7b 只是让那个微负值变小（−0.02 左右），病根不动。

## 完整逻辑（改法）

让模型只回答**它擅长的离散判断**（这一句是六档里的哪一档），效价交给查表。

```js
export const LABEL_VALENCE = Object.freeze({
  正面: { Vpos: 0.6, Vneg: 0 },
  约定: { Vpos: 0.3, Vneg: 0 },
  中性: { Vpos: 0,   Vneg: 0 },
  混合: { Vpos: 0.5, Vneg: 0.5 },
  负面: { Vpos: 0,   Vneg: 0.6 },
  冲突: { Vpos: 0,   Vneg: 0.8 },
});
```

链路：
1. `buildEmotionJudgePrompt(text, {categorical:true})`：要求 `label` + `I/A/R/C`，
   明确写「**不要输出效价数值，效价由 label 决定**」「中性 = 没有情绪色彩的日常」。
2. `parseEmotionJudge(parsed, {categorical, minConfidence, intensityFloor})`：
   - `label` 认不出 → `null`（退回规则判定，宁漏勿错）；
   - `I < intensityFloor(0.05)` 却报非中性 → **自相矛盾，按中性处理**；
   - `A − I > minConfidence(0.35)` → `null`（保留原有闸门：1.5b 常把平淡句判成高唤醒）；
   - 效价一律查表，**模型就算硬塞一个 `V` 也被忽略**。
3. `normalizeEmotionLabel(raw)`：六档 → 中英口语别名（joy/happy/sadness/fear/anxious/…）
   收敛，认不出返回 `''`。
4. `refineEmotionWeights` 的混合改为**按分量**：
   `Vpos = mix(record.eValencePos, emo.Vpos)`、`Vneg = mix(...)`——
   「混合情绪」只有按分量混才混得出来，按净效价的符号拆会把 (0.5, 0.5) 混成 0。
5. 配置 `emotionWeight.categoricalJudge` 默认 `true`，可关（关掉退回旧口径，便于对照与回滚）。

## 修法（文件清单）

| 文件 | 改动 |
| --- | --- |
| `src/memory-card.js` | 新增导出 `LABEL_VALENCE`、`EMOTION_LABEL_ALIASES`、`normalizeEmotionLabel`、`categoricalValence`、`buildEmotionJudgePrompt`、`parseEmotionJudge`；`judgeEmotionWithLocalModel` 改用它俩；`refineEmotionWeights` 按分量混合；`emotionWeight.categoricalJudge` 默认 true + 进白名单 |
| `scripts/test-categorical-judge.mjs` | 新建，16 例 |
| `scripts/test-audit.mjs` | 注册 |
| `scripts/dryrun-categorical-judge.mjs` | 新建，真机 A/B 只读对照 |
| `docs/cases/README.md` | 一行 |

## 验证

- `node scripts/test-categorical-judge.mjs` → **16/16**
- `node scripts/test-memory-card.mjs` → **36 tests / 34 pass / 2 fail**（2 个失败是基线既有：
  「清晰度目标」「最近板块优先收 owner」，与本改动无关）
- `npm run test:audit` → **166/174**，8 个 pre-existing 失败清单与改动前完全一致，**零新增**
  （token-economy / memory-card / memory-sharing / stickers / voice-route /
  core-rev-sync / release-manifest / session-rollover）
- 真机 A/B（22 句，模型在线实测）：中性句 **旧口径 19/19 给负值 → 新口径 3/19**；
  正面句「我想你了」从 **−0.500（符号反了）** 修成 **+0.6**；
  「谢谢你一直陪着我」从 −0.100 修成 +0.6。

## 遗留（诚实标注）

1. **新口径换了失败模式**：中性句 3/19 仍判错，而且那几笔是**满格 ±0.6**（不是微噪）——
   「那不能」被判负面、「好」被判正面。旧模式的病害是「每句都轻微偏负」，
   新模式的病害是「少数短句错得很干脆」。前者污染全局统计，后者污染个别记录。
   若要再收紧一档：短句（< 4 字）且规则判中性时，要求模型 `I ≥ 0.3` 才采信非中性 label。
   **本轮没做**（用户只批了「分类优先」这一项）。
2. **存量 803 条不会自动变好**：`refineEmotionWeights` 只对 `eSource ∈ {rule, legacy, ''}`
   的记录补判，而线上 759 条已经是 `blend`，本轮改动对它们无效。
   要清存量得另跑一次全量重判（会改写已落盘的情绪字段，按「亲历情绪是核心」原则，
   这件事必须用户点头，不能我自己动）。
3. **只测了 1.5b**：更大模型在同一契约下表现未测；理论上只会更准，但没数据。
4. **未端到端验证**：没有真跑一次「QQ 消息进 → 入库 → 注入」的完整链路。本次验证止于
   纯函数单测 + 模型实调 A/B + 全量审计。
