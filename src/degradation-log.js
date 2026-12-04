/**
 * degradation-log.js — 静默降级可观测（降级日志）。
 *
 * 维护侧反馈 #2：embedding 前缀不匹配退回 ollama、看图跟当前对话模型走——都是悄悄换实现，
 * 日志看不出来，等觉得变慢/答得怪才知道。修法：把「降级」当一等事件记下来，诊断能读。
 *
 * 纯函数、零 IO、注入 fs + dir。事件形如 { at, kind, detail }，append 到 degradation-log.jsonl。
 */
import path from 'node:path';

export const DEGRADATION_LOG_VERSION = 1;

/** 已知降级类别（宿主在降级点调用 recordDegradation 记一笔）。 */
export const DEGRADATION_KINDS = Object.freeze([
  'embedding-model-space-mismatch', // 向量空间不匹配 → 退回关键词/情绪召回
  'embedding-fallback-ollama',      // 云端不可用 → 退回本地 ollama
  'vision-follows-conversation-model', // 看图跟随当前对话模型（非固定视觉模型）
  'tts-fallback-typing',            // 语音合成失败 → 退回打字
  // 高危类：与 src/emergency-switch.js 的 HIGH_RISK_KINDS 同名，是 autoTrip 的计数来源。
  // 登记在这里是为了「降级日志 = 一本账」，读取端不必知道哪些 kind 属于哪个模块。
  'oom', 'sensitive-leak', 'regex-loop', 'crash-loop',
]);

const iso = (t) => {
  const d = new Date(Number(t) || Date.now());
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};

export function resolveDegradationPath(dir) {
  return path.join(String(dir ?? '.'), 'degradation-log.jsonl');
}

/** 记一笔降级事件。返回 { ok, path }。 */
export function recordDegradation(dir, { kind, detail = '' }, fsMod, now = Date.now()) {
  if (!fsMod?.appendFileSync && !fsMod?.writeFileSync) return { ok: false, error: '缺少 fs 注入' };
  const file = resolveDegradationPath(dir);
  const line = `${JSON.stringify({ at: iso(now), kind: String(kind ?? 'unknown'), detail: String(detail ?? '').slice(0, 500) })}\n`;
  fsMod.mkdirSync?.(path.dirname(file), { recursive: true });
  if (fsMod.appendFileSync) fsMod.appendFileSync(file, line, 'utf8');
  else {
    let existing = '';
    try { existing = String(fsMod.readFileSync(file, 'utf8') ?? ''); } catch {}
    fsMod.writeFileSync(file, existing + line, 'utf8');
  }
  return { ok: true, path: file };
}

/** 读最近降级事件（按时间倒序，最多 limit 条）。文件不存在返回空。 */
export function recentDegradations(dir, fsMod, { limit = 50, since = 0 } = {}) {
  if (!fsMod?.readFileSync) return { ok: false, error: '缺少 fs.readFileSync 注入' };
  const file = resolveDegradationPath(dir);
  let raw = '';
  try { raw = String(fsMod.readFileSync(file, 'utf8') ?? ''); } catch { return { ok: true, events: [], path: file }; }
  const events = raw.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const sinceMs = Number(since) || 0;
  const filtered = events.filter((e) => !sinceMs || (Date.parse(e.at) || 0) >= sinceMs);
  return { ok: true, events: filtered.slice(-Math.max(1, Math.round(limit) || 50)), path: file };
}
