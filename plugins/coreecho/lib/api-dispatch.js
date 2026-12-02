const EXACT_HANDLERS = Object.freeze({
  overview: 'overview',
  config: 'config',
  characters: 'characters',
  persona: 'persona',
  'persona/classify': 'personaClassify',
  // 砍链一刀（2026-12-01）：'memory'（QQ⇄B站 同步通道）整条摘除，/memory 现在 404。
  // 下面三条记忆卡/向量路由不属于同步链，保留。
  'memory-card/full': 'memoryCardFull',
  'vector-memory': 'vectorMemory',
  'embedding-packs': 'embeddingPacks',
  'memory-card': 'memoryCard',
  extensions: 'extensions',
  platforms: 'platforms',
  'compat/scan': 'compatScan',
  'gate-events': 'gateEvents',
  diagnostics: 'diagnostics',
  bridge: 'bridge',
  'dsh/model': 'dshModel',
  'dsh/effort': 'dshEffort',
  'dsh/follow-default': 'dshFollowDefault',
  'dsh/repair': 'dshRepair',
  logs: 'logs',
  'owner-audit': 'ownerAudit',
  browse: 'browse',
  'privacy/explain': 'privacyExplain',
});

const PREFIX_HANDLERS = Object.freeze([
  ['purpose', 'purpose'],
  ['voice', 'voice'],
]);

export function createApiDispatcher({ apiPrefix, handlers, json }) {
  return async function dispatchApi(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    const suffix = pathname.startsWith(`${apiPrefix}/`) ? pathname.slice(apiPrefix.length + 1) : '';
    const exact = EXACT_HANDLERS[suffix];
    if (exact) {
      await handlers[exact](req, res, url);
      return;
    }
    const prefix = PREFIX_HANDLERS.find(([part]) => suffix.startsWith(part));
    if (prefix) {
      await handlers[prefix[1]](req, res, url);
      return;
    }
    json(res, 404, { ok: false, error: `未知接口：${pathname}` });
  };
}
