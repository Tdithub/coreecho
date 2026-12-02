// [localpatch:bridge-llm-line] 统一的「纯文本模型调用」注入点（设计稿 P0-3）。
//
// 为什么要有它：persona-review / context-continuity / mind-model.llmExtract / 知识图抽取
// 四件事都卡在同一个缺口——桥接里只有视觉调用（describeImageForModel），没有纯文本 complete。
// 各自去写一份 fetch + 凭据 + 冷却，会长出四套不一样的失败语义。
//
// 切法与 src/bridge/cognition-line.js、core-line.js 同一范式：模块零 import、零全局读取，
// 凭据来源 / fetch / 配置 / 日志全部构造时注入。bridge.js 只留一行构造。
//
// 失败语义（照着认知线踩出来的规矩来）：
//   · 任何失败都返回 null，绝不抛给调用方——这是「附加能力」，不能弄坏主链路；
//   · 失败日志 60s 只记一条（否则每轮都刷同一句）；
//   · 401/402/403 是「重试也没用」，进 30 分钟冷却；5xx / 429 留着重试；
//   · 每窗口（默认 10 分钟）最多 N 次调用（默认 6），防止一次唤醒里被四个调用方轮番打；
//   · 单次 20s 超时（可配），超时当失败，不重试——重试会翻倍等待。
//
// 不是 core：这里有权重之外的 I/O。core 只做纯计算，所以它留在 src/bridge/。

export const LLM_LINE_VERSION = 1;

// 候选顺序即优先级：dodo 是桥接与 DSH 默认模型都在用的同一条上游（config.dsh.provider），
// 出问题最容易一眼看出来；dashscope 做第二道保险。
export const LLM_CANDIDATES = Object.freeze([
  { name: 'dodo-sol', endpoint: 'https://api.a6api.vip/v1/chat/completions', model: 'gpt-6.1-sol', keyVar: 'DODO_API_KEY' },
  { name: 'dashscope', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen-plus', keyVar: 'DASHSCOPE_API_KEY' },
]);

const DEFAULTS = Object.freeze({
  maxPerWindow: 6,
  windowMs: 10 * 60 * 1000,
  timeoutMs: 20_000,
  maxTokens: 800,
  cooldownMs: 30 * 60 * 1000,
  failLogGapMs: 60_000,
  temperature: 0,
});

function clampInt(value, min, max, fallback) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clip(value, max) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(0, max) : text;
}

/** 去掉模型爱加的 ```json 围栏与前后废话，只留最外层对象/数组。解析失败返回 null。 */
export function parseJsonLoose(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  const fence = /^```(?:json|JSON)?\s*([\s\S]*?)```\s*$/.exec(text);
  if (fence) text = fence[1].trim();
  try { return JSON.parse(text); } catch { /* 继续尝试截取 */ }
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  const end = text.lastIndexOf(close);
  if (end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

/**
 * @param {object} deps 全部由 bridge.js 注入（VM harness 靠 context 注入同名导出）
 * @param {Function} [deps.log] 桥接当前日志函数
 * @param {Function} [deps.appendBridgeLog] 写桥接日志文件
 * @param {Function} [deps.readUnifiedMemorySettings] 读 memoryCard.llm 配置
 * @param {Function} [deps.credentialValue] 按环境变量名取凭据（bridge 里已有同名函数）
 * @param {Function} [deps.fetchImpl] 便于测试注入
 * @param {Function} [deps.now] 便于测试注入时钟
 * @returns {{complete: Function, completeJson: Function, available: Function, describe: Function, stats: Function}}
 */
export function createLlmLine(deps = {}) {
  const {
    log = () => {},
    appendBridgeLog = () => {},
    readUnifiedMemorySettings = () => ({}),
    credentialValue = () => '',
    fetchImpl = null,
    now = () => Date.now(),
  } = deps;

  const cooling = new Map();      // provider -> until
  const windowCalls = [];         // 时间戳
  let failAt = 0;                 // 失败日志节流
  let calls = 0;
  let failures = 0;

  function readConfig() {
    let raw = {};
    try { raw = readUnifiedMemorySettings()?.memoryCard?.llm ?? {}; } catch { raw = {}; }
    if (!raw || typeof raw !== 'object') raw = {};
    return {
      enabled: raw.enabled !== false,
      maxPerWindow: clampInt(raw.maxPerWindow, 0, 200, DEFAULTS.maxPerWindow),
      windowMs: clampInt(raw.windowMs, 1000, 24 * 60 * 60 * 1000, DEFAULTS.windowMs),
      timeoutMs: clampInt(raw.timeoutMs, 1000, 60_000, DEFAULTS.timeoutMs),
      maxTokens: clampInt(raw.maxTokens, 64, 4000, DEFAULTS.maxTokens),
      temperature: Number.isFinite(Number(raw.temperature)) ? Number(raw.temperature) : DEFAULTS.temperature,
    };
  }

  function candidates() {
    let custom = null;
    try { custom = readUnifiedMemorySettings()?.memoryCard?.llm?.candidates; } catch { custom = null; }
    if (!Array.isArray(custom) || !custom.length) return LLM_CANDIDATES;
    const clean = custom
      .filter((c) => c && typeof c === 'object' && c.endpoint && c.model)
      .map((c) => ({ name: String(c.name ?? c.model), endpoint: String(c.endpoint), model: String(c.model), keyVar: String(c.keyVar ?? '') }));
    return clean.length ? clean : LLM_CANDIDATES;
  }

  function noteFailure(message) {
    const at = now();
    if (at - failAt < DEFAULTS.failLogGapMs) return;
    failAt = at;
    try { appendBridgeLog(message); } catch {}
    try { log(message); } catch {}
  }

  function available() {
    if (!readConfig().enabled) return false;
    return candidates().some((c) => {
      try { return Boolean(c.keyVar && credentialValue(c.keyVar)); } catch { return false; }
    });
  }

  /**
   * 一次纯文本补全。失败一律返回 null（绝不抛）。
   * @param {{system?: string, text?: string, messages?: Array<object>, maxTokens?: number, timeoutMs?: number, tag?: string}} [opts]
   * @returns {Promise<string|null>}
   */
  async function complete(opts = {}) {
    const cfg = readConfig();
    if (!cfg.enabled) return null;
    const system = String(opts.system ?? '').trim();
    const text = String(opts.text ?? '').trim();
    let messages = Array.isArray(opts.messages) ? opts.messages.filter((m) => m && m.role) : null;
    if (!messages) {
      if (!text) { noteFailure('[llm-line] 空请求（没有 text 也没有 messages），已跳过'); return null; }
      messages = system ? [{ role: 'system', content: system }, { role: 'user', content: text }] : [{ role: 'user', content: text }];
    }
    // 窗口配额：先清过期，再判上限。满了就安静返回 null（配额是保护，不是错误）。
    const at = now();
    while (windowCalls.length && at - windowCalls[0] > cfg.windowMs) windowCalls.shift();
    if (windowCalls.length >= cfg.maxPerWindow) {
      noteFailure('[llm-line] 本窗口调用配额已满（' + cfg.maxPerWindow + ' 次），本次跳过');
      return null;
    }
    const fetcher = fetchImpl || globalThis.fetch;
    if (typeof fetcher !== 'function') { noteFailure('[llm-line] 当前环境没有 fetch，无法调用模型'); return null; }
    const timeoutMs = clampInt(opts.timeoutMs, 1000, 60_000, cfg.timeoutMs);
    const maxTokens = clampInt(opts.maxTokens, 64, 4000, cfg.maxTokens);
    const tag = clip(opts.tag, 40) || 'llm';

    for (const cand of candidates()) {
      let key = '';
      try { key = String(cand.keyVar ? credentialValue(cand.keyVar) : '').trim(); } catch { key = ''; }
      if (!key) continue;
      const until = cooling.get(cand.name) ?? 0;
      if (until > at) continue;
      windowCalls.push(at);
      calls += 1;
      try {
        const res = await fetcher(cand.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
          body: JSON.stringify({ model: cand.model, max_tokens: maxTokens, temperature: cfg.temperature, messages }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res || res.ok !== true) {
          const status = Number(res?.status) || 0;
          failures += 1;
          noteFailure('[llm-line] ' + tag + ' 调用失败(' + cand.name + ') HTTP ' + status);
          if (status === 401 || status === 402 || status === 403) cooling.set(cand.name, at + DEFAULTS.cooldownMs);
          continue;
        }
        let data = null;
        try { data = await res.json(); } catch { data = null; }
        const choice = data?.choices?.[0];
        const out = String(choice?.message?.content ?? '').trim();
        if (!out) {
          failures += 1;
          const finish = String(choice?.finish_reason ?? '');
          noteFailure('[llm-line] ' + tag + ' 返回空(' + cand.name + (finish ? '，finish=' + finish : '') + ')');
          continue;
        }
        return out;
      } catch (error) {
        failures += 1;
        const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        noteFailure('[llm-line] ' + tag + ' 调用异常(' + cand.name + ')：' + (timeout ? '超时' : String(error?.message || error || '未知错误')).slice(0, 160));
        if (timeout) continue; // 超时换下一家，但不再重试同一家
        continue;
      }
    }
    return null;
  }

  /** complete + 宽松 JSON 解析。解析不了返回 null（调用方据此走兜底，而不是崩）。 */
  async function completeJson(opts = {}) {
    const raw = await complete(opts);
    if (raw == null) return null;
    const parsed = parseJsonLoose(raw);
    if (parsed == null) noteFailure('[llm-line] ' + (clip(opts.tag, 40) || 'llm') + ' 返回的不是合法 JSON，已丢弃');
    return parsed;
  }

  function stats() {
    return { version: LLM_LINE_VERSION, calls, failures, inWindow: windowCalls.length, cooling: [...cooling.keys()] };
  }

  function describe() {
    const cfg = readConfig();
    return {
      version: LLM_LINE_VERSION,
      enabled: cfg.enabled,
      maxPerWindow: cfg.maxPerWindow,
      timeoutMs: cfg.timeoutMs,
      candidates: candidates().map((c) => ({ name: c.name, model: c.model, hasKey: (() => { try { return Boolean(c.keyVar && credentialValue(c.keyVar)); } catch { return false; } })() })),
    };
  }

  return Object.freeze({ complete, completeJson, available, describe, stats });
}
