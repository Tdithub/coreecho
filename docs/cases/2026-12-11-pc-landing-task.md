# PC 端落地任务单（2026-12-11）

> core 侧这一批已经全部推完（rev `20261212-v9`），判据、出口、观测都在 core。
> 这份单子只列**你们那边要接的线**，每条都带位置、一行示例、验收方式。
> 顺序按「先能看见数据 → 再让行为生效」排。

## 任务 0：配置点火（5 分钟，先做）

```json
// config.json（与现有 memoryCard 段合并，别覆盖）
{
  "memoryCard": { "stage": { "enabled": true } },
  "promptBudget": { "enabled": true, "totalChars": 14000 }
}
```

验收：重启后 `plugin.log` 出现 `[stage] ...` 且**不是** disabled；出现 `[prompt] ...`。
回滚：两项改回 false 重启，不动代码不动数据。

## 任务 1：四个 digest 各接一行（1 小时）

都是纯函数，返回 `{ line, violations, over }`，只负责「什么时候打」。

```js
import { promptBudgetDigest, shouldLogPromptBudget } from './prompt-budget.js';
const d = promptBudgetDigest(budgetResult, { enabled: /* promptBudget.enabled */ });
if (shouldLogPromptBudget(turnNo, d.over, { changed, first }).log) log(d.line);
```

| digest | 位置 | 输出样例 |
| --- | --- | --- |
| `promptBudgetDigest` | 预算裁完之后 | `[prompt] total=15483/20000 persona=32.0% live=200 review=0 memory=3931` |
| `stageDigest` | 记忆维护结算之后 | `[stage] promoted=0 demoted=0 proposed=0 records=1370 staging=1290 long=80 quantum=0 archive=0 ready=3 head=1.59/1.6 headAge=0.7d` |
| `restDigest` | 她真的安静下来那一刻 | `[rest] closed→rest=0ms observeMs=300000 rejected=0 verdict=immediate` |
| `anchorDensityDigest` | 生成锚点行之后 | `[anchors] lines=31 content=16 chars=1035 pages=2 records=14 omitted=826` |

**（2026-12-12 更正）**上表样例已按真机日志实测对齐：原样例缺
`staging/long/quantum/archive/ready/head/headAge`、`content`、`rejected` 等字段——
照旧样例抄格式回传会缺字段。**回传一律整行原样贴回，字段以日志实际输出为准**
（日志侧加字段不需要同步改这边，别按样例数）。

**采样规则统一**（`shouldLogPromptBudget` 已支持五种触发，2026-12-12 增第五种）：
超阈值立刻打 / 有变化立刻打 / 启动首轮基线 / **跨天首轮基线** / 其余每 20 轮。

**任务 1.5（2026-12-12 追加，5 分钟）：把日界基线接上**——采样规则保证不了「每天有一个点」，
12-11 全天只有 23:05 那一条，回看时预算那栏基本空着。core 侧已加好，桥接只传两个参数：

```js
// 模块级（和 promptTurnNo 放一起）
let promptDayKey = '';                  // 上次打点那天（'YYYY-MM-DD'，首轮空串）
const localDayKey = () => { const d = new Date(); 
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };

// 调用处
const day = localDayKey();
const decision = shouldLogPromptBudget(Number(turnNo) || 0, digest.over, { dayKey: day, lastDayKey: promptDayKey });
if (decision.log) promptDayKey = day;   // 打完之后才更新
```

不传 `dayKey` 时行为与旧版完全一致（老调用零影响）；判断优先级
超阈值 > 首轮 > 跨天 > 有变化 > 采样。测试：`test-prompt-budget` 新增一例守着。

## 任务 2：会话整理提示（30 分钟）

```js
import { sessionCloseReviewCue } from './review-anchor.js';
// qq_close_conversation / 自然收尾成功后：
const cue = sessionCloseReviewCue({
  closedAt: st.closure?.at, lastReviewAt: /* 该会话最近一次 review_write 时间 */,
  lastCueAt: st.reviewCueAt, cuesToday: st.reviewCuesToday,
});
if (cue.cue) { /* 把 cue.line 拼进下一轮提示；st.reviewCueAt = now; st.reviewCuesToday++ */ }
```

**要点**：
- 挂在**会话结束**（`st.closure.at`），不是 `preSleepMoment`（潜水前）
- `lastCueAt` / `cuesToday` 必须落盘，否则会话重启会重复催
- 提示语已经是「写感受、不列条目」版，别再自己加条目

## 任务 3：日记跨天提示（30 分钟）

```js
import { dayRolloverDiaryCue } from './self-memory.js';
const cue = dayRolloverDiaryCue({
  now, entries: diaryEntries, pages: reviewPages,   // pages 用来摆「她自己写过的小标题」
  lastCueAt: st.diaryCueAt,
});
if (cue.cue) { /* 拼 cue.line；st.diaryCueAt = now */ }
```

**要点**：
- `pages` 传进去，提示会自动带最多 3 条她写过的小标题当回忆线索
- 同一天只提一次（判据里已处理），`lastCueAt` 必须落盘
- 她可以空着——提示里已写「不想写就放着」，不要改成催办

## 任务 4：记忆钩子并行跑（1 小时，可先 shadow）

```js
import { composeAnchorLines, anchorDensityDigest } from './review-anchor.js';
const { lines, chars, used, omitted } = composeAnchorLines({
  pages: reviewPages, records: card.records, maxChars: 1200, now,
});
// 拼进 review 档；同时
log(anchorDensityDigest({ lines, chars, used, omitted }).line);
```

**要点**：
- **并行跑，不要替换旧锚点**：`selectReviewAnchors` 仍在 notes 全局段，
  新的走 review 预算档，跑几天对比 `lines` 分布再收编
- 注入里会同时有「我写的」和「原文」两种来源，这是故意的——让她分得清
- 别把 `maxChars` 调大：密度靠条数，不靠字数

## 任务 5：回传数据（跑一天后）

```text
把这几行原样贴回来即可（不需要整理，字段以日志实际输出为准）：

[prompt] total=…/… persona=…% live=… review=… memory=…
[stage] promoted=… demoted=… proposed=… records=… staging=… long=… quantum=… archive=… ready=… head=… headAge=…
[rest] closed→rest=…ms observeMs=… rejected=… verdict=…
[anchors] lines=… content=… chars=… pages=… records=… omitted=…

另外两条问题请直接回答：
1 她这两天的整理稿/日记篇数：整理稿 __ 篇，日记 __ 天
2 看到钩子行时，你觉得「一墙标题」了吗？还是刚好
```

## 判定与下一步

```text
[stage] 出现且非 disabled          → 分层真跑起来了
[prompt] total ≤ totalChars（真机 20000）→ 预算生效；盯余量别只盯「超没超」
[rest] verdict=immediate          → 收尾不必干等
[anchors] content（pages+records）≤ 16 → 密度合适（上限 12-11 已校准 40→16，与 maxHooks 同口径；<3 太少）
[stage] proposed 一天几十条        → 阈值偏松，先调再进 B 阶段
```

全部达标才进 B 阶段（她四条诉求的收尾：关系带具体事、整理稿改写等）。

## 不需要你们做的（core 已就绪）

```text
· memorize 钩子的生成、截取、滋味、场景标签、排序、预算截断
· 三个提示判据的去重条件（已整理 / 太频繁 / 日上限 / 同日只提一次）
· 所有阈值与口径
```

## 补充（2026-12-11 晚）：T9 阈值之争 → 等一周的数字

```text
PC 真机：staging 稳态压在 1.55~1.59，门槛 1.6 永远差 0.011。
两种选择（降门槛 1.5 / 加回放）都有代价：
  降门槛 → 立刻放 ~124 条，其中可能混着低信息闸拦剩的存量垃圾
  加回放 → stagingCeilMult 已=2，有顶穿 W0=2.0 风险
而低信息闸 + 分层刚开都会动这个分布——现在调 = 拿旧分布校准新系统。

拍板：加 countReadyToRise(card)（纯读不写），
  [stage] 行新增 ready=N（真够格晋升的条数，趋势指标不报警）
  一周后看走势：稳定 0~2 → 降门槛；缓慢上升 → 自愈（不动）；忽大忽小 → 继续等。

⚠️ 实现里踩的坑（记下来）：
  第一版把 effectiveAgeDays(rec, now) 的 now 当 ageDays 传——
  毫秒时间戳当天数，年龄恒为天文数字，「太新」永远判不出来。
  正确口径与 resolveStage 完全一致：effectiveAgeDays(rec, silenceAgeDays(rec, now), cfg)。
  测试里专门钉了「太新不算 ready」这条回归。
```

PC 接线：结算后 `readyToRise: countReadyToRise(card, { now }).ready` 塞进 stageDigest 的 stamp 即可。
