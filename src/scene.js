/**
 * scene.js — 场景层（显式 scene 对象）。
 *
 * 把散在 persona-layers（personaSceneFromKey）、venue-gate（venue/relation）、scope 里的
 * 「她在哪」收成一个第一等对象，供下游（检索分层 / 信息安全 / 人格场景）统一读。
 *
 * 纯函数、零 IO、零平台依赖。场景枚举与 persona-layers 对齐：
 *   qq-private / qq-group / bili / pet(桌面) / desktop(桌宠全局端)
 */
export const SCENE_VERSION = 1;

export const SCENES = Object.freeze(['qq-private', 'qq-group', 'bili', 'pet', 'desktop']);

/** 场景 → 隐私档：private(私聊/桌宠) / semi-public(群) / public(B站) */
export const SCENE_PRIVACY = Object.freeze({
  'qq-private': 'private',
  'qq-group': 'semi-public',
  bili: 'public',
  pet: 'private',
  desktop: 'private',
});

export const SCENE_LABELS = Object.freeze({
  'qq-private': 'QQ 私聊',
  'qq-group': 'QQ 群聊',
  bili: 'B站',
  pet: '桌宠',
  desktop: '桌面全局端',
});

/**
 * 从会话 key / 平台 / 私聊标记解析当前场景。
 * @param {object} input { key, platform, isPrivate, isPet, isDesktop }
 */
export function resolveScene({ key = '', platform = '', isPrivate = false, isPet = false, isDesktop = false } = {}) {
  const k = String(key ?? '');
  let venue = '';
  if (isDesktop) venue = 'desktop';
  else if (isPet || String(platform).toLowerCase() === 'pet') venue = 'pet';
  else if (String(platform).toLowerCase() === 'bili') venue = 'bili';
  else if (k.startsWith('group:')) venue = 'qq-group';
  else if (k.startsWith('private:') || isPrivate) venue = 'qq-private';
  else venue = 'qq-private';
  return {
    venue,
    platform: String(platform ?? ''),
    privacy: SCENE_PRIVACY[venue] ?? 'private',
    isPrivate: (SCENE_PRIVACY[venue] ?? 'private') === 'private',
  };
}

/** 场景隐私档取整数值（用于比较门槛：private > semi-public > public）。 */
export function scenePrivacyRank(scene) {
  const p = String(scene?.privacy ?? 'private');
  return p === 'private' ? 2 : p === 'semi-public' ? 1 : 0;
}

/** 一个「别处」的记录能否在当前场景可见：私密记录只在私密场景出现。 */
export function sceneVisible(record, scene) {
  const recPrivacy = String(record?.private === true || record?.scope === 'pet' ? 'private' : 'semi-public');
  return scenePrivacyRank({ privacy: recPrivacy }) <= scenePrivacyRank(scene);
}
