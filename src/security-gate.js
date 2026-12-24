/**
 * security-gate.js — 边⑤：场景 + 身份 + 关系 → 信息安全（可见范围）。
 *
 * 设计意图（用户 2026-12-03）：信息安全 = 场景层 + 身份 + 关系/好感 共同决定
 * 一条记忆的可见范围（scope）与「能不能记敏感内容」。私聊+本人+自己人 → private，
 * 群聊+群友 → 公开，B站 → shared；私密内容只在私密场景可见。
 *
 * 纯函数、零 IO。输入 scene（src/scene.js 的 resolveScene 结果）+ 身份关系。
 */
import { scenePrivacyRank } from './scene.js?rev=20261224-v51-correction-note-retry';

export const SECURITY_GATE_VERSION = 1;

/** 关系档位（与 venue-gate RELATION_TIERS 同口径）0..4。 */
export const TIER_自己人 = 4;
export const TIER_亲近 = 3;

/**
 * 安全判定：返回推荐 scope + 敏感内容是否放行 + 可见档。
 * @param {object} input { scene, isOwner, relationTier, likingNet }
 */
export function securityDecision({ scene, isOwner = false, relationTier = 0 } = {}) {
  const privacy = String(scene?.privacy ?? 'private');
  const venue = String(scene?.venue ?? 'qq-private');
  const tier = Math.max(0, Math.min(4, Math.round(Number(relationTier) || 0)));
  const trusted = isOwner === true || tier >= TIER_自己人;

  let scope = 'private';
  if (venue === 'bili') scope = 'shared';
  else if (venue === 'qq-group') scope = 'qq';
  else if (venue === 'pet' || venue === 'desktop') scope = 'pet';
  else scope = 'qq'; // qq-private

  return {
    venue,
    privacy,
    scope,
    allowSensitive: privacy === 'private' && trusted,
    trusted,
    rank: scenePrivacyRank({ privacy }),
  };
}

/** 一条记录能否被当前场景读取（信息安全强过滤：私密内容只在私密场景可见）。 */
export function recordVisible(record, decision) {
  if (!record) return false;
  const isPrivateRec = record.private === true || record.scope === 'private' || record.scope === 'pet';
  if (isPrivateRec && !(String(decision?.privacy ?? 'private') === 'private')) return false;
  return true;
}
