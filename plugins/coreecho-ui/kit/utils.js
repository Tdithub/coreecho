// CoreEcho 设置页 · 纯工具函数（无 React、无闭包依赖）。
// 由 scripts/build-client.mjs 打包进 lib/client.js；改这里，别改 lib/client.js（它是构建产物）。

export function fmtTime(iso) {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleString("zh-CN", { hour12: false }); } catch { return iso; }
}

export function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v > 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`;
  if (v > 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${v} B`;
}

export function parseIdListText(text) {
  return [...new Set(String(text ?? "").split(/[\s,，;；]+/).map((item) => item.trim()).filter(Boolean))];
}

export function flatten(value, prefix = []) {
  const out = [];
  if (value == null || typeof value !== "object") {
    out.push({ path: prefix, value });
    return out;
  }
  if (Array.isArray(value)) {
    out.push({ path: prefix, value });
    return out;
  }
  for (const [key, item] of Object.entries(value)) {
    out.push(...flatten(item, [...prefix, key]));
  }
  return out;
}

export function inferKind(value) {
  if (typeof value === "boolean") return "switch";
  if (typeof value === "number") return "number";
  if (Array.isArray(value)) return value.every((v) => typeof v === "string") ? "list" : "json";
  if (value && typeof value === "object") return "json";
  if (typeof value === "string" && value.length > 160) return "textarea";
  return "text";
}


// ── 基础工具（克隆/路径/标签化）────────────────────────────────────────────
export const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
export const getPath = (obj, path) => path.reduce((o, k) => (o == null ? undefined : o[k]), obj);
// 路径既接受 ["night","windows"]，也接受 "night.windows"。
// 2026-10-24 踩坑：WindowsEditor 传的是字符串，旧 setPath 按字符下标遍历，
// 生成了 n.i.g.h.t... 这样的垃圾嵌套键——界面看起来"改了但没保存"，
// 表现就是添加/删除窗口、改时间全部弹回原值。这里统一归一化，避免同类事故。
export const pathKeys = (path) => (Array.isArray(path) ? path : String(path ?? "").split(".")).filter((key) => key !== "");
export const setPath = (obj, path, value) => {
  const keys = pathKeys(path);
  if (!keys.length) return;
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i];
    if (cur[key] == null || typeof cur[key] !== "object" || Array.isArray(cur[key])) cur[key] = {};
    cur = cur[key];
  }
  cur[keys[keys.length - 1]] = value;
};
export const p = (str) => str.split(".");
export const labelize = (str) =>
  String(str)
    .replace(/\./g, " · ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ");

// ── 全部参数：把任意配置扁平化 ─────────────────────────────────────────────
export function flattenFields(cfg) {
  return flatten(cfg).filter((item) => item.path.length > 0).map((item) => ({
    path: item.path,
    label: labelize(item.path.join(".")),
    kind: inferKind(item.value),
    value: item.value,
  }));
}

// ── Token 额度输入格式化（2026-11-27 额度页移除后已无调用方，留待 P5 清理）───────
export function parseBudgetInput(text, unit) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  if (unit === "cny") {
    const cleaned = raw.replace(/[¥￥]/g, "").replace(/(?:人民币|元|块|CNY|cny)/gi, "").replace(/[,\s，]/g, "");
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) / 10000 : null;
  }
  const cleaned = raw.replace(/(?:tokens?|个)/gi, "").replace(/[,\s，]/g, "").toLowerCase();
  const m = cleaned.match(/^(\d+(?:\.\d+)?)(k|m|b|万|亿)?$/);
  if (!m) return undefined;
  const base = Number(m[1]);
  const mult = m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : m[2] === "b" ? 1e9
    : m[2] === "万" ? 1e4 : m[2] === "亿" ? 1e8 : 1;
  const n = base * mult;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

export function formatBudgetInput(value, unit) {
  if (value == null || !Number.isFinite(Number(value)) || Number(value) <= 0) return "";
  const n = Number(value);
  if (unit === "cny") return String(Math.round(n * 10000) / 10000);
  if (n >= 1e6 && n % 1e6 === 0) return `${n / 1e6}M`;
  if (n >= 1e4 && n % 1e4 === 0) return `${n / 1e4}万`;
  return String(n);
}

export const fmtMoney = (n) => `¥${(Number(n) || 0).toFixed(2)}`;
export const fmtTokenNum = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
export const fmtBudgetValue = (n, unit) => (unit === "cny" ? fmtMoney(n) : `${fmtTokenNum(n)} token`);
export const budgetRatio = (used, limit) => (Number(limit) > 0 ? (Number(used) || 0) / Number(limit) : null);
export const fmtPercent = (r) => (r == null ? "—" : `${(r * 100).toFixed(1)}%`);
