# 情绪动态衰减（fading affect bias）+ 淡化池状态机对齐

> 按 `_TEMPLATE.md` 写的 case 记录。对应设计文档：`@C:\Users\Muxi\Downloads\emotion_memory_system(1).py` 的 **§4 遗忘层**（fading affect bias + 淡化池状态机）。

## 现象

- 设计文档 §4 的「遗忘层」有两个组件：**淡化池状态机**（活跃 → 淡化池 → 删除，检索回冲能捞回）和 **fading affect bias**（负性情绪比正性消退更快，情绪淡去后记忆失去保护、按基础速率衰减）。
- 现状核查：**淡化池状态机其实已经存在**——CoreEcho 的 `clarity` 五档就是它（`vivid`/`clear`=活跃，`fuzzy`/`trace`=淡化池，`forgotten`=删除归档；`decaySteps`=连续 M 步计数，`touchMemories` 命中升一档=检索回冲）。这一半不用重做，只需对齐说明。
- **缺的只有 fading affect bias**：这条在 11-19 00:15（`4189704`）实现过，00:21（`6ceb806`）被静默撤销（删 391 行、无原因记录）。所以情绪字段 `I/V⁺/V⁻` 现在是「写进去就再也不动」，负性情绪和正性情绪一样顽固，`weight` 里的情绪加成也不会随时间归零。
- 影响面：只影响「情绪字段 + 检索偏置 + weight」的每日微调，**默认关=零线上影响；不丢数据、不碰密钥、不花钱**。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH 桌面端（本机） |
| CoreEcho 版本 | 0.8.9（`feat/emotion-memory` 工作树，HEAD `f8c4902`） |
| 安装方式 | git（仓库 `C:\Users\Muxi\coreecho` + 沙盒工作树 `C:\Users\Muxi\coreecho-emotion-memory`） |
| 其它相关版本 | Node 24 |

## 根因

- 前次实现被撤销的根因（从被删的 case 文档自述还原）：**情绪字段稀疏**——803 条记忆里 736 条是中性、平均 `eIntensity≈0.08`，模型未常驻、规则只打明显情绪。开 fade 时绝大多数记录的情绪项≈0，乘了 rate 也「没东西可衰减」，效果有限。
- 但「效果有限」≠「不能有」：fade 是 §4 明确要求的机制，且**默认关**，等情绪字段填满（`refineEmotionWeights` 把 rule/legacy 记录补判成 model）后即可打开。故本次「恢复实现 + 默认关」，而不是继续缺失。

## 完整逻辑（给用户看的那一遍）

- **速率表（6 粗 label，非设计文档 7 细 label）**：CoreEcho 现有 label 是「正面/约定/中性/混合/负面/冲突」六类，不是大纲的 joy/calm/anger/…，正确适配是沿用这六类而非硬搬七类：

  | label | rate/天 | 语义 |
  | --- | --- | --- |
  | 正面 | 0.003 | 正性消退最慢 |
  | 约定 | 0.004 | |
  | 中性 | 0.006 | |
  | 混合 | 0.006 | |
  | 负面 | 0.010 | 负性消退最快（fading affect bias 核心） |
  | 冲突 | 0.010 | 负性同速 |
  | unknown（认不出） | 0.006 | 兜底 |

- **每天只跑一次**：`card.lastFadeDate` 判断（`todayKey` 精确到天）。停机跨天**不补跑**——情绪衰减是乘性的（`×(1-rate)`），补跑会过度衰减；下次维护自然轮到那天即可。
- **衰减哪些字段**：`eIntensity`（I）、`eValencePos`（V⁺）、`eValenceNeg`（V⁻）三个同步 `×(1-rate)`；净效价 `eValence = V⁺−V⁻` 重算；`weight` 用「衰减后的 I」经 `computeWeight0` 重算（情绪淡去后记忆失去保护，检索偏置也自动随当前 V 变平）。`eArousal` 不衰减（唤醒度是「事情有多刺激」，不随情绪消退）。
- **变化 <0.001 不写**：避免每天都把全卡标成 `changed`、刷 `updatedAt`。
- **淡化池对齐说明（不改代码）**：`clarity` 五档已经是 §4 的状态机——`vivid/clear` 活跃、`fuzzy/trace` 淡化池、`forgotten` 删除；`decaySteps` 计数、命中升档（检索回冲）。fade 与它正交：fade 管「情绪字段随时间的乘性衰减」，clarity 管「记忆本身的保真度分档」，两者互不覆盖。
- **爆炸半径**：纯函数 × 零 IO。`fade.enabled:false`（默认）时 `refreshEmotionFade` 直接返回 `{changed:0,faded:0}`，一个字段都不碰。
- **取舍**：
  - A 恢复 7 细 label 速率表 → 否决（CoreEcho 现有 label 是 6 类，硬搬 7 类会让「joy 0.003 / surprise 0.006」永远用不上）。
  - B 衰减 `eArousal` → 否决（唤醒度是强度信号，不该随情绪消退；且会与 I 共线）。
  - C 停机跨天补跑 → 否决（乘性衰减补跑=指数级过度衰减）。
  - D 开了就改检索排序、默认也开 → 否决（可见行为变化交给配置开关，同 `curve.writeClarity`/`quarantine.enabled`/`memoryRoute.enabled` 策略）。
- **生效与重启**：`src/memory-card.js` 是代码，改完要重启 DSH（插件侧）才生效；`memoryCard.emotionWeight.fade.enabled` 走 `normalizeMemoryCardConfig` 白名单读进插件进程。

## 修法

- `src/memory-card.js` 接线 7 处（从 `4189704` 恢复并适配当前代码，均带 `[localpatch:fading-affect-bias]` 注释）：
  1. `DEFAULT_MEMORY_CARD_CONFIG.emotionWeight` 加 `fade: Object.freeze({ enabled:false, rates:{正面:0.003,约定:0.004,中性:0.006,混合:0.006,负面:0.010,冲突:0.010}, unknown:0.006 })`（`:310`，`delta:0.2` 之后）；
  2. 新增 `export function normalizeEmotionFade(input)`（`:653`，`normalizeEmotionWeight` 之前）——rate 夹 `[0,0.2]`，`rates` 只认默认表已有的 label，未知 key 忽略；
  3. `normalizeEmotionWeight` 返回加 `fade: normalizeEmotionFade(raw.fade)`（`:709`，`mixedThreshold` 之后）；
  4. `createEmptyCard` 加 `lastFadeDate: ''`（`:828`，`lastDecayDate` 之后）；
  5. `refreshQuarantine` 后新增 `export function emotionFadeRate(label, fade)`（`:2466`）+ `export function refreshEmotionFade(card, config, now)`（`:2475`）；
  6. `maintainMemoryCard` 在 `quarantineStamp` 之后、`saveMemoryCardOutputs` 之前加 `const fadeStamp = refreshEmotionFade(card, cfg, now)` + `if (fadeStamp.changed) changed = true`（`:3731-3732`）——必须在注入前，本轮衰减后的 I/V/weight 要影响本轮检索偏置；
  7. `maintainMemoryCard` 返回加 `fade: fadeStamp.faded`（`:3780`，`quarantine` 之后）。
- 测试恢复：`git restore --source=4189704 --worktree -- scripts/test-emotion-fade.mjs`（8 用例，含「关掉时一个字段不碰 / 每天只跑一次 / 负性比正性快 / weight 用当前 I 重算 / maintainMemoryCard 落盘」）。
- `scripts/test-audit.mjs` tests 数组加 `'test-emotion-fade.mjs'`（`test-associative-network.mjs` 之后）。
- 回滚方式：`memoryCard.emotionWeight.fade.enabled=false`（默认即关）；或 `git revert` 本段提交。

## 验证

- 自动化：`node --test scripts/test-emotion-fade.mjs` **8/8**（默认关 / rate 夹取 / rates 只认默认表 label / emotionFadeRate 映射+unknown+空 label / 关掉零触碰 / 每天一次幂等 / 负性比正性淡得快+V⁺/V⁻同步+eValence重算 / weight 用当前 I 重算 / maintainMemoryCard 落盘+同一天不反复写 / 白名单读得到）。
- 回归：`node scripts/test-memory-card-wiring.mjs` **OK**；`node scripts/test-memory-card.mjs` **25/27**（2 个失败与改动前基线逐项一致，非本次引入）。
- `npm run test:audit` **158/166**：8 个失败逐一与改动前基线核对，全部为既有失败（token-economy / memory-card×2 / memory-sharing / stickers / voice-route / core-rev-sync / session-rollover / release-manifest），**无新增失败**（较 P2 基线 157/165 只多了 test-emotion-fade 这 1 个新脚本、且通过）。
- 没验证到的部分（老实写）：**没在真实 QQ 唤醒路径里端到端跑过**（要重启 DSH 插件侧 + 真发消息，观察情绪字段随天数衰减、检索偏置变平）；线上开关仍是 `emotionWeight.fade.enabled` 缺失=默认关，开了之后是否影响检索排序没实测。

## 遗留 / 后续

- 待主人拍板：**要不要开 `memoryCard.emotionWeight.fade.enabled = true`**。我的建议：**现在别开**——情绪字段仍稀疏（803 条 736 条中性、`eIntensity≈0.08`），开了也「没东西可衰减」；等情绪字段填满（`refineEmotionWeights` 常驻补判 + 本地模型常驻）再开，效果才明显。
- 前置依赖：情绪字段填满 = 本地 1.5b 模型常驻（`emotionWeight.refineEnabled` 已有，但模型非长驻）+ 历史 rule/legacy 记录批量补判成 model。
- 后续方向（对齐设计文档 P4–P6）：P4 图式层 §7、P5 情绪饱和/峰终/间隔效应 §3、P6 predict_affect/decide 输出 §9。这些不再缺「机制存在性」，而是缺「接入 + 默认关 + 真数据调参」。
