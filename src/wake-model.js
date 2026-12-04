/**
 * wake-model.js — 「醒/睡」LLM 决策的两路模型（本地小模型 + DSH 云模型）。
 *
 * 背景（用户 2026-12-04）：wakeDecision 之前写死 `http://127.0.0.1:11434` + 一个 27B 模型名，
 * 而 11434 上根本没有生成模型（只有 11435 的 bge-m3 embedding），本地实际在跑的是
 * llama-server 18901（qwen2.5-1.5b-instruct-q4_k_m）。所以这项能力一直「代码在、开不起来」。
 *
 * 现在两路并列，按顺序试：
 *   1. 本地小模型（llama.cpp / ollama 的 OpenAI 兼容口）—— 便宜、快，够判「醒/不醒」；
 *   2. DSH 云模型（从 ~/.dsh/profiles/<name>/cordis.patch.yml 现读的 provider/model + 凭据），
 *      本地没起来 / 超时 / 吐不出东西时兜底。
 *
 * 与 src/bridge/llm-line.js 的分工：那边是「给别人用的通用纯文本补全」（有窗口配额/冷却），
 * 这边只服务唤醒门控一次判定，需要**确定性低延迟**（短超时、少 token、不排配额），
 * 混用会让一次唤醒被 quota 影响。两边失败语义一致：失败不抛给主链路，只交给调用方兜底。
 *
 * 零 import：providers / 凭据 / fetch / joinChatEndpoint 全部注入（与 core-line / llm-line 同范式）。
 */

export const WAKE_MODEL_VERSION = 1;

/** 本机既有约定：18901 是 llama-server 的 OpenAI 兼容口（见 src/gist.js 的 DEFAULT_GIST_CONFIG）。 */
export const DEFAULT_LOCAL_ENDPOINT = 'http://127.0.0.1:18901/v1/chat/completions';
export const DEFAULT_LOCAL_MODEL = 'qwen2.5-1.5b';

const DEFAULTS = Object.freeze({
  localTimeoutMs: 8000,     // 1.5B 实测 1.5s；8s 足够慢机器，又不至于把唤醒拖住
  cloudTimeoutMs: 12000,
  maxTokens: 24,            // 只要一个字（醒 / 不醒）
  temperature: 0,
  // 云一路最多试几家：本地挂掉时才走这里，一家 12s 超时，不能把候选表全试一遍
  // （DSH 供应商配置里动辄几十个模型，全试 = 一次唤醒卡十分钟）。
  maxCloudCandidates: 3,
});

function clampInt(value, min, max, fallback) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function text(value, fallback = '') {
  const s = String(value ?? '').trim();
  return s || fallback;
}

function truthy(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

/**
 * 归一化 config.socialV2.wakeDecision：
 *   { enabled, shadow, system,
 *     local: { enabled, endpoint, model, timeoutMs },
 *     cloud: { enabled, provider, model, timeoutMs } }
 * 兼容旧写法：顶层的 endpoint / model 当作「本地那一路」。
 */
export function normalizeWakeModelConfig(input = {}) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const localRaw = raw.local && typeof raw.local === 'object' && !Array.isArray(raw.local) ? raw.local : {};
  const cloudRaw = raw.cloud && typeof raw.cloud === 'object' && !Array.isArray(raw.cloud) ? raw.cloud : {};
  // 旧配置：顶层 endpoint/model 与 hardcode 默认都指向本地
  const legacyEndpoint = text(raw.endpoint);
  const legacyModel = text(raw.model);
  const localEnabled = truthy(localRaw.enabled, true);
  return {
    enabled: raw.enabled === true,
    shadow: raw.shadow !== false,
    system: text(raw.system),
    local: {
      enabled: localEnabled,
      endpoint: text(localRaw.endpoint, legacyEndpoint || DEFAULT_LOCAL_ENDPOINT),
      model: text(localRaw.model, legacyModel || DEFAULT_LOCAL_MODEL),
      timeoutMs: clampInt(localRaw.timeoutMs, 1000, 60000, DEFAULTS.localTimeoutMs),
    },
    cloud: {
      enabled: truthy(cloudRaw.enabled, true),
      provider: text(cloudRaw.provider),
      model: text(cloudRaw.model),
      timeoutMs: clampInt(cloudRaw.timeoutMs, 1000, 60000, DEFAULTS.cloudTimeoutMs),
      maxCandidates: clampInt(cloudRaw.maxCandidates, 1, 8, DEFAULTS.maxCloudCandidates),
    },
  };
}

/**
 * 把 DSH 供应商配置（src/vision-providers.js 的 loadProviders 输出）变成「能吃文字」的候选。
 * 不看 input 里有没有 image —— 纯文本补全所有对话模型都行。
 * 顺序：配置里点名的 provider/model → 同家第一个可用模型 → 其余家（保持配置顺序）。
 */
export function planCloudCandidates({ config, providers, preferred, credentialValue, joinChatEndpoint } = {}) {
  const cfg = config && typeof config === 'object' ? config : {};
  const cloud = cfg.cloud ?? {};
  const list = Array.isArray(providers) ? providers.filter((p) => p && p.id) : [];
  const skipped = [];
  const keyOf = (provider) => {
    const name = text(provider?.apiKeyEnv);
    if (!name) return '';
    try { return text(credentialValue ? credentialValue(name) : ''); } catch { return ''; }
  };
  const endpointOf = (provider) => {
    try { return text(joinChatEndpoint ? joinChatEndpoint(provider?.baseURL) : provider?.baseURL); } catch { return ''; }
  };
  // 云一路默认跟着「对话当前模型」走（与看图同一套取舍）：config 里没点名就用 preferred，
  // 也就是 config.json 的 dsh.provider/dsh.model 或 ensureChatModel 选中的那家。
  const prefer = preferred && typeof preferred === 'object' ? preferred : {};
  const wantProvider = text(cloud.provider, text(prefer.provider));
  const wantModel = text(cloud.model, text(prefer.model));

  const ordered = [];
  const push = (p) => { if (p && !ordered.includes(p)) ordered.push(p); };
  push(list.find((p) => p.id === wantProvider) || null);
  for (const p of list) push(p);

  const out = [];
  const seen = new Set();
  const take = (provider, model) => {
    const name = provider.id + '/' + model.id;
    if (seen.has(name)) return;
    seen.add(name);
    const endpoint = endpointOf(provider);
    if (!endpoint) { skipped.push({ name, reason: 'no-base-url' }); return; }
    const key = keyOf(provider);
    if (!key) { skipped.push({ name, reason: 'no-key' }); return; }
    out.push({
      lane: 'cloud',
      name,
      provider: provider.id,
      endpoint,
      model: model.id,
      key,
      timeoutMs: text(cloud.timeoutMs) ? Number(cloud.timeoutMs) : DEFAULTS.cloudTimeoutMs,
      headers: provider.headers && typeof provider.headers === 'object' ? { ...provider.headers } : {},
      // DSH 侧模型目录里 model.name 是给人看的，请求体要用 id。
      preferred: provider.id === wantProvider && model.id === wantModel,
    });
  };

  if (wantProvider) {
    const provider = list.find((p) => p.id === wantProvider);
    if (provider) {
      const models = Array.isArray(provider.models) ? provider.models : [];
      const wanted = models.find((m) => m && m.id === wantModel);
      if (wanted) take(provider, wanted);
      else if (wantModel) skipped.push({ name: wantProvider + '/' + wantModel, reason: 'model-not-in-provider' });
      for (const m of models) take(provider, m);
    } else {
      skipped.push({ name: wantProvider + '/' + (wantModel || '*'), reason: 'unknown-provider' });
    }
  }
  for (const provider of ordered) {
    for (const m of Array.isArray(provider.models) ? provider.models : []) take(provider, m);
  }
  const max = clampInt(cloud.maxCandidates, 1, 8, DEFAULTS.maxCloudCandidates);
  if (out.length > max) {
    skipped.push({ name: 'cloud+', reason: 'over-cap:' + (out.length - max) });
  }
  return { candidates: out.slice(0, max), skipped };
}

/** 按顺序排好「这一次判定要试哪些落点」：本地 → 云。 */
export function planWakeCandidates(opts = {}) {
  const config = normalizeWakeModelConfig(opts.config);
  const lanes = [];
  if (config.local.enabled && config.local.endpoint && config.local.model) {
    lanes.push({
      lane: 'local',
      name: config.local.model,
      endpoint: config.local.endpoint,
      model: config.local.model,
      key: '',
      headers: {},
      timeoutMs: config.local.timeoutMs,
      preferred: true,
    });
  }
  if (config.cloud.enabled) {
    const plan = planCloudCandidates({
      config,
      providers: opts.providers,
      preferred: opts.preferred,
      credentialValue: opts.credentialValue,
      joinChatEndpoint: opts.joinChatEndpoint,
    });
    lanes.push(...plan.candidates);
    return { lanes, skipped: plan.skipped, config };
  }
  return { lanes, skipped: [], config };
}

/** 一个落点 → complete({system,text}) => Promise<string>（失败 throw，交给下一路）。 */
export function buildLaneComplete(candidate, { fetchImpl = null, maxTokens = DEFAULTS.maxTokens, temperature = DEFAULTS.temperature } = {}) {
  const fetcher = typeof fetchImpl === 'function' ? fetchImpl : (typeof globalThis !== 'undefined' ? globalThis.fetch : null);
  const cand = candidate && typeof candidate === 'object' ? candidate : {};
  return async function complete({ system = '', text: body = '' } = {}) {
    if (typeof fetcher !== 'function') throw new Error('缺少 fetch');
    const messages = [];
    if (String(system ?? '').trim()) messages.push({ role: 'system', content: String(system) });
    messages.push({ role: 'user', content: String(body ?? '') });
    const headers = { 'content-type': 'application/json', ...(cand.headers ?? {}) };
    if (cand.key) headers.authorization = 'Bearer ' + cand.key;
    const res = await fetcher(cand.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cand.model,
        messages,
        max_tokens: maxTokens,
        temperature,
        stream: false,
      }),
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(clampInt(cand.timeoutMs, 1000, 60000, DEFAULTS.localTimeoutMs))
        : undefined,
    });
    if (!res || res.ok !== true) throw new Error(cand.lane + '/' + cand.name + ' HTTP ' + (res?.status ?? 'unknown'));
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    const out = data?.choices?.[0]?.message?.content;
    if (typeof out !== 'string' || !out.trim()) throw new Error(cand.lane + '/' + cand.name + ' 返回空');
    return out;
  };
}

/**
 * 两路合一：返回的 complete 依次试各落点，成功即返回；全失败时 throw（decideWake 会接住）。
 * complete.lastLane 记录这一次实际是谁答的，供日志区分「本地判的 / 云判的」。
 */
export function buildWakeComplete(opts = {}) {
  const plan = planWakeCandidates(opts);
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : null;
  const completes = plan.lanes.map((candidate) => ({ candidate, run: buildLaneComplete(candidate, { fetchImpl }) }));
  const errors = [];
  async function complete(args = {}) {
    errors.length = 0;
    for (const lane of completes) {
      try {
        const out = await lane.run(args);
        complete.lastLane = lane.candidate.lane + '/' + lane.candidate.name;
        complete.lastError = '';
        return out;
      } catch (error) {
        errors.push(String(error?.message || error || '未知错误').slice(0, 160));
      }
    }
    complete.lastLane = '';
    complete.lastError = errors.join(' | ');
    throw new Error('全部落点失败：' + complete.lastError);
  }
  complete.lastLane = '';
  complete.lastError = '';
  complete.describe = () => ({
    version: WAKE_MODEL_VERSION,
    lanes: plan.lanes.map((c) => ({ lane: c.lane, name: c.name, endpoint: c.endpoint, model: c.model, hasKey: Boolean(c.key) })),
    skipped: plan.skipped,
  });
  return complete;
}
