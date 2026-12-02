// surface/contract.js · 表面适配器契约（Phase 3 第一块砖）
//
// 设计稿 `docs/CORE-CENTRIC-ARCHITECTURE.md` §3 的目标架构：QQ / B站 / 桌宠 是
// **附属外部插件**，它们只做三件事——
//   ① 从脑线读事件（入站）② 调终端拿决策（只读契约 §5）③ 自己执行动作（发消息/点赞/评论…）
// 判断、记忆、权重、情绪一概不许在表面里。
//
// 所以这份契约不是「又一个抽象层」，它是**边界的两条硬线**：
//   - 表面不许持有核心写通道（FORBIDDEN_KEYS）：记忆卡、配置、状态都只有宿主/核心能写。
//   - 表面与核心之间只走 Envelope（`src/core-contract.js`）与只读 verdict，
//     这意味着一份表面适配器可以脱离 DSH、脱离 QQ、脱离 B站 单测。
//
// 守卫：`scripts/test-surface-contract.mjs`（静态边界 + 契约归一 + 流水线端到端）。

export const SURFACE_CONTRACT_VERSION = '1.0.0';

/**
 * 表面**可以**做的动作。刻意是封闭枚举：新动作要改这份表，改表就要过测试。
 *   send_text / send_image —— 发一条文字 / 一张图（QQ、桌宠）
 *   reply —— 带引用的回复
 *   like / comment / follow / danmaku —— B站 的常规互动
 *   ask_owner / wait —— 把决定权交回主人（不执行任何外部动作）
 */
export const SURFACE_ACTION_TYPES = Object.freeze([
  'send_text',
  'send_image',
  'reply',
  'like',
  'comment',
  'follow',
  'danmaku',
  'ask_owner',
  'wait',
]);

/** 一次 pump 里最多处理几个事件（防「脑线一次吐 3 天积压」把表面打爆）。 */
export const SURFACE_MAX_EVENTS = 20;

/**
 * 表面**绝不**该拿到的名字。这条表的意义不是技术上的不可能（JS 里总能绕过），
 * 而是：一旦有人把核心写通道塞进表面适配器，`assertSurfaceAdapter` 会当场拒绝，
 * 而不是等三个月后「为什么记忆卡被表面改了两份」来查。
 */
export const SURFACE_FORBIDDEN_KEYS = Object.freeze([
  'writeMemory',
  'writeRecords',
  'saveCard',
  'saveMemoryCardOutputs',
  'maintainMemoryCard',
  'refreshForgetting',
  'refreshIntrusion',
  'setConfig',
  'setRecords',
  'setMood',
  'applyMoodValence',
]);

export class SurfaceContractError extends Error {
  constructor(code, error, hint = '') {
    super(error);
    this.name = 'SurfaceContractError';
    this.code = code;
    this.error = error;
    this.hint = hint;
  }
}

function fail(code, error, hint = '') {
  throw new SurfaceContractError(code, error, hint);
}

/**
 * 收敛一个表面动作。缺执行所需信息时**明确拒绝**，不猜：
 *   - 动作类型必须在 SURFACE_ACTION_TYPES 里
 *   - 动作必须带 surface（谁造的）；否则下游执行器无从判断该用哪把钥匙
 *   - 除 `wait` / `ask_owner` / `like` / `follow` 外，其余动作必须带 `target`
 */
export function normalizeAction(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const type = String(raw.type ?? '').trim();
  if (!SURFACE_ACTION_TYPES.includes(type)) {
    fail(
      'action.type-invalid',
      `未知表面动作：${type || '(空)'}`,
      `可用：${SURFACE_ACTION_TYPES.join(' / ')}`,
    );
  }
  const surface = String(raw.surface ?? '').trim();
  if (!surface) {
    fail('action.surface-missing', '动作没有标 surface', '适配器造动作时必须写明发生在哪个表面');
  }
  const target = String(raw.target ?? '').trim();
  const needsTarget = !['wait', 'ask_owner', 'like', 'follow'].includes(type);
  if (needsTarget && !target) {
    fail('action.target-missing', `${type} 缺少 target`, '发消息要有群号/用户号；评论要有视频号');
  }
  return Object.freeze({
    type,
    surface,
    target,
    text: String(raw.text ?? ''),
    // meta 只用来带「引用哪条消息」这类执行参数；不许放核心状态
    meta: raw.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta)
      ? Object.freeze({ ...raw.meta })
      : Object.freeze({}),
  });
}

/**
 * 校验一份表面适配器。要求三件（少一件就不算适配器）：
 *   id        合法表面名（qq / bili / pet / ext:<id>，与 CORE_SURFACES 同一套）
 *   envelope  把一条脑线事件变成 Envelope 补丁（纯函数）
 *   plan      把只读 verdict 变成动作数组（纯函数，不许自己判断「该不该说」以外的策略）
 *   execute   真执行；拿不到外部能力时自己返回 ok:false + code + hint（不许静默失败）
 */
export function assertSurfaceAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    fail('adapter.missing', '没有表面适配器', 'createSurfaceRuntime({ adapter })');
  }
  const id = String(adapter.id ?? '').trim();
  if (!id) fail('adapter.id-missing', '适配器没有 id', 'id 用 qq / bili / pet / ext:<id>');
  for (const fn of ['envelope', 'plan', 'execute']) {
    if (typeof adapter[fn] !== 'function') {
      fail(`adapter.${fn}-missing`, `适配器 ${id} 缺少 ${fn}()`, `${fn} 必须是纯函数/执行函数`);
    }
  }
  const leaked = SURFACE_FORBIDDEN_KEYS.filter((k) => k in adapter);
  if (leaked.length) {
    fail(
      'adapter.forbidden-keys',
      `适配器 ${id} 持有核心写通道：${leaked.join(', ')}`,
      '表面只读不写：记忆卡/配置/心境的写者只能是宿主或核心',
    );
  }
  return Object.freeze({
    id,
    version: SURFACE_CONTRACT_VERSION,
    envelope: adapter.envelope,
    plan: adapter.plan,
    execute: adapter.execute,
  });
}