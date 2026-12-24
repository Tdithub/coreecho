// 人物卡（person card）：每轮开口前，把「眼前这个人是谁」拼成一小段独立注入块。
//
// 为什么不并进记忆卡：
//   记忆卡是**按会话**预渲染并缓存的（memory-card-prompt-qq-groups.json 的 blocks[key]），
//   一份块服务一整个会话；而人物卡要跟着**当前说话人**走——同一个群，甲说话和乙说话，
//   眼前的人不是同一个。所以它在唤醒时按 (会话, 说话人) 现场算，不写任何缓存文件。
//
// 数据来源（本模块只读，不写）：
//   · <char>/relations.json —— 名字 / 份数 / 档位 / 关系事件；路径规则与记忆卡同源
//     （复用 memory-card.js 的 resolveRelationsPath，避免两处各自拼路径）；
//   · 记忆卡 <char>/memory/memory-card.json 的 records —— 这个人在**当前会话**里留下的事。
//
// 隐私边界（硬规则，不是配置）：
//   · 只用 conversationKey === 当前会话 的记录：别的人群聊/私聊记忆不许借人物卡串台；
//   · sensitive 记录永不上人物卡（与记忆卡对 B站 的处理一致）；
//   · 读不到文件 = 返回空卡，绝不抛、绝不编。
import { resolveRelationsPath } from './memory-card.js?rev=20261224-v51-correction-note-retry';
import {
  RELATION_TIER_LABELS,
  RELATION_TIER_HINTS,
  RELATION_TIER_THRESHOLDS,
  RELATION_SELF_TIER,
  RELATION_DAYS_BEFORE_DECAY,
  RELATION_DECAY_PER_WEEK,
  readRelations,
  tierFromPoints,
  effectiveTier,
  decayedPoints,
} from './relations.js?rev=20261224-v51-correction-note-retry';

export const DAY_MS = 24 * 3600 * 1000;

// 档位口径只有一份真源：`src/relations.js`（写者）。这里只做别名，
// 免得「档案涨到几份算熟人」在两处各写一遍、某天改了其中一处就开始漂移。
/** 档位标签 / 行为提示。份数 → 档位（阈值同 roles 角色卡「骨二」）。 */
export const PERSON_TIER_LABELS = RELATION_TIER_LABELS;
export const PERSON_TIER_HINTS = RELATION_TIER_HINTS;
export const PERSON_TIER_THRESHOLDS = RELATION_TIER_THRESHOLDS;
export const PERSON_SELF_TIER = RELATION_SELF_TIER;
/** 连续 21 天没互动后，每周掉 1 份（只影响**显示**，不落库——落库由维护器做，避免双重衰减）。 */
export const PERSON_DECAY_AFTER_DAYS = RELATION_DAYS_BEFORE_DECAY;
export const PERSON_DECAY_PER_WEEK = RELATION_DECAY_PER_WEEK;

export const DEFAULT_PERSON_CARD_CONFIG = {
  enabled: true,
  maxChars: 320,   // 整块上限；记忆卡是 2200，这一块必须小，否则每轮都在挤别人的位置
  maxItems: 3,     // 「你记得他的事」最多几条
  itemChars: 44,   // 单条截断
  includeHints: true, // 是否带档位行为提示（那五行）
  includeEvent: true, // 是否带一条最近的关系事件
};

export function normalizePersonCardConfig(raw = {}) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const num = (v, d, lo, hi) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    return Math.max(lo, Math.min(hi, Math.round(n)));
  };
  return {
    enabled: src.enabled !== false,
    maxChars: num(src.maxChars, DEFAULT_PERSON_CARD_CONFIG.maxChars, 80, 2000),
    maxItems: num(src.maxItems, DEFAULT_PERSON_CARD_CONFIG.maxItems, 0, 10),
    itemChars: num(src.itemChars, DEFAULT_PERSON_CARD_CONFIG.itemChars, 12, 120),
    includeHints: src.includeHints !== false,
    includeEvent: src.includeEvent !== false,
  };
}

/** 份数 → 档位（0~4）。纯函数，不碰文件。口径在 `src/relations.js`。 */
export const personTierFromPoints = tierFromPoints;

/**
 * 生效档位：份数算出来的档位，「自己人」要主人点头才生效，否则压在「亲近」。
 * 与写者同一份实现（`src/relations.js`），不会再出现「显示自己人、实际按亲近算」。
 */
export const personEffectiveTier = effectiveTier;

/** 21 天没互动后每周掉 1 份（最低 0）。只算不写。 */
export function personDecayedPoints(entry, now = Date.now()) {
  // 写者只认 lastInteractionAt；人物卡多一层兜底：老档案可能只有 counters.lastSeen。
  return decayedPoints({
    points: entry?.points,
    lastInteractionAt: entry?.lastInteractionAt || entry?.counters?.lastSeen || '',
  }, now);
}

/** 记忆卡路径对象 → relations.json 路径（与 src/memory-card.js 同一规则，不另起一套）。 */
export function relationsPathFor(paths) {
  return resolveRelationsPath(paths);
}

/** 读 relations.json；读不到/坏了都返回空表，绝不抛（原因由 readRelations 带回，这里只取数据）。 */
export function loadRelations(relationsPath) {
  if (!relationsPath) return { version: 1, people: {}, groups: {} };
  return readRelations(relationsPath).db;
}

/** 取「眼前这个人 / 这个群」的档案：私聊按 QQ 号，群按 group:<群号>。 */
export function personEntryOf(relations, focus = {}) {
  const people = relations?.people ?? {};
  const groups = relations?.groups ?? {};
  const key = String(focus?.key ?? '').trim();
  const uin = String(focus?.uin ?? '').trim();
  if (uin && people[uin]) return people[uin];
  if (key && groups[key]) return groups[key];
  return null;
}

/** 档位显示名：主人不算档位，就是主人。 */
export function personTierLabel(entry, { isOwner = false, points } = {}) {
  if (isOwner) return '主人';
  if (!entry) return '还没记档';
  return PERSON_TIER_LABELS[personEffectiveTier(entry, points)] ?? PERSON_TIER_LABELS[0];
}

/** 「3 小时前 / 2 天前」——给模型看的时间，不用绝对日期（它不需要知道时间戳）。 */
export function formatRelative(ts, now = Date.now()) {
  const at = Date.parse(ts || '') || 0;
  if (!at) return '';
  const diff = Math.max(0, now - at);
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < DAY_MS) return `${Math.floor(diff / (3600 * 1000))} 小时前`;
  const days = Math.floor(diff / DAY_MS);
  if (days < 30) return `${days} 天前`;
  return `${Math.floor(days / 30)} 个月前`;
}

/**
 * 「你记得他的事」挑几条。
 * 隐私：只认当前会话（scope='conversation'）；sensitive 一律不选。
 * 排序：pinned → 重要度 → 最近提到过。
 */
export function pickPersonMemories(records, focus = {}, config = {}) {
  const cfg = normalizePersonCardConfig(config);
  if (cfg.maxItems <= 0) return [];
  const key = String(focus?.key ?? '').trim();
  const uin = String(focus?.uin ?? '').trim();
  const isPrivate = key.startsWith('private:');
  const out = [];
  for (const rec of (Array.isArray(records) ? records : [])) {
    if (!rec || rec.sensitive === true) continue;
    if (rec.clarity === 'forgotten') continue;
    if (rec.isSelf === true) continue; // 她自己说的话不算「他记得他的事」
    const conv = String(rec.conversationKey ?? '').trim();
    if (conv !== key) continue; // 串台防线：别人的会话里的记忆不许出现在这个人身上
    const sid = String(rec.senderId ?? '').trim();
    // 私聊是一对一，会话本身就是这个人；群聊必须对上说话人，否则会把别人说的话安到他头上。
    if (!isPrivate && sid !== uin) continue;
    const text = String(rec.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    out.push(rec);
  }
  out.sort((a, b) => (Number(b.pinned === true) - Number(a.pinned === true))
    || ((Number(b.importance) || 0) - (Number(a.importance) || 0))
    || ((Date.parse(b.lastSeenAt || b.createdAt || 0) || 0) - (Date.parse(a.lastSeenAt || a.createdAt || 0) || 0)));
  return out.slice(0, cfg.maxItems);
}

/**
 * 拼人物卡。
 * 返回 { text, stats }：text 为空串 = 这一轮没有人物卡（不注入空块）。
 * stats 给观测用（P2 的注入日志要记录「为什么注了/为什么没注」）。
 */
export function buildPersonCard({
  relations = null, records = [], focus = {}, now = Date.now(), config = {}, ownerLabel = '主人',
  // [localpatch:person-card-identity-only] 2026-12-10 去重①：档位/份数是**认知块的活**。
  // relationInjected=true 表示这一轮认知块的关系栏已经进了 prompt（bridge 由 cognitionLine 判定）。
  // 那时人物卡只留身份（名字/称呼/几件事/关系事件），不再念一遍「眼熟 · 聊过 N 次 · N 份」。
  // 认知块没进 prompt（默认 shadow）时保持旧行为——否则档位会两头都没有，比重复更糟。
  relationInjected = false,
} = {}) {
  const cfg = normalizePersonCardConfig(config);
  const empty = (reason) => ({ text: '', stats: { reason, chars: 0, items: 0, tier: null } });
  if (!cfg.enabled) return empty('disabled');
  const key = String(focus?.key ?? '').trim();
  const uin = String(focus?.uin ?? '').trim();
  if (!uin) return empty('no-focus');
  const isOwner = focus?.isOwner === true;
  const entry = personEntryOf(relations, focus);
  if (entry?.name === undefined && !uin) return empty('no-focus');
  const points = entry ? personDecayedPoints(entry, now) : null;
  const tier = entry ? personEffectiveTier(entry, points) : null;
  const items = pickPersonMemories(records, focus, cfg);
  if (!entry && !items.length) return empty('unknown-person');

  const name = isOwner
    ? `${ownerLabel}（主人）`
    : String(entry?.name || focus?.name || `QQ${uin}`).replace(/\s+/g, ' ').trim().slice(0, 16);
  const tierLabel = personTierLabel(entry, { isOwner, points });
  const hint = cfg.includeHints && tier != null ? (PERSON_TIER_HINTS[tier] ?? '') : '';
  // 认知块在场 → 抬头只写名字；不在场 → 老写法兜底（档位 + 提示语）。
  const head = relationInjected
    ? `【眼前这个人】${name}`
    : `【眼前这个人】${name}｜${tierLabel}${hint ? ` · ${hint}` : ''}`;

  const facts = [];
  const created = Date.parse(entry?.created || '') || 0;
  const ageDays = created ? Math.max(0, Math.floor((now - created) / DAY_MS)) : null;
  const lastSeen = formatRelative(entry?.counters?.lastSeen || entry?.lastInteractionAt, now);
  const bits = [];
  if (ageDays != null) bits.push(ageDays <= 0 ? '今天第一次见' : `认识 ${ageDays} 天`);
  if (lastSeen) bits.push(`最近 ${lastSeen}说过话`);
  if (points != null && !relationInjected) bits.push(`关系 ${points} 份`);
  if (bits.length) facts.push(`· ${bits.join('，')}`);

  if (items.length) {
    const said = items
      .map((rec) => String(rec.text ?? '').replace(/\s+/g, ' ').trim().slice(0, cfg.itemChars))
      .filter(Boolean)
      .join('；');
    // 用名字点明「这些话是谁说的」：不猜「他/她」（关系档里的 sex 常常是空的，
    // 猜错性别比多写两个字得罪人多了）。
    const saidName = String(entry?.name || focus?.name || `QQ${uin}`).replace(/\s+/g, ' ').trim().slice(0, 16);
    if (said) facts.push(`· 你记得${saidName}说过：${said}`);
  }

  if (cfg.includeEvent) {
    const events = Array.isArray(entry?.events) ? entry.events : [];
    const last = [...events].reverse().find((e) => String(e?.note ?? '').trim());
    if (last) {
      const note = String(last.note).replace(/\s+/g, ' ').trim().slice(0, cfg.itemChars);
      const when = formatRelative(last.ts, now);
      if (note) facts.push(`· 关系：${note}${when ? `（${when}）` : ''}`);
    }
  }

  const lines = [head, ...facts];
  let text = lines.join('\n');
  // 超预算：先丢事实行（从最后一条往前丢），最后才硬截断——保证「这个人是谁」这一行永远在。
  while (text.length > cfg.maxChars && facts.length) {
    facts.pop();
    text = [head, ...facts].join('\n');
  }
  if (text.length > cfg.maxChars) text = `${text.slice(0, Math.max(0, cfg.maxChars - 1))}…`;
  return {
    text,
    stats: { reason: 'ok', chars: text.length, items: items.length, tier, points, name, identityOnly: relationInjected === true },
  };
}
