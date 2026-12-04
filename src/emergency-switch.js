/**
 * emergency-switch.js — 安全总闸 + 熔断器（kill-switch）。
 *
 * 为什么需要（2026-12-04 维护侧反馈 #4）：正则/脱敏这类兜底「本质是漏的」——16 位卡号漏脱敏、
 * 少个 g 就死循环吃满内存，证明不能靠穷举正则。得有一个**总闸**：出事能一键全断，且能自动熔断。
 *
 * 设计：
 *   · manualOff：运维/用户手动一键全断（config.emergency.manualOff=true）；
 *   · autoTrip：窗口内「高危事件」数达阈值 → 自动熔断（出 OOM / 疑似泄露 / 死循环时自己停）；
 *   · 纯函数、零 IO，宿主在敏感点（记忆写入/网络/语音）查 emergencyState().off 决定是否放行。
 */
export const EMERGENCY_SWITCH_VERSION = 1;

export const DEFAULT_EMERGENCY_CONFIG = Object.freeze({
  enabled: true,            // 总闸机制本身开（关掉 = 完全不熔断，退回旧行为）
  manualOff: false,         // 手动一键全断
  autoTrip: true,           // 自动熔断
  highRiskThreshold: 3,     // 窗口内高危事件数达此值 → 熔断
  windowMs: 60 * 60 * 1000, // 统计窗口（默认 1 小时）
});

/** 高危事件类别（触发熔断的才算；普通错误不算）。 */
export const HIGH_RISK_KINDS = Object.freeze(['oom', 'sensitive-leak', 'regex-loop', 'crash-loop']);

const clampInt = (v, fb, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fb;
};

export function normalizeEmergencyConfig(input = {}) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    enabled: raw.enabled !== false,
    manualOff: raw.manualOff === true,
    autoTrip: raw.autoTrip !== false,
    highRiskThreshold: clampInt(raw.highRiskThreshold, DEFAULT_EMERGENCY_CONFIG.highRiskThreshold, 1, 100),
    windowMs: clampInt(raw.windowMs, DEFAULT_EMERGENCY_CONFIG.windowMs, 1000, 30 * 86400 * 1000),
  };
}

/**
 * 事件时间戳归一成毫秒。
 *
 * 为什么需要：事件是**跨模块**的——degradation-log 落盘写的是 ISO 字符串
 * （`new Date().toISOString()`），宿主内存里构造的事件是数字。只认数字的话，
 * 读回的真实日志会因为 `Number('2026-12-04T...') === NaN` 被静默判成 0，
 * 自动熔断永远不触发（而单测全用数字 at，所以看不出来）。
 */
export function eventTimeMs(at) {
  const n = Number(at);
  if (Number.isFinite(n) && n > 0) return n;
  const parsed = Date.parse(String(at ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 窗口内高危事件数。events: [{ kind, at }]，at 支持毫秒数或 ISO 字符串。 */
export function countHighRisk(events, { windowMs = DEFAULT_EMERGENCY_CONFIG.windowMs, now = Date.now() } = {}) {
  const since = (Number(now) || Date.now()) - (Number(windowMs) || 0);
  const list = Array.isArray(events) ? events : [];
  return list.filter((e) => HIGH_RISK_KINDS.includes(String(e?.kind ?? '')) && eventTimeMs(e?.at) >= since).length;
}

/**
 * 总闸状态：manual 关、auto 熔断、还是放行。
 * @returns { off:boolean, reason:'ok'|'disabled'|'manual'|'auto-trip', highRisk?:number }
 */
export function emergencyState({ config = {}, events = [], now = Date.now() } = {}) {
  const cfg = normalizeEmergencyConfig(config);
  if (!cfg.enabled) return { off: false, reason: 'disabled' };
  if (cfg.manualOff) return { off: true, reason: 'manual' };
  if (cfg.autoTrip) {
    const highRisk = countHighRisk(events, { windowMs: cfg.windowMs, now });
    if (highRisk >= cfg.highRiskThreshold) return { off: true, reason: 'auto-trip', highRisk };
  }
  return { off: false, reason: 'ok' };
}
