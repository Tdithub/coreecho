// src/relations.js — 人际档案（relations.json）的**唯一**读写入口。
//
// 为什么有这个文件：档案以前由仓库外的 `~/.dsh/coreecho/scripts/qq-image-mcp/server.mjs`
// 就地维护（那份文件没有版本控制、靠 `server.mjs.bak-*` 兜底）。结果是「关系怎么涨、怎么掉」
// 这套规则只活在一台机器的某个脚本里，CoreEcho 只能读、不能测、不能改。
// 现在规则搬进仓库：**谁写、写什么、写坏了怎么办**都在这里，外面只当薄壳调用。
//
// 分工（别搞混）：
//   - 本模块 = 写者（plus 读）：份数、档位、日程上限、事件流、原子写、写锁。
//   - src/person-card.js = 读者：把档案翻成「眼前这个人」那一段提示词。
//   - src/memory-card.js = 读者：用档位算单条记忆的权重（affectL）。
//
// 不变量：
//   1. 所有写入都走 `writeRelations()`：先写 `.tmp-<pid>-<ts>` 再 rename（原子替换）。
//   2. 所有「读-改-写」都走 `updateRelations()`：带写锁，拿不到锁就报错，不硬写。
//   3. 任何失败都抛错或写进 `warnings`，**不静默吞掉**（AGENTS.md §1.7）。
import fs from 'node:fs';
import path from 'node:path';
// [localpatch:tier-single-source] 档位这件事（标签 / 提示语 / 份数门槛）的真源在
// core/support/venue-gate.js，**本文件不再自己写一份**。以前这里和 venue-gate 各抄一份、
// 靠测试钉住相等；可 2026-12-09 抬阈值时还是漏了 core-line.js 那第四份（见下），
// 证明「多份 + 断言」拦不住人。现在改成单向依赖：core 定义，src 只读。
// 依赖方向是安全的——core 从不 import src（全仓 0 处），src 引 core 有 51 处。
import {
  RELATION_POINTS_THRESHOLDS as RELATION_TIER_THRESHOLDS,
  RELATION_TIER_LABELS,
  RELATION_TIER_HINTS,
} from '../core/support/venue-gate.js?rev=20261224-v51-correction-note-retry';

export { RELATION_TIER_THRESHOLDS, RELATION_TIER_LABELS, RELATION_TIER_HINTS };

// 好感用「份数」累计，档位由份数推导。门槛值见 core/support/venue-gate.js 的
// RELATION_POINTS_THRESHOLDS（本文件第 24-30 行以 RELATION_TIER_THRESHOLDS 之名转出）。
//
// 2026-12-09 调过一次：原来 [0,5,12,22,40]，主人觉得「40 份到自己是太容易了」，
// 自己人抬到 100，其余按 2.5 倍同比放大取整后微调到整十附近 → [0,12,30,55,100]。
// **不做旧数据缩放**：门槛提高了，现有档案就按新标准重算，该掉档就掉档——
// 那才是「提高门槛」的本意，偷偷把份数乘上去等于没提。主人走 isOwner 特判恒为自己人，
// 不受影响。
export const RELATION_SELF_TIER = 4;
export const RELATION_CHAT_MIN_GAP_MS = 4 * 3600 * 1000; // 同一个人的 chat 加分至少隔 4 小时
export const RELATION_EVENT_POINTS = { helped: 3, tender: 2, chat: 1, miss: -1, hurt: -3, boundary: -5, overset: 0 };
export const RELATION_MAX_DAILY_GAIN = 3;
export const RELATION_MAX_DAILY_LOSS = 6;
export const RELATION_EVENT_KEEP = 30;
export const RELATION_LOCK_STALE_MS = 10_000;
export const RELATION_DAYS_BEFORE_DECAY = 21;
export const RELATION_DECAY_PER_WEEK = 1;

const RELATION_KINDS = ['helped', 'tender', 'chat', 'miss', 'hurt', 'boundary', 'overset'];

export function emptyRelations() {
  return { version: 1, people: {}, groups: {} };
}

/** 把盘上的东西收成我们认识的形状：坏字段丢掉，别让一条脏记录把整个档案带崩。 */
export function normalizeRelations(raw) {
  if (!raw || typeof raw !== 'object') return emptyRelations();
  const people = raw.people && typeof raw.people === 'object' ? raw.people : {};
  const groups = raw.groups && typeof raw.groups === 'object' ? raw.groups : {};
  return { version: 1, people, groups };
}

export function emptyPerson(uin, name = '', now = Date.now()) {
  return {
    uin: String(uin),
    name: String(name || ''),
    tier: 0,
    points: 0,
    lastInteractionAt: '',
    counters: { chats: 0, helped: 0, hurt: 0, lastSeen: '' },
    events: [],
    lastTierChangeAt: '',
    sex: '',
    age: 0,
    birthday: '',
    profileAt: '',
    created: new Date(now).toISOString(),
  };
}

export function tierFromPoints(points) {
  let tier = 0;
  RELATION_TIER_THRESHOLDS.forEach((th, i) => { if (Number(points) >= th) tier = i; });
  return tier;
}

/** 分数算出来的档位；「自己人」要主人同意才生效，否则压在「亲近」。 */
export function effectiveTier(rec, points = rec?.points) {
  const raw = tierFromPoints(points);
  if (raw >= RELATION_SELF_TIER && !rec?.ownerApproved) return RELATION_SELF_TIER - 1;
  return raw;
}

/** 老档案只有 tier 没有 points：按档位门槛补一个分数，并保证 points/tier 自洽。 */
export function ensurePoints(rec) {
  if (!Number.isFinite(Number(rec.points))) {
    const tier = Math.max(0, Math.min(4, Number(rec.tier) || 0));
    rec.points = RELATION_TIER_THRESHOLDS[tier];
  }
  rec.points = Math.max(0, Math.round(Number(rec.points)));
  if (!rec.lastInteractionAt) rec.lastInteractionAt = rec.counters?.lastSeen || rec.created || '';
  rec.tier = effectiveTier(rec, rec.points);
  return rec;
}

/** 连续 21 天没互动后，每周掉 1 份（最低 0）。**只算不写**，避免双重衰减。 */
export function decayedPoints(rec, now = Date.now()) {
  const base = Number(rec?.points) || 0;
  const last = Date.parse(rec?.lastInteractionAt || '') || 0;
  if (!last) return base;
  const days = (now - last) / 86400000;
  if (days <= RELATION_DAYS_BEFORE_DECAY) return base;
  return Math.max(0, base - Math.floor((days - RELATION_DAYS_BEFORE_DECAY) / 7) * RELATION_DECAY_PER_WEEK);
}

export function localDay(input) {
  if (input === undefined || input === null || input === '') return '';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function todayKey(now = Date.now()) {
  return localDay(now);
}

export function pointsToday(rec, today) {
  const events = Array.isArray(rec?.events) ? rec.events : [];
  let gain = 0, loss = 0;
  for (const e of events) {
    if ((e.day || localDay(e.ts)) !== today) continue;
    const p = Number(e.p) || 0;
    if (p > 0) gain += p; else if (p < 0) loss += -p;
  }
  return { gain, loss };
}

export function tierLabelFor(tier, { uin = '', ownerUin = '' } = {}) {
  const u = String(uin ?? '');
  if (u && u === String(ownerUin ?? '')) return '主人';
  return RELATION_TIER_LABELS[Math.max(0, Math.min(4, Number(tier) || 0))] ?? RELATION_TIER_LABELS[0];
}

/**
 * 工具描述里那段「档位怎么由份数推导」的文案，**只能从这里生成**。
 *
 * 为什么要有这个函数：`relation_update` 的 description 以前是手写死在
 * `scripts/qq-image-mcp/server.mjs` 的 TOOLS 数组里，写着「眼熟 3 / 熟人 8 /
 * 亲近 15 / 自己人 25」，而真源 RELATION_TIER_THRESHOLDS 是 [0,5,12,22,40]。
 * 结果她按说明判断「我跟这个人挺熟了吧」时**每次都高估一档**——同一件事写了两处，
 * 改了一处另一处就悄悄过期，而且过期的是用来引导她行为的文字，最难被发现。
 *
 * 所以：份数、事件分值、每日上限、衰减天数全部从常量生成，外面只拿字符串。
 * 谁再想手写一遍这些数字，测试会红。
 */
export function relationTierLadderText() {
  return RELATION_TIER_LABELS
    .map((label, i) => `${label} ${RELATION_TIER_THRESHOLDS[i]}`)
    .slice(1) // 陌生是 0 份的默认态，不用单独说
    .join(' / ');
}

export function relationEventPointsText() {
  const order = ['helped', 'tender', 'chat', 'hurt', 'boundary', 'miss'];
  const words = { helped: '帮到忙', tender: '戳到你', chat: '有实质对话', hurt: '失信、敷衍', boundary: '越界、打听隐私', miss: '久没联系' };
  return order
    .filter((k) => Number.isFinite(RELATION_EVENT_POINTS[k]))
    .map((k) => `${k} ${words[k]} ${RELATION_EVENT_POINTS[k] > 0 ? '+' : ''}${RELATION_EVENT_POINTS[k]}`)
    .join(' / ');
}

export function relationToolDoc() {
  return `改你对某个人的好感（份数制，档位由份数自动推导：${relationTierLadderText()}）。`
    + `只在真有分量的事上用；每天最多涨 ${RELATION_MAX_DAILY_GAIN} 份、降 ${RELATION_MAX_DAILY_LOSS} 份；`
    + `连续 ${RELATION_DAYS_BEFORE_DECAY} 天没互动会慢慢掉。`;
}

export function relationEventDoc() {
  return `${relationEventPointsText()} / overset 直接设成 tier`;
}

export function relationEntryOf(db, { uin = '', name = '' } = {}) {
  if (uin) return db?.people?.[String(uin).replace(/\D/g, '')] ?? null;
  const key = String(name || '').trim();
  if (!key) return null;
  const all = Object.values(db?.people ?? {});
  return all.find((p) => p.name === key) ?? all.find((p) => p.name && p.name.includes(key)) ?? null;
}

// ---------------------------------------------------------------- 文件读写

export function relationsPathForDir(charDir) {
  return path.join(String(charDir), 'relations.json');
}

/** 读：文件不存在或坏了都返回空档案，但把原因说清楚（不抛，读坏不该让聊天停摆）。 */
export function readRelations(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { db: normalizeRelations(raw), warning: '' };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { db: emptyRelations(), warning: '' };
    return { db: emptyRelations(), warning: `读 ${file} 失败：${e?.message || e}（按空档案继续，原文件没动）` };
  }
}

/** 写：tmp + rename。半截文件永远不会出现在最终路径上。 */
export function writeRelations(file, db, now = Date.now()) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const text = JSON.stringify({ version: 1, people: db?.people ?? {}, groups: db?.groups ?? {} }, null, 2);
  const tmp = `${file}.tmp-${process.pid}-${now}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  return file;
}

function lockPathOf(file) {
  return `${file}.lock`;
}

/**
 * 写锁：`<file>.lock` 的创建是原子的（O_EXCL）。
 * 拿不到锁就等一会儿；等不到就抛——**两个写者同时改档案**比写失败危险得多
 * （后写的那份会把前一份整个盖掉）。锁超过 10 秒视为残留，直接接管。
 */
export function acquireRelationsLock(file, { timeoutMs = 3000, staleMs = RELATION_LOCK_STALE_MS, now = Date.now() } = {}) {
  const lock = lockPathOf(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = now + timeoutMs;
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date(now).toISOString() }));
      fs.closeSync(fd);
      return { lock, release: () => { try { fs.unlinkSync(lock); } catch { /* 已经没了就算了 */ } } };
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      let stale = false;
      try {
        const st = fs.statSync(lock);
        stale = now - st.mtimeMs > staleMs;
      } catch { stale = true; }
      if (stale) {
        try { fs.unlinkSync(lock); } catch { /* 别人刚清掉了 */ }
        continue;
      }
      if (now >= deadline) {
        throw new Error(`relations 正被另一个写者占用（${lock}）；等不到锁就先别改档案——硬写会整份覆盖别人的改动`);
      }
      const waitUntil = Date.now() + 25;
      while (Date.now() < waitUntil) { /* 忙等 25ms，Node 里这里没有 await 版 unlink 的原子替代 */ }
      now = Date.now();
    }
  }
}

/**
 * 唯一的「读-改-写」入口。mutate(db) 可以就地改，也可以返回新 db。
 * mutate 返回 `{ write: false }` 表示「这次什么都没变」——那就只读不写：
 * 免得每次说话都蹭一次 mtime，也让调用方敢放心地反复补资料。
 * 返回 { result, db, file, warning, written }。
 */
export function updateRelations(file, mutate, { now = Date.now(), timeoutMs = 3000 } = {}) {
  const { release } = acquireRelationsLock(file, { timeoutMs, now });
  try {
    const { db, warning } = readRelations(file);
    const result = mutate(db);
    const next = result && typeof result === 'object' && result.people ? result : db;
    const skipWrite = Boolean(result && typeof result === 'object' && result.write === false);
    if (!skipWrite) writeRelations(file, next, now);
    return { result, db: next, file, warning, written: !skipWrite };
  } finally {
    release();
  }
}

// ---------------------------------------------------------------- 档案变更

/**
 * 应用一次关系事件（agent 侧 relation_update 的全部语义都在这）。
 * 返回 { rec, isGroup, beforeTier, beforePoints, want, points, applied, skipped }。
 */
export function applyRelationEvent(db, input = {}, { now = Date.now() } = {}) {
  const rawUin = String(input.uin ?? '').trim();
  const isGroup = /^group:\d+$/.test(rawUin);
  const uin = isGroup ? rawUin : rawUin.replace(/\D/g, '');
  const bucket = isGroup ? db.groups : db.people;
  let rec = bucket[uin] ?? null;
  if (!rec && !uin) {
    const byName = relationEntryOf(db, { name: input.name });
    if (!byName) return { missing: true, message: '要记谁？给我 QQ 号（或 group:群号），只给名字的话得是已经记过的人' };
    rec = byName;
  }
  if (!rec) {
    if (!uin) return { missing: true, message: '要记谁？给我 QQ 号（或 group:群号）' };
    rec = emptyPerson(uin, input.name, now);
    bucket[uin] = rec;
  }
  if (input.name && String(input.name).trim()) rec.name = String(input.name).trim();

  const event = RELATION_KINDS.includes(String(input.event)) ? String(input.event) : 'chat';
  const today = todayKey(now);
  ensurePoints(rec);
  const beforeTier = Math.max(0, Math.min(4, Number(rec.tier) || 0));
  const beforePoints = decayedPoints(rec, now);
  rec.counters = rec.counters ?? { chats: 0, helped: 0, hurt: 0, lastSeen: '' };
  if (event === 'chat') rec.counters.chats = Number(rec.counters.chats || 0) + 1;
  if (event === 'helped') rec.counters.helped = Number(rec.counters.helped || 0) + 1;
  if (event === 'hurt' || event === 'boundary') rec.counters.hurt = Number(rec.counters.hurt || 0) + 1;
  rec.counters.lastSeen = new Date(now).toISOString();

  const wantRaw = Number.isFinite(Number(input.delta))
    ? Math.max(-10, Math.min(10, Number(input.delta)))
    : (RELATION_EVENT_POINTS[event] ?? 0);
  const { gain, loss } = pointsToday(rec, today);
  let want = wantRaw;
  let skipped = '';
  if (event === 'chat' && want > 0) {
    const chatToday = (Array.isArray(rec.events) ? rec.events : []).filter((e) => e.kind === 'chat' && (e.day || localDay(e.ts)) === today);
    const lastChatAt = chatToday.length ? Math.max(...chatToday.map((e) => Date.parse(e.ts) || 0)) : 0;
    if (chatToday.length >= 1) { want = 0; skipped = '今天已经算过一次对话了（对话一天只算一份），这次只记事件'; }
    else if (lastChatAt && now - lastChatAt < RELATION_CHAT_MIN_GAP_MS) { want = 0; skipped = '离开上一次对话还不到 4 小时，这次只记事件'; }
  }
  // 刷不动：每天加分封顶 +3；到顶那天后面的动作只记事件。
  if (want > 0 && gain >= RELATION_MAX_DAILY_GAIN) { want = 0; skipped = `今天加分到上限了（每天最多 +${RELATION_MAX_DAILY_GAIN} 份），这次只记事件`; }
  if (want > 1 && gain >= RELATION_MAX_DAILY_GAIN - 1) want = Math.max(1, RELATION_MAX_DAILY_GAIN - gain);
  if (want > 0) want = Math.min(want, Math.max(1, RELATION_MAX_DAILY_GAIN - gain));
  if (want < 0) want = Math.max(want, -Math.max(0, RELATION_MAX_DAILY_LOSS - loss));
  // 扣到 0 时 Math.max 会给出 -0（Object.is(-0,0) 为假，调用方拿它判断「没扣」会翻车），这里归一。
  if (want === 0) want = 0;

  let points = beforePoints;
  if (event === 'overset') {
    const wantTierRaw = Number(input.tier);
    if (Number.isFinite(wantTierRaw)) {
      let wantTier = Math.max(0, Math.min(4, Math.round(wantTierRaw)));
      const selfChangeToday = Boolean(rec.ownerApprovedAt) && localDay(rec.ownerApprovedAt) === today;
      if (wantTier > beforeTier) {
        // 升档：一次最多一档、一天最多一次、必须写清原因。
        if (wantTier > beforeTier + 1) { wantTier = beforeTier + 1; skipped = `一次只能升一档，先升到「${RELATION_TIER_LABELS[wantTier]}」`; }
        if (rec.lastTierChangeAt && localDay(rec.lastTierChangeAt) === today) { wantTier = beforeTier; skipped = '今天已经升过一次了，别再手动拔高'; }
        if (!String(input.note || '').trim()) { wantTier = beforeTier; skipped = '手动升档必须写清原因（note）'; }
      }
      let ownerBlocked = false;
      if (wantTier === RELATION_SELF_TIER) {
        if (!rec.ownerApproved && !input.approvedByOwner) {
          ownerBlocked = true;
          wantTier = RELATION_SELF_TIER - 1;
          skipped = '「自己人」要主人同意：先问过主人，再带 approvedByOwner=true 来设';
        } else if (!selfChangeToday) {
          rec.ownerApproved = true;
          rec.ownerApprovedAt = new Date(now).toISOString();
        }
      } else if (beforeTier === RELATION_SELF_TIER && wantTier < RELATION_SELF_TIER) {
        rec.ownerApproved = false;
      }
      if (ownerBlocked) {
        want = 0; // 分数不动，只是不让你把档位拔上去
      } else {
        points = RELATION_TIER_THRESHOLDS[wantTier];
        want = points - beforePoints;
      }
    }
  } else if (want !== 0) {
    points = Math.max(0, beforePoints + want);
    if (want > 0) rec.lastInteractionAt = new Date(now).toISOString();
  }
  rec.points = points;
  rec.tier = effectiveTier(rec, points);
  const applied = rec.tier - beforeTier;
  if (applied !== 0) rec.lastTierChangeAt = new Date(now).toISOString();
  rec.events = Array.isArray(rec.events) ? rec.events.slice(-(RELATION_EVENT_KEEP - 1)) : [];
  rec.events.push({
    ts: new Date(now).toISOString(),
    kind: event,
    day: today,
    note: String(input.note || '').trim().slice(0, 120) || event,
    p: want,
    d: applied,
  });
  return { rec, isGroup, event, beforeTier, beforePoints, want, points, applied, skipped, missing: false };
}

/** 把资料卡里的性别/年龄/生日写进档案（幂等；没有变化就不落盘，见 updateRelations 的 write:false）。 */
export function mergePersonProfile(db, uin, patch = {}, { now = Date.now() } = {}) {
  const key = String(uin || '').replace(/\D/g, '');
  if (!key) return { rec: null, touched: false, write: false };
  const rec = db.people[key] ?? emptyPerson(key, '', now);
  let touched = false;
  const sex = String(patch.sex || '').toLowerCase();
  if (sex === 'male' || sex === 'female') {
    if (rec.sex !== sex) { rec.sex = sex; touched = true; }
  }
  const age = Number(patch.age);
  if (Number.isFinite(age) && age > 0 && age < 120) {
    const rounded = Math.round(age);
    if (Number(rec.age) !== rounded) { rec.age = rounded; touched = true; }
  }
  const birthday = String(patch.birthday || '').trim();
  if (birthday && rec.birthday !== birthday) { rec.birthday = birthday; touched = true; }
  if (!touched) return { rec, touched: false, write: false };
  rec.profileAt = new Date(now).toISOString();
  db.people[key] = rec;
  return { rec, touched: true, write: true };
}

// ---------------------------------------------------------------- 展示（给 agent 看的）

/** 一个人完整的样子：档位、还差几份、这一档怎么说话、记得的事。 */
export function describePerson(p, { ownerUin = '', now = Date.now() } = {}) {
  ensurePoints(p);
  const points = decayedPoints(p, now);
  const tier = effectiveTier(p, points);
  const rawTier = tierFromPoints(points);
  const c = p.counters ?? {};
  const next = RELATION_TIER_THRESHOLDS[Math.min(4, tier + 1)];
  const toNext = rawTier >= 4 && !p.ownerApproved
    ? '份数够了，但「自己人」要主人同意'
    : tier >= 4 ? '已在最上面' : `再 ${Math.max(0, next - points)} 份到「${RELATION_TIER_LABELS[Math.min(4, rawTier + 1)]}」`;
  const isOwner = String(p.uin) === String(ownerUin ?? '');
  const head = `${p.name || '（没记名字）'}（${p.uin}）· ${isOwner ? '主人' : RELATION_TIER_LABELS[tier]} · ${points} 份（${isOwner ? '主人不用算档位' : toNext}）${c.chats ? ` · 聊过 ${c.chats} 次` : ''}`;
  const bits = [head, `这一档的样子：${RELATION_TIER_HINTS[tier]}`];
  if (p.sex === 'male' || p.sex === 'female') {
    const label = p.sex === 'male' ? '男' : '女';
    const age = Number(p.age) > 0 ? `${p.age} 岁` : '';
    const younger = p.sex === 'male' ? '弟' : '妹';
    const elder = p.sex === 'male' ? '哥' : '姐';
    const ageNum = Number(p.age) || 0;
    const call = isOwner ? '（主人就是主人，不加称呼）'
      : ageNum >= 20 ? `可以叫「${elder}」`
        : ageNum > 0 && ageNum < 18 ? `看得出比你小，可以叫「${younger}」`
          : ageNum > 0 ? `年纪说不准，用「${elder}」稳` : `没记年龄，只用「${elder}」，不猜「${younger}」`;
    bits.push(`性别：${label}${age ? ` · ${age}` : ''}${p.birthday ? `（生日 ${p.birthday}）` : ''} · ${call}`);
  }
  if (c.helped) bits.push(`帮过你 ${c.helped} 次${c.hurt ? `，让你不痛快 ${c.hurt} 次` : ''}`);
  const events = Array.isArray(p.events) ? p.events.slice(-6) : [];
  if (events.length) {
    bits.push('记得的事：');
    for (const e of events) {
      const when = String(e.ts || '').slice(0, 10);
      const mark = Number(e.d) > 0 ? '＋' : Number(e.d) < 0 ? '－' : '·';
      bits.push(`  ${mark} ${when} ${e.note || e.kind || ''}`);
    }
  }
  if (p.lastTierChangeAt) bits.push(`上次变档：${String(p.lastTierChangeAt).slice(0, 10)}`);
  return bits.join('\n');
}

/** 全部档案的一行式清单（relation_get 不带参数时用）。 */
export function describeRelationsOverview(db, { ownerUin = '' } = {}) {
  // 档位一律从份数现算，**不信档案里存的 tier 字段**——那个字段是写档案那一刻的快照，
  // 阈值一变它就过期了（2026-12-09 抬阈值后真机出过：同一个人 describePerson 说「陌生」、
  // 总览还说「眼熟」，一份档案两种结论）。这里跟 describePerson 保持同一个口径。
  // 不调 ensurePoints 是因为它会改写 rec（排序比较器里改对象不合适），纯函数算更稳。
  const tierOf = (rec) => {
    const pts = Number.isFinite(Number(rec?.points))
      ? decayedPoints(rec)
      : RELATION_TIER_THRESHOLDS[Math.max(0, Math.min(4, Number(rec?.tier) || 0))];
    return effectiveTier(rec, pts);
  };
  const people = Object.values(db?.people ?? {}).sort((a, b) => tierOf(b) - tierOf(a));
  const groups = Object.values(db?.groups ?? {}).sort((a, b) => tierOf(b) - tierOf(a));
  if (!people.length && !groups.length) return '档案还是空的——遇到值得记的人再用 relation_update 记';
  const lines = ['你心里的人际档案：'];
  for (const p of people) lines.push(`· ${p.name || '（没记名字）'} ${p.uin} · ${tierLabelFor(tierOf(p), { uin: p.uin, ownerUin })}`);
  for (const g of groups) lines.push(`· 群 ${g.name || g.uin} · ${tierLabelFor(tierOf(g), {})}`);
  return lines.join('\n');
}
