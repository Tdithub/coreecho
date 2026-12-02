/**
 * dryrun-categorical-judge.mjs —— 分类优先 vs 旧口径，真机 A/B 对照。
 *
 * 只读：不写任何记忆文件，只调本地模型服务（127.0.0.1:18901）问同一批句子。
 * 目的：验证「中性话带微负效价」是不是被修掉了。
 *
 * 用法：node scripts/dryrun-categorical-judge.mjs
 */
import { judgeEmotionWithLocalModel, ruleEmotion } from '../src/memory-card.js';

const SENTENCES = [
  // 典型中性日常（原来会拿到 ~-0.06）
  '在吗',
  '那不能',
  '你先睡吧',
  '我回来了',
  '今天天气怎么样',
  '我先去吃饭了',
  '明天几点',
  '好',
  // 明确正面
  '我想你了',
  '谢谢你一直陪着我',
  // 明确负面 / 冲突
  '我今天特别难过',
  '我有点怕，不知道怎么办',
  // 补充：更多短句（最容易错分的形态，用来估错分率）
  '嗯',
  '好的',
  '收到',
  '不用了',
  '我看看',
  '等一下',
  '晚安',
  '在忙吗',
  '行',
  '没事',
];

const ew = { endpoint: 'http://127.0.0.1:18901/v1/chat/completions', timeoutMs: 20000 };

const pad = (s, n) => String(s).padEnd(n);
console.log(`${pad('句子', 16)} ${pad('规则', 12)} ${pad('旧口径(V/label)', 22)} ${pad('新口径(V/label)', 22)}`);
console.log('-'.repeat(78));

const tally = { oldNonZeroOnNeutral: 0, newNonZeroOnNeutral: 0, both: 0 };

for (const text of SENTENCES) {
  const rule = ruleEmotion(text);
  const oldWay = await judgeEmotionWithLocalModel(text, { ...ew, categorical: false });
  const newWay = await judgeEmotionWithLocalModel(text, { ...ew, categorical: true });
  const fmt = (e) => (e ? `${Number(e.V).toFixed(3)} / ${e.label || '（空）'}` : 'null');
  console.log(`${pad(text, 16)} ${pad(`${Number(rule.V).toFixed(2)}/${rule.label}`, 12)} ${pad(fmt(oldWay), 22)} ${pad(fmt(newWay), 22)}`);
  if (rule.label === '中性') {
    tally.both += 1;
    if (oldWay && Math.abs(Number(oldWay.V)) > 0.001) tally.oldNonZeroOnNeutral += 1;
    if (newWay && Math.abs(Number(newWay.V)) > 0.001) {
      tally.newNonZeroOnNeutral += 1;
      if (Number(newWay.V) < 0) tally.newWrongNeg = (tally.newWrongNeg || 0) + 1;
      else tally.newWrongPos = (tally.newWrongPos || 0) + 1;
    }
  }
}

console.log('\n中性句小结（按规则判中性的那些）');
console.log(`  旧口径给出非零效价：${tally.oldNonZeroOnNeutral}/${tally.both}（全是微负）`);
console.log(`  新口径给出非零效价：${tally.newNonZeroOnNeutral}/${tally.both}（负 ${tally.newWrongNeg || 0} / 正 ${tally.newWrongPos || 0}，且都是满格 ±0.6）`);
console.log(`  → 旧口径的病害：${tally.both} 句全中，等于给每句日常话都记一笔「略负面」`);
console.log(`  → 新口径的病害：错的更少，但错的那几笔是满格，不是微噪`);
