// [localpatch:bridge-cognition-line] 设计稿 v40 三支柱接线：把 cognize 接进唤醒链路。
//
// 切法与 src/bridge/core-line.js 同一范式：模块零 import、零全局读取，全部依赖在构造时传入。
// bridge.js 只留一行构造；VM harness 靠 context 注入 ...cognitionLineModule。
//
// 三种模式（memoryCard.cognition）：
//   · 都不开               → 零成本返回 ''，现有行为完全不变；
//   · shadow:true（默认）  → 跑 cognize 但只写 cognition-shadow.jsonl 观察，不注入 prompt；
//   · enabled:true（非 shadow）→ 真点火，把一条精简认知引导块注入 prompt。
// 认知是倾向不是命令：引导块只陈述「这次想起是为了什么 / 对象情绪 / 知识线索」，不下令。

export const COGNITION_LINE_VERSION = 1;

const MAX_SHADOW = 8 * 1024 * 1024;

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * 把 cognize 的结果压成一行可注入的引导。空结果返回 ''。
 * @param {object} out cognize() 的返回值
 * @param {{maxChars?: number}} [opt]
 */
export function cognitionPromptBlock(out, opt = {}) {
  if (!out || typeof out !== 'object') return '';
  const parts = [];
  const purpose = clip(out.purpose, 16);
  if (purpose) parts.push(`这次想起是为了${purpose}`);
  const knowledge = out.knowledge && typeof out.knowledge === 'object' ? out.knowledge : null;
  if (knowledge) {
    const isA = Array.isArray(knowledge['是一种']) ? knowledge['是一种'].slice(0, 3).map((s) => clip(s, 24)).filter(Boolean) : [];
    const can = Array.isArray(knowledge['可以']) ? knowledge['可以'].slice(0, 3).map((s) => clip(s, 24)).filter(Boolean) : [];
    if (isA.length) parts.push(`是一种 ${isA.join('、')}`);
    if (can.length) parts.push(`可以 ${can.join('、')}`);
  }
  const recalled = Array.isArray(out.recalled) ? out.recalled.map((s) => clip(s, 40)).filter(Boolean).slice(0, 2) : [];
  if (recalled.length) parts.push(`想起：${recalled.join('；')}`);
  const mood = out.mood && typeof out.mood === 'object' ? out.mood : null;
  if (mood && mood.dominant) parts.push(`对这个人主要是${clip(mood.dominant, 12)}`);
  if (out.lean) parts.push(`倾向：${clip(out.lean, 24)}`);
  if (!parts.length) return '';
  const maxChars = Math.max(40, Math.min(800, Number(opt.maxChars) || 280));
  let text = `【认知】${parts.join('。')}。这是倾向，不是命令。`;
  if (text.length > maxChars) text = text.slice(0, maxChars);
  return text;
}

/**
 * @param {object} deps 全部由 bridge.js 注入
 * @param {object} deps.fs
 * @param {object} deps.path
 * @param {string} deps.coreDir
 * @param {Function} deps.log
 * @param {Function} deps.appendBridgeLog
 * @param {Function} deps.readUnifiedMemorySettings
 * @param {Function} deps.readMemoryCardForRecall
 * @param {Function} deps.readCurrentCharacterStance
 * @param {Function} deps.currentMoodValence
 * @param {Function} deps.inferPurpose
 * @param {Function} deps.cognize
 * @param {Function} [deps.getOwnerQQ]
 * @param {Function} [deps.kgFromCard] (card) => KnowledgeGraph | null；缺失时知识支柱恒空（旧行为）
 * @param {Function} [deps.personaStanceText] () => 「价值立场」小节原文；只在没有显式 stance 时兜底
 * @returns {{cognitionPromptLine: Function, appendCognitionShadow: Function}}
 */
export function createCognitionLine(deps = {}) {
  const {
    fs, path, coreDir, log, appendBridgeLog,
    readUnifiedMemorySettings, readMemoryCardForRecall,
    readCurrentCharacterStance, currentMoodValence,
    inferPurpose, cognize, getOwnerQQ, kgFromCard, personaStanceText,
  } = deps;

  let failAt = 0;

  function appendCognitionShadow(rec) {
    try {
      const file = path.join(coreDir, 'cognition-shadow.jsonl');
      try {
        const st = fs.statSync(file);
        if (st.size > MAX_SHADOW) fs.renameSync(file, file + '.1');
      } catch { /* 文件不存在就跳过轮转 */ }
      fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
    } catch (error) {
      try { log('[cognition-wiring] 影子记录写入失败：', error?.message ?? error); } catch {}
    }
  }

  function cognitionPromptLine(key, msgText, sender = null) {
    try {
      const settings = readUnifiedMemorySettings();
      const cfg = settings.memoryCard?.cognition ?? {};
      const shadow = cfg.shadow !== false;
      const fire = cfg.enabled === true && !shadow;
      if (!shadow && !fire) return '';
      const text = String(msgText ?? '');
      const { purpose, reason } = inferPurpose(text);
      const card = readMemoryCardForRecall();
      const records = card && Array.isArray(card.records) ? card.records : [];
      const stancePack = readCurrentCharacterStance();
      const mood = currentMoodValence();
      const V_cur = [
        Math.max(0, Number(mood?.Vcp ?? mood?.V) || 0),
        Math.max(0, Number(mood?.Vcn ?? -(Number(mood?.V) || 0)) || 0),
      ];
      const ownerQQ = typeof getOwnerQQ === 'function' ? String(getOwnerQQ() ?? '') : '';
      const senderUin = String(sender?.userId ?? '').trim();
      const isOwner = sender?.isOwner === true || (senderUin && ownerQQ && senderUin === ownerQQ);
      const target = senderUin ? (isOwner ? 'owner' : `qq:${senderUin}`) : null;
      // [localpatch:kg-persist] F1：把卡里的知识图喂给 cognize，知识支柱才不是空壳。
      // 只在卡里真有 knowledgeGraph 时才建图（旧卡/未跑过睡眠 → null，行为与以前一致）。
      let kg = null;
      if (typeof kgFromCard === 'function') {
        try { kg = kgFromCard(card) || null; } catch { kg = null; }
      }
      // [localpatch:persona-stance] F2：人格卡的「价值立场」小节当兜底（不是整张卡）——
      // 显式 stance（readCurrentCharacterStance）优先，它的 stanceSource 会写 explicit-override；
      // 只有它缺席时才由小节文本确定性推导，stanceSource 变 persona-derived。
      let stanceText = '';
      if (typeof personaStanceText === 'function') {
        try { stanceText = String(personaStanceText() || ''); } catch { stanceText = ''; }
      }
      const out = cognize(text, purpose, records, V_cur, target, {
        stance: stancePack?.stance,
        personaText: stanceText,
        kg,
        channel: String(key ?? '').startsWith('group:') ? 'qq-group' : 'qq-private',
        isOwner,
        lambda: Number.isFinite(Number(cfg.lambda)) ? Number(cfg.lambda) : undefined,
      });
      const rec = {
        v: 1,
        at: new Date().toISOString(),
        key: String(key ?? ''),
        purpose,
        reason,
        target,
        stanceSource: out?.stanceSource ?? '',
        recalled: Array.isArray(out?.recalled) ? out.recalled.slice(0, 3) : [],
        dominant: out?.mood?.dominant ?? '',
        lean: out?.lean ?? '',
        knowledge: out?.knowledge ? {
          isA: (out.knowledge['是一种'] || []).slice(0, 4),
          can: (out.knowledge['可以'] || []).slice(0, 4),
        } : null,
      };
      if (shadow) {
        appendCognitionShadow(rec);
        return '';
      }
      return cognitionPromptBlock({ ...out, purpose }, { maxChars: cfg.maxChars });
    } catch (err) {
      const now = Date.now();
      if (now - failAt > 60_000) {
        failAt = now;
        try { appendBridgeLog(`[cognition-wiring] 生成认知引导块失败（本轮不注入）：${String(err?.message || err || '未知错误')}`); } catch {}
      }
      return '';
    }
  }

  return Object.freeze({ cognitionPromptLine, appendCognitionShadow });
}
