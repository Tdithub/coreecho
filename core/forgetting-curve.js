/**
 * forgetting-curve.js —— 遗忘曲线（W 连续值驱动 + 淡化池状态机）
 *
 * 来源：情绪记忆系统设计定稿 v4 §4.5（被动衰减）/ §6（主动抑制·干扰·状态机）/ §13.1
 *      （情绪先淡、保护随之下滑）。纯函数、零 IO，宿主把记录字段传进来即可算。
 *
 * [localpatch:forgetting-curve] 与 CoreEcho 现状的关系：
 *   CoreEcho 原来的遗忘走 clarity 五档（vivid/clear/fuzzy/trace/forgotten），实际由
 *   src/segment-curve.js 按「维持率 rate」驱动，weight 只被重算和加boost、**从不按时间衰减**。
 *   本模块按设计文档改成「W 是遗忘的主变量」：
 *     · 被动衰减 λ = λ0 · e^(−ρ·I) · g(label)   —— 越有情绪越难忘；label 决定顽固程度
 *     · 两种形态：exp(W←W·(1−λ)) / power(W←W·((τ+age)/(τ+age+1))^d)
 *     · 状态机：活跃(W≥θ1) ─> 淡化池(W<θ1) ─(连续 mFade 步 W<θ2)─> 遗忘
 *     · 检索回冲：W←W+r·(1−W/W_MAX)，回冲过 θ1 就回活跃（回冲本身走既有 weight boost）
 *
 *   注意：clear 度（clarity）的归属**没变**，仍归 segment-curve.js。本模块只接管
 *   weight 与淡化状态，不抢 clarity 的所有权——两套模型各管一摊，避免双头写同一字段。
 *
 * [localpatch:forgetting-tolerance] v2（2026-11-22，用户定调「以 W 主导；遗忘主要是
 * 低权重的曲线；高权重会被闪光类提升增加耐受」）补三件事，全部纯函数、默认关：
 *   · 七细标签 g 表（joy/calm/anger/sadness/fear/disgust/surprise + 中文别名），六粗档映射保留；
 *   · 闪光灯耐受（§27b）：flashbulb 记录的 λ（power 形态则是指数 d）再乘 flashDecayFactor(0.3)；
 *   · 永久记忆残底（§22 W_FLOOR=0.2）：pinned/anchor/flashbulb/importance≥85 不跌破地板、
 *     状态恒为 active；普通记录照旧沿曲线衰减到淡化池/遗忘。
 *   曲线管「低权重往下掉」，残底管「高权重不归零」，两层各司其职。
 *
 * [localpatch:v21-rif] 交叉引用：检索诱发遗忘 RIF（§17.3，THETA_SIM=0.5 / RIF_DECAY=0.1）
 * **归 src/recall-sampling.js 管**（applyRif，只算不写、返回 Map<record, newWeight>）——
 * 它是检索链上的压制，属于「谁被想起谁压制别人」的检索侧语义，不走这里的
 * 时间衰减曲线；本模块刻意不实现它，避免两边各写一份公式漂移。
 *
 * [localpatch:unconscious] 无意识层（设计稿 v49）：状态机在「遗忘」前多一档 unconscious。
 *   负性强（eValenceNeg ≥ unconsciousVn）的记录被判"遗忘"时不直接 forgotten/归档，
 *   而是转 unconscious（精神分析"压抑"）；强情绪下可被 intrude() 闯入召回（负性越强越易闯）。
 *   forgotten 与 unconscious 去向不同：forgotten → 归档全量卡；unconscious → 留在卡里可召回。
 */

export const FORGETTING_VERSION = 3;

/** 权重上限，与 weight-effects.js 的 W_MAX 同值（0~10 的大纲刻度）。 */
export const W_MAX = 10.0;

/**
 * [localpatch:v19-alignment] 倒摄干扰的时间常数 τ_int（设计文档参数表 TAU_INT=30.0）。
 * 旧记忆越老，同类新记忆对它的挤压按 exp(−age/τ_int) 衰减；age=0 时因子为 1。
 */
export const TAU_INT = 30;

/**
 * G_LABEL：标签对衰减速度的乘子（>1 淡得快，<1 更顽固）。
 *
 * 两套标签并存（[localpatch:forgetting-labels] 2026-11-22 补七细标签）：七细标签（设计稿
 * §3.3）与六粗档（CoreEcho 记忆卡实际写的 eLabel）。粗档按 LABEL_FINE_OF 映射跟细标签同值。
 * 值只当**乘子**用：绝对量级由 λ0 决定——和「符号只调通路、不进 W」同一纪律。
 *
 * [spec-sync-2026-12-01] 取值以设计稿 v50 为准（`系统规格/emotion_memory_system.py` 的
 * G_LABEL：joy .9 / calm 1.0 / anger .9 / sadness .8 / fear .7 / disgust 1.1 / surprise 1.0）。
 * 本文件此前停在大纲早期取值（joy 1.0 / calm 1.1 / fear 0.6 / disgust 1.2），
 * 设计稿 v33「正性记忆保护」把四条都收敛了——正性记忆不再过快衰减、负性偏差保留但不极端。
 */
export const LABEL_G = Object.freeze({
  // 七细标签（英文，设计稿写法）
  joy: 0.9,
  calm: 1.0,
  anger: 0.9,
  sadness: 0.8,
  fear: 0.7,
  disgust: 1.1,
  surprise: 1.0,
  // 七细标签（中文别名，记忆卡若写中文也认）
  愉悦: 0.9,
  平静: 1.0,
  愤怒: 0.9,
  悲伤: 0.8,
  恐惧: 0.7,
  厌恶: 1.1,
  惊讶: 1.0,
  // 六粗档（CoreEcho memory-card eLabel 现行枚举）：按 LABEL_FINE_OF 的映射跟细标签同值
  正面: 0.9,
  中性: 1.0,
  混合: 1.0,
  约定: 1.0,
  负面: 0.8,
  冲突: 0.7,
});

/** 粗档 → 细标签的规范名（给审计/观测用，不影响计算）。 */
export const LABEL_FINE_OF = Object.freeze({
  正面: 'joy',
  中性: 'surprise',
  混合: 'surprise',
  约定: 'calm',
  负面: 'sadness',
  冲突: 'fear',
});

export const DEFAULT_FORGETTING_CONFIG = Object.freeze({
  // 2026-12-01 用户 m07496「w接管」：默认从 false 翻成 true。
  // 线上 unified config 的 memoryCard.forgetting.enabled 早已是 true（实跑），
  // 默认值对齐它，免得「代码默认关 / 线上开」两套口径；新装与缺省 config 也直接吃 W 模型。
  enabled: true,
  /**
   * [localpatch:forgetting-shadow] 只算不写（观察档）。
   *
   * 用户 2026-11-22 拍板 A：θ1/θ2 保持文档原值（0.1/0.05，0–10 刻度），意味着真实数据上
   * 一年内不会有人掉进淡化池 —— 那就更没必要直接开写。先让它每天算一遍「假如开了会怎样」
   * （落一行到 forgetting-shadow.jsonl），不碰任何记录字段、不改检索排序。
   */
  shadow: false,
  /**
   * [localpatch:forgotten-visibility] 遗忘→可见性：forgotten 记录要不要从注入块消失。
   *   'off'（默认）→ 现状：forgotten 只降序、不消失；
   *   'shadow'     → 仍不滤，供调用方用 countForgottenVisible 观测「若过滤会少几条」；
   *   'on'         → 真滤：forgetState==='forgotten' 或 clarity==='forgotten' 不进注入块
   *                  （fading / unconscious 一律保留——unconscious 靠 intrude 闯入召回，滤了回路就断）。
   */
  visibility: 'off',
  mode: 'exp', // 'exp' | 'power'
  /**
   * [localpatch:v27-recharge-gate] 设计稿 v27 §22（一年尺度校准）：检索回冲只对
   * 「相关」记忆生效——查询与记录的相似度须达到 RECHARGE_THETA=0.4；ε 概率随机
   * 命中的泛泛关联不回冲，否则一年尺度上 W 会被无差别抬到顶格。
   * CoreEcho 的 touchMemories 用 bigram Dice（textSimilarity，∈[0,1]），阈值直接沿用。
   */
  rechargeTheta: 0.4,
  /**
   * [localpatch:forgetting-curve] λ0 = 0.01。2026-12-01 用户 m07818
   * 「λ₀=0.02 改为 0.01」——在设计稿原值之上放慢一档，取「淡出而不判死」的中间档。
   * 2026-12-07 半衰口径定稿（用户拍板）：实测 58 天（不是 λ0 的纸面 69 天）。
   *   sleepEmoDecay 每夜剥离情绪 → I 变小 → λ 变大 → 衰减加速，这个间接衰减是
   *   设计稿 §13.1 的有意咬合（「情绪淡了，关于它的记忆散得快」），不是要补偿的误差；
   *   不调 λ0 去凑 69。文档口径统一写 58。
   *
   * 历史（这条线改过三次，别再翻旧账当现值）：
   *   · 2026-11-19 初值 0.005：803 实卡 dryrun 显示 0.02 会 365 天抹掉 756/764 条；
   *   · 2026-11-23 用户拍板按设计稿 §4.5 回 0.02：归档兜底（archiveDecayedToFull）
   *     + 容量对齐已就位，忘掉的记录先进全量卡，不是凭空消失；
   *   · 2026-12-01 用户 m07818 定 0.01：0.02 跑了大半年看下来偏快，半衰 35→69 天。
   * 线上运行时配置同步改 0.01（~/.dsh/coreecho/config.json memoryCard.forgetting），
   * 默认值跟线上对齐——「默认」和「线上」两套口径打架是 11-23 修掉的老毛病，不许复发。
   * 想更快/更慢，配置里写 lambda0（范围 0~0.2）即可，不用改代码。
   */
  lambda0: 0.01,
  rhoLam: 2.0,
  tau: 1.0,
  dPower: 0.2,
  wMax: W_MAX,
  theta1: 0.1,
  theta2: 0.05,
  mFade: 7,
  /** [localpatch:unconscious] 无意识层分流阈值：eValenceNeg 达到此值的记录，状态机判
   *  "遗忘"时不直接 forgotten/归档，而是转 unconscious（可被 intrude 闯入召回）。 */
  unconsciousVn: 0.5,
  /** [localpatch:unconscious] 闯入基础概率（×心境强度×负性），见 intrude()。 */
  intrudeBase: 0.4,
  /** [localpatch:unconscious] 每次闯入最多带回几条。 */
  intrudeK: 1,
  /** [localpatch:extinction] 消退：安全回想 Vn 消退比例（想得起不再疼，暴露疗法）。 */
  extinctionRate: 0.1,
  /** [localpatch:extinction] 重巩固：威胁回想 Vn 增强比例（恐惧增强）。 */
  reconsolRate: 0.05,
  /** [localpatch:extinction] 「这次回想安不安全」的判据：当前心境的负性低于此值即安全。
   *  取全局心境而不是逐条记录（对齐 py recall_with_feedback 的 V_cur[1] < EXTINCTION_SAFE_VN）。 */
  extinctionSafeVn: 0.3,
  /** [localpatch:extinction-revival] 无意识层的出口（设计稿 v50「淡下去不是压下去」）。
   *  Vn 跌破 unconsciousVn × 这个比例、且安全回想次数达标 → 从 unconscious 回到 fading。
   *  默认 0.4 → 0.5 × 0.4 = 0.2：疼到剩下的两成，就该能平静地想起来了。 */
  extinctionReviveVnRatio: 0.4,
  /** [localpatch:extinction-revival] 需要连续多少次「安全回想」才允许上浮。
   *  取 3：一次不算（可能是话术），三次才说明这个人反复提起它时情绪是稳的。 */
  extinctionReviveCount: 3,
  rBoost: 0.2,
  mu: 0.6,
  deltaInt: 0.3,
  maxSteps: 90, // 单次最多补算多少天，防止长时间停机后一次性抹平
  /**
   * [localpatch:forgetting-floor] §22 永久记忆残底（W_FLOOR）。
   *
   * 用户 2026-11-22 定调：「遗忘主要是低权重的曲线，高权重会被闪光类提升增加耐受」。
   * 曲线只管低权重往下掉；永久/闪光类记录要有一条地板，不能让它们一路衰减到
   * θ2 被判「遗忘」——那是「她忘了跟我说过的话」，不是想要的语义。
   *
   * floor 只对「永久记忆」生效（见 wFloorOf 的判定），普通记录仍可衰减到 0。
   */
  wFloor: 0.2,
  /**
   * [localpatch:long-term-decay] 永久记忆的**比例地板**（2026-12-07 用户要求「长期记忆也要衰减」）。
   *
   * 旧实现：永久记录 λ 照旧全速衰减，但被 `wFloor=0.2` 固定兜底 → 权重停在 0.2 一动不动，
   * 「长期记忆」在检索里永远是同一个分数，等于没有时间维度。现在改成按比例地板：
   * 永久记录也能一直往下掉（只是乘子 0.35、地板 12%），掉到地板后停在最高分 12% 处——
   * 「她记得，但不会因为久远就一直霸榜」。
   */
  permanentFloor: 0.12,
  /** [localpatch:long-term-decay] 永久记录的 λ 乘子（<1 = 比普通记录淡得慢，但仍然在淡）。 */
  permanentDecayFactor: 0.35,
  // [localpatch:memory-stage] 长期层（stage='long'）衰减乘子：无地板，衰减能拉到 0，保住长期层出口。
  longStageDecayFactor: 0.6,
  // [localpatch:memory-stage] 量子层（stage='quantum'）：细节已沉，只剩语义，衰减更慢。
  quantumStageDecayFactor: 0.8,
  /**
   * [localpatch:novelty] 新颖度对衰减的减速权重（2026-12-07）。
   *
   * λ_eff = λ·(1 − noveltySlowdown·novelty)，novelty ∈ [0,1]：
   * 越新鲜的记忆淡得越慢（更值得留），重复出现的日常寒暄（novelty→0）照常掉得快。
   * **默认 0 = 关**（2026-12-07）：新颖值先只做「记录 + 回填 + 可观测」，
   * 不拿它动衰减率——reason：λ 同时被情绪/label/闪光乘子吃，再叠一个未标定的因子，
   * 会让「162 天没想起的旧事还判不判遗忘」这类既有断言漂移（实测 λ0=0.02 时
   * novelty=1 把 162 步后的权重从 0.045 抬到 0.075，直接跨过 θ2）。
   * 要用就配 0.1~0.3，并同时复核 θ1/θ2 与「遗忘天数」。
   */
  noveltySlowdown: 0,
  /**
   * §27b 闪光灯衰减乘子：flashbulb 记录的 λ 再乘这个（<1 = 淡得更慢）。
   *
   * [spec-sync-2026-12-01] 0.3 → 0.5。设计稿 v33「正性记忆保护」同批改的：
   * 「FLASH_DECAY_FACTOR 0.3→0.5——闪光灯不再近乎永生」。0.3 等于把闪光灯的半衰拉到
   * 普通记录的 3.3 倍（0.01×0.3 → 半衰 ~230 天），一年尺度上几乎等于永久，与
   * 「W0 才有死上限、其余都要能淡」的 v50 语义冲突。Python 侧现值同为 0.5。
   */
  flashDecayFactor: 0.5,
  /** importance 达到这个值即视为永久记忆（与记忆卡 immutable 阈值一致：85）。 */
  permanentImportance: 85,
  labelG: LABEL_G,
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 2026-12-01 用户 m07496「w接管」：默认开——raw.enabled !== false（显式 false 才关）。
 *  此前是「只有显式 enabled:true 才开」的实验档纪律；线上 config 早已 enabled:true 实跑，
 *  W 现在是正式遗忘模型，不再是实验开关。shadow 仍保持显式 opt-in。 */
export function normalizeForgettingConfig(input) {
  const d = DEFAULT_FORGETTING_CONFIG;
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const num = (v, fb, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, lo, hi) : fb;
  };
  const g = raw.labelG && typeof raw.labelG === 'object' && !Array.isArray(raw.labelG) ? raw.labelG : {};
  const labelG = {};
  for (const key of Object.keys(LABEL_G)) labelG[key] = num(g[key], LABEL_G[key], 0.2, 3);
  return {
    enabled: raw.enabled !== false,
    shadow: raw.shadow === true,
    visibility: ['off', 'shadow', 'on'].includes(raw.visibility) ? raw.visibility : 'off',
    mode: raw.mode === 'power' ? 'power' : 'exp',
    lambda0: num(raw.lambda0, d.lambda0, 0, 0.2),
    rhoLam: num(raw.rhoLam, d.rhoLam, 0, 10),
    tau: num(raw.tau, d.tau, 0.01, 100),
    dPower: num(raw.dPower, d.dPower, 0.01, 2),
    wMax: num(raw.wMax, d.wMax, 1, 100),
    theta1: num(raw.theta1, d.theta1, 0, 5),
    theta2: num(raw.theta2, d.theta2, 0, 5),
    mFade: Math.round(num(raw.mFade, d.mFade, 1, 365)),
    unconsciousVn: num(raw.unconsciousVn, d.unconsciousVn, 0, 1),
    intrudeBase: num(raw.intrudeBase, d.intrudeBase, 0, 1),
    intrudeK: Math.max(1, Math.round(num(raw.intrudeK, d.intrudeK, 1, 50))),
    extinctionRate: num(raw.extinctionRate, d.extinctionRate, 0, 1),
    reconsolRate: num(raw.reconsolRate, d.reconsolRate, 0, 1),
    extinctionSafeVn: num(raw.extinctionSafeVn, d.extinctionSafeVn, 0, 1),
    rBoost: num(raw.rBoost, d.rBoost, 0, 1),
    rechargeTheta: num(raw.rechargeTheta, d.rechargeTheta, 0, 1),
    mu: num(raw.mu, d.mu, 0, 2),
    deltaInt: num(raw.deltaInt, d.deltaInt, 0, 2),
    maxSteps: Math.round(num(raw.maxSteps, d.maxSteps, 1, 3650)),
    wFloor: num(raw.wFloor, d.wFloor, 0, 5),
    permanentFloor: num(raw.permanentFloor, d.permanentFloor, 0, 5),
    permanentDecayFactor: num(raw.permanentDecayFactor, d.permanentDecayFactor, 0.05, 1),
    // [localpatch:memory-stage] 长期层衰减乘子（stage='long'）：比 staging 慢、比 permanent 快，无地板。
    longStageDecayFactor: num(raw.longStageDecayFactor, d.longStageDecayFactor, 0.05, 1),
    quantumStageDecayFactor: num(raw.quantumStageDecayFactor, d.quantumStageDecayFactor, 0.05, 1),
    noveltySlowdown: num(raw.noveltySlowdown, d.noveltySlowdown, 0, 0.5),
    flashDecayFactor: num(raw.flashDecayFactor, d.flashDecayFactor, 0.05, 1),
    permanentImportance: num(raw.permanentImportance, d.permanentImportance, 0, 100),
    labelG,
  };
}

/** 标签乘子；未知标签按 1.0（中性基准），不因字段缺失而加速遗忘。 */
export function labelGOf(label, cfg = DEFAULT_FORGETTING_CONFIG) {
  const table = (cfg && cfg.labelG) || LABEL_G;
  const key = String(label ?? '');
  const v = Number(table[key]);
  return Number.isFinite(v) && v > 0 ? v : 1.0;
}

/**
 * 闪光灯耐受乘子（§27b）：flashbulb 记录 λ 再乘 flashDecayFactor（默认 0.3 = 淡得慢 3 倍多）。
 * 这是「高权重被闪光类提升增加耐受」在衰减侧的落点——不是又一个加 W 的 boost，
 * 而是让同一段时间里它掉得更少（用户 2026-11-22：低权重走曲线，高权重靠耐受）。
 */
function flashFactorOf(cfg, flashbulb) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  if (flashbulb !== true) return 1;
  const f = Number(c.flashDecayFactor);
  return Number.isFinite(f) ? clamp(f, 0.05, 1) : 0.3;
}

/**
 * 被动衰减速率 λ = λ0 · e^(−ρ·I) · g(label) · flash。
 * I 越高 λ 越小（情绪强的记忆衰减更慢），g<1 的标签进一步拖慢，闪光灯再乘一层耐受。
 */
/** [localpatch:long-term-decay][localpatch:novelty] λ / d 的比例乘子：永久记录 ×permanentDecayFactor，新颖度再降速。 */
function rateFactors(c, opts = {}) {
  const permFactor = opts?.permanent === true
    ? clamp(Number(c.permanentDecayFactor) || 0.35, 0.05, 1)
    : 1;
  // [localpatch:memory-stage] 层级衰减乘子：long ×0.6（比 permanent 快比 staging 慢），
  //   quantum ×0.8（细节已沉只剩语义，可衰的更少）。两者都无地板——W 能拉到 0，出口不会被托住。
  //   permanent 已走 permFactor（0.35）更慢，不叠加。opts.stage 由 stepForgetting 透传。
  const sf = opts?.stage === 'long'
    ? clamp(Number(c.longStageDecayFactor) || 0.6, 0.05, 1)
    : opts?.stage === 'quantum'
      ? clamp(Number(c.quantumStageDecayFactor) || 0.8, 0.05, 1)
      : 1;
  const stageFactor = (opts?.permanent !== true) ? sf : 1;
  const near = Number(opts?.novelty);
  const noveltyFactor = Number.isFinite(near)
    ? clamp(1 - clamp(Number(c.noveltySlowdown) || 0, 0, 0.95) * clamp(near, 0, 1), 0.05, 1)
    : 1;
  return permFactor * stageFactor * noveltyFactor;
}

export function lambdaOf(intensity, label, cfg = DEFAULT_FORGETTING_CONFIG, opts = {}) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const I = clamp(Number(intensity) || 0, 0, 1);
  const base = (Number(c.lambda0) || 0) * Math.exp(-(Number(c.rhoLam) || 0) * I) * labelGOf(label, c);
  // 闪光耐受 × 永久慢衰 × 新颖降速（三者相乘，见 rateFactors 注释）
  return clamp(base * flashFactorOf(c, opts?.flashbulb === true) * rateFactors(c, opts), 0, 1);
}

/** exp 形态：W ← W·(1−λ)，steps 天复合。opts.flashbulb=true 时 λ 再乘闪光耐受。 */
export function expDecay(weight, intensity, label, steps, cfg = DEFAULT_FORGETTING_CONFIG, opts = {}) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const n = Math.max(0, Math.round(Number(steps) || 0));
  if (n <= 0) return Number(weight) || 0;
  const lam = lambdaOf(intensity, label, c, opts);
  // 复合直接取幂，避免逐日循环（数值等价：(1−λ)^n）
  return Math.max(0, (Number(weight) || 0) * Math.pow(1 - lam, n));
}

/**
 * power 形态：W ← W·((τ+age)/(τ+age+1))^d。
 * 闪光耐受落在**指数 d 上**（d_eff = d × flashDecayFactor）：同样年龄掉得更少，
 * 而不是像 exp 那样改 λ——两种形态的「耐受」都要在各自的速率参数上表达。
 */
export function powerDecay(weight, ageDays, cfg = DEFAULT_FORGETTING_CONFIG, opts = {}) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const age = Math.max(0, Number(ageDays) || 0);
  const tau = Number(c.tau) || 1;
  const d = (Number(c.dPower) || 0.2) * flashFactorOf(c, opts?.flashbulb === true) * rateFactors(c, opts);
  const factor = Math.pow((tau + age) / (tau + age + 1), d);
  return Math.max(0, (Number(weight) || 0) * factor);
}

/**
 * 按配置分派衰减。exp 吃 steps（天数），power 吃 ageDays（记忆年龄）。
 * 两种形态的差别：exp 是「每步掉固定比例」，power 是「越老掉得越慢」（长尾）。
 * opts.flashbulb=true → 走闪光耐受（λ 或 d 打折）。
 */
export function decayWeight(weight, { intensity = 0, label = '', ageDays = 0, steps = 1, flashbulb = false, novelty = null, permanent = false, stage = null } = {}, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const opts = { flashbulb: flashbulb === true, novelty, permanent: permanent === true, stage: stage ?? null };
  return c.mode === 'power'
    ? powerDecay(weight, ageDays, c, opts)
    : expDecay(weight, intensity, label, steps, c, opts);
}

/**
 * §22 永久记忆残底判定：这条记录该不该有地板？
 * 永久 = pinned / anchor（首次互动锚点）/ flashbulb（闪光灯）/ importance ≥ permanentImportance。
 * 返回 { permanent, floor, reasons }；floor 只在 permanent 时有意义。
 */
export function wFloorOf(record, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  // [localpatch:long-term-decay] 永久记录改用比例地板 permanentFloor（默认 0.12），
  // 不再拿固定 wFloor=0.2 当「不动的悬崖」；wFloor 只在没配 permanentFloor 时兜底。
  // wFloor<=0 是总闸（关掉永久保护）；permanentFloor 未配时回退 wFloor。
  if (!(Number(c.wFloor) > 0)) return { permanent: false, floor: 0, reasons: [] };
  const explicit = Number(c.permanentFloor);
  const floor = clamp(Number.isFinite(explicit) && explicit > 0 ? explicit : Number(c.wFloor), 0, 5);
  const importance = Number(record?.importance) || 0;
  const need = Number.isFinite(Number(c.permanentImportance)) ? Number(c.permanentImportance) : 85;
  const reasons = [];
  if (record?.pinned === true) reasons.push('pinned');
  if (record?.anchor === true) reasons.push('anchor');
  if (record?.flashbulb === true) reasons.push('flashbulb');
  // [localpatch:v19-alignment] §12：语义图式条目同样永不删——它是"从很多条记忆里提炼出来的
  // 那个模式"，成员散了她也还该留着这条概括。schema.js 侧已经把 weight 钳到 W_FLOOR，
  // 这里补上遗忘状态机这一侧的判定，两面一致。
  if (record?.source === 'schema' || record?.kind === 'schema') reasons.push('schema');
  if (importance >= need && need > 0) reasons.push('importance');
  return { permanent: reasons.length > 0 && floor > 0, floor, reasons };
}

/**
 * [localpatch:memory-stage] 长期层（stage='long'）的衰减乘子。
 * 不是 permanent：permanent 有地板（0.12）+ 状态恒 active，长期记录**不能**享受那个——
 * 否则 W 被地板托着，永远掉不出长期层（用户要求出口要够大）。
 * 这里只让 λ 打折（默认 0.6），衰减慢一些但照样能跌到 0。
 * 老数据无 stage 字段 → 乘子 1（行为不变）。
 */
export function stageDecayFactor(record, cfg = DEFAULT_FORGETTING_CONFIG) {
  if (record?.stage !== 'long') return 1;
  const f = Number(cfg?.longStageDecayFactor);
  return Number.isFinite(f) && f > 0 ? Math.min(1, f) : 0.6;
}

/** 检索回冲：W ← W + r·(1−W/W_MAX)。命中越频繁越接近上限，不会越过。 */
export function rechargeWeight(weight, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const w = Math.max(0, Number(weight) || 0);
  const wMax = Number(c.wMax) || W_MAX;
  return clamp(w + (Number(c.rBoost) || 0) * (1 - w / wMax), 0, wMax);
}

/**
 * [localpatch:v27-recharge-gate] v27 §22：这次命中「够不够相关」。
 * sim = bigram Dice（0~1）；达到 rechargeTheta（默认 0.4）才算真相关、才允许回冲；
 * ε 式泛泛命中（sim 低于阈值）只刷 recallCount，不拿回冲/复活/置信度。
 */
export function rechargeGateOf(sim, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const theta = clamp(Number(c.rechargeTheta) || 0, 0, 1);
  return { relevant: clamp01(sim) >= theta, theta };
}

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);

/**
 * 主动抑制项 μ·Avo·(1−C)。只进检索 logit，**不进 W、不触发删除**（大纲 §6.2 的硬约束）。
 * 返回值为正数，调用方自行决定减号。
 */
export function suppressionTerm(avoidance, control, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const avo = clamp(Number(avoidance) || 0, 0, 1);
  const ctrl = clamp(Number(control) || 0, 0, 1);
  return clamp((Number(c.mu) || 0) * avo * (1 - ctrl), 0, 2);
}

/**
 * 倒摄干扰（存储侧）：新记忆挤压旧记忆。
 *
 * [localpatch:v19-alignment] 按 v19 补年龄因子（原式为 W·max(0, 1−δ·sim)，缺 age）：
 *   W_old ← W_old·max(0, 1 − δ·sim·exp(−ageDays / TAU_INT))
 * 旧记忆越老，同类新记忆对它的挤压越弱；ageDays=0 → exp(0)=1，等价旧公式，
 * 新增参数带默认值，原有三参数调用保持不变（向后兼容）。
 */
export function retroInterference(weight, similarity, cfg = DEFAULT_FORGETTING_CONFIG, ageDays = 0) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const sim = clamp(Number(similarity) || 0, 0, 1);
  const age = Math.max(0, Number(ageDays) || 0);
  return Math.max(0, (Number(weight) || 0) * Math.max(0, 1 - (Number(c.deltaInt) || 0) * sim * Math.exp(-age / TAU_INT)));
}

/** 前摄干扰（检索侧拥挤度）：δ·Σ sim·act，调用方从候选集自己累加后传进来也行。 */
export function proactiveCrowd(pairs, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const list = Array.isArray(pairs) ? pairs : [];
  let sum = 0;
  for (const p of list) {
    const sim = clamp(Number(p?.sim) || 0, 0, 1);
    const act = Math.max(0, Number(p?.act) || 0);
    sum += sim * act;
  }
  return clamp((Number(c.deltaInt) || 0) * sum, 0, 10);
}

/**
 * 淡化池状态机（大纲 §6.4）：
 *   活跃   W ≥ θ1
 *   淡化池 W < θ1 且连续 < mFade 步
 *   遗忘   W < θ2 且连续 ≥ mFade 步
 * streak 由调用方持久化（record.fadeStreak），这里只做判定与推进。
 *
 * [localpatch:unconscious] 第 4 参 vn = 记录的负性强度 eValenceNeg（∈[0,1]）。判到"遗忘"时：
 *   · vn ≥ unconsciousVn(0.5) → 'unconscious'（压抑，留卡可被 intrude 闯入召回）
 *   · 否则                    → 'forgotten'（归档全量卡）
 * 不传 vn 时行为与旧版完全一致（uv>0 && 0>=uv 永不成立 → forgotten），向后兼容。
 */
export function nextDecayState(weight, streak, cfg = DEFAULT_FORGETTING_CONFIG, vn = 0) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const w = Math.max(0, Number(weight) || 0);
  const prev = Math.max(0, Math.round(Number(streak) || 0));
  const theta1 = Number(c.theta1) || 0;
  const theta2 = Number(c.theta2) || 0;
  const mFade = Math.max(1, Math.round(Number(c.mFade) || 1));
  if (w >= theta1) return { state: 'active', streak: 0 };
  const nextStreak = w < theta2 ? prev + 1 : prev;
  if (nextStreak >= mFade) {
    const v = clamp(Number(vn) || 0, 0, 1);
    const uv = Number.isFinite(Number(c.unconsciousVn)) ? Number(c.unconsciousVn) : 0.5;
    const state = uv > 0 && v >= uv ? 'unconscious' : 'forgotten';
    return { state, streak: nextStreak };
  }
  return { state: 'fading', streak: nextStreak };
}

/**
 * 单条记录走一步遗忘。camelCase 入参、返回纯数据，宿主负责落盘。
 *
 * [localpatch:forgetting-floor] 2026-11-22 起多了两件事：
 *   ① 闪光耐受：record.flashbulb=true → λ/d 打折（decayWeight 的 flashbulb 选项）；
 *   ② 永久残底：pinned/anchor/flashbulb/importance≥85 → W 不跌破 wFloor(0.2)，
 *      且状态恒为 active（永不进淡化池/遗忘）。普通记录照旧能一路掉到 0。
 *
 * 返回 { weight, state, streak, changed, permanent, floor }。
 */
export function stepForgetting(record, { ageDays = 0, steps = 1 } = {}, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const before = Math.max(0, Number(record?.weight) || 0);
  const flashbulb = record?.flashbulb === true;
  const { permanent, floor } = wFloorOf(record, c);
  const decayed = decayWeight(before, {
    intensity: Number(record?.eIntensity) || 0,
    label: String(record?.eLabel ?? ''),
    ageDays,
    steps,
    flashbulb,
    novelty: record?.novelty,
    permanent,
    // [localpatch:memory-stage] 透传 stage：long 层 λ×0.6 慢衰（rateFactors 消费）。
    stage: record?.stage,
  }, c);
  // 地板只兜底、不抬升：已经低于地板的（历史数据/手工改过）保持原值，不凭空涨回去。
  const floored = permanent ? Math.max(decayed, Math.min(floor, before)) : decayed;
  // [localpatch:round-trap] 用 floor 而不是 round：round 到 3 位会在 θ2 边界卡死
  // （0.050×0.99=0.0495 → round 回 0.050，永远到不了 forgotten）。floor 单调不减，
  // 权重必能跌破 θ2，避免「该忘的卡在 faded 不动」。
  const rounded = Math.floor(floored * 1000) / 1000;
  const { state, streak } = permanent
    ? { state: 'active', streak: 0 }
    : nextDecayState(rounded, record?.fadeStreak, c, record?.eValenceNeg);
  return {
    weight: rounded,
    state,
    streak,
    changed: Math.abs(rounded - before) > 1e-6 || state !== String(record?.forgetState ?? ''),
    permanent,
    floor: permanent ? floor : 0,
  };
}

/**
 * [localpatch:unconscious] 闯入（设计稿 v49）：强情绪把压抑住的记忆顶回意识。
 *
 * 纯函数：只挑记录、不算副作用——宿主拿到返回的 records 自己决定怎么用
 * （memory-card 会把它渲染成「## 突然冲上来」并临时标 active/fading 参与本轮检索）。
 *
 *   p(闯入) = clamp01( intrudeBase · mood · (1 + Vn) )
 *   mood    = clamp(moodStrength, 0, 2)        ← 0 表示心境平复，不会闯
 *   负性越强越容易被闯出；同一时刻最多 intrudeK 条（默认 1，防止一次涌出太多）
 *
 * @param {Array} records 全量记录（只读）
 * @param {number} moodStrength 当前心境强度（0~2）
 * @param {object} cfg 遗忘配置
 * @param {() => number} rng 随机源（可注入以便测试）
 * @returns {Array} 被闯出的记录（按 Vn 降序，最多 intrudeK 条）
 */
export function intrude(records, moodStrength, cfg = DEFAULT_FORGETTING_CONFIG, rng = Math.random) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const pool = Array.isArray(records) ? records : [];
  const mood = clamp(Number(moodStrength) || 0, 0, 2);
  if (mood <= 0) return []; // 心境平复 = 压抑住了，不闯
  const base = Number.isFinite(Number(c.intrudeBase)) ? Number(c.intrudeBase) : 0.4;
  const k = Math.max(1, Math.round(Number(c.intrudeK) || 1));
  const rand = typeof rng === 'function' ? rng : Math.random;
  const superseded = new Set(pool.filter((r) => r && r.source === 'correction')
    .map((r) => String(r.corrects ?? '').trim()).filter(Boolean));

  const candidates = [];
  for (const r of pool) {
    if (Number(r?.correctedAt) > 0 || (Array.isArray(r?.corrections) && r.corrections.length > 0)
      || superseded.has(String(r?.id ?? '').trim())) continue;
    if (String(r?.forgetState ?? '') !== 'unconscious') continue;
    const vn = clamp(Number(r?.eValenceNeg) || 0, 0, 1);
    const p = clamp(base * mood * (1 + vn), 0, 1);
    if (rand() < p) candidates.push({ rec: r, vn });
  }
  // 负性越强越先闯出来（精神分析：最疼的最容易闪回）
  candidates.sort((a, b) => b.vn - a.vn);
  return candidates.slice(0, k).map((x) => x.rec);
}

/**
 * [localpatch:extinction] 消退 / 重巩固（设计稿 v50，恐惧消退的暴露逻辑）。
 *
 * 在安全情境下反复回想一件事 → 负性情绪消退（想得起，但不再疼）；
 * 在威胁情境下回想 → 反而重巩固（越怕越怕）。
 *
 *   safe=true  → Vn' = Vn · (1 − extinctionRate)   (默认 ×0.9)
 *   safe=false → Vn' = Vn · (1 + reconsolRate)     (默认 ×1.05)
 *
 * 纯函数：返回新的 Vn 值，不动入参；宿主决定何时写回 record.eValenceNeg。
 * 注意只动情绪强度 Vn，不动重量 W——「还记得这件事」和「这件事还疼不疼」是两回事。
 *
 * @param {object} record 记录
 * @param {boolean} safe 本次回想是否发生在安全情境
 * @param {object} cfg 遗忘配置
 * @returns {number} 新的 eValenceNeg（∈[0,1]）
 */
export function extinction(record, safe = true, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  const vn = clamp(Number(record?.eValenceNeg) || 0, 0, 1);
  const rate = safe
    ? Number.isFinite(Number(c.extinctionRate)) ? Number(c.extinctionRate) : 0.1
    : Number.isFinite(Number(c.reconsolRate)) ? Number(c.reconsolRate) : 0.05;
  const next = safe ? vn * (1 - rate) : vn * (1 + rate);
  return clamp(next, 0, 1);
}

/**
 * [localpatch:extinction-revival] 消退一步 + 安全回想计数（纯函数，不动入参）。
 *
 * 为什么需要单独一个 step：extinction() 只回答「Vn 变成多少」，但无意识层的出口
 * 还需要一个「在这条记录上，安全地想到过它几次」的计数器——压抑能不能松开，
 * 不该只看 Vn 被时间衰减到多低，而要看它是否被**真的、反复地**安全提起过。
 *
 *   safe=true  → Vn 按 extinctionRate 消退，safeCount + 1
 *   safe=false → Vn 按 reconsolRate 重巩固，safeCount 归零（刚被吓到过，暴露疗程要重来）
 *
 * @param {object} record 记录
 * @param {boolean} safe 本次回想是否安全
 * @param {object} cfg 遗忘配置
 * @returns {{vn: number, safeCount: number}}
 */
export function extinctionStep(record, safe = true, cfg = DEFAULT_FORGETTING_CONFIG) {
  const prev = Math.max(0, Math.round(Number(record?.extinctionSafeCount) || 0));
  return {
    vn: extinction(record, safe, cfg),
    safeCount: safe ? Math.min(1000, prev + 1) : 0,
  };
}

/**
 * [localpatch:extinction-revival] 无意识层能不能上浮（纯函数，判定不落地）。
 *
 * 设计稿 v50 整章命题是「淡下去（消退），不是压下去（抑制）」。但 v49 把压制做成了
 * 单向阀：unconscious 只进不出，唯一出口是强心境下的随机闯入（intrude）——
 * 于是「在安全环境里反复谈起、反复被安抚」这件事对压抑的记忆毫无作用，
 * 等于把「压下去」写成了终点，与命题自相矛盾。
 *
 * 出口判据（两个都满足才放行）：
 *   · 负性已经真的褪下去了：Vn <= unconsciousVn × extinctionReviveVnRatio（默认 0.2）；
 *   · 是被安全地反复提起过：extinctionSafeCount >= extinctionReviveCount（默认 3）。
 * 只对 forgetState === 'unconscious' 生效——fading 由回冲（recharge-revive）负责，
 * active 本来就在意识层，都不该走这条门。
 *
 * @param {object} record 记录
 * @param {object} cfg 遗忘配置
 * @returns {boolean}
 */
export function extinctionRevival(record, cfg = DEFAULT_FORGETTING_CONFIG) {
  const c = cfg || DEFAULT_FORGETTING_CONFIG;
  if (String(record?.forgetState ?? '') !== 'unconscious') return false;
  const vn = clamp(Number(record?.eValenceNeg) || 0, 0, 1);
  const base = Number.isFinite(Number(c.unconsciousVn)) ? Number(c.unconsciousVn) : 0.5;
  const ratio = Number.isFinite(Number(c.extinctionReviveVnRatio)) ? Number(c.extinctionReviveVnRatio) : 0.4;
  const need = Math.max(1, Math.round(Number(c.extinctionReviveCount) || 3));
  const count = Math.max(0, Math.round(Number(record?.extinctionSafeCount) || 0));
  return count >= need && vn <= clamp(base * ratio, 0, 1) + 1e-9;
}
