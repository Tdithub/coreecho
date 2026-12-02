# 100 天记忆流模拟：记忆复活回路缺失 / 伪命中刷年龄 / 抬尸写点 / 淘汰顺序 / 渲染写盘

## 现象

- 用户看到什么（原话尽量保留）：用户要求「通过设计稿来对 CoreEcho 记忆系统做一个模拟 100 天记忆流测试，找出错误并修复」。
- 复现步骤：
  - `node scripts/sim-100days.mjs`（默认 100 天，`SIM_DAYS=400` 拉长）；
  - `node scripts/sim-full-subsystems.mjs`（400 天，satiation/peakEnd/spacing/consolidation/assoc/schema/liking/metacognition/sampling/rerank/spontaneity 全开）。
  - 长跑（≥165 天）后出现两类报错：`REVIVED-BUT-FORGOTTEN: forgotten but weight 0.242`、`save/load mismatch`（每 10 天一次）。
- 影响面：只影响记忆卡的状态正确性与可解释性，不丢数据、不阻塞桥接。
  - 记忆复活回路缺失：已遗忘的记录被检索回冲抬回 W=0.24 却仍是 `forgetState='forgotten'`，此后既不衰减也不再被检索，永远删不掉，白占 `maxRecords` 名额。
  - 渲染写盘：`saveMemoryCardOutputs` 写盘后又被后续渲染改写权重，盘上值 ≠ 内存值；下一轮 load 会把「未落盘的那次改写」丢掉，表现为权重每次维护被无声压一档。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH 当前版 |
| CoreEcho 版本 | v22（`package.json` 版本待发布） |
| 安装方式 | junction（`~/.dsh/plugins/coreecho` → `C:\Users\Muxi\coreecho\plugins\coreecho`） |
| 其它相关版本 | 设计稿 v25：`情绪加权记忆与遗忘系统-设计文稿(3).md`、`emotion_memory_system(4).py` |

## 根因

五处独立缺陷，全部在 `src/memory-card.js`（λ₀ 一处在 `src/forgetting-curve.js`）：

1. **记忆复活回路缺失（§4.3 状态机缺回路）** `touchMemories`（`src/memory-card.js:2729`）的检索回冲 `rechargeWeight` 把 W 从 0.043 抬到 0.242（越过 θ1=0.1），但**不改 `forgetState`**；`refreshForgetting` 此后跳过 `forgotten` 记录（`:3199`）→ 该记录既不衰减也不再参与检索，永远滞留在 forgotten。设计稿 L203 明确要求「检索回冲 W≥θ1 → 回到 active」。
2. **伪命中刷新年龄** `record.lastSeenAt = iso(now)` 写在 6h hit-cooldown 判定**之前**，被冷却挡掉的命中也会把 `ageDays` 清零 → 遗忘链路永远看不到「很久没被真正提起」。
3. **三处抬尸写点** `refreshEmotionFade`（`:3049` 附近）、`refreshAffectWeights`（`:2877`）、`refineEmotionWeights`（`:4865`）都会用 `computeWeight0` 重算 W，把 `forgotten` 记录抬回 0.2+，但状态机不变。
4. **容量淘汰顺序（§4.5）** `addMemoryRecord` 尾部淘汰只按 `importance` 升序 → 高重要度的 `forgotten` 墓碑稳占名额，反而挤掉还活着的低重要度记忆。
5. **渲染有写盘副作用（save/load mismatch）** `renderMemoryCard`（`:4063`）名为渲染实为写存储：`:4332` RIF 压制 `rec.weight = Math.round(wNew*1000)/1000`（`cfg.consolidation?.enabled===true` 时）、`:4357` 共检索 Hebbian `rec.assoc = next`（`assocOut.enabled===true` 时）。而 `saveMemoryCardOutputs`（`:4623`）一次写盘渲染 N+5 次，且旧代码把 `status: memoryCardStatus(card, cfg, now)` 放在 `writeTextAtomic(paths.json, ...)` **之后** → 最后一次渲染改完权重时盘上已写死旧值。
   - 次生问题更严重：维护是每分钟一跳（`plugins/coreecho/lib/memory-card.js:58` `TICK_MS = 60 * 1000`），RIF 每次乘 `(1−0.1·sim)`（`RIF_DECAY=0.1`、`RIF_THETA=0.5`），最高 5%/次 → 开 consolidation 时每分钟叠加压制，权重被压没。
6. **λ₀ 默认值与设计稿不符** `DEFAULT_FORGETTING_CONFIG.lambda0` 曾是 0.005（2026-11-19 为「真实 W 均值 1.37 一年不掉档」而下调），设计稿 §4.5 原值 0.02。线上 `~/.dsh/surfcore/config.json` 一直是 0.02，只有代码默认是 0.005，属两套口径。用户 2026-11-23 拍板「按设计稿为准」。

为什么之前没发现：所有测试都是短程（30 天）且 `forgetting.enabled`/`consolidation.enabled` 默认关，状态机从未真正跑到 fading/forgotten；渲染纯度问题只在「多子系统叠加 + 跨天」才显形。

## 完整逻辑（给用户看的那一遍）

- **链路**：`plugins/coreecho/index.js` 起 `startMemoryCardTimer`（每分钟）→ `maintainMemoryCard`（`src/memory-card.js`）→ 各 refresh 阶段 → `saveMemoryCardOutputs` 写 `memory-card.json` + 各平台渲染块。检索侧 `touchMemories` 由桥接在真实对话命中时调用。
- **机制**：记忆卡是「一个 JSON 卡 + 若干渲染文件」，卡是唯一真源。状态机 `active →(W<θ1) fading →(W<θ2 连续 mFade 步) forgotten`，只有 `refreshForgetting` 一个推进器；其它阶段（情绪淡去、好感重算、精修、检索回冲）都能写 W，但只有推进器能改状态 → 只要有一处写 W 而不通知状态机，就会产生「W 与状态不一致」的记录。渲染函数被复用为「算状态」的工具，导致纯读路径也写了存储。
- **爆炸半径**：单进程 × 单读者（桥接注入 + HTTP `/api/memory-card`）× 静默（残留记录只占名额、渲染写盘只让权重缓慢偏低，都无报错）= 3 × 2 × 3 = 18 分。不碰用户数据/密钥、不花钱。
- **取舍**：
  - 记忆复活：A「回冲后允许复活」（设计稿原意，选此）；B「回冲对 forgotten 直接跳过」（简单，但违背 §4.3 且让「被重新提起」永远救不回记忆）。
  - 抬尸写点：A「三处加 forgotten 守卫」（选此，最小改动）；B「抽出统一的 `writeWeight()` 由它维护状态机」（更彻底但改动面大，留作后续）。
  - 渲染纯度：A「加 `learn` 开关，写盘路径一律 false，另设每日一次的结算点」（选此）；B「把 RIF/Hebbian 结算从渲染里彻底拆成独立函数」（正确但这次改动面大）。
  - λ₀：按用户拍板取设计稿 0.02，保留配置可下调。
- **生效与重启**：`src/` 是进程内代码，需重启 DSH 宿主进程才生效；本次未重启。

## 修法

关键片段（`src/memory-card.js`）：

```js
// 1. 回冲后复活（touchMemories）
if (record.forgetState === 'forgotten' || record.forgetState === 'fading') {
  const theta1 = clamp(Number(fcfg.theta1) || 0.1, 0.001, W_MAX);
  if ((Number(record.weight) || 0) >= theta1) { record.forgetState = 'active'; record.fadeStreak = 0; }
}

// 2. lastSeenAt 移到冷却 continue 之后

// 3. 三处抬尸点统一守卫
if (record.forgetState === 'forgotten') continue;

// 4. 容量淘汰按状态分层
const stateRank = (r) => (r.forgetState === 'forgotten' || r.clarity === 'forgotten') ? 0 : (r.forgetState === 'fading' ? 1 : 2);
list.sort((a, b) => (stateRank(a) - stateRank(b)) || (importance(a) - importance(b)) || (a.createdAt - b.createdAt));

// 5. 渲染纯化
const learn = options.learn === true;
// RIF:  cfg.consolidation?.enabled === true && learn
// assoc: assocOut.enabled === true && learn
// saveMemoryCardOutputs / memoryCardStatus 内所有渲染传 learn: false
// status 计算挪到 writeTextAtomic 之前
// maintainMemoryCard 内每日一次：renderMemoryCard(..., { learn: true }) + card.lastRetrievalLearnDate = todayKey(now)
```

```js
// 6. src/forgetting-curve.js
lambda0: 0.02,  // 设计稿 §4.5 原值（2026-11-23 用户拍板按设计稿为准）
```

为什么选这个方案：五处都是「最小手术」——不动数据格式、不加新阶段，只在已有写点补状态机通知/守卫；渲染纯化用开关而不是重构，避免一次性动 RIF 与 Hebbian 的结算时序。

回滚方式：`git revert` 对应提交；λ₀ 可在配置里写 `memoryCard.forgetting.lambda0: 0.005` 而不改代码。

## 验证

- 自动化：
  - `node scripts/test-memory-card.mjs` → **55/55 pass**（新增两条：`§4.3 状态机回路：遗忘记录被重新提起必须复活`、`§4.5 容量淘汰：已遗忘的墓碑必须先出局`，另有 `§17.3 渲染必须纯：落盘后的内存卡与盘上数据必须一致`）。
  - `node scripts/test-forgetting-curve.mjs` → 28/28；20 个记忆相关测试文件全过（affect / emotion-fade / liking / associative-network / schema / metacognition / predict-affect / weight-effects / recall-rerank / recall-sampling / spontaneity / memory-consolidation / brainline / forgetting-shadow 等）。
- 长跑：
  - `sim-100days.mjs` 400 天：入库 934、卡内 600、`{"active":491,"fading":16,"forgotten":93}`、W min 0.043 / median 1.093 / max 9.812、负权重 0、pinned=1、**无不变式违例**。
  - `sim-full-subsystems.mjs` 400 天：`{"active":58,"fading":22,"forgotten":520}`、**issues 0**（修复前 39）。
  - 60 次一分钟一跳：权重零漂移（渲染纯化后）。
- 失败路径：`§17.3` 断言「连渲 3 次 + 重复 save + load 三层一致」，若哪天有人再往渲染里加写回，这条会立刻红。
- 没验证到的部分：真实线上卡（2000 条）只做了副本演练，未重启进程实测；`fading→forgotten` 在 100 天短程里不可达（需 ≥120 天且关闭检索回冲），只靠 400 天模拟覆盖。

## 遗留 / 后续

- 需要补的测试：`fading→forgotten→删除` 全链路（当前 forgotten 只是不参与检索与渲染，靠容量淘汰清出）；RIF/Hebbian 从渲染函数彻底拆出后的等价性测试。
- 需要改的文档：设计稿对照表补「λ₀ 默认 0.02」一行；`docs/HANDOFF.md` 待更新（本次未改）。
- 已知非 bug：400 天全子系统下 600 条中 520 条 `forgotten` 是「λ₀=0.02 死亡快于入库 + maxRecords 只在超容量时淘汰」的必然结果，淘汰顺序修好后超容量先踢墓碑。
- 与本次无关的既有失败：`test-memory-card-act.mjs`（查 `plugins/coreecho/lib/client.js` 文案 `"✓ 已更新"`）、`test-memory-card-wiring.mjs`（期望 `startMemoryCardTimer({ log, callBridge })`，实际已带 `onIngested: brainlineHost.observe`，见 `plugins/coreecho/index.js:723`）。
