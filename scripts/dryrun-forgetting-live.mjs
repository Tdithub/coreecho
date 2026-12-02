/**
 * dryrun-forgetting-live.mjs —— 遗忘曲线 λ0=0.005 的「真链路」试跑（写回副本，不动线上）。
 *
 * 与 dryrun-forgetting.mjs（纯逐条试算）的区别：这里走**真实函数**——
 *   refreshForgetting() 逐天推进（真实部署后 maintainMemoryCard 每天调的正是它），
 *   再 renderMemoryCard() 渲染 QQ 注入块，看「现在浮上来的」一节在衰减前后怎么变。
 *
 * 目的：回答三个「不对再回滚」的判据点——
 *   1. 逐天推进 30 天，weight 落档是否稳重（会不会突然整批进淡化池/遗忘）；
 *   2. 注入块「现在浮上来的」top 记忆，衰减后是温和下沉还是整批消失；
 *   3. clarity 不动、只有 weight 变时，两套遗忘并存的观感是否别扭。
 *
 * 用法：node scripts/dryrun-forgetting-live.mjs [天数=30]
 * 只读线上卡 → 深拷贝副本 → 在副本上跑，绝不写回 C:/Users/.../memory-card.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { refreshForgetting, renderMemoryCard } from '../src/memory-card.js';

const CARD = path.join(os.homedir(), '.dsh', 'coreecho', 'characters', 'char-mw5te5m9', 'memory', 'memory-card.json');
const DAYS = Math.max(1, Number(process.argv[2]) || 30);
const DAY_MS = 86400000;

const raw = fs.readFileSync(CARD).toString('utf8');
const card = JSON.parse(raw);

// 真链路口径：情绪加权 + 分层注入都开（线上正是这样），forgetting 开、λ0=0.005。
const config = {
  emotionWeight: { enabled: true },
  retrieval: { layered: true, retrieveTopK: 6, kappa: 0.3, suppressMu: 0.4 },
  forgetting: { enabled: true, lambda0: 0.005 },
};

// 起始：取今天 0 点，逐天 +DAY_MS（refreshForgetting 用 lastForgetDate 判日，必须每天一个 day key）
const day0 = new Date(); day0.setHours(0, 0, 0, 0);
const start = day0.getTime();

const grabSurfaced = (text) => {
  const i = text.indexOf('## 现在浮上来的');
  if (i < 0) return '';
  const rest = text.slice(i);
  const end = rest.indexOf('\n\n');
  return end < 0 ? rest : rest.slice(0, end);
};

console.log(`卡：${CARD}`);
console.log(`记录：${card.records.length} 条（含 forgotten） ｜ 试跑 ${DAYS} 天 ｜ 模式 exp λ0=0.005`);

const beforeText = renderMemoryCard(card, { platform: 'qq', config });
const beforeSurfaced = grabSurfaced(beforeText);

// 逐天推进
let decayed = 0, fading = 0, forgotten = 0;
for (let k = 1; k <= DAYS; k += 1) {
  const r = refreshForgetting(card, config, start + k * DAY_MS);
  decayed += r.decayed; fading = r.fading; forgotten = r.forgotten;
}

const afterText = renderMemoryCard(card, { platform: 'qq', config });
const afterSurfaced = grabSurfaced(afterText);

// 落档 + weight 总和（衰减量由 refreshForgetting 的返回值报，这里只管最终形态）
let act = 0, fad = 0, forg = 0, wSum = 0;
for (const rec of card.records) {
  if (rec.pinned === true) continue;
  if (rec.forgetState === 'fading') fad += 1;
  else if (rec.forgetState === 'forgotten') forg += 1;
  else act += 1;
  wSum += Number(rec.weight) || 0;
}
console.log(`\n[落档] 活跃 ${act} ｜ 淡化池 ${fad} ｜ 遗忘 ${forg}`);
console.log(`[refreshForgetting 累计] decayed=${decayed} 最终 fading=${fading} forgotten=${forgotten}`);
console.log(`[weight 总和] ${wSum.toFixed(1)}（pinned 跳过不计数）`);

console.log('\n[注入块 · 衰减前]「现在浮上来的」');
console.log(beforeSurfaced || '（无：分层注入未命中或开关未开）');
console.log('\n[注入块 · 衰减后]「现在浮上来的」');
console.log(afterSurfaced || '（无：分层注入未命中或开关未开）');

const unchanged = beforeSurfaced && afterSurfaced && beforeSurfaced === afterSurfaced;
console.log(`\n[观感] 「现在浮上来的」前后 ${unchanged ? '完全一致（排序/内容都没变）' : '有变化（见上对照）'}`);
console.log('[只读] 线上卡未被本脚本写回（本脚本只操作内存副本与 render 输出）');