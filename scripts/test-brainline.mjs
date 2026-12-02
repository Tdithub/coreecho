// [localpatch:brainline] brainline 回归（离线，临时目录 + 假时钟）：
//   1. 默认 enabled:false → 不收不落盘；开了才收；
//   2. 双维逐出：3 天时间窗 + 条数上限，且**按 ts 不按 at**（补历史消息场景）；
//   3. 出站回流 dir:'out'；seed 导入（筛选/幂等/上限/非双写）；
//   4. 第二道闸：绕过 perceive 直接写脏文本被 assertSafeOutput 拦；
//   5. recent/stats/prune 与跨实例重载；超限整份重写 + .1 滚动。
// 运行：node scripts/test-brainline.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBrainline, BRAINLINE_VERSION, DEFAULT_BRAINLINE_CONFIG } from '../src/brainline.js';
import { perceive } from '../src/perceive.js';

let pass = 0;
const ok = (cond, label) => { assert.ok(cond, label); pass += 1; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brainline-'));
const file = path.join(tmp, 'brainline.jsonl');
const DAY = 24 * 3600_000;
const T0 = Date.parse('2026-11-21T10:00:00Z');

const clock = (t) => () => t;
const mk = (perceived, ctx) => perceived;

// ── 1. 默认关：不生效、不落盘 ──────────────────────────────────────────────
ok(DEFAULT_BRAINLINE_CONFIG.enabled === false, '默认 enabled:false（灰度纪律）');
ok(DEFAULT_BRAINLINE_CONFIG.maxEvents === 2000, 'maxEvents=2000（m01730 定）');
ok(DEFAULT_BRAINLINE_CONFIG.maxAgeMs === 3 * DAY, '窗口 3 天（m01633 定）');
const offLine = createBrainline({ file, now: clock(T0) });
const p1 = perceive({ surface: 'qq', venue: 'private', who: 'private:1', text: '晚上吃什么', ts: T0 }, { now: clock(T0) });
ok(offLine.ingest(p1) === null, '关着 → ingest 返回 null');
ok(offLine.stats().total === 0, '关着 → 不累积');
ok(!fs.existsSync(file), '关着 → 不建文件');

// ── 2. 开了才收，一行形状完整 ─────────────────────────────────────────────
const bl = createBrainline({ file, now: clock(T0), config: { enabled: true } });
const rec1 = bl.ingest(p1, { conversationKey: 'private:1', relation: 4 });
ok(rec1 && rec1.v === BRAINLINE_VERSION && rec1.dir === 'in', '入站 dir:in');
ok(typeof rec1.id === 'string' && rec1.id.startsWith('ev_'), '有 id');
ok(rec1.ts === T0, 'ts 用事件时刻');
ok(rec1.text === '晚上吃什么', 'text 保留');
ok(rec1.e && typeof rec1.e.V === 'number', 'e 情绪块在');
ok(rec1.p && typeof rec1.p.salience === 'number', 'p 四因子块在');
ok(rec1.attn && typeof rec1.attn.p === 'number', 'attn 打分在');
ok(['act', 'maybe', 'quiet'].includes(rec1.attn.verdict), 'attn.verdict 合法');
ok(typeof rec1.attn.factors.threat === 'number' && typeof rec1.attn.factors.priming === 'number', '§9 威胁/启动因子字段存在（v19 权重 0.1）');
ok(Object.isFrozen(rec1), '返回记录冻结');
ok(fs.existsSync(file), '开着 → 落盘');
ok(fs.readFileSync(file, 'utf8').trim().split('\n').length === 1, '一行一条');

// ── 3. 五因子：好感（relation）与情景（同会话）真的进分 ────────────────────
// 同会话 + relation 4 → ctx 因子 1、like 因子 1
const ctxHit = bl.ingest(perceive({ surface: 'qq', venue: 'private', text: '还记得我上次说的吗', ts: T0 + 1000 }, { now: clock(T0 + 1000) }),
  { conversationKey: 'private:1', relation: 4 });
ok(ctxHit.attn.factors.ctx === 1, `同会话 ctx=1（实际 ${ctxHit.attn.factors.ctx}）`);
ok(ctxHit.attn.factors.like === 1, `relation 4 → like=1（实际 ${ctxHit.attn.factors.like}）`);
// 冷启动（无历史）+ relation null → like=0，不猜
const coldFile = path.join(tmp, 'cold.jsonl');
const cold = createBrainline({ file: coldFile, now: clock(T0), config: { enabled: true } });
const coldRec = cold.ingest(perceive({ surface: 'bili', venue: 'public', text: '第一次见', ts: T0 }, { now: clock(T0) }), {});
ok(coldRec.attn.factors.like === 0, 'relation 缺 → like=0（不猜）');
ok(coldRec.attn.factors.mood === 0, '没传心境 → mood=0（不猜）');
ok(coldRec.attn.factors.ctx === 0.5, '冷启动 ctx=0.5 中性');

// 心境共振：同向 → 高
const moodBl = createBrainline({ file: path.join(tmp, 'mood.jsonl'), now: clock(T0), config: { enabled: true } });
const moodRec = moodBl.ingest(
  perceive({ surface: 'qq', text: '今天好开心', ts: T0 }, { emotion: { Vpos: 0.8 }, now: clock(T0) }),
  { mood: { Vpos: 0.7 } },
);
ok(moodRec.attn.factors.mood === 0.9, `同向心境 mood=0.9（实际 ${moodRec.attn.factors.mood}）`);

// ── 4. 出站回流 ───────────────────────────────────────────────────────────
const outRec = bl.ingestOutbound({ surface: 'qq', venue: 'private', who: 'self', text: '我去吃饭了', decision: '趋近', ts: T0 + 2000 },
  { conversationKey: 'private:1' });
ok(outRec.dir === 'out', '出站 dir:out');
ok(outRec.text === '我去吃饭了', '出站文本在');

// ── 5. 时间窗逐出（按 ts 不按 at）────────────────────────────────────────
const oldTs = T0 - 4 * DAY; // 4 天前
const stale = bl.ingest(perceive({ surface: 'qq', text: '四天前的话', ts: oldTs }, { now: clock(T0 + 3000) }), {});
ok(stale.ts === oldTs, '补历史消息：ts 保持四天前，不按处理时刻 at');
const pruned = bl.prune(T0 + 3000);
ok(pruned >= 1, `时间窗逐出至少 1 条（实际 ${pruned}）`);
ok(bl.recent({ limit: 50 }).every((ev) => T0 + 3000 - ev.ts <= 3 * DAY), '窗口内不再有四天前的事件');

// ── 6. 条数上限 ───────────────────────────────────────────────────────────
const capFile = path.join(tmp, 'cap.jsonl');
const cap = createBrainline({ file: capFile, now: clock(T0), config: { enabled: true, maxEvents: 5 } });
for (let i = 0; i < 9; i += 1) {
  cap.ingest(perceive({ surface: 'qq', text: `第 ${i} 条`, ts: T0 + i * 1000 }, { now: clock(T0 + i * 1000) }), {});
}
ok(cap.stats().total === 9, '未 prune 前全部在内存');
const removedByCount = cap.prune(T0 + 9000);
ok(removedByCount === 4, `条数裁掉 4 条（实际 ${removedByCount}）`);
ok(cap.stats().inWindow === 5, '裁完只剩 5 条');
// 裁掉的是最老的
ok(cap.recent({ limit: 10 }).at(-1).text === '第 4 条', '留最新的 5 条');

// ── 7. seed 导入：筛选 / 幂等 / 上限 / 不回写记忆卡 ────────────────────────
const seedFile = path.join(tmp, 'seed.jsonl');
const seedBl = createBrainline({ file: seedFile, now: clock(T0), config: { enabled: true, seedMax: 3 } });
const card = { records: [
  { id: 'mem_a', title: '初次相遇', text: '在群里第一次说话', importance: 90, pinned: false, anchor: true, createdAt: '2026-11-01T00:00:00Z', eValencePos: 0, eValenceNeg: 0.1, eArousal: 0.2, eIntensity: 0.3, eRelevance: 0.9, eLabel: '约定' },
  { id: 'mem_b', title: '普通日常', text: '吃了个饭', importance: 10, pinned: false, anchor: false, createdAt: '2026-11-02T00:00:00Z' },
  { id: 'mem_c', title: '置顶约定', text: '说好一起看番', importance: 40, pinned: true, anchor: false, createdAt: '2026-11-03T00:00:00Z' },
  { id: 'mem_d', title: '重要的事', text: '她说想学吉他', importance: 70, pinned: false, anchor: false, createdAt: '2026-11-04T00:00:00Z' },
] };
const seed1 = seedBl.seed({ records: card.records });
ok(seed1.added === 3, `只导 pin/anchor/importance>=60 的 3 条（实际 ${seed1.added}）`);
ok(seed1.skipped === 0, '首轮无跳过');
const seed2 = seedBl.seed({ records: card.records });
ok(seed2.added === 0 && seed2.skipped === 3, 'cardId 幂等：重复 seed 不新增');
ok(seedBl.recent({ limit: 10 }).filter((e) => e.dir === 'seed').length === 3, 'seed 事件标记 dir:seed');
const seedRec = seedBl.recent({ limit: 10 }).find((e) => e.ref.cardId === 'mem_a');
ok(seedRec.ts === T0, 'seed 的 ts = 导入时刻（不白导，骨架 §2.5）');
ok(seedRec.ref.originalAt === '2026-11-01T00:00:00Z', 'createdAt 留作 ref.originalAt 元数据');
ok(seedRec.e.source === 'seed', 'seed 情绪来源标记');
// 不回写记忆卡：传入对象未被改动
ok(JSON.stringify(card).includes('普通日常'), '记忆卡对象未被改动（单向流动）');

// seedMax 截断
const tinyFile = path.join(tmp, 'tiny.jsonl');
const tiny = createBrainline({ file: tinyFile, now: clock(T0), config: { enabled: true, seedMax: 1 } });
const tinyRes = tiny.seed({ records: card.records });
ok(tinyRes.added === 1, `seedMax=1 只导 1 条（实际 ${tinyRes.added}）`);

// ── 8. 第二道闸：绕过 perceive 直接写脏文本 ────────────────────────────────
const gateFile = path.join(tmp, 'gate.jsonl');
const gate = createBrainline({ file: gateFile, now: clock(T0), config: { enabled: true } });
const dirtyEvent = {
  version: 1, ts: T0,
  envelope: { surface: 'qq', venue: 'private', text: '我的身份证 110101199003077777 密码 abc12345', kind: 'message' },
  emotion: { I: 0.5 }, factors: { salience: 0.5 },
};
const dirtyRec = gate.ingest(dirtyEvent, {});
ok(dirtyRec.text === '', '第二道闸：脏文本不落正文');
ok(dirtyRec.textDropped.startsWith('privacy-blocked'), `丢因标注（实际 ${dirtyRec.textDropped}）`);
ok(!fs.readFileSync(gateFile, 'utf8').includes('110101199003077777'), '盘上没有身份证号');

// ── 9. recent 过滤 + 冻结快照 ─────────────────────────────────────────────
const filtered = bl.recent({ venue: 'private', limit: 5 });
ok(filtered.length > 0 && filtered.every((e) => e.venue === 'private'), 'recent 按 venue 过滤');
ok(Object.isFrozen(filtered), 'recent 返回冻结数组');
ok(Object.isFrozen(filtered[0]), '快照条目冻结');

// ── 10. 跨实例重载 ───────────────────────────────────────────────────────
const before = bl.stats().total;
const reloaded = createBrainline({ file, now: clock(T0 + 4000), config: { enabled: true } });
ok(reloaded.stats().total === before, `重载同一文件条数一致（${reloaded.stats().total} / ${before}）`);
ok(reloaded.recent({ limit: 50 }).length > 0, '重载后能读回事件');

// ── 11. 超限整份重写 + .1 滚动 ───────────────────────────────────────────
const rollFile = path.join(tmp, 'roll.jsonl');
const roll = createBrainline({ file: rollFile, now: clock(T0), config: { enabled: true, maxEvents: 3 } });
for (let i = 0; i < 8; i += 1) {
  roll.ingest(perceive({ surface: 'qq', text: `滚动 ${i}`, ts: T0 + i * 1000 }, { now: clock(T0 + i * 1000) }), {});
}
ok(fs.existsSync(`${rollFile}.1`), '超过 2×maxEvents 触发重写并留 .1');
const rollLines = fs.readFileSync(rollFile, 'utf8').trim().split('\n');
ok(rollLines.length <= 6, `重写后当前文件回上限内（实际 ${rollLines.length} 行，2×3=6）`);

// ── 12. 坏行容错 ─────────────────────────────────────────────────────────
const badFile = path.join(tmp, 'bad.jsonl');
fs.writeFileSync(badFile, `{"v":1,"id":"ev_x","ts":${T0},"text":"好的"}\n不是 JSON\n{"v":1,"id":"ev_y","ts":${T0 + 1},"text":"也好"}\n`, 'utf8');
const bad = createBrainline({ file: badFile, now: clock(T0 + 2), config: { enabled: true } });
ok(bad.stats().total === 2, '坏行跳过，好的行读回（不让整份文件失效）');

// ── 13. p 的保真度：未测量的四因子写 null，不写 0 ────────────────────────
// 真实踩过：seed 行的 p 里 novelty/surprise/intensity/relevance 全是 0，而 salience 是 1。
// 0 的语义是「测了，结果是零」；这些行压根没测过，必须写 null（source 标明折算来源）。
const inRec = bl.recent({ limit: 50 }).find((e) => e.dir === 'in');
ok(inRec && inRec.p.source === 'perceive', `入站行 source=perceive（实际 ${inRec && inRec.p.source}）`);
ok(inRec && typeof inRec.p.novelty === 'number' && typeof inRec.p.surprise === 'number', '入站行四因子是测出来的数字');
ok(seedRec.p.novelty === null && seedRec.p.surprise === null, 'seed 行四因子写 null（未测）');
ok(seedRec.p.intensity === null && seedRec.p.relevance === null, 'seed 行 intensity/relevance 也是 null');
ok(typeof seedRec.p.salience === 'number' && seedRec.p.salience > 0, 'seed 行 salience 仍然有值（由 importance 折算）');
ok(seedRec.p.source === 'card-importance', `seed 行 source=card-importance（实际 ${seedRec.p.source}）`);
const outRow = bl.recent({ limit: 50 }).find((e) => e.dir === 'out');
ok(outRow && outRow.p.source === 'outbound' && outRow.p.novelty === null, '出站行 source=outbound 且四因子 null');

// ── 14. salience 必须从 perceive 顶层传进来（真实数据抓到的 bug）───────────
// perceive() 返回 { factors: {四个子因子}, salience } —— salience 在**顶层**，不在 factors 里。
// 早先 ingest() 只传 perceived.factors，p.salience 于是恒为 0、attention 的 base 因子恒 0。
// 822 条真实记忆卡全喂一遍才看出来（沙盒夹具当时没断言这件事）。
const crafted = perceive(
  { surface: 'qq', kind: 'message', text: '这句话以前从没出现过', ts: T0 + 9000 },
  { emotion: { I: 1, R: 1 }, history: { recentTexts: ['完全不相干的内容'] }, now: clock(T0 + 9000) },
);
ok(crafted.salience > 0, `perceive 的 salience 在顶层且大于 0（实际 ${crafted.salience}）`);
ok(crafted.factors.salience === undefined, 'perceive.factors 里不含 salience（这正是当初传丢的原因）');
const craftedRec = bl.ingest(crafted);
ok(craftedRec && craftedRec.p.salience === crafted.salience, `ingest 后 p.salience 与 perceive 一致（${craftedRec && craftedRec.p.salience} vs ${crafted.salience}）`);
ok(craftedRec && craftedRec.attn.factors.base === crafted.salience, 'attention 的 base 因子 = salience（门控真的用上了它）');
ok(craftedRec && craftedRec.p.source === 'perceive', '入站行 source=perceive');

// ── 15. v19 §9 七因子权重表 + 因子算法 + 旧五因子兼容入口 ──────────────────
const VW = DEFAULT_BRAINLINE_CONFIG.weights;
ok(VW.salience === 0.5 && VW.novelty === 0.3 && VW.affect === 0.2 &&
   VW.context === 0.15 && VW.liking === 0.15 && VW.threat === 0.1 && VW.priming === 0.1,
  `v19 §9 七因子权重精确匹配 0.5/0.3/0.2/0.15/0.15/0.1/0.1（实际 ${JSON.stringify(VW)}）`);

// 情绪共振：V_cur 与条目一致 → 得分高于不一致（双效价一致性 V⁺·Vcp + V⁻·Vcn）
const emoFile = path.join(tmp, 'affect.jsonl');
const emoBl = createBrainline({ file: emoFile, now: clock(T0), config: { enabled: true } });
const emoP = perceive(
  { surface: 'qq', text: '一件让人又喜又悲的事', ts: T0 },
  { emotion: { Vpos: 0.9, Vneg: 0.1 }, now: clock(T0) },
);
const affHit = emoBl.ingest(emoP, { mood: { Vcp: 0.9, Vcn: 0.1 } });
const affMiss = emoBl.ingest(emoP, { mood: { Vcp: 0.1, Vcn: 0.9 } });
ok(affHit.attn.factors.affect === 0.82, `V_cur 一致 → affect=0.82（实际 ${affHit.attn.factors.affect}）`);
ok(affMiss.attn.factors.affect === 0.18, `V_cur 相反 → affect=0.18（实际 ${affMiss.attn.factors.affect}）`);
ok(affHit.attn.factors.affect > affMiss.attn.factors.affect, '情绪共振：一致 > 不一致');

// 新入参：好感用 |net|、情景用语义相似度、启动用最近检索文本
const extraBl = createBrainline({ file: path.join(tmp, 'extra.jsonl'), now: clock(T0), config: { enabled: true } });
const extraRec = extraBl.ingest(perceive({ surface: 'qq', text: '同一句话', ts: T0 }, { now: clock(T0) }),
  { likingNet: -0.8, contextText: '同一句话', primingTexts: ['同一句话'] });
ok(extraRec.attn.factors.liking === 0.8, `好感用净值绝对值 |−0.8|=0.8（实际 ${extraRec.attn.factors.liking}）`);
ok(extraRec.attn.factors.context === 1, `情景用语义相似度（相同文本=1，实际 ${extraRec.attn.factors.context}）`);
ok(extraRec.attn.factors.priming === 1, `启动用最近检索文本相似度（实际 ${extraRec.attn.factors.priming}）`);

// 旧五因子入口兼容：factors 别名同值 + 旧权重键映射
ok(affHit.attn.factors.base === affHit.attn.factors.salience &&
   affHit.attn.factors.stream === affHit.attn.factors.novelty &&
   affHit.attn.factors.prime === affHit.attn.factors.priming,
  '旧 factors 键名 base/stream/prime 作为别名保留');
const legacyBl = createBrainline({ file: path.join(tmp, 'legacy.jsonl'), now: clock(T0),
  config: { enabled: true, weights: { base: 0.7, stream: 0.2, mood: 0.1, ctx: 0, like: 0, threat: 0, prime: 0 } } });
const lw = legacyBl.config().weights;
ok(lw.salience === 0.7 && lw.novelty === 0.2 && lw.affect === 0.1 &&
   lw.context === 0 && lw.liking === 0 && lw.threat === 0 && lw.priming === 0,
  '旧权重键映射到新键（含 threat/prime=0，旧配置照旧生效）');
ok(lw.base === 0.7 && lw.prime === 0, '旧键在 config 快照里镜像可读');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`brainline tests OK（${pass} 断言）`);
