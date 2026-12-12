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
  // [localpatch:cognition-attribution] 「想起是谁提过的」要能看出来（用户 2026-12-12）。
  //   core 侧 recalledRefs = [{ text, who }]；这里只决定肉眼看得到的形状。
  //   旧 stub（只有 recalled 字符串）照旧走，不加任何前缀——测试与 DSH 侧都还这么造数据。
  const refine = Array.isArray(out.recalledRefs)
    ? out.recalledRefs
      .map((r) => ({ text: String(r?.text ?? ''), who: String(r?.who ?? '').trim() }))
      .filter((r) => r.text)
    : null;
  const recalled = refine
    ? refine.map((r) => {
      // 名字占几个字，就少留几个字给正文：40 字篇幅不变，别把原话挤掉
      const body = clip(r.text, r.who ? 40 - r.who.length - 1 : 40);
      const dup = r.who && String(r.text).startsWith(r.who);
      return r.who && !dup ? `${r.who}：${body}` : body;
    }).filter(Boolean).slice(0, 2)
    : (Array.isArray(out.recalled) ? out.recalled.map((s) => clip(s, 40)).filter(Boolean).slice(0, 2) : []);
  if (recalled.length) parts.push(`想起：${recalled.join('；')}`);
  const mood = out.mood && typeof out.mood === 'object' ? out.mood : null;
  if (mood && mood.dominant) parts.push(`对这个人主要是${clip(mood.dominant, 12)}`);
  // [localpatch:cognition-conclusion] core 的 cognize 现在对**所有** purpose 都输出
  // out.conclusion = { direction, reason }（见 core/mind-model.js conclusionFor）。
  // 这里直接消费它，不再由桥接自己 switch purpose 去猜「lean 趋近/回避」在 answer 场景该念成
  // 什么。lean 只在「和结论不是同一件事」时补一句（如 decide 的 趋近/回避 vs 结论），
  // 同一句话就不重复（证据不足时 direction 与 lean 相同）。
  const conclusion = out.conclusion && typeof out.conclusion === 'object' ? out.conclusion : null;
  const conclusionDir = conclusion ? clip(conclusion.direction, 16) : '';
  // [localpatch:stance-fusion-pc] 融合行优先（2026-12-08 她反馈「三行打脸」）：
  // corePromptBlock 的【心里的倾向】此刻已用 composeInnerStance 把 decision + 好感/结论的
  // 矛盾合成一句；这里再单独念「结论：负面」就是 PC 侧残留的第二行。
  // 调用方把融合结果（opt.stance）传进来且不是「观望」时：结论行退役，
  // lean 只在和 stance 不是同一方向时补一句；没传 stance（core 块没注入）时保持旧行为，
  // 因为那时认知块是结论的唯一出处。
  const fused = opt.stance && typeof opt.stance === 'object' ? String(opt.stance.stance ?? '') : '';
  if (fused && fused !== '观望') {
    if (out.lean && String(out.lean) !== fused) parts.push(`倾向：${clip(out.lean, 24)}`);
  } else if (conclusionDir) {
    const reason = clip(conclusion.reason, 24);
    parts.push(reason ? `结论：${conclusionDir}（${reason}）` : `结论：${conclusionDir}`);
    if (out.lean && String(out.lean) !== String(conclusion.direction)) {
      parts.push(`倾向：${clip(out.lean, 24)}`);
    }
  } else if (out.lean) {
    parts.push(`倾向：${clip(out.lean, 24)}`);
  }
  // [localpatch:memory-stage-keep] 3b：分层状态进认知块。
  // 「一直记得」= 长期层盘点（她主动回想时先看到最重要的事实）；
  // 「正在变模糊」= 本轮维护里掉层的记录（插件 append 到 **stage-demotions.jsonl**，
  // 桥接读的是那个 .jsonl；同名 .json 是另一码事——只存各档人数的快照，别混）。
  // 2026-12-09 修正：原注释写成 .json，读者会去找错文件（那份 json 长期没人写，数字停在旧值）。
  // 两段都只在有内容时才出现——分层关着 / 卡里没有长期记忆时，这一块完全不存在（旧行为）。
  const stage = opt.stage && typeof opt.stage === 'object' ? opt.stage : null;
  if (stage) {
    // [localpatch:stage-attribution] 条目现在是 {gist, who}；兼容老的纯字符串（历史 stub / 旧账本）。
    //   名字占几个字就少留几个字给正文，26 字篇幅不变；who 为空或正文已以它开头 → 不重复。
    const line = (s) => {
      const gist = String(s?.gist ?? s ?? '').trim();
      const who = String(s?.who ?? '').trim();
      if (!gist) return '';
      const body = clip(gist, who ? 26 - who.length - 1 : 26);
      // 去重只认「名字真的在正文开头」。单字归属（「我」）太容易误伤以它开头的正文
      // （「我自己的想法」）→ 一律保留前缀，宁可重复一个字也不把归属吞掉。
      const dup = who.length > 1 && gist.startsWith(who);
      return who && !dup ? `${who}：${body}` : body;
    };
    const long = (Array.isArray(stage.long) ? stage.long : []).map(line).filter(Boolean).slice(0, 3);
    if (long.length) parts.push(`一直记得：${long.join('；')}`);
    const fading = (Array.isArray(stage.fading) ? stage.fading : []).map(line).filter(Boolean).slice(0, 3);
    if (fading.length) parts.push(`正在变模糊：${fading.join('；')}`);
  }
  // [localpatch:cognition-relation-slot] 关系栏：由好感度决定的一行事实，写法在 core（relationSlotOf）。
  // 这里**只负责挂上去**，不再自己判断档位——口径只有一份，重复判断就是漂移的开始。
  // line 已经自带「名字：档位 · 份数 · 提示语」，所以段前缀用「关系」而不是再拼一次名字。
  const relation = opt.relation && typeof opt.relation === 'object' ? opt.relation : null;
  if (relation) {
    const line = clip(relation.line, 60);
    if (line) parts.push(`关系：${line}`);
  }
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
 * @param {Function} [deps.personRelations] () => relations.json 的解析结果（可为 null）。没注入 → 关系栏不出现
 * @param {Function} [deps.relationSlotOf] 关系栏拼装（core/support/venue-gate.js 的同一份，不另造口径）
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
    stageInventory, readStageDemotions,
    // [localpatch:stance-fusion-pc] 融合仲裁（core/core-terminal.js）。缺省时退化为旧行为。
    composeInnerStance,
    // [localpatch:cognition-relation-slot] 关系栏：读档案 + 唯一口径的拼装函数。
    personRelations, relationSlotOf,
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

  // 第 4 参 coreStanceShown：调用方告诉本模块「【心里的倾向】融合行这轮会不会进 prompt」。
  // 只有它会进时，认知块才把结论让给融合行；core 关着时结论仍由认知块独挑。
  function cognitionPromptLine(key, msgText, sender = null, coreStanceShown = false) {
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
      const out = cognize(text, purpose, records, V_cur, target, {        stance: stancePack?.stance,
        personaText: stanceText,
        kg,
        channel: String(key ?? '').startsWith('group:') ? 'qq-group' : 'qq-private',
        isOwner,
        lambda: Number.isFinite(Number(cfg.lambda)) ? Number(cfg.lambda) : undefined,
      });
      // [localpatch:memory-stage-keep] 3b：分层状态（只读）。stage.aware === false 时整块跳过。
      // 开关优先读 memoryCard.stage.aware（分层配置本来就在那儿），也认 cognition.stage.aware。
      const stageCfg = settings.memoryCard?.stage ?? cfg.stage ?? {};
      let stageInfo = null;
      if (stageCfg.aware !== false) {
        try {
          const longItems = typeof stageInventory === 'function'
            ? stageInventory(card, { stage: 'long', maxItems: 3, maxChars: 26 })
            : [];
          const demotions = typeof readStageDemotions === 'function' ? readStageDemotions() : null;
          const notices = Array.isArray(demotions?.notices) ? demotions.notices : [];
          // [localpatch:stage-pending-wire] 2026-12-08 起降档先挂起提议：只有 proposed 还「在她手里」，
          // 才该写「正在变模糊」让她有机会表态；confirmed（已落档/已忘）再写就成了幽灵提示。
          // 老账本没有 kind（v1 之前）→ 按 confirmed 读，宁可少提也不重复提已经落档的。
          const proposed = notices.filter((n) => n?.kind === 'proposed');
          // [localpatch:stage-attribution] 带上 who（2026-12-12）。gist 仍是纯正文，
          //   who 另给——渲染处才拼「谁：…」，避免名字被 clip 从头部切掉。
          //   老账本的 notice 没有 who（落盘时还没这个字段）→ 空串，渲染时不指名。
          const pack = (list) => (Array.isArray(list) ? list : [])
            .map((x) => ({ gist: String(x?.gist ?? '').trim(), who: String(x?.who ?? '').trim() }))
            .filter((x) => x.gist);
          const fading = pack(proposed).slice(0, 3);
          const long = pack(longItems).slice(0, 3);
          if (long.length || fading.length) stageInfo = { long, fading };
        } catch { stageInfo = null; }
      }
      // [localpatch:cognition-relation-slot] 关系栏：**由好感度决定**，写进认知块。
      //
      // 为什么放认知块而不是人物卡：人物卡是「开口前算眼前这个人」，服务语气；
      // 认知块是「这次想起是为了什么」的自述。关系是**对某个人**的判断，属于后者的语义场。
      // 放人物卡旁边会变成第二份口径——而口径只有一份：core 出口 relationSlotOf。
      //
      // 没档案 → known:false，台词是「没有打过交道的记录」，不写成「陌生 · 0 份」
      // （那是把「没依据」误读成「确认生人」，70 个群友差点因此被压到底）。
      // 开关跟着认知块本身走（shadow 不注入），不额外造一个 config 项。
      let relationSlot = null;
      if (target && typeof personRelations === 'function' && typeof relationSlotOf === 'function') {
        try {
          const rel = personRelations();
          const pool = rel && typeof rel === 'object' ? rel.people : null;
          const uinKey = String(target).startsWith('qq:') ? String(target).slice(3) : '';
          const entry = uinKey && pool && typeof pool === 'object' ? pool[uinKey] ?? null : null;
          relationSlot = relationSlotOf(entry, { isOwner }) || null;
        } catch { relationSlot = null; }
      }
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
        // [localpatch:cognition-conclusion] 影子观测也要能看到按目的翻译后的结论，
        // 否则校准「结论方向对不对」时只能回到 purpose+lean 两头猜。
        conclusion: out?.conclusion ? {
          direction: out.conclusion.direction ?? '',
          reason: out.conclusion.reason ?? '',
        } : null,
        knowledge: out?.knowledge ? {
          isA: (out.knowledge['是一种'] || []).slice(0, 4),
          can: (out.knowledge['可以'] || []).slice(0, 4),
        } : null,
        // 分层观测：注入/未注入都要能事后校准「她看到的长期记忆对不对」。
        stage: stageInfo,
        // [localpatch:cognition-relation-slot] 关系栏也进观测：注入/未注入都留痕，
        // 事后才能校准「她以为的这份交情对不对」。null = 这轮没算出来（没档案或没接上）。
        relation: relationSlot,
      };
      if (shadow) {
        appendCognitionShadow(rec);
        return '';
      }
      // [localpatch:stance-fusion-pc] 融合行在场时，把融合结果交给 cognitionPromptBlock，
      // 由它决定「结论」是否退役（见文件顶部说明）。
      let fusedStance = null;
      if (coreStanceShown && typeof composeInnerStance === 'function') {
        try { fusedStance = composeInnerStance(out) || null; } catch { fusedStance = null; }
      }
      // [localpatch:relation-slot-render] 2026-12-10 去重①：关系栏在 12-09 只算进了影子记录
      //（relationSlot 算出来、写进 rec.relation，却**没传给 cognitionPromptBlock**），
      // 所以注入里从来没有「关系：」这一行——人物卡成了档位的唯一出处。
      // 现在把口径传进去：认知块说判断（档位+份数+提示语），人物卡只留身份，
      // 同一个人不再在相邻两块里被点名两遍（audit: 2026-12-09-framework-dedup-audit.md ①）。
      return cognitionPromptBlock({ ...out, purpose }, {
        maxChars: cfg.maxChars,
        stage: stageInfo,
        stance: fusedStance,
        // 关系栏走第二参（cognitionPromptBlock 读的是 opt.relation；塞进第一参是无效的——
        // 端到端测试就是靠这条抓出「塞错位置」的）。
        relation: relationSlot,
      });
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
