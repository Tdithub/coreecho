// [localpatch:deep-split] QQ 扩展（2026-11-25 深度拆分第一批：QQ 板块从宿主迁入 extensions/qq）。
//
// 本扩展持有 QQ 板块的「数据 + 动作」面（运行模式、群策略、鱼群保护、限流静音、SnowLuma 账号），
// 全都走绝对路径 registerApi 注册，地址与搬迁前一字不差——客户端 client-src 硬编码的 URL 因此不用动。
//
// 边界（docs/CORE-HUB-REFACTOR.md §2）：
//   ① 只经 api 拿宿主设施，不 import 宿主的 lib/ 或内核的 src/（本文件零 import，纯自足）；
//   ② 不写记忆——memory-card / brainline / forever 只归宿主写；
//   ③ 写走窄动词门面（api.qqWrites，见 extensions.js qqFacade），扩展只管编排（路由 + 校验 + 顺序），
//      真正动文件/进程的只有宿主注入的函数本体——写仍只有一个入口；
//   ④ 宿主没给 registerApi 或缺 capability 时降级：不抛、不崩，只记日志（不注册路由 = 零影响）。
//
// 停用时设置窗口的「QQ」页签整体隐藏（客户端读 overview.extensions 判定），
// 重新启用后原样回来——配置、桥接状态、会话数据都不动。
//
// 宿主保留（不在这）：/bridge（运行控制/一键启动，Overview 仪表盘用，永远可见）、
// /config（统一配置写入口，QQ/B站 板块参数仍走它）、角色/记忆/对齐等平台无关能力。

export const ROUTES = Object.freeze({
  mode: '/dsh-coreecho/api/mode',
  limitMute: '/dsh-coreecho/api/limit-mute',
  groupPolicy: '/dsh-coreecho/api/group-policy',
  qqFishGuard: '/dsh-coreecho/api/fish-guard/qq',
  snowLumaAccounts: '/dsh-coreecho/api/snowluma/accounts',
  snowLumaLoad: '/dsh-coreecho/api/snowluma/load',
});

/** 自足读 body（扩展不能 import 宿主 lib，Node http req 本身就是流）。 */
function readJsonBody(req, limit = 512 * 1024) {
  return new Promise((resolve) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) { req.destroy(new Error('请求体过大')); resolve({}); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

/**
 * 扩展入口。返回 void（disposers 由 ExtensionHost 内部管理 registerApi 的 disposer）。
 * @param {object} api 扩展 API（含 api.qqWrites 写门面，按 capability 发放）
 */
export async function activate(api) {
  const log = (...args) => { try { api?.log?.(...args); } catch { /* 日志失败不影响加载 */ } };

  if (typeof api?.registerApi !== 'function') {
    log('[qq] 宿主没有提供 registerApi，本扩展以受限模式加载（不注册路由）');
    return;
  }
  const qq = api.qqWrites ?? null;
  if (!qq) {
    log('[qq] 宿主没有发放 api.qqWrites（缺 capability 或老宿主），本扩展以受限模式加载（不注册路由）');
    return;
  }

  // ── 运行模式（chat / closed-agent / reserved / reserved2 / simulation）────────
  if (typeof qq.mode?.get === 'function' && typeof qq.mode?.write === 'function') {
    api.registerApi(ROUTES.mode, async (req, res) => {
      if (String(req.method || 'GET').toUpperCase() === 'GET') {
        try { api.json(res, 200, qq.mode.get()); }
        catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
        return;
      }
      if (String(req.method || 'GET').toUpperCase() === 'POST') {
        try {
          const body = await readJsonBody(req);
          const r = await qq.mode.write({ mode: body.mode ?? null, ownerQQ: body.ownerQQ });
          api.json(res, r.ok === false ? 400 : 200, r);
        } catch (error) {
          api.json(res, 500, { ok: false, error: String(error?.message ?? error) });
        }
        return;
      }
      api.json(res, 405, { ok: false, code: 'MODE_METHOD', error: '只支持 GET/POST' });
    });
  }

  // ── 限流静音（/limit-mute → 桥接 /api/socialV2/limit-mute）──────────────────
  if (typeof qq.bridge?.call === 'function') {
    api.registerApi(ROUTES.limitMute, async (req, res) => {
      if (String(req.method || 'GET').toUpperCase() !== 'POST') {
        api.json(res, 405, { ok: false, code: 'LIMIT_MUTE_METHOD', error: '只支持 POST' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const r = await qq.bridge.call('/api/socialV2/limit-mute', { method: 'POST', body });
        if (!r.ok) {
          api.json(res, 502, { ok: false, code: 'LIMIT_MUTE_BRIDGE', error: r.error || '桥接不可用', hint: '先启动/重启 QQ 桥接' });
          return;
        }
        api.json(res, 200, r.data);
      } catch (error) {
        api.json(res, 400, { ok: false, code: 'LIMIT_MUTE_FAILED', error: String(error?.message ?? error), hint: '刷新错误报告后重试' });
      }
    });

    // ── 群策略（/group-policy → 桥接 /api/socialV2/group-policy）───────────────
    api.registerApi(ROUTES.groupPolicy, async (req, res) => {
      try {
        const method = String(req.method || 'GET').toUpperCase();
        if (method === 'GET') {
          const r = await qq.bridge.call('/api/socialV2/group-policy');
          if (!r.ok) {
            api.json(res, 502, { ok: false, code: 'GROUP_POLICY_BRIDGE', error: r.error || '桥接不可用', hint: '先启动 QQ 桥接，再刷新设置页' });
            return;
          }
          api.json(res, 200, r.data);
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const r = await qq.bridge.call('/api/socialV2/group-policy', { method: 'POST', body });
          if (!r.ok) {
            api.json(res, 502, { ok: false, code: 'GROUP_POLICY_SAVE', error: r.error || '保存失败', hint: '检查桥接是否运行，再重试' });
            return;
          }
          api.json(res, 200, r.data);
          return;
        }
        api.json(res, 405, { ok: false, code: 'GROUP_POLICY_METHOD', error: '只支持 GET/POST' });
      } catch (error) {
        api.json(res, 400, { ok: false, code: 'GROUP_POLICY_FAILED', error: String(error?.message ?? error), hint: '检查桥接与配置' });
      }
    });
  }

  // ── QQ 鱼群保护（只读快照）────────────────────────────────────────────────
  if (typeof qq.guard?.read === 'function') {
    api.registerApi(ROUTES.qqFishGuard, (req, res) => {
      try {
        const r = qq.guard.read();
        api.json(res, r.ok === false ? 500 : 200, r);
      } catch (error) {
        api.json(res, 500, { ok: false, error: String(error?.message ?? error) });
      }
    });
  }

  // ── SnowLuma 账号列表 / 加载账号 ────────────────────────────────────────────
  if (typeof qq.snowluma?.accounts === 'function' && typeof qq.snowluma?.loadAccount === 'function') {
    const registerSnowAccount = (route, isAccounts) => {
      api.registerApi(route, async (req, res) => {
        if (String(req.method || 'GET').toUpperCase() !== 'POST') {
          api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const result = isAccounts
            ? await qq.snowluma.accounts(String(body.password || ''))
            : await qq.snowluma.loadAccount(body.pid, String(body.password || ''));
          api.json(res, 200, { ok: true, ...result });
        } catch (error) {
          api.json(res, 200, {
            ok: false,
            code: String(error?.code || 'SNOWLUMA_ACCOUNT_FAILED'),
            error: String(error?.message ?? error).slice(0, 300),
            hint: String(error?.hint ?? '刷新后重试；必要时打开 SnowLuma 控制台检查').slice(0, 300),
          });
        }
      });
    };
    registerSnowAccount(ROUTES.snowLumaAccounts, true);
    registerSnowAccount(ROUTES.snowLumaLoad, false);
  }

  log('[qq] 扩展已加载：QQ 板块（运行模式、群策略、鱼群保护、限流静音、SnowLuma 账号）');
}

/** 只读自述：给诊断页/测试看，不产生副作用。 */
export function describe() {
  return Object.freeze({
    id: 'qq',
    name: 'QQ',
    requires: ['api.registerApi', 'api.json', 'api.qqWrites'],
    routes: [
      ROUTES.mode,
      ROUTES.limitMute,
      ROUTES.groupPolicy,
      ROUTES.qqFishGuard,
      ROUTES.snowLumaAccounts,
      ROUTES.snowLumaLoad,
    ],
  });
}