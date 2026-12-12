// [localpatch:prompt-budget] 注入预算分配（2026-12-08）：把「谁该占多少」变成可算的。
//
// 问题（她本人拿真机注入量出来的）：66795 字节里人格核心 38109（57%），
// 而「刚才这一会儿」（刚聊到哪儿）只有 610 字节（0.9%）——**62 倍**。
// 根因不是某个块写太长，而是**每个块各自决定大小、没有全局预算**：
// 人格卡整篇重贴没人拦，最近上下文就被挤到看不见。
//
// 做法：core 出分配（判据住 core，P7），宿主按分配裁自己的块。
//   · 每块有 weight（剩余预算里怎么分）、min（保底，不许被挤没）、max（封顶，不许独占）；
//   · 先满足各块 min（总量不够就按比例缩），剩余按 weight 做「注水分配」，
//     满了 max 的块退出再分配，直到没有可分的；
//   · recent（刚聊到哪儿）默认 protected：见 prompt 里「最近上下文先被砍」是反人味的。
//
// 纯函数零 IO：入参是各块**已有**的文本（或长度），出参是每块该给多少字。

export const PROMPT_BUDGET_VERSION = 1;

export const DEFAULT_PROMPT_BLOCKS = Object.freeze({
  // 身份底座：我是谁、主人是谁——很短但必须有
  identity: { weight: 0.04, min: 150, max: 600 },
  // [localpatch:self-retired] 原 self 档（认知卡 self.md）2026-12-09 撤掉：
  //   用户判定它与「日记 + 认知模型（self-model 的 identity/values/worldview）」重复——
  //   日记记「我经历了什么」，认知模型给「我是谁」，self.md 夹在中间既不稳又不独家。
  //   撤注入后不再单独占一档预算，也不再和人格卡争「哪份是我」。
  // 人格核心：她是谁。**封顶**——这正是旧注入 57% 的来源
  persona: { weight: 0.16, min: 600, max: 3000 },
  // 场景人格：在这里怎么相处
  scene: { weight: 0.05, min: 150, max: 1000 },
  // 技能：这件事怎么做（按场景+能力选，见 skill-panel）
  skills: { weight: 0.08, min: 0, max: 1200 },
  // 记忆卡 / 认知块
  memory: { weight: 0.20, min: 400, max: 3000 },
  cognition: { weight: 0.08, min: 0, max: 1000 },
  // 刚才这一会儿：保底且受保护——她抱怨「抓不到刚聊到哪儿」就是这块被挤没了
  recent: { weight: 0.20, min: 500, max: 3000, protected: true },
  // [localpatch:anchor-meta] 这一档现在**只服务睡前那一刻**：
  //   每轮注入的【我整理过的】：已由 plugins/coreecho-plus/host/notes.js 的全局段
  //   直接注入（走 DSH systemPrompt，不经过本预算表）；桥接侧只剩
  //   「睡前候选清单」（3~5 条标题让她挑），且只在 preSleep=true 时才有内容。
  //
  //   平时 want=0 时**一分预算都不占**（2026-12-10 两边各自实测：
  //   want=0 → cap=min(0,max)=0 → floor=0，注水循环 `0 > 0` 为假直接退出，
  //   别的块分配逐字不变）。所以留着它零开销，别因为"看着像死档"就删——
  //   删了会让超预算时候选清单改吃 misc 的 max，把「一句话能说清」换成「以后要重新推导」。
  review: { weight: 0.12, min: 200, max: 1200 },
  // [localpatch:working-memory] 工作台：此刻在聊什么 / 没说出口的（过期即弃，不是记忆）
  working: { weight: 0.08, min: 100, max: 600 },
  // 工具/表情/等待等操作性说明
  tools: { weight: 0.10, min: 0, max: 1500 },
  // 其它零散块（日签、房间、此刻…）合起来算一档
  misc: { weight: 0.09, min: 0, max: 800 },
});

export const DEFAULT_PROMPT_BUDGET = Object.freeze({
  totalChars: 12000,
  blocks: DEFAULT_PROMPT_BLOCKS,
});

const clampInt = (v, fb, lo, hi) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};

export function normalizePromptBudgetConfig(input) {
  const d = DEFAULT_PROMPT_BUDGET;
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const rawBlocks = (raw.blocks && typeof raw.blocks === 'object' && !Array.isArray(raw.blocks)) ? raw.blocks : {};
  const blocks = {};
  for (const [id, base] of Object.entries(d.blocks)) {
    const cur = (rawBlocks[id] && typeof rawBlocks[id] === 'object') ? rawBlocks[id] : {};
    const min = clampInt(cur.min, base.min, 0, 20000);
    const max = Math.max(min, clampInt(cur.max, base.max, 0, 40000));
    blocks[id] = {
      weight: Number.isFinite(Number(cur.weight)) ? Math.max(0, Number(cur.weight)) : base.weight,
      min,
      max,
      protected: cur.protected !== undefined ? cur.protected === true : base.protected === true,
    };
  }
  return {
    totalChars: clampInt(raw.totalChars, d.totalChars, 500, 200000),
    blocks,
  };
}

/** 把未知 id 归到 misc（不丢内容，只是按零散块算预算）。 */
function blockOf(cfg, id) {
  return cfg.blocks[id] ?? cfg.blocks.misc;
}

/**
 * 分配预算。
 * @param {object} opts
 * @param {Array<{id:string, chars:number}>} opts.requests 各块**想要**多少字
 * @param {object} [opts.config] 预算配置
 * @returns {{totalChars:number, used:number, allocations:Record<string,number>, stats:Array}}
 *   stats 每项 { id, want, got, capped:'max'|'min'|'' }——capped=max 说明被预算压了。
 */
export function allocatePromptBudget({ requests = [], config = {} } = {}) {
  const cfg = normalizePromptBudgetConfig(config);
  const total = cfg.totalChars;
  // 合并同 id 请求（宿主可能把 misc 拆成多项传进来）
  const want = new Map();
  for (const r of Array.isArray(requests) ? requests : []) {
    if (!r) continue;
    const id = String(r.id ?? '').trim() || 'misc';
    const chars = Math.max(0, Math.floor(Number(r.chars) || 0));
    want.set(id, (want.get(id) || 0) + chars);
  }
  const ids = [...want.keys()];
  if (!ids.length) return { totalChars: total, used: 0, allocations: {}, stats: [] };

  // 每块的有效上限 = min(想要, max)；有效保底 = min(保底, 有效上限)
  const cap = new Map();
  const floor = new Map();
  for (const id of ids) {
    const cfgB = blockOf(cfg, id);
    const w = want.get(id) || 0;
    const c = Math.min(w, cfgB.max);
    cap.set(id, c);
    floor.set(id, Math.min(c, cfgB.min));
  }
  const sumFloor = ids.reduce((s, id) => s + floor.get(id), 0);
  const alloc = new Map(ids.map((id) => [id, 0]));

  if (sumFloor > total) {
    // 保底都放不下：按保底比例缩（谁保底大谁挨的刀按比例，不做「小的全砍掉」这种暴力）
    for (const id of ids) {
      alloc.set(id, Math.floor((floor.get(id) / sumFloor) * total));
    }
    const left = total - ids.reduce((s, id) => s + alloc.get(id), 0);
    if (left > 0) {
      // 余数按权重给（保证总量用得上，不浪费）
      const order = [...ids].sort((a, b) => blockOf(cfg, b).weight - blockOf(cfg, a).weight);
      for (let i = 0; i < left; i += 1) alloc.set(order[i % order.length], alloc.get(order[i % order.length]) + 1);
    }
    return finish();
  }

  for (const id of ids) alloc.set(id, floor.get(id));
  let remain = total - sumFloor;

  // 注水：按 weight 分剩余；满 max 的退出，剩下的再分
  let active = ids.filter((id) => cap.get(id) > alloc.get(id));
  let guard = 0;
  while (remain > 0 && active.length && guard < 64) {
    guard += 1;
    const weightSum = active.reduce((s, id) => s + blockOf(cfg, id).weight, 0);
    if (weightSum <= 0) {
      // 没有权重：均分（避免死循环）
      const each = Math.floor(remain / active.length);
      if (each <= 0) break;
      for (const id of active) {
        const add = Math.min(each, cap.get(id) - alloc.get(id), remain);
        alloc.set(id, alloc.get(id) + add);
        remain -= add;
      }
      active = active.filter((id) => cap.get(id) > alloc.get(id));
      continue;
    }
    let progressed = false;
    for (const id of active) {
      const share = Math.floor((remain * blockOf(cfg, id).weight) / weightSum);
      const room = cap.get(id) - alloc.get(id);
      const add = Math.min(share, room);
      if (add > 0) { alloc.set(id, alloc.get(id) + add); progressed = true; }
    }
    remain = total - ids.reduce((s, id) => s + alloc.get(id), 0);
    active = active.filter((id) => cap.get(id) > alloc.get(id));
    if (!progressed) {
      // 权重分不出整数份额：把余数逐块补（按权重降序），最多一轮
      const order = [...active].sort((a, b) => blockOf(cfg, b).weight - blockOf(cfg, a).weight);
      for (const id of order) {
        if (remain <= 0) break;
        const room = cap.get(id) - alloc.get(id);
        const add = Math.min(room, remain);
        if (add > 0) { alloc.set(id, alloc.get(id) + add); remain -= add; }
      }
      break;
    }
  }

  function finish() {
    const allocations = {};
    const stats = [];
    for (const id of ids) {
      const got = alloc.get(id) || 0;
      const w = want.get(id) || 0;
      allocations[id] = got;
      stats.push({
        id,
        want: w,
        got,
        capped: got < w ? (got >= cap.get(id) ? 'max' : 'min') : '',
      });
    }
    const used = ids.reduce((s, id) => s + allocations[id], 0);
    return { totalChars: total, used, allocations, stats };
  }
  return finish();
}

// [localpatch:prompt-observability] 注入体积的可观测输出（2026-12-10）
//
// 为什么：T1 验收（总字符 ≤12k、人格占比 ≤30%、recent ≥500）现在**无从观测**——
//   state/ 下没有体积记录，plugin.log 也没有。没有数据就没法验收，
//   只能靠"感觉她最近记不住事"猜。
//
// 设计原则（对齐 PITFALLS #168「降级可以，静默不行」）：
//   · **不是每轮都打**（会刷屏）；默认「超阈值才打」+「按采样间隔打一行摘要」
//   · 阈值与判据集中在这里，bridge 只调一次、把返回的 line 打进日志
export const PROMPT_BUDGET_ALERT = Object.freeze({
  maxTotal: 12000,        // 总字符上限（验收口径）
  // [2026-12-10 校准] 人格占比改成**观测值、不做硬判据**：
  //   真机实测人格 2055 / 总量 5641 = 36.4%，而原判据是「≤30%」——
  //   总量越小人格占比自然越高，比例判据在小总量下会失真
  //   （她的自我叙述不该因为「别的块变少了」而被要求一起变短）。
  // 硬判据改用绝对字数：personaMaxChars。
  personaMaxChars: 3000,  // 人格硬上限（与 budget persona.max 一致）
  personaMaxRatio: null,  // 仅观测、不判违规；要看趋势时才用
  recentMin: 500,         // 「刚才这一会儿」保底
});

/**
 * 预算旋钮该听谁的：unified（`~/.dsh/coreecho/config.json` → 桌面侧在调）优先，
 * 没有才退回仓库 `config.json`。
 *
 * 为什么值得一个纯函数（2026-12-11 真机事故）：PC 端把 `promptBudget` 写进 unified，
 * 而桥接只读仓库那份 → **写了不生效**，T1 一直打 `/20000` 而不是配置里的 `/14000`，
 * 且两边都不报错。和 loadConfig 白名单漏段是同一类坑（PITFALLS #163/#178）。
 * 判据住 core（P7），桥接只管把两个文件交进来、把 source 打进日志。
 *
 * @param {object|null} repoBudget  仓库 config.json 的 promptBudget
 * @param {object|null} unifiedBudget unified config.json 的 promptBudget
 * @returns {{budget:object, source:'unified'|'repo'|'none', note:string}}
 *   note 非空 = 两份都在且关键项不一致，调用方**必须**把这句话打出来（降级可以，静默不行）
 */
export function resolvePromptBudget(repoBudget, unifiedBudget) {
  const asObj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const repo = asObj(repoBudget);
  const uni = asObj(unifiedBudget);
  const KNOBS = ['enabled', 'totalChars', 'personaMaxChars'];
  const fmt = (b) => (b ? KNOBS.map((k) => `${k}=${b[k] ?? '∅'}`).join(' ') : '∅');
  if (uni && Object.keys(uni).length) {
    const differs = repo && KNOBS.some((k) => String(repo[k]) !== String(uni[k]));
    return {
      budget: uni,
      source: 'unified',
      note: differs
        ? `[prompt-budget] 预算旋钮以 unified 为准（${fmt(uni)}），仓库 config.json 那份（${fmt(repo)}）不生效——只留一处，别两边调`
        : '',
    };
  }
  if (repo) return { budget: repo, source: 'repo', note: '' };
  return { budget: {}, source: 'none', note: '' };
}

/**
 * 把一次分配结果变成一行可观测摘要 + 违规项。
 * @param {{allocations:Record<string,number>, used:number, totalChars:number}} result applyPromptBudget/allocatePromptBudget 的返回
 * @param {object} [opts] { alert, now }
 * @returns {{ line:string, violations:string[], over:boolean }}
 *   line 例：`total=11510/12000 persona=26.1% recent=610 review=118`
 *   violations 例：['total 11510>12000', 'persona 31.0%>30%']
 */
export function promptBudgetDigest(result, { alert = PROMPT_BUDGET_ALERT, enabled, now = Date.now() } = {}) {
  // [2026-12-10 追加] 开关感知：预算没开的时候，这些数字「是真的但没人执行」——
  //   真机实测：config.json 没有 promptBudget 段，唤醒侧又 personaOnly 提前 return，
  //   人格段根本没进过 applyPromptBudget，于是「persona 3860>3000」长期红着却没意义。
  //   和 stageDigest 一样：没在跑就直说 disabled，不制造假红。
  if (enabled === false) {
    return { line: '[prompt] disabled（promptBudget.enabled 不是 true，预算没在跑——下面的数只反映当前拼装，不做判定）', violations: [], over: false };
  }
  const a = (result && result.allocations && typeof result.allocations === 'object') ? result.allocations : {};
  const cfg = { ...PROMPT_BUDGET_ALERT, ...(alert && typeof alert === 'object' ? alert : {}) };
  const used = Number(result?.used) || 0;
  const total = Number(result?.totalChars) || cfg.maxTotal;
  const persona = Number(a.persona) || 0;
  const ratio = used > 0 ? persona / used : 0;
  const violations = [];
  if (used > cfg.maxTotal) violations.push(`total ${used}>${cfg.maxTotal}`);
  if (Number(cfg.personaMaxChars) > 0 && persona > cfg.personaMaxChars) {
    violations.push(`persona ${persona}>${cfg.personaMaxChars}`);
  }
  // 注意 Number(null) === 0 会被 isFinite 放过——必须显式要「正数」才判
  const ratioLimit = Number(cfg.personaMaxRatio);
  if (Number.isFinite(ratioLimit) && ratioLimit > 0 && ratio > ratioLimit) {
    violations.push(`persona ${(ratio * 100).toFixed(1)}%>${(ratioLimit * 100).toFixed(0)}%`);
  }
  // [localpatch:t1-scope] 2026-12-11 口径修正：`recent` 指「最近聊天记录」那一档
  //   （recentMin=500 是给它的保底）。但唤醒提示词里根本没有这个块——它带的是
  //   live（「刚才这一会儿」，真机 116~243 字）。桥接曾把 live 喂成 recent，
  //   于是每行都 `⚠ recent 243<500`，红得没有意义（PITFALLS #168：别制造假红）。
  //   现在的规则：**没给这个键就不判**（不是当 0 判）；live 只观测、不判。
  //   真机回归：`recent 243<500` 持续一整天的假红就是这里漏了 null 判断
  //   （和上面 personaMaxRatio 的 Number(null)===0 是同一个坑）。
  const recentChars = (a.recent == null) ? null : Number(a.recent);
  if (recentChars != null && Number.isFinite(recentChars) && recentChars < cfg.recentMin && used > 0) {
    violations.push(`recent ${recentChars}<${cfg.recentMin}`);
  }
  const parts = [`total=${used}/${total}`, `persona=${(ratio * 100).toFixed(1)}%`];
  if (a.live != null) parts.push(`live=${a.live}`);
  if (recentChars != null) parts.push(`recent=${recentChars}`);
  for (const k of ['review', 'working', 'memory', 'skills']) if (a[k] != null) parts.push(`${k}=${a[k]}`);
  const over = violations.length > 0;
  return { line: `[prompt] ${parts.join(' ')}${over ? ` ⚠ ${violations.join(', ')}` : ''}`, violations, over };
}

/**
 * 采样决定：这一轮该不该把摘要打进日志。
 * 规则：超阈值 → 立刻打（并带上违规项）；否则每 sampleEvery 轮打一次（默认 20）。
 * @param {number} turnNo 轮次序号（bridge 维护）
 * @param {boolean} over promptBudgetDigest().over
 * @returns {{ log:boolean, reason:string }}
 */
export function shouldLogPromptBudget(turnNo, over, { sampleEvery = 20, changed = false, first = false, dayKey = '', lastDayKey = '' } = {}) {
  // [localpatch:prompt-day-baseline] 2026-12-12 真机验收缺口：
  //   采样规则本身没错，但它保证不了「每天至少一个点」——12-11 全天只有 23:05 那一条，
  //   12-14 回看预算那栏基本是空的（PC 实测 bridge.log.1 也只有 16 条），
  //   「一天一个可用值」比「整天零条」对拍板更有意义。
  //   这里只加**日界触发**，不动采样节奏：跨天后的第一轮多打一行基线（reason=day-baseline）。
  //   调用方契约：传本地日 key（YYYY-MM-DD）与本地上次打点日（首轮传 ''）；打完后把它更新成 dayKey。
  //   不传 dayKey 时行为与旧版逐字节一致（老调用方不受影响）。
  // 五种触发（2026-12-12 增第 ⑤）：
  //   ① 超阈值      → 立刻打（出事要第一时间看见）
  //   ② 有变化      → 立刻打（分层/预算真正动过的那一轮最有信息量）
  //   ③ 启动首轮    → 打一条基线（否则采样间隔内永远没数据）
  //   ④ 跨天首轮    → 每天保一个点（验收栏不会整天空着）
  //   ⑤ 其余        → 每 sampleEvery 轮打一行（默认 20）
  if (over) return { log: true, reason: 'over-threshold' };
  if (first) return { log: true, reason: 'first-baseline' };
  const day = String(dayKey ?? '');
  const lastDay = String(lastDayKey ?? '');
  if (day && day !== lastDay) return { log: true, reason: 'day-baseline' };
  if (changed) return { log: true, reason: 'changed' };
  const n = Math.max(0, Math.floor(Number(turnNo) || 0));
  const every = Math.max(1, Math.floor(Number(sampleEvery) || 20));
  return n > 0 && n % every === 0 ? { log: true, reason: 'sample' } : { log: false, reason: 'skip' };
}

/**
 * 便利：直接按预算裁文本。
 * @param {Record<string,string>} texts 各块已有的文本
 * @returns {{ blocks: Record<string,string>, stats: Array, used: number, totalChars: number }}
 */
export function applyPromptBudget(texts = {}, config = {}) {
  const entries = Object.entries(texts && typeof texts === 'object' ? texts : {});
  const requests = entries.map(([id, text]) => ({ id, chars: String(text ?? '').length }));
  const { allocations, stats, used, totalChars } = allocatePromptBudget({ requests, config });
  const blocks = {};
  for (const [id, text] of entries) {
    const s = String(text ?? '');
    const allow = allocations[id] ?? 0;
    if (allow <= 0) { blocks[id] = ''; continue; }
    // 超预算时截断并加省略号（保留可读性；不硬切在半个 markdown 标记上由调用方决定）
    blocks[id] = s.length <= allow ? s : `${s.slice(0, Math.max(0, allow - 1))}…`;
  }
  return { blocks, stats, used, totalChars };
}
