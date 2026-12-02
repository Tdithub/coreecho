# 默认值回设计稿（spec-sync）· 2026-12-01

## 1. 背景与口径

用户 m00224 定了两条：**① 除 W 值外，一律以设计稿为准；② 要改造不是小修。**

这条先说清楚"为什么会有这篇"：CoreEcho 的参数默认值是**几十次迭代里一次次手调**出来的，调的时候都对着当时的设计稿版本；设计稿后来走到 v50，v30（每晚校准）、v33（正性记忆保护/闪光灯收敛）都改过参数，**代码没人回头改**。于是"代码默认"和"设计稿"分叉了，而且分叉得很安静——没有任何测试会因为一个常量停在旧值而报红。

最刺眼的例子：睡眠巩固的 `sleepEmoDecay` 停在 `0.05`，设计稿 v30 已经改成 `0.002`。差 25 倍意味着：旧值下一条高情绪记忆睡一年，情绪强度会被剥到 `(1−0.05)^365 ≈ 7e-9`，等于"睡一觉就失忆"；设计稿要的是"睡一年还剩 0.48"。同一份记忆，白天按 `λ0=0.01` 淡、夜里按 `0.02` 淡，两个半衰期打架——**而这两条都"跑得通"，测试也全绿，只是行为不是设计稿要的那个。**

所以这一刀不是调参，是**把默认值的单一来源找回来**。

## 2. 对账方法（可复现）

临时脚本放在 `emotion-memory-import/`（不入库，怕污染 scripts/ 的 audit 名单）：

| 脚本 | 作用 |
| --- | --- |
| `extract-py.py` | 从 `系统规格/emotion_memory_system.py` 提常量（`含`字符串/数字），产出 100 条 |
| `dump-defaults.mjs` | `import core/index.js`，把各模块 DEFAULT_* 打平成 465 个数值叶子（带路径） |
| `compare.mjs` | 按常量名归一对账，产出 `spec-drift.json` |

坑（写进脚本注释了）：PowerShell 的 `>` 重定向在 5.1 下会写成 UTF-16/BOM，`compare.mjs` 读 JSON 前必须 `replace(/^\uFEFF/,'')`；`[IO.File]::ReadAllText` 的相对路径按 workspace 解析而不是当前目录，要么给绝对路径，要么用 edit 工具读。

对账结果：**45 组同名常量，41 条一致，4 条 DIFF。**

## 3. 四条 DIFF 及处置

| 常量 | 设计稿 | 代码 | 处置 |
| --- | --- | --- | --- |
| `SLEEP_EMO_DECAY` | `0.002` | `0.05` | **改回 0.002**（v30 每晚校准） |
| `FLASH_DECAY_FACTOR` | `0.5` | `0.3` | **改回 0.5**（v33 闪光灯收敛，两条衰减路径同值） |
| `LAMBDA0`（consolidation） | `0.02` | `0.02` | **改为 `DEFAULT_FORGETTING_CONFIG.lambda0`**（单一来源，落到用户拍板的 0.01） |
| `MOOD_GAIN` | `5.0` | `0.3` | **不动**，量纲不同 |

三条改、一条不改，理由分别是：

- **`SLEEP_EMO_DECAY`**：设计稿 `情绪加权记忆与遗忘系统-设计文稿.md:710` 原文「每晚校准（v30）：REPLAY_BOOST 0.3→0.01、**SLEEP_EMO_DECAY 0.05→0.002**」。代码停在 0.05 是 v26 的值没跟上。
- **`FLASH_DECAY_FACTOR`**：同文 `:599`「**FLASH_DECAY_FACTOR 0.3→0.5**」，配套「闪光灯不再近乎永生」。代码两处（forgetting / consolidation）都停在 0.3。这两处**必须同值**，否则同一条闪光灯记忆白天夜里两个 λ。
- **`LAMBDA0`**：这里有个更隐蔽的 bug——`core/memory-consolidation.js` 自己写了个 `lambda0: 0.02`，而用户 m07818 已经把遗忘侧改成 `0.01`。于是**晚上巩固时按 0.02 淡、白天按 0.01 淡**，同一条记忆两个半衰期。设计稿的 0.02 是"用户修改前"的祖先值，用户拍板优先。改法是让它 `import { DEFAULT_FORGETTING_CONFIG }` 后 `lambda0: DEFAULT_FORGETTING_CONFIG.lambda0`——从此只有一处定义。
- **`MOOD_GAIN`**：设计稿 `5.0` 是对 logit 加的固定偏置；代码的 `retrieval.moodGain = 0.3` 是 `0..1` 的强度比例（乘在 mood score 上）。**同名不同义，硬对齐会直接把量级搞错 16 倍。** 这条挂"待语义对齐"，不在这刀里动。

## 4. 顺手带上的一条：G_LABEL 收敛（v33）

对账时发现 `LABEL_G` 也停在 v2x：`calm 1.1 / joy 1.0 / fear 0.6 / disgust 1.2`，设计稿 v33 已收敛成 `joy 0.9 / calm 1.0 / anger 0.9 / sadness 0.8 / fear 0.7 / disgust 1.1 / surprise 1.0`（原文 `:599`「G_LABEL 收敛（joy 0.9/calm 1.0/fear 0.7）」）。

影响：v33 的意思是**正性记忆不再比中性忘得快**——旧值 joy 1.0 + λ 公式下快乐记忆的 λ 反而更小？不,旧值 joy 1.0 与 calm 1.1 相当,新值 joy 0.9 才是真"保护快乐"。顺带把中文别名档（约定/冲突/正面/负面…）和六粗档一起对齐，否则 `约定`（→calm）仍按 1.1 走，和 `中性` 分了快慢。

## 5. 用户拍板的 W 值：不动，并上锁

用户 m07496「w 接管」定 `forgetting.enabled` 默认 `true`；m07818 把 `λ0` 从 0.02 降到 **0.01**（半衰 ~69 天，而不是 ~35 天）。这两条**与设计稿不同，是故意的**，所以：

- 不在这刀里改；
- 在 `scripts/test-spec-defaults.mjs` 里单独断言，注释写明出处 —— 防止下一次"对齐设计稿"的人把 `λ0` 改回 0.02。

## 6. 改动清单

| 文件 | 改了什么 |
| --- | --- |
| `core/forgetting-curve.js` | `LABEL_G` 七细标签 + 中文别名 + 六粗档改 v33 值；`flashDecayFactor` 0.3→0.5 |
| `core/memory-consolidation.js` | `import { W_MAX, DEFAULT_FORGETTING_CONFIG }`；`flashDecayFactor`→0.5；`sleepEmoDecay`→0.002；`lambda0` 继承 forgetting |
| `scripts/test-forgetting-curve.mjs` | 跟着改期望值；λ 公式里 `约定 > 中性` 改为 `===`（v33 收敛后同速） |
| `scripts/test-memory-consolidation.mjs` | 闪光 ×0.5、低 W 衰减 ×0.99、情绪剥离 ×0.998、效价/唤醒按 0.998 算 |
| `scripts/test-spec-defaults.mjs` | **新增**：内嵌 SPEC 表 + USER_LOCKED 表，6 个断言锁住"设计稿现值"和"用户拍板值" |
| `scripts/test-audit.mjs` | 把新测试挂进名单（186 → 187） |

## 7. 验证

```
node scripts/test-spec-defaults.mjs        # 6/6
node scripts/test-forgetting-curve.mjs     # 31/31
node scripts/test-memory-consolidation.mjs # 75 assertions OK
node scripts/test-memory-card.mjs          # 62/62
node scripts/test-core-line.mjs            # 14/14
node scripts/test-recall-purpose.mjs       # 12/12
node scripts/test-mind-model.mjs           # 20/20
node scripts/test-liking.mjs               # 34/34
node scripts/test-core-boundary.mjs        # exit 0（22 文件 / 25 模块 / rev 单值）
node scripts/test-core-rev-sync.mjs        # exit 0
node scripts/test-core-wiring.mjs          # OK
```

## 8. 遗留（下一刀）

1. **44 个设计稿常量在 core 里根本没有同名叶子**：`KAPPA_CTX`（代码 `retrieval.kappa = 0`，疑默认关）、`THETA_CONS`、`DIV`、`KAPPA_I`、`PRIMACY_*`、`KAPPA_REC`、`TAU_REC`、`FAM_THETA`、`RIF_DECAY`、`SALIENCE_THETA`、`W_ATTN_*`、`LEAP_*`、`ATTN_THETA`… 这些要么是别名，要么是没实现。**没有对账就不能说"core 实现了设计稿"**——这正是"改造"的第一步要补的地图。
2. `MOOD_GAIN` 量纲问题（5.0 logit 偏置 vs 0.3 强度比）——需要先定语义再谈取值。
3. audit 20 条存量红不变（`test-memory-card-wiring` 等断言打空，真源已搬 `core/`），不是这刀引入的。

## 9. 回滚

单提交、纯常量 + 测试，无状态迁移；`git revert <sha>` 即回到旧默认值（行为变化只影响新记录）。
