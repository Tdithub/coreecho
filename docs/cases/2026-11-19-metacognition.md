# 元认知：知识来源 + 置信度（记忆「多可信」的第一层）

> 按 `_TEMPLATE.md` 写的 case 记录。对应设计文档：`@C:\Users\Muxi\Downloads\emotion_memory_system(1).py` 的 **§10 元认知**（source + confidence）。

## 现象

- 设计文档（情绪记忆系统 v4 大纲）的 §10 明确要求：每条记忆带一个「知识来源」（亲历 experience / 推断 inference / 转述 social / 图式 schema）+ 一个「置信度」confidence，检索时按 `W × confidence` 加权，成功检索 +0.05 封顶 1.0。
- 现有 `src/memory-card.js` 的「情绪加权」子系统已经移植了大纲 §3（情绪三维）+ §4（存储权重 W + 检索回冲），但 **§10 元认知整段缺失**：所有记忆默认「一样可信」，转述的八卦和亲历的事实检索时平起平坐。
- 影响面：只影响「读」（检索排序）和「写」（每条新记录多存 2 个字段），**不丢数据、不碰密钥、不花钱**。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 桌面端（本机） |
| CoreEcho 版本 | 0.8.9（`feat/emotion-memory` 工作树，HEAD `f8c4902`） |
| 安装方式 | git（仓库 `C:\Users\Muxi\coreecho` + 沙盒工作树 `C:\Users\Muxi\coreecho-emotion-memory`） |
| 其它相关版本 | Node 24 |

## 根因

- 代码位置：`src/memory-card.js`。情绪加权是**增量移植**（`[localpatch:emotion-weight]` 等标记），每段只按大纲对应小节落一截；§10 是最后一层「元认知」，还没轮到。
- 关键设计冲突（第一次调研时踩到）：现有 record 已经有 `source` 字段，但它是**入库来源**（`qq` / `bili` / `pet` / `system`），不是大纲 §10 的**知识来源**。所以新字段不能叫 `source`，改用 `knowledgeSource` + `confidence` 两个独立字段，避免语义碰撞。

## 完整逻辑（给用户看的那一遍）

- **链路**：`makeRecord`（入库，纯规则分类 + 查表定置信度初值）→ `normalizeRecord`（存盘往返白名单，旧记录缺字段兜底）→ `renderMemoryCard` 的 `scoreOf`（检索排序乘 confidence）→ `touchMemories`（被重新提起 = 置信度回冲）。
- **机制**：
  - 来源分类是**纯规则**（正则），只认最明显的转述/推断标记词，宁漏勿错：`听说/据说/跟我说/转述/他说…` → `social`（0.4）；`我猜/我估计/八成是…` → `inference`（0.6）；其余 → `experience`（0.9）。`schema`（0.8）留给 P4 图式层，入库分类器暂不产出。
  - 置信度初值按来源查表，成功检索 `+confBoost`（默认 0.05）封顶 `confMax`（默认 1.0）。
- **爆炸半径**：纯函数 × 零 IO × 报错=1。`metacognition.enabled:false`（默认）时**检索排名 / 回冲完全不变**；唯一可观察变化是「新记录多存 2 个字段」「旧记录下次 load-save 补齐 `confidence:0.9`」（加性、无害）。
- **取舍**：
  - A 来源字段复用 `source` → 否决（已被入库来源占用，复用会语义漂移、污染老逻辑）。
  - B 用本地/云端模型判来源 → 否决（每轮多一次模型调用，与「本地规则层」定位冲突；来源判定比情绪更结构化，正则够用）。
  - C 分类只在 enabled 时才做、才存 → 否决（字段是「地面真值」，应在每条记录上就位；把「用起来」和「存下来」解耦，开配置时不用等新记录慢慢攒）。
  - D 旧记录缺 confidence 时默认 0 → 否决（会把全部历史记录压到检索底部，破坏现有排名）；默认 0.9（=experience）＝旧记录均匀缩放、不改相对顺序。
- **生效与重启**：`src/metacognition.js` / `src/memory-card.js` 是代码，改完要重启 DSH（插件侧）才生效；配置 `memoryCard.metacognition.enabled` 走 `normalizeMemoryCardConfig`，改配置同样要读进插件进程。

## 修法

- 新增 `src/metacognition.js`（纯模块）：导出 `METACOGNITION_VERSION` / `KNOWLEDGE_SOURCES` / `DEFAULT_SOURCE_CONF` / `classifyKnowledgeSource` / `sourceConfidence` / `applyConfidenceBoost`。
- `src/memory-card.js` 接线 7 处：
  1. `import { classifyKnowledgeSource, sourceConfidence, applyConfidenceBoost, DEFAULT_SOURCE_CONF, KNOWLEDGE_SOURCES }`（`:36`，紧跟 `normalizeMemoryRouteConfig` import）；
  2. `DEFAULT_MEMORY_CARD_CONFIG` 加 `metacognition: Object.freeze({ enabled:false, sourceConf:DEFAULT_SOURCE_CONF, confBoost:0.05, confMax:1.0 })`（`memoryRoute` 之后）；
  3. `normalizeMemoryCardConfig` 白名单加 `metacognition: normalizeMetacognition(raw.metacognition)`（`rerank` 之后）——**漏进白名单就永远读默认值**；
  4. 新增 `normalizeMetacognition(input)`（`normalizeRerankConfig` 之后，`normalizeRetrieval` 之前）；
  5. `normalizeRecord` 白名单加 `knowledgeSource` + `confidence`（`suppression` 之后）——**漏加会在 load→save 往返被抹掉**；
  6. `makeRecord` return 前算 `knowledgeSource` + `confidence`，return 对象在 `affectL: 0,` 之后落这两个字段；
  7. `renderMemoryCard` 的 `scoreOf` 乘 `(mcOut.enabled ? clamp(confidence||1,0,1) : 1)`；`touchMemories` 改签名 `(card, text, now, config)`、命中后按 `mc.enabled` 回冲，4 个调用点传 `cfg`。
- 回滚方式：`memoryCard.metacognition.enabled=false`（默认即关，零行为变化）；或 `git revert` 本段提交。

## 验证

- 自动化：`node scripts/test-metacognition.mjs` **16/16**（版本/枚举、来源分类正反例、置信度映射 + 越界钳制、回冲加幅封顶、`normalizeMetacognition` 默认关 + 单键覆盖）。
- 回归：`node scripts/test-memory-card-wiring.mjs` **OK**；`node scripts/test-memory-card.mjs` **25/27**（2 个失败与改动前基线逐项一致，非本次引入）；`node scripts/test-memory-sharing.mjs` 失败同基线（`记忆必须带来源群名+ID`，与本次无关）。
- `npm run test:audit` **156/164**：8 个失败逐一与改动前基线核对，全部为既有失败（token-economy / memory-card×2 / memory-sharing / stickers / voice-route / core-rev-sync / session-rollover / release-manifest），**无新增失败**。
- 没验证到的部分（老实写）：**没在真实 QQ 唤醒路径里端到端跑过**（要重启 DSH 插件侧 + 真发消息，观察检索注入有没有因 confidence 改变排序）；分类词表是第一版启发式，没拿真实 inbox 做 dry-run 收紧。

## 修订（11-19 二次，按「亲历情绪是核心」原则）

- **触发**：主人拍板「A+B 折中」= 来源分类**既弱化、也收窄**。设计原则（主人原话）：情绪的核心是**亲历**（她真的经历过、感受过），不是算出来的数；数据是**引导（prior）不是锁（determinism）**，情绪值（I/A/V/R/C、weight）是帮她回忆感受的索引，不该把她钉死在坐标上；人味优先于程序模拟。
- **第一次版本的问题**：`social=0.4` 把「听说」这类记忆的置信度砍到一半以下，但「听说」的那一刻她**亲历了「听」**，那份担心/感受是真的、活的。同时词表里 `跟我说|跟我讲|告诉我|他说|她说` 在 CoreEcho 语境里是**主人直接对她说**＝亲历，不是转述——真数据 dry-run 803 条里 8 条 social 有 **7 条是这类误判**（唯一正确是「听说 snowluma 跑路了」）。
- **这次改了什么**（`src/metacognition.js`，`METACOGNITION_VERSION` 1→2）：
  1. `DEFAULT_SOURCE_CONF` 弱化：`{experience:0.9, inference:0.85, social:0.8, schema:0.9}`（原 `0.9/0.6/0.4/0.8`）。social 从 0.4→0.8、inference 0.6→0.85、schema 0.8→0.9，**0.8~0.9 窄带**＝来源只给「很轻的提示」，几乎不碰情绪权重。
  2. `REPORTING_RE` 收窄：`/听说|据说|传闻|八卦|转述|透露|他们讲|他们说|有人讲/`，删掉 `跟我说|跟我讲|告诉我|他说|她说`。
  3. `classifyKnowledgeSource` 顶部加 `if (kind === 'event') return 'experience';`——事件日志是她亲历过的事，哪怕文本含「听说」也是她亲耳听到的，一律算亲历。
- **不用动的地方**：`memory-card.js` 里 `metacognition.sourceConf` 引用 import 的 `DEFAULT_SOURCE_CONF`，自动跟随新值；`normalizeRecord` 的 confidence 兜底 `0.9` 不变（旧记录不降权）。
- **验证**：`node scripts/test-metacognition.mjs` **18/18**（新增「跟我说/告诉我=亲历」「kind=event 一律亲历」两条用例）；`test-memory-card-wiring` OK；`test-memory-card` 25/27（2 失败＝基线既有，非本次引入）。

## 修订（11-19 三次，主人「旁侧加一个 主人/他」）

- **触发**：主人对词表问题拍板「修，旁侧加一个，主人/他」＝把「主人（他）」从「泛泛经历」里**单拎成一个最高置信度的来源**，而不是让它掉进 generic experience 或误判成 social。
- **为什么对**：真数据里她记忆的**主体 790/803 条就是主人（土豆）对她说的话**（`kind=owner`），事件日志只有 11 条。主人的话是她「亲历情绪」的最高浓度来源，单独标记才对得上「亲历是核心」。
- **这次改了什么**（`METACOGNITION_VERSION` 2→3）：
  1. `KNOWLEDGE_SOURCES` 加 `'owner'`；`DEFAULT_SOURCE_CONF` 加 `owner: 0.95`（最高，高于 experience 0.9）。
  2. 新增 `OWNER_RE = /主人|他说|他跟我说|他跟我讲|他告诉我/`——她记录里的「他」=主人（土豆），「主人说/他说」=主人直接对她说。
  3. `classifyKnowledgeSource` 优先级变为：`kind=owner`（主人语录）→ `kind=event`（事件日志）→ 文本 `OWNER_RE` → 转述词 → 推断词 → 兜底 experience。
  4. `normalizeMetacognition` 的 `sourceConf` 白名单补 `owner` 键（**漏加会被 normalize 丢回默认**）。
- **效果（对 8 条 dry-run 样本）**：`kind=owner` 的「听说 snowluma 跑路了」「没有呀这是你自己告诉我的」→ `owner`（不再是 social）；`kind=event` 的事件日志 → `experience`；只有真正的第三方「听说/他们说」才是 `social`。
- **验证**：`node scripts/test-metacognition.mjs` **20/20**（新增「主人/他说→owner」「kind=owner→owner」两条用例）；`test-memory-card-wiring` OK；`test-memory-card` 25/27（2 失败＝基线既有）。

## 遗留 / 后续

- 需要补的：真数据 dry-run 收紧分类词表（「他说得对」这类「说」字同意语会被误判成转述，已知的轻度误判，需跑真实 inbox 逐条看再收窄，做法同 `memory-route` 的三轮收紧）。
- 待主人拍板：**要不要开 `memoryCard.metacognition.enabled = true`**（默认关，与 `curve.writeClarity` / `quarantine.enabled` / `memoryRoute.enabled` 同款策略）。
- 后续方向（对齐设计文档 P2–P6）：P2 联想网络 §5、P3 情绪字段填满后重开 fading affect §4、P4 图式层 §7（届时 `schema` 来源才有产出）、P5 predict_affect §9、P6 元认知审计日志 §10 的 AUDIT_LOG。
