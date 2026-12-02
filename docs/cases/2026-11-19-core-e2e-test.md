# 2026-11-19 CORE 端到端测试：真数据上跑整条链路（发现两个问题）

## 现象
P1–P6 + venue-gate + core-terminal + liking（含 §16 v6 反哺五通路）全部只跑过单元测试与零散 dry-run，
**从没在真实记忆卡上端到端跑过一遍**。用户要求「先测试」再决定部署与开关。

## 环境
- 沙盒工作树 `C:\Users\Muxi\coreecho-emotion-memory`（feat/emotion-memory，HEAD `5934f59`）。
- 真实记忆卡（**只读**）：`C:\Users\Muxi\.dsh\coreecho\characters\char-mw5te5m9\memory\memory-card.json`，803 条。
- 新增 `scripts/dryrun-core-e2e.mjs`：读真卡 → 全开关跑 `queryCore` → 断言 10 条不变式 + 两项诊断。
  只读，不写卡、不写 inbox、不改字段（用例 A 自己逐字节校验）。

## 完整逻辑（测了什么）
| 用例 | 断的是什么 |
|---|---|
| A | 只读性：终端跑完 `JSON.stringify(card)` 逐字节不变 |
| B | 场地单调：私密 ≥ 半公开 ≥ 公开 |
| C / C2 | 公开、半公开场地**不许**出现 private/sensitive/群聊/B站/桌宠来源记录（独立校验，不信 venue-gate 自己的判断） |
| D | 好感闸门：陌生人（tier 0）在私密场地拿不到 private/sensitive 记录 |
| E / E2 | 预测数值全在 [0,1] 无 NaN；决策只能是 趋近/回避/观望 |
| F | 好感 net 全在 [−1,1] |
| F2 | 好感反哺在真数据上**不是空转**（开/关预测确实不同） |
| G | 终端的图式是「先过滤再聚类」（公开场地下成员全为公开来源） |

## 验证：全部通过
```
✅ A 只读：终端跑完记忆卡逐字节不变
✅ B 场地单调：私密 803 / 半公开 0 / 公开 0
✅ C 公开场地无私密来源记录 — 泄漏 0 条
✅ C2 半公开场地无私密来源记录 — 泄漏 0 条
✅ D 陌生 11 条 / 自己人 803 条
✅ E 预测数值都在 [0,1]（无 NaN）
✅ E2 决策只有 趋近/回避/观望
✅ F 好感 net 都在 [−1,1]
✅ F2 好感反哺改变预测：关 Vp=0.1885 → 开 Vp=0.1694（likingNet=−0.3189）
✅ G 终端的图式 = 过滤后聚类
===== 端到端：10/10 通过 =====
```
`npm run test:audit` 同一时点 **164/172**，8 个失败与改动前基线**完全一致**：
`test-token-economy` / `test-memory-card` / `test-memory-sharing` / `test-stickers` /
`test-voice-route` / `test-core-rev-sync` / `test-release-manifest` / `test-session-rollover`（全部 pre-existing）。

## 发现一（严重）：真数据上 owner 好感是负的 −0.68，liking 现在绝不能开
```
好感诊断（私密场地 · 全部可见记录）：
   聚出 1 个对象（target）：owner(net=-0.677, 761条)
   L⁺=0.0117  L⁻=0.0611  net=-0.6775  count=761
   正>负 22 条 / 负>正 736 条 / 相等 3 条；平均 V⁺=0.010  V⁻=0.060
   label 分布：中性=726 正面=23 约定=9 负面=3
   eSource 分布：blend=759 rule=2
   中性 726 条里 723 条净效价为负，平均净效价=-0.0588
   全体中 |净效价|<0.2 的「弱信号」有 708/761 条
   → net 的分母只有 L⁺+L⁻=0.0728，把 ~0.05 量级的弱信号放大成了 -0.677 的极端读数
```
**根因两层，都是链式的**：
1. **本地 1.5b 模型对中性日常话系统性给出 ~−0.06 的微小负效价**（label 仍判「中性」）。
   759/761 条走的是 `blend`（模型 + 规则混合），只有 2 条纯规则——规则本身是干净的
   （`ruleEmotion` 无命中 → `Vpos=Vneg=0`），说明这 0.06 是模型带来的。
2. **net 的归一化把弱信号放大**：`net=(L⁺−NEG_BIAS·L⁻)/(L⁺+L⁻+ε)`，分母只有 0.0728，
   于是 −0.06 量级的噪声变成 −0.68 的「强负好感」。

**后果（如果现在开 liking）**：owner 的记忆在检索层被 `e^{0.3×(−0.68)}≈0.81×` 压制、
决策被推向「回避」、光环让主人的好事被记轻——**方向完全反了**。所以 `liking.enabled` 必须保持 `false`。

**修法建议（两条都要，待拍板）**：
- **(a) 源头一致性**：`label === '中性'`（无正负情绪方向）时把 `(Vpos,Vneg)` 归零。
  「中性」就是没有方向，不该参与好感/抑制聚合。位置：`src/memory-card.js` 的情绪写入侧
  （`ruleEmotion` 出口 + 模型混合后的 `mix()`，约 3900 行）。
- **(b) 分母防御**：`aggregateValence` 只聚合 `|效价|` 达阈值的记录（如 0.15），或给分母加先验
  pseudo-count，避免「弱信号 ÷ 小分母」放大成极端 net。位置：`src/liking.js`。

**顺带发现**：真数据上只聚出 **1 个对象**（owner，761 条）——803 条里 790 条 `kind=owner`，
B站/群聊记录又全被场地过滤掉，所以 liking 现在退化成「对主人的整体情绪」，
失去「对象化」的意义。要让它真正对象化，得先让非主人来源的记录进得来（target NLP / 场地放开）。

## 发现二（潜在）：图式层注入链路缺场地过滤
- 终端那条链路是对的：`venueFilter` → `buildSchemas(visible)`（用例 G 通过）。
- memory-card 注入链路（`src/memory-card.js:3546-3548` 直接用 `card.schemas`）**没有过滤**，
  而 `src/schema.js:125` 的 `refreshSchemas` 吃的是**全量 `card.records`**。
- 也就是说：schema 一开，B站/群聊里反复出现的事会以「稳定认知」进 QQ 的注入块。
- **当前不可触发**：真数据在全量聚类下产出 **0 个簇**（`schemaSim=0.8` + `schemaNMin=3` 太严），
  所以现在开 schema 等于空转；一旦调松阈值，这个缺口就会真的漏。属于**埋着的雷**。

## 遗留
1. 发现一的两条修法 (a)(b) 未做，等拍板；`liking.enabled` 在此之前保持关。
2. 发现二的过滤（`renderSchemaBlock` 前先按场地过滤，或存分场地图式）未做；也等拍板。
3. 端到端只覆盖到纯函数层（`queryCore` / `renderMemoryCard`），**真实注入链路（bridge 读 md → 提示词）仍未端到端验证**。
4. B站/半公开/公开场地下没有任何可见记录（803 条全是私密来源），所以这三条路径在真数据上等于没测到。

## 后续（2026-11-19 已修，见另一条 case）

上面两条遗留（发现一的 (a)(b)、发现二的场地过滤）已按用户拍板「(a) 中性归零、(b) 分母防御、schema 过滤」
修完，记录见 [`2026-11-19-liking-schema-privacy-fix.md`](2026-11-19-liking-schema-privacy-fix.md)。
修后真数据：owner `net` −0.6775（761 条）→ **+0.5888（25 条投票）**；图式注入按 `visibleFor` 过滤。
本文件的「修法建议（待拍板）」保留原文，作为当时的判断依据。
## 工具坑（本次踩到，记一笔）
`docs/PITFALLS.md` 是**混合行尾**文件（3195 行 CRLF + 807 行 LF）。用「整文件重写」的方式编辑它
（write / edit 工具、或任何把全文读进来再写回去的脚本）会把那 807 行统一成 LF，
于是 `git diff` 里冒出 **805 行幻影改动**（内容其实没变）。正确做法：**只追加字节**
（`fs.appendFileSync`），改完用 `git diff HEAD~1 --numstat` 与 `git diff --ignore-cr-at-eol --numstat`
对比——两者数字一致才说明没有行尾污染。
