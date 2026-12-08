# 2026-12-08 · stance-fusion：三行打脸根除 + PC 端副作用接线

## 1. 现象

她（真机）原话反馈：提示里同时出现

- `【心里的倾向】偏回避`
- `【心里的账】偏亲近`
- `【认知】…结论：正面`

三行互相打脸，她只能挑一个信，另外两个当耳旁风。要求：「合并成一行，明确说清现在该靠近还是该退一点」。

## 2. 根因

`core/core-terminal.js` 里三块各自独立：`corePromptBlock` 出倾向行 + 心里账行，
`src/bridge/cognition-line.js` 的 `cognitionPromptBlock` 另出一行「结论」。
三处各自读 decision / liking / conclusion，没人做仲裁；且认知块的结论行**无条件**输出，
哪怕它和 core 融合行的结论方向完全一致，也照念一遍（`src/bridge/cognition-line.js:47`）。

## 3. 链路

**core 侧（13e0fde 已完成）**

```
queryCore(out) ─► corePromptBlock(out)
                     └─ composeInnerStance(out)   // 新：decision 主语义 + liking/conclusion 矛盾注解
                          ├─ 一致：一句话直说
                          └─ 矛盾：一句注解（回避+亲近 / 趋近+别扭 / 趋近+结论负面）
src/core-terminal.js (shim, ?rev=20261208-v9) ─► src/bridge.js:137 import
                                             └─ core-line 工厂 ─► 【心里的倾向】融合行
```

**PC 侧（本次提交）**

```
src/bridge.js:13402 coreLine = corePromptLine(...)        // 融合行在不在 prompt 里
src/bridge.js:13413 cognitionPromptLine(key, msg, sender, Boolean(coreLine))
                                   │
src/bridge/cognition-line.js       ├─ 第 4 参 coreStanceShown
                                   ├─ 是 → composeInnerStance(cognizeOut) 作为 opt.stance
                                   └─ cognitionPromptBlock(out, { stance })
                                        └─ stance 非「观望」→ 「结论：」段落退役；lean 仅在异向时补
```

`src/bridge/cognition-line.js` 仍保持零 import（依赖注入），`composeInnerStance` 由 `bridge.js` 经
`core-terminal` shim 注入，与 core 侧同一模块实例（rev 一致）。

## 4. 机制

- **为什么要传 `coreStanceShown` 而不是无脑删结论**：core 块关着（`memoryCard.core` 未开/shadow）时，
  认知块是结论的**唯一出处**，删了就是信息丢失。只有融合行真会进 prompt 的那一轮，结论才让位。
- **为什么用认知自己的 `out` 算融合**：`composeInnerStance` 吃 `decision/prediction/liking/conclusion/meta.who`，
  这些字段在 `cognize` 的返回里同样有；用它自己的数据算，融合行和认知块不会因为数据源不同而互相打架。
- **矛盾注解优先级**：关系底色（liking）优先于认知结论（conclusion），最多一条，不啰嗦。

## 5. 爆炸半径

- 进程：仅桥接（每轮唤醒拼 prompt 时执行一次纯函数，无 I/O、无网络）。
- 读者：只有本机桥接；插件/宿主不读这段。
- 数据/密钥：不碰。
- 静默失败：`composeInnerStance` 抛错 → `fusedStance = null` → 退回旧行为（结论照念），不影响唤醒。

## 6. 取舍

| 路线 | 做法 | 否决理由 |
|---|---|---|
| A | 认知块无条件删「结论」 | core 关着时结论丢失 |
| B | 认知块自己调 composeInnerStance 判断是否矛盾 | 认知的 out 与 core 的 out 不同源，可能得出不同仲裁 |
| **C（选）** | 调用方传「融合行是否在场」，在场才传融合结果 | 信息唯一出处、零 I/O、可回滚 |

## 7. 生效与重启

改的是桥接代码：重启桥接即生效（supervisor 会在崩溃后自动拉起；直接 `Stop-Process` 桥接 node 进程即可）。
插件无需重装（本次没动 `plugins/`）。

## 8. 验证

```text
node scripts/test-cognition-line.mjs       → 25/25 pass（新增 5 条 stance-fusion-pc）
node --check src/bridge.js                 → 通过
npm run test:audit                         → 306/319 passed（13 条按环境跳过，0 失败）
```

运行时：17:22 重启桥接（`start-with-dsh-port.bat`，pid 49728，3100 端口在听），
boot 行确认 DSH 已就绪。cognition 开启时提示里不应再出现同时含
`结论：` 与反向「倾向」的两行（可查 cognition-shadow.jsonl 的 conclusion 快照对照）。

## 9. 回滚

`git revert <本次提交>` 即恢复旧行为（认知块结论照念）；无配置文件、无数据迁移。
