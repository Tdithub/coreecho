# 注入体积审计与预算方案（2026-12-08）

> 证据来源：用户提供的真机注入全文（`注入会话.txt`，66,795 字节 / 579 行）+
> 全仓代码 grep 定归属。她本人反馈的三条问题全部有据可查。

## 一、实测分块（谁占了多少）

| 块 | 字节 | 占比 | 归属 |
| --- | --- | --- | --- |
| 【人格核心】 | 38,109 | 57% | core（persona 加载）+ 角色数据 |
| 【记忆卡】 | 9,376 | 14% | core（memory-card 渲染） |
| 【对话收尾判断】 | 3,090 | 4% | bridge + `src/conversation-closure.js` |
| 【我眼中的自己】 | 2,004 | 3% | bridge（读角色包 self.md） |
| 【表情包策略】+【可用表情包】 | 1,302+ | 2% | **plus 插件**（sticker-lib） |
| 【场景人格｜QQ 私聊】 | 1,654 | 2% | core（persona 分层） |
| 【你的身份】 | 1,163 | 2% | bridge |
| 【来源判断】 | 983 | 1% | bridge |
| 【沉睡前强制等待】 | 815 | 1% | bridge 文案 + **plus 插件规则** |
| 【这周】/【昨天】 | 664 | 1% | bridge（digest） |
| 【刚才这一会儿】 | **610** | **0.9%** | bridge |
| 其余零散（房间/此刻/参与度/印象/日签…） | ~4,800 | 7% | bridge |

**核心事实：人格卡是「刚聊到哪儿」的 62 倍。** 她说「十倍不止」是保守说法。

## 二、她报的四个问题 → 归因

```text
① 人格卡整篇重贴（57%）        → 人格与工具教程混装；已有拆卡稿（persona-lite）
② 记忆卡按日期堆、抓错重点      → 已修：depthCompare 改 stage→W→clarity（core）
③ 三行打脸（倾向/心里账/结论）   → 已修：composeInnerStance 融合行（core）+
                                 PC 侧 e423fb3 认知块吃融合行
④ 「昨天」同一句循环重复        → **已加 core 侧修复（text-repair）**；写入方仍待查
                                 实测原文：「土豆昨天跟他说了昨天跟他说了昨天跟他说了…」
```

### ④ 的处置（2026-12-08）

```text
定位结论：坏数据在 <character>/memory/digests/*-daily.json 的 line 字段里，
   而写入方（该 json 的生成器）**不在本仓库**——全仓 grep 无写入点，
   src/bridge.js 的 latestDailyLine 只是纯透传（读第一个有新行的文件）。
   所以根因要么在外部脚本、要么是模型自己写日签时自重复。

core 侧已加防线（不猜原意，只修形状）：
   core/support/text-repair.js
   · collapseInnerRepeat 压段内三连重复
   · compactRepetition 跨段近似重复只留一份（包含/高重合/短句覆盖率）
   · tidyPunctuation 折叠重复标点（「。。」→「。」）
   · repairPromptText 一站式：压缩 → 折标点 → 按预算断在句读处
   真机那行实测：75 字 → 22 字，dropped=1

PC 端接线：拼提示词前对 digest 行调一次 repairPromptText(text, { maxChars: 110 })；
   建议同时把 dropped>0 落日志——dropped 非零说明上游还在产坏文本。
```

## 三、core 侧已备好的机制（P7：判据住 core）

```text
core/prompt-budget.js     全局预算：每块 weight/min/max，先保底再注水，超了封顶
core/skill-panel.js       技能按场景+能力选，可开可关，用进退废
core/persona-priority.js  撞车让路顺序（安全>对>办到>底色>群友腔）
core/memory-card.js       注入排序按分层（stage→W→clarity→时间）
core/core-terminal.js     心里的倾向融合行（三行打脸根除）
```

## 四、预算方案对真机数据的实测效果

```text
块           真机     预算后    占比变化
identity      1163      600     1.8% →  5.2%  ←封顶
persona      38109     3000    60.5% → 26.1%  ←封顶（关键）
scene         1654     1000     2.6% →  8.7%  ←封顶
memory        9376     3000    14.9% → 26.1%  ←封顶
recent         610      610     1.0% →  5.3%  （不再被挤没）
tools         5207     1500     8.3% → 13.0%  ←封顶
cognition     2044     1000     3.2% →  8.7%  ←封顶
misc          4814      800     7.6% →  7.0%  ←封顶
总计         62977    11510                         （上限 12000）
```

**结论：62,977 → 11,510 字符（−82%），人格占比 60.5% → 26.1%。**

## 五、PC 端要接的

```text
1. 注入组装改成「先收集各块 → 调 applyPromptBudget → 用分到的字符数裁」，
   不要再让每块自己决定大小（这是 57% 的根因）
2. 块 id 对齐 core/prompt-budget.js 的默认块表（identity/persona/scene/skills/
   memory/cognition/recent/tools/misc）；未知块自动归 misc
3. 人格卡换成 persona-lite 拆卡稿（core 侧已备好 skills/ 与 skill-panel）
4. 修 ④「昨天）」循环：latestDailyLine 的 split('|') 在无分隔符时把整句当数组元素重复 join
5. recent 块（刚才这一会儿）必须真的填「最近 N 条原文」——现在只有 610 字节，
   即便预算给了也不够，需要按预算扩容
```

## 六、验收口径

```text
· 总注入 ≤ 12,000 字符（或按模型能力配）
· 人格占比 ≤ 30%
· recent ≥ 500 字符且是最近的真实对话
· 「昨天」不再出现同句重复
· 三行打脸：同一份提示里只有一行倾向，矛盾以注解形式讲清
```
