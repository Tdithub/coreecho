/**
 * person-archive.js — 人物信息档案：跨平台认人 + 按人拉起关系/认知卡。
 *
 * 设计意图（用户 2026-12-03）：
 *   · 人物卡先「认人」（土豆 QQ 号 = 土豆 B站 uid = 同一个人），再按 personId 拉起认知模型；
 *   · 按需加载：认出「土豆」只拉土豆的关系+认知卡，不把所有人装进上下文；
 *   · 人物卡 + 认知卡 = 同一张「人物信息档案」的两张视图。
 *
 * 纯函数、零 IO。身份映射表 aliases 由宿主维护（personId → { qq, bili, names }）。
 */
export const PERSON_ARCHIVE_VERSION = 1;

/** 跨平台身份归一：给定任一标识（QQ/B站/名字），解析出 canonical personId。 */
export function resolvePersonId({ qqUin = '', biliUid = '', name = '', aliases = {}, defaultId = '' } = {}) {
  const q = String(qqUin ?? '').trim();
  const b = String(biliUid ?? '').trim();
  const n = String(name ?? '').trim();
  const table = aliases && typeof aliases === 'object' ? aliases : {};
  for (const [pid, alias] of Object.entries(table)) {
    const a = alias && typeof alias === 'object' ? alias : {};
    const names = Array.isArray(a.names) ? a.names.map(String) : [];
    if ((q && String(a.qq ?? '') === q)
      || (b && String(a.bili ?? '') === b)
      || (n && names.includes(n))) return pid;
  }
  if (defaultId) return String(defaultId);
  return q || b || n || 'unknown';
}

/** 按需加载：从多份档案里只挑出 personId 对应的那份（省上下文）。 */
export function pickPersonArchive(personId, archives = {}) {
  const table = archives && typeof archives === 'object' ? archives : {};
  return table[String(personId)] ?? null;
}

/**
 * 组装一张人物信息档案：身份 + 关系 + 认知卡，三块合并成一个只读对象。
 * @param {object} opts { personId, identity, relations, cognition }
 */
export function buildPersonArchive({ personId = '', identity = {}, relations = null, cognition = null } = {}) {
  return {
    personId: String(personId ?? ''),
    identity: identity && typeof identity === 'object' ? identity : {},
    relations: relations ?? null,   // 关系档位/份数/事件流（relations.js 的口径）
    cognition: cognition ?? null,   // 认知卡（user-model 泛化到任意 personId）
  };
}

/** 人物卡视图：只取「此刻面前是谁」需要的部分（身份 + 关系），不含认知卡长文。 */
export function personCardView(archive) {
  if (!archive) return null;
  return {
    personId: archive.personId,
    identity: archive.identity,
    relations: archive.relations,
  };
}

/** 认知卡视图：只取长期稳定模型（可单独注入第一轮稳定锚）。 */
export function cognitionView(archive) {
  if (!archive) return null;
  return archive.cognition;
}
