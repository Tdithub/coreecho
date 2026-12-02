# 情绪再激活（回想闭环第④步）——想起来的事会把心境拽一把

> 日期：2026-12-01
> 分支：`feat/emotion-v50`（沙盒支线，基点 `dev@3177638` 之后的一串提交）
> 触发：用户 m01151「继续」→ 接上一轮汇报里的路线 1（`RHO_V` / `G_REXP` 未接）
> 上游设计稿：`系统规格/emotion_memory_system.py:1760-1781`（`recall_with_feedback`）+
> `系统规格/情绪加权记忆与遗忘系统-设计文稿.md:599`（v24 回想闭环）

---

## 1. 为什么做这一刀

设计稿 v24 把「回想」定义成闭环，不是单向查询。`recall_with_feedback` 在取出记忆后做四件事：

```python
def recall_with_feedback(cue, cue_ctx, memories, V_cur):
    picked = retrieve(...)
    if not picked: return [], V_cur
    relevant = [m for m in picked if cos(cue, m.vec) >= RECHARGE_THETA]   # ① 门槛 0.4
    rif(picked, act + fad)                                                # ① RIF（已在 recall-sampling）
    for m in relevant:
        recharge(m)                                                       # ② 回血
        extinction(m, safe=(V_cur[1] < EXTINCTION_SAFE_VN))                # ② 消退/重巩固
    if relevant: reinforce_edges(relevant)                                # ③ 边加固
    src = relevant or picked                                              # ④ 情绪再激活
    rvp = sum(m.Vp for m in src) / len(src)
    rvn = sum(m.Vn for m in src) / len(src)
    new_V = (clamp(RHO_V * V_cur[0] + G_REXP * rvp, 0, 1),
             clamp(RHO_V * V_cur[1] + G_REXP * rvn, 0, 1))                # ρ=0.9 γ=0.3
```

①②③ 之前已落地（`applyRif` / `rechargeWeight` / `extinction` / `reinforce` 在 `core/recall-sampling.js`
与 `core/memory-card.js` 的 `touchMemories`）。**只有 ④ 没接**——`docs/cases/2026-12-01-emotion-v50-three-pillars.md`
§7 当时留的话是「未接：会跟 mood 单向衰减 + 每轮 affect 重写打架」。

那句话是对的，也是这次要解的：**④ 不是「顺便改个变量」，它是回合内的第二个心境写者。**
所以这一刀的重点不是公式（公式三行），而是把它放在哪一层、以及怎么保证它不被误当成「结论」。

### 数学口径（不改设计稿一个数）

| 常量 | 值 | 含义 |
|---|---|---|
| `RHO_V` | **0.9** | 心境惯性：上一刻的心境保留 ρ 份 |
| `G_REXP` | **0.3** | 唤起增益：想起的内容往心境里注入 γ 份 |
| `REACTIVATE_THETA` | **0.4** | 相关门槛：`rel ≥ 0.4` 才算「被这件事勾起来的」 |

两条通道（`Vcp` 正 / `Vcn` 负）**各自独立**乘 ρ 加 γ、各自夹紧到 `[0,1]`，不互减。
这跟不变式②一致：正负分量非负、符号只走读取期。**且只碰 `V_cur`，一个 W 都不动**
（记忆的权重归 `recharge` / `extinction` 管，这里再动就是双头写）。

---

## 2. 两条路线，为什么选 B

| 路线 | 做法 | 问题 |
|---|---|---|
| A：在 `memory-card.js` 的 `touchMemories` 里就地改 mood | 复用已有的 ③ 循环，少一个模块 | `touchMemories` 是**维护链路**（每分钟 tick 一次、批量刷 200 条），它拿到的 mood 是「上一轮落盘的心境」；而 ④ 的定义是「**这一回合**想起这些之后，心境变成什么」。放在维护里，等于把「回合内」的因果摊成「每分钟一次」的采样，而且维护链路会顺便把心境写回盘——`mood.json` 从此有了第二个写者，跟 runtime 的「唯一写者」铁律撞车 |
| **B（选它）：放重排层 / 决策终端，只报数不落盘** | `rerankRecall` / `navigateRecall` 算出 `affect`；`core-terminal` 在 predict 之后写进 `out.reactivation`；宿主想看就自己拿去用 | 需要多一个模块（`mood-valence.js` 尾部一节）和一个字段，换来的是：**写者的边界清楚**——核心算出「如果照设计稿，此刻心境会变成 0.36」，写不写回 `mood.json` 是宿主（插件壳 / 桌面宿主）的事。自家两条腿（插件、桌面）都能用，且不强制 |

选 B 的另一个理由：`navigateRecall` 有第二层（linked 联想跳跃）。① 的门槛是按 **最终** picks 算的，
所以 affect 必须在第二层之后重算一次——在维护链路里没有这个「最终」概念。

---

## 3. 改了哪些文件

### 3.1 `core/mood-valence.js`（77 行 → 约 300 行，尾部新一节）

- 新常量 `RHO_V = 0.9` / `G_REXP = 0.3` / `REACTIVATE_THETA = 0.4`（全部 export，测试钉值）。
- `evokedFromRecall(picks, { theta })`：把 picks 折成「唤起」这一个数对。
  - 接受 `{ rec, rel }` 或裸记录（宿主/测试都能直接喂）。
  - `relevant = rows.filter(rel 非有限 || rel >= theta)`（**rel 缺失按合格处理**，因为「没有相关性分数」不等于「不相关」）。
  - `src = relevant.length ? relevant : rows` —— 对齐 py 的 `src = relevant or picked`：一个都不过门槛时用全部 picks，而不是返回 0。
  - **简单平均**，不用 W 加权。注释里记了实测结论：加权会让高分记忆把心境拽过头（一条 9.5 分的旧怨 ≈ 全部 5 条的平均），而设计稿写的就是 `sum/len`。
  - 返回 `{ Vp, Vn, count, relevantCount, source: 'relevant'|'picked'|'empty', usedAll }`（4 位小数）。
- `reactivateValence(valence, evoked, { rho, gamma })`：`after = clamp01(ρ·before + γ·evoked)`，两通道各算。
  - `before` 从 `Vcp/Vcn` 读；只有符号 `V` 时按符号拆（`V≥0 → Vcp=V, Vcn=0`）。
  - **`count === 0` 时原样返回 `applied:false`**：没想起任何东西，心境不该被顺手往下拽（那是 `SLEEP_EMO_DECAY` 的活）。
  - 返回 `{ applied, before, after, delta, rho, gamma, count }`，不改入参。

### 3.2 `core/recall-rerank.js`

- 新导出 `affectFromRecall(mood, picks, cfg)`：`cfg.enabled === false || !mood` → `null`；否则 `evokedFromRecall` → `reactivateValence`，附 `relevantCount` / `source`。
- `rerankRecall` 的返回值新增 `affect`（第一层 picks 的结果）。
- `navigateRecall` **按最终 `finalPicks` 重算** `affect`（`linked` 出来的记忆也算「被勾起来的」）。

### 3.3 `core/core-terminal.js`（`CORE_TERMINAL_VERSION` 4 → **5**）

- `DEFAULT_CORE_TERMINAL_CONFIG.reactivate = { enabled: true, line: true, rho: 0.9, gamma: 0.3 }`；
  `normalizeCoreTerminalConfig` 收敛这一段（PITFALLS：不列白名单的键会被整段吞掉）。
- `out.reactivation` 初值 `null`；第 5 步 `predict` 之后：

```js
if (cfg.reactivate.enabled && context?.mood && p.count > 0) {
  out.reactivation = { ...reactivateValence(context.mood, { Vp: p.Vp, Vn: p.Vn, count: p.count },
                                            { rho, gamma }), renderLine: cfg.reactivate.line !== false };
}
```

- `corePromptBlock` 在决策段后新增一行，三个条件同时成立才写：
  `applied === true` + `renderLine !== false` + `|delta.V| >= 0.03`。

```
【这会儿的心气】刚想起的那些事，让你心里顺了点（偏正面 0.34）——那不是对眼前这件事的结论，是你现在的底色。
```

**为什么是 0.03**：低于它是浮点噪声级的变化，写进提示词只会变成「每次都有这么一句」的模板腔；
而真正的情绪事件（0.4 → 0.36 是 0.04，0.12 → 0.34 是 0.22）都能过。

### 3.4 读侧一路打通（宿主不必自己拼）

- `core/index.js`：`moodValence` 具名导出 + `evokedFromRecall` / `reactivateValence` / `RHO_V` / `G_REXP` / `REACTIVATE_THETA`。
- `src/core-contract.js`：`decide()` 返回加 `reactivation`（只读、不落盘）。
- `runtime/index.js`：新选项 `readMood`（默认 `null` = 不参与）；`decide()` 拿到就注入 `envelope.context.mood`，**读失败一律退回原样**。
- `src/bridge/core-line.js`：deps 加可选 `getMoodValence`，`queryCore` 的 context 里带上 `mood`（try/catch → `{}`）。
- `src/bridge.js`：`createCoreLine({..., getMoodValence: () => currentMoodValence()})`；新增 `reactivationStats(affect)`；
  `recallRerankBlockV2` 的 stats 带 `reactivation`，并在 `rerankCfg.reactivate.line === true` 且变化够大时往注入块末尾追加一句：

```
（刚想起这些，心里顺了一点：0.12 → 0.34。这是这会儿的底色，不是对这些事的结论。）
```

- `desktop/main.mjs`：`readMood: () => moodValence.readMoodValence(root, fs)`（`root` 用 `runtime.paths.root`），**不写回**。

### 3.5 配置面

`DEFAULT_MEMORY_CARD_CONFIG.rerank.reactivate = { enabled: true, rho: 0.9, gamma: 0.3, theta: 0.4, line: false }`
（`line` 默认 false：注入块里多一句是「看得见的行为」，让它显式打开，别偷偷改提示词）。

---

## 4. 验证

```
node scripts/test-emotion-reactivation.mjs   → 17/17（node:test）
node scripts/test-core-runtime.mjs           → core-runtime OK (26 项)
node scripts/test-core-terminal.mjs          → 22 pass（版本断言 4→5）
node scripts/test-core-boundary.mjs          → 8 节全过（22 文件 / 25 模块；mood-valence 快照 7 导出）
node scripts/test-core-contract.mjs          → core contract tests OK
node scripts/test-recall-rerank.mjs          → 10/10
node scripts/test-core-line.mjs              → 14/14
node plugins/coreecho/scripts/test-memory-card-api.mjs → memory-card plugin integration: OK
npm run test:audit                           → 171/191（基线 170/190，+1 即本测试）
```

**覆盖了什么**：常量钉值 / 门槛过滤与「全不过门槛退回全部」/ 裸记录与 `Vp/Vn` 字段兼容 / 空数组 /
两通道夹紧（`0.9·0.9 + 0.3·1` = 0.81 不越 1）/ `count=0` 原样 / 不改入参 /
`rerankRecall` 给 mood 才有 affect 且 **picks 顺序不变** / `enabled:false` → null /
`navigateRecall` 的 affect 用的是最终 picks / `queryCore` 有 `context.mood` 才有 reactivation /
注入块 `ΔV=0.01` 不写、`renderLine:false` 不写 / normalize 默认值 /
`runtime.decide` 有 `readMood` 才有字段、读抛错退回 null。

**没验证**：真机（QQ / B站 / 桌宠）八份没跑——这一刀不碰 UI、不碰发送链路；
真实心境数据下的观感（「底色」那句话是不是太频繁）需要真跑几天才知道。

---

## 5. 边界与不做的事

- **只报数，不落盘**。`reactivation.after` 是「如果照设计稿，现在应该是 0.36」，写不写回 `mood.json` 由宿主定。
  插件壳目前**没**写回（`currentMoodValence()` 仍是唯一读者）；要写回属于「心境写者收敛」的独立一刀。
- **不碰 W**。`recharge` / `extinction` / `reinforce` 已在维护链路里做，这里再动就是双头写。
- **不改 `predict_affect`**。`Vp/Vn` 的预测口径原样用，④ 只是拿它当「唤起」。
- **不给没 mood 的调用算**。没传 `context.mood` 就没有 `reactivation`（`null`），不猜、不默认 0。

---

## 6. 踩到的三个坑（已写进代码注释与测试注释）

1. **`0.4 · 0.9 = 0.36000000000000004`，结果 round4 成 0.36** → 断言里直接比 `>= 0.4*0.9` 会假红（差 5e-17）。
   写成 `>= 0.36 - 1e-9`。这类「4 位小数收敛 + 浮点乘」在情绪数值里到处都是。
2. **不列白名单的配置键会被整段吞掉**：`normalizeRerankConfig` 是白名单式的，新加的 `reactivate` 块不加进去，
   用户写了 `reactivate.enabled=false` 也等于没写。
3. **别拿第一层的 picks 算 affect**：`navigateRecall` 会补第二层 linked，漏了就等于「只有直达的想起才算数」，
   而这跟设计稿「picked（最终）」不符。测试里用 `affect.count === finalPicks.length` 钉住。

---

## 7. 回滚

```
git revert <this-commit>     # 单笔，纯新增 + 一处版本号
```

- 行为回退：`core.reactivate.enabled = false`（终端层）/ `rerank.reactivate.enabled = false`（重排层）——
  两者都关时，`reactivation` 恒为 `null`，等价于这一刀没来。
- `CORE_TERMINAL_VERSION` 会从 5 退回 4：宿主的形状断言要跟着改（这也是为什么要 +1：形状变了不 +1，断言会悄悄失效）。

---

## 8. 下一步（按优先级）

1. **`mood.json` 的单写者**：现在是「核心算出 after、宿主想写就写」，插件壳还没写。要让心境真跑起来，
   得决定写者是谁（建议：插件壳的维护环，在 `reactivation.applied` 为真时写回，并带上 `source:'reactivation'` 审计）。
2. **`unconscious` 的出路**：仍只进不出（`intrude` 只给候选，没有「闯入后落回 active」的结算）。
3. **`context-continuity` / `persona-review`**：缺 LLM 回调基建（`complete` 注入点已经有了，但没人喂）。
4. **20 条存量红**：`test-memory-card-wiring` 等断言打的是旧 `plugins/**` 源码文本，真源搬到 `core/` 之后就一直是红的。