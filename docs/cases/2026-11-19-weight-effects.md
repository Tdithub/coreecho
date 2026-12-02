# Case：存储权重三效应 —— 情绪饱和 / 峰终 / 间隔重复

> 大纲 `emotion_memory_system v4` §4.1 / §4.2 / §4.4。P5。

## 现象

- 用户看到什么：记忆权重 W0 = base + α·I + β·A + γ·R + δ·L 是**一次性**算出来的，缺三个大纲里、能让人味更足的「权重动态」：
  1. **情绪饱和**：同一类情绪连着来十几条（比如连着开心 / 连着生气），每条都吃满权重，情绪会「淹没」检索 —— 少一个「见怪不怪」的衰减。
  2. **峰终**：一条记忆被反复重新体会（emotionHistory 多版）时，它的「峰值强度」和「最近感受」没参与定权重。
  3. **间隔重复**：隔了很久才又被想起的记忆，和天天被想起的记忆，回冲一样 —— 少一个「隔得越久、再想起来越加分」的间隔项。
- 影响面：不丢数据、不动已有记录；纯新增三个「W0 之上小幅修正」的引导项，全部默认关，零线上行为变化。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 0.2.1-rc 系 |
| CoreEcho 版本 | 0.8.9（feat/emotion-memory 工作树） |
| 安装方式 | git 工作树（沙盒） |
| 其它相关版本 | node >= 22.13.0 |

## 根因

- 代码位置：`src/memory-card.js` 的 `computeWeight0` 只实现 §4.1 的线性项，没有 `e^(−η·n_same)`；§4.2 峰终、§4.4 间隔整条缺失。§4.3 检索回冲后来单独做了（见 [2026-11-19-recharge.md](2026-11-19-recharge.md)；原来误标在 `recallBoost` 的死参数也在那次删掉了）。
- 为什么之前没做：这三个是设计文档 §4 里「权重动态」的最后三块，落在 P1-P4 之后；峰终尤其需要「一串情绪采样」，之前没有 —— P1 的 `emotionHistory`（每重判推一版）补齐后才有可挂载点。

## 完整逻辑（给用户看的那一遍）

- **三条映射（如实说明）**：
  - **情绪饱和** `e^(−η·n_same)`：直接照搬。入库时数「近 `sameWindowH` 小时内、同 `eLabel` 的已有记录」得 n_same，新记录权重乘 `e^(−η·n_same)`。η 越大压得越狠，默认 0.5。
  - **间隔重复** `r_f·(1−W/W_MAX)·(1−e^(−Δt/τ))`：照搬。被检索命中时，Δt = 距上次命中（`lastReviewedAt`）的天数，隔得越久回冲越大，但 `(1−W/W_MAX)` 让高权重记忆越接近饱和、越加不动。默认 r_f=0.05、τ=3 天、W_MAX=10。
  - **峰终** `δ·I_peak + ε·I_end`：设计文档里这是「事件分段」的产物（一个情节多事件取峰/尾）；CoreEcho 是「一条消息 = 一条记忆」、没有情节聚合。最接近的「一串情绪采样」就是 `emotionHistory`（每次重判推一版），所以这里用 **emotionHistory 的峰值 + 最近值**，语义从「情节的峰/尾」平移成「这条记忆被反复重新体会的峰/尾」。少于 2 版返回 0。
- **机制**：三个都是**纯函数、零 IO、默认关**，只在 `enabled === true` 时对 `record.weight` 做小幅加减，封顶 `W_MAX=10`；不动 importance、不动 clarity、不碰检索偏置（V 的符号）。
- **爆炸半径**：1 进程（插件侧）× 3 个既有 hook（`addMemoryRecord` 入库 / `touchMemories` 命中 / `refineEmotionWeights` 重判）× 默认关 = 0 分；不碰密钥、不花钱、不删数据、不加新记录字段（都是瞬时修正，不落盘）。
- **取舍**：三个效应都选「纯函数 + 默认关 + 在既有 hook 里瞬时修正」，而不是「新增一套状态机」——因为它们的输入（n_same、emotionHistory、lastReviewedAt）都已在卡上，不需要新状态；峰终没有硬造「事件分段」这一大块（那是另一个特性，收益未证、先不做），而是诚实落到 emotionHistory 上。
- **生效与重启**：改 `src/*.js` 需重启 DSH（插件侧）+ 重启桥接；三个开关默认关，开了才生效。

## 修法

- 改了什么：
  - 新增 `src/weight-effects.js`（纯函数零 IO）：`DEFAULT_SATIATION`（enabled:false / eta:0.5 / sameWindowH:24）、`DEFAULT_PEAK_END`（enabled:false / deltaPeak:0.3 / epsEnd:0.2）、`DEFAULT_SPACING`（enabled:false / rF:0.05 / tauSp:3.0）、`W_MAX=10`，以及 `normalizeSatiation` / `normalizePeakEnd` / `normalizeSpacing` / `satiationFactor` / `peakEndBoost` / `spacingBoost`。
  - `src/memory-card.js` 接线 6 处（均 `[localpatch:weight-effects]`）：import、DEFAULT `emotionWeight` 加 `satiation/peakEnd/spacing`、`normalizeEmotionWeight` 白名单加三键、`addMemoryRecord` 入库后算 n_same 乘饱和因子、`touchMemories` 命中后按 Δt 加间隔回冲、`refineEmotionWeights` 重判后按 emotionHistory 加峰终加成。
  - 新增 `scripts/test-weight-effects.mjs`（16 用例）+ 注册进 `scripts/test-audit.mjs`。
- 为什么选这个方案：三个效应的输入都已存在，不需要新记录字段（避开 `normalizeRecord` 白名单往返抹字段的坑）；纯函数可离线单测；默认关守「可见行为变化交给配置开关」的一贯约定。
- 回滚方式：`git revert` 本次提交；关掉三个开关（默认关）即零行为变化。

## 验证

- 自动化：`scripts/test-weight-effects.mjs` **16/16**；`scripts/test-memory-card-wiring.mjs` **OK**；`scripts/test-memory-card.mjs` **25/27**（2 失败 = 基线既有「清晰度目标」「/最初第五天/」）；`npm run test:audit` **160/168**（8 失败全部 pre-existing：token-economy / memory-card×2 / memory-sharing / stickers / voice-route / core-rev-sync / session-rollover / release-manifest，**本次零新增**）。
- 没验证到的部分（老实写）：**未端到端**——没拿真 803 条线上记录跑三个效应看 n_same 分布、峰终加成量级、间隔回冲量级合不合适；三个开关默认关，线上开关还没开过。

## 遗留 / 后续

- 需要补的测试：真数据 dry-run（像 `dryrun-metacognition.mjs` 那样，只读跑一遍算 n_same / 峰终 / 间隔的分布，看系数要不要调）。
- 需要改的文档：ROADMAP §5 路线表补一条 P5。
- **设计文档口径提醒**：峰终（§4.2）在文档里依赖「事件分段」（§14.1，一个情节多事件取峰/尾）。CoreEcho 是单消息单记录，没有情节聚合；本次用 emotionHistory 做近似。若要「真·峰终」，需先做事件分段（把一段连续对话聚成一个情节）——那是独立特性，收益未证，暂不做。
