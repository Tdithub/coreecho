#!/usr/bin/env node
/**
 * sim-year-stress.mjs — 一年记忆流压力测试（离线、隔离目录、确定性种子）。
 *
 * 目的：在不动 ~/.dsh 真实卡的前提下，把「一天的维护 + 一天的对话」跑 365 次，
 * 观察权重/遗忘/分层/注入块/决策分布在一年尺度上会不会失控。
 *
 * 用法：
 *   node scripts/sim-year-stress.mjs --days 365 --per-day 88 --seed 1 --label real88
 *   node scripts/sim-year-stress.mjs --days 30  --per-day 10 --seed 2 --label light10
 *
 * 只写 state/agents/sim-year/<label>/（含 .sim-marker），绝不碰真实记忆卡。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  createEmptyCard, loadMemoryCard, saveMemoryCardOutputs, maintainMemoryCard,
  addMemoryRecord, touchMemories, renderMemoryCard, selectVisibleRecords,
  normalizeMemoryCardConfig, resolveMemoryCardPaths,
  computeWeight0, applySatiationScale, addPeakEndAndRetrieval,
} from '../core/memory-card.js';
import { predictAndDecide } from '../core/predict-affect.js';
import { partitionByTier } from '../src/memory-tier.js';

const DAY = 86400000;
const argv = process.argv.slice(2);
const argOf = (name, fb) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : fb;
};
const DAYS = Math.max(1, Number(argOf('days', 365)));
const PER_DAY = Math.max(1, Number(argOf('per-day', 88)));
const SEED = Number(argOf('seed', 1));
const LABEL = String(argOf('label', 'run'));
const QUIET = argv.includes('--quiet');
// [fidelity] 生产 tick（runtime/index.js:224-265）在 maintain 之后还有三步改 W 的收尾：
//   refineEmotionWeights（judge，每 tick 最多 ew.refineBatch 条，只判 eSource∈{rule,legacy,''}
//   且判完置 'blend' 不再入队 → 每条记录一辈子只被重判一次）→ reconsolidateFromHistory → refreshAffectWeights。
// 离线不带模型：用「模型=规则基线」近似 judge（V/A/I/R 不变，W 重算回 W0 + 效果层）。
// --no-judge 关掉这段，得到「没人重判、编码时的饱和压制一直粘着」的下界对照。
const SIM_JUDGE = !argv.includes('--no-judge');
// [fidelity] --persist-effects 模拟「把 satiationScale / retrievalBoost 补进 normalizeRecord 白名单」的修后世界：
// 现价这两个字段每次 load→save 往返都被抹掉（core/memory-card.js:1300-1400 白名单漏项），
// 于是 judge / 淡出 / 好感重算拿到的 scale 恒为 1，饱和压制只在内存里活一个 tick。
const PERSIST_EFFECTS = argv.includes('--persist-effects');
// [A/B] --satiation-off：把 emotionWeight.satiation 关掉，用来量「饱和压制」单独一项
// 对 W 分布 / tier 分层 / 遗忘速度的影响（其余配置完全相同，同种子可逐日对齐）。
const SATIATION_OFF = argv.includes('--satiation-off');

// ── 确定性 RNG（mulberry32）───────────────────────────────────────────────
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(SEED);
const pick = (arr) => arr[Math.floor(rnd() * arr.length) % arr.length];
const chance = (p) => rnd() < p;

// ── 语料：贴近真实卡（中位 8 字、主人占七成、八成中性） ──────────────────
// [fidelity] 真实卡 2621 条里 distinct 2487 = 去重率 5.1%、mergedFrom>0 为 0 条：
// 线上几乎不合并。旧语料只有 30 句中性 → 32% 的句子走去重/合并，把 W 一路 ratchet 下去，
// 权重分布和遗忘结论都被带偏。这里改成组合式语料（几十条分句随机拼两条），
// 让「完全重复」的比率回到 ~5%（真实值）。
const CLAUSE = ['嗯嗯', '那行吧', '我回来了', '今天吃面', '在写东西', '有点困', '刚刚在忙', '好',
  '你说得对', '我看看', '等会儿说', '到了', '没什么事', '我先睡了', '在的', '哦哦', '随便',
  '还行', '有点忙', '晚点聊', '你吃了吗', '外面下雨了', '今天有点冷', '明天再说', '在弄那个表格',
  '刚洗完澡', '车上人多', '我先去开会', '下午再说', '嗯，知道了', '在楼下便利店', '排队等咖啡',
  '刚把衣服收进来', '手机快没电了', '桌子收拾好了', '在改那份稿子', '地铁上没信号', '刚到家',
  '煮了点粥', '在阳台上吹风', '楼下那只猫又来了', '在等外卖', '看完了那集', '在装新键盘',
  '把快递拿上来了', '窗帘还没来得及装', '电脑在更新', '刚跑完步', '在找充电线', '在听那张旧专辑'];
const POSITIVE = ['想你了', '今天好开心', '谢谢你陪我', '抱抱', '有你在真好', '我有点心动', '你说得我安心',
  '今天心情不错', '和你聊天很舒服', '我挺喜欢这样的', '看到你回消息就笑了', '今天特别顺',
  '被你记住了好开心', '刚刚想到你就收到你消息', '你今天怎么这么好', '跟你说话就不累了',
  '我把那句话存下来了', '想早点见到你', '你在我这儿一直是特别的', '今天运气很好'];
const NEGATIVE = ['烦死了', '今天好累有点想哭', '刚才被骂了心里堵', '有点委屈', '我不想理他们', '担心你',
  '有点害怕', '有点失望', '头疼得厉害', '今天被气得不行', '刚才吵了一架', '又被退回来了',
  '心里堵得慌', '今天一句话都不想说', '被误会了很难受', '一个人待着有点空', '有点撑不住了',
  '睡不着', '刚哭完', '感觉做什么都不对'];
const PROMISE = ['明天九点我叫你', '说好了不许反悔', '周末一起去海边', '晚上给你打电话',
  '下周把东西给你带过去', '这周先别熬夜了', '等我忙完就来找你'];
const CONFLICT = ['你别理他了', '我们吵架了', '别跟他一般见识', '以后别提这件事'];
// 最近说过的 400 句：用来制造「真的同一句话又说一遍」的 5% 重复
const RECENT = [];

// [fidelity] 真实卡 2621 条里 distinct 2487 → 完全重复率 5.1%。旧写法 45% 走单分句（50 个选项）
// 会让同一条文本反复出现（实测 distinct 只有 994/2088 = 52% 重复），把「同句重复」的噪声灌进权重与判重。
// 现在 88% 走 2~3 个分句随机拼（组合空间 5 万+），完全重复只由下面 5.1% 的原话复用制造。
const neutralOf = () => {
  const r = rnd();
  if (r < 0.12) return pick(CLAUSE);
  if (r < 0.62) return pick(CLAUSE) + '，' + pick(CLAUSE);
  return pick(CLAUSE) + '，' + pick(CLAUSE) + '，' + pick(CLAUSE);
};

function makeText(role) {
  let base;
  if (role === 'owner') {
    const r = rnd();
    base = r < 0.78 ? neutralOf() : (r < 0.90 ? pick(NEGATIVE) : (r < 0.97 ? pick(POSITIVE) : pick(PROMISE)));
  } else if (role === 'group') {
    base = chance(0.85) ? neutralOf() : pick(NEGATIVE);
  } else if (role === 'promise') {
    base = pick(PROMISE);
  } else if (role === 'conflict') {
    base = pick(CONFLICT);
  } else {
    base = neutralOf();
  }
  // 5.1% 真的重复上一阵说过的原话（真实卡实测去重率），其余都是新组合
  if (RECENT.length && chance(0.051)) return RECENT[Math.floor(rnd() * RECENT.length)];
  RECENT.push(base);
  if (RECENT.length > 400) RECENT.shift();
  return base;
}

function roleOf(i) {
  const r = rnd();
  if (r < 0.70) return 'owner';
  if (r < 0.82) return 'group';
  if (r < 0.97) return 'pet';
  return 'self';
}

// ── 环境 ────────────────────────────────────────────────────────────────
const repoRoot = path.resolve(import.meta.dirname, '..');
const liveConfigPath = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'coreecho', 'config.json');
const live = JSON.parse(fs.readFileSync(liveConfigPath, 'utf8'));
const cfg = normalizeMemoryCardConfig(live.memoryCard ?? {});
if (SATIATION_OFF) cfg.emotionWeight.satiation.enabled = false;

const simRoot = path.join(repoRoot, 'state', 'agents', 'sim-year');
const dir = path.join(simRoot, LABEL);
if (fs.existsSync(dir)) {
  const marker = path.join(dir, '.sim-marker');
  if (!fs.existsSync(marker)) {
    console.error('拒绝覆盖：' + dir + ' 不是本脚本创建的（缺 .sim-marker）');
    process.exit(2);
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, '.sim-marker'), 'sim-year-stress.mjs');
const paths = resolveMemoryCardPaths(dir);

const START = Date.UTC(2026, 0, 1, 4, 0, 0); // 每天 12:00（Asia/Shanghai）
const OWNER_KEY = 'private:10001';
const runtimeSharing = { ownerPrivateKey: OWNER_KEY, allowAllWhenEmpty: true, privateReadsGroups: false };

let card = createEmptyCard(START);
const counters = { adds: 0, merges: 0, touches: 0, evictions: 0, resurrect: 0, weightRaised: 0, wakes: 0, judged: 0 };

/** 把「效果层」两个字段跨过 load→save 往返搬运（只在 --persist-effects 下启用）。 */
function effectCensus(cardObj) {
  const m = new Map();
  for (const r of cardObj.records || []) {
    if (r.satiationScale === undefined && r.retrievalBoost === undefined) continue;
    m.set(r.id, { satiationScale: r.satiationScale, retrievalBoost: r.retrievalBoost });
  }
  return m;
}
function effectRestore(cardObj, map) {
  if (!map.size) return 0;
  let n = 0;
  for (const r of cardObj.records || []) {
    const v = map.get(r.id);
    if (!v) continue;
    if (v.satiationScale !== undefined) r.satiationScale = v.satiationScale;
    if (v.retrievalBoost !== undefined) r.retrievalBoost = v.retrievalBoost;
    n += 1;
  }
  return n;
}

/** 近似 refineEmotionWeights：对「还没被模型确认过」的记录按 W 降序取一批，重算 W0 + 效果层。 */
function judgePass(cardObj, cfgIn, now) {
  if (!SIM_JUDGE) return 0;
  const ew = cfgIn.emotionWeight || {};
  if (ew.enabled === false || ew.refineEnabled === false) return 0;
  // 生产每 60 秒一轮 tick、每轮最多 ew.refineBatch 条 → 一天理论上限 = refineBatch×1440，
  // 实测 refineBatch 很小（4），所以线上新记录当天必然判完。离线一天只跑一次 judge，
  // 这里按「一天能判完」取 400（> 每天新增 88），不要用 refineBatch 当上限，否则队列永远积压。
  const limit = 400;
  if (!limit) return 0;
  const queue = (cardObj.records || [])
    .filter((r) => !r.pinned && r.clarity !== 'forgotten'
      && r.forgetState !== 'forgotten' && r.forgetState !== 'unconscious'
      && ['rule', 'legacy', ''].includes(String(r.eSource ?? '')))
    .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
    .slice(0, limit);
  for (const r of queue) {
    // weight0 同步刷新：线上 judge 会把 W0 一起写回（core/memory-card.js:5735 附近），
    // 否则报告里的 W/W0 年龄曲线全是「分母是编码期旧值」的假象。
    r.weight0 = computeWeight0({
      V: Number(r.eValence) || 0, A: Number(r.eArousal) || 0, I: Number(r.eIntensity) || 0,
      R: Number(r.eRelevance) || 0, C: Number(r.eControl) || 0, L: Number(r.affectL) || 0,
    }, cfgIn);
    r.weight = applySatiationScale(computeWeight0({
      V: Number(r.eValence) || 0, A: Number(r.eArousal) || 0, I: Number(r.eIntensity) || 0,
      R: Number(r.eRelevance) || 0, C: Number(r.eControl) || 0, L: Number(r.affectL) || 0,
    }, cfgIn), r);
    r.weight = addPeakEndAndRetrieval(r, ew);
    r.eSource = 'blend';
    r.judgeAt = new Date(now).toISOString();
  }
  if (queue.length) cardObj.updatedAt = new Date(now).toISOString();
  return queue.length;
}
const decisions = { 趋近: 0, 观望: 0, 回避: 0 };
let zeroEvidence = 0;

const stat = (arr) => {
  const a = arr.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return { n: 0 };
  const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  return { n: a.length, mean: +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(4), p50: q(0.5), p90: q(0.9), max: a[a.length - 1], min: a[0] };
};

function snapshot(day, monthTag) {
  const recs = card.records || [];
  const now = START + day * DAY;
  const tokens = recs.map((r) => r.text || '').filter(Boolean);
  const cue = tokens.length ? tokens[Math.floor(rnd() * tokens.length)] : '在吗';

  const t0 = Date.now();
  const visible = selectVisibleRecords(card, { platform: 'qq', config: cfg, conversationKey: OWNER_KEY, runtimeSharing });
  const t1 = Date.now();
  const block = renderMemoryCard(card, { platform: 'qq', config: cfg, maxChars: cfg.injectMaxChars.qq, now, conversationKey: OWNER_KEY, runtimeSharing });
  const t2 = Date.now();
  const p = predictAndDecide(cue, visible, {}, {});
  const t3 = Date.now();

  counters.wakes += 1;
  decisions[p.action] = (decisions[p.action] || 0) + 1;
  if (!(p.count > 0)) zeroEvidence += 1;

  const ws = stat(recs.map((r) => Number(r.weight)));
  const tier = partitionByTier(recs, cfg.tier);
  const states = recs.reduce((m, r) => (m[r.forgetState] = (m[r.forgetState] || 0) + 1, m), {});
  const clarity = recs.reduce((m, r) => (m[r.clarity] = (m[r.clarity] || 0) + 1, m), {});
  let bytes = 0;
  for (const f of fs.readdirSync(dir)) {
    try { bytes += fs.statSync(path.join(dir, f)).size; } catch {}
  }
  return {
    day, month: monthTag,
    total: recs.length,
    states, clarity,
    weight: ws,
    nan: recs.filter((r) => !Number.isFinite(Number(r.weight))).length,
    oor: recs.filter((r) => Number(r.weight) < 0 || Number(r.weight) > 10).length,
    tier: { active: tier.active.length, vector: tier.vector.length, archive: tier.archive.length },
    visible: visible.length,
    blockChars: block.length,
    blockCap: cfg.injectMaxChars.qq,
    ms: { select: t1 - t0, render: t2 - t1, predict: t3 - t2, total: t3 - t0 },
    cue: cue.slice(0, 24),
    decision: p.action, count: p.count, affectMass: p.affectMass, approach: p.approach,
    fields: {
      satiationScale: recs.filter((r) => r.satiationScale !== undefined).length,
      retrievalBoost: recs.filter((r) => Number(r.retrievalBoost) > 0).length,
      emotionHistory: recs.filter((r) => Array.isArray(r.emotionHistory) && r.emotionHistory.length).length,
    },
    bytes,
    counters: { ...counters },
    decisions: { ...decisions }, zeroEvidence,
  };
}

const rows = [];
for (let day = 1; day <= DAYS; day += 1) {
  const dayStart = START + (day - 1) * DAY;
  // 一天 perDay 条消息（08:00–23:00 铺开）
  for (let i = 0; i < PER_DAY; i += 1) {
    const t = dayStart + Math.floor((8 * 3600 + (i / Math.max(1, PER_DAY)) * 15 * 3600) * 1000);
    const role = roleOf(i);
    const text = makeText(role);
    const source = role === 'owner' ? 'qq-owner' : (role === 'group' ? 'qq-group' : (role === 'self' ? 'qq-self' : (role === 'pet' ? 'pet-owner' : 'qq-owner')));
    const platform = role === 'pet' ? 'pet' : 'qq';
    const scope = role === 'pet' ? 'pet' : 'qq';
    const before = card.records.length;
    const res = addMemoryRecord(card, {
      text, source, platform, scope,
      conversationKey: role === 'pet' ? 'pet' : (role === 'group' ? 'group:8888' : OWNER_KEY),
      speaker: role === 'pet' ? cfg.ownerLabel : (role === 'owner' ? cfg.ownerLabel : '群友'),
      isOwner: role === 'owner' || role === 'pet',
      isPrivate: platform === 'pet',
      private: platform === 'pet',
      direct: role === 'owner' || role === 'pet',
      createdAt: t, lastSeenAt: t,
    }, cfg, t);
    if (res.added) {
      counters.adds += 1;
      if (card.records.length === before) counters.evictions += 1;
    } else counters.merges += 1;
    // 30% 概率「想起一件旧事」（检索回冲 / spacing）
    if (chance(0.3) && card.records.length) {
      const old = card.records[Math.floor(rnd() * card.records.length)];
      const mood = chance(0.7) ? { V: 0.2, Vcp: 0.3, Vcn: 0.1 } : { V: -0.2, Vcp: 0.1, Vcn: 0.3 };
      const touched = touchMemories(card, String(old.text || ''), t, cfg, mood);
      counters.touches += touched || 0;
    }
  }
  // 当天落盘 → 跑一次真实维护（fade/forget/intrusion/schema/status/写盘）
  saveMemoryCardOutputs(paths, card, cfg, dayStart + 22 * 3600 * 1000, runtimeSharing, null);
  const effBefore = PERSIST_EFFECTS ? effectCensus(card) : null;
  const beforeMap = new Map((card.records || []).map((r) => [r.id, { w: Number(r.weight) || 0, s: r.forgetState }]));
  const stamp = maintainMemoryCard({ paths, config: cfg, inboxLines: [], biliEntries: [], now: dayStart + 23.5 * 3600 * 1000, runtimeSharing });
  card = loadMemoryCard(paths) || card;
  // 修后世界：效果层字段跨过往返（现价这里被白名单抹掉，见 --persist-effects 注释）
  if (PERSIST_EFFECTS) effectRestore(card, effBefore);
  // 生产的收尾：judge 重判（离线近似）→ 再落一次盘
  const judged = judgePass(card, cfg, dayStart + 23.6 * 3600 * 1000);
  counters.judged += judged;
  if (judged) saveMemoryCardOutputs(paths, card, cfg, dayStart + 23.7 * 3600 * 1000, runtimeSharing, null);
  for (const r of card.records || []) {
    const b = beforeMap.get(r.id);
    if (!b) continue;
    const w = Number(r.weight) || 0;
    if (w > b.w + 0.005) counters.weightRaised += 1;
    if ((b.s === 'fading' || b.s === 'forgotten') && r.forgetState === 'active') counters.resurrect += 1;
  }
  // [fidelity] 每天抽一次「拿当天最后一句话当 cue」的决策，只用检索+预测（毫秒级），
  // 让「三种决策都出现过」这条不变式有一年的样本，而不是靠 12 个月度快照。
  {
    const recs = card.records || [];
    const cueText = recs.length ? String(recs[recs.length - 1].text || '') : '在吗';
    const vis = selectVisibleRecords(card, { platform: 'qq', config: cfg, conversationKey: OWNER_KEY, runtimeSharing });
    const pd = predictAndDecide(cueText, vis, {}, {});
    counters.wakes += 1;
    decisions[pd.action] = (decisions[pd.action] || 0) + 1;
    if (!(pd.count > 0)) zeroEvidence += 1;
  }
  if (day % 30 === 0 || day === DAYS) {
    const row = snapshot(day, 'M' + Math.ceil(day / 30));
    rows.push(row);
    if (!QUIET) {
      console.log(
        'D' + String(day).padStart(3) + ' total=' + row.total
        + ' active=' + (row.states.active || 0) + ' fading=' + (row.states.fading || 0)
        + ' forgot=' + ((row.states.forgotten || 0) + (row.states.unconscious || 0))
        + ' W50=' + row.weight.p50 + ' Wmax=' + row.weight.max
        + ' tierA=' + row.tier.active + ' blk=' + row.blockChars + 'ch'
        + ' vis=' + row.visible + ' ms=' + row.ms.total
        + ' dec=' + row.decision + '(' + row.count + ')'
        + ' evict=' + row.counters.evictions + ' res=' + row.counters.resurrect
        + ' satF=' + row.fields.satiationScale + ' rbF=' + row.fields.retrievalBoost
        + ' judged=' + row.counters.judged,
      );
    }
  }
}

const last = rows[rows.length - 1];
const invariants = [
  ['权重在 [0,10] 且非 NaN', last ? (last.nan === 0 && last.oor === 0) : false, last ? ('nan=' + last.nan + ' oor=' + last.oor) : 'no sample'],
  ['注入块不超上限', last ? last.blockChars <= last.blockCap : false, last ? (last.blockChars + '/' + last.blockCap) : ''],
  ['三种决策都出现过', last ? Object.keys(last.decisions).filter((k) => last.decisions[k] > 0).length === 3 : false, last ? JSON.stringify(last.decisions) : ''],
  ['条数不超过 maxRecords', last ? last.total <= cfg.maxRecords : false, last ? (last.total + '/' + cfg.maxRecords) : ''],
  ['effect 字段仍在卡里（satiationScale）', last ? last.fields.satiationScale > 0 : false, last ? (last.fields.satiationScale + ' 条') : ''],
];
const out = {
  label: LABEL, seed: SEED, days: DAYS, perDay: PER_DAY,
  config: { maxRecords: cfg.maxRecords, forgetting: cfg.forgetting, fade: cfg.emotionWeight.fade, satiation: cfg.emotionWeight.satiation, peakEnd: cfg.emotionWeight.peakEnd, recharge: cfg.emotionWeight.recharge, spacing: cfg.emotionWeight.spacing, tier: cfg.tier, injectMaxChars: cfg.injectMaxChars },
  rows, invariants, generatedAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(simRoot, 'out-' + LABEL + '.json'), JSON.stringify(out, null, 2));
console.log('\n=== invariants ===');
for (const [name, ok, detail] of invariants) console.log((ok ? 'PASS ' : 'FAIL ') + name + ' :: ' + detail);
console.log('report: ' + path.join(simRoot, 'out-' + LABEL + '.json'));
