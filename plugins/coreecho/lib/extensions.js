/**
 * 扩展接口（**唯一**的插件加载器，2026-11-25 起）。
 *
 * 设计目标：新功能不需要改合体插件的主流程。
 *   · 扩展包放 extensions/<id>/，带 manifest.json + entry；
 *   · 默认 **disabled**，必须在设置窗口里显式打开（代码执行权不能默认给）；
 *     例外：随包分发的第一方扩展（manifest 里 `firstParty: true`）可以声明 enabled: true，
 *     否则老功能（B站）搬进来就会默认消失；
 *   · 扩展拿到一个受控 API：只读配置、路径、平台适配器、记忆、桥接状态、
 *     事件总线、自己的 HTTP 路由；**没有任何写通道**（写只有一个入口 = 宿主）。
 *   · 平台（贴吧）不是硬编码：扩展可以用 api.registerPlatform(adapter) 接入，
 *     主流程的记忆同步/设置窗口会自动看到它。
 *
 * 为什么这里成了唯一的加载器（docs/CORE-HUB-REFACTOR.md §3）：
 *   以前 subplugins/（cordis 静态 insert + apply(ctx)）与 extensions/（运行时 readdir +
 *   activate(api)）两套并存，写插件的人得先选边，且两边边界强度不一致。2026-11-25
 *   收掉 subplugins/，全部并进这里——一套发现、一套启停（热启停 + disposers）、一套 API。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  BILI_AI_DIR, BILI_CONFIG, BILI_CRED, BILI_MJS,
  EXTENSIONS_DIR, EXTENSION_DIRS, PLUGIN_ROOT, QQBOT_ROOT, QQ_CONFIG,
  STATE_DIR, findNodeExe,
} from './paths.js';
import { EXT_STATE_FILE } from './paths.js';
import { backupFile, readJson, writeJsonAtomic } from './store.js';

const MANIFEST_FILE = 'manifest.json';

/**
 * api 上绝不允许出现的写通道（不变式②：写只有一个入口 = 宿主）。
 * 这些不是「约定不要用」——createApi 每次装配完都会自检，出现就抛，扩展加载失败。
 */
export const FORBIDDEN_API_PATHS = Object.freeze([
  ['config', 'set'],
  ['memory', 'writeMemory'],
  // 砍链一刀（2026-12-01）：原 ['memory','syncQqToBili'] 随 QQ→B站 链一起删——函数本体已不存在，
  // 留着它测试只会钉一个没人再写的名字；writeMemory 是泛写名，留作未来防回归。
  ['bridge', 'start'],
  ['bridge', 'stop'],
  ['bridge', 'restart'],
  ['bridge', 'call'],
]);

function assertNoWriteChannels(api, id) {
  for (const [ns, member] of FORBIDDEN_API_PATHS) {
    const holder = api?.[ns];
    if (holder && typeof holder === 'object' && member in holder) {
      throw new Error(`扩展 API 不能暴露写通道：${id}.${ns}.${member}`);
    }
  }
}

/**
 * 需要显式声明 capabilities 才发放的强能力（执行外部进程 / 写配置 / 启停桥接与生物钟等）。
 * 测试据此守白名单：manifest 没声明，api 上就**不存在**对应门面（不是「约定不要用」，是根本没挂）。
 *
 * 深度拆分（2026-11-25，docs/cases/2026-11-25-split-qq-bili-extensions.md）新增的写动词都收敛在
 * **两个独立写门面对象** `api.qqWrites` / `api.biliWrites`（见 qqFacade()/biliFacade()），与只读门面
 * （api.bridge=status、api.config=get）分开，因此不逃过 FORBIDDEN_API_PATHS 的「api.bridge.start /
 * api.config.set 不许有」断言——那些名字依旧不存在。
 */
export const CAPABILITY_GATES = Object.freeze([
  'bili.run',
  // QQ 板块写动词（挂到 api.qqWrites.<sub>）
  'qq.lifecycle',  // → api.qqWrites.bridge.{status,start,stop,restart,call}
  'qq.snowluma',   // → api.qqWrites.snowluma.{launch,stop,install,diagnose,accounts,loadAccount,normalize,report}
  'qq.mode',       // → api.qqWrites.mode.{get,write}
  'qq.guard',      // → api.qqWrites.guard.read()  （QQ 鱼群保护快照，宿主 lib 逻辑不能重复实现）
  // B站 板块写动词（挂到 api.biliWrites.<sub>）
  'bili.config',   // → api.biliWrites.config.write(body)
  'bili.scheduler',// → api.biliWrites.scheduler.{status,start,stop,reset}
  'bili.qr',       // → api.biliWrites.qr.{accounts,poll,start,verify,cancel}
  'bili.automation',// → api.biliWrites.automation.{snapshot,timeoutMute,shareNow,notifyTest,approvePending,rejectPending,resetAccount,writeCookie,deps,pending,notifyConfig}
  'bili.fishguard',// → api.biliWrites.fishguard.read()  （B站 鱼群保护快照，含当前角色与凭据状态）
  'bili.session',  // → api.biliWrites.session.applyPermission(sessionId, target)  （B站 会话权限即时修复）
  'bili.verifyuser',// → api.biliWrites.verifyuser.check(mid, name)  （查 B站 公开名片核对 UID 与昵称）
]);

function normalizeManifest(raw, dirName, root = EXTENSIONS_DIR) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? dirName).trim();
  if (!/^[a-z][a-z0-9_-]{1,31}$/.test(id)) return null;
  return {
    id,
    name: String(raw.name ?? id).slice(0, 60),
    version: String(raw.version ?? '0.0.0').slice(0, 20),
    description: String(raw.description ?? '').slice(0, 300),
    entry: String(raw.entry ?? 'index.js'),
    enabled: raw.enabled === true,
    // 第一方 = 随包分发、原本就是常开的老功能（B站）。只有它可以 enabled:true；
    // 第三方/本地扩展必须默认 false，由用户在设置页显式打开（test-plugin-contract 守着）。
    firstParty: raw.firstParty === true,
    capabilities: Array.isArray(raw.capabilities) ? raw.capabilities.map(String).slice(0, 20) : [],
    platforms: Array.isArray(raw.platforms) ? raw.platforms.map(String).slice(0, 10) : [],
    requiresRestart: raw.requiresRestart === true,
    author: String(raw.author ?? '').slice(0, 60),
    dir: path.join(root, dirName),
  };
}

export class ExtensionHost {
  /**
   * @param {object} deps
   * @param {object} deps.platforms  PlatformRegistry（扩展可注册适配器，这是它的正当扩展点）
   * @param {object} [deps.bridge]   桥接能力；**被收窄成只读 + 白名单动作**，见 bridgeSafe()
   * @param {object} [deps.core]     CORE 只读契约（src/core-contract.js 的 Service）；
   *   扩展通过 api.core 拿 core 的判断，这是「万物连于 core」的正式入口（设计稿 §5）
   * @param {(kind:string, pathname:string, handler:Function) => (Function|void)} [deps.registerHostRoute]
   *   宿主的 route()（统一套回环/同源/content-type/连接拒绝守卫）。扩展用它注册**绝对路径**路由
   *   （api.registerApi），从 subplugins 迁过来的老 URL 因此不用改，client.js 也不用重建。
   * @param {(res:any, code:number, body:any) => void} [deps.json] 统一回包（宿主实现）
   * @param {() => (null|{id:string,name:string,epoch?:any})} [deps.currentCharacter] 当前角色（只读）
   * @param {(msg:string)=>void} [deps.log]
   */
  constructor({ platforms, bridge, qq = null, bili = null, core = null, registerHostRoute = null, json = null, currentCharacter = null, log = () => {} } = {}) {
    this.platforms = platforms;
    this.bridge = bridge;
    // 深度拆分的写原语桶：宿主在 apply() 里把窄写动词打包注入，扩展经 capability 声明才拿得到。
    // 这里只存引用，不直接上 api——见 qqFacade/biliFacade（按 manifest.capabilities 逐项发放）。
    this.qq = qq;
    this.bili = bili;
    this.core = core;
    this.registerHostRoute = registerHostRoute;
    this.json = json;
    this.currentCharacter = currentCharacter;
    this.log = log;
    this.active = new Map(); // id -> { manifest, disposers, routes, module }
    this.listeners = new Map();
    this.state = this.readState();
  }

  readState() {
    const raw = readJson(EXT_STATE_FILE, {}) ?? {};
    return {
      enabled: raw.enabled && typeof raw.enabled === 'object' ? raw.enabled : {},
      config: raw.config && typeof raw.config === 'object' ? raw.config : {},
    };
  }

  writeState() {
    backupFile(EXT_STATE_FILE, 'extensions');
    writeJsonAtomic(EXT_STATE_FILE, this.state);
  }

  discover() {
    // [core-extraction:P7c] 扫核心自带 + coreecho-plus 两处；同 id 先到先得。
    const manifests = [];
    const seen = new Set();
    for (const root of EXTENSION_DIRS) {
      let entries = [];
      try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(root, entry.name, MANIFEST_FILE), 'utf8'));
          const manifest = normalizeManifest(raw, entry.name, root);
          if (manifest && !seen.has(manifest.id)) { seen.add(manifest.id); manifests.push(manifest); }
        } catch {}
      }
    }
    return manifests.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  isEnabled(id) {
    const manifest = this.discover().find((item) => item.id === id);
    if (!manifest) return false;
    return this.state.enabled[id] === true || (this.state.enabled[id] === undefined && manifest.enabled === true);
  }

  setEnabled(id, enabled, source = null) {
    const manifest = this.discover().find((item) => item.id === id);
    if (!manifest) throw new Error(`扩展不存在：${id}`);
    this.state.enabled[id] = Boolean(enabled);
    this.writeState();
    // 2026-12-04：13:22 的 B站 是谁开的查不出来 —— 只有 activate 那一行「已启用」，
    // 没有来源。以后开关一律带调用方（控制台页面的 UA + 来源地址）一起记。
    if (source) this.log(`[ext] 开关来源：${id} → ${enabled ? '开' : '关'} · ${source}`);
    if (this.state.enabled[id]) return this.activate(id);
    return this.deactivate(id);
  }

  getConfig(id) {
    return this.state.config[id] ?? {};
  }

  setConfig(id, config) {
    this.state.config[id] = config && typeof config === 'object' ? config : {};
    this.writeState();
    return this.state.config[id];
  }

  on(event, handler) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(handler);
    return () => this.listeners.get(event)?.delete(handler);
  }

  emit(event, payload) {
    for (const handler of this.listeners.get(event) ?? []) {
      try { handler(payload); } catch (error) { this.log(`[ext] 事件 ${event} 处理失败：${error?.message ?? error}`); }
    }
    for (const { manifest } of this.active.values()) {
      const module = this.active.get(manifest.id)?.module;
      const fn = module?.onEvent;
      if (typeof fn === 'function') {
        try { fn(event, payload); } catch (error) { this.log(`[ext:${manifest.id}] 事件 ${event} 失败：${error?.message ?? error}`); }
      }
    }
  }

  async activate(id) {
    if (this.active.has(id)) return { ok: true, already: true };
    const manifest = this.discover().find((item) => item.id === id);
    if (!manifest) throw new Error(`扩展不存在：${id}`);
    if (!this.isEnabled(id)) return { ok: false, error: '扩展没有启用' };
    const entry = path.join(manifest.dir, manifest.entry);
    if (!fs.existsSync(entry)) return { ok: false, error: `找不到入口：${entry}` };
    let mod;
    try {
      mod = await import(`${pathToFileURL(entry).href}?v=${crypto.randomUUID()}`);
    } catch (error) {
      return { ok: false, error: `加载失败：${error?.message ?? error}` };
    }
    const disposers = [];
    const routes = [];
    const api = this.createApi(manifest, disposers, routes);
    try {
      const activateFn = mod.activate ?? mod.default?.activate ?? mod.default;
      if (typeof activateFn !== 'function') throw new Error('入口没有导出 activate(api)');
      await activateFn(api);
    } catch (error) {
      for (const dispose of disposers.reverse()) { try { dispose?.(); } catch {} }
      return { ok: false, error: `激活失败：${error?.message ?? error}` };
    }
    this.active.set(id, { manifest, disposers, routes, module: mod, api });
    this.log(`[ext] 已启用 ${manifest.name}（${id}）`);
    this.emit('extension.activated', { id });
    return { ok: true, manifest, routes: routes.map((route) => `${route.method} ${route.path}`) };
  }

  async deactivate(id) {
    const record = this.active.get(id);
    if (!record) return { ok: true, already: true };
    for (const dispose of record.disposers.reverse()) { try { dispose?.(); } catch {} }
    this.active.delete(id);
    this.log(`[ext] 已停用 ${id}`);
    this.emit('extension.deactivated', { id });
    return { ok: true };
  }

  createApi(manifest, disposers, routes) {
    const dataDir = path.join(STATE_DIR, 'extensions', manifest.id);
    try { fs.mkdirSync(dataDir, { recursive: true }); } catch {}
    const capabilities = new Set(manifest.capabilities);
    const api = {
      id: manifest.id,
      manifest,
      dataDir,
      log: (...args) => this.log(`[ext:${manifest.id}]`, ...args),
      paths: {
        pluginRoot: PLUGIN_ROOT,
        qqbotRoot: QQBOT_ROOT,
        dshState: STATE_DIR,
        qqConfig: QQ_CONFIG,
        biliConfig: BILI_CONFIG,
        biliCred: BILI_CRED,
        biliDir: BILI_AI_DIR,
        biliMcp: BILI_MJS,
      },
      // 只读配置：**没有 set**。写配置是宿主（设置页 → /api/extensions action=config）的权力。
      config: {
        get: () => this.getConfig(manifest.id),
      },
      platforms: this.platforms,
      registerPlatform: (adapter) => {
        const dispose = this.platforms.register(adapter, `extension:${manifest.id}`);
        disposers.push(dispose);
        return dispose;
      },
      registerRoute: (method, routePath, handler) => {
        const normalizedMethod = String(method ?? 'GET').toUpperCase();
        const normalizedPath = `/${String(routePath ?? '').replace(/^\/+/, '')}`;
        if (typeof handler !== 'function') throw new Error('route handler 必须是函数');
        const record = { method: normalizedMethod, path: normalizedPath, handler };
        routes.push(record);
        return () => {
          const index = routes.indexOf(record);
          if (index >= 0) routes.splice(index, 1);
        };
      },
      /**
       * 注册**绝对路径**路由（宿主统一套守卫）。从 subplugins 迁过来的功能用它保住原 URL，
       * 例如 /dsh-coreecho/api/watch-history —— 客户端硬编码的地址因此不用动。
       * 停用扩展时路由会被摘掉（disposer 进 disposers）。
       */
      registerApi: (pathname, handler) => {
        const p = String(pathname ?? '').trim();
        if (!p.startsWith('/')) throw new Error(`registerApi: path 必须以 / 开头（收到 ${p}）`);
        if (typeof handler !== 'function') throw new Error('registerApi: handler 必须是函数');
        if (typeof this.registerHostRoute !== 'function') throw new Error('registerApi: 宿主没有提供路由注册器');
        const dispose = this.registerHostRoute('api', p, handler);
        if (typeof dispose === 'function') disposers.push(dispose);
        return dispose;
      },
      /** 当前角色（只读；切换角色后每次调用都重新读）。 */
      currentCharacter: () => {
        try {
          const c = typeof this.currentCharacter === 'function' ? this.currentCharacter() : null;
          return c ? { id: c.id, name: c.name, epoch: c.epoch } : null;
        } catch (error) {
          this.log(`[ext:${manifest.id}] 读当前角色失败：${error?.message ?? error}`);
          return null;
        }
      },
      /** 统一回包（扩展不自己拼 res，避免各处编码/头部不一致）。 */
      json: (res, code, body) => {
        if (typeof this.json !== 'function') throw new Error('json: 宿主没有提供统一回包');
        return this.json(res, code, body);
      },
      on: (event, handler) => {
        const dispose = this.on(event, handler);
        disposers.push(dispose);
        return dispose;
      },
      emit: (event, payload) => this.emit(event, payload),
      // ── 以下两个句柄曾经是裸的（可写），2026-11-21 起收窄成只读契约（P3）──
      // 设计稿 §5：扩展对 core 只读不改；写统一走宿主（memory-card 宿主是唯一写者）。
      // 砍链一刀（2026-12-01）：原 api.memory 门面只装 QQ⇄B站 同步链的五个函数，
      // 链删后门面为空壳——空壳会制造「有记忆能力」的错觉，整块摘掉（test-core-service-wiring 同步改）。
      bridge: this.bridgeSafe(manifest),
      core: this.coreService(manifest),
      qq: {
        readConfig: () => readJson(QQ_CONFIG, {}),
      },
      crypto: { randomUUID: () => crypto.randomUUID() },
    };
    // 强能力走白名单：bili.run 会 execFile 跑插件自带 B站工具链，只有 manifest 显式声明才发放。
    if (capabilities.has('bili.run')) {
      api.bili = Object.freeze({ run: (args = [], options = {}) => this.execBili(args, options) });
    }
    // QQ / B站 板块写门面（深度拆分，capability 门控）：独立命名空间，不逃 assertNoWriteChannels。
    const qq = this.qqFacade(manifest);
    if (Object.keys(qq).length) api.qqWrites = qq;
    const bili = this.biliFacade(manifest);
    if (Object.keys(bili).length) api.biliWrites = bili;
    assertNoWriteChannels(api, manifest.id);
    return api;
  }

  execBili(args = [], { timeoutMs = 120_000 } = {}) {
    return new Promise((resolve) => {
      execFile(findNodeExe(), [BILI_MJS, ...args.map(String)], {
        cwd: path.dirname(BILI_MJS),
        timeout: Math.max(1000, Math.min(600_000, Number(timeoutMs) || 120_000)),
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      }, (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error?.code ?? 0,
          out: String(stdout ?? '').slice(-20_000),
          err: String(stderr ?? '').slice(-4000),
        });
      });
    });
  }

  // ── 只读门面（Phase 1 契约收窄，设计稿 §5）────────────────────────────
  // 规则：暴露的每个方法都必须是「读」或「订阅」；原句柄里的写函数
  // （start/stop/restart/call）**不出现在扩展 API 上**——不是约定，是不存在。

  /** 桥接：只读状态。启动/停止/重启/调用是宿主与管理员的权力。 */
  bridgeSafe(manifest) {
    const source = this.bridge ?? {};
    const readOnly = {};
    if (typeof source.status === 'function') readOnly.status = source.status;
    return Object.freeze(readOnly);
  }

  /** CORE 只读契约：扩展从这里拿 core 的判断（没有宿主注册时为 null，调用方兜底）。 */
  coreService(manifest) {
    if (!this.core) return null;
    return Object.freeze(this.core);
  }

  /** 只挑 source 里真实是函数的键，冻成只读子面（宿主注入的是写原语，调用方按 signature 用）。 */
  #pick(source, keys) {
    if (!source || typeof source !== 'object') return Object.freeze({});
    const out = {};
    for (const key of keys) {
      if (typeof source[key] === 'function') out[key] = source[key];
    }
    return Object.freeze(out);
  }

  /**
   * QQ 板块写门面（深度拆分，capability 门控）。
   * 每个子面都是一个「窄动词桶」：宿主注入的是收敛后的实现（启停桥接 / SnowLuma / 模式 / 鱼群保护快照），
   * 扩展只拿到函数引用，拿不到文件句柄、进程控制权或裸配置写入——写仍只有一个入口（宿主实现）。
   */
  qqFacade(manifest) {
    const caps = new Set(manifest.capabilities ?? []);
    const src = this.qq ?? {};
    const facade = {};
    if (caps.has('qq.lifecycle') && src.bridge) {
      facade.bridge = this.#pick(src.bridge, ['status', 'start', 'stop', 'restart', 'call']);
    }
    if (caps.has('qq.snowluma') && src.snowluma) {
      facade.snowluma = this.#pick(src.snowluma, ['launch', 'stop', 'install', 'diagnose', 'accounts', 'loadAccount', 'normalize', 'report']);
    }
    if (caps.has('qq.mode') && src.mode) {
      facade.mode = this.#pick(src.mode, ['get', 'write']);
    }
    if (caps.has('qq.guard') && src.guard) {
      facade.guard = this.#pick(src.guard, ['read']);
    }
    return Object.freeze(facade);
  }

  /**
   * B站 板块写门面（深度拆分，capability 门控）。
   * 命名空间刻意与只读门面（api.bridge.status / api.config.get）分开，shape 见 CAPABILITY_GATES 注释。
   */
  biliFacade(manifest) {
    const caps = new Set(manifest.capabilities ?? []);
    const src = this.bili ?? {};
    const facade = {};
    if (caps.has('bili.config') && src.config) {
      facade.config = this.#pick(src.config, ['write']);
    }
    if (caps.has('bili.scheduler') && src.scheduler) {
      facade.scheduler = this.#pick(src.scheduler, ['status', 'start', 'stop', 'reset']);
    }
    if (caps.has('bili.qr') && src.qr) {
      facade.qr = this.#pick(src.qr, ['accounts', 'poll', 'start', 'verify', 'cancel']);
    }
    if (caps.has('bili.automation') && src.automation) {
      facade.automation = this.#pick(src.automation, ['snapshot', 'timeoutMute', 'shareNow', 'notifyTest', 'approvePending', 'rejectPending', 'resetAccount', 'writeCookie', 'deps', 'pending', 'notifyConfig']);
    }
    if (caps.has('bili.fishguard') && src.fishguard) {
      facade.fishguard = this.#pick(src.fishguard, ['read']);
    }
    if (caps.has('bili.session') && src.session) {
      facade.session = this.#pick(src.session, ['applyPermission']);
    }
    if (caps.has('bili.verifyuser') && src.verifyuser) {
      facade.verifyuser = this.#pick(src.verifyuser, ['check']);
    }
    return Object.freeze(facade);
  }

  /** 找到扩展注册的自定义路由（供主 HTTP 分发）。 */
  routeFor(id, method, routePath) {
    const record = this.active.get(id);
    if (!record) return null;
    const normalizedMethod = String(method ?? 'GET').toUpperCase();
    const normalizedPath = `/${String(routePath ?? '').replace(/^\/+/, '')}`;
    return record.routes.find((route) => route.method === normalizedMethod && route.path === normalizedPath) ?? null;
  }

  async activateEnabled() {
    const results = [];
    for (const manifest of this.discover()) {
      if (!this.isEnabled(manifest.id)) continue;
      results.push({ id: manifest.id, ...(await this.activate(manifest.id)) });
    }
    return results;
  }

  async deactivateAll() {
    for (const id of [...this.active.keys()]) await this.deactivate(id);
  }

  describe() {
    const manifests = this.discover();
    return manifests.map((manifest) => ({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      enabled: this.isEnabled(manifest.id),
      active: this.active.has(manifest.id),
      firstParty: manifest.firstParty,
      capabilities: manifest.capabilities,
      platforms: manifest.platforms,
      author: manifest.author,
      config: this.getConfig(manifest.id),
      routes: this.active.get(manifest.id)?.routes.map((route) => `${route.method} ${route.path}`) ?? [],
    }));
  }
}
