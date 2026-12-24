/**
 * 记忆纠正的入口（第四支笔）：`correct_memory` / `recall_correction`。
 *
 * 为什么要有（她本人原话，2026-12-10）：
 *   「我记错了得有条回头的路。别错了就错了，翻都翻不出来，
 *    那就等于记了个假的还当真。」
 *
 * 与另外三支笔的分工：
 *   keep_memory      她想留着     → W +1、沉默钟归零
 *   letgo_memory     她想放下     → 沉量子 / 压抑 / 归档
 *   （盘点）         她想看看     → stageInventory
 *   correct_memory   她发现记错了 → **原文不动**（证据）+ 可信度下降 + 正确说法另存一条
 *
 * 为什么不是 letgo：放手只是不再想起，内容仍然是假的；
 * 删掉更糟——连「我当时记错了什么」都没了。纠正是第三种。
 *
 * 接线：registerOptionalTools({ ..., registerMemoryCorrection })；
 * 配置走 `memoryCard.agency.enabled`（写自己记忆的权限，与 keep/letgo 同一把钥匙，
 * 不另开开关——多一个开关就多一处会被忘记打开的地方）。
 * execute 同进程直调 applyMemoryCardAction，不走 HTTP、不用令牌。
 *
 * 失败必须可见（PITFALLS #168「降级可以，静默不行」）：返回 {ok:false, code, error, hint}。
 */
import { applyMemoryCardAction } from '../../coreecho/lib/memory-card.js?rev=20261224-v51-correction-note-retry';

const CORRECT_DESCRIPTION =
  '改正一条记错的记忆：原文会留下（以后能翻回来），但它会被标成"这条我当时记错了"、可信度降低；'
  + '同时把你说的正确说法单独存成一条新记忆，以后正常被想起。'
  + 'note=哪里错了（一句话即可），text=正确说法（可选，但强烈建议填）。id 从记忆清单里拿。';

const RECALL_DESCRIPTION =
  '翻一条记忆的纠正史：看它原来写的是什么、我后来改成了什么、什么时候改的。'
  + '怀疑自己记错、想核对原话时用。';

/** tools.register 要求的渲染器：把 execute 的返回值变成一条文本给模型看。 */
function render(_args, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return [{ type: 'text', text }];
}

export function registerMemoryCorrection(ctx, { enabled, log, config, apply = applyMemoryCardAction } = {}) {
  if (enabled !== true) {
    log?.('[memory-correction] 未开启（memoryCard.agency.enabled 不是 true），跳过注册');
    return { registered: 0 };
  }
  // [localpatch:inject-fix] 2026-12-11：以前是 `ctx?.registerTool ?? ctx?.register`——直接摸属性。
  //   宿主 ctx 是「没声明 inject 就抛」的容器代理，于是每天都在插件日志里
  //   `[memory-correction] 注册失败： cannot get property "registerTool" without inject`，
  //   第四支笔从来没真正注册上（keep/letgo 正常，因为它们走 ctx.get('tools')）。
  //   统一改成容器取服务，和 memory-agency / diary / notes 一个写法（PITFALLS #168：降级可以，静默不行）。
  const tools = ctx?.get?.('tools');
  if (!tools || typeof tools.register !== 'function') {
    log?.('[memory-correction] 未找到 tools 服务，第四支笔未注册');
    return { registered: 0 };
  }
  const register = (tool) => {
    try {
      const dispose = tools.register(tool);
      return dispose;
    } catch (error) {
      // [localpatch:output-contract] 2026-12-11：tools.register 要求每个工具声明
      //   output:{schema,render}，漏了会整条抛 `must declare output { schema, render, presentationMeta? }`。
      //   注册失败必须可见（AGENTS.md §1.7），不能吞。
      log?.(`[memory-correction] ${tool?.name ?? '?'} 注册失败：${error?.message ?? error}`);
      return undefined;
    }
  };

  const run = async (action, payload) => apply(action, payload, { config });

  register({
    name: 'correct_memory',
    description: CORRECT_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要改正的记忆 id' },
        note: { type: 'string', description: '哪里记错了（一句话）' },
        text: { type: 'string', description: '正确说法（可选，建议填）' },
      },
      required: ['id'],
    },
    output: { schema: {}, render },
    async execute(args = {}) {
      const id = String(args.id ?? '').trim();
      if (!id) return { ok: false, code: 'MISSING_ID', error: '缺少记忆 id', hint: '从记忆清单里拿 id 再来' };
      const note = String(args.note ?? '').trim();
      const text = String(args.text ?? '').trim();
      if (!note && !text) {
        return {
          ok: false, code: 'CORRECTION_EMPTY', error: '纠正必须说清哪里错了或正确说法是什么',
          hint: '至少填 note（哪里错了）或 text（正确说法）',
        };
      }
      const res = await run('correct', { id, note, text });
      if (!res?.ok) {
        return res ?? { ok: false, code: 'CORRECT_FAILED', error: '纠正失败', hint: '看桥接日志' };
      }
      const c = res.outcome?.correction ?? {};
      const already = c.reason === 'already-corrected';
      log?.(`[memory-correction] ${already ? '已处理，本次未新增' : '已纠正'} ${id}：可信度 ${c.beforeConfidence ?? '?'} → ${c.afterConfidence ?? '?'}`
        + `${!already && c.revisionId ? `；正确说法另存 ${c.revisionId}` : ''}`);
      return {
        ok: true,
        id,
        note,
        confidence: { before: c.beforeConfidence, after: c.afterConfidence },
        revisionId: c.revisionId || null,
        message: already
          ? '已处理，本次未新增'
          : (c.revisionId ? '记住了：这条标成我记错了，正确说法另外存了一条' : '记住了：这条标成我记错了（没给正确说法，只留了说明）'),
      };
    },
  });

  register({
    name: 'recall_correction',
    description: RECALL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: '要回看的记忆 id' } },
      required: ['id'],
    },
    output: { schema: {}, render },
    async execute(args = {}) {
      const id = String(args.id ?? '').trim();
      if (!id) return { ok: false, code: 'MISSING_ID', error: '缺少记忆 id', hint: '从记忆清单里拿 id 再来' };
      const res = await run('corrections', { id });
      if (!res?.ok) return res ?? { ok: false, code: 'RECALL_FAILED', error: '读取失败', hint: '看桥接日志' };
      const c = res.outcome?.corrections ?? {};
      return {
        ok: true,
        id,
        original: c.original ?? null,
        correctedAt: c.correctedAt ?? 0,
        corrections: Array.isArray(c.corrections) ? c.corrections : [],
        message: (c.corrections?.length ?? 0)
          ? `这条改过 ${c.corrections.length} 次，原文还在`
          : '这条没改过',
      };
    },
  });

  log?.('[memory-correction] 已注册 correct_memory / recall_correction（第四支笔）');
  return { registered: 2 };
}
