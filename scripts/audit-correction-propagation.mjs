// 只读合成复现：记忆纠正后，旧记录是否仍进入好感 / 回想 / 睡眠重放。
// 不读写仓库里的任何数据文件，只调用 core/ 的纯函数。
// 用法：node scripts/audit-correction-propagation.mjs
const BASE = new URL('../core/', import.meta.url).href;
const mc = await import(BASE + 'memory-card.js');
const lk = await import(BASE + 'liking.js');
const cons = await import(BASE + 'memory-consolidation.js');
const mm = await import(BASE + 'mind-model.js');

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const DAY = 86400000;

const cfg = mc.normalizeMemoryCardConfig({
  metacognition: { enabled: true },
  emotionWeight: { spacing: { enabled: true }, recharge: { enabled: true } },
});
const likeCfg = lk.normalizeLikingConfig({ enabled: true });
const consCfg = cons.normalizeConsolidationConfig({ enabled: true });

const NEG = {
  text: '主人答应我的事没做到，我很难过很生气',
  title: '主人失约',
  source: 'qq-owner',
  tags: ['owner'],
  senderId: '111',
  conversationKey: 'private:111',
  isOwner: true,
  createdAt: NOW - 2 * DAY,
  sourceId: 'old1',
  emotion: { label: 'anger', Vpos: 0.05, Vneg: 0.9, V: -0.85, A: 0.9, I: 0.9, R: 0.8, C: 0.5, S: 0.1 },
};
const FIX = { note: '他其实只是迟到了，没有失约', correctedText: '主人那天只是迟到了半小时，并没有失约', now: NOW };

function newCard() {
  const card = mc.createEmptyCard(NOW);
  const added = mc.addMemoryRecord(card, NEG, cfg, NOW - 2 * DAY);
  return { card, old: added.record ?? added };
}
const pick = (r) => ({
  id: r.id, source: r.source, corrects: r.corrects,
  weight: r.weight, weight0: r.weight0, confidence: r.confidence,
  eLabel: r.eLabel, vp: r.eValencePos, vn: r.eValenceNeg, correctedAt: r.correctedAt,
  text: r.text,
});
const likingView = (a) => ({
  net: a.net, netRaw: a.netRaw, count: a.count, skipped: a.skipped,
  evidence: a.evidence.map((e) => ({ id: e.id, w: e.weight, c: e.confidence, vp: e.vp, vn: e.vn })),
});

console.log('=== 1. 纠正前 ===');
const { card, old } = newCard();
console.log('old:', JSON.stringify(pick(old)));
console.log('liking:', JSON.stringify(likingView(lk.liking('owner', card.records, likeCfg))));

console.log('=== 2. 纠正 ===');
const corr = mc.correctMemoryRecord(card, old.id, FIX);
console.log('corr:', JSON.stringify(corr));
const oldAfter = card.records.find((r) => r.id === old.id);
const rev = card.records.find((r) => r.id === corr.revisionId);
console.log('old after:', JSON.stringify(pick(oldAfter)));
console.log('revision:', JSON.stringify(pick(rev)));

console.log('=== 3. 纠正后好感 ===');
const agg1 = lk.liking('owner', card.records, likeCfg);
console.log('liking:', JSON.stringify(likingView(agg1)));
console.log('旧记录仍在 evidence:', agg1.evidence.some((e) => e.id === old.id));

console.log('=== 4. 回想命中后的 confidence 回冲 ===');
const c0 = { conf: oldAfter.confidence, weight: oldAfter.weight, recallCount: oldAfter.recallCount };
const touched = mc.touchMemories(card, '主人失约那天我很难过很生气', NOW + 3600000, cfg, null);
const afterTouch = card.records.find((r) => r.id === old.id);
console.log('touched:', touched, 'before:', JSON.stringify(c0),
  'after:', JSON.stringify({ conf: afterTouch.confidence, weight: afterTouch.weight, recallCount: afterTouch.recallCount }));

console.log('=== 5. 人物认知 ===');
const cog = mm.cognize('主人失约那天', 'decide', card.records, 0, 'owner',
  { likingCfg: likeCfg, now: NOW + 2 * 3600000, kappaLike: 0 });
console.log('mood:', JSON.stringify({ vp: cog.mood?.vp, vn: cog.mood?.vn, net: cog.mood?.net }));
console.log('liking:', JSON.stringify(cog.liking));
console.log('recalled:', JSON.stringify(cog.recalled));

console.log('=== 6. 合成睡眠重放（weight 抬到 8 以便进入重放） ===');
const { card: cSleep, old: sOld0 } = newCard();
const sOld = cSleep.records.find((r) => r.id === sOld0.id);
sOld.weight = 8; sOld.weight0 = 8;
const corrSleep = mc.correctMemoryRecord(cSleep, sOld.id, FIX);
const sRev = cSleep.records.find((r) => r.id === corrSleep.revisionId);
let cur = cSleep.records;
console.log('before sleep:', JSON.stringify({
  old: { w: sOld.weight, conf: sOld.confidence },
  rev: { w: sRev.weight, conf: sRev.confidence },
}));
for (let i = 1; i <= 4; i++) {
  const res = cons.sleepConsolidate(cur, consCfg, NOW + i * DAY);
  cur = res.records.map((r) => ({ ...r }));
  const o = cur.find((r) => r.id === sOld.id);
  const rv = cur.find((r) => r.id === sRev.id);
  console.log('night', i, JSON.stringify({
    replayed: res.replayed, oldW: o.weight, oldConf: o.confidence, oldVn: o.eValenceNeg,
    revW: rv.weight, revConf: rv.confidence,
  }));
}

console.log('=== 7. 两记录场景（旧负 + 一条正）：confidence 折减只改权重占比 ===');
{
  const card2 = mc.createEmptyCard(NOW);
  const add = (o) => mc.addMemoryRecord(card2, o, cfg, NOW - 2 * DAY).record;
  const neg = add(NEG);
  add({
    text: '主人记得我喜欢的花，特意带了回来', title: '主人带花', source: 'qq-owner', tags: ['owner'],
    senderId: '111', conversationKey: 'private:111', createdAt: NOW - 1 * DAY, sourceId: 'p1',
    emotion: { label: 'joy', Vpos: 0.8, Vneg: 0.0, V: 0.8, A: 0.5, I: 0.6, R: 0.4, C: 0.4, S: 0.1 },
  });
  const b = lk.liking('owner', card2.records, likeCfg);
  mc.correctMemoryRecord(card2, neg.id, FIX);
  const a = lk.liking('owner', card2.records, likeCfg);
  console.log('before:', JSON.stringify({ net: b.net, netRaw: b.netRaw, ev: b.evidence.map((e) => e.id) }));
  console.log('after :', JSON.stringify({ net: a.net, netRaw: a.netRaw, ev: a.evidence.map((e) => ({ id: e.id, c: e.confidence })) }));
}
