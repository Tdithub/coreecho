// [localpatch:core-contract]
// CORE 只读契约（Phase 0）：把 core 的决策终端包成一个**版本化、只读**的 Service，
// 给任何表面（QQ / B站 / 桌宠）与子插件用。设计稿见 docs/CORE-CENTRIC-ARCHITECTURE.md §4/§5。
//
// 三条刚性（设计稿 P2/P3/P4）：
//   · 常开   —— 任何入站信息都能拿到一份判断（最小决策零成本，不靠模型调用）；
//   · 只读   —— 契约【不提供任何写通道】：写统一走 memory-card 宿主（唯一写者）；
//   · 是引导不是锁 —— decide() 返回的是「倾向」，最终决定权在调用方（她）自己。
//
// 本模块只做两件事：① 把入站信息收敛成统一信封 Envelope；② 把 queryCore 的只读结果
// 连同信封与「谁参与了判断」一起返回。**不重复实现任何判断逻辑**，全部转发已有纯函数。

import {
  queryCore,
  normalizeCoreTerminalConfig,
  CORE_TERMINAL_VERSION,
} from './core-terminal.js?rev=20261224-v51-correction-note-retry';

/** 契约主版本：破坏性改动必须升它（设计稿 §5）。 */
export const CORE_CONTRACT_VERSION = '1.0.0';

/** 合法的表面 id：内置三类 + 扩展 `ext:<id>`。 */
export const CORE_SURFACES = Object.freeze(['qq', 'bili', 'pet']);
const EXT_SURFACE_RE = /^ext:[a-z][a-z0-9_-]{1,31}$/;

/** 场地（隐私闸门的输入）。 */
export const CORE_VENUES = Object.freeze(['public', 'semi-public', 'private']);

/** 入站种类。 */
export const CORE_KINDS = Object.freeze(['message', 'event', 'command', 'signal']);

/**
 * 契约错误：带 code（机器读）+ hint（下一步），对齐 AGENTS §1.7「失败必须可见且可行动」。
 */
export class CoreContractError extends Error {
  constructor(code, error, hint) {
    super(error);
    this.name = 'CoreContractError';
    this.code = code;
    this.hint = hint;
  }
}

function fail(code, error, hint) {
  throw new CoreContractError(code, error, hint);
}

export function isValidSurface(surface) {
  const s = String(surface ?? '').trim();
  return CORE_SURFACES.includes(s) || EXT_SURFACE_RE.test(s);
}

/**
 * 收敛入站信封（设计稿 §4.1）。
 * 必需：surface（合法表面）、text（可空字符串，但必须是字符串语义）。
 * 缺 surface 直接拒绝——因为「谁在说话」决定隐私口径，猜不得。
 *
 * @returns {Readonly<object>} 冻结后的信封；绝不保留调用方的可变引用
 */
export function normalizeEnvelope(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const surface = String(raw.surface ?? '').trim();
  if (!surface) {
    fail('envelope.surface-missing', '入站信封缺少 surface', '传 surface：qq / bili / pet / ext:<id>');
  }
  if (!isValidSurface(surface)) {
    fail(
      'envelope.surface-invalid',
      `未知表面：${surface}`,
      `可用：${CORE_SURFACES.join(' / ')} / ext:<id>（2~32 位小写字母数字下划线）`,
    );
  }

  const venue = CORE_VENUES.includes(String(raw.venue ?? '').trim())
    ? String(raw.venue).trim()
    : 'private';
  const kind = CORE_KINDS.includes(String(raw.kind ?? '').trim())
    ? String(raw.kind).trim()
    : 'message';

  // relation 只接受 0~4 整数档位；给不出就留 null（不猜成 0，0=陌生会改变隐私口径）
  const relationRaw = Number(raw.relation);
  const relation = Number.isInteger(relationRaw) && relationRaw >= 0 && relationRaw <= 4
    ? relationRaw
    : null;

  const tsRaw = Number(raw.ts);
  const ts = Number.isFinite(tsRaw) && tsRaw > 0 ? Math.round(tsRaw) : Date.now();

  return Object.freeze({
    surface,
    kind,
    venue,
    who: String(raw.who ?? '').trim(),
    relation,
    text: String(raw.text ?? ''),
    context: raw.context && typeof raw.context === 'object' && !Array.isArray(raw.context)
      ? Object.freeze({ ...raw.context })
      : Object.freeze({}),
    ts,
  });
}

/** 便捷构造：等价于 normalizeEnvelope，语义更直白。 */
export function makeEnvelope(partial) {
  return normalizeEnvelope(partial);
}

function decisionSources(out) {
  const list = [];
  if (out.affect) list.push('affect');
  if (out.meta?.visibleCount !== out.meta?.recordCount) list.push('venue-gate');
  if (Array.isArray(out.schemas) && out.schemas.length) list.push('schema');
  if (Array.isArray(out.liking) && out.liking.length) list.push('liking');
  if (out.prediction) list.push('predict-affect');
  return list;
}

/**
 * 决策入口：信封 + 只读记忆卡 → 只读决策结果。
 *
 * 纯函数、零 IO：card 由调用方（宿主）读好传进来；本函数不读盘、不写盘、不发网络。
 * config 关着时也会返回结构完整的对象（meta.disabled=true），**不抛异常**——
 * 因为「常开」意味着调用方永远拿得到一份可读的答复，而不是需要 try/catch 的分支。
 *
 * @param {object} envelope  normalizeEnvelope 的产物（或原始对象，会自动收敛）
 * @param {object} options   { card?: {records, schemas}, config?: object }
 * @returns {object} 只读决策结果 {contractVersion, terminalVersion, envelope, …queryCore 字段}
 */
export function decide(envelope, { card = null, config = {} } = {}) {
  const env = normalizeEnvelope(envelope);
  const out = queryCore({
    message: env.text,
    context: {
      venue: env.venue,
      relation: env.relation,
      who: env.who,
      surface: env.surface,
      kind: env.kind,
      ...env.context,
    },
    card,
    config,
  });
  return {
    contractVersion: CORE_CONTRACT_VERSION,
    terminalVersion: CORE_TERMINAL_VERSION,
    envelope: env,
    affect: out.affect,
    memories: out.memories,
    schemas: out.schemas,
    prediction: out.prediction,
    decision: out.decision,
    liking: out.liking,
    // [localpatch:emotion-reactivation] 宿主在 envelope.context.mood 里给了当前心境（V_cur）时，
    // 这里会带上「想起之后被拽到哪儿」：{applied, before, after, delta, count}。
    // 只读结果，不落盘——要不要把 after 写回 mood.json 由宿主自己决定。
    reactivation: out.reactivation ?? null,
    meta: { ...out.meta, decisionSource: decisionSources(out) },
  };
}

/** 契约禁止出现在只读服务上的名字（写通道 / 状态泄漏）。 */
export const FORBIDDEN_SERVICE_KEYS = Object.freeze([
  'writeMemory', 'setConfig', 'save', 'write', 'delete', 'remove', 'set',
  'setState', 'rawState', 'state', 'records', 'card', 'memory',
]);

/**
 * 只读服务工厂：这是 `ctx.provide('coreecho', …)` 暴露出去的东西。
 *
 * 宿主通过 readCard / readConfig 注入「怎么拿到只读快照」；契约本身不碰盘。
 * 返回值被冻结，且**不含任何写通道**——这是 P3「其他插件对 core 只读不改」的机制保证，
 * 不是口头约定（见 FORBIDDEN_SERVICE_KEYS 与 test-core-contract.mjs 的断言）。
 *
 * @param {object} deps
 * @param {() => (object|null)} deps.readCard   读记忆卡只读快照（宿主实现）
 * @param {() => object}        [deps.readConfig] 读终端配置（宿主实现，默认空配置）
 * @param {(msg:string) => void} [deps.log]
 */
export function createCoreService({ readCard = () => null, readConfig = () => ({}), log = () => {} } = {}) {
  if (typeof readCard !== 'function') {
    fail('service.readCard-invalid', 'readCard 必须是函数', '传入 () => 记忆卡只读快照');
  }
  if (typeof readConfig !== 'function') {
    fail('service.readConfig-invalid', 'readConfig 必须是函数', '传入 () => 终端配置');
  }

  const service = {
    version: CORE_CONTRACT_VERSION,
    terminal: {
      /** 唯一决策入口。任何表面 / 子插件都走这里。 */
      decide(envelope) {
        let card = null;
        let config = {};
        try {
          card = readCard();
          config = readConfig();
        } catch (error) {
          // 读快照失败要看得见（AGENTS §1.7），但不炸掉调用方：退化成「关着的终端」答复
          log(`[core-contract] 读只读快照失败：${error?.message ?? error}`);
          return decide(envelope, { card: null, config: {} });
        }
        return decide(envelope, { card, config });
      },
      /** 只暴露「终端能不能用」，不泄漏配置细节。 */
      status() {
        const cfg = normalizeCoreTerminalConfig(readConfig());
        return Object.freeze({
          contractVersion: CORE_CONTRACT_VERSION,
          terminalVersion: CORE_TERMINAL_VERSION,
          enabled: cfg.enabled === true,
        });
      },
    },
    /** 契约自述：给设置页 / 诊断用。 */
    describe() {
      return Object.freeze({
        contractVersion: CORE_CONTRACT_VERSION,
        terminalVersion: CORE_TERMINAL_VERSION,
        surfaces: [...CORE_SURFACES],
        venues: [...CORE_VENUES],
        kinds: [...CORE_KINDS],
        readOnly: true,
      });
    },
  };

  // 连子树一起冻结：否则消费方可以把 service.terminal.decide 换掉，
  // 「只读」就只剩一句口头约定（P3 要的是机制，不是自觉）。
  Object.freeze(service.terminal);
  return Object.freeze(service);
}

/**
 * 自检：证明一个 Service 没有写通道（测试与宿主启动时都可用）。
 * @returns {{ok:boolean, offenders:string[]}}
 */
export function assertReadOnlyService(service) {
  const offenders = [];
  if (!service || typeof service !== 'object') {
    return { ok: false, offenders: ['<not-an-object>'] };
  }
  for (const key of Object.keys(service)) {
    if (FORBIDDEN_SERVICE_KEYS.includes(key)) offenders.push(key);
  }
  // 终端子树同样不许出现写通道
  const terminal = service.terminal;
  if (terminal && typeof terminal === 'object') {
    for (const key of Object.keys(terminal)) {
      if (FORBIDDEN_SERVICE_KEYS.includes(key)) offenders.push(`terminal.${key}`);
    }
  }
  return { ok: offenders.length === 0, offenders };
}
