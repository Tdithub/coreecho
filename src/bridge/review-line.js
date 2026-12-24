// [localpatch:review-wiring] 设计稿 W3：把两个「有模块、没调用方」的对话工程模块接到 llm-line 上。
//
// 接线前的事实：src/persona-review.js 与 src/context-continuity.js 从 2026-12-01 落地起就只有纯函数 +
// 单测、**没有任何调用方**。原因是桥接里原先没有「纯文本补全」这条通路（只有视觉调用），
// 两处都缺 { complete } / { summarize } 注入点。W1 的 llm-line 补上了通路，这里补上调用方。
//
// 三条红线（写字比写码重要）：
//   1. **绝不自动跑**。角色卡审阅只由显式 HTTP 请求触发；唤醒、维护、心跳都不许调这里。
//   2. **默认只发一小节**。角色卡是用户的私人设定，默认外发范围限「价值立场/价值观/立场」小节；
//      要发整份卡片必须调用方显式给 scope:'full' + confirm:true，缺一个就拒绝（不是警告）。
//   3. **只回结果，不落盘**。审阅结果不写记忆卡、不改立场、不进提示词——候选只是推测。
//      日志只记长度与状态，绝不记卡片正文或引文。
//
// 为什么不塞进 bridge.js：bridge 顶层 import 会被 VM harness 整段删掉（靠 context 注入），
// 新建的工厂按 core-line / cognition-line / llm-line 的老办法单开一个文件，harness 里 ...reviewLineModule。
import { reviewPersona } from '../persona-review.js?rev=20261224-v51-correction-note-retry';
import { compressContextAsync, createContextArchive, appendContextTurn } from '../context-continuity.js?rev=20261224-v51-correction-note-retry';
import { personaStanceSection } from '../stance.js?rev=20261224-v51-correction-note-retry';

export const REVIEW_LINE_VERSION = 1;
/** 与 persona-review 的 MAX_TEXT 对齐；这里再做一次是因为「不发超长文本」也属于本条链路的红线。 */
export const REVIEW_MAX_CARD_CHARS = 30000;
export const REVIEW_MAX_TURNS = 200;

const clip = (v, n) => String(v ?? '').slice(0, n);

/**
 * @param {object} deps
 * @param {{complete:Function, completeJson:Function, available:Function, describe?:Function}} deps.llmLine 注入点（src/bridge/llm-line.js）
 * @param {Function} [deps.log] 控制台日志
 * @param {Function} [deps.appendBridgeLog] 桥接日志（只写长度/状态，不写正文）
 */
export function createReviewLine(deps = {}) {
  const {
    llmLine = null,
    log = () => {},
    appendBridgeLog = () => {},
  } = deps;

  let reviews = 0;
  let compressions = 0;
  let refused = 0;

  function note(line) {
    try { appendBridgeLog(line); } catch {}
    try { log(line); } catch {}
  }

  function modelReady() {
    try { return !!(llmLine && typeof llmLine.available === 'function' && llmLine.available()); } catch { return false; }
  }
  function modelInfo() {
    try { return typeof llmLine?.describe === 'function' ? llmLine.describe() : null; } catch { return null; }
  }

  /**
   * 角色卡审阅。默认范围 = 「价值立场」小节。
   * @param {{text?: string, scope?: 'stance'|'full', confirm?: boolean}} [opts]
   */
  async function reviewPersonaCard(opts = {}) {
    const scope = opts.scope === 'full' ? 'full' : 'stance';
    const source = String(opts.text ?? '');
    if (!source.trim()) {
      return { ok: false, code: 'no-source', hint: '没有可审阅的角色卡文本' };
    }
    if (source.length > REVIEW_MAX_CARD_CHARS) {
      refused += 1;
      return { ok: false, code: 'too-long', hint: `角色卡超过 ${REVIEW_MAX_CARD_CHARS} 字，先自己删减再审阅` };
    }
    if (scope === 'full' && opts.confirm !== true) {
      // 这一条是「默认只发小节」的机械保证：没显式确认就不发整份卡片。
      refused += 1;
      return {
        ok: false,
        code: 'confirm-required',
        hint: '整份角色卡会离开本机，必须同时给 scope:"full" 与 confirm:true；不发就把 scope 留空（只发价值立场小节）',
      };
    }
    const payload = scope === 'full' ? source : personaStanceSection(source);
    if (!payload.trim()) {
      refused += 1;
      return {
        ok: false,
        code: 'no-stance-section',
        hint: '卡片里没有「价值立场 / 价值观 / 立场」小节，默认不外发；确认要发整份就 scope:"full" + confirm:true',
      };
    }
    if (!modelReady()) {
      return { ok: false, code: 'model-unavailable', hint: '没有可用的纯文本模型（memoryCard.llm.enabled 或凭据缺失）', model: modelInfo() };
    }

    let result;
    try {
      result = await reviewPersona(payload, {
        complete: ({ system, text }) => llmLine.complete({ system, text, tag: 'persona-review' }),
      });
    } catch (error) {
      // reviewPersona 内部已兜 model-error；能漏到这里说明是注入点自己炸了。
      note('[review] 角色卡审阅异常：' + clip(error?.message || error, 120));
      return { ok: false, code: 'model-error', hint: '审阅链路异常，已放弃本次（不影响主链路）', model: modelInfo() };
    }
    reviews += 1;
    note(`[review] 角色卡审阅 scope=${scope} chars=${payload.length} status=${result.status} candidates=${result.candidates?.length ?? 0} tensions=${result.tensions?.length ?? 0} rejected=${result.rejected ?? 0}`);
    return {
      ok: result.status === 'ok',
      code: result.status === 'ok' ? 'ok' : result.status,
      scope,
      chars: payload.length,
      cardChars: source.length,
      result,
      model: modelInfo(),
    };
  }

  /**
   * 上下文压缩（可还原）。turns 是调用方给的近期原文，本函数不持久化任何东西。
   * @param {{turns?: Array<{role?:string,text?:string}>, sessionKey?: string}} [opts]
   */
  async function compressTurns(opts = {}) {
    const turns = Array.isArray(opts.turns) ? opts.turns.slice(-REVIEW_MAX_TURNS) : [];
    if (!turns.length) return { ok: false, code: 'no-turns', hint: 'turns 为空，没有可压缩的上下文' };
    if (!turns.some((t) => typeof t?.text === 'string' && t.text.trim())) {
      return { ok: false, code: 'no-turns', hint: 'turns 里没有正文' };
    }
    if (!modelReady()) {
      return { ok: false, code: 'model-unavailable', hint: '没有可用的纯文本模型（memoryCard.llm.enabled 或凭据缺失）', model: modelInfo() };
    }
    let archive = createContextArchive({ sessionKey: clip(opts.sessionKey, 120) });
    for (const turn of turns) {
      archive = appendContextTurn(archive, { role: turn?.role, text: turn?.text, channel: 'review-line', scope: 'shared' });
    }
    let result;
    try {
      result = await compressContextAsync(archive, {
        // 同步槽位故意不给：compressContext 是同步调用方，塞 async 只会静默拿到 Promise。
        summarize: (payload) => llmLine.completeJson({ system: payload.system, text: JSON.stringify(payload.turns), tag: 'context-compress' }),
      });
    } catch (error) {
      note('[review] 上下文压缩异常：' + clip(error?.message || error, 120));
      return { ok: false, code: 'model-error', hint: '压缩链路异常，已放弃本次（原文不受影响）', model: modelInfo() };
    }
    compressions += 1;
    const checked = result.checked ?? null;
    note(`[review] 上下文压缩 turns=${turns.length} status=${result.status} quotes=${checked?.quotes?.length ?? 0} dropped=${checked?.droppedQuotes ?? 0}`);
    return {
      ok: result.status === 'ok',
      code: result.status === 'ok' ? 'ok' : result.status,
      status: result.status,
      turnCount: turns.length,
      checked,
      // 原文永远可还原：摘要只是附加物，接口里连 archive 都只回摘要部分，避免调用方把它当存储。
      summary: { journal: checked?.journal ?? null, intent: checked?.intent ?? null, quotes: checked?.quotes ?? [] },
      model: modelInfo(),
    };
  }

  function stats() {
    return { version: REVIEW_LINE_VERSION, reviews, compressions, refused, modelReady: modelReady() };
  }

  return Object.freeze({ reviewPersonaCard, compressTurns, stats });
}
