// [localpatch:deep-split] B站扩展（2026-11-25 深度拆分：B站板块剩余能力从宿主迁入 extensions/bili）。
//
// 本扩展持有 B站 板块的「数据 + 动作」面：账号/扫码登录、自动化、待审回复、鱼群保护、
// 会话权限、UID 核查、通知测试、依赖体检、观看历史、偏好扫描。
// 全部走绝对路径 registerApi 注册，地址与搬迁前一字不差（客户端 client-src 硬编码的 URL 不用动）。
//
// 边界（docs/CORE-HUB-REFACTOR.md §2）：
//   ① 只经 api 拿宿主设施；import 只允许 ../../tools/lib/*（外层工具链），不 import 宿主 lib/ 或内核 src/；
//   ② 不写记忆——memory-card / brainline / forever 只归宿主写；
//   ③ 写走窄动词门面（api.biliWrites，见 extensions.js biliFacade），扩展只管编排（路由 + 校验 + 顺序），
//      真正动文件/进程/发 HTTP 的只有宿主注入的函数本体——写仍只有一个入口；
//   ④ 宿主没给 registerApi 或缺 capability 时降级：不抛、不崩，只记日志（不注册路由 = 零影响）。
//
// 停用时设置窗口的「B站」页签整体隐藏（客户端读 overview.extensions 判定，页签注册表 needs:"bili"），
// 重新启用后原样回来——配置、凭据、观看历史、鱼群保护状态都不动。
//
// 宿主保留（不在这）：B站 config 参数（作息窗口/通知/分享等）仍走统一 /config 端点；生物钟启停仍走 /bridge。

import { readWatchHistory } from '../../tools/lib/watch-history.mjs';
import { enrichWatchHistory } from '../../tools/lib/watch-actions.mjs';
import { scanPreferences } from '../../tools/lib/pref-scan.mjs';

const API = '/dsh-coreecho/api';

export const ROUTES = Object.freeze({
  watchHistory: `${API}/watch-history`,
  preferenceScan: `${API}/preferences/scan`,
  fishGuard: `${API}/bili/fish-guard`,
  sessionPermission: `${API}/bili/session-permission`,
  deps: `${API}/bili/deps`,
  pending: `${API}/bili/pending`,
  automation: `${API}/bili/automation`,
  timeoutMute: `${API}/timeout-mute`,
  notifyConfig: `${API}/bili/notify-config`,
  shareNow: `${API}/bili/share-now`,
  accounts: `${API}/bili/accounts`,
  qrPoll: `${API}/bili/qr/poll`,
  qrStart: `${API}/bili/qr/start`,
  accountVerify: `${API}/bili/account/verify`,
  verifyUser: `${API}/bili/verify-user`,
  accountReset: `${API}/bili/account/reset`,
  qrCancel: `${API}/bili/qr/cancel`,
  cookie: `${API}/bili/cookie`,
  notify: `${API}/bili/notify`,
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

const method = (req) => String(req.method || 'GET').toUpperCase();

/**
 * 扩展入口。返回 void（registerApi 的 disposer 由 ExtensionHost 内部管理）。
 * @param {object} api 扩展 API（含 api.biliWrites 写门面，按 capability 发放）
 */
export async function activate(api) {
  const log = (...args) => { try { api?.log?.(...args); } catch { /* 日志失败不影响加载 */ } };

  if (typeof api?.registerApi !== 'function') {
    log('[bili] 宿主没有提供 registerApi，本扩展以受限模式加载（不注册路由）');
    return;
  }

  // ── 观看历史（只读，宿主能力）───────────────────────────────────────────
  api.registerApi(ROUTES.watchHistory, (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      const current = typeof api.currentCharacter === 'function' ? api.currentCharacter() : null;
      const data = readWatchHistory({
        limit: Number(url.searchParams.get('limit')) || 200,
        q: url.searchParams.get('q') ?? '',
        days: Number(url.searchParams.get('days')) || 0,
      });
      const enriched = enrichWatchHistory(data.items);
      api.json(res, 200, {
        ok: true,
        character: current ?? null,
        ...data,
        items: enriched.items,
        actions: enriched.actions,
      });
    } catch (error) {
      api.json(res, 500, { ok: false, error: String(error?.message ?? error) });
    }
  });

  // ── 偏好关键词扫描（只读）───────────────────────────────────────────────
  api.registerApi(ROUTES.preferenceScan, async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const raw = String(url.searchParams.get('sources') ?? '').trim();
    const sources = raw ? raw.split(/[,，]/).map((item) => item.trim()).filter(Boolean) : undefined;
    const target = ['fish', 'owner', 'both'].includes(String(url.searchParams.get('target') ?? ''))
      ? String(url.searchParams.get('target')) : 'fish';
    const limit = Math.max(4, Math.min(60, Number(url.searchParams.get('limit')) || 24));
    let timer = null;
    try {
      const result = await Promise.race([
        scanPreferences({ sources, limit, target }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('扫描超时（20 秒）：网络太慢，可先在命令行跑 prefs scan')), 20_000);
          timer.unref?.();
        }),
      ]);
      api.json(res, 200, result);
    } catch (error) {
      api.json(res, 500, { ok: false, error: String(error?.message ?? error) });
    } finally {
      if (timer) clearTimeout(timer);
    }
  });

  // ── 以下 B站 板块写门面（api.biliWrites）────────────────────────────────
  const bw = api.biliWrites ?? null;
  if (!bw) {
    log('[bili] 宿主没有发放 api.biliWrites（缺 capability 或老宿主），只加载只读路由（观看历史/偏好扫描）');
    return;
  }

  // ── 鱼群保护状态（只读快照）─────────────────────────────────────────────
  if (typeof bw.fishguard?.read === 'function') {
    api.registerApi(ROUTES.fishGuard, (req, res) => {
      try { api.json(res, 200, bw.fishguard.read()); }
      catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 会话权限（授权当前角色 B站 会话的 sandbox 权限）──────────────────────
  if (typeof bw.session?.applyPermission === 'function') {
    api.registerApi(ROUTES.sessionPermission, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      try {
        const body = await readJsonBody(req);
        const r = await bw.session.applyPermission(body.sessionId ?? null, body.target);
        api.json(res, 200, r);
      } catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 依赖体检（GET /bili/deps）────────────────────────────────────────────
  if (typeof bw.automation?.deps === 'function') {
    api.registerApi(ROUTES.deps, async (req, res) => {
      try { api.json(res, 200, await bw.automation.deps()); }
      catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 待审回复（GET 列表 / POST approve-reject）────────────────────────────
  if (typeof bw.automation?.pending === 'function' && typeof bw.automation?.approvePending === 'function' && typeof bw.automation?.rejectPending === 'function') {
    api.registerApi(ROUTES.pending, async (req, res) => {
      if (method(req) === 'GET') {
        try { api.json(res, 200, bw.automation.pending()); }
        catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
        return;
      }
      if (method(req) === 'POST') {
        const body = await readJsonBody(req);
        const action = String(body.action ?? '');
        if (action === 'pending-approve' || action === 'pending-reject') {
          const id = String(body.id ?? '');
          if (!id) { api.json(res, 400, { ok: false, error: '需要 id' }); return; }
          try {
            const r = action === 'pending-reject' ? await bw.automation.rejectPending(id) : await bw.automation.approvePending(id);
            api.json(res, r.error ? 400 : 200, r);
          } catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
          return;
        }
        api.json(res, 400, { ok: false, error: '未知 action' });
        return;
      }
      api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 GET/POST' });
    });
  }

  // ── 自动化快照（GET /bili/automation）────────────────────────────────────
  if (typeof bw.automation?.snapshot === 'function') {
    api.registerApi(ROUTES.automation, async (req, res) => {
      try { api.json(res, 200, await bw.automation.snapshot()); }
      catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 超时静音（POST /bili/timeout-mute）───────────────────────────────────
  if (typeof bw.automation?.timeoutMute === 'function') {
    api.registerApi(ROUTES.timeoutMute, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'TIMEOUT_MUTE_METHOD', error: '只支持 POST' }); return; }
      const body = await readJsonBody(req);
      const r = bw.automation.timeoutMute(body.code);
      const status = r.ok === false ? (r.code === 'TIMEOUT_MUTE_SAVE' ? 500 : 400) : 200;
      api.json(res, status, r);
    });
  }

  // ── 通知配置（GET /bili/notify-config）───────────────────────────────────
  if (typeof bw.automation?.notifyConfig === 'function') {
    api.registerApi(ROUTES.notifyConfig, (req, res) => {
      try { api.json(res, 200, bw.automation.notifyConfig()); }
      catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 立即分享一次（POST /bili/share-now，真的会发群，UI 二次确认）─────────
  if (typeof bw.automation?.shareNow === 'function') {
    api.registerApi(ROUTES.shareNow, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      try {
        const r = await bw.automation.shareNow();
        api.json(res, r.ok ? 200 : 502, r);
      } catch (error) { api.json(res, 200, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 账号列表（GET /bili/accounts）────────────────────────────────────────
  if (typeof bw.qr?.accounts === 'function') {
    api.registerApi(ROUTES.accounts, (req, res) => {
      try { api.json(res, 200, bw.qr.accounts()); }
      catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 扫码轮询（GET /bili/qr/poll?id=）─────────────────────────────────────
  if (typeof bw.qr?.poll === 'function') {
    api.registerApi(ROUTES.qrPoll, async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const id = String(url.searchParams.get('id') ?? '').trim();
      if (!/^qr_[0-9a-f-]{36}$/i.test(id)) { api.json(res, 400, { ok: false, error: 'id 不合法' }); return; }
      try { api.json(res, 200, await bw.qr.poll(id)); }
      catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 开始扫码（POST /bili/qr/start）───────────────────────────────────────
  if (typeof bw.qr?.start === 'function') {
    api.registerApi(ROUTES.qrStart, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      const body = await readJsonBody(req);
      try {
        const r = await bw.qr.start({ target: body.target, allowSameAsOwner: body.allowSameAsOwner === true });
        api.json(res, r.ok ? 200 : 503, r);
      } catch (error) {
        api.json(res, 503, { ok: false, code: 'bili.qr-start-failed', error: String(error?.message ?? error), hint: '确认本机有 Edge（扫码用 headless Edge 打开 B站 登录页）' });
      }
    });
  }

  // ── 核查已登录账号（POST /bili/account/verify）───────────────────────────
  if (typeof bw.qr?.verify === 'function') {
    api.registerApi(ROUTES.accountVerify, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      const body = await readJsonBody(req);
      try {
        const r = await bw.qr.verify({ target: body.target });
        api.json(res, r.code === 'bili.verify-failed' ? 500 : 200, r);
      } catch (error) {
        api.json(res, 500, { ok: false, code: 'bili.verify-failed', error: `核查失败：${String(error?.message ?? error).slice(0, 160)}`, hint: '确认网络能访问 api.bilibili.com 后重试' });
      }
    });
  }

  // ── UID 与昵称核查（POST /bili/verify-user）──────────────────────────────
  if (typeof bw.verifyuser?.check === 'function') {
    api.registerApi(ROUTES.verifyUser, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      const body = await readJsonBody(req);
      const r = await bw.verifyuser.check(body.mid, body.name);
      api.json(res, r.code === 'bili.mid-invalid' ? 400 : 200, r);
    });
  }

  // ── 换 B站 号（POST /bili/account/reset）─────────────────────────────────
  if (typeof bw.automation?.resetAccount === 'function') {
    api.registerApi(ROUTES.accountReset, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      const body = await readJsonBody(req);
      try { api.json(res, 200, bw.automation.resetAccount(body.target)); }
      catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 取消扫码（POST /bili/qr/cancel）──────────────────────────────────────
  if (typeof bw.qr?.cancel === 'function') {
    api.registerApi(ROUTES.qrCancel, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      const body = await readJsonBody(req);
      try { api.json(res, 200, bw.qr.cancel(body.id)); }
      catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  // ── 手填 cookie（POST /bili/cookie action=cookie）────────────────────────
  if (typeof bw.automation?.writeCookie === 'function') {
    api.registerApi(ROUTES.cookie, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      const body = await readJsonBody(req);
      if (String(body.action ?? '') !== 'cookie') { api.json(res, 400, { ok: false, error: '未知 action' }); return; }
      const r = await bw.automation.writeCookie({ sessdata: body.sessdata, bili_jct: body.bili_jct, buvid3: body.buvid3 });
      api.json(res, r.ok ? 200 : 400, r);
    });
  }

  // ── 通知测试（POST /bili/notify action=notify-test）──────────────────────
  if (typeof bw.automation?.notifyTest === 'function') {
    api.registerApi(ROUTES.notify, async (req, res) => {
      if (method(req) !== 'POST') { api.json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '只支持 POST' }); return; }
      const body = await readJsonBody(req);
      if (String(body.action ?? '') !== 'notify-test') { api.json(res, 400, { ok: false, error: '未知 action' }); return; }
      try {
        const r = await bw.automation.notifyTest();
        api.json(res, 200, r);
      } catch (error) { api.json(res, 500, { ok: false, error: String(error?.message ?? error) }); }
    });
  }

  log('[bili] 扩展已加载：B站 板块（观看历史、偏好扫描、扫码登录、自动化、鱼群保护、会话权限、UID 核查、通知、依赖体检）');
}

/** 只读自述：给诊断页/测试看，不产生副作用。 */
export function describe() {
  return Object.freeze({
    id: 'bili',
    name: 'B站',
    requires: ['api.registerApi', 'api.json', 'api.biliWrites'],
    routes: [
      ROUTES.watchHistory,
      ROUTES.preferenceScan,
      ROUTES.fishGuard,
      ROUTES.sessionPermission,
      ROUTES.deps,
      ROUTES.pending,
      ROUTES.automation,
      ROUTES.timeoutMute,
      ROUTES.notifyConfig,
      ROUTES.shareNow,
      ROUTES.accounts,
      ROUTES.qrPoll,
      ROUTES.qrStart,
      ROUTES.accountVerify,
      ROUTES.verifyUser,
      ROUTES.accountReset,
      ROUTES.qrCancel,
      ROUTES.cookie,
      ROUTES.notify,
    ],
  });
}