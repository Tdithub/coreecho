# 框架去重审计（2026-12-09）

> 用户要求：「看看还有没有重复定位的东西，优化一下整体框架。」
> 方法：把 **core 机制清单** 与 **注入块** 两张表对照，找「同一个概念被两处各讲一遍」。

## 一、已经理顺的（近三轮）

```text
① 认知卡 self.md       已撤除（与日记+认知模型重复，m04821 用户裁定）
② 三次「自我」          身份宣言归人格卡，self-model 只出算得出的数据（renderSelfAside 成附注）
③ 日记 / 整理稿 / digest 日记=当天精确档案；整理稿=跨天提炼；digest 应降级（2026-12-09 定位文档）
④ 三行打脸              融合成一行（decision 为主 + 矛盾注解）
```

## 二、仍然重复的三处

### ① 关系档位在**同一份注入里说了两遍**（最该修）

```text
人物卡   【眼前这个人】Daleth｜眼熟 · 聊过 12 次   ← src/person-card.js:188（bridge → memory 档）
认知块   关系：Daleth：眼熟 · 5 份                ← src/bridge/cognition-line.js:86（PC 新接的 relation-slot）

两处都在报「这个人是眼熟」，措辞不同、份数还不一致（12 次 vs 5 份），读起来像两个人在介绍同一个人。
```

**建议合并口径**：一个讲身份，一个讲判断，别都报档位。

```text
人物卡  只留「这个人是谁」：名字 / 称呼 / 最牢的两三件事 / 最近一条关系事件
认知块  只留「我怎么看这个人」：关系档位 + 好感冷暖 + 矛盾注解（熟人但别扭）
        份数由认知块报（或都不报，只报档位）—— 两处都报就会打架
```

**2026-12-10 已修（本地）**：按上面的建议合并，档位只在认知块报一次。

```text
认知块  cognitionPromptBlock(…, { relation })  ← 关系槽真的传进去了
        （原来 fire 分支没传 relation，槽算出来了却到不了提示词 —— 见「教训」）
人物卡  buildPersonCard({ relationInjected: true }) → 只留【眼前这个人】+ 名字 + 事
桥接    const relationInCognition = /(?:^|。|\n)关系：/.test(cognitionLine)
        personCardBlockV2(key, st, { relationInjected: relationInCognition })
        —— 认知块在场才省档位；认知块缺席（默认 shadow）保留档位兜底，保证「一定有人说一次」
```

回归：`test-person-card.mjs` 22/22、`test-cognition-line.mjs` 32/32（含端到端「关系行真的出现在返回块里」）、
`test-person-card-wiring.mjs`（钉住桥接两行形状）、`npm run test:audit` 203/203。

**教训（本轮重复踩到的同一件事）**：断言停在上游出口只证明「算出来了」，不证明「到了注入里」。
关系槽第一版塞进第一参、人在第二参读，单元测试全绿，只有端到端断言抓得住。

### ② 「近况概括」有三套

```text
leaves.json   【最近常干的】系统按使用次数算，≤50 字     ← 系统算
digest        【昨天】/【这周】生成摘要                   ← 生成
日记          她写的当天记录                             ← 她写

按 2026-12-09 日记定位：日记是权威的「每天总结」。
→ digest 降级（【这周】退役或只进检索）
→ leaves 保留（它很小且是行为频次，不抢叙事），但要在文档里写明「这不是她的记忆」
```

### ③ 情绪三件的边界模糊（不是重复，是分工没写清）

```text
affect.js         判断「这句话带什么情绪」（标签/强度）
mood-valence.js   把情绪投影成有符号 V_cur（心境滤镜）
predict-affect.js 预测「这次想起会带来什么效价」（Vp/Vn）+ 决策
liking.js         对**某个对象**的双效价（net）
review 滋味        某块**记忆**的情绪底色

五种都在讲「情绪」，但对象不同：句子 / 心境 / 预测 / 人 / 记忆块。
→ 不需要删，需要在文档里钉一张「谁算谁的」表，否则下次还会有人加第六种。
```

## 三、不重复的（核对过，别动）

```text
recall-purpose / sampling / rerank / eval   是检索流水线的四个阶段，职责不同
spontaneity / wake-rhythm / purpose-engine  分别管「检索跳跃」「该不该开口」「想做什么」——层次不同
self-model.state.mood                       消费 mood-valence 的输出，不自己算（已核）
schema vs associative-network               图式（聚类结论）vs 联想（相似度），不同层
```

## 四、注入块登记表（防再长出重复）

| 块 | 产出方 | 归属档 | 讲什么 | 可与谁合并 |
| --- | --- | --- | --- | --- |
| 身份底座 | bridge | identity | 我是谁、主人是谁 | 无 |
| 人格核心 | persona.md | persona | 她是谁、怎么说话 | 无 |
| 场景人格 | persona.scenes | scene | 在这里怎么相处 | 无 |
| 技能 | skills/ | skills | 这件事怎么做 | 无 |
| 眼前这个人 | person-card | memory | **身份**（名字/称呼/事件） | ⚠ 与认知块的关系栏重叠 |
| 认知块 | cognize | cognition | 判断（倾向/关系/浮上来的旧事） | ⚠ 同上 |
| 心里的倾向 | composeInnerStance | cognition | 对眼前这个人的取向 | 已与认知结论融合 |
| 我整理过的 | review anchors | review | 她的整理标题 | 无（只标题） |
| 昨天/这周 | digest | misc | 生成摘要 | 与日记重叠 → 降级 |
| 最近常干的 | leaves | misc | 行为频次 | 与日记概念接近，但很轻 |
| 记忆卡 | memory-card | memory | 原文记忆 | 无 |
| 房间目录 | room listing | misc | 有什么文件 | 无（正文不注入） |

## 五、建议动作（按性价比）

```text
1（必做）关系档位只在一处报：人物卡去掉档位/份数，只留身份；认知块保留关系判断
2（小事）digest 的【这周】退役或只进检索；文档写明 leaves 不是她的记忆
3（防复发）把上面这张登记表放进架构文档，新加块必须先登记「讲什么、与谁重叠」
4（可选）情绪五件画一张「谁算谁的」关系图，落进 docs
```

## 六、验证

```text
· 改完后注入里同一个人的档位只出现一次
· 【这周】不再出现在常驻注入（或只剩检索可达）
· 新块登记表进架构文档后，test-core-boundary 或文档检查能提示「未登记的块」
```
