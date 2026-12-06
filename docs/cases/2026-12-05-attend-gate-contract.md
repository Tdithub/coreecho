# 唤醒节律补进设计稿：把「门规」写成契约（2026-12-05）

## 现象

`attend-gate` 落地时只登记了「模块归属」，没写「行为语义」。用线上真配置做 3 天沙盒模拟（389 个唤醒事件）后暴露三处缺陷，而设计稿里一处都没写：

1. **阈值压在边界**：`enforceBelow 0.25` 恰好 = `tick 0.15 + gap 满分 0.10`，判定是严格小于 → 静默 ≥10 分钟的定时唤醒 p=0.25，全部放行。
2. **静音被配额吃掉**：`enforceMaxPerHour/MaxPerDay` 计的是「已拦次数」，拦满即放行；白天烧光额度后深夜全放行。
3. **配额语义反了**：应为「每天最多放出 N 次低价值唤醒」，实现成了「拦够 N 次就放」。

模拟证据（3 天、389 事件、被拦=真没醒）：`below 0.25` 拦 36（9.3%）；`below 0.30` 去节流拦 251（64.5%）、夜间醒 1 次；`0.30 + 夜间静音 23–8` 与 `0.30 + 节流` 结果**完全一致**（都 36 次、夜醒 9 次）——静音形同虚设。

## 根因

- `docs/CORE-CENTRIC-ARCHITECTURE.md` 只有三处提到它：§2.3 表「§7 场地/检索门控 → `venue-gate.js` + `attend-gate.js`（shadow）」、§27c 注「fatigue 只是单轮权重，非完整节律」、§1「引擎造好了，没点火」。**阈值 0.40/0.10、`tick 0.15`、`enforceBelow 0.25`、`3/时 · 12/天`、静音优先级全是实现时自定**，无规格来源。
- `docs/RISK_REGISTER.md` R21 反而更接近：「安静时段 + 每日上限」写在缓解措施里，但没进模块契约——于是「静音」和「配额」各自实现，谁先谁后没人定，结果静音被配额吃掉。

## 修法（本节只写契约，代码待 §12.7 对齐）

`docs/CORE-CENTRIC-ARCHITECTURE.md` 新增 **§12 唤醒节律（attend 门规）**：

- §12.1 分数构成（direct .40 / noteworthy .20 / owner .10 / gap .10 / quota .15 / tick .15 / fatigue −.20；三档 `actAt 0.40`、`dropBelow 0.10`）
- §12.2 三条不可协商的规则：**定时器不算信号**（0.15+0.10=0.25 < 0.40，只能到 maybe）、**静音优先于配额**（命中即拦，不看配额）、**配额是放出上限**（放满 N 次后继续拦），外加「刚醒 <2 分钟不拦」的防连锁保护
- §12.3 硬触发豁免（@/私聊/引用/拍一拍/主人说话/内容值得接，任何配额都放行）
- §12.4 判定顺序（固定六个分支，静音在配额之前）
- §12.5 观测（影子 `state/attend-shadow.jsonl`、真拦 `[wake-rhythm] 跳过唤醒`、回放 `scripts/attend-replay.mjs`、三个单测）
- §12.6 现状偏差（上表三处 + 阈值扫描数据）
- §12.7 待改清单（4 条：lowValue 判据改成「无信号且 verdict≠act」、静音提到配额前、配额改 `enforceMaxAllowPerDay`、三条规则各补断言）

交叉引用：§2.3 的表行（`:74`）与 §27c（`:85`）各加一句「门规见 §12」；`docs/RISK_REGISTER.md` R21 的缓解措施补「落地契约见设计稿 §12 唤醒节律：静音优先、配额=放出上限」。

## 验证

- 文档：`Select-String '## 12. 唤醒节律'` 命中；§12.6 表格里的数字与 `sim-attend-day.mjs` 输出一致（A 36/9.3%、C 251/64.5%、D==E）。
- 代码对齐（2026-12-05 23:45 已做，见下节）。

## 对齐：把 §12.7 四条落进代码

| 契约 | 代码 | 关键取舍 |
| --- | --- | --- |
| 规则 1 定时器不算信号 | `decideAttendEnforcement` 的 `lowValue = verdict !== 'act' && !direct && !owner && !noteworthy` | 不再用 p 阈值判低价值：`tick 0.15 + gap 满分 0.10 = 0.25` 正好卡在旧 `enforceBelow` 上，判「严格小于」等于把静默 ≥10 分钟的定时提前整片放行 |
| 规则 2 静音优先 | `quietHit` 分支提到 `allow-cap-*` 之前；静音对全部 `TIMER_REASONS` 生效，不再依赖 `quietHours.also` 逐个列 | 配额是白天的预算，不是夜里放行的借口（模拟里 D==E 就是这条被违反的直接证据） |
| 规则 3 配额=放出上限 | 新字段 `enforceMaxAllowPerHour / enforceMaxAllowPerDay`，计数 `st.attendReleaseTimes`（放行时刻），`decision.release` 交给调用方记账 | 旧 `enforceMaxPerHour/MaxPerDay` 兼容映射（语义从「拦几次」变「放几次」），配置里出现旧名时启动告警一次 |
| 硬触发豁免 | `direct/owner/noteworthy` 与 `verdict==='act'` 在低价值判断里结构上排除 | 与 §12.3 一致；`replyCheck` 仍不在 `enforceReasons` 里，属于「有人在等」不动 |

对齐后实测（`node scripts/attend-replay.mjs --since 2026-11-20`）：拦 38 条 · 6 天 · 日均 6.3 · 放行低价值 104 条；去向 `verdict-act=862 / reason-not-enforced=254 / just-woke=69`。

测试：`node scripts/test-attend-enforce.mjs` **11/11**（新增：`maybe` 也算低价值、静音对 `replyCheck` 同样生效、放满额后仍拦、旧字段名映射）、`test-attend-gate.mjs`、`test-attend-replay.mjs` 全绿；`npm run test:audit` 见提交说明。

## 影响面

- 只改文档，不改行为：进程数 0、读者 1（人）、静默 0、不碰数据/密钥/花钱。
- 风险：契约先于实现，若不按 §12.7 改代码，文档与实现会不一致——这正是 §12.6「现状偏差」存在的目的（把偏差摊开写，不让它隐身）。

## 回滚

`git revert` 本节提交即可；`docs/cases/2026-12-05-attend-enforce.md` 里记录的原取舍（阈值、tick、enforceBelow）仍然完整，不会因为回滚丢信息。
