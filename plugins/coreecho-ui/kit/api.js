// 数据访问层：唯一的 fetch 出口。组件不直接 fetch，只走这里——
// API 基址、错误码、JSON 序列化、超时都在这一处，不散落到各组件。
export const API = "/dsh-coreecho/api";

// 原生「浏览」：浏览器拿不到绝对路径，交给宿主进程弹 Windows 对话框。
export async function browseNative(mode = "dir", title = "", filter = "") {
  // filter 只接受宿主认识的枚举（如 snowluma），不把原始 filter 串传给宿主。
  const q = `mode=${mode === "file" ? "file" : "dir"}&title=${encodeURIComponent(title)}${filter ? `&filter=${encodeURIComponent(filter)}` : ""}`;
  const res = await fetch(`${API}/browse?${q}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(180000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` };
  return data;
}

export async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      accept: "application/json",
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const error = new Error(data?.error || `HTTP ${res.status}`);
    error.status = res.status;
    error.code = data?.code || '';
    error.hint = data?.hint || '';
    error.missing = Array.isArray(data?.missing) ? data.missing : [];
    error.data = data;
    throw error;
  }
  return data;
}
