/**
 * memory-tier.js — W 驱动三层存储：活跃时间线 / 向量低活跃层 / 归档。
 *
 * 设计意图（用户 2026-12-03）：W 是唯一主变量，驱动一条记忆在三层间流动：
 *   · active  7 天窗口内、权重够 → 活跃时间线（有界上下文）；
 *   · vector  过了活跃期或权重降 → 向量低活跃层（同时充当语义检索层）；
 *   · archive 权重继续低 + 无反弹 → 归档（全量卡，永不删）。
 *
 * 纯函数：只按 W + age + 是否反弹 归层，不读写存储。
 */
import { wFloorOf } from '../core/forgetting-curve.js?rev=20261224-v51-correction-note-retry';

export const MEMORY_TIER_VERSION = 2;

export const DEFAULT_TIER_CONFIG = Object.freeze({
  activeDays: 7,       // 活跃时间线窗口（天）
  activeMinW: 0.5,     // 活跃期内权重低于此值也降层（0.5：实测 2000 条只砍 33，比 1.0 合理）。
  //   2026-12-08 复测（memory-audit-actions）：真机 active 仅 5.2%，建议放宽到 0.4——
  //   走配置层（memoryCard.tier.activeMinW: 0.4），不动 core 默认（test-core-line 钉着 0.5）。
  archiveMaxW: 0.3,    // 权重跌破此值 → 归档
});

const num = (v, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};

/**
 * 归层。
 * @param {object} record { weight, ageDays, rebound }
 * @param {object} cfg tier 配置
 * @returns { tier:'active'|'vector'|'archive', reason }
 */
export function assignMemoryTier(record = {}, cfg = DEFAULT_TIER_CONFIG) {
  const c = { ...DEFAULT_TIER_CONFIG, ...(cfg && typeof cfg === 'object' ? cfg : {}) };
  const weight = num(record.weight, 0);
  const ageDays = num(record.ageDays, 0);
  const rebound = record.rebound === true;

  // 永久记忆（闪光/置顶/锚点/主人重要）恒归 active，与遗忘曲线的残底判定对齐，不因 age 降层。
  if (wFloorOf(record).permanent) return { tier: 'active', reason: 'permanent' };
  if (rebound) return { tier: 'active', reason: 'rebound' };
  if (weight <= c.archiveMaxW) return { tier: 'archive', reason: 'low-weight' };
  if (ageDays <= c.activeDays && weight >= c.activeMinW) return { tier: 'active', reason: 'within-window' };
  if (ageDays > c.activeDays) return { tier: 'vector', reason: 'past-window' };
  return { tier: 'vector', reason: 'low-weight' };
}

/** 分区：把一组记录按 tier 归到三堆。 */
export function partitionByTier(records, cfg = DEFAULT_TIER_CONFIG) {
  const out = { active: [], vector: [], archive: [] };
  for (const r of (Array.isArray(records) ? records : [])) {
    out[assignMemoryTier(r, cfg).tier].push(r);
  }
  return out;
}
