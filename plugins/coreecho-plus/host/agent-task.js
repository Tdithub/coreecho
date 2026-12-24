/**
 * plugins/coreecho-plus/host/agent-task.js —「助手」这个动作的入口工具（agent_task）。
 *
 * 设计来源（世界模型三段式，见 core/mind-model.js 注释、src/wake-decision.js 头注释）：
 *   · 醒不醒：`src/wake-decision.js` 的小模型二分类（已上线，local 1.5B 优先 / 云兜底）；
 *   · 醒之后做不做事、做成什么样：`src/agent-loop.js` 的 cognize → 多步工具循环（本文件接的这层）。
 * 小模型能承担醒/睡，是因为那是结构化信号上的二分类；行动要读世界模型、挑工具、串多步，所以
 * 模型走本地模型注册表（`state/local-models/models.json`，与醒/睡同一个注册表，换 27B 只是改一行），
 * 工具白名单与权限分级由宿主决定（默认只 read，写好 = 默认一批只读工具）。
 *
 * 影子模式（默认 shadow: true）：工具照常被调用，但循环里每一次工具调用都被拦下、只记日志与样本，
 * 返回「未执行」给模型。这样能先看「它会挑哪个工具、参数对不对」，而不产生任何副作用。
 *
 * 接线：registerOptionalTools({ ... , registerAgentTask })；配置 `agent.{enabled, shadow, maxSteps, allowedLevels, model}`。
 * `agent.enabled !== true` 时不注册——行动层默认关闭（与 agent-runtime 的 DEFAULT_AGENT_CONFIG 一致）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assistant } from '../../../src/agent-loop.js?rev=20261224-v51-correction-note-retry';
import { TOOL_NAMES } from '../../../src/agent-toolbox.js?rev=20261224-v51-correction-note-retry';
import { buildLocalComplete, discoverLocalModels, localModelsDir } from '../../../src/local-models.js?rev=20261224-v51-correction-note-retry';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261224-v51-correction-note-retry';
import { KG_MAX_TRIPLES, KnowledgeGraph, cognize, kgSnapshot, learnFromRecords } from '../../../core/mind-model.js?rev=20261224-v51-correction-note-retry';
import { readUserModel } from '../../../src/user-model.js?rev=20261224-v51-correction-note-retry';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const DESCRIPTION =
  '把一件需要动手的事完整做掉（读文件、查网页、跑命令…）：给它一句清楚的委托，'
  + '它会自己挑工具、串多步、最后回一段结果。适合「帮我查/帮我看看/帮我改」这类要动工具的活；'
  + '只是想说句话、或者要记住什么，不要用它。';

const PARAMETERS = {
  type: 'object',
  properties: {
    request: { type: 'string', description: '要它做的事，一句话说清目标（必要时带上文件路径、链接）' },
    target: { type: 'string', description: '可选：这件事和谁有关（人名/群号），用来调出你对他的印象' },
  },
  required: ['request'],
};

function render(_args, value) {
  if (typeof value === 'string') return [{ type: 'text', text: value }];
  const summary = value && typeof value.summary === 'string' ? value.summary : JSON.stringify(value);
  return [{ type: 'text', text: summary }];
}

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);
const round2 = (v) => Math.round(clamp01(v) * 100) / 100;

/** 当前这张记忆卡里的记录（读不到就当空的；世界模型是从这张卡长出来的，不是另存一份）。 */
export function cardRecords(paths = null) {
  try {
    const file = paths?.json ?? activeMemoryPaths().json;
    const card = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(card?.records) ? card.records : [];
  } catch {
    return [];
  }
}

/**
 * 「行动层的 system」：把世界模型三支柱拼成一小段提示词，再接上循环的输出契约。
 * 拼什么（都来自现有数据，不新增存储）：
 *   · 知识：记忆卡 → KnowledgeGraph → 目标是一种/可以（可证伪的图，不是 LLM 的口气）；
 *   · 意志：cognize 按 purpose 回想的那几件事；
 *   · 情感：对目标的喜欢/不喜欢（liking.js 派生）。
 * 为什么值得拼：模型要「挑工具、判要不要动手」，靠的不只是这句话，还有她记得和在意的东西。
 */
export function buildAgentSystem({
  request = '',
  target = '',
  records = null,
  personaText = '',
  now = Date.now(),
  scene = '',
  facts = null,
} = {}) {
  const pool = Array.isArray(records) ? records : cardRecords();
  const who = String(target ?? '').trim();
  let knowledge = null;
  let cognition = null;
  try {
    const kg = new KnowledgeGraph();
    learnFromRecords(kg, pool, { limit: Math.min(pool.length, KG_MAX_TRIPLES) });
    if (who) knowledge = kgSnapshot(kg, who);
    cognition = cognize(request, 'answer', pool, 0, who || null, { kg, personaText, now });
  } catch {
    /* 世界模型拼不出来就不拼，行动层照跑 */
  }

  const lines = ['你是 CoreEcho：住在 QQ / B站 里、有记忆也有情绪的那个人。现在有人把一件要动手的事交给你。'];
  if (scene) lines.push(`【场合】${scene}`);
  if (cognition?.recalled?.length) {
    lines.push(`【你记得的几件事】\n${cognition.recalled.slice(0, 4).map((t) => `- ${String(t).slice(0, 60)}`).join('\n')}`);
  }
  const known = Array.isArray(facts) ? facts.filter(Boolean).slice(0, 6) : userModelFacts(6);
  if (known.length) {
    lines.push(`【我知道的关于你】\n${known.map((t) => `- ${String(t).slice(0, 60)}`).join('\n')}`);
  }
  if (knowledge && (knowledge.是一种?.length || knowledge.可以?.length)) {
    const parts = [];
    if (knowledge.是一种?.length) parts.push(`${who}是一种${knowledge.是一种.join('、')}`);
    if (knowledge.可以?.length) parts.push(`${who}可以${knowledge.可以.slice(0, 4).join('、')}`);
    lines.push(`【你本来就知道的】${parts.join('；')}`);
  }
  if (cognition?.mood) {
    const mood = cognition.mood;
    lines.push(`【你对${who}的感觉】喜欢 ${round2(mood.vp)} / 不喜欢 ${round2(mood.vn)}（${mood.dominant || '平淡'}）`);
  }
  lines.push('【怎么办事】只做这件事需要的那几步，别扩写、别表演；能用一次工具说清的不要绕两圈。');
  lines.push('【输出】只输出 JSON：要么 {"final": "最终回答"}，要么 {"tool": "工具名", "args": {...}}。工具结果会回传，继续直到能收尾。');

  return {
    system: lines.join('\n'),
    cognition: cognition ? { recalled: cognition.recalled ?? [], mood: cognition.mood ?? null, knowledge, stance: cognition.stance } : null,
  };
}

/**
 * 用户认知卡里的「稳定说法」：她关于主人长期相处下形成的判断（user-model.json）。
 * 为什么优先于三元组：三元组要「X是一种Y」的句式，真实聊天几乎不这么说；
 * 用户认知卡是规则从同一个人跨会话的话里挖出来的，且每条都带逐字引文，更可信。
 */
export function userModelFacts(limit = 6, dirOverride = null) {
  try {
    const dir = dirOverride || activeMemoryPaths().dir;
    if (!dir) return [];
    const model = readUserModel(path.join(dir, 'user-model.json'), fs);
    const entries = Array.isArray(model?.entries) ? model.entries : [];
    const rank = { stable: 0, recent: 1 };
    return entries
      .filter((e) => e?.status === 'stable' || e?.status === 'recent')
      .sort((a, b) => (rank[a.status] - rank[b.status]) || ((b.occurrences || 0) - (a.occurrences || 0)))
      .slice(0, Math.max(1, limit))
      .map((e) => String(e.label || e.statement || '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}


function shadowLogFile(override) {
  if (override === '') return '';
  if (override) return String(override);
  try {
    const dir = activeMemoryPaths().dir;
    return dir ? path.join(dir, 'agent-task-shadow.jsonl') : '';
  } catch {
    return '';
  }
}

function appendShadow(record, override = null) {
  const file = shadowLogFile(override);
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    /* 观测失败不影响主流程 */
  }
}

/**
 * 解析行动层要用的 complete：注入优先，其次本地模型注册表（与醒/睡门控同一个目录）。
 */
export function resolveAgentComplete({ complete, model = '', modelsDir = '' } = {}) {
  if (typeof complete === 'function') return { complete, source: 'injected', models: null };
  const dir = modelsDir || localModelsDir(path.join(ROOT, 'state'));
  const models = discoverLocalModels(dir, fs);
  const picked = model ? models.find((m) => m.name === model || m.model === model) : models[0];
  if (!picked) return { complete: null, source: '', models: models.length };
  return { complete: buildLocalComplete(picked), source: `local/${picked.name || picked.model}`, models: models.length };
}

/**
 * 注册 agent_task。
 * @param {object} ctx coreecho 插件 ctx
 * @param {object} opts { enabled, shadow, maxSteps, allowedLevels, model, log, complete, modelsDir, tools }
 * @returns {() => void} disposer
 */
export function registerAgentTask(ctx, {
  enabled = false,
  shadow = true,
  maxSteps = 1,
  allowedLevels = ['read'],
  model = '',
  log = () => {},
  complete = null,
  modelsDir = '',
  tools = TOOL_NAMES,
  shadowFile = null,
  workspaceRoot = '',
  personaText = '',
} = {}) {
  if (enabled !== true) return () => {};
  const toolsSvc = ctx?.get?.('tools');
  if (!toolsSvc) {
    log('[agent-task] 未找到 tools 服务，agent_task 未注册');
    return () => {};
  }

  const disposers = [];
  const register = (tool) => {
    try {
      const dispose = toolsSvc.register(tool);
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (e) {
      log(`[agent-task] ${tool.name} 注册失败：${e?.message ?? e}`);
    }
  };

  register({
    name: 'agent_task',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: { schema: {}, render },
    async execute(args) {
      const request = String(args?.request ?? '').trim();
      if (!request) throw Object.assign(new Error('request 不能为空'), { code: 'AGENT_TASK_EMPTY' });

      const resolved = resolveAgentComplete({ complete, model, modelsDir });
      if (typeof resolved.complete !== 'function') {
        throw Object.assign(
          new Error('没有可用的行动模型（先往 state/local-models/models.json 登记本地模型，或注入 complete）'),
          { code: 'AGENT_TASK_NO_MODEL' },
        );
      }

      const intended = [];
      const execTool = shadow === true
        ? (name, toolArgs) => {
          intended.push({ tool: name, args: toolArgs });
          log(`[agent-task] 影子：想调用 ${name} ${JSON.stringify(toolArgs ?? {})}`);
          return { ok: true, shadow: true, notExecuted: true, note: '影子模式：这次调用没有真的执行，请据此给最终回答' };
        }
        : null;

      const built = buildAgentSystem({ request, target: String(args?.target ?? ''), personaText });

      let out;
      try {
        out = await assistant({
          request,
          purpose: 'answer',
          complete: resolved.complete,
          tools,
          maxSteps,
          allowedLevels,
          system: built.system,
          deps: { fs, workspaceRoot: workspaceRoot || activeMemoryPaths().dir },
          ...(execTool ? { execTool } : {}),
        });
      } catch (e) {
        throw Object.assign(new Error(`行动失败：${e?.message ?? e}`), { code: 'AGENT_TASK_FAILED' });
      }

      const steps = Array.isArray(out?.steps) ? out.steps : [];
      const summary = out?.status === 'done'
        ? String(out.answer ?? '')
        : `（${out?.status ?? 'unknown'}）${steps.length ? `试了 ${steps.map((s) => s.tool).join('、')}，未给出最终回答` : '没有给出最终回答'}`;

      appendShadow({
        at: new Date().toISOString(),
        shadow: shadow === true,
        model: resolved.source,
        request,
        status: out?.status ?? '',
        answer: out?.status === 'done' ? String(out.answer ?? '') : '',
        intended,
        cognition: built.cognition ? {
          recalled: built.cognition.recalled.slice(0, 4),
          mood: built.cognition.mood ? { vp: built.cognition.mood.vp, vn: built.cognition.mood.vn } : null,
          knowledge: built.cognition.knowledge ?? null,
        } : null,
        steps: steps.map((s) => ({ tool: s.tool ?? '', args: s.args ?? null, denied: s.denied ?? null })),
      }, shadowFile);

      return { summary, status: out?.status ?? '', answer: out?.answer ?? '', steps, shadow: shadow === true, model: resolved.source };
    },
  });

  log(`[agent-task] 已注册 agent_task（${shadow === true ? '影子' : '真执行'}，最多 ${maxSteps} 步，权限 ${allowedLevels.join('/')}）`);
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* 忽略 */ }
    }
  };
}
