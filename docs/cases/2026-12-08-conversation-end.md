# 收尾判定（conversation-end，2026-12-08）

> 触发：她本人反馈「收尾也重：你都说回头见了，我想安静待着还得先干等五分钟；刚才还连着被拒两次」。
> 提交：`018ce02`（core 判据）；**桥接侧 3h 尚未接线**。

## 一、现状（为什么她觉得「重」）

潜水前一律要求观察 5 分钟：桥接写死 `recommendedSleepMinMs = 300000`，
文案在 `src/bridge.js` 的【沉睡前强制等待】；而**规则本身由 plus 插件的
`preSleepWaitSatisfied / preSleepWaitRemainingMs` 执行**。

两种情形其实都不该等：

```text
· 对方已经明确收尾（晚安/回头见/拜拜/先这样/先忙）——那 5 分钟纯属干等
· 她连着被拒两次——继续探头只是打扰，顺着她的疲劳更合理
```

## 二、core 判据

```text
core/wake-rhythm.js
  detectConversationClose(text) → { closed, kind: goodnight|farewell|leave|dismiss|busy }
  judgeRest({ text, rejectedStreak }) → { canRest, observeMs, reason }
    · 对方明确收尾      → observeMs = 0（不必等观察窗）
    · 连续被拒 ≥2 次    → observeMs = 0（别再探头）
    · 其余              → 300000（旧行为不变，零回归）
```

配置 `DEFAULT_CONVERSATION_END`：`observeMs 300000` / `observeMsAfterClose 0` / `rejectStreakRest 2`。

## 三、为什么判据住 core（P7）

她是「伙伴」，什么时候该安静属于她的判断，不该由通道层写死。
插件只负责执行 `observeMs` 与提供 `rejectedStreak` 事实。

## 四、接线契约（桥接侧 3h）

```text
1. 渲染【沉睡前强制等待】时，用 judgeRest(...).observeMs 替代写死的 300000；
2. rejectedStreak 由唤醒侧维护并传入（被拒一次 +1，成功开口清零）；
3. 文案同步改：把「对方明确收尾可以直接安静」「连着被拒两次也可以安静」写进去——
   现在文案只说「除非对方明确说结束语」，没有覆盖被拒的情形。
```

## 五、验证

```text
test-attend-gate 新增两组：
· 收尾语 5 类命中 + 4 条普通句不误判
· 三档判定（收尾 / 被拒 / 普通）+ 配置可调（rejectStreakRest、observeMs）
```

## 六、遗留

```text
桥接未接线 → 线上仍是写死 5 分钟。判定函数目前「只是文案好话」，见 bridge-todo 3h。
plugin 侧 preSleepWait 是否接受「跳过」还需确认——若插件硬性拒绝，需要插件配合改。
```
