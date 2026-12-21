/**
 * [localpatch:vision-providers] 看图用哪个模型，跟着 DSH 的供应商配置走，不写死。
 *
 * 为什么要有这个文件（2026-12-03）：
 * src/bridge.js 里原先钉着三家常量候选（dashscope qwen3-vl-plus / a6api 的 gpt-6.1-sol、
 * gpt-6.1-terra），候选里的 keyVar 是 DODO_API_KEY。后来 DSH 的供应商换成 api.ideastead.com
 * （apiKeyEnv GPT_API_KEY），常量表没跟着动，于是：
 *   - dashscope 的 DASHSCOPE_API_KEY 是短期令牌，过期后 401；
 *   - dodo 两家的 DODO_API_KEY 在 ~/.dsh/.credentials.yaml 里根本不存在，循环里第一行
 *     `if (!key) continue` 就跳过了 —— 日志里连“尝试过”的痕迹都没有；
 *   ⇒ 每张图都“三个供应商全失败”，而且失败原因与配置无关，纯属常量表腐烂。
 *
 * 做法：把 DSH 自己的供应商配置读出来（~/.dsh/profiles/<name>/cordis.patch.yml 的
 * providers 段，以及各 bundle 自带 patch 的 providers 段），据此生成候选：
 *   1. 对话当前选用的 provider/model（DSH 里声明 input 含 image 才可用）；
 *   2. 同一家其它声明了 image 的模型；
 *   3. 其它家声明了 image 的模型（按配置文件里的顺序）。
 * key 一律按 provider 的 apiKeyEnv 从 ~/.dsh/.credentials.yaml 取（进程环境变量兜底）。
 * 配置改了不用改代码：文件 mtime 变了就重建候选（bridge 侧做缓存）。
 */

import fs from 'node:fs';
import path from 'node:path';

export const VISION_PROVIDERS_VERSION = 1;
/** 一次最多试几家：候选太多时每张图都要等满超时，不如早点走文字兜底。 */
export const MAX_DESCRIBE_CANDIDATES = 4;

/** 把 "https://api.x.com/v1" 补成 chat/completions；已经带全的路径原样返回。 */
export function joinChatEndpoint(baseURL) {
  const base = String(baseURL || '').trim();
  if (!base) return '';
  if (/\/chat\/completions\/?$/i.test(base)) return base.replace(/\/+$/, '');
  return base.replace(/\/+$/, '') + '/chat/completions';
}

function indentOf(line) {
  const match = /^( *)/.exec(line);
  return match ? match[1].length : 0;
}

function scalar(value) {
  return String(value || '').trim().replace(/^["']|["']$/g, '');
}

/**
 * 解析 cordis patch 里的 providers 段。只认 DSH 这套缩进结构，不当通用 YAML 用：
 *
 *   providers:
 *     gpt:
 *       apiKeyEnv: GPT_API_KEY
 *       api: openai-completions
 *       baseURL: https://api.ideastead.com/v1
 *       models:
 *         - id: gpt-6.1-sol
 *           input:
 *             - text
 *             - image
 *
 * 没写 input 的模型按「不吃图」处理（DSH 侧也是这个默认：未声明 = 只收文字）。
 */
export function parseProviderConfig(text) {
  const providers = [];
  const lines = String(text || '').split(/\r?\n/);
  const stack = []; // { name: 'models' | 'input' | 'headers', indent }
  let providersIndent = -1;
  let providerIndent = -1;
  let current = null;
  let currentModel = null;

  const flush = () => {
    if (current && current.id) providers.push(current);
    current = null;
    currentModel = null;
    providerIndent = -1;
    stack.length = 0;
  };
  const top = () => stack[stack.length - 1] || null;

  for (const raw of lines) {
    if (!raw || !raw.trim()) continue;
    const trimmed = raw.trimStart();
    if (trimmed.startsWith('#')) continue;
    const indent = indentOf(raw);

    if (/^providers:\s*$/.test(trimmed)) { flush(); providersIndent = indent; continue; }
    if (providersIndent < 0) continue;
    if (indent <= providersIndent) { flush(); providersIndent = -1; continue; }

    while (top() && indent <= top().indent) stack.pop();

    const providerMatch = /^([A-Za-z0-9_.@-]+):\s*$/.exec(trimmed);
    if (providerMatch && (providerIndent < 0 || indent === providerIndent)) {
      flush();
      providerIndent = indent;
      current = { id: providerMatch[1], apiKeyEnv: '', baseURL: '', api: '', displayName: '', headers: {}, models: [] };
      continue;
    }
    if (!current || indent <= providerIndent) continue;

    const section = top();
    if (section && section.name === 'input') {
      const value = scalar(trimmed.replace(/^-\s*/, ''));
      if (currentModel && value) {
        currentModel.inputs.push(value.toLowerCase());
        if (/image|vision/i.test(value)) currentModel.image = true;
      }
      continue;
    }
    if (section && section.name === 'headers') {
      const header = /^([^:]+):\s*(.*)$/.exec(trimmed);
      if (header) current.headers[header[1].trim()] = scalar(header[2]);
      continue;
    }
    if (section && section.name === 'models') {
      const idMatch = /^-\s*id:\s*(.+)$/.exec(trimmed);
      if (idMatch && indent > section.indent) {
        currentModel = { id: scalar(idMatch[1]), name: '', image: false, inputs: [] };
        current.models.push(currentModel);
        continue;
      }
      if (!currentModel) continue;
      const field = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(trimmed);
      if (!field) continue;
      const key = field[1];
      const value = field[2];
      if (key === 'name' && value) currentModel.name = scalar(value);
      else if (key === 'input') {
        if (/image|vision/i.test(value)) currentModel.image = true;
        if (!value) stack.push({ name: 'input', indent });
      }
      continue;
    }

    const field = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(trimmed);
    if (!field) continue;
    const key = field[1];
    const value = field[2];
    if (key === 'models' && !value) { stack.push({ name: 'models', indent }); continue; }
    if (key === 'headers' && !value) { stack.push({ name: 'headers', indent }); continue; }
    if (key === 'apiKeyEnv') current.apiKeyEnv = scalar(value);
    else if (key === 'baseURL') current.baseURL = scalar(value);
    else if (key === 'api') current.api = scalar(value);
    else if (key === 'displayName') current.displayName = scalar(value);
  }
  flush();
  return providers.filter((p) => p.apiKeyEnv || p.baseURL || p.models.length);
}

/** 把多份 patch 的 providers 合并：后读到的同 id 覆盖先读到的。 */
export function mergeProviders(...lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const provider of Array.isArray(list) ? list : []) {
      if (!provider || !provider.id) continue;
      byId.set(provider.id, provider);
    }
  }
  return [...byId.values()];
}

/**
 * 找 profile 目录：profile 参数 > DSH_PROFILE > 自动挑。
 * 自动挑时优先选确实声明了 providers 的 profile：~/.dsh/profiles 下常同时有 acp/tui
 * 这类只有最小 patch 的壳 profile，按目录名先撞上的往往是壳，读不到任何 provider。
 * 2026-12-21 的事故：桥接进程没带 DSH_PROFILE 时选到了 acp，providers 为空，
 * 看图退回旧常量 dashscope，而它的 DASHSCOPE_API_KEY 已过期 → 每张图都 HTTP 401。
 * 一个 profile 都没有（或指定/兜底的目录都没有 cordis.patch.yml）时返回空串。
 */
export function findProfileDir({ dshHome, profile = '' } = {}) {
  const root = path.join(String(dshHome || ''), 'profiles');
  let names = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch { return ''; }
  const patchOf = (name) => path.join(root, name, 'cordis.patch.yml');
  const hasPatch = (name) => { try { return fs.existsSync(patchOf(name)); } catch { return false; } };
  const wanted = String(profile || process.env.DSH_PROFILE || '').trim();
  if (wanted && hasPatch(wanted)) return path.join(root, wanted);
  const candidates = names.filter(hasPatch);
  if (!candidates.length) return '';
  for (const name of candidates) {
    try {
      if (parseProviderConfig(fs.readFileSync(patchOf(name), 'utf8')).length > 0) return path.join(root, name);
    } catch {}
  }
  return path.join(root, candidates[0]);
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** profile 里 package.json 的 dsh.profile.bundles 各自带的 patch 文件（找不到就跳过）。 */
export function bundlePatchFiles(profileDir) {
  const pkg = readJsonFile(path.join(profileDir, 'package.json'));
  const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : [];
  const out = [];
  for (const name of bundles) {
    const dir = path.join(profileDir, 'node_modules', String(name));
    const manifest = readJsonFile(path.join(dir, 'package.json'));
    const declared = manifest?.dsh?.bundle?.patch;
    // bundle 的 patch 字段可能是一个路径，也可能是路径数组
    const patches = (Array.isArray(declared) ? declared : [declared]).filter((p) => typeof p === 'string' && p.trim());
    for (const patch of patches) {
      const file = path.resolve(dir, patch);
      try { if (fs.existsSync(file)) out.push(file); } catch {}
    }
  }
  return out;
}

/** 读 profile 下所有 provider 定义（cordis.patch.yml + bundle patch）。 */
export function loadProviders(profileDir) {
  if (!profileDir) return [];
  const lists = [];
  try { lists.push(parseProviderConfig(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'))); } catch {}
  for (const file of bundlePatchFiles(profileDir)) {
    try { lists.push(parseProviderConfig(fs.readFileSync(file, 'utf8'))); } catch {}
  }
  return mergeProviders(...lists);
}

function looksLikeImageModel(model) {
  return Boolean(model && (model.image === true || (Array.isArray(model.inputs) && model.inputs.some((m) => /image|vision/i.test(m)))));
}

/**
 * 生成看图候选：preferred（对话当前模型）优先，其次同家其它能吃图的模型，最后其它家。
 * credentialValue(name) 由调用方注入（bridge 里读 ~/.dsh/.credentials.yaml）。
 */
export function planDescribeCandidates({ providers, preferred, credentialValue, env = {}, maxCandidates = MAX_DESCRIBE_CANDIDATES, onDegradation = null } = {}) {
  const list = Array.isArray(providers) ? providers.filter(Boolean) : [];
  const skipped = [];
  const wantProvider = String(preferred?.provider || '').trim();
  const wantModel = String(preferred?.model || '').trim();
  const keyOf = (provider) => {
    const name = String(provider?.apiKeyEnv || '').trim();
    if (!name) return '';
    let key = '';
    try { key = String(credentialValue ? credentialValue(name) : '').trim(); } catch { key = ''; }
    if (!key) key = String((env || {})[name] || '').trim();
    return key;
  };
  const wantedProvider = list.find((p) => p.id === wantProvider) || null;
  if (wantProvider && !wantedProvider) skipped.push({ name: wantProvider + '/' + (wantModel || '*'), reason: 'unknown-provider' });

  const ordered = [];
  const pushProvider = (provider) => { if (provider && !ordered.includes(provider)) ordered.push(provider); };
  pushProvider(wantedProvider);
  for (const provider of list) pushProvider(provider);

  const candidates = [];
  const seen = new Set();
  const attempted = new Set();
  const take = (provider, model, { timeoutMs } = {}) => {
    const name = provider.id + '/' + model.id;
    // 同一家模型可能被两轮摸到（preferred 那轮 + 同家遍历那轮）：只处理一次，
    // 否则 skipped 里会出现重复条目（「没有 baseURL」会被记三遍）。
    if (attempted.has(name)) return false;
    attempted.add(name);
    if (seen.has(name)) return false;
    if (!looksLikeImageModel(model)) { skipped.push({ name, reason: 'not-image' }); return false; }
    const endpoint = joinChatEndpoint(provider.baseURL);
    if (!endpoint) { skipped.push({ name, reason: 'no-base-url' }); return false; }
    const key = keyOf(provider);
    if (!key) { skipped.push({ name, reason: 'no-key' }); return false; }
    seen.add(name);
    const isPreferred = provider.id === wantProvider && model.id === wantModel;
    candidates.push({
      name,
      provider: provider.id,
      model: model.id,
      endpoint,
      key,
      timeoutMs: timeoutMs || (isPreferred ? 30000 : 45000),
      preferred: isPreferred,
      headers: provider.headers && typeof provider.headers === 'object' ? { ...provider.headers } : {},
    });
    return true;
  };

  if (wantedProvider) {
    const model = wantedProvider.models.find((m) => m.id === wantModel);
    if (model) take(wantedProvider, model, { timeoutMs: 30000 });
    else if (wantModel) skipped.push({ name: wantProvider + '/' + wantModel, reason: 'model-not-in-provider' });
    for (const model of wantedProvider.models) {
      if (candidates.length >= maxCandidates) break;
      take(wantedProvider, model);
    }
  }
  for (const provider of ordered) {
    if (candidates.length >= maxCandidates) break;
    for (const model of provider.models) take(provider, model);
  }
  // 两个遍历都在够数时 break，所以这里不会真有溢出的候选；
  // 但仍留一次裁剪，防止调用方传了奇怪的 maxCandidates。
  const result = { candidates: candidates.slice(0, Math.max(1, maxCandidates)), skipped };
  // [localpatch:degradation-log] 静默降级可观测：preferred（对话当前模型）没能看图 → 记降级。
  // 以前悄悄退到别的模型，日志看不出；现在回调 onDegradation 让宿主记进 degradation-log。
  if (typeof onDegradation === 'function' && wantModel) {
    const prefSkipped = skipped.find((s) => s.name === `${wantProvider}/${wantModel}`);
    if (prefSkipped) {
      try {
        onDegradation({ kind: 'vision-follows-conversation-model', detail: `看图目标 ${wantProvider}/${wantModel} 不可用（${prefSkipped.reason}），退回其它模型` });
      } catch {}
    }
  }
  return result;
}
