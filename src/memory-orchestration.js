/**
 * memory-orchestration.js — 外层联动的编排门面（接线层）。
 *
 * 把 6 个外层模块按设计稿的优先级顺序串成一个入口，宿主（DSH 插件 / 桌面）只调这一个函数：
 *   人格(宿主自己拼) → 场景 → 人物档案 → 信息安全 → 三维调制 → 检索分层 → 三层归层。
 *
 * 为什么放 src/：core 是纯机制（不可反向依赖 src），而编排需要「宿主才知道」的
 * scene key / person 身份表 / 注入预算 —— 这些是工程层概念，天然属于 src。
 *
 * 配置门控：config.enabled !== true 时零开销，返回 { enabled:false }。
 */
import { resolveScene } from './scene.js?rev=20261224-v51-correction-note-retry';
import { resolvePersonId, pickPersonArchive } from './person-archive.js?rev=20261224-v51-correction-note-retry';
import { securityDecision, recordVisible } from './security-gate.js?rev=20261224-v51-correction-note-retry';
import { modulateEmotionByRelation } from './encode-modulation.js?rev=20261224-v51-correction-note-retry';
import { composeRetrievalLayers } from './retrieval-layers.js?rev=20261224-v51-correction-note-retry';
import { assignMemoryTier, partitionByTier, DEFAULT_TIER_CONFIG } from './memory-tier.js?rev=20261224-v51-correction-note-retry';

export const MEMORY_ORCHESTRATION_VERSION = 1;

export const DEFAULT_ORCHESTRATION_CONFIG = Object.freeze({
  enabled: false,
  tier: Object.freeze({ activeDays: 7, activeMinW: 1.0, archiveMaxW: 0.3 }),
  budget: Object.freeze({ stableMaxChars: 2400, recentMaxChars: 2600, totalMaxChars: 5000 }),
});

export function normalizeOrchestrationConfig(input = {}) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    enabled: raw.enabled === true,
    tier: raw.tier && typeof raw.tier === 'object' ? raw.tier : DEFAULT_ORCHESTRATION_CONFIG.tier,
    budget: raw.budget && typeof raw.budget === 'object' ? raw.budget : DEFAULT_ORCHESTRATION_CONFIG.budget,
  };
}

/**
 * 一站式编排：场景 → 人物 → 安全过滤 → 三维调制 → 检索分层 → 三层归层。
 * @param {object} opts {
 *   sceneInput: { key, platform, isPrivate, isPet, isDesktop },
 *   personInput: { qqUin, biliUid, name, aliases, isOwner, relationTier, likingNet, archives },
 *   records: [],            // 记忆记录（含 weight/ageDays/private/scope）
 *   emotion: { A, I, R },   // 待调制的三维（可选）
 *   stable: string[], recent: string[],  // 检索分层原料（可选）
 *   config: { enabled, tier, budget },
 * }
 */
/**
 * 记录级安全过滤器（逐会话渲染挂点）：由宿主经 runtimeSharing.recordFilter 注入 sectionize。
 * 按渲染上下文（platform + conversationKey）解析场景，用 security-gate 过滤私密记录。
 */
/**
 * 记录级 W 分流过滤器：按 assignMemoryTier 只放行 active 层进提示词。
 * vector（低活跃）层留给向量语义检索，archive 层已归档——都不进活跃注入块。
 * 由宿主经 runtimeSharing.recordFilter 注入；默认关（config.memoryCard.tier.enabled）。
 */
// [localpatch:tier-defaults-single-source] 默认值必须跟 memory-tier 的 DEFAULT_TIER_CONFIG 同源。
//   以前这里写死 activeDays=7 / activeMinW=1.0，而 assignMemoryTier 的默认是 7 / 0.5 ——
//   两套默认值让「同一个开关」在两处判出不同的 active 数（实测同一张 2594 条的卡：
//   7d/1.0 只有 358 条 active，7d/0.5 是 368 条；且 1.0 把 1583 条 W<1 的记录全踢出候选池）。
//   改为一律从 DEFAULT_TIER_CONFIG 取值，谁要不同的窗口就在 memoryCard.tier 里显式写。
export function tierRecordFilter({
  activeDays = DEFAULT_TIER_CONFIG.activeDays,
  activeMinW = DEFAULT_TIER_CONFIG.activeMinW,
  archiveMaxW = DEFAULT_TIER_CONFIG.archiveMaxW,
} = {}) {
  return (record, _ctx = {}) => {
    const t = record?.createdAt ? Date.parse(record.createdAt) : NaN;
    const ageDays = Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 86400000) : 0;
    const tier = assignMemoryTier({ ...record, ageDays }, { activeDays, activeMinW, archiveMaxW });
    return tier.tier === 'active';
  };
}

export function securityRecordFilter() {
  return (record, ctx = {}) => {
    const platform = String(ctx.platform ?? '');
    const key = String(ctx.conversationKey ?? '');
    let scene;
    if (platform === 'bili') scene = resolveScene({ platform: 'bili' });
    else if (platform === 'pet') scene = resolveScene({ platform: 'pet' });
    else if (key.startsWith('group:')) scene = resolveScene({ key });
    else scene = resolveScene({ key: 'private:1', isPrivate: true });
    const decision = securityDecision({ scene, isOwner: false });
    return recordVisible(record, decision);
  };
}

export function orchestrateMemory(opts = {}) {
  const cfg = normalizeOrchestrationConfig(opts.config);
  if (!cfg.enabled) return { enabled: false };

  const scene = resolveScene(opts.sceneInput ?? {});
  const personInput = opts.personInput ?? {};
  const personId = resolvePersonId(personInput);
  const archive = pickPersonArchive(personId, personInput.archives);
  const relationTier = Math.max(0, Math.min(4, Math.round(Number(personInput.relationTier ?? archive?.relations?.tier ?? 0) || 0)));
  const likingNet = Math.min(1, Math.max(-1, Number(personInput.likingNet ?? 0) || 0));

  const decision = securityDecision({ scene, isOwner: personInput.isOwner === true, relationTier });
  const records = Array.isArray(opts.records) ? opts.records : [];
  const visible = records.filter((r) => recordVisible(r, decision));

  const modulated = opts.emotion
    ? modulateEmotionByRelation({ emotion: opts.emotion, relationTier, likingNet })
    : null;

  const layers = composeRetrievalLayers({
    stable: opts.stable ?? [],
    recent: opts.recent ?? [],
    budget: cfg.budget,
  });

  const tiers = partitionByTier(visible, cfg.tier);

  return {
    enabled: true,
    scene,
    personId,
    archive,
    relationTier,
    likingNet,
    decision,
    visible,
    modulated,
    layers,
    tiers,
  };
}
