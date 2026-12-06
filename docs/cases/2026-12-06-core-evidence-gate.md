# 无证据不表态：decide 不再把「零证据」判成趋近

> 2026-12-06 · 分支 feat/core-evidence-gate · 版本 1.3.0（未发布）· 相关设计稿 docs/CORE-CENTRIC-ARCHITECTURE.md §10.3

## 现象

- 用户原话：**「继续 coreecho 核心点火验证，具体看仓库设计稿」** —— 按 §10.3 的 C1–C4 判 core 终端能否从 shadow 翻 enabled:true。
- 跑门禁时表面全绿（C1/C3/C4 过，C2 只有口径问题），但人工抽 20 条判语义匹配时炸出一类系统性错判：
  - 「美美买一串生香蕉」→ 趋近
  - 「什么水泥的口感好啊」→ 趋近
  - 「我这都20出头一斤」→ 趋近
  - 「只是一个运气更好的资本家罢了」→ 趋近（设计稿点名的「负面消息判趋近」）
- 复现：对任意一条**没召回任何记忆**的消息，core 终端的 decision 恒为「趋近」，approach 恒 0.5；
  召回得到旧事但旧事没有情绪标注时，approach 恒 0.7（= 1 − Avo 中性 0.3），decision 同样恒「趋近」。
- 影响面：只影响**注入给她自己看的那一行**（【心里的倾向】）与影子日志的 decision 字段；不改记忆权重、不写用户数据、不花钱。
  但它是点火的前置条件 —— 拿一份「一半样本靠默认值表态」的日志去证明核心判断可用，等于没验证。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 0.2.1-rc.5 |
| CoreEcho 版本 | 1.3.0（dev 分支，从 a2f35d2 起） |
| 安装方式 | git worktree（C:\Users\Muxi\coreecho-evidence-gate，node_modules 走 junction） |
| 其它相关版本 | PREDICT_AFFECT_VERSION 2→3、CORE_TERMINAL_VERSION 5→6、CORE_SHADOW_VERSION 2→3、core rev 20261204-v13→20261206-v14 |
| 影子数据 | C:\Users\Muxi\.dsh\coreecho\core-shadow.jsonl，871 行、全 v2、15.0 天（2026-11-21 → 12-06）、private 573 + semi-public 298 |

## 根因

**代码位置**

- core/predict-affect.js:227-229（无记录）与 :240-242（无相关记忆）：
  两处都 return { Vp: 0, Vn: 0, I: 0, approach: 0.5, evidence: [], count: 0, likingNet: 0 } —— 零证据用 0.5 这个中性数表示。
- core/predict-affect.js:301-311 的 decide()：

```js
let eff = approach;
if (Vn > Vp && eff < 0.5) return 回避;
if (Vp >= Vn) return 趋近;   // ← 0 >= 0 成立，零证据也走这里
return 观望;
```

- core/core-terminal.js:157 调 predictAndDecide(msg, visible, {...cfg.predict, semanticScores}, {likingIndex, halo, kappaLike})；
  :163 把 out.prediction 收窄成 { Vp, Vn, I, approach, likingNet } —— **count 在这一步就丢了**。
- core/core-terminal.js:197-211 的 corePromptBlock：只要 decision && p 就写「你偏「X」—— hint（趋近度 N，情绪强度 M）」。

**问题链条**

1. 「没有证据」在数据层被编码成 Vp=Vn=0、approach=0.5；
2. decide() 的三目把 Vp>=Vn 当「倾向靠近」，而 0>=0 恒真 → 零证据 100% 判「趋近」；
3. 渲染层拿不到 count，无法区分「真没有」与「有但中性」→ 只好照写一个趋近度数字；
4. 影子日志也不落 count → 观测侧只能用 Vp=Vn=0 反推，分不清「没召回」与「召回到了没情绪」，
   于是这种系统性错判在门禁里**完全看不见**（C2 只数决策多样性，C4 只数记忆可见率）。

**按证据分层实测（直接算 core-shadow.jsonl 871 行）**

| 证据档 | 条数 | 占比 | 实际决策 |
| --- | --- | --- | --- |
| 没召回（count=0） | 362 | 41.6% | 趋近 362（100%） |
| 有召回但记忆无情绪标注 | 61 | 7.0% | 趋近 61（100%） |
| 有情绪分量 | 448 | 51.4% | 观望 288 / 趋近 128 / 回避 32 |
| **合计零证据** | **423** | **48.6%** | **趋近 423（100%）** |

不是偶发：11-21 至 12-06 每天「零证据判趋近」占比 23%–63%，平均召回条数从 1.0 涨到 2.6 也没把比例压下去。

**为什么之前没发现**

- 门禁脚本 scripts/summarize-core-shadow.mjs 的 C4 只看「记忆可见 > 0 且有预测 > 0」；设计稿要求的「人工抽 20 条判语义 ≥90%」从来没做。
- 单测只断言「空卡时判趋近」这一条（test-core-terminal.mjs 原用例把「趋近」当期望值写死了）—— 测试把 bug 固化了。
- count 在 core/core-terminal.js:163 已经被丢，渲染层与观测层都没机会发现它是 0。
## 完整逻辑（给用户看的那一遍）

**链路**

```
QQ 消息 → src/bridge.js:10879 buildWakePromptV2
        → src/bridge.js:13124 corePromptLine(key, lastMsgRouteText, st, semanticScores, coreSender)
        → src/bridge/core-line.js:79 queryCore
        → core/core-terminal.js:157 predictAndDecide
            → core/predict-affect.js predictAffect（召回 + 权重 + 光环）→ decide（三目）
        → core/core-terminal.js:197 corePromptBlock 拼成一行，注入 base（src/bridge.js:13147）
        → core/core-terminal.js coreShadowRecord 落 ~/.dsh/coreecho/core-shadow.jsonl
```

coreSemantic 由 src/bridge.js:11518 的 coreSemanticScoreMap 算（readVectorIndex + embedTexts + scoreVectorHits，失败返回 null 退回字面 bigram）。
这一行的唯一读者是**她自己**（system prompt），不影响外部任何人。

**机制**（不是「哪行写错了」）

契约层面缺一个维度：predictAffect 的返回类型只描述「情绪几何」（Vp / Vn / I / approach），**没有描述这份几何有多少证据支撑**。
所有下游只能假设「有值 = 有证据」，于是 0.5 这个中性数被迫承担两个含义：『中性情绪』与『没有数据』。
这是典型的 sentinel value 双重语义 —— 只要上游还用 0.5 表示无数据，任何基于阈值的判断都必须先知道证据量。
所以修法不是调 decide 的比较符号（那会把「Vp=Vn 且都有量」也一起打成观望），而是**把证据量补进契约**：
affectMass（带情绪分量的权重占比）+ 把已有的 count 一路传下去。

**爆炸半径**

- 进程数：1（桥接进程内同步计算，无 await）。
- 读者数：2（corePromptBlock 的注入文本、影子日志字段）。
- 静默系数：改动前是**静默**（判错不报错、只错一行中文）→ 3；改动后仍静默，但可观测（影子新增两字段 + 汇总脚本新增判据）。
- 碰用户数据？不。碰密钥？不。花钱？不。
- 3 × 2 = 6 分，属于「可观测的中风险」→ 所以必须同时补观测，不能只改判断。

**取舍**

- **A（选它）**：契约补 affectMass；decide() 入口短路「无证据 → 观望」；渲染层按证据量分三态措辞；影子落 count / affectMass。
  收益：从类型层面消灭零证据表态；老宿主与裸对象**行为逐字不变**（只在字段是有限数字时才启用规则），可回滚。
  成本：3 个文件 + 4 个测试；风险：decide 多读两个可选字段；回滚：三个版本号退回 + 删短路两行。
- **B（没选）**：只改 decide 的比较符号（Vp > Vn 且 eff > 0.5 才趋近）。更简单，
  但会把「Vp=Vn=0.3、approach 0.6」这类**有量但打平**的样本也判成观望 —— 那是真的「拿不定主意」，不是「没证据」，语义被压平。
- **C（没选）**：调 approach 的中性基线（0.5 → 0.45）。治不了根：任何非默认常量照样被零证据走到，只是换个数。

**生效与重启**

- 桥接启动时 import 核心模块；插件热重载只重评插件自己的文件，**不会**重新请求 core/*.js ——
  所以按既有约定 bump 了全仓 rev 字面量 20261204-v13 → 20261206-v14（111 个文件 343 处，node scripts/test-core-rev-sync.mjs 通过）。
- 真正生效：plugin_manager set_plugin include:coreecho（关再开），或重启桥接（进程重启即重新 import）。只重启桥接不重载插件也能生效。
- 配置不用动：memoryCard.core 仍是 {shadow:true}，本次**没有点火**。
## 修法

**决策层 core/predict-affect.js（v2 → v3）**

- 三处 early return 统一补 affectMass: 0；
- 聚合段累加 affMassSum：if (vp > 0 || vn > 0) affMassSum += lw;（用**调完光环之后**的 vp/vn 判「这条记忆有没有情绪分量」），
  返回 affectMass: round4(affMassSum / total)；
- decide() 开头：count / affectMass 是有限数字且 <= 0 → 直接 return 观望；字段缺失时**不启用**该规则（向后兼容）。

**渲染层 core/core-terminal.js（v5 → v6）**

- out.evidenceCount / out.affectMass 从 prediction 透传（缺失记 0）；
- corePromptBlock 的【心里的倾向】分三态：
  - 没召回 → 「这回没浮上来旧事，你对眼前这个人还谈不上偏向 —— 按眼前实情自己判断。」
  - 有召回但无情绪分量 → 「浮上来的旧事都没带上情绪分量，你还谈不上偏哪边 —— 按眼前实情自己判断。」
  - 有证据 → 原来那句（趋近度 / 情绪强度照写）；
- coreShadowRecord（v2 → v3）新增 evidenceCount / affectMass。

**观测 scripts/summarize-core-shadow.mjs**

- 新增 evidenceStratum(row)：有新字段用新字段，老行退回「有没有召回 + Vp===0&&Vn===0」反推；
- 新增「── 决策证据口径（没证据就不许表态）──」段：每档条数/占比/动作分布 + 老行反推提示 +
  「⚠ 零证据却判趋近 N 条 —— v6 之后应恒为 0」。这一条是新门禁：谁再引进零证据表态，汇总一跑就红。

**为什么不用更简单的方案**：见上「取舍 B / C」—— 缺的是维度，不是比较符号。

**回滚**：git revert 该提交即可（三个版本号 + 两行短路 + 三态文案；无数据迁移、无配置写入）。

## 验证

- npm run test:audit（工作树内）：**286/299 通过，13 条跳过，exit 0**。
- 定向：test-predict-affect 36/36（新增 4 条：没召回→观望、有召回无情绪→观望、affectMass 权重比、向后兼容）；
  test-core-terminal 25/25（新增 3 条：注入文案两态 + 有证据仍写趋近度）；
  test-core-wiring（影子 v3 字段 + 缺字段维持旧渲染）；test-core-rev-sync 通过；test-emotion-reactivation 0 fail。
- 失败路径：无证据时**不再**出现「趋近 / 趋近度」字样（断言 block 不含该词）；字段缺失时退旧渲染（断言仍含「趋近度 0.6」）。
- 真实数据回放（871 行 v2 影子，用新汇总脚本）：分档与决策如上表；「⚠ 零证据却判趋近 423 条」都是修复前的行，符合预期。
  按新 decide() 重算同一份日志：**趋近 551 → 128、观望 288 → 711、回避 32 → 32**，三种取值仍都在（C2 的多样性不受损）。
- 门禁现状：仍 **3/4**（C2「非 neutral 语气 2.5% < 10%」未过）。C2 的口径问题另记：tone 来自 core/affect.js 的 TONE_TABLES 关键词表，
  与 core 点火无关，拿它拦点火等于拿 A 系统指标拦 B 系统 —— **本次不动阈值、不动词表**，口径修正留文档。
- **没验证到的**：真实 QQ 会话下点火后的观感（仍是 shadow）；C4 要求的「人工抽 20 条判语义 ≥90%」需要**修复后的新样本**，
  现有 871 行全是 v2 旧行为。

## 遗留 / 后续

- **重攒影子**：修复生效后需 ≥500 条新行（v3），再抽 20 条判语义匹配 —— 这是 C4 的正经验法。
- **C2 口径**：把「决策多样性」与该指标解耦（tone 归 affect 层），或在设计稿里明确 C2 不作为点火门禁。
- **语义召回两库不对齐**（另案）：向量索引 5843 条 vs 记忆卡 2554 条；semanticScores 的键是向量条目 text 去空白前 60 字
  （core/predict-affect.js 的 semanticKeyOf），卡记录 text 对不上就退字面 bigram → 出现「1 条 hit 但卡里 0 条对得上」的空转。
  这也是当年部分零证据的来源；修完后应重测召回命中率。
- **textDropped 5.9%**（51/871：secret-or-pii 28、private-topic 23）：隐私闸门在干活，设计稿定为报告项；但点火后她看见的记忆会明显变少，阈值值得回头核一眼。
- 需要补的测试：无。
- 需要改的文档：已同步 docs/PITFALLS.md（注释里 */ 提前闭合、零证据默认值两条）。
