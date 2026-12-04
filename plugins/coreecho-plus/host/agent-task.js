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
import { assistant } from '../../../src/agent-loop.js?rev=20261204-v13';
import { TOOL_NAMES } from '../../../src/agent-toolbox.js?rev=20261204-v13';
import { buildLocalComplete, discoverLocalModels, localModelsDir } from '../../../src/local-models.js?rev=20261204-v13';
import { activeMemoryPaths } from '../../../src/character-persona.js?rev=20261204-v13';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const DESCRIPTION =
  '把一件需要动手的事完整做掉（读文件、查网页、跑命令…）：给它一句清楚的委托，'
  + '它会自己挑工具、串多步、最后回一段结果。适合「帮我查/帮我看看/帮我改」这类要动工具的活；'
  + '只是想说句话、或者要记住什么，不要用它。';

const PARAMETERS = {
  type: 'object',
  properties: {
    request: { type: 'string', description: '要它做的事，一句话说清目标（必要时带上文件路径、链接）' },
  },
  required: ['request'],
};

function render(_args, value) {
  if (typeof value === 'string') return [{ type: 'text', text: value }];
  const summary = value && typeof value.summary === 'string' ? value.summary : JSON.stringify(value);
  return [{ type: 'text', text: summary }];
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

      let out;
      try {
        out = await assistant({
          request,
          purpose: 'answer',
          complete: resolved.complete,
          tools,
          maxSteps,
          allowedLevels,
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
