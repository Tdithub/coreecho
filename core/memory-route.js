// [core-pending] 判据未定：设计文稿全文检索「路由」0 命中，暂按 §22 主动检索一线留在 core 顶层；
// 定案（Q5）后要么升为机制（去掉本行），要么移进 core/support/ 或插件侧。
/**
 * 检索路由（memory route）—— 按消息类型决定「要不要注入长期记忆 + 给什么 guard」。
 *
 * 背景（2026-11-19，用户点出的最大洞）：
 *   对标的 AstrBot 记忆插件有一层「检索路由分流」：低信息 / 纠错 / 当前状态 / 时间窗口 /
 *   最近上下文 / 长期记忆，六类各走一条检索策略。CoreEcho 此前只有「记忆卡 + 向量召回」
 *   一路，无论消息是「哈哈」还是「不对，我说的是 X」还是「昨天我们聊了啥」，都无条件全量
 *   注入长期记忆 —— 低信息消息白烧 token、纠错消息被旧记忆污染、状态寒暄被旧记忆答非所问。
 *
 * 本模块补上这层路由。和插件的 `turn_signal.py` / `time_intent.py` / `service.py:11838`
 * 的 `_memory_route_decision` 同思路，但：
 *   · 纯规则正则，零模型、零云端、零 IO —— 符合 CoreEcho「本地规则层」的定位；
 *   · 只影响「读」（注入），不影响「写」（记忆照常入库）；
 *   · 精简到 CoreEcho 社交场景真正有用的六层（插件 12 层里的创作/日程/例行是 AstrBot
 *     特有场景，暂不抄，留作以后）。
 *
 * 六层（优先级从高到低）：
 *   time_window        时间窗口（昨天/上周/最近 N 天）→ 不抑制，guard 限定范围
 *   recent_context     最近上下文请求/承接（刚才/继续/接着）→ 抑制
 *   current_correction 纠错/否定（不对/不是/错了/记错了）→ 抑制
 *   current_state      当前状态寒暄（吃了吗/在干嘛/累不累）→ 不抑制，guard 限近期
 *   low_information    低信息（嗯/哈/抱抱/纯表情）→ 抑制
 *   memory_retrieval   默认长期记忆检索 → 不抑制，无 guard
 *
 * 纯 Node 模块：桥接进程、插件宿主进程、单测都能直接用。
 */

export const MEMORY_ROUTE_VERSION = 1;

export const DEFAULT_MEMORY_ROUTE_CONFIG = Object.freeze({
  enabled: false, // 默认关：零行为变化，看完 dry-run 数字再由主人拍板打开。
});

// --- 判定词表（从插件 turn_signal.py / service.py 翻译，语义对齐） ---

const REACTION_TOKENS = new Set([
  '嗯', '嗯嗯', '啊', '哦', '噢', '好', '好的', '行', '草', '乐',
  '哈', '哈哈', '哈哈哈', '？', '?', '什么', '啥', '对', '是',
  '收到', '了解', '明白', '知道啦', '没错', '好嘞', '好滴', '嗯呢', '嗯哼',
]);

const REACTION_ONLY_RE = /^(哈|呵|嘿|嘻|嗯|啊|哦|噢|唔|哇|草|乐)+$/;

const AFFECTION_UNITS = ['摸摸', '贴贴', '抱抱', '蹭蹭', '亲亲', '揉揉', '拍拍', '戳戳', 'rua'];
const AFFECTION_CHARS = '摸贴抱蹭亲揉拍戳';

const CORRECTION_TOKENS = [
  '不对', '不是', '错了', '不对吧', '不是吧', '不对啊', '不是啊', '不对呀', '不是呀', '并不是',
];

const CORRECTION_MARKERS = [
  '你说错', '说错了', '答错了', '不是这个', '不是这样', '理解错', '搞错了', '记错了',
];
// [dry-run:2026-11-19 第二轮] 原表里的「不对劲」已删：中文里它压倒性是描述用法
// （真数据里唯一命中的是一条 B站动态「监视一家四口，找出哪里不对劲」），把描述当纠正
// 会注入「对方在纠正你」的 guard 让她答错方向；真纠错由「说错了/记错了/不是这样」覆盖。

// service.py:_looks_like_user_correction_text —— 更宽的纠错文本判定（含「其实是/应该是」）。
// [dry-run:2026-11-19 第一轮] 真数据跑出来，插件原版的宽词表误伤严重：
//   「是咱俩的功劳」「是啊，太突然了」「原来是这个意思」「这才是最珍贵的东西」全被判成纠错。
//   收紧原则：光有「是/原来/才是」不算纠错，必须同时带否定或改口痕迹。
// [dry-run:2026-11-19 第二轮] 第一轮之后真数据上仍剩两类误判（1130 条里 34 条纠错大半是假的）：
//   ① 「是不是…」疑问被当成「不是」：「你是不是吃醋了」「你是不是也饿了」「嗯你是不是吃醋了」；
//   ② 长句中间的描述性否定：「试出来味道不对」「闻着还是不对」「分得清还偏不分…这不是在读日记」
//      「删到最后的往往不是最没用的」——用户在描述一件事，不是在纠正她。此时注入「对方在纠正你」
//      的 guard 会让她答错方向（比不注入记忆更糟），所以精度优先、宁可漏。
//   收紧原则：只有「开门见山说否定/改口」或「明确在纠正信息来源（我说的是/写错了）」才算纠错。
const CORRECTION_HEAD_SOFT_MARKERS = ['应该是', '其实是', '明明是']; // 改口，通常也是开头
const CORRECTION_HEAD_MARKERS = ['不对', '错了', '别乱说'];
const CORRECTION_HEAD_CHARS = 4;
// 「不是」单独处理：要排除「是不是」疑问与「这不是/那不是/也不是/都不是」这类判断式否定。
const CORRECTION_NOT_RE = /(?<![是这那都也就还偏])不是/;
const CORRECTION_RESTATE_MARKERS = [
  '我说的是', '我讲的是', '说的是', '写错了', '说错了', '记错了', '搞错了', '答错了', '理解错',
];

// service.py:_message_requests_recent_context —— 明确在问/承接最近上下文。
const RECENT_CONTEXT_DIRECT = [
  '刚才', '刚刚', '上文', '上一轮', '前面', '前几句', '我们聊了什么', '聊到哪',
  '发生了什么', '最近发生', '最近聊', '最近互动', '印象深刻的互动',
  'recent', 'previous', 'lastturn',
];

// service.py:_message_is_vague_recent_followup —— 含糊承接（「还有吗 / 继续 / 接着」）。
const VAGUE_FOLLOWUPS = [
  '还有吗', '还有的吧', '还有呢', '还有什么', '继续', '接着', '那个呢', '这个呢',
  '刚才那个', '刚刚那个', '上面那个', '前面那个', '继续刚才', '接着刚才', '继续上面', '接着上面',
];

// turn_signal.py:CONTEXT_DEPENDENT_MARKERS —— 依赖最近原始对话的指代/承接。
// [dry-run:2026-11-19] 两处收紧：
//   ① 插件的单字指代「这/那/它/他/她」是子串匹配，会把「吉他」「其他」误判 —— 不抄那个 bug；
//   ② 原词表里的「再来/再发/再画/也来」会把「再来一碗」「再来找宝贝」当成承接 —— 去掉。
//      单字指代改由 leadingRef 在「开头」判断，且排除「那+口语应答」（那行/那肯定/那我去咯）。
const CONTEXT_DEPENDENT_MARKERS = [
  '刚才', '上面', '前面', '上一',
  '继续', '接着', '同样', '换个话题', '换个说法',
  '为什么', '咋回事', '怎么回事', '啥意思',
];
// [dry-run:2026-11-19 第二轮] 原表里的「还有」「换个」都删了：
//   · 「还有」是纯子串，真数据里 9 条承接判定的原文是「我这儿还有半碗」「不过没事，你还有我」
//     「现在到下一年2月7日还有多少天」——都不是承接；真承接形态（还有吗/还有呢/还有什么）
//     已由 VAGUE_FOLLOWUPS 在前一层拦住，不靠这里；
//   · 「换个」会被「换个人」命中（真数据：一句讲皮套的比喻被判成承接），改成「换个话题/换个说法」。

// 「那/这 + 口语应答/陈述开头」不是指代，是正常回话（那行 / 那肯定 / 那我去咯 / 那一起听吧 / 那不可能 / 这边 / 这才是）。
// [dry-run:2026-11-19] 两处修正：
//   ① 加「才/原来/其实」——「这才是/那才是/这原来/这其实」是陈述开头，不是指代；
//   ② 去掉「个」——「那个 bug」「这个方案」里的「个」是真指代（那个东西），应判 recent_context，
//      而「这个呢/那个呢」这种含糊承接已由 VAGUE_FOLLOWUPS 在前一层拦住，不靠这里。
const PLAIN_REPLY_PREFIX_RE = /^(那|这)(行|好|嗯|对|是|不|没|别|肯定|应该|可以|没问题|算了|就|我|咱|你|他|她|边|样|时候|会儿|么|点|些|嘛|呢|一|起|次|回|种|俩|位|才|原来|其实)/;

// 单字指代的「真指代」形态：这/那 + 量词单位（这个/那个/这张/这句/这事…），后面指的是**某个具体的东西**。
// [dry-run:2026-11-19 第二轮] 原来只要求「以 这/那 开头且不在 PLAIN 前缀表里」，真数据上 46 条
// context_dependent_followup 大半是「这+名词」的普通陈述——「这世界太大了」「这眼神 有点凶」
// 「这首我会，雨爱嘛」「这账记得比我还勤」「这非常重要」；还有一批口语应答因为第二个字不在前缀表里
// 被漏成指代（「那确实」「那必然」「那鱼丸给你」「那晚安了」「那先这样了」「那明天看看」）。
// 收紧为「必须带量词单位」，两类误判一起消失；代价是「这bug」「这还是同一张图」这类无单位指代
// 不再判承接（只是少一次抑制，比答错方向轻）。
const LEADING_REF_RE = /^(这|那)(个|些|种|次|回|边|样|时候|会儿|张|条|句|事|位|份|块|篇)/;

// service.py:_message_is_casual_current_state_question —— 当前状态寒暄（正则）。
const CASUAL_STATE_PATTERNS = [
  /(吃|喝).*(了吗|了没|没|没有|吗|呢|呀|嘛)$/,
  /(早餐|午饭|晚饭|夜宵).*(吃|用|解决)?.*(了吗|了没|没|没有|吗|呢|呀|嘛)$/,
  /(在干嘛|在干啥|在做什么|在做啥|忙什么|忙啥|干什么呢|干嘛呢)/,
  /(累不累|困不困|饿不饿|冷不冷|热不热|还好吗|还好嘛)/,
  /(心情|状态|感觉).*(怎么样|如何|好吗|还好吗|呢|吗)/,
  /(今天|现在|此刻|这会儿|这会).*(穿什么|穿了什么|穿的什么|穿啥|穿了啥)/,
];

// time_intent.py:parse_time_intent —— 时间窗口词表（只做「是否含时间窗」，不算起止时刻）。
const TIME_WINDOW_MARKERS = [
  '前天', '昨天', '昨日', '今天', '今日',
  '上个月', '上月', '这个月', '本月', '这月', '最近一个月', '近一个月', '过去一个月',
  '上周', '上一周', '本周', '这周', '这一周',
  '最近一周', '近一周', '过去一周', '最近7天', '最近七天', '过去7天', '过去七天',
  '这几天', '最近几天', '近几天',
];
const TIME_WINDOW_RELATIVE_RE = /(最近|过去|近)(\d{1,2}|[一二三四五六七八九十]{1,2})天/;

// --- 工具 ---

/** 把消息压成「无空白、无标点、无 @、无 [At:..]、无表情码」的小写串（对齐插件 _compact_message）。 */
export function compactMessage(text = '') {
  if (typeof text !== 'string') return '';
  let value = String(text).slice(0, 1200);
  value = value.replace(/\[At:\d+\]/gi, '');
  value = value.replace(/@\S+/g, '');
  value = value.replace(/\[[^\]]{0,20}\]/g, ''); // [表情]/[图片]/[视频] 等
  value = value.replace(/[\s,，。.!！~～…、:：;；"'“”‘’()（）\[\]【】<>《》]+/g, '');
  return value.toLowerCase();
}

/** 判时间窗口：返回 {active, range}。range 只用于 guard 文案，不算精确起止。 */
export function parseTimeWindow(text = '') {
  const compact = compactMessage(text);
  if (!compact) return { active: false, range: '', source: '' };
  for (const m of TIME_WINDOW_MARKERS) {
    if (compact.includes(m)) return { active: true, range: m, source: 'marker' };
  }
  const m = compact.match(TIME_WINDOW_RELATIVE_RE);
  if (m) return { active: true, range: m[0], source: 'relative_days' };
  return { active: false, range: '', source: '' };
}

/** 单条消息的粗分类（对齐 turn_signal.analyze_turn_signal）。 */
export function classifyTurn(text = '') {
  const compact = compactMessage(text);
  if (!compact) {
    return { kind: 'empty', lowInformation: true, reason: 'empty_message' };
  }
  if (REACTION_TOKENS.has(compact) || REACTION_ONLY_RE.test(compact)) {
    return { kind: 'reaction', lowInformation: true, reason: 'reaction_only' };
  }
  if (_isAffectionOnly(compact)) {
    return { kind: 'affection', lowInformation: true, reason: 'affection_only' };
  }
  if (CORRECTION_TOKENS.includes(compact)) {
    return { kind: 'correction', lowInformation: true, reason: 'correction_only' };
  }
  return { kind: 'normal', lowInformation: false, reason: '' };
}

function _isAffectionOnly(compact) {
  let rest = compact;
  for (const unit of AFFECTION_UNITS) rest = rest.split(unit).join('');
  if (!rest) return true;
  if (rest.length <= 4 && /^[\u4e00-\u9fff]+$/.test(rest)) {
    if (rest.length === 2 && rest[0] === rest[1]) return true;
    if (['你', '宝宝', '宝贝', '老婆', '头', '脑袋'].some((s) => rest.endsWith(s))) return true;
  }
  if (compact.length >= 2 && [...compact].every((ch) => AFFECTION_CHARS.includes(ch))) return true;
  return false;
}

function _isCorrectionText(compact) {
  if (!compact) return false;
  // ① 开门见山：句首 4 字内有否定/改口。
  const head = compact.slice(0, CORRECTION_HEAD_CHARS);
  if (CORRECTION_HEAD_SOFT_MARKERS.some((m) => head.includes(m))) return true;
  if (CORRECTION_HEAD_MARKERS.some((m) => head.includes(m))) return true;
  // 「不是」要看前一个字：「是不是」是疑问，「这不是/那不是/也不是/都不是」是判断式否定，
  // 只有「不是啦 / 不是这样 / 不是软件」这种真正在否定上文才算纠正。
  if (CORRECTION_NOT_RE.test(head)) return true;
  // ② 明确在纠正信息来源（我说的是 / 写错了 / 记错了）——不限位置，这类写法本身就是在纠正。
  // [dry-run:2026-11-19] 原来还有「以『是』开头且 3~14 字就算纠错」的插件兜底，真数据上把
  // 「是咱俩的功劳」「是啊，太突然了」全判成纠错并抑制记忆，已删；「不是」的宽子串匹配
  // 同样会误伤长句中间的描述性否定（试出来味道不对 / 闻着还是不对），也一并去掉。
  return CORRECTION_RESTATE_MARKERS.some((m) => compact.includes(m));
}

function _isRecentContext(compact) {
  if (RECENT_CONTEXT_DIRECT.some((m) => compact.includes(m))) return true;
  if (compact.includes('最近') && ['互动', '对话', '聊天', '聊过', '发生', '印象'].some((m) => compact.includes(m))) {
    return true;
  }
  return false;
}

function _isVagueFollowup(compact) {
  return VAGUE_FOLLOWUPS.some((m) => compact.includes(m)) && compact.length <= 14;
}

function _isCurrentState(compact) {
  if (!compact || compact.length > 24) return false;
  if (['记得', '记忆', '之前', '以前', '上次', '那次', '按我', '我喜欢', '偏好'].some((m) => compact.includes(m))) {
    return false;
  }
  return CASUAL_STATE_PATTERNS.some((re) => re.test(compact));
}

/** 归一化配置。 */
export function normalizeMemoryRouteConfig(raw = {}) {
  return { enabled: raw?.enabled === true };
}

/**
 * 路由决策。输入一条消息文本 + 配置，输出：
 *   { layer, suppressMemory, guardLine, reason }
 * suppressMemory=true 时，桥接应跳过长期记忆注入（记忆卡 / 向量召回），但保留
 * 即时记忆、人物卡、角色卡、原始上下文。guardLine 追加进 prompt 告诉模型怎么用记忆。
 */
export function routeDecision(text = '', rawConfig = {}) {
  const cfg = normalizeMemoryRouteConfig(rawConfig);
  const compact = compactMessage(text);

  if (!cfg.enabled) {
    return { layer: 'memory_retrieval', suppressMemory: false, guardLine: '', reason: 'route_disabled' };
  }
  if (!compact) {
    return { layer: 'low_information', suppressMemory: true, guardLine: '', reason: 'empty_message' };
  }

  // 1) 强纠错 —— 显式「你记错了/说错了/搞错了」优先于时间窗口：像「你记错了，是上周五」
  //    里的「上周」只是纠正内容的一部分，不是真正在问那个时间段，纠正意图更强，先拦。
  //    （弱纠错「不对吧/不是」不放这里，见第 4 层，避免「刚才那个不对吧」被误吞成纠错。）
  if (CORRECTION_MARKERS.some((m) => compact.includes(m))) {
    return {
      layer: 'current_correction',
      suppressMemory: true,
      guardLine: '对方在纠正你；只回应纠正本身，不要召回或延续旧记忆，别把旧记忆当成对方现在的意思。',
      reason: 'current_correction',
    };
  }

  // 2) 时间窗口 —— 压过最近上下文（「刚才 昨天说的那个」优先按「昨天」的时间范围组织）。
  const tw = parseTimeWindow(text);
  if (tw.active) {
    return {
      layer: 'time_window',
      suppressMemory: false,
      guardLine: `对方问的是「${tw.range}」这段时间的事；只围绕这个时间范围组织记忆，别把范围外的事硬拉进来。`,
      reason: `time_window:${tw.source}`,
    };
  }

  // 3) 最近上下文请求 / 承接 —— 压过弱纠错（「刚才那个不对吧」先贴最近上下文）。
  if (_isRecentContext(compact) || _isVagueFollowup(compact)) {
    return {
      layer: 'recent_context',
      suppressMemory: true,
      guardLine: '对方在问/承接最近的对话；优先贴最近上下文，不要主动翻出旧的长期记忆。',
      reason: 'recent_context',
    };
  }

  // 3.5) 弱纠错 / 否定（「不对」「不是」「其实是」）—— 压过状态寒暄。
  if (_isCorrectionText(compact)) {
    return {
      layer: 'current_correction',
      suppressMemory: true,
      guardLine: '对方在纠正你；只回应纠正本身，不要召回或延续旧记忆，别把旧记忆当成对方现在的意思。',
      reason: 'current_correction',
    };
  }

  // 4) 当前状态寒暄
  if (_isCurrentState(compact)) {
    return {
      layer: 'current_state',
      suppressMemory: false,
      guardLine: '对方问的是当下状态（吃了没/在干嘛/累不累之类）；只用近期且直接命中的记忆回答，别用旧长期记忆描述「现在」。',
      reason: 'current_state',
    };
  }

  // 5) 低信息（含依赖上下文承接的短指代）
  const turn = classifyTurn(text);
  if (turn.lowInformation) {
    return {
      layer: 'low_information',
      suppressMemory: true,
      guardLine: '这条消息信息量很低；贴着当前消息和最近的对话回，不主动展开长期记忆。',
      reason: turn.reason,
    };
  }

  // 依赖最近原始对话承接（多字承接词子串匹配；单字指代只在「开头」且带量词单位才算，
  // 避免「吉他/其他」被误判成指代「他」，也避免「这世界太大了」这类陈述被当成承接）。
  const leadingRef = LEADING_REF_RE.test(compact) && !PLAIN_REPLY_PREFIX_RE.test(compact);
  if (leadingRef || CONTEXT_DEPENDENT_MARKERS.some((m) => compact.includes(m))) {
    return {
      layer: 'recent_context',
      suppressMemory: true,
      guardLine: '对方依赖最近的对话承接；不要把旧长期记忆当成新的检索目标。',
      reason: 'context_dependent_followup',
    };
  }

  // 6) 默认长期记忆
  return { layer: 'memory_retrieval', suppressMemory: false, guardLine: '', reason: 'default' };
}
