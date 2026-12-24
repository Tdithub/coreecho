/**
 * 记忆自主权的两支笔（P0-3c）：`keep_memory` / `letgo_memory`。
 *
 * 为什么要给她工具而不是替她决定：降档现在是「先挂起提议、她表态或超时才落档」
 * （core/memory-card.js refreshMemoryStages，2026-12-08 用户拍板）。挂起之后得有人能说
 * 「这条留着」或「放了吧」——桥接侧的攒批提问只能在 QQ 里等主人回话（见 src/bridge/stage-pending.js），
 * 她自己读记忆、回想一件事时也需要能直接表态。这两个工具就是那条路。
 *
 * 接线：registerOptionalTools({ ... , registerMemoryAgency })；配置 `memoryCard.agency.enabled`
 * 显式打开（默认关——写自己记忆的权限不该是默认给的）。execute 同进程直调
 * `applyMemoryCardAction`（plugins/coreecho/lib/memory-card.js），不走 HTTP、不用令牌。
 *
 * 失败必须可见（AGENTS.md §1.7）：返回 `{ok:false, code, error, hint}` 并抛给模型，
 * 模型看得见「哪条没成、下一步该干什么」，而不是静默成功。
 */
import { applyMemoryCardAction } from '../../coreecho/lib/memory-card.js?rev=20261224-v51-correction-note-retry';

const KEEP_DESCRIPTION =
  '留住一条记忆：她不想让这件事变模糊时用。留着之后它不会再往下掉层，沉默计时归零；'
  + '如果它已经沉到短时记忆，会被带回想起。id 从记忆清单/掉档提示里拿。';

const LETGO_DESCRIPTION =
  '放下一条记忆：她主动决定不再惦记这件事时用。'
  + 'mode=down（默认）降一档并压低权重、以后少被想起；suppress 压抑（留底但不再主动出现）；'
  + 'archive 真忘（归档到全量档案，不再进衰减卡）。';

const KEEP_PARAMETERS = {
  type: 'object',
  properties: {
    id: { type: 'string', description: '记忆 id（从记忆清单/掉档提示里拿）' },
    boost: { type: 'number', description: '权重加多少，默认 1（范围 0–5）' },
  },
  required: ['id'],
};

const LETGO_PARAMETERS = {
  type: 'object',
  properties: {
    id: { type: 'string', description: '记忆 id' },
    mode: { type: 'string', enum: ['down', 'suppress', 'archive'], description: '怎么放下，默认 down' },
  },
  required: ['id'],
};

function render(_args, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return [{ type: 'text', text }];
}

/** 把 applyMemoryCardAction 的失败结果变成模型看得懂的错误（带 code + hint）。 */
function fail(out) {
  const error = new Error(String(out?.error ?? out?.hint ?? '记忆操作失败'));
  error.code = String(out?.code ?? 'MEMORY_ACTION_FAILED');
  if (out?.hint) error.hint = String(out.hint);
  return error;
}

/**
 * 注册记忆自主权的两个工具。
 * @param {object} ctx coreecho 插件 ctx
 * @param {object} opts { enabled, log, config }
 * @returns {() => void} 同步 disposer
 */
export function registerMemoryAgency(ctx, { enabled, log, config } = {}) {
  if (enabled !== true) return () => {};
  const tools = ctx?.get?.('tools');
  if (!tools) {
    log?.('[memory-agency] 未找到 tools 服务，记忆自主权两支笔未注册');
    return () => {};
  }

  const disposers = [];
  const registered = [];
  const register = (tool) => {
    try {
      const dispose = tools.register(tool);
      if (typeof dispose === 'function') disposers.push(dispose);
      registered.push(tool.name);
    } catch (error) {
      log?.(`[memory-agency] ${tool.name} 注册失败：${error?.message ?? error}`);
    }
  };

  register({
    name: 'keep_memory',
    description: KEEP_DESCRIPTION,
    parameters: KEEP_PARAMETERS,
    output: { schema: {}, render },
    async execute(args = {}) {
      const out = await applyMemoryCardAction('keep', {
        id: String(args.id ?? ''),
        boost: Number(args.boost) || 1,
      }, { config });
      if (!out?.ok) throw fail(out);
      log?.(`[memory-agency] keep ${args.id} → W=${out.kept?.weight ?? '?'} stage=${out.kept?.stage ?? '?'}`);
      return {
        ok: true,
        id: String(args.id ?? ''),
        stage: out.kept?.stage ?? null,
        weight: out.kept?.weight ?? null,
      };
    },
  });

  register({
    name: 'letgo_memory',
    description: LETGO_DESCRIPTION,
    parameters: LETGO_PARAMETERS,
    output: { schema: {}, render },
    async execute(args = {}) {
      const out = await applyMemoryCardAction('let-go', {
        id: String(args.id ?? ''),
        mode: String(args.mode ?? 'down'),
      }, { config });
      if (!out?.ok) throw fail(out);
      log?.(`[memory-agency] let-go ${args.id} mode=${args.mode ?? 'down'} → stage=${out.letGo?.stage ?? '?'}`);
      return {
        ok: true,
        id: String(args.id ?? ''),
        stage: out.letGo?.stage ?? null,
      };
    },
  });

  log?.(`[memory-agency] 已注册 ${registered.join(' / ')}（她自己的记忆笔）`);

  return () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose(); } catch {}
    }
  };
}
