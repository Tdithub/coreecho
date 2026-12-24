// [localpatch:core-terminal]
// CORE 终端：把 CoreEcho 的核心能力（语气判定 / 记忆召回 / 图式 / 情绪预测+决策）
//   合成一个只读入口 queryCore。任何表面（QQ / B站 / 桌宠）或未来插件 import 就能用。
//
// 定位（用户「CORE 不止一个地方」「别的插件只读不改」「数据是引导不是锁」）：
//   · 消息进来 → 走 venue-gate（场地+好感两道）过滤 → 组合各纯函数 → 返回只读结果；
//   · decision 是「倾向」不是命令，evidence / memories 每条带来源与置信度可审计；
//   · 不写 record、不衰减、不进 inbox，纯读。
//
// 组合关系（全部是已有纯函数，终端只做编排，不重复实现）：
//   · 语气判定  → affect.judgeTurnTone
//   · 场地过滤  → venue-gate.venueFilter
//   · 图式      → schema.buildSchemas（基于过滤后的记录重建，派生聚合）
//   · 记忆召回 + 情绪预测 + 决策 → predict-affect.predictAndDecide
//     （evidence 即召回的记忆，按 W×confidence 加权，本身就是「引导不是锁」的落地）
//
// 纯函数、零 IO、默认关（enabled:false，由调用方传 config）。
//
// shadow 模式（[localpatch:core-shadow]，2026-11-21 用户拍板 Q1「先 shadow 跑一段」）：
//   · 算，但不算数 —— 完整跑一遍（和开着时同一条代码路径，不许有「shadow 简化版」，
//     否则观测到的不是将来要开的那套），结果打上 meta.shadow = true 返回给调用方去记账；
//   · 但它**不影响任何行为**：调用方不许把它当决策用，终端自己也不写盘不记 inbox；
//   · 配置优先级：shadow:true 会**压过** enabled:false（先算起来观察），
//     enabled:true 时 shadow 无意义（已真开，meta.shadow 恒 false）。
//   · 这样「点火」和「观察」是同一个开关的两个档：shadow → enabled，
//     观测数据直接就是将来的基线，不用两套代码。

import { judgeTurnTone } from './affect.js?rev=20261224-v51-correction-note-retry';
import { predictAndDecide, normalizePredictConfig, DEFAULT_PREDICT_CONFIG } from './predict-affect.js?rev=20261224-v51-correction-note-retry';
import { buildSchemas, filterSchemasByVisible, normalizeSchemaList, normalizeSchemaConfig, DEFAULT_SCHEMA_CONFIG } from './schema.js?rev=20261224-v51-correction-note-retry';
import { venueFilter, normalizeVenueGateConfig, DEFAULT_VENUE_GATE_CONFIG } from './support/venue-gate.js?rev=20261224-v51-correction-note-retry';
import { likingAll, likingIndex, normalizeLikingConfig, DEFAULT_LIKING_CONFIG } from './liking.js?rev=20261224-v51-correction-note-retry';
import { currentMemoryRecords } from './correction-state.js?rev=20261224-v51-correction-note-retry';
import {
  reactivateValence, RHO_V, G_REXP,
} from './mood-valence.js?rev=20261224-v51-correction-note-retry';

// v6：[localpatch:core-evidence-gate] 只读结果多 evidenceCount / affectMass（决策的证据口径），
//     注入块不再把零证据渲染成「趋近」。
export const CORE_TERMINAL_VERSION = 6; // v5：回想闭环第④步情绪再激活（reactivation）进只读结果

export const DEFAULT_CORE_TERMINAL_CONFIG = Object.freeze({
  enabled: false,
  shadow: false,          // shadow 模式：算但不影响行为（Q1 拍板的观察档）
  venueGate: DEFAULT_VENUE_GATE_CONFIG, // { enabled:false, relation:{enabled:false, minTierForPrivate:3} }
  affect: true,           // 语气判定是纯规则零成本，终端开启时默认带上
  predict: DEFAULT_PREDICT_CONFIG,   // { enabled:false, topK:3, minSimilarity:0.15 }
  schema: DEFAULT_SCHEMA_CONFIG,     // { enabled:false, schemaSim:0.8, ... }
  liking: DEFAULT_LIKING_CONFIG,     // { enabled:false, negBias:1.0, kappaLike:0.3 }
  // [localpatch:emotion-reactivation] 设计稿 v24 回想闭环第④步：
  //   给了 context.mood（当前心境 V_cur）时，把「预测唤起的情绪」按 ρ/γ 拽进当下心境。
  //   · enabled：算不算（默认算——只报数，不改检索/决策）；
  //   · line：要不要把「心气被拽了一把」写进引导块（默认写，但只有真的动了 ≥0.03 才写）。
  reactivate: Object.freeze({ enabled: true, line: true, rho: RHO_V, gamma: G_REXP }),
});

/** 收敛终端配置：各子块走各自的 normalize，默认关。 */
export function normalizeCoreTerminalConfig(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const rx = raw.reactivate && typeof raw.reactivate === 'object' && !Array.isArray(raw.reactivate)
    ? raw.reactivate : {};
  const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
  return {
    enabled: raw.enabled === true,
    shadow: raw.shadow === true,
    venueGate: normalizeVenueGateConfig(raw.venueGate),
    affect: raw.affect !== false,
    predict: normalizePredictConfig(raw.predict),
    schema: normalizeSchemaConfig(raw.schema),
    liking: normalizeLikingConfig(raw.liking),
    reactivate: {
      enabled: rx.enabled !== false,
      line: rx.line !== false,
      rho: num(rx.rho, RHO_V),
      gamma: num(rx.gamma, G_REXP),
    },
  };
}

/**
 * 终端主入口：一条消息 + 上下文 → 只读结果。
 *
 * @param {object} args
 * @param {string} args.message   眼前这句话
 * @param {object} args.context   { venue?: 'public'|'semi-public'|'private', relation?: 0-4|档位名, who?: string, persona? }
 *   who = 眼前这人的好感对象键（'owner' / 'qq:<QQ>'，与 liking.targetOf 同口径）；
 *   只用于把「对这个人的账」挑出来，不参与任何打分。
 * @param {object} args.card      记忆卡 { records: [], schemas: [] }（调用方负责读，终端不碰 IO）
 * @param {object} args.config    终端配置（normalizeCoreTerminalConfig 会收敛）
 * @returns {{version,message,affect,memories,schemas,prediction,decision,liking,meta}}
 */
export function queryCore({ message = '', context = {}, card = null, config = {} } = {}) {
  const cfg = normalizeCoreTerminalConfig(config);
  const msg = String(message ?? '').trim();
  const records = currentMemoryRecords(card?.records);
  const venue = String(context?.venue ?? '').trim() || 'private';
  const who = String(context?.who ?? '').trim();

  const out = {
    version: CORE_TERMINAL_VERSION,
    message: msg,
    affect: null,
    memories: [],
    schemas: [],
    prediction: null,
    decision: null,
    liking: [],
    reactivation: null,
    // [localpatch:core-evidence-gate] 决策的「证据口径」：召回了几条、其中带情绪分量的权重占比。
    //   渲染层靠它区分「没召回」和「召回到了但没情绪」，不再凭 Vp=Vn=0 猜。
    evidenceCount: null,
    affectMass: null,
    meta: { venue, who, recordCount: records.length, visibleCount: records.length, enabled: cfg.enabled },
  };
  // shadow 档：enabled 关着也算（观察数据）；真开（enabled:true）时 shadow 恒 false。
  const running = cfg.enabled === true || cfg.shadow === true;
  if (!running) {
    out.meta.disabled = true;
    return out;
  }
  out.meta.shadow = cfg.enabled !== true && cfg.shadow === true;
  if (cfg.shadow === true) out.meta.enabled = true; // shadow 下决策管线确实在跑，如实报告

  // 1. 语气判定（纯规则、零成本）
  if (cfg.affect) out.affect = judgeTurnTone(msg);

  // 2. 场地过滤（隐私闸门）
  let visible = records;
  if (cfg.venueGate.enabled === true) {
    visible = venueFilter(records, venue, context?.relation, cfg.venueGate);
  }
  out.meta.visibleCount = visible.length;

  // 3. 图式（派生聚合，只读）——[localpatch:schema-perf]
  //    之前每轮 buildSchemas(visible) 在 817 条记录上重聚类，单次 ~1.3s（实测独占终端 ~99% 耗时）。
  //    图式是「跨场地的稳定认知」，属于维护期派生数据（refreshSchemas 每天/每 10 分钟聚好写进
  //    card.schemas），不是热路径该现场重算的东西——queryCore 只读持久化结果，再按当前场地筛一道。
  //    逃生口 source:'live'：显式要求现场 buildSchemas（诊断/对比维护期口径时用，默认绝不用）。
  const schemaCfg = cfg.schema;
  if (schemaCfg.enabled === true) {
    if (schemaCfg.source === 'live') {
      out.schemas = buildSchemas(visible, schemaCfg);
    } else {
      out.schemas = filterSchemasByVisible(normalizeSchemaList(card?.schemas), new Set(visible.map((r) => String(r.id))));
    }
  }

  // 4. 好感维度（面向对象的效价聚合）：对过滤后每个对象聚合 L⁺/L⁻/net。
  //    同时算出「每个对象的好感」索引，供第 5 步的光环偏置 + 决策偏置复用（只算一遍）。
  let likeIndex = null;
  if (cfg.liking.enabled === true) {
    likeIndex = likingIndex(visible, cfg.liking);
    out.liking = likingAll(visible, cfg.liking);
  }

  // 5. 记忆召回 + 情绪预测 + 决策（predict-affect 一体输出）
  //    [localpatch:liking-feedback] 通路②③：光环/尖角偏置效价解读、好感偏置趋近倾向。
  //    [localpatch:core-semantic-recall] semanticScores：调用方算好的「语义相关度表」（文本归一键 →
  //    bge-m3 向量分），透传下去让 cueRelevance 与字面 bigram 取 max。不给就纯字面，行为不变。
  if (cfg.predict.enabled === true) {
    const semanticScores = context?.semanticScores && typeof context.semanticScores.get === 'function'
      ? context.semanticScores
      : null;
    const p = predictAndDecide(msg, visible, { ...cfg.predict, semanticScores }, {
      likingIndex: likeIndex,
      halo: cfg.liking.halo,
      kappaLike: cfg.liking.kappaLike,
    });
    out.memories = p.evidence;
    out.prediction = { Vp: p.Vp, Vn: p.Vn, I: p.I, approach: p.approach, likingNet: p.likingNet };
    out.evidenceCount = Number.isFinite(Number(p.count)) ? Number(p.count) : 0;
    out.affectMass = Number.isFinite(Number(p.affectMass)) ? Number(p.affectMass) : 0;
    out.decision = p.action;
    // [localpatch:emotion-reactivation] 设计稿 v24 回想闭环第④步：预测唤起的情绪（p.Vp/p.Vn）
    // 按 ρ 保留 + γ 注入，把「当下心境」拽一把。宿主给了 context.mood 才算——没给就不编。
    // 只读结果，不落盘：V_cur 的持久化归宿主（桥接/插件/桌面宿主自己决定要不要写回 mood.json）。
    if (cfg.reactivate.enabled && context?.mood && p.count > 0) {
      out.reactivation = {
        ...reactivateValence(
          context.mood,
          { Vp: p.Vp, Vn: p.Vn, count: p.count },
          { rho: cfg.reactivate.rho, gamma: cfg.reactivate.gamma },
        ),
        // 引导块那行要不要写：终端只把开关带给渲染层，渲染层不认识 config。
        renderLine: cfg.reactivate.line !== false,
      };
    }
  }

  return out;
}

// ── 提示词渲染（接线用）─────────────────────────────────────────────────────
// 把 queryCore 的只读结果拼成一段「判断用」的引导块，形态跟 affectPromptLine 一致
// （\n\n 开头 + 结尾声明不用念出来）。纯函数、零 IO；queryCore 关着时整段不加。
// 关键原则（用户「数据是引导不是锁」「亲历情绪是核心」）：decision 是**倾向**不是命令，
// 每条都标「不是必须照做」，模型可以照着走，也可以按眼前实情自己决定。

export const CORE_PROMPT_BLOCK_VERSION = 1;

/**
 * [localpatch:stance-fusion] 三行打脸的仲裁（2026-12-08 她本人反馈）：
 * 「【心里的倾向】偏回避 +【心里的账】偏亲近 +【认知结论】正面」同贴一份提示，
 * 三个模块各打各的分没人合——她只能挑一个信，另两行白占地方。
 * 融合原则：decision（本就吃了 liking/mood/立场的综合判定）说了算；
 * 矛盾不掩盖而是讲明白（「心里亲近但想退一步」本身就是信息）；
 * 一致时一句话直说。最多带一个矛盾注解，不啰嗦。
 * @returns {{stance:'趋近'|'回避'|'观望', text:string, conflict:''|'liking'|'conclusion'}}
 */
export function composeInnerStance(out) {
  const decision = String(out?.decision ?? '').trim();
  const p = out?.prediction;
  const approach = Number.isFinite(Number(p?.approach)) ? Number(p.approach) : 0.5;
  const intensity = Number.isFinite(Number(p?.I)) ? Number(p.I) : 0;
  // 对眼前这个人的好感底色：corePromptBlock 同款取法（meta.who 精确匹配优先）
  const likeCandidates = Array.isArray(out?.liking)
    ? out.liking.filter((l) => l && Number.isFinite(Number(l.net)) && Math.abs(Number(l.net)) >= 0.2)
    : [];
  const whoKey = String(out?.meta?.who ?? '').trim();
  const like = whoKey ? likeCandidates.find((l) => String(l.target ?? '').trim() === whoKey) : likeCandidates[0];
  const likeNet = like ? Number(like.net) : null;
  const conclusionDir = String(out?.conclusion?.direction ?? '').trim();

  // 无证据：交给调用方的 evidence-gate 分支（这里只处理有立场的情形）
  if (!decision || decision === '观望') {
    return { stance: '观望', text: '', conflict: '' };
  }
  const close = decision === '趋近';
  // [localpatch:first-person-stance] 2026-12-09：改**第一人称内心**，不再是「系统告诉她」。
  //   旧写法「对着眼前这个人，你偏『回避』——想退一步」是外部判定，读起来像别人替她下结论。
  //   新写法是她在想：「对着眼前这个人，我想退一步」——同一个判定，归属换成她。
  //   数字（趋近度/情绪强度）不再进句子：那是仪表不是心里话；校准时从 out.prediction / trace 取。
  let text = close ? `对着眼前这个人，我有点想靠近` : `对着眼前这个人，我想退一步`;
  let conflict = '';
  // 矛盾注解（最多一条，优先关系底色）：回避但心里亲近 / 趋近但心里别扭
  if (likeNet !== null && (close ? likeNet < 0 : likeNet > 0)) {
    conflict = 'liking';
    text += close
      ? `——虽然心里还有点别扭，这会儿还是想靠近`
      : `——心里其实是亲近的，但这会儿想自己待会儿`;
  } else {
    // 认知结论与行为倾向矛盾：趋近但结论负面 / 回避但结论正面
    const conBad = ['负面', '回避', '悲观', '共情'].includes(conclusionDir);
    const conGood = ['正面', '趋近', '乐观', '安抚'].includes(conclusionDir);
    if ((close && conBad) || (!close && conGood)) {
      conflict = 'conclusion';
      text += close
        ? `——想到的事不太舒服，整体还是想靠近`
        : `——想到的事还好，但这会儿想先退一步`;
    }
  }
  // 强度用自然表述代替数字（情绪明显时才提一句）
  if (intensity >= 0.6) text += `（这事儿上我情绪挺明显的）`;
  else if (intensity > 0 && intensity <= 0.2) text += `（没什么劲儿，淡淡的）`;
  text += '。';
  return { stance: decision, text, conflict };
}

/**
 * @param {object} out       queryCore 的返回值
 * @param {{maxChars?:number}} options  默认 400 字，太长的旧事直接截
 * @returns {string} 空字符串 = 不注入
 */
export function corePromptBlock(out, options = {}) {
  const maxChars = Number.isFinite(Number(options?.maxChars))
    ? Math.max(80, Math.round(Number(options.maxChars)))
    : 400;
  if (!out || out.meta?.enabled !== true) return '';

  const parts = [];
  const decision = String(out.decision ?? '').trim();
  const p = out.prediction;
  if (decision && p) {
    // [localpatch:core-evidence-gate] 无证据时不写「趋近度/情绪强度」这两个数字行。
    //   为什么：零证据下 approach 恒 0.5、I 恒 0，写出来等于拿浮点数给「我不知道」盖章；
    //   869 条影子里 48.4% 是这种行，全被判成「趋近」——那是把沉默渲染成热情。
    //   两种无证据要分开措辞：根本没召回到旧事 vs 召回到了但都没情绪分量（后者别撒谎说「没想起」）。
    //   字段缺失（老宿主 / 测试里的裸 prediction）时按原样渲染，保持向后兼容。
    const evCount = typeof out.evidenceCount === 'number' && Number.isFinite(out.evidenceCount) ? out.evidenceCount : null;
    const affMass = typeof out.affectMass === 'number' && Number.isFinite(out.affectMass) ? out.affectMass : null;
    const noEvidence = evCount !== null && (evCount <= 0 || (affMass !== null && affMass <= 0));
    if (noEvidence) {
      parts.push(evCount <= 0
        ? '【心里的倾向】这回没浮上来旧事，你对眼前这个人还谈不上偏向——按眼前实情自己判断。'
        : '【心里的倾向】浮上来的旧事都没带上情绪分量，你还谈不上偏哪边——按眼前实情自己判断。');
    } else {
      // [localpatch:stance-fusion] 融合行：decision 为主语义 + liking/conclusion 矛盾注解，
      //   替代旧「倾向行 + 心里账行」两处各说各话（她反馈三行打脸）。
      //   【心里的账】不再独立成行——好感底色已在矛盾注解里讲清，一致时无需重复。
      const fused = composeInnerStance(out);
      if (fused.text) parts.push(`【心里的倾向】${fused.text}`);
    }
  }

  // [localpatch:emotion-reactivation] 心气被回想拽了一把：只在**真的动了**（|ΔV| ≥ 0.03）时写一行。
  //   为什么写：这是「亲历情绪是核心」的具体体现——她不是被设定了情绪，是想起刚才那些事之后
  //   心气变了；写成一行让模型知道自己这会儿的底子，而不是照抄一条情绪标签。
  //   0.03 是实测阈值：低于它的波动是浮点噪声，写进提示词只会变成新的模板腔。
  const react = out.reactivation;
  if (react && react.applied === true && react.renderLine !== false
    && Math.abs(Number(react.delta?.V) || 0) >= 0.03) {
    const d = Number(react.delta.V);
    const dir = d > 0 ? '顺了点' : '沉了点';
    const to = Number(react.after?.V) >= 0 ? '偏正面' : '偏负面';
    parts.push(`【这会儿的心气】刚想起的那些事，让你心里${dir}（${to} ${Math.abs(Number(react.after?.V) || 0)}）——那不是对眼前这件事的结论，是你现在的底色。`);
  }

  const top = Array.isArray(out.memories)
    ? out.memories.slice(0, 2).filter((m) => m && String(m.text ?? '').trim())
    : [];
  if (top.length) {
    const lines = top.map((m) => {
      const v = Number(m.valence);
      const tag = Number.isFinite(v) ? (v > 0 ? '（暖）' : v < 0 ? '（刺）' : '') : '';
      return `· ${String(m.text).slice(0, 50)}${tag}`;
    });
    parts.push(`【跟着浮上来的】${lines.join('；')}`);
  }

  // [localpatch:core-schema-render] 图式（跨场地的稳定认知）以前只算不渲染——queryCore 里辛苦
  //   筛出来的 card.schemas 在提示词里根本不存在。这里补一行，最多 2 条、各截 24 字。
  //   [localpatch:core-schema-voice] 质心是「成员里 weight 最高那条的原话截 60 字」（buildSchemas
  //   就是这么选代表），直接渲染会像「和土豆：好」这种碎片。存储层不动（换摘要要重算落盘，
  //   属行为变更），注入时换个说法：包一层「反复经历过的：」，让它读起来是印象底色而非事实陈述。
  const schemaTop = Array.isArray(out.schemas)
    ? out.schemas.filter((s) => s && String(s.centroid ?? '').trim()).slice(0, 2)
    : [];
  if (schemaTop.length) {
    parts.push(`【一直以来的印象】你和她反复经历过的：${schemaTop.map((s) => String(s.centroid).trim().slice(0, 24)).join('、')}。`);
  }

  // 好感那行：只讲「眼前这个人」的账。
  //   · 'self' 是她自己的话（targetOf 里 isSelf），不是眼前这个人——旧版按 |net| 取第一条，
  //     实测常把「对自己的负面账」当成对眼前这人的观感写进心里话（影子里就是这个现象）；
  //   · 给了 meta.who 就精确匹配，匹配不上宁可不写，也不拿别人（或自己）的账顶替。
  const SELF_TARGETS = new Set(['self', '自己', 'me', 'bot']);
  const likeCandidates = Array.isArray(out.liking)
    ? out.liking.filter((l) => l
        && Number.isFinite(Number(l.net))
        && Math.abs(Number(l.net)) >= 0.2
        && !SELF_TARGETS.has(String(l.target ?? '').trim().toLowerCase()))
    : [];
  const whoKey = String(out.meta?.who ?? '').trim();
  const like = whoKey ? likeCandidates.find((l) => String(l.target ?? '').trim() === whoKey) : likeCandidates[0];
  // [localpatch:stance-fusion] 【心里的账】独立行退役 2026-12-08：好感底色进融合行的矛盾注解，
  //   不再单独成行——「倾向说回避、心里账说亲近」的两行打脸从这里根除。
  //   like 仍计算（上面 likeCandidates 一段保持不动），供诊断接口与融合函数用，不再渲染成行。

  if (!parts.length) return '';
  // [localpatch:first-person-stance] 2026-12-09：原来的「（这是心里的倾向，判断用，
  //   不是必须照做，也别念出来。）」是**导演给演员的指示**——它同时在说「这不是你的想法」。
  //   改成她自己的注脚：功能还在（别念出来），语气归她。
  parts.push('（心里的事，不用说出口。）');
  let s = `\n\n${parts.join('')}`;
  if (s.length > maxChars) s = `${s.slice(0, maxChars - 1)}…`;
  return s;
}

// ── 影子记录（实测观察用）──────────────────────────────────────────────────
// shadow 模式：跑完 queryCore 后不注入 prompt，只把精简结果追加到 core-shadow.jsonl，
// 供在真实数据上观察「决策脑全开时会输出什么」，再决定要不要真点火（enabled=true 注入）。
//
// 隐私口径（[localpatch:core-shadow-privacy]，用户拍板「按照我们现在的吧」）：
//   · message **先过 sanitizeText**（严重命中整条不留，只记 textDropped 原因），
//     数字/链接由它统一打码——早期版本直接 slice(0,120) 留原话，手机号/密码会落盘；
//   · 记忆条**只留形状不留原文**（weight/valence/confidence），旧版每条截 60 字原文同样漏；
//   · 字段固定、数值扁平，方便后续 grep / jq / 统计。

import { sanitizeText } from './support/privacy.js';

// v3：[localpatch:core-evidence-gate] 落证据口径（evidenceCount / affectMass）。
//   为什么必须落盘：没有它，观测端只能用「Vp=Vn=0」反推「无证据」，分不清「根本没召回」
//   和「召回到了但没情绪」，也没法在改动后证明「这些行确实不再判趋近」。
export const CORE_SHADOW_VERSION = 3;

/**
 * @param {object} args
 * @param {string} args.key       会话 key（group:xxx / private:xxx）
 * @param {string} args.venue     场地（semi-public / private）
 * @param {number} args.relation  眼前这人的好感档位（0-4）
 * @param {string} args.message   眼前这句话（先脱敏再截 200 字，严重命中整条丢）
 * @param {object} args.out       queryCore 的返回值
 * @returns {object} 影子记录一行
 */
export function coreShadowRecord({ key = '', venue = '', relation = 0, message = '', out = null } = {}) {
  const p = out?.prediction ?? null;
  const sanitized = message ? sanitizeText(String(message), { maxChars: 200 }) : { ok: false, text: '', reason: 'empty' };
  const mems = Array.isArray(out?.memories)
    ? out.memories.slice(0, 5).map((m) => ({
        // 只留数值形状，不留原文（记忆卡原文可能含主人私聊内容）
        valence: Number.isFinite(Number(m?.valence)) ? Math.round(Number(m.valence) * 1000) / 1000 : null,
        weight: Number.isFinite(Number(m?.weight)) ? Math.round(Number(m.weight) * 1000) / 1000 : null,
        confidence: Number.isFinite(Number(m?.confidence)) ? Math.round(Number(m.confidence) * 1000) / 1000 : null,
      }))
    : [];
  const likes = Array.isArray(out?.liking)
    ? out.liking.slice(0, 3).map((l) => ({
        target: /^\d+$/.test(String(l?.target ?? '')) ? '[编号]' : String(l?.target ?? '').slice(0, 32),
        net: Number.isFinite(Number(l?.net)) ? Math.round(Number(l.net) * 1000) / 1000 : null,
        count: Number(l?.count) || 0,
      }))
    : [];
  return {
    v: CORE_SHADOW_VERSION,
    at: new Date().toISOString(),
    key: String(key ?? ''),
    venue: String(venue ?? ''),
    relation: Number(relation) || 0,
    // 原话：严重命中整条不留（此时只记形状，用于统计「多少条会被隐私闸门拦」）
    text: sanitized.ok ? sanitized.text : '',
    textDropped: sanitized.ok ? false : (sanitized.reason || 'dropped'),
    tone: String(out?.affect?.tone ?? ''),
    decision: typeof out?.decision === 'string' ? out.decision.slice(0, 200) : null,
    // 证据口径：召回几条、其中带情绪分量的权重占比（v3 起；老行没有这两个字段）。
    evidenceCount: Number.isFinite(Number(out?.evidenceCount)) ? Number(out.evidenceCount) : null,
    affectMass: Number.isFinite(Number(out?.affectMass)) ? Number(out.affectMass) : null,
    Vp: p?.Vp ?? null,
    Vn: p?.Vn ?? null,
    I: p?.I ?? null,
    approach: p?.approach ?? null,
    likingNet: p?.likingNet ?? null,
    schemaCount: Array.isArray(out?.schemas) ? out.schemas.length : 0,
    visibleCount: out?.meta?.visibleCount ?? 0,
    recordCount: out?.meta?.recordCount ?? 0,
    memories: mems,
    liking: likes,
  };
}
