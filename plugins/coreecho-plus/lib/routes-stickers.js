// plugins/coreecho-plus/lib/routes-stickers.js — 桥接管理端表情库路由（核心提取 P7b）。
//
// 只搬控制台用的四条：GET /api/stickers、POST /api/stickers/{sync,note,remark}。
// 智能体侧（带 x-agent-token）的 /api/stickers* 鉴权分支与 reserved2 的 socialV2 表情路由
// 仍在桥接里，跟 socialV2 一起搬（P7b 后续）。
// 从 src/bridge.js 原样搬出，HTTP 契约一字未改。表情库内存态（条目数组、同步时间）仍归桥接，
// 会被同步整体替换，所以按调用注入存取器。

const ROUTES = new Set(['GET /api/stickers', 'POST /api/stickers/sync', 'POST /api/stickers/note', 'POST /api/stickers/remark']);

export function matchesStickerAdminRoute(method, pathname) {
  return ROUTES.has(`${method} ${pathname}`);
}

export async function handleStickerAdminRoute({
  req, url, sendJson, readBody, cfg,
  getStickerEntries, getStickerSyncedAt, stickerStoreWritable,
  syncStickerLibrary, formatStickerList, applyStickerNoteV2, setStickerRemarkV2,
}) {
  if (req.method === 'GET' && url.pathname === '/api/stickers') {
    const query = String(url.searchParams.get('query') ?? '').trim();
    const maxCount = Math.max(1, Number(cfg.socialV2?.sticker?.maxListCount) || 100);
    const count = Math.min(500, Math.max(1, Math.min(Number(url.searchParams.get('count')) || 48, maxCount)));
    // GET 不再触发强制同步（写副作用不能挂在读接口上）：请用 POST /api/stickers/sync。
    try {
      const synced = await syncStickerLibrary(false);
      const list = formatStickerList(synced?.entries ?? getStickerEntries(), query, count);
      sendJson({ ok: true, ...list, syncedAt: synced?.syncedAt ?? getStickerSyncedAt(), fromCache: synced?.fromCache ?? false, writable: stickerStoreWritable });
    } catch (error) {
      sendJson({ ok: false, error: `获取表情失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/stickers/sync') {
    try {
      const synced = await syncStickerLibrary(true);
      sendJson({ ok: true, total: synced?.entries?.length ?? getStickerEntries().length, syncedAt: synced?.syncedAt ?? getStickerSyncedAt() });
    } catch (error) {
      sendJson({ ok: false, error: `同步表情失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/stickers/note') {
    const body = await readBody();
    const stickerId = String(body.stickerId ?? '').trim();
    const note = body.note !== undefined && body.note !== null ? String(body.note).trim().slice(0, 200) : undefined;
    const tags = body.tags !== undefined && body.tags !== null ? (Array.isArray(body.tags) ? body.tags.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 20) : []) : undefined;
    const usage = body.usage !== undefined && body.usage !== null ? String(body.usage).trim().slice(0, 200) : undefined;
    const emotion = body.emotion !== undefined && body.emotion !== null ? String(body.emotion).trim().slice(0, 24) : undefined;
    const emotionAlt = body.emotionAlt !== undefined && body.emotionAlt !== null ? (Array.isArray(body.emotionAlt) ? body.emotionAlt.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 2) : String(body.emotionAlt).split(/[,，\s]+/).filter(Boolean).slice(0, 2)) : undefined;
    const content = body.content !== undefined && body.content !== null ? String(body.content).trim().slice(0, 120) : undefined;
    const keywords = body.keywords !== undefined && body.keywords !== null ? (Array.isArray(body.keywords) ? body.keywords.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 8) : String(body.keywords).split(/[,，\s]+/).filter(Boolean).slice(0, 8)) : undefined;
    if (!stickerId) { sendJson({ ok: false, error: 'stickerId 不能为空' }, 400); return true; }
    const entry = applyStickerNoteV2(stickerId, { note, tags, usage, emotion, emotionAlt, content, keywords });
    if (!entry) { sendJson({ ok: false, error: `找不到表情 ${stickerId}` }, 404); return true; }
    sendJson({ ok: true, sticker: entry });
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/stickers/remark') {
    const body = await readBody();
    const stickerId = String(body.stickerId ?? '').trim();
    if (!stickerId) { sendJson({ ok: false, error: 'stickerId 不能为空' }, 400); return true; }
    try {
      const entry = await setStickerRemarkV2(stickerId, String(body.remark ?? ''));
      sendJson({ ok: true, sticker: entry });
    } catch (error) {
      sendJson({ ok: false, error: `修改备注失败：${error?.message ?? error}` }, 500);
    }
    return true;
  }
  return false;
}
