// [localpatch:affect] 每轮的情绪判定（规则版，零模型调用）。
//
// 为什么要有它：唤醒提示词里原本只有【此刻的心气】——那是她**自己**持续几天的情绪，
// 每 6 小时衰减一次，跟眼前这句话没关系。用户要的是「每次输出都带一次情绪判定」：
// 收到这句消息时，先判一下对方现在是什么情绪，再决定用哪种语气接。
//
// 取长补短（借 AstrBot 记忆插件的思路，不搬它的状态机）：
//   · 判定**不花模型**——六张关键词表打分取最大，纯字符串匹配，微秒级；
//   · 只产出一段 ≤180 字的气口提示，拼进 prompt，不做后处理改写；
//   · 判定不出来（neutral）就整段不加，零成本、零噪声。
// 刻意没做的：调 llama.cpp 判情绪（单条 ~5s，会把唤醒拖垮）、按事件加权衰减（那是她自己的心气，已有）。

/** 六种语气 + 平常。顺序就是平票时的优先级：先照顾情绪，再谈事。 */
export const TONE_ORDER = ['vulnerable', 'distressed', 'serious', 'warm', 'nostalgic', 'playful'];

export const TONE_LABELS = {
  vulnerable: '有点脆弱、需要被接住',
  distressed: '在烦、在气头上',
  serious: '在认真说事',
  warm: '在亲近你',
  nostalgic: '在怀念以前',
  playful: '在闹、在开玩笑',
  neutral: '平常',
};

/** 关键词表。只放多字词，避免单字乱命中；同一条消息可以命中多张表，按命中长度加权。 */
export const TONE_TABLES = {
  vulnerable: [
    '难过', '想哭', '哭了', '委屈', '伤心', '不开心', '崩溃', '撑不住', '受不了了', '难受',
    '心累', '好累', '孤独', '害怕', '焦虑', '失眠', '睡不着', '压力大', '没人懂', '对不起',
  ],
  distressed: [
    '烦死', '好烦', '烦人', '气死', '生气', '讨厌', '无语', '离谱', '火大', '别烦我',
    '受够了', '凭什么', '什么玩意', '忍不了',
  ],
  serious: [
    '说实话', '正经说', '说真的', '认真说', '跟你说个事', '我得说', '必须说', '重要的事',
    '严肃', '讲道理',
  ],
  warm: [
    '想你', '喜欢你', '爱你', '抱抱', '谢谢你', '辛苦', '晚安', '陪你', '摸摸', '亲亲',
    '乖', '早点睡',
  ],
  nostalgic: [
    '以前', '那时候', '小时候', '记得吗', '还记得', '当年', '好久以前', '那次',
    '过去', '刚认识那会',
  ],
  playful: [
    '哈哈', '笑死', '乐死', '绷不住', '笑不活', '逗你', '离谱', '开个玩笑', '嘿嘿', '草',
  ],
};

/** 每种语气该怎么接（≤40 字，口语，别写成说明书）。 */
export const TONE_GUIDANCE = {
  vulnerable: '先接住情绪，少开玩笑，别急着讲道理。',
  distressed: '别跟他对着杠，先顺着接一句，再谈事。',
  serious: '正经一点，把话说清楚，别插科打诨。',
  warm: '别端着，回得亲近一点，可以主动提一句你记得的小事。',
  nostalgic: '可以顺着他想起旧事；记不清就说记不清，别硬编细节。',
  playful: '可以放开逗，接梗比讲道理重要。',
  neutral: '',
};

/**
 * 判一条消息的语气。纯规则、无副作用。
 * @returns {{tone:string, score:number, hits:string[], neutral:boolean}}
 */
export function judgeTurnTone(text) {
  const s = String(text ?? '');
  if (!s.trim()) return { tone: 'neutral', score: 0, hits: [], neutral: true };
  const scores = {};
  const hits = {};
  for (const tone of TONE_ORDER) {
    let score = 0;
    const found = [];
    for (const word of TONE_TABLES[tone] ?? []) {
      if (s.includes(word)) {
        // 长词更有信息量：两字词算 2，三字以上算 3，单字词算 1（不足以单独判定）。
        score += word.length >= 3 ? 3 : (word.length === 2 ? 2 : 1);
        found.push(word);
      }
    }
    scores[tone] = score;
    hits[tone] = found;
  }
  let best = 'neutral';
  let bestScore = 0;
  for (const tone of TONE_ORDER) {
    if (scores[tone] > bestScore) {
      best = tone;
      bestScore = scores[tone];
    }
  }
  // 分数太低（只有 1 个两字词）就不算判定出来，宁可不说。
  if (bestScore < 2) return { tone: 'neutral', score: bestScore, hits: [], neutral: true };
  return { tone: best, score: bestScore, hits: hits[best], neutral: false };
}

/**
 * 把判定结果（+ 她自己的心气）拼成一段气口提示。
 * @param {{tone:string, score:number}} verdict
 * @param {{emotion?:string, intensity?:number}|null} mood 她自己的心气（可选）
 * @param {{maxChars?:number}} options
 */
export function affectPromptLine(verdict, mood = null, options = {}) {
  const maxChars = Number.isFinite(Number(options.maxChars)) ? Math.max(60, Number(options.maxChars)) : 180;
  const tone = verdict && verdict.tone ? verdict.tone : 'neutral';
  if (tone === 'neutral' || !TONE_GUIDANCE[tone]) return '';
  const parts = [`【这一句的情绪】他这会儿${TONE_LABELS[tone] || ''}。${TONE_GUIDANCE[tone]}`];
  // 她自己的心气跟对方情绪打架时，额外提醒一句：别把脾气撒到眼前这个人身上。
  const emotion = String(mood?.emotion ?? '');
  const intensity = Number(mood?.intensity) || 0;
  if (intensity >= 40 && (emotion === '烦躁' || emotion === '疲惫') && (tone === 'vulnerable' || tone === 'warm')) {
    parts.push('你自己也不在状态，先压一压，别把脾气带给他。');
  }
  parts.push('（判断用，不用念出来。）');
  let out = `\n\n${parts.join('')}`;
  if (out.length > maxChars) out = `${out.slice(0, maxChars - 1)}…`;
  return out;
}
