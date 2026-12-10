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
