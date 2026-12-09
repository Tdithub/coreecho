// [localpatch:bridge-core-line] Phase 5 第一波：把 bridge.js 里的 CORE 决策脑接线块抽成独立模块。
//
// 切法说明（与设计稿 §7.1 的偏差，已核实）：
//   设计稿原写「corePromptLine 是纯函数、不依赖 bridge 内部状态」——**不成立**。
//   它实际依赖 readUnifiedMemorySettings / readMemoryCardForRecall / selectVisibleRecords /
//   personRelations / personFocusV2 / cfg.ownerQQ / normalizeCoreTerminalConfig / queryCore /
//   coreShadowRecord / corePromptBlock / appendBridgeLog / log / COREECHO_DIR / fs / path，
//   还有一个可变闭包状态 coreFailAt（失败日志 60 秒节流）。
//   所以这里用**依赖注入工厂**：模块本身零 import、零全局读取，全部依赖在构造时传入。
//   这样它可被独立单测（假 deps），bridge.js 只留一行构造，VM harness 靠 context 注入
//   ...coreLineModule（bridge 顶层 import 被 harness 整段删掉）。
//
// 三种模式（memoryCard.core）：
//   · 都不开               → 零成本返回 ''，现有行为完全不变；
//   · shadow:true          → 跑决策脑但只写 core-shadow.jsonl 观察，不注入 prompt（实测校准用）；
//   · enabled:true（非 shadow）→ 真点火，把决策倾向注入 prompt。
// shadow 模式子引擎全开（观察决策脑全貌）；enabled 模式子引擎按显式配置灰度。
// 决策是倾向不是命令（见 core-terminal.js 的 corePromptBlock）。

export const CORE_LINE_VERSION = 1;

/**
 * @param {object} deps 全部由 bridge.js 注入，缺一个就是运行时 TypeError（宁早炸不静默）
 * @param {object} deps.fs
 * @param {object} deps.path
 * @param {string} deps.coreDir        COREECHO_DIR（shadow 落盘目录）
 * @param {Function} deps.log          bridge 的 log()
 * @param {Function} deps.appendBridgeLog  bridge 的 appendBridgeLog()
 * @param {Function} deps.readUnifiedMemorySettings
 * @param {Function} deps.normalizeCoreTerminalConfig
 * @param {Function} deps.readMemoryCardForRecall
 * @param {Function} deps.selectVisibleRecords
 * @param {Function} deps.getOwnerQQ   () => cfg.ownerQQ
 * @param {Function} deps.personRelations
 * @param {Function} deps.personFocusV2
 * @param {Function} [deps.getMoodValence] () => 当前心境 V_cur（{V,Vcp,Vcn}）；不给=不算回想再激活
 * @param {Function} deps.queryCore
 * @param {Function} deps.coreShadowRecord
 * @param {Function} deps.corePromptBlock
 * @returns {{corePromptLine: Function, appendCoreShadow: Function}} 冻结
 */
export function createCoreLine(deps = {}) {
  const {
    fs, path, coreDir, log, appendBridgeLog,
    readUnifiedMemorySettings, normalizeCoreTerminalConfig,
    readMemoryCardForRecall, selectVisibleRecords,
    getOwnerQQ, personRelations, personFocusV2, getMoodValence,
    queryCore, coreShadowRecord, corePromptBlock,
    // [localpatch:core-tier-pool] 依赖注入：tierRecordFilter(tierCfg) → (record)=>boolean。
    //   刻意做成可选依赖（不给就不记 pool 字段）——harness 里没注入时行为必须退回旧样，
    //   否则一个观测字段能把整条唤醒链路带崩。
    tierRecordFilter,
    // [localpatch:tier-single-source] core 的档位口径（core/support/venue-gate.js 导出）。
    //   core 从不 import src（全仓 0 处），所以门槛只能由 bridge.js 注入进来；
    //   本模块零 import 的约束见文件头。按本文件一贯的约定，**缺了就是 TypeError**——
    //   宁可构造时报错，也不能悄悄按 0 档算（那会让私密记录对所有人可见）。
    relationTierOfPoints,
  } = deps;

  if (typeof relationTierOfPoints !== 'function') {
    throw new TypeError('createCoreLine: deps.relationTierOfPoints 必须是函数（传 core/support/venue-gate.js 的导出）');
  }
  // 最高档下标是结构常量（五档里的第 5 个），不跟着门槛变，不算副本，所以本模块自己写。
  const SELF_TIER = 4;

  // [localpatch:core-tier-shadow] 阈值影子：tier.activeMinW 换一个值，池子会多/少几条？
  //   2026-12-06 的一年压测给出静态分布（0.5→6.3%、0.4→15.3%），但那是仿真语料；
  //   真实流量的分布要用真实唤醒回答。这里只**多算几次过滤**并记账，不改任何行为。
  //   阈值列表默认 [0.35, 0.4, 0.45]（当前值是 0.5），可用 tier.shadowActiveMinW 覆盖
  //   （数字或数字数组，最多取 4 个、只认有限数字，越界一律忽略）。
  const DEFAULT_SHADOW_THRESHOLDS = Object.freeze([0.35, 0.4, 0.45]);
  function shadowThresholds(tierCfg) {
    const raw = tierCfg?.shadowActiveMinW;
    const list = Array.isArray(raw) ? raw : (raw === undefined || raw === null ? DEFAULT_SHADOW_THRESHOLDS : [raw]);
    const out = [];
    for (const v of list) {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0 || n > 10) continue;
      if (!out.includes(n)) out.push(n);
      if (out.length >= 4) break;
    }
    return out;
  }

  // 失败日志节流：同一类错误 60 秒内只记一次（抽出来时从 bridge 闭包搬进模块闭包）
  let coreFailAt = 0;
// [localpatch:observation] 重激活引导行的观测节流（10 分钟一条，够 verify-switches 判 PASS）。
let reactivationLoggedAt = 0;

  // [localpatch:emotion-reactivation] 当前心境 → 终端上下文。空对象 = 不传（终端不会凭空算）。
  function moodContext() {
    if (typeof getMoodValence !== 'function') return {};
    try {
      const mood = getMoodValence();
      return mood && typeof mood === 'object' ? { mood } : {};
    } catch {
      return {};   // 读情绪失败绝不能弄坏唤醒：退回「不传」
    }
  }

  // 影子记录写入：8MB 轮转一份 .1，失败只记日志、绝不影响唤醒链路。
  function appendCoreShadow(rec) {
    try {
      const file = path.join(coreDir, 'core-shadow.jsonl');
      try {
        const st = fs.statSync(file);
        if (st.size > 8 * 1024 * 1024) fs.renameSync(file, file + '.1');
      } catch { /* 文件不存在就跳过轮转 */ }
      fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
    } catch (error) {
      try { log('[core-wiring] 影子记录写入失败：', error?.message ?? error); } catch {}
    }
  }

  function corePromptLine(key, msgText, st, semanticScores = null, sender = null) {
    try {
      const settings = readUnifiedMemorySettings();
      const coreCfg = settings.memoryCard?.core ?? {};
      const shadow = coreCfg.shadow === true;
      const fire = coreCfg.enabled === true && !shadow;
      if (!shadow && !fire) return '';
      // [localpatch:core-fire-telemetry] 点火后仍留决策账（默认关）。
      //   §10.4.1 的行为观察期要拿「心里想的」决策分布跟「嘴上说的」回话对照，
      //   而 fire 路径原本一行不落 —— 点火当天起就再也统计不出决策分布（只剩注入文本可读）。
      //   开 telemetry 时在「同一条决策」上多写一行影子（mode:'fire' 与 shadow 行区分），
      //   写入失败只记日志、绝不影响注入（appendCoreShadow 内部已吞异常，这里再兜一层）。
      const telemetry = coreCfg.telemetry === true;
      const sub = (v) => (v === true ? { enabled: true } : (v && typeof v === 'object' && !Array.isArray(v) ? v : { enabled: false }));
      const terminalCfg = normalizeCoreTerminalConfig({
        enabled: true,
        affect: coreCfg.affect !== false,
        venueGate: shadow ? { enabled: true } : sub(coreCfg.venueGate),
        predict: shadow ? { enabled: true } : sub(coreCfg.predict),
        schema: shadow ? { enabled: true } : sub(coreCfg.schema),
        liking: shadow ? { enabled: true } : sub(coreCfg.liking),
      });
      const card = readMemoryCardForRecall();
      const ownerQQ = getOwnerQQ();
      const records = card && Array.isArray(card.records)
        ? selectVisibleRecords(card, {
            platform: 'qq',
            config: settings.memoryCard ?? {},
            conversationKey: key,
            runtimeSharing: { ownerPrivateKey: ownerQQ ? `private:${ownerQQ}` : '' },
          })
        : [];
      const venue = String(key ?? '').startsWith('group:') ? 'semi-public' : 'private';
      // 眼前这人的好感档位：只影响「私密记录在低好感者面前是否可见」。
      // 用 relations.json 的 points 阈值算（与 relations.js 一致），自己人需 ownerApproved 否则压到亲近。
      let relation = 0;
      // 眼前这人的对象键（与 liking.targetOf 同口径：主人的话聚在 'owner'，群友在 'qq:<QQ>'）。
      // 不传的话终端只能把 liking 全表按 |net| 排，容易拿「对自己的账」当成对眼前这人的观感。
      let who = '';
      try {
        const relDb = personRelations();
        // [localpatch:core-sender-direct] 眼前这人优先用调用方直接透传的发送者（触发唤醒那条消息
        //   的 sender：{userId, isOwner}）——群聊里「本轮消息不是最后一条」时，personFocusV2 的
        //   「最近一个说话的成员」推断会偏；透传的是确定事实，推断只做兜底。
        const senderUin = String(sender?.userId ?? '').trim();
        const focus = senderUin
          ? { key, uin: senderUin, isOwner: sender.isOwner === true, name: '' }
          : personFocusV2(key, st);
        // personFocusV2：私聊取对方 uin；群聊取「最近一个说话的非自己成员」——正是眼前这人。
        // 主人（私聊主人 / 群里主人发言）在 memory 里聚在 'owner' 桶（targetOf 看 tags 含 owner），
        // 其余人聚在 'qq:<QQ>' 桶，所以这里必须同口径映射，否则永远匹配不上。
        const uin = String(focus?.uin ?? '').trim();
        const isOwner = focus?.isOwner === true || (uin && uin === String(ownerQQ));
        who = uin ? (isOwner ? 'owner' : `qq:${uin}`) : '';
        const rec = relDb && focus && relDb.people ? relDb.people[focus.uin] : null;
        if (rec) {
          const pts = Number(rec.points) || 0;
          // [localpatch:tier-single-source] 这里曾经是**第四份**档位门槛副本（写死的 TH 数组）。
          // 2026-12-09 抬阈值时它被漏掉过：人格卡、工具描述、venue-gate 全改了，
          // 唯独终端收到的 relation 还按旧门槛算。现在不再自己算——用 core 的唯一口径
          // relationTierOfPoints，依赖由 bridge.js 注入（本模块零 import 的约束见文件头，
          // 所以不能直接 import core）。
          const tier = relationTierOfPoints(pts);
          relation = tier >= SELF_TIER && !rec.ownerApproved
            ? SELF_TIER - 1
            : tier;
        }
      } catch {}
      const out = queryCore({
        message: String(msgText ?? ''),
        // [localpatch:emotion-reactivation] 把「当前心境」递进终端：终端才算得出「想起之后被拽到哪儿」。
        // 拿不到就不传（key 直接不出现），终端返回 reactivation:null，行为与旧版一模一样。
        context: { venue, relation, who, semanticScores, ...moodContext() },
        // [localpatch:core-schema-wiring] 之前这里只传 { records }，把维护期聚好的 card.schemas 丢了：
        //   终端 schema.source 默认 'card'（复用持久化图式），拿不到就恒为空——实测 189 条影子记录
        //   schemaCount 全是 0，尽管记忆卡里有 32 个图式。图式是「跨场地的稳定认知」，必须透传。
        card: { records, schemas: card?.schemas },
        config: terminalCfg,
      });
      // [localpatch:observation] 「联想重激活」以前只有 UI 能看见：renderLine=true 时提示词里多一行，
      //   但那条路径不打日志，"装上了没有"永远只能靠肉眼翻。这里落一条节流日志，
      //   让 scripts/verify-switches.mjs 能判 PASS；真正注入与否仍由 corePromptBlock 决定，不改行为。
      const react = out?.reactivation;
      if (react && react.renderLine) {
        const nowReact = Date.now();
        if (nowReact - reactivationLoggedAt > 10 * 60_000) {
          reactivationLoggedAt = nowReact;
          try {
            appendBridgeLog(`[重激活] 引导行已注入 rho=${react.rho ?? '?'} gamma=${react.gamma ?? '?'} phase=${react.phase ?? '-'}`);
          } catch { /* 观测失败不影响主链路 */ }
        }
      }
      if (shadow) {
        appendCoreShadow(coreShadowRecord({ key, venue, relation, message: String(msgText ?? ''), out }));
        return '';
      }
      if (telemetry) {
        try {
          // [localpatch:core-tier-pool] 「终端看到的池」和「注入块看到的池」是不是同一个池？
          //   tier.enabled 的 recordFilter 只被渲染层消费，core 终端这条线拿到的是全量可见记录 ——
          //   于是终端可能拿一条渲染层根本不会写进提示词的记忆去判倾向（用户 2026-12-06 点名的
          //   「互相影响没闭环」）。本版只**记账**不改行为：算出如果套上 tier 过滤会剩多少条，
          //   落成 poolTotal/poolActive，观察一轮再决定要不要真的接上去。
          const pool = (() => {
            if (typeof tierRecordFilter !== 'function') return null;
            const tierCfg = settings.memoryCard?.tier ?? {};
            if (tierCfg.enabled !== true) return null;
            try {
              const ctx = { platform: 'qq', conversationKey: key };
              const countAt = (cfg) => {
                const keep = tierRecordFilter(cfg);
                let n = 0;
                for (const r of records) if (keep(r, ctx)) n += 1;
                return n;
              };
              const active = countAt(tierCfg);
              // 当前阈值本身不重复记（它就是 poolActive），只记「换成 X 会怎样」。
              const current = Number(tierCfg.activeMinW);
              const shadow = {};
              for (const th of shadowThresholds(tierCfg)) {
                if (Number.isFinite(current) && th === current) continue;
                shadow[String(th)] = countAt({ ...tierCfg, activeMinW: th });
              }
              return { total: records.length, active, shadow };
            } catch { return null; }   // 过滤器自己不成熟也不许影响记账
          })();
          appendCoreShadow({
            ...coreShadowRecord({ key, venue, relation, message: String(msgText ?? ''), out }),
            mode: 'fire',
            ...(pool ? { poolTotal: pool.total, poolActive: pool.active } : {}),
            ...(pool && pool.shadow && Object.keys(pool.shadow).length ? { poolShadow: pool.shadow } : {}),
          });
        } catch { /* 观测失败不影响注入 */ }
      }
      return corePromptBlock(out, { maxChars: coreCfg.maxChars });
    } catch (err) {
      const now = Date.now();
      if (now - coreFailAt > 60_000) {
        coreFailAt = now;
        try { appendBridgeLog(`[core-wiring] 生成 CORE 引导块失败（本轮不注入）：${String(err?.message || err || '未知错误')}`); } catch {}
      }
      return '';
    }
  }

  return Object.freeze({ corePromptLine, appendCoreShadow });
}
