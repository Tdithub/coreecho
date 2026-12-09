// [localpatch:skill-panel] 技能板块（2026-12-08 用户拍板）：她把「知识」用起来的地方。
//
// 定位：人格卡回答「她是谁」，场景卡回答「在这里怎么相处」，技能卡回答「这件事怎么做」。
// 三类分开，技能按「当前场景 + 手上真有的能力」选段注入——不整本手册常驻。
//
// 规则（P7：判据住 core，插件只提供能力清单和 IO）：
//   · 开关：config.enabled 默认 false（灰度纪律，开了才注入）；
//   · 场景匹配：技能 scenes 含当前场景或 'common' 才可见；
//   · 能力门槛：requires 里的能力必须在宿主给的能力清单里——没这能力就不教她做这件事
//     （否则她会照着说明书假装能用，正是人格卡里「没做不假装」要防的）；
//   · 预算：按 weight 降序取，累计到 maxChars / maxSkills 为止，超了记 omitted；
//   · 纯函数零 IO：catalog 由宿主读文件后传入，结果由宿主拼进提示词。
//
// 技能条目形状：
//   { id, title, scenes: ['qq-private'|'qq-group'|'bili'|'pet'|'common'],
//     requires: ['qq.send'|...], weight?, text, enabled? }

export const SKILL_PANEL_VERSION = 1;

export const SKILL_SCENES = Object.freeze(['common', 'qq-group', 'qq-private', 'bili', 'pet']);

export const DEFAULT_SKILL_CONFIG = Object.freeze({
  enabled: false,        // 总开关：关着完全不注入（灰度纪律）
  maxChars: 1200,        // 技能块总预算（字符）
  maxSkills: 6,          // 最多注入几条
  requireCapabilities: true, // 能力门槛：没能力的技能不注入
  triggerBonus: 2,       // 上下文命中卡片 triggers 时的权重倍数（0 = 不按话题加权）
  header: '【动手用的经验】', // 块标题；空字符串 = 不加标题
});

const clampInt = (v, fb, lo, hi) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};

export function normalizeSkillConfig(input) {
  const d = DEFAULT_SKILL_CONFIG;
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  return {
    enabled: raw.enabled === true,
    maxChars: clampInt(raw.maxChars, d.maxChars, 200, 8000),
    maxSkills: clampInt(raw.maxSkills, d.maxSkills, 1, 24),
    requireCapabilities: raw.requireCapabilities !== false,
    triggerBonus: clampInt(raw.triggerBonus, d.triggerBonus, 0, 20),
    header: typeof raw.header === 'string' ? raw.header.slice(0, 24) : d.header,
  };
}

/** 清洗目录：丢掉非法条目，钳制文本长度，去重 id。 */
export function normalizeSkillCatalog(list, { maxTextChars = 800 } = {}) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id ?? '').trim().slice(0, 64);
    if (!id || seen.has(id)) continue;
    const text = String(item.text ?? '').trim();
    if (!text) continue;
    const scenes = (Array.isArray(item.scenes) ? item.scenes : ['common'])
      .map((s) => String(s ?? '').trim().toLowerCase())
      .filter((s) => SKILL_SCENES.includes(s));
    seen.add(id);
    out.push({
      id,
      title: String(item.title ?? id).trim().slice(0, 24),
      scenes: scenes.length ? [...new Set(scenes)] : ['common'],
      requires: (Array.isArray(item.requires) ? item.requires : [])
        .map((r) => String(r ?? '').trim()).filter(Boolean).slice(0, 12),
      // [localpatch:skill-triggers] 触发词：最近几条消息里出现就没收「该用的时候没有」。
      triggers: (Array.isArray(item.triggers) ? item.triggers : [])
        .map((t) => String(t ?? '').trim()).filter(Boolean).slice(0, 12),
      weight: Number.isFinite(Number(item.weight)) ? Number(item.weight) : 1,
      enabled: item.enabled !== false,
      // [localpatch:skill-usage] 使用记录必须活着穿过归一化，否则「用进退废」一重载就归零。
      useCount: Math.max(0, Math.floor(Number(item.useCount) || 0)),
      successCount: Math.max(0, Math.floor(Number(item.successCount) || 0)),
      failCount: Math.max(0, Math.floor(Number(item.failCount) || 0)),
      lastUsedAt: Number(item.lastUsedAt) > 0 ? Number(item.lastUsedAt) : 0,
      text: text.length > maxTextChars ? `${text.slice(0, maxTextChars - 1)}…` : text,
    });
  }
  return out;
}

/**
 * 按场景 + 能力选技能，输出可直接拼进提示词的块。
 * @param {object} opts
 * @param {string} opts.scene 当前场景（qq-group/qq-private/bili/pet；空=只给 common）
 * @param {string[]} [opts.capabilities] 宿主实际具备的能力 id（如 'qq.send'）
 * @param {Array} [opts.catalog] 已归一化的技能目录
 * @param {object} [opts.config] 技能配置
 * @param {number} [opts.maxChars] 覆盖预算
 * @param {string} [opts.context] 最近几条消息的原文（按 triggers 命中加权用）
 * @returns {{ text, chars, used: Array<{id,title,chars,hit}>, omitted: Array<{id,reason}>, enabled }}
 */
export function selectSkills({ scene = '', capabilities = [], catalog = [], config = {}, maxChars, now, context = '' } = {}) {
  const cfg = normalizeSkillConfig(config);
  if (!cfg.enabled) {
    return { text: '', chars: 0, used: [], omitted: [], enabled: false };
  }
  const sc = String(scene ?? '').trim().toLowerCase();
  const caps = new Set((Array.isArray(capabilities) ? capabilities : []).map((c) => String(c ?? '').trim()));
  const budget = clampInt(maxChars, cfg.maxChars, 0, 8000);
  const list = normalizeSkillCatalog(catalog);
  const ctx = String(context ?? '').toLowerCase();

  const visible = [];
  const omitted = [];
  for (const skill of list) {
    if (!skill.enabled) { omitted.push({ id: skill.id, reason: 'disabled' }); continue; }
    const sceneOk = skill.scenes.includes('common') || (sc && skill.scenes.includes(sc));
    if (!sceneOk) { omitted.push({ id: skill.id, reason: 'scene' }); continue; }
    if (cfg.requireCapabilities && skill.requires.length) {
      const missing = skill.requires.filter((r) => !caps.has(r));
      if (missing.length) { omitted.push({ id: skill.id, reason: `missing:${missing[0]}` }); continue; }
    }
    // 场景精确匹配优先于 common：同一件事，专用经验比通用经验更值得先给。
    const sceneRank = skill.scenes.includes(sc) ? 1 : 0;
    // [localpatch:skill-triggers] 话题命中：最近消息里有卡片的触发词，就把这张卡抬上来。
    const hits = (ctx && skill.triggers.length)
      ? skill.triggers.filter((t) => ctx.includes(t.toLowerCase())).length
      : 0;
    // [localpatch:skill-usage] 排序用「有效权重」：声明的 weight × 使用加成（用进退废）× 话题命中加成。
    const effWeight = Math.round(effectiveSkillWeight(skill, { now: now ?? Date.now(), config }) * (hits ? 1 + cfg.triggerBonus : 1) * 1000) / 1000;
    visible.push({ skill, sceneRank, effWeight, hits });
  }
  visible.sort((a, b) => {
    const w = (b.effWeight || 0) - (a.effWeight || 0);
    if (Math.abs(w) > 1e-9) return w;
    if (a.sceneRank !== b.sceneRank) return b.sceneRank - a.sceneRank;
    return a.skill.id < b.skill.id ? -1 : 1; // 稳定顺序，便于测试
  });

  const used = [];
  const blocks = [];
  // [localpatch:skill-header-budget] 标题也吃预算：原来 remain 只从正文算起，
  //   【动手用的经验】这 8 个字白拿——真机干跑跑出 3008 字（预算 3000），多出来的正好是标题。
  //   标题按「header + \n」占位先扣，chars 才真的 ≤ maxChars。
  let remain = budget - (cfg.header ? cfg.header.length + 1 : 0);
  for (const { skill, hits } of visible) {
    if (used.length >= cfg.maxSkills) { omitted.push({ id: skill.id, reason: 'maxSkills' }); continue; }
    const head = `· ${skill.title}\n`;
    const body = skill.text;
    const need = head.length + body.length + 1;
    if (need > remain) {
      // 预算不够整条就不塞半条：半条规则比没有更糟（干跑时 407 字的「轻量记忆」被切成 85 字，只剩一句半）。
      // 按权重继续往下试，后面更短的卡还有机会整条进来。
      omitted.push({ id: skill.id, reason: 'maxChars' });
      continue;
    }
    blocks.push(`${head}${body}`);
    used.push({ id: skill.id, title: skill.title, chars: need, hit: hits });
    remain -= need;
  }
  if (!blocks.length) return { text: '', chars: 0, used: [], omitted, enabled: true };
  const header = cfg.header ? `${cfg.header}\n` : '';
  const text = `${header}${blocks.join('\n')}`;
  return { text, chars: text.length, used, omitted, enabled: true };
}

// ══════════════════════════════════════════════════════════════════════════
// [localpatch:skill-usage] 「用进退废」（2026-12-08 从旧人格卡「叶」接入）：
// 旧卡说「叶：用得多的、顺手的排前面；长期不用、或回想判定不对的往后退」——
// 当年只是意向，没有引擎。这里把引擎补上：技能的使用次数抬高权重，
// 长期不用自然降权，被判定不好用就退役（enabled=false）。这就是「叶」的进退。
// ══════════════════════════════════════════════════════════════════════════

export const DEFAULT_SKILL_USAGE = Object.freeze({
  halfLifeDays: 30,      // 多久不用，权重回落到一半（用进退废的时间尺度）
  useGain: 0.15,         // 每次成功使用的权重增量（对数式，见下）
  maxFactor: 2.0,        // 权重上限倍数（用得多最多翻倍，不无限膨胀）
  failToRetire: 2,       // 连续「不顺手」几次就退役
});

/** 使用次数 → 加成系数（0..maxFactor）。对数增长：第 1 次涨得明显，后面越来越钝。 */
export function skillUsageFactor(skill, { now = Date.now(), config = {} } = {}) {
  const cfg = { ...DEFAULT_SKILL_USAGE, ...(config && typeof config === 'object' ? config : {}) };
  const useCount = Math.max(0, Number(skill?.useCount) || 0);
  if (useCount <= 0) return 1;
  let factor = 1 + (Number(cfg.useGain) || 0) * Math.log2(1 + useCount);
  // 时间衰减：多久没再被用，加成回落到 1（不习惯的东西自然退场）。
  const lastAt = Number(skill?.lastUsedAt) || 0;
  if (lastAt > 0) {
    const days = Math.max(0, (now - lastAt) / 86_400_000);
    const halfLife = Math.max(1, Number(cfg.halfLifeDays) || 30);
    factor = 1 + (factor - 1) * Math.pow(0.5, days / halfLife);
  }
  return Math.round(Math.min(Number(cfg.maxFactor) || 2, Math.max(1, factor)) * 1000) / 1000;
}

/** 有效权重 = 声明的 weight × 使用加成。selectSkills 排序用它。 */
export function effectiveSkillWeight(skill, { now = Date.now(), config = {} } = {}) {
  const base = Number.isFinite(Number(skill?.weight)) ? Number(skill.weight) : 1;
  return Math.round(base * skillUsageFactor(skill, { now, config }) * 1000) / 1000;
}

/**
 * 记一次技能使用结果（纯函数，返回新对象，调用方负责落盘）。
 * outcome:
 *   'used'    用了（中性，只计使用次数）；
 *   'helped'  用了且有效（成功计数 +1）；
 *   'failed'  用了但没用/误导（失败计数 +1，连续失败到阈值就退役）；
 *   'revive'  手工恢复（清失败计数、重新启用）。
 * @returns 新的技能条目（含 useCount/lastUsedAt/successCount/failCount/enabled）
 */
export function applySkillOutcome(skill, { outcome = 'used', now = Date.now(), config = {} } = {}) {
  const cfg = { ...DEFAULT_SKILL_USAGE, ...(config && typeof config === 'object' ? config : {}) };
  const base = skill && typeof skill === 'object' ? { ...skill } : {};
  const kind = String(outcome ?? 'used');
  base.useCount = Math.max(0, Number(base.useCount) || 0);
  base.successCount = Math.max(0, Number(base.successCount) || 0);
  base.failCount = Math.max(0, Number(base.failCount) || 0);
  if (kind === 'revive') {
    base.failCount = 0;
    base.enabled = true;
    base.revivedAt = now;
    return base;
  }
  base.useCount += 1;
  base.lastUsedAt = now;
  if (kind === 'helped') base.successCount += 1;
  if (kind === 'failed') {
    base.failCount += 1;
    base.lastFailedAt = now;
    // 用进退废的「退」：不顺手到阈值就退役，但保留记录（可 revive）。
    if (base.failCount >= Math.max(1, Number(cfg.failToRetire) || 2)) {
      base.enabled = false;
      base.retiredAt = now;
    }
  }
  return base;
}
