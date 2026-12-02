// plugins/coreecho-plus/lib/routes-bili.js — 桥接 /api/bili/* 管理端路由（核心提取 P7b）。
//
// 从 src/bridge.js 原样搬出，HTTP 契约（路径/方法/状态码/响应体）一字未改。
// 依赖按调用注入而不是构造期闭包：sendJson 是按请求创建的（闭包着本次 res），
// biliDynamics / biliShare 可能因配置热更新而变成 null，必须每次取当前值。

export const BILI_ROUTE_PREFIX = '/api/bili/';

/** 这条请求是否归本模块。只按前缀判定；前缀命中但子路径未知由 handle 回 404。 */
export function matchesBiliRoute(pathname) {
  return typeof pathname === 'string' && pathname.startsWith(BILI_ROUTE_PREFIX);
}

/**
 * @param {{ req, url, sendJson, cfg, biliMemory, biliDynamics, biliShare, currentRoleHint }} deps
 * @returns {Promise<boolean>} 是否已回应（未知子路径返回 false，交回桥接按原样继续派发）
 */
export async function handleBiliRoute({ req, url, sendJson, cfg, biliMemory, biliDynamics, biliShare, currentRoleHint }) {
  // ── B站记忆 / 动态 / 分享（管理端只读状态 + 手动触发，供排查）─────────
  if (req.method === 'GET' && url.pathname === '/api/bili/status') {
    sendJson({
      enabled: cfg.biliBridge?.enabled !== false,
      memory: biliMemory.status(),
      dynamics: biliDynamics?.status() ?? { enabled: false },
      share: biliShare?.status() ?? { enabled: false },
      groups: {
        allow: cfg.allow?.groups ?? [],
        dynamics: cfg.biliBridge?.dynamics?.groups ?? [],
        share: cfg.biliBridge?.share?.groups ?? [],
      },
    });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/bili/prompt-preview') {
    // 只读排查：看看群友提到「B站那个号」时，实际会注入什么。
    const text = String(url.searchParams.get('text') ?? '').slice(0, 500);
    const roleHint = currentRoleHint();
    sendJson({
      ok: true,
      text,
      briefChars: (biliMemory.briefBlock() ?? '').length,
      recall: biliMemory.recallBlock(text),
      roleHint,
    });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/bili/memory/refresh') {
    const stats = await biliMemory.refresh({ force: true });
    sendJson({ ok: stats?.ok !== false, stats });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/bili/share-now') {
    if (!biliShare) { sendJson({ ok: false, error: '分享调度未启用（检查 biliBridge.share / 白名单群）' }, 400); return true; }
    const result = await biliShare.fireNow();
    sendJson({ ok: result?.ok !== false, result });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/bili/dynamics/poll') {
    if (!biliDynamics) { sendJson({ ok: false, error: '动态同步未启用（检查 biliBridge.dynamics / 白名单群）' }, 400); return true; }
    const result = await biliDynamics.pollOnce();
    sendJson({ ok: result?.ok !== false, result });
    return true;
  }
  return false;
}
