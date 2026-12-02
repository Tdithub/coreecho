// [localpatch:emotion-route] 中文文本 → 参考音分层档位。
// 对应 voices\xiaojingyu-idol-v1-<tier>\voice.json（15 档：默认 v1 + 下面 14 档）。
// 顺序 = 优先级，越具体的规则越靠前；命中第一条即返回。
export const ZH_EMOTION_RULES = [
  ['angry', /生气|气死|气炸|烦死|讨厌你|不理你|闭嘴|过分|凶你/],
  ['coquettish', /人家|抱抱|亲亲|不许|撒娇|黏人|要你陪|嘛[~～]?$/],
  ['shy', /不好意思|害羞|脸红|别这样|唔[~…]|那个……/],
  ['laugh', /哈哈|嘿嘿|hhh|笑死|笑出声|太逗|逗你玩/i],
  ['playful', /略略|才不|你猜|调皮|哼[~～]|逗你的/],
  ['excited', /太好了|好耶|太棒|等不及|迫不及待|好兴奋|冲[!！]/],
  ['surprised', /真的吗|不会吧|居然|天哪|吓我一跳|吓到|惊讶|啊[?？]/],
  ['soft', /对不起|抱歉|可能吧|大概吧|一点点|算了|我没事/],
  ['sad', /难过|伤心|委屈|想哭|哭了|失落|不要了/],
  ['tired', /好累|累死|没力气|不想动|撑不住|疲惫|困得不行/],
  ['sleepy', /晚安|睡觉|好困|困了|打哈欠|眯一会儿|早点睡/],
  ['gentle', /别怕|我在呢|我在呀|陪着你|慢慢来|不着急|抱一下|乖/],
  ['serious', /认真|说实话|其实我|应该|必须|需要你|正经/],
  ['happy', /开心|高兴|笑嘻嘻|心情好|舒服|舒服多/]
];

/** 允许用 config 里 socialV2.voice.tts.emotionMap（{tier: 正则源码}）逐档覆盖默认规则。 */
export function zhEmotionRules(map) {
  if (!map || typeof map !== 'object') return ZH_EMOTION_RULES;
  return ZH_EMOTION_RULES.map(([tier, re]) => {
    const pat = map[tier];
    return [tier, typeof pat === 'string' && pat ? new RegExp(pat, 'i') : re];
  });
}

/** 返回档名（happy/excited/...）或 ''（不认识 → 用默认音色）。 */
export function pickZhEmotionTier(say, map) {
  const text = String(say ?? '');
  for (const [tier, re] of zhEmotionRules(map)) if (re.test(text)) return tier;
  return '';
}