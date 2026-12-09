// [core-support] 非设计稿机制：场地闸门（私聊/群/半公开），文稿 场地/venue 0 命中，属平台语义。
// [localpatch:venue-gate]
// 隐私闸门：两道维度决定一条记忆能不能在「这个场地、这个人面前」露出来。
//
// 维度一（场地 venue）：public / semi-public / private，记录天花板 ceiling 决定它能出现在多公开的地方。
// 维度二（好感 relation）：带 private/sensitive 标记的记录，只在「亲近(3)/自己人(4)」面前露（信任门槛）。
//
// 场地三档（rank 越大越私密）：
//   public(0)      B站评论区/动态 —— 只露公开内容
//   semi-public(1) QQ群 —— 露群聊 + 公开内容，不露私聊
//   private(2)     QQ私聊 / 桌宠 —— 都能露
//
// 记录的天花板 ceiling（这条记录能出现在「最公开」的场地等级）：
//   · private / sensitive 标记 → 2（私密）
//   · conversationKey 是 group: → 1（半公开）
//   · platform 是 bili → 0（公开）
//   · 其他（QQ私聊 private: / 桌宠 pet: / 无来源事件日志）→ 2（默认私密，宁少漏不多漏）
//
// 好感维度（第二个闸，默认关，只在 relation.enabled=true 时生效）：
//   · 非 private/sensitive 记录不受好感限制；
//   · private/sensitive 记录，只有对「眼前这个人」的好感 >= minTierForPrivate（默认 3=亲近）才可见。
//   · 好感来源 = relations.js 五档（陌生0/眼熟1/熟人2/亲近3/自己人4）+ record.personTier，由调用方传 context.relation。
//
// [localpatch:venue-relation-tighten] 好感分档细化（默认关，semiPublicSteps）：
//   上面那道好感闸是「私密记录的信任门槛」，管的是**能不能看私密的内容**；
//   这里这道是「半公开场地里能不能多看一点」，管的是**同一批群记录里露多少**。
//   设计意图（用户 2026-12-09 拍板）：先让「群聊只放行公共可分享的记忆」这个基线正确，
//   再让好感做**额外收紧/放宽**，而不是当基础门槛——否则群友档位普遍卡在 0~1（relations.js
//   一天只加一份），一刀切就等于集体失忆。
//
//   规则：把场地 rank 加上「这个人给场地抬了几档」，得到**这个人实际能看的 rank**。
//     effectiveRank = clamp(rank(venue) + steps(tier), 0, rank(venue))
//     因为 steps<=0，这个人永远看不比基线更多，只会更少。
//   没有档案（relation == null / undefined）= 没有依据 → steps 恒 0，按基线放行，不惩罚。
//   relationTier(undefined) 会回落 0（陌生），所以**这里不能靠 tier 判断有没有档案**，
//   必须先看原始值是否为 null/undefined——否则 70 个没档案的群友会被当成陌生人压到底。
//
// 规则（都过才可见）：ceiling(record) <= effectiveRank(venue, relation) 且 relationVisible(...)。
//   · 判定口径是「天花板 ≤ 当前场地等级」，**不是**「记录来源是不是群」。
//     群记录的天花板就是 1，所以它出现在 semi-public(1) 完全合规；把它算成泄漏是判据写错了
//     （`scripts/dryrun-core-e2e.mjs` 的 C2 曾这么误判，2026-12-09 已改成按 ceiling 重算）。
//   · 例：私聊里的私密心事（private:true）——在 public/semi-public 场地被场地闸挡掉；
//        在 private 场地，若对方只是熟人(2)，被好感闸挡掉；若是亲近(3)/自己人(4) 才露。
//
// 纯函数、零 IO、默认关（enabled:false，由调用方传 config）。

export const VENUE_GATE_VERSION = 2;

/** 支持的场地（rank 越大越私密）。 */
export const VENUES = Object.freeze(['public', 'semi-public', 'private']);

/** 场地 → rank。 */
export const VENUE_RANK = Object.freeze({ public: 0, 'semi-public': 1, private: 2 });

/** 好感五档（relations.js 的档位名 → tier 数字）。 */
export const RELATION_TIERS = Object.freeze({ 陌生: 0, 眼熟: 1, 熟人: 2, 亲近: 3, 自己人: 4 });

export const DEFAULT_VENUE_GATE_CONFIG = Object.freeze({
  enabled: false,
  relation: Object.freeze({ enabled: false, minTierForPrivate: 3 }),
  // [localpatch:venue-relation-tighten] 半公开场地按好感收紧：默认关，且默认是「不额外收紧」的零值。
  semiPublicSteps: Object.freeze({ 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 }),
});

/**
 * 半公开场地好感收紧的推荐档（**不要**直接当默认值：默认全 0 = 不收紧，行为不变）。
 *
 * 口径：以「熟人(2)」为基线，比熟人更生的人少看一档。
 *   陌生(0) / 眼熟(1) → 半公开场地降一档：rank 1→0，只剩下天花板 0 的公开记录（群记录 ceiling=1 被挡）。
 *   熟人(2)           → 基线，群记录照常可见。
 *   亲近(3) / 自己人(4) → 仍是基线：场地闸只负责「别多看」，放宽由检索排序做，不在这里开口子。
 *
 * 为什么基线定在熟人而不是陌生：真机实测群聊 71 个说话人里有 70 个没档案
 * （relations.json 只有 2 人），若以「陌生」为基线，等于整群失忆。
 */
export const SEMI_PUBLIC_STEPS_RECOMMENDED = Object.freeze({ 0: -1, 1: -1, 2: 0, 3: 0, 4: 0 });

/** 收敛配置（默认关，只有显式 true 才开）。 */
export function normalizeVenueGateConfig(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const d = DEFAULT_VENUE_GATE_CONFIG;
  const rel = raw.relation && typeof raw.relation === 'object' && !Array.isArray(raw.relation) ? raw.relation : {};
  const num = (v, fb, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fb);
  // [localpatch:venue-relation-tighten] 每档一个「抬几档」，只接受 <=0（好感只能收紧，不能放宽场地）。
  const rawSteps = raw.semiPublicSteps && typeof raw.semiPublicSteps === 'object' && !Array.isArray(raw.semiPublicSteps)
    ? raw.semiPublicSteps : {};
  const steps = {};
  for (let t = 0; t <= 4; t += 1) steps[t] = Math.round(num(rawSteps[t], 0, -2, 0));
  return {
    enabled: raw.enabled === true,
    relation: {
      enabled: rel.enabled === true,
      minTierForPrivate: Math.round(num(rel.minTierForPrivate, d.relation.minTierForPrivate, 0, 4)),
    },
    semiPublicSteps: steps,
  };
}

/**
 * 记录能出现在「最公开」的场地等级：0 公开 / 1 半公开 / 2 私密。
 * 只看记录自身的元数据（private/sensitive/conversationKey/platform），零 IO。
 *
 * 默认私密（ceiling=2），宁少漏不多漏：只有显式「group:」=半公开、「bili」=公开才降级。
 *   —— 实测线上 803 条全是 QQ私聊(685)+桌宠(107)+无来源事件日志(11)，本就都该私密。
 */
export function recordVenueCeiling(record) {
  if (record?.private === true || record?.sensitive === true) return 2;
  const ck = String(record?.conversationKey ?? '');
  if (ck.startsWith('group:')) return 1;
  if (String(record?.platform ?? '') === 'bili') return 0;
  return 2; // 默认私密：QQ私聊 / 桌宠 / 无来源事件日志（她自己的日记）
}

/**
 * 记录在场地 venue 是否可见：ceiling(record) <= rank(venue)。
 * 未知场地不拦（返回 true，由调用方决定）。
 */
export function venueVisible(record, venue) {
  const rank = VENUE_RANK[venue];
  if (rank === undefined) return true;
  return recordVenueCeiling(record) <= rank;
}

/**
 * [localpatch:venue-relation-tighten] 这个人实际能看的场地等级。
 *
 * steps 只在 venue === 'semi-public' 且 relation 有依据（非 null/undefined）时生效；
 * 其余场地（public/private）与「没档案」一律返回原 rank —— 基线不变，不惩罚没数据的人。
 * 结果永远 <= rank(venue)：好感只能收紧，不能放宽场地。
 */
export function effectiveVenueRank(venue, relation, cfg = DEFAULT_VENUE_GATE_CONFIG) {
  const rank = VENUE_RANK[venue];
  if (rank === undefined) return rank;
  if (venue !== 'semi-public') return rank;
  // 没有档案 = 没有依据：按基线放行。relationTier(undefined) 会回落 0，所以必须先看原始值。
  if (relation === null || relation === undefined || relation === '') return rank;
  const steps = (cfg && cfg.semiPublicSteps) || DEFAULT_VENUE_GATE_CONFIG.semiPublicSteps;
  const step = Number(steps[relationTier(relation)]) || 0;
  if (!step) return rank;
  return Math.min(rank, Math.max(0, rank + step));
}

/** 好感 tier：接受 0-4 数字或档位名（陌生/眼熟/熟人/亲近/自己人）；未知回落 0（陌生，保守）。 */
export function relationTier(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(4, Math.max(0, Math.round(value)));
  }
  if (typeof value === 'string') {
    const n = RELATION_TIERS[value];
    if (n !== undefined) return n;
  }
  return 0;
}

/**
 * 好感维度：非 private/sensitive 记录不受限；private/sensitive 记录需 relation >= minTierForPrivate。
 * 好感门槛没开（relation.enabled!==true）时不拦。
 */
export function relationVisible(record, relation, cfg = DEFAULT_VENUE_GATE_CONFIG) {
  const isPrivateRecord = record?.private === true || record?.sensitive === true;
  if (!isPrivateRecord) return true;
  const rel = (cfg && cfg.relation) || DEFAULT_VENUE_GATE_CONFIG.relation;
  if (rel.enabled !== true) return true;
  return relationTier(relation) >= rel.minTierForPrivate;
}

/** 批量过滤：场地 + 好感两道都过才留。 */
export function venueFilter(records, venue, relation, cfg = DEFAULT_VENUE_GATE_CONFIG) {
  const list = Array.isArray(records) ? records : [];
  // [localpatch:venue-relation-tighten] 算一次这个人能看到的 rank，整批共用（不要每条重算）。
  const rank = effectiveVenueRank(venue, relation, cfg);
  return list.filter((r) => {
    const ok = rank === undefined ? true : recordVenueCeiling(r) <= rank;
    return ok && relationVisible(r, relation, cfg);
  });
}
