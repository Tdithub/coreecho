# 情绪五件：谁算谁的（2026-12-12）

> 只画表，不改行为。五个模块一个字没动，注入也没动。

## 现象

`docs/cases/2026-12-09-framework-dedup-audit.md` 第二节③写过：
affect / mood-valence / predict-affect / liking / 滋味都在讲情绪，
对象分别是句子、心境、预测、人、记忆块，但边界只留在那份审计里。
架构文档的待办还写着「边界没画，建议单独一张表」。
验收看板 #18 因此一直是「谈过，没落」。

## 根因

不是五件算重了。是没人把「对象 / 落点 / 她看不看得到」写进会跟着代码走的那份文档，
下次还会有人加第六种。

## 修法

表落在 `docs/CORE-CENTRIC-ARCHITECTURE.md`，替换待办里那两行。
五列：对象、算什么、落在哪、她看不看得到、不算这件的近邻。

核对时对过的现况（2026-12-12，HEAD `c0ee5a7`）：

- affect：`judgeTurnTone` 只看眼前这句，`affectPromptLine` 出 `【这一句的情绪】`，平常不出行。
- mood-valence：`valenceFromMood` 投影 `V_cur`，落在记忆卡 `card.moodValence`。
  `【此刻的心气】` 是 `mood.json` 的拟人档，不是这件的第二块。
- predict-affect：每轮现算，不落盘；结论进 `【心里的倾向】`，不单独成行。
- liking：按对象现算；`【心里的账】` 2026-12-08 已退役，net 只在和决策打架时进矛盾注解。
- 滋味：整理稿走 `summarizeReviewAffect`（没挂 `memberIds` 就不算，
  `stampReviewAffect` 写入时落一次）；单条原文走 `recordAffect`，不落盘。
  两处共用 `flavorOf`。她看得到两处，都是整份标签：
  整理稿 `（我写的·暖·甜）`，记忆钩子 `（温·平·QQ私聊）`。
  `showAffect` 只管旧的纯标题锚点，合并版这两处不看它。

## 验证

无测试。这次没改 `core/`、`src/`、`plugins/`。
验收方式是读那张表：五件各一行，近邻两行被明确排除。

## 影响面

- 只动了 `docs/CORE-CENTRIC-ARCHITECTURE.md` 和本 case。
- 不需要重启桥接，也不需要重启宿主。
- #16 / #17 / #19 没做。
