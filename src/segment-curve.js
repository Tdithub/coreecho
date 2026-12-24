/**
 * [localpatch:segment-curve] 段（面）级记忆曲线：把记录按「同平台 + 同会话 + 时间相近」切成段，
 * 先算这一段的维持率（没巩固过走 cold 曲线，回忆过走命中锚点曲线），再按「从最外围剥」
 * 给每条记录定清晰度（vivid / clear / fuzzy / trace / forgotten）。
 *
 * 为什么搬进仓库（P0-b，2026-11-18）：
 *   这套算法原本只活在 `~/.dsh/coreecho/scripts/memory/segment-curve.mjs`——仓库外、就地手改、
 *   无版本控制、无测试、角色目录还硬编码。仓库外的薄壳现在只负责「找仓库、读配置、定位角色目录」，
 *   算法与规则全部在这里（照 P0-a.2 把 relations 写者搬进来的同一个模式）。
 *
 * 搬运时**刻意保留**的既有行为：
 *   · 6 分钟硬窗口、30 分钟软窗口（同一说话人、中间没人插话）；
 *   · 段内按 centrality（importance×0.7 + min(20,recallCount)×1.5）从里往外剥：第 3 层起每层 −8%、最多 −72%；
 *   · 今天/昨天的段不削边（fresh-no-peel）；
 *   · pinned 或 importance ≥ 85 = immutable：完全不衰减、不归档、不参与容量淘汰；
 *   · 一年没被命中过、且从没被回忆过 → 淘汰（命中过的按曲线走，免得刚想起过的老记录被误杀）；
 *   · 维持率 < fadeArchiveBelow（默认 0.05）→ 归档；设 0 = 永不按这条归档；
 *   · 超过 capacityMax（默认 600）→ 先淘汰最弱的 trace/fuzzy，pinned 与 ≥85 豁免；
 *   · 判为 forgotten 的先 append 进 memory-card-full.jsonl（archiveReason='curve-forgotten'）再从卡里移除；
 *   · apply 前先备份 `.bak-segcurve-<ts>`（复制的是**磁盘上的原件**，内存里的改动还没落盘）。
 *
 * 搬运时如实修掉的三件事（都写进用例，不是"顺手改语义"）：
 *   ① 仓库外那份从 2026-11-15 的 hit-anchors 补丁起丢了 `rec.clarity = next` 一行 —— 于是
 *      「按间隔重复表重算清晰度」只剩打印，--apply 实际只做容量淘汰（线上 801 条里 781 条 vivid 就是这个原因）。
 *      这里把写回恢复了，但由 `curve.writeClarity` 控制，**默认 false** = 保持"只算不写"的现状：
 *      打开后老记录会真的降档、低于阈值的会被移出卡（全量卡里有归档，可恢复），所以交给主人看过数字再开。
 *   ② 「变动 N 条」以前只统计容量淘汰（清晰度变化不计）→ 现在两种都算，且分开报。
 *   ③ 角色目录不再硬编码 char-mw5te5m9，由调用方从 characters/current.json 解析。
 *
 * 新增（P0-b）：按人分档的衰减系数 —— 低分量的人忘得更快、自己人更慢。系数只有一个来源
 * （src/memory-card.js 的 personRetentionCoef），档位优先用维护器盖的 `record.personTier` 戳，
 * 没盖过就现算一次（QQ 号 → 群 key → 昵称），与 targetClarity 走同一套规则。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeCurve,
  normalizePersonDecay,
  personRetentionCoef,
  loadPersonTierIndex,
  personTierOf,
  resolveRelationsPath,
} from './memory-card.js?rev=20261224-v51-correction-note-retry';

export const SEGMENT_CURVE_VERSION = 1;
/** 同一段：间隔 ≤6 分钟直接并段 */
export const SEG_WINDOW_MS = 6 * 60 * 1000;
/** [localpatch:seg-adaptive] 一次深聊可能半小时：6–30 分钟且同一说话人也并段 */
export const SEG_SOFT_WINDOW_MS = 30 * 60 * 1000;
export const MIN_MS = 60 * 1000;
export const HOUR_MS = 60 * MIN_MS;
export const DAY_MS = 24 * HOUR_MS;
export const YEAR_MS = 365 * DAY_MS;
/** 归档备份名（沿用仓库外那份的命名，方便对照历史备份） */
export const SEGMENT_CURVE_BACKUP_TAG = '.bak-segcurve-';

/**
 * 用 createdAt 当出生时间：lastSeenAt 会被命中逻辑反复刷新，不能当年龄。
 * 坏时间一律当 0（"不知道什么时候记的"），不许把它变成 2000 年——
 * `Date.parse('0')` 会得到 946656000000，被当成 26 年前的记忆直接过期。
 */
export const tsOf = (record) => {
  const raw = record?.createdAt || record?.at || 0;
  const parsed = typeof raw === 'number' ? raw : Date.parse(String(raw ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
};
/** 只有显式的 reviewStage 才算"巩固过"；旧的 recallCount 被污染过（999），不参与。 */
export const stageOf = (record) => Math.min(5, Math.max(0, Number(record?.reviewStage ?? 0) || 0));

/** 未巩固曲线：分段指数插值（时间取对数，避免线性出现尖角）。 */
export function coldRetention(ageMs, curve) {
  const anchors = curve.cold.map(([minutes, v]) => [minutes * MIN_MS, v]);
  const t = Math.max(0, Number(ageMs) || 0);
  for (let i = 1; i < anchors.length; i += 1) {
    const [t1, r1] = anchors[i - 1];
    const [t2, r2] = anchors[i];
    if (t <= t2) {
      if (t <= t1) return r1;
      const k = (Math.log(t + 1) - Math.log(t1 + 1)) / (Math.log(t2 + 1) - Math.log(t1 + 1));
      return r1 * (r2 / r1) ** k;
    }
  }
  return anchors[anchors.length - 1][1];
}

/** 已巩固曲线：绝对锚点（10 分 / 1 天 / 1 周 / 1 月 / 6 月）之间线性插值，之后每年 ×yearDecay。 */
export function reviewedRetention(sinceReviewMs, curve) {
  const anchors = curve.hitAnchors.map(({ minutes, v }) => ({ at: minutes * MIN_MS, v }));
  const t = Math.max(0, Number(sinceReviewMs) || 0);
  if (t <= 10 * MIN_MS) return 1 - 0.02 * (t / (10 * MIN_MS));
  for (let i = 1; i < anchors.length; i += 1) {
    const a = anchors[i - 1];
    const b = anchors[i];
    if (t <= b.at) {
      const f = (t - a.at) / Math.max(1, b.at - a.at);
      return a.v + (b.v - a.v) * f;
    }
  }
  const base = anchors[anchors.length - 1];
  const tail = [{ at: base.at, v: base.v }];
  for (let k = 1; k <= 20; k += 1) tail.push({ at: k * YEAR_MS, v: base.v * curve.yearDecay ** k });
  for (let k = 0; k < tail.length - 1; k += 1) {
    const a = tail[k];
    const b = tail[k + 1];
    if (t >= a.at && t <= b.at) {
      const f = (t - a.at) / Math.max(1, b.at - a.at);
      return a.v + (b.v - a.v) * f;
    }
  }
  return tail[tail.length - 1].v;
}

/** 维持率 → 清晰度。阈值全部来自 curve（config.json 可覆盖）。 */
export function clarityOf(rate, curve) {
  if (rate >= curve.clarityVivid) return 'vivid';
  if (rate >= curve.clarityClear) return 'clear';
  if (rate >= curve.clarityFuzzy) return 'fuzzy';
  return 'trace';
}

/** 段的中心：重要度高、被提起多的在里层，外围先忘。 */
export function centrality(record) {
  const importance = Number(record?.importance) || 40;
  const recall = Math.min(20, Number(record?.recallCount) || 0);
  return importance * 0.7 + recall * 1.5;
}

/** 按「同平台 + 同会话 + 时间相近」把记录切成段（按时间升序扫描）。 */
export function buildSegments(records) {
  const sorted = [...(records ?? [])].sort((a, b) => tsOf(a) - tsOf(b));
  const segments = [];
  for (const record of sorted) {
    const last = segments[segments.length - 1];
    const sameTalk = last
      && String(last.platform) === String(record.platform || '')
      && String(last.conversationKey || '') === String(record.conversationKey || '');
    const gap = last ? Math.abs(tsOf(record) - last.lastAt) : Infinity;
    const sameSpeaker = last && String(last.lastSpeaker || '') === String(record.speaker || '');
    const withinSoft = gap <= SEG_WINDOW_MS || (gap <= SEG_SOFT_WINDOW_MS && sameSpeaker);
    if (last && sameTalk && withinSoft) {
      last.lastSpeaker = record.speaker || last.lastSpeaker || '';
      last.members.push(record);
      last.lastAt = tsOf(record);
    } else {
      segments.push({
        platform: record.platform,
        conversationKey: record.conversationKey,
        firstAt: tsOf(record),
        lastAt: tsOf(record),
        lastSpeaker: record.speaker || '',
        members: [record],
      });
    }
  }
  return segments;
}

/** 记录该按谁的档位算：优先维护器盖的戳，没有就现算（与 targetClarity 同一套键）。 */
function tierOfRecord(record, tierIndex) {
  const stamped = record?.personTier;
  if (stamped !== null && stamped !== undefined && stamped !== '' && Number.isFinite(Number(stamped))) {
    return Number(stamped);
  }
  return personTierOf(record, tierIndex);
}

/**
 * 只算不写：产出这一次的清晰度计划（谁该变成什么、为什么、系数多少）。
 * 纯函数——不改传进来的任何记录，方便单独跑 dry-run 与写用例。
 */
export function planClarity({ records = [], curve, personDecay, tierIndex = null, now = Date.now() } = {}) {
  const cv = normalizeCurve(curve ?? {});
  const pd = normalizePersonDecay(personDecay ?? {});
  const segments = buildSegments(records);
  const before = {};
  const after = {};
  const tierCounts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, unknown: 0 };
  const coefCounts = {};
  const changes = [];
  const forgotten = [];
  const rows = [];
  for (const record of records) before[record.clarity] = (before[record.clarity] || 0) + 1;

  for (const segment of segments) {
    const stage = Math.max(...segment.members.map(stageOf));
    const anchor = Math.max(...segment.members.map((m) => Date.parse(m.lastReviewedAt || 0) || 0), 0);
    const since = anchor ? now - anchor : 0;
    const base = stage > 0 && anchor ? reviewedRetention(since, cv) : coldRetention(now - segment.firstAt, cv);
    const ageDays = (now - segment.lastAt) / DAY_MS;
    const ordered = [...segment.members].sort((a, b) => centrality(b) - centrality(a));
    ordered.forEach((record, rank) => {
      const immutable = record.pinned === true || Number(record.importance) >= 85;
      // [localpatch:fresh-no-peel] 今天/昨天的对话不削边：刚聊过的事都在 vivid，别被段内排序削掉
      // [localpatch:peel-floor] 剥边底线由 curve.peelFloor 控制（默认 0.28 = 历史 1 - 0.72）。
      const peel = ageDays <= 1 ? 1 : 1 - Math.min(1 - cv.peelFloor, rank * 0.08);
      const tier = tierOfRecord(record, tierIndex);
      const coef = immutable ? 1 : personRetentionCoef(tier, pd);
      // [localpatch:person-decay] 分档系数乘在最后：低分量的人掉得更快，自己人掉得更慢
      const rate = immutable ? 1 : Math.min(1, Math.max(0, base * peel * coef));
      if (tier === null) tierCounts.unknown += 1;
      else tierCounts[Math.max(0, Math.min(4, Math.round(tier)))] += 1;
      coefCounts[coef.toFixed(2)] = (coefCounts[coef.toFixed(2)] || 0) + 1;
      const hitAt = Date.parse(record.lastReviewedAt || '') || 0;
      // 只有「从没被命中过」才按年龄淘汰；命中过的按曲线走。
      // bornAt <= 0 = 时间戳坏了/缺字段：宁可不淘汰也不能当 26 年前的记忆清掉。
      const bornAt = tsOf(record);
      const expired = !immutable && !hitAt && bornAt > 0 && (now - bornAt) >= YEAR_MS;
      const fadedOut = !immutable && cv.fadeArchiveBelow > 0 && rate < cv.fadeArchiveBelow;
      const next = expired || fadedOut ? 'forgotten' : clarityOf(rate, cv);
      after[next] = (after[next] || 0) + 1;
      const from = String(record.clarity ?? '');
      if (next !== from) {
        changes.push({
          id: String(record.id ?? ''),
          from,
          to: next,
          rate,
          coef,
          tier,
          reason: expired ? 'expired' : (fadedOut ? 'faded' : 'curve'),
          text: String(record.text ?? '').slice(0, 40),
          // 诊断用（给报告/排查看「为什么掉」）：base 是段级维持率，peel 是段内剥边，
          // rank 是它在段内的层数（1 = 最里层）、stage 是巩固档、bornAt 是出生时间。
          base,
          peel,
          rank: rank + 1,
          stage,
          bornAt,
          ageDays: bornAt > 0 ? (now - bornAt) / DAY_MS : null,
          platform: String(record.platform ?? ''),
          conversationKey: String(record.conversationKey ?? ''),
          importance: Number(record.importance) || 0,
        });
      }
      if (next === 'forgotten' && from !== 'forgotten') {
        forgotten.push({ id: String(record.id ?? ''), reason: expired ? 'expired' : (fadedOut ? 'faded' : 'curve') });
      }
      if (rank < 3 || segment.members.length <= 3) {
        rows.push(`  [${next}] R=${rate.toFixed(2)} coef=${coef.toFixed(2)} stage=${stage} 段内第${rank + 1}层 · ${String(record.text || '').slice(0, 40)}`);
      }
    });
  }
  return {
    curve: cv,
    personDecay: pd,
    records: records.length,
    segments: segments.length,
    averagePerSegment: records.length / Math.max(1, segments.length),
    before,
    after,
    tierCounts,
    coefCounts,
    changes,
    forgotten,
    rows,
    samples: rows.slice(0, 12),
  };
}

/**
 * 落地：容量保护 → 备份 → 归档 forgotten → 写回卡。
 * writeClarity=false（默认）时**只做容量淘汰**，与仓库外那份的历史行为完全一致。
 */
export function applyClarityPlan({ card, cardPath, plan, now = Date.now(), writeClarity = false, fullPath = '' } = {}) {
  const cv = plan.curve;
  const result = { backup: '', written: 0, archived: 0, capacityEvicted: 0, writeClarity: writeClarity === true, errors: [] };

  // [localpatch:curve-write] 把计划写回清晰度（关掉时保持现状：只算不写）
  // 注意顺序：写回必须在容量淘汰**之前**。仓库外那份历史代码是淘汰在前、写回在后，
  // 打开写回时会把刚被标成 forgotten 的那条又刷回计划里的档位，淘汰等于没发生
  // （现场表现：「容量淘汰 1 条 · 归档 0 条」，条数一条没少）。
  if (result.writeClarity) {
    const nextById = new Map(plan.changes.map((change) => [change.id, change.to]));
    for (const record of card.records || []) {
      const next = nextById.get(String(record.id ?? ''));
      if (next && record.clarity !== next) {
        record.clarity = next;
        result.written += 1;
      }
    }
  }

  // [localpatch:year-expiry] 容量保护：超过上限先淘汰最弱的 trace/fuzzy（归档腾位）
  const alive = (card.records || []).filter((r) => r.clarity !== 'forgotten');
  if (alive.length > cv.capacityMax) {
    const weakest = alive
      .filter((r) => !r.pinned && Number(r.importance) < 85 && (r.clarity === 'trace' || r.clarity === 'fuzzy'))
      .sort((a, b) => (Number(a.importance) || 0) - (Number(b.importance) || 0) || tsOf(a) - tsOf(b));
    let over = alive.length - cv.capacityMax;
    for (const record of weakest) {
      if (over <= 0) break;
      record.clarity = 'forgotten';
      over -= 1;
      result.capacityEvicted += 1;
    }
  }

  try {
    const backup = cardPath + SEGMENT_CURVE_BACKUP_TAG + Date.now();
    fs.copyFileSync(cardPath, backup);
    result.backup = backup;
  } catch (error) {
    result.errors.push(`备份失败：${error?.message ?? error}`);
  }

  const dead = (card.records || []).filter((r) => r.clarity === 'forgotten');
  // [localpatch:forget-v2] 归档落点与 memory-card.js 的月分档一致（memory-card-full-YYYY-MM.jsonl），
  // 读侧 recallFullMemory/listFullFiles 同时认月文件与旧单文件——这里只改写侧落点。
  // 显式传 fullPath 的调用方仍按原路径落（脚本 dry-run 自定义输出）。
  const monthTag = (() => {
    const d = new Date(now);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  })();
  const archivePath = fullPath
    || path.join(path.dirname(cardPath), 'memory-card-full', `memory-card-full-${monthTag}.jsonl`);
  if (dead.length) {
    try {
      fs.appendFileSync(
        archivePath,
        dead.map((r) => JSON.stringify({ ...r, archivedAt: new Date(now).toISOString(), archiveReason: 'curve-forgotten' })).join('\n') + '\n',
        'utf8',
      );
      result.archived = dead.length;
    } catch (error) {
      result.errors.push(`归档写入失败：${error?.message ?? error}`);
    }
    card.records = (card.records || []).filter((r) => r.clarity !== 'forgotten');
  }

  // 可观测：曲线什么时候跑的、写回了几条、归档了几条
  if (card.stats && typeof card.stats === 'object') {
    card.stats.lastCurveAt = new Date(now).toISOString();
    card.stats.curveWritten = result.written;
    card.stats.curveArchived = result.archived;
    card.stats.curveCapacityEvicted = result.capacityEvicted;
  }
  fs.writeFileSync(cardPath, JSON.stringify(card, null, 2), 'utf8');
  return result;
}

/**
 * 一次完整运行：读记忆卡 → 算计划 → （可选）落地。
 * 角色目录由调用方给（薄壳从 characters/current.json 解析），这里不猜路径。
 */
export function runSegmentCurve({ dir, config = {}, now = Date.now(), apply = false, relationsPath = '', writeClarity } = {}) {
  if (!dir) throw new Error('runSegmentCurve 需要记忆目录（<角色目录>/memory）');
  const cardPath = path.join(dir, 'memory-card.json');
  if (!fs.existsSync(cardPath)) throw new Error(`读不到记忆卡：${cardPath}（角色目录指错了？）`);
  let card;
  try {
    card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
  } catch (error) {
    throw new Error(`记忆卡不是合法 JSON：${cardPath}（${error?.message ?? error}）——先修文件，别硬写`);
  }
  if (!Array.isArray(card.records)) throw new Error(`记忆卡里没有 records 数组：${cardPath}`);

  const memoryCardCfg = config?.memoryCard && typeof config.memoryCard === 'object' ? config.memoryCard : (config ?? {});
  const curve = normalizeCurve(memoryCardCfg.curve ?? {});
  const personDecay = normalizePersonDecay(memoryCardCfg.personDecay ?? {});
  const resolvedRelations = relationsPath || resolveRelationsPath({ dir });
  const tierIndex = loadPersonTierIndex(resolvedRelations);
  const wantWrite = writeClarity === undefined ? curve.writeClarity === true : writeClarity === true;
  const plan = planClarity({ records: card.records, curve, personDecay, tierIndex, now });
  const result = {
    ok: true,
    dir,
    cardPath,
    relationsPath: resolvedRelations,
    relationsFound: Boolean(resolvedRelations) && fs.existsSync(resolvedRelations),
    tierIndexSize: tierIndex.size,
    writeClarity: wantWrite,
    apply: apply === true,
    plan,
    applied: null,
  };
  if (apply === true) {
    result.applied = applyClarityPlan({
      card,
      cardPath,
      plan,
      now,
      writeClarity: wantWrite,
      fullPath: path.join(dir, 'memory-card-full.jsonl'),
    });
  }
  return result;
}

/** 人能读的报告（薄壳直接 console.log 它）。 */
export function formatSegmentCurveReport(result) {
  const { plan } = result;
  const lines = [];
  lines.push(`角色记忆目录：${result.dir}`);
  lines.push(`段数 ${plan.segments}（平均每段 ${plan.averagePerSegment.toFixed(1)} 条，共 ${plan.records} 条）`);
  lines.push(`改前：${JSON.stringify(plan.before)}`);
  lines.push(`改后：${JSON.stringify(plan.after)}`);
  const tierText = [0, 1, 2, 3, 4]
    .map((tier) => `${['陌生', '眼熟', '熟人', '亲近', '自己人'][tier]} ${plan.tierCounts[tier]}`)
    .join(' / ');
  lines.push(
    `按人分档：${plan.personDecay.enabled === false ? '已关闭' : '开启'} · 关系档案${result.relationsFound ? '' : '**不在**'}（${result.relationsPath || '未解析'}，可识别 ${result.tierIndexSize} 条）`,
  );
  lines.push(`          档位分布 ${tierText} / 查不到 ${plan.tierCounts.unknown} · 系数分布 ${JSON.stringify(plan.coefCounts)}`);
  lines.push(`清晰度会变 ${plan.changes.length} 条（其中判归档 ${plan.forgotten.length} 条）`);
  const reasons = {};
  for (const change of plan.changes) reasons[`${change.from}→${change.to}`] = (reasons[`${change.from}→${change.to}`] || 0) + 1;
  if (Object.keys(reasons).length) lines.push(`          变化明细 ${JSON.stringify(reasons)}`);
  if (result.applied) {
    const a = result.applied;
    lines.push(`已写回：清晰度更新 ${a.written} 条${a.writeClarity ? '' : '（**写回未开启**，只动了容量淘汰）'} · 容量淘汰 ${a.capacityEvicted} 条 · 归档 ${a.archived} 条`);
    if (a.backup) lines.push(`备份：${a.backup}`);
    for (const error of a.errors) lines.push(`⚠ ${error}`);
  } else {
    lines.push('（示例，未写回；加 --apply 才会落盘）');
    if (!result.writeClarity) {
      lines.push('注意：memoryCard.curve.writeClarity 现在是 false —— 即使加 --apply，也只做容量淘汰，清晰度不会写回。');
    }
  }
  lines.push('样例：');
  for (const line of plan.samples) lines.push(line);
  return lines.join('\n');
}
