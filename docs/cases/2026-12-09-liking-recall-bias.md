# 2026-12-09 好感偏置补到「翻旧事」这条链（liking 灰度的最后一块拼图）

## 现象

「liking 灰度点火」这条待办在队列里躺了很久，写法一直是「改真配置把 `liking.enabled` 打开」。
实际去查真配置时发现**开关早就是 true**（`~/.dsh/coreecho/config.json` 里
`memoryCard.liking.enabled` 与 `memoryCard.core.liking.enabled` 都是 true，12-02 的备份里还是 false，
12-08 20:37 之后变成 true）。也就是说「点火」这一步早就做过了，但这件事没有任何一段文字说清楚
「点了之后到底谁在吃它」。

## 环境

- 仓库 `C:\Users\Muxi\coreecho`，分支 `main`。
- 真实记忆卡 `~/.dsh/coreecho/characters/char-mw5te5m9/memory/memory-card.json`（4.5MB，1221 条记录）。
- 线上插件 `~/.dsh/profiles/desktop/node_modules/coreecho` → 仓库 `plugins/coreecho` 的软链，
  所以跑的就是仓库代码；core 实体在 `core/`，`src/*.js` 只是带 `?rev=` 的转发壳。

## 根因

好感反哺（大纲 §16 v6）一共三条通路，`core/memory-card.js` 的 `scoreBaseOf` 里①④⑤都在，
**分层检索这条链是吃好感的**。但「顺着这句话翻旧事」走的是另一条链：

```
bridge.js recallRerankBlockV2 → core/recall-rerank.js navigateRecall → localScoreOf
```

`localScoreOf` 的签名是 `(record, { mu, moodGain, mood })`——**没有 liking**。
于是同一批记录在「卡片浮上来的」和「翻旧事翻出来的」两处排序口径不一致：
卡片按好感偏置，重排不按，两条链互相打架。这不是开关问题，是接线缺口。

`docs/cases/2026-12-07-memory-agency-wiring.md:138-146` 已经记过这笔账（「真正没接的是
召回/重排按好感偏置，属设计缺口，另开一轮」），本轮就是那一轮。

## 完整逻辑

- **打分口径对齐**：`localScoreOf` 增加可选 `likeIndex` / `likeCfg`，分数乘
  `e^(kappaLike·net)`——和 `memory-card.js` 用的是**同一个** `retrievalFactor`、
  同一个 `kappaLike`（默认 0.3，钳制 0~1），不另造系数。
- **只读、不写盘**：偏好只乘在检索排序分上，不改存储的 `W`、不改 `V`，
  满足不变式「好感只影响想不想得起来，不抬高记得多牢」。
- **默认等价**：`likeIndex` 为 `null` 时因子恒为 1，行为与接入前逐字节一致；
  开关判定仍然只有一个 `liking.enabled`（`normalizeLikingConfig` 收口，缺省 false）。
- **透传**：`rerankRecall` / `navigateRecall` 增加同名可选参数，第二层「顺着标签、说话人再翻一层」
  的 `extra` 打分也走同一套 `scoreCfg`，不会出现第一层吃好感、第二层不吃。
- **灰度观测**：`navigateRecall` 在给了 `likeIndex` 时多返回 `liking` 字段
  `{enabled, targets, biased, netMin, netMax}`；`bridge.js` 把它原样并进 `stats.liking`。
  关着时整块是 `null`，返回结构不变。

## 修法

- `core/recall-rerank.js`
  - import `DEFAULT_LIKING_CONFIG, normalizeLikingConfig, netOf, retrievalFactor`。
  - `localScoreOf` 签名加 `likeIndex = null, likeCfg = null`，加 `likeFilter` 一乘。
  - `rerankRecall` / `navigateRecall` 参数加 `likeIndex` / `likeCfg` 并透传进 `scoreCfg`。
  - `navigateRecall` 返回值加 `liking` 观测块。
- `src/bridge.js`
  - import `normalizeLikingConfig, likingIndex`（`./liking.js?rev=` 转发壳）。
  - `recallRerankBlockV2` 里按 `memCfg.liking` 算 `likeIndex`，传给 `navigateRecall`；
    try/catch 包住，算不出来就当没开，不弄坏回想。
  - `stats` 并进 `out.liking`。
- `scripts/test-recall-rerank.mjs` 追加 3 条：等价性 / `e^±kappa` 精确值 + 无 target 不受牵连 /
  顺序改变且**反向验证**（好感反过来排第一的必须换人，防稳定排序糊过去）。
- core 改动按仓库规矩 bump rev：`20261208-v16 → 20261209-v1 → 20261209-v2`
  （第二次是因为补观测字段又动了 core，指纹基线必须跟着走）。

## 验证

- `node scripts/test-recall-rerank.mjs` **13/13**；`test-liking` 36/36；`test-core-terminal` 26/26。
- `npm run test:audit` **312/325 passed，0 failed**（13 条按环境跳过，exit 0）。
- 真卡只读 dry-run（1221 条记录，聚出 57 个好感对象）：四句 query 的 picks 顺序**全部改变**，
  说明偏置确实进了排序，不是空转。
- 观测字段实测：`{"enabled":true,"targets":2,"biased":2,"netMin":-0.5,"netMax":0.8}`；
  不传 `likeIndex` 时为 `null`。

## 遗留

1. **单条记忆的 ±1 饱和**：真卡上 20+ 个对象只有 1 条记忆，net 直接饱和到 ±1.000
   （`L⁻=0.4663, L⁺=0` → net=−1）。虽然乘完只有 `e^±0.3`（0.74×/1.35×）影响有限，
   但「一条记忆定生死」在语义上不稳。可选修法：按 `count` 做置信收缩
   （`net_eff = net · count/(count+k)`），属于参数调优，**本轮没做**。
2. **±1 饱和对象的涌现**：dry-run 里 `qq:3845866291` 等对象 net=−1.000 全是单条记录，
   和 PITFALLS 里「弱信号÷小分母」是同一个族的问题（换了形态）。
3. **「翻旧事」与「卡片」两条链的权重仍未统一**：卡片用 `score` 直接排，重排用
   `0.5·norm(local)+0.5·norm(rel)`，好感在重排里只影响一半权重。是否要把好感也抬到
   `combined` 层，需要真机观察后再定。
4. **C2 泄漏**（半公开场地 470 条私密来源记录）是 `dryrun-core-e2e` 里 pre-existing 的失败，
   与本轮无关，另案。
