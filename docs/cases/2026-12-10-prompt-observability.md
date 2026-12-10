# T1/T7/T9 的观测缺口：补可观测输出（2026-12-10）

> PC 端核对：`plugin.log` 里没有任何 closure / tier 痕迹，`state/` 下没有 prompt 体积记录
> → **T1（注入体积）、T7（收尾时长）、T9（分层抖动）不是没过，是没有数据可看。**

## 一、顺手发现判据本身有问题

原验收判据写的是「人格占比 ≤30%」。真机实测：

```text
人格 2055 / 总量 5641 = 36.4%
```

**这不是回归，是判据失真**：总量从 62.9k 压到 5.6k 之后，人格占比自然上升——
她的自我叙述不该因为「别的块变少了」被要求一起变短。

```text
改法：
· 硬判据改成绝对字数  personaMaxChars = 3000（与 budget 的 persona.max 一致）
· 比例降级为**观测值**（仍打印，看趋势用），personaMaxRatio: null 不做违规判定
```

顺手踩到一个坑：`personaMaxRatio: null` 时 `Number(null) === 0`，`isFinite` 放行，
于是「比例 36.4% > 0%」误报违规。必须显式要求「正数」才判。

## 二、补的可观测输出（`core/prompt-budget.js`）

```text
promptBudgetDigest(result, { alert })
  → { line, violations, over }
  line 例：[prompt] total=5641/14000 persona=36.4% recent=610 review=118 memory=2786 skills=300
  违规才追加：⚠ total 13000>12000, persona 4000>3000, recent 100<500

shouldLogPromptBudget(turnNo, over, { sampleEvery })
  · 超阈值 → 立刻打（reason: over-threshold）
  · 否则每 sampleEvery 轮打一次（默认 20，reason: sample）
  · 其余静默
```

**为什么不是「默认静默、只在超阈值打」**：那样 T1 永远没有基线数据，
只能等出问题才知道超了。采样是「平时留一行、出事立刻喊」。

## 三、PC 侧接线（一行）

```text
const d = promptBudgetDigest(budgetResult);
if (shouldLogPromptBudget(turnNo, d.over).log) log(d.line);
```

这样 T1 从真机日志直接可验；T7/T9 还需要各自的计数行（closure 时长、promoted/demoted），
那是 bridge 侧的观测点，建议同样走「采样 + 超阈值立刻」这套口径。

## 四、验证

```text
test-prompt-budget 新增 2 条：
· 真机数字（2055/5641）不误报；三条硬判据（总字符/人格绝对字数/recent 保底）各自能触发
· 采样：普通轮静默、第 20 轮打一行、超阈值立刻打、间隔可调
```

## 五、working-memory 的适配（同日）

PC 端裁决「不另养 state，方向是 bridge 改调 selectWorkingForInjection」——
所以 core 补了 `fromPendingThoughts(thoughts)`：

```text
pendingThoughts → [{ kind:'unsaid'|'pending', text, at, expiresAt }]
· 默认 kind = unsaid（它天然是「想说没说」）
· expiresAt 原样透传（不重算——两套过期规则迟早漂）
· 空文本丢弃
```

bridge 一行即可接入，不用再设计第二份过期策略。

## 六、合并后的重复：`fromPendingThoughts` vs 桥接内联映射

PC 端 `c7bd3f13` 接线时**自己写了一遍映射**（`src/bridge.js:9927` 附近）：

```js
pendingThoughts.filter(t => t && t.text).map(t => ({
  id: t.id, kind: 'unsaid',
  text: String(t.text) + (t.motivation ? `（${t.motivation}）` : ''),
  at: Number(t.at || t.createdAt) || 0,
  expiresAt: Number(t.expiresAt) || 0,
}))
```

而我在同一天加了 `core/working-memory.js: fromPendingThoughts(thoughts)`，两者做同一件事。

**这是我们的老毛病（PITFALLS「双份口径」一类）**，不是谁的错——两边都在为同一件事做准备。

裁决建议（择一）：

```text
A. 桥接改调 fromPendingThoughts（1 行），motivation 的拼接留在桥接侧（那是展示，不是映射）
B. 保留桥接内联，删掉 core 的 fromPendingThoughts 与其测试
推荐 A：映射里最容易漂的是 expiresAt 语义（要不要重算、TTL 取谁的），
        那属于判据，应该收在 core；motivation 只是文本装饰，留在桥接合理。
```

未定之前，两边都保留也不算错，但要记住：**改 expiresAt 规则时要同时改两处**。

## 七、PC 侧落地（2026-12-10 16:35，桥接侧）

两件事都按上面的建议落了，**没有第二套判据**：

**① `fromPendingThoughts`（采纳 §六 的 A）**

`src/bridge.js` 的 `formatMemoryV2` 改成：

```js
const pendingAsItems = fromPendingThoughts(
  (st.pendingThoughts ?? []).filter(t => t && t.text)
    .map(t => ({ ...t, text: String(t.text) + (t.motivation ? `（${t.motivation}）` : '') })),
  { config: workingConfigV2() },
);
const workingSel = selectWorkingForInjection(pendingAsItems, { config: workingConfigV2() });
```

理由同建议：`expiresAt` 语义（重算 / TTL 取谁）是判据，收在 core；动机拼接是展示，留桥接。
副作用记一笔：`fromPendingThoughts` 会给「缺 `expiresAt`」的旧条目按 `ttlHours` 补一个——
这正是内联版没做的事，等于顺手补了个洞。

**② 体积行（§三 的接线，但输入形状不同）**

唤醒侧拿不到 `applyPromptBudget` 的 `result`：人格卡走 `personaOnly` 早退，预算根本不参与
（`src/bridge.js` 的 `roleHintForMode(... { personaOnly: true })`）。所以桥接自己合一个同形状的
`result` 喂给 core 的判据：

```js
{ allocations: { persona: meta.role, recent: meta.live, review: meta.review,
                 memory: meta.memory + meta.recall },
  used: meta.base.length, totalChars: config.promptBudget.totalChars }
```

块长映射刻意只取 T1 的三项口径：`recent` = 【刚才这一会儿】（`liveMemoryBlockV2`），
`review` = 睡前候选，`memory` = 记忆卡 + 顺着眼前这句再翻的那层。

**③ 撤回一份自写判据**

第一版我在桥接里自己写了「total>14000 或 persona>30% 才打」，返回一行日志文本。
rebase 到 `af486ec` 才发现上游已经在 core 做了同一件事（`promptBudgetDigest` +
`shouldLogPromptBudget`）——于是整段撤掉，桥接退化成「喂数据 + 按 core 结论落盘」。

口径差一笔（用户侧要知道）：core 是「超阈值立刻打 / 否则每 20 轮采样一行」，**不是纯静默**。
纯静默在没超阈值时永远没有基线，「不知道平时多大」跟 T1 的目的相反。

**④ 验证**

```text
test-prompt-volume    7 条（真机 5641/2055/610 不误报、人格绝对字数、总量、第 20 轮采样、recent 保底、坏输入、判据只此一处）
test-working-wire     6 条（含端到端：只有最新一条进提示词）
audit                209/209
golden-wake          6 场景逐字一致

## 八、T7 / T9 的数据源也补上了（同日）

T1 有了 `promptBudgetDigest`，T7/T9 同样「没有数据可看」。一并补成纯函数，
桥接各调一行即可，判据不用再在 bridge 里重写。

### T9 分层抖动（`core/memory-stage.js: stageDigest`）

```text
输入：refreshMemoryStages 的 stamp + 卡里记录总数
输出：[stage] promoted=0 demoted=2 proposed=1 records=2708 staging=120 long=88 quantum=9 archive=4
违规（会自动追加 ⚠）：
  · promoted/records > 10%   → 像抖动（一天晋升次数远超记录占比）
  · demoted/records  > 20%   → 规则可能太激进
关着时输出 `[stage] disabled（stage.enabled 不是 true，分层没在跑）`——说清楚，而不是假装 0
```

### T7 收尾时长（`core/wake-rhythm.js: restDigest`）

```text
输入：{ closedAt, restedAt, observeMs, rejectedStreak }
输出：[rest] closed→rest=1000ms observeMs=0 rejected=0 verdict=immediate
违规：
  · observeMs=0 却等了 >60s    → 「收尾后应立刻安静」被她抱怨的那件事
  · observeMs>0 且超窗+120s 宽限 → 调度出问题
缺时间点不计（不是错，只是这条没法算）
```

### 三个 digest 的统一口径

```text
都是纯函数、都返回 { line, violations, over }
都是「超阈值立刻打 + 平时采样」——同 promptBudgetDigest：
  过度安静 → 验收永远没数据；过度吵 → 没人看日志
```

两边的字段与判据都写在 core，bridge 只负责「什么时候打」和「往哪打」。

## 九、验证

```text
test-memory-stage +1（stageDigest：真机量级不误报 / 抖动与激进各自触发 / 关着说 disabled）
test-attend-gate +1（restDigest：立刻安静不报 / observeMs=0 却久等要报 / 缺时间点不计）
审计 core 207/208（+1 跳过 = 全绿）
```

## 十、T7 / T9 的接线（2026-12-10 17:20，桥接 + 插件各一行）

core 的三个 digest 就位后，**数据源齐了但日志里一个字都不会出现**——判据是纯函数，
没人调它就等于没有。这一节记两个调用落点（跟 T1 那条同一个教训：§四 之前
「体积无从验证」不是判据缺，是出口缺）。

### T7（收尾→安静耗时）：`src/bridge.js` 的 `restLineForV2`

「她真的安静下来了」取**有限潜水定时器真的挂上**那一刻（`setupSleepTimerV2` 的
真定时分支，不是远未来续期分支）：

```text
closedAt     = st.closure.at                    // qq_close_conversation 落的收尾时刻
restedAt     = 现在（定时器挂上）
observeMs    = preSleepRestV2(st).canRest ? 0 : observeMs   // 与拦截/提示词同源
rejectedStreak = st.rejectedStreak
```

- **同一个 closure 只记一次**（`st.restLoggedAt === st.closure.at` 就返回 null）：
  定时器续期、进程重启后重挂、远未来分段续期都会再进这个函数，不去重就会每 100 秒刷一行。
- 没有收尾记录的会话**天然不产生**这一行——restDigest 自己会说「缺时间点，这条不计」，
  桥接不去猜一个 restedAt 出来（编一个等于把验收数据变成噪声）。
- 落地形状：`[rest] private:1234567 [rest] closed→rest=1000ms observeMs=0 rejected=0 verdict=immediate`

### T9（分层抖动）：`plugins/coreecho/lib/memory-card.js` 的 `startMemoryCardTimer.tick`

```text
stageDigest(result.stage, { records: 本轮落盘后的 records.length })
超阈值立刻一行 / 平时每 20 轮维护采样一行（stageTicks）
```

两处必须一起改，否则这一行永远显示 `proposed=0`：

1. `plugins/coreecho/lib/memory-card.js` 从 **core/index.js 门面**拿 `stageDigest`
   （直连 `core/memory-stage.js` 会被 `test-core-rev-sync` 判跨层裸 import）；
2. `core/memory-card.js` 的 `maintainMemoryCard` 返回值补 `proposed: stageStamp.proposed`
   ——原来只带 `promoted/demoted/counts`，`stageDigest` 读 `st.proposed` 读不到就印 0，
   看起来像「降档规则一次都没触发」，实际可能全挂起了（等她表态）。

### 验证

```text
test-digest-wiring +8（T7 接线 5：缺时间点不计 / immediate 不误报 / 干等 200s 报警 /
  同一收尾只记一次 / 没说收尾时 observeMs 仍按配置；T9 接线 3：插件真调 stageDigest 且带分母 /
  core 返回值带 proposed / stage 关着说 disabled）
审计 core 210/210 · golden-wake 6 场景逐字一致 · rev v22（core 指纹已重建）
```

## 十一、真机开关真相（2026-12-10 17:45 PC 端核对）

PC 端重启后核对真机 `config.json`，发现两件比「数字不好看」更要紧的事：

### ① 分层（stage）在真机上是关的

```text
config.json 里没有 memory 段；记忆卡文件里也没有 config 键
→ normalizeMemoryCardConfig({}) → DEFAULT_STAGE_CONFIG.enabled = false
→ refreshMemoryStages 走早退：{ changed:0, promoted:0, proposed:0, demoted:0, enabled:false }

所以之前看到的 promoted=0 demoted=0 不是「分层很稳」，是**分层根本没跑**。
卡里那 79 条 long 是 stageOf 对老记录按 W 的**推断值**，不是本轮结算出来的。
```

**T9 的判据在这种状态下没有意义**——这也是 `stageDigest` 关着时要输出
`[stage] disabled（stage.enabled 不是 true，分层没在跑）` 而不是 0/0/0 的原因。

### ② 预算（promptBudget）段也不存在

```text
config.json 没有 promptBudget 段 → 预算表默认关
且唤醒侧 bridge.js 的 personaOnly 提前 return → 人格段从没进过 applyPromptBudget

于是「persona 3860>3000」是**真的但没人执行**：
数字对、判据对，只是这条判据现在不生效。
```

### 处置：让 digest 自己知道开关，而不是在文档里写「已知项」

```text
promptBudgetDigest(result, { enabled })
  enabled === false → 输出 `[prompt] disabled（预算没在跑——下面的数只反映当前拼装，不做判定）`
                      violations 为空、over=false
  enabled === true  → 照常判三条硬判据

与 stageDigest 的 disabled 分支同一口径：
**没在跑就直说，不制造假红**——假红会让「红」失去意义（PITFALLS 里审计那一条同源）。
```

### 采样触发补齐为四种（与 PC 端 e825c9c 对齐）

```text
① 超阈值      → 立刻打
② 有变化      → 立刻打（真有升降/预算变动的那一轮信息量最大）
③ 启动首轮    → 打一条基线（否则采样间隔内永远没数据）
④ 其余        → 每 sampleEvery 轮（默认 20）
```

### 验收前置：两个开关必须先在真机打开

```text
要验 T9：config.json 加 memory: { stage: { enabled: true } }
         （先接观测已就绪：stageDigest 会自己报 disabled/promoted/demoted）
要验 T1：config.json 加 promptBudget: { enabled: true, totalChars: 12000~14000 }
         并确认唤醒侧不再因 personaOnly 提前 return 而绕开预算
```

在这两个开关打开之前，T1/T9 的「违规」都应视为**未启用**，不进回归判断。
