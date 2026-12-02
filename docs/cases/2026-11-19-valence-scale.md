# 效价幅度跟强度走（大致分）+ 删 recallBoost 死参数

- 日期：2026-11-19
- 分支：`feat/emotion-memory`（沙盒工作树 `C:\Users\Muxi\coreecho-emotion-memory`）
- 状态：已实现、已测、**默认开**（`memoryCard.emotionWeight.valenceScale.enabled = true`）

## 现象 / 背景

分类优先判定（见 [2026-11-19-categorical-judge.md](2026-11-19-categorical-judge.md)）修好了
「中性话被系统性记成微负效价」——模型不再输出连续效价、只报 label，效价查 `LABEL_VALENCE` 表。

但那一步留下一个新毛病：**方向对了、幅度死了**。表里「负面」满格 `Vneg=0.6`、「冲突」`0.8`，
于是「有点不开心」和「非常愤怒」拿到的是同一个满格数，情绪强度 I（模型其实输出了）被晾在一边没用。

用户的原话（m02328）是：「那就不要改数，按当时情境时的感觉给个大致分」——
方向由 label 定、幅度跟着「当时情境的强度感觉」走，而不是死查表满格。

顺带清理一个历史死参数 `emotionWeight.recallBoost`（0.2）：注释标「大纲 4.1 的 r_i」，
但「命中回冲」实际是 §4.3，且这个键从未被任何函数读取（真正的回冲已由
[2026-11-19-recharge.md](2026-11-19-recharge.md) 的 `recharge` 承担）。

## 根因

「方向」和「幅度」被捆在 `LABEL_VALENCE` 一张表里：label 既有语义方向（正/负/冲突…），
又兼任了幅度（0.6/0.8）。要拆开——label 只负责方向与「满格上限」，真实幅度由强度 I 缩放。

## 修法

- **删 `recallBoost`（2 处）**：`DEFAULT_MEMORY_CARD_CONFIG.emotionWeight` 里的键 +
  `normalizeEmotionWeight` 白名单里那行，一并删掉。
- **新增 `emotionWeight.valenceScale = { enabled: true, floor: 0.3 }`**（默认开）。
- **新增 `valenceAmplitude(I, { floor = 0.3 })`**：`amp = floor + (1−floor)·I`，钳 I∈[0,1]、
  钳 floor∈[0,0.9]。floor 越小低强度情绪的幅度越低；`floor=0` 时退化成 `amp=I`（纯跟随强度）。
- **新增 `normalizeValenceScale(input)`** 并挂进 `normalizeEmotionWeight` 白名单。
- **`parseEmotionJudge` 接缩放**：分类命中后 `Vpos = 方向满格 × amp(I)`、`Vneg = 方向满格 × amp(I)`；
  `valenceScale.enabled === false` 时 `amp = 1`（退回满格查表，行为与本次改动前完全一致）。
- **`judgeEmotionWithLocalModel` / `refineEmotionWeights`** 透传 `valenceScale` 配置。

数值效果（floor=0.3）：
- I=0.3 的「日常小情绪」→ amp=0.51 → 正面 `Vpos=0.306`（落在用户要的 0.2~0.4 一带）；
- I=0.7 → amp=0.79 → 正面 `Vpos=0.474`；
- I=1 → amp=1.0 → 满格 `0.6/0.8`（只有最强情绪才到顶）。

## 验证

- `scripts/test-categorical-judge.mjs` **19/19**（新增：幅度跟强度走、关闭缩放退回满格、
  `valenceAmplitude` 端点/单调/自定义 floor/越界钳制、`valenceScale` 白名单默认开）。
- `scripts/test-memory-card.mjs` 36 tests / 34 pass（2 个基线既有失败，非本次引入）。
- `npm run test:audit` **167/175**，8 个失败与改动前完全一致（token-economy / memory-card×2 /
  memory-sharing / stickers / voice-route / core-rev-sync / release-manifest / session-rollover），零新增。

## 遗留

1. `floor = 0.3` 是拍脑袋的默认值，没有真机校准——它决定「日常小情绪的最低幅度」。真机跑一段后要回看：
   是偏「记不住情绪」还是「还是偏满格」，再调。
2. `refineEmotionWeights` 里「分量法判混合」的阈值 `Vpos>=0.3 && Vneg>=0.3` **没跟缩放联动**——
   缩放后双分量变小，这个绝对阈值更难触发，所以「混合情绪」会更依赖模型直接报 `label: 混合`。
   本轮不动（混合本来就该模型明确说），但记一笔防将来困惑。
3. 存量 803 条记录的效价仍是旧口径写的（满格或旧自由数值），不会自动变；只有新入库 / 被重判的
   记录才吃到新口径。要不要全量重判存量另议（重判会改写已落盘情绪字段，按「亲历是核心」需用户点头）。
4. `valenceScale` 默认开（不是「默认关的可选新功能」），因为它只是把已有 I 用起来、不引入新语义；
   若真机发现幅度变太弱，关掉它就能一键退回满格查表，是可逆的。