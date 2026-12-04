/**
 * local-models.js — 本地模型文件夹：自由放模型 + 自动发现 + 生成 complete。
 *
 * 用户 2026-12-04：本地 27B（或其它生成模型）做决策 LLM。这里给一个「模型文件夹」：
 *   · 把 GGUF / 模型说明丢进目录，系统自动发现；
 *   · 每个模型一行 JSON 注册（name / endpoint / model），或按文件名兜底；
 *   · buildLocalComplete 把「本地模型的 OpenAI 兼容口」包成 agent 要的 complete。
 *
 * 纯函数、零 IO；fs / fetch 注入（可测、可复现）。本地 ollama / llama.cpp 都走 /v1/chat/completions。
 */
import path from 'node:path';

export const LOCAL_MODELS_VERSION = 1;

/** 默认本地模型目录：<state>/local-models。 */
export function localModelsDir(stateDir) {
  return path.join(String(stateDir ?? '.'), 'local-models');
}

/**
 * 发现本地模型。读取 <dir>/models.json（数组 {name, endpoint, model, gguf?}），
 * 没有注册文件时退回按 .gguf 文件名兜底（名字 = 文件名去扩展）。
 */
export function discoverLocalModels(dir, fsMod) {
  if (!fsMod?.readdirSync) return { ok: false, error: '缺少 fs.readdirSync 注入' };
  const d = String(dir ?? '.');
  let entries = [];
  try { entries = fsMod.readdirSync(d); } catch { return { ok: true, models: [], dir: d }; }

  const manifest = entries.find((e) => String(e?.name ?? e) === 'models.json' || String(e?.name ?? e).endsWith('models.json'));
  if (manifest) {
    try {
      const raw = fsMod.readFileSync(path.join(d, manifest), 'utf8');
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return { ok: true, models: list.filter((m) => m && typeof m === 'object' && m.name).map((m) => ({ name: String(m.name), endpoint: String(m.endpoint ?? ''), model: String(m.model ?? m.name), gguf: String(m.gguf ?? '') })), dir: d };
    } catch { /* 退回文件名兜底 */ }
  }
  const ggufs = entries.filter((e) => String(e?.name ?? e).endsWith('.gguf'));
  return { ok: true, models: ggufs.map((e) => ({ name: String(e.name ?? e).replace(/\.gguf$/i, ''), endpoint: '', model: '', gguf: String(e.name ?? e) })), dir: d };
}

/**
 * 把本地模型包成 agent 要的 complete({ system, text }) => Promise<string>。
 * endpoint 缺省用 ollama 本地口 http://127.0.0.1:11434/v1/chat/completions。
 * fetch 注入；返回的 complete 失败时 reject（调用方 catch）。
 */
export function buildLocalComplete(model, { endpoint = 'http://127.0.0.1:11434/v1/chat/completions', fetchFn = null } = {}) {
  const m = model && typeof model === 'object' ? model : { name: String(model ?? 'local'), model: String(model ?? '') };
  const url = String(m.endpoint || endpoint || '').trim() || 'http://127.0.0.1:11434/v1/chat/completions';
  const modelName = String(m.model || m.name || '').trim();
  const fetchImpl = typeof fetchFn === 'function' ? fetchFn : (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (!fetchImpl) return async () => { throw new Error('缺少 fetch 注入'); };

  return async function complete({ system = '', text = '' } = {}) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelName,
        messages: [
          ...(system ? [{ role: 'system', content: String(system) }] : []),
          { role: 'user', content: String(text ?? '') },
        ],
        temperature: 0.2,
        stream: false,
      }),
    });
    if (!res || !res.ok) throw new Error(`本地模型 HTTP ${res?.status ?? 'unknown'}`);
    const body = await res.json();
    const out = body?.choices?.[0]?.message?.content;
    if (typeof out !== 'string') throw new Error('本地模型返回格式异常');
    return out;
  };
}
