# 「伙伴边界」+「主人→伙伴」改造（待做，暂缓）

> 日期 2026-12-07 · 状态：**待做**（与「伙伴边界」合并后再开工）
> 触发：用户指出 coreecho 还有多处「主人」，要求换「伙伴」；后决定等「伙伴边界」一起做
> 结论：不是纯文字替换，是「关系称谓 / 账号归属 / 关系档位」三块要一起定

## 背景

```text
CoreEcho 身份 = 伙伴（平等），不是 SurfCore 那种「管家/主仆」模型。
「主人」这个字在代码里既是「她称呼你的关系词」，又是「账号所有者」的技术词，
两个意思同一个字，混在 persona-identity / relations / admin-identity 里。
要换「伙伴」，得先定边界。
```

## 排查到的范围（100+ 处，分两类）

### ① 关系称谓（她怎么称呼你）—— 该换「伙伴」
```text
src/persona-identity.js    「你的主人是${master}」（身份底座，三平台共用）
src/admin-identity.js      温柔模式「你的主人是…只有这个人算主人」
src/relations.js           关系档位「主人」/「自己人」（ownerUin → '主人'）
src/purpose-engine.js      想做里的「陪主人」「想主人」等（92 处）
src/self-identity.js       「不要说出主人…」「主人用主人称呼就够了」
src/question-answers.js    （问答/倾听里的主人称谓）
core/memory-card.js        （59 处，含示例记忆「主人爱吃辣」等）
core/metacognition.js      元认知里的主人
plugins/coreecho/README.md （18 处）+ client-src 里的 UI 标签
```

### ② 账号归属（谁拥有账号/权限）—— 未必换，边界先定
```text
英文标识：owner / isOwner / ownerQQ / ownerUin / favorOwner（不重命名）
中文口径：src/bridge.js「主人私聊」「仅主人可触发语音」（50 处，权限概念）
src/allowlist.js「私聊白名单缺少主人」/ src/owner-audit.js「主人特权操作」
src/admin-identity.js 的管理员/主人提示块
```

## 三个卡点（要「伙伴边界」先拍板）

```text
① 关系称谓：「伙伴」替换「她称呼你的词」—— persona-identity / admin-identity / purpose-engine
② 账号归属：账号所有者/权限那套「主人」继续留？还是连权限一起改口径？
③ 关系档位：relations.js 的「主人」「自己人」要不要也改成「伙伴」「老搭档」这类平等词？
```

## 待办

```text
1. 先定「伙伴边界」：关系称谓 / 账号归属 / 关系档位三块各自怎么处理
2. 再一次性改「主人→伙伴」的文字 + 相关测试断言（100+ 处，含 test 里的「主人」断言）
3. 关联：本次认知闭环/目的机制改造已推，本项只动文字/称谓，不动决策逻辑
```
