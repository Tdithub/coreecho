# 2026-12-02 · 两个只读探针：认知影子取样 与 遗忘参数校准

## 链路和问题

设计稿 v50 把「遗忘 / 压抑 / 消退」做成了一套带阈值的机制，但它自己也在文里承认：五个手设参数（`unconsciousVn 0.5` `intrudeBase 0.4` `extinctionRate 0.1` `reconsolRate 0.05` `extinctionSafeVn 0.3`，见 `core/forgetting-curve.js:141-152`）是拍的，没有数据支撑。同时 `cognition.shadow` 已经在线上每轮唤醒写一条影子记录（`src/bridge/cognition-line.js:76-132`），但从来没人量过它到底准不准。

于是有两件事谁都回答不了：

1. `cognition.enabled` 能不能从 `false` 翻成 `true`？（没有判据，只能靠感觉）
2. 那五个参数该不该动？（没有分布，改了也不知道是变好还是变坏）

而「凭感觉改数」在这个系统里代价特别高：参数调错会让「遗忘」变成「压抑」，或者让一半记忆每轮都往意识里顶。这类错误不会报错，只会让她的行为悄悄变奇怪，事后极难定位。

## 机制及取舍

两个脚本，都**只读**、都**默认不跑**（`npm run probe:*` 手动触发），都不改任何参数、不写任何文件。

### scripts/probe-cognition-shadow.mjs

读 `~/.dsh/coreecho/cognition-shadow.jsonl`，统计 purpose/reason/lean/立场来源/心境/对象/召回命中/知识命中，然后过四道门禁：

| 门禁 | 条件 | 为什么这么设 |
| --- | --- | --- |
| G1 样本量 | ≥50 条 **且** 跨度 ≥3 天 | 一个下午的记录证明不了稳定性 |
| G2 尺子在动 | 非 `default` 占比 ≥10% **且** 非默认 purpose ≥2 种 | 只看「分类器不是死板返回 answer」 |
| G3 召回命中 | recalled 非空 ≥20% | 召回链路断掉的话，enabled 之后也只是一段废话 |
| G4 lean 分支 | `purpose==='decide'` 样本 ≥5 条时才判 | 见下 |

**G2 最初写的是「非 default ≥60%」，实测只有 13.2%，我改掉了。** 因为日常闲聊本来就该落 `answer`——default 率高不等于判错，用 60% 当门禁会让一个正常系统永远过不了闸。改成现在的写法后，它只证明「关键词表在动」，不假装能证明「分得准」。

**G4 记 N/A 而不是 FAIL。** `core/mind-model.js:182-200` 里只有 `decide` 分支会产 lean（`:196 out.lean = out.decision.tendency`）。当前线上 decided=0 条，是因为关键词表从没返回过 `decide`，不代表 lean 那段坏了。如果这里记 FAIL，读报告的人会去修一个没坏的函数。

**判对率这个数，脚本明确拒绝算。** 影子记录里没有消息原话（这是刻意的隐私设计），所以「他这句话被归成 regulate 对不对」事后无法复核。要算只有两条路：shadow v2 记录带脱敏片段，或 `enabled` 前后做灰度 A/B。报告里把这句话直接印出来，免得有人看到「PASS」就以为可以翻了。

实测（2026-12-02，38 条 / 跨度 0.2 天）：answer 86.8%、regulate 10.5%、plan 2.6%；lean 100% 空；召回非空 65.8%；知识命中 0 条（`opts.kg` 还没接，见 F1）。门禁 **FAIL G1 / PASS G2 / PASS G3 / N/A G4** → 结论「还没到开的时候」，与「不拿线上行为做无对照实验」一致。

### scripts/probe-forgetting-params.mjs

读记忆卡，算 Vn/Vp/权重分位、`forgetState` 分布，再给三个一眼能看出参数是否离谱的判据：

- **P1 压抑池**：`Vn >= unconsciousVn` 的占比。这个池子越大，「遗忘」越是变成「压抑」，与 v50「淡下去不是压下去」的命题直接冲突。>50% 时该问的是「为什么这么多记录这么负面」，而不是继续调高 `unconsciousVn`——后者等于把「压下去」做成终点。
- **P2 闯入面**：`Vn >= intrudeBase` 的占比。<2% 说明几乎不会被顶到（参数偏高），>40% 说明近一半记忆都可能顶上来（参数偏低）。同时读 `state/mood.json` 报当前心境下的 $p = \mathrm{clamp01}(\mathrm{intrudeBase} \cdot |V| \cdot (1+V_n))$ 和 mood=1 时的上界——因为真正的触发还要乘 mood，光看 Vn 分布会高估触发率。
- **P3 消退进度**：unconscious 池里 `extinctionSafeCount` 的直方图 + 达到 `extinctionReviveCount` 的条数。全 0 说明 W2 的消退链路上线后还没被真实数据跑过。

实测（2000 条记录，全部 active）：Vn p50 0 / p90 0.09 / p99 0.18 / max 0.529；`Vn>=0.4` 与 `Vn>=0.5` 都只有 2 条（0.1%）；`unconscious` 0 条。判据输出：**intrudeBase 0.4 偏高**（几乎顶不到），以及**消退链路待观察**。

## 影响、验证与回滚

影响面：零。两个脚本只读不写，不进 `test:audit`（不是测试，是分析工具），不进任何启动路径。

验证：`npm run probe:cognition-shadow`、`npm run probe:forgetting-params` 均 exit 0 且输出与实际文件一致（上面引用的数字就是脚本输出原文）。

回滚：`git revert` 这个提交即可，没有运行时耦合。

## 发布交接

- 这两个数**不是**「可以调参了」的许可证。`probe-forgetting-params` 的结论是「intrudeBase 偏高」，但当前 Vn 分布这么低的原因还没查清楚（可能是情绪判定本身偏保守），先查原因再碰参数。
- `cognition.enabled` 的翻转门槛写在 G1：**≥50 条且跨度 ≥3 天**。当前 38 条 / 0.2 天，等数据。
- 若将来要做「判对率」，需要先改 `src/bridge/cognition-line.js` 的影子记录格式（v2 带脱敏片段），那是一次涉及隐私口径的改动，得单独过一遍。
