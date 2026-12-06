// [localpatch:intent-detect] 消息意图识别（命令/询问/倾诉/分享/寒暄）。
//
// 纯函数、零 IO、零 import：规则兜底（确定性），可注入模型 refine（detectIntentWithModel）。
// 这是「命令 vs 闲聊」路由的前提——终端据 intent 决定「走工具 / 共情 / 回答」。
export const INTENT_DETECT_VERSION = 1;

export const INTENT_LABELS = Object.freeze({
  command: '命令',
  question: '询问',
  vent: '倾诉',
  share: '分享',
  greeting: '寒暄',
});

// 意图 → 回想目的（core/recall-purpose 的 RECALL_PURPOSES 子集）：命令→计划、询问→回答、倾诉→调节、其余→回答。
export const INTENT_TO_PURPOSE = Object.freeze({
  command: 'plan',
  question: 'answer',
  vent: 'regulate',
  share: 'answer',
  greeting: 'answer',
});

// 规则按优先级：命令 > 寒暄 > 倾诉 > 询问 > 分享（兜底）。
// 「帮我查一下为什么」→ 命令（帮我）优先；「在吗」→ 寒暄优先于询问（含「吗」）。
// 去掉 去/跑/弄 这类歧义动词（「我今天去爬山了」是分享，不是命令）。
const COMMAND_RE = /(帮我|给我|替我|麻烦你|请|做|设|查|记|打开|关闭|定时|提醒|叫我|启动|停止|执行|下载|安装|写|改|删除|搜索|搜)/;
const VENT_RE = /(好累|好烦|难过|委屈|生气|哭|难受|压力|崩溃|孤独|无聊|想哭|烦死|气死|不开心|伤心|焦虑|害怕|郁闷|低落)/;
const QUESTION_RE = /(吗|呢|什么|为什么|怎么|是不是|能不能|可不可以|多少|哪个|谁|哪|几|？|\?)/;
const GREETING_RE = /^(在吗|在不在|你好|早|早安|晚安|哈喽|嗨|hello|hi|早上好|晚上好|下午好|好久不见)[\s!！。.~～？?]*$/i;

/**
 * 规则意图识别（同步、确定）。
 * @param {string} text
 * @returns {{intent:string, confidence:number, evidence:string}}
 */
export function detectIntent(text) {
  const t = String(text ?? '').trim();
  if (!t) return { intent: 'share', confidence: 0, evidence: '空消息' };
  if (COMMAND_RE.test(t)) return { intent: 'command', confidence: 0.7, evidence: '祈使/请求动词' };
  if (GREETING_RE.test(t)) return { intent: 'greeting', confidence: 0.6, evidence: '寒暄词' };
  if (VENT_RE.test(t)) return { intent: 'vent', confidence: 0.6, evidence: '情绪词' };
  if (QUESTION_RE.test(t)) return { intent: 'question', confidence: 0.7, evidence: '疑问词' };
  return { intent: 'share', confidence: 0.3, evidence: '默认（分享/闲聊）' };
}

const INTENT_SYSTEM = '把这句话归成 5 类之一：command(命令/要你做事)、question(询问)、vent(倾诉/情绪宣泄)、share(分享/闲聊)、greeting(寒暄)。只回一个英文单词。';

function parseIntentAnswer(answer) {
  const a = String(answer ?? '').trim().toLowerCase();
  for (const [intent, label] of Object.entries(INTENT_LABELS)) {
    if (a.includes(intent) || a.includes(label)) return { intent, confidence: 0.9, evidence: '模型' };
  }
  return null;
}

/**
 * 模型意图识别（异步）：complete 可用时优先问模型，失败/解析不出就退回规则兜底。
 * @param {string} text
 * @param {Function} [complete]  complete({system,text}) => string；不给就纯规则
 */
export async function detectIntentWithModel(text, complete = null) {
  if (typeof complete !== 'function') return detectIntent(text);
  try {
    const answer = await complete({ system: INTENT_SYSTEM, text: String(text ?? '') });
    const parsed = parseIntentAnswer(answer);
    if (parsed) return parsed;
  } catch { /* 落到规则兜底 */ }
  return detectIntent(text);
}
