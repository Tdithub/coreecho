/**
 * 拆分 P2-1：配置草稿数据层从 QQBIliWhaleSection 里抽出来，变成模块级 store。
 *
 * 为什么要抽（不是重构洁癖，是拆分的地基）：
 *   DSH 的 `main` 是 **keyed** slot —— 选中 "coreecho-qq" 时 coreecho 的整栏组件
 *   被**卸载**。而这些草稿（qq/bili/unified/touched/invalid/configStamps）
 *   原先全长在它的 useState 里，于是渠道面板挂载期间没有任何人持有草稿。
 *   若让渠道包自带一份数据层，就是**双份 draft 脑裂**：coreecho 的 voice(:150)/purpose(:208)/
 *   advanced(:11)/memory(:13)/bili(:601) 五个页都在写 qq 切片（实测 grep useSettings）。
 *   所以草稿必须离开组件生命周期。
 *
 * 为什么走 cordis 服务而不是 React context：
 *   kit 源码被 coreecho 与 coreecho-qq **两份 esbuild 各自打进各的 bundle**，
 *   `createContext` 会跑两遍 → 两个不同的 context 对象，跨 bundle 天然不通。
 *   模块级单例同理只在本 bundle 内有效。跨 bundle 只有一条正道：
 *   coreecho `ctx.provide("coreecho.settings", face)`，渠道侧 `ctx.get("coreecho.settings")`
 *   带 undefined 检查（官方先例 = dsh-client-ui-entry-customization/src/client/index.ts:45
 *   `ctx.get('pluginNavigation')?.openList()`；契约见 dsh-cordis-client-runner
 *   src/client/providers.ts:44-46 与 guard.ts:220 —— ctx.get 不要求 inject 声明，
 *   ctx.<name> 直接属性访问才要求（guard.ts:196-208））。
 *
 * 快照稳定性：derived（normalizedQq / dirty / dirtyCount）在**写入时**算好塞进快照，
 *   getSnapshot() 只返回同一个对象引用，直到下次 mutate 才换引用。
 *   否则每次读都新建对象 → 订阅方每次都重渲染。
 *
 * 行为等价是本阶段的唯一验收标准：下面每个方法的逻辑逐字搬自原 index.js:164-445，
 *   只把 setState 换成 state 突变 + recompute()。
 */
import { api } from "../../coreecho-ui/kit/api.js";
import { clone, setPath } from "../../coreecho-ui/kit/utils.js";
import { useEffect, useState } from "../../coreecho-ui/kit/runtime.js";

/**
 * 订阅 store 快照。
 *
 * 为什么不用 useSyncExternalStore：桩 React（scripts/test-client-render.mjs 的 React 表）
 * 里没有这个 hook —— 渲染冒烟是拆分阶段唯一能抓「漏 import 标识符」的门禁，
 * 用它就得同时改桩，等于把门禁和实现绑在一起改。useState + useEffect 是等价写法，
 * 且快照引用稳定（见 recompute），不会因订阅抖动重复渲染。
 */
export function useStoreSnapshot(store) {
  const [snap, setSnap] = useState(() => store.getSnapshot());
  useEffect(() => {
    // 挂载到订阅之间可能已经有人写过（渠道面板先挂、coreecho 后写），补读一次。
    setSnap(store.getSnapshot());
    return store.subscribe(() => setSnap(store.getSnapshot()));
  }, [store]);
  return snap;
}

export function createSettingsStore() {
  const state = {
    overview: null,
    qq: null,
    bili: null,
    unified: null,
    configStamps: null,
    saved: "",
    touched: new Set(),
    invalidFields: {},
    busy: "",
    adminDiscardContext: false,
    err: "",
    warnings: [],
    notes: [],
    toastText: "",
  };

  let snapshot = null;
  const listeners = new Set();
  let notifyTimer = 0;

  // 派生字段 + 新快照引用。砍链一刀：原 normalizedQq 会按 biliToQqToggle 折算
  // biliBridge.memory.enabled（QQ⇄B站 同步链的跨切片草稿键），那条链已删——
  // 现在 normalizedQq 就只是 qq 的深拷贝，供 QqShareSection 等消费者读有效值。
  function recompute() {
    let normalizedQq = state.qq;
    if (state.qq) {
      normalizedQq = clone(state.qq);
    }
    state.normalizedQq = normalizedQq;
    state.dirtyCount = state.touched.size;
    // 有过字段改动、或存在 JSON 语法错误即算脏。
    // 单行不换行：这条公式被 test-client-contract 逐字钉着（P4a 的整串 JSON 比较回归）。
    state.dirty = !!(state.qq && state.bili && state.unified && (state.touched.size > 0 || Object.keys(state.invalidFields).length > 0));
    snapshot = { ...state };
  }

  function emit() {
    recompute();
    for (const l of [...listeners]) l();
  }

  recompute(); // 首个快照（未加载态）也要有稳定引用

  const markTouched = (path) => {
    const key = Array.isArray(path) ? path.join(".") : String(path);
    if (!state.touched.has(key)) state.touched = new Set(state.touched).add(key);
  };

  const loadOverview = async () => {
    try { const r = await api("/overview"); state.overview = r; emit(); } catch (e) { state.err = `读取概览失败：${e.message}`; emit(); }
  };
  const loadConfig = async () => {
    state.err = "";
    try {
      const r = await api("/config");
      state.qq = r.qq ?? {};
      state.bili = r.bili ?? {};
      state.unified = r.unified ?? {};
      state.configStamps = r.stamps ?? null;
      state.warnings = [];
      state.notes = [];
      state.saved = JSON.stringify({ qq: r.qq ?? {}, bili: r.bili ?? {}, unified: r.unified ?? {} });
      state.touched = new Set();
      state.invalidFields = {};
      emit();
    } catch (e) { state.err = `读取配置失败：${e.message}`; emit(); }
  };

  const setQqPath = (path, value) => { markTouched(path); state.qq = clone(state.qq ?? {}); setPath(state.qq, path, value); emit(); };
  const setBiliPath = (path, value) => { markTouched(path); state.bili = clone(state.bili ?? {}); setPath(state.bili, path, value); emit(); };
  const setUnifiedPath = (path, value) => { markTouched(path); state.unified = clone(state.unified ?? {}); setPath(state.unified, path, value); emit(); };
  // 管理员卡片：QQ 和 B站 两个标签页改的是同一个 unified.admin。
  const setAdmin = (next) => setUnifiedPath(["admin"], next);

  const setBusy = (v) => { state.busy = v; emit(); };
  const setErr = (v) => { state.err = v; emit(); };
  const setConfigStamps = (v) => { state.configStamps = v; emit(); };
  const setWarnings = (v) => { state.warnings = v; emit(); };
  const setNotes = (v) => { state.notes = v; emit(); };
  const setAdminDiscardContext = (v) => { state.adminDiscardContext = v; emit(); };

  // 字段级校验（P4b）：JSON 语法错误登记在这里，保存前拦截。
  // 不拦截的话，JsonCell 解析失败时不调 onChange，保存会把旧值写回去，用户输入被静默丢掉（UI-AND-CONSOLE §四 #5）。
  const markInvalid = (key, info) => {
    const cur = state.invalidFields[key] ?? null;
    if (!info) {
      if (!cur) return;
      const next = { ...state.invalidFields };
      delete next[key];
      state.invalidFields = next;
    } else {
      if (cur && cur.code === info.code && cur.message === info.message) return;
      state.invalidFields = { ...state.invalidFields, [key]: info };
    }
    emit();
  };

  // 浮层文案（字符串）。真正的通知函数叫 notify —— 两者别同名，否则会被误当函数传（2026-10-30）。
  const notify = (message) => {
    state.toastText = message;
    emit();
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => { state.toastText = ""; emit(); }, 4000);
  };

  const save = async (restartBridge = false) => {
    // P4b：有 JSON 语法错误就不写盘 —— 否则写回去的是旧值，用户刚打的字全丢。
    const invalidKeys = Object.keys(state.invalidFields);
    if (invalidKeys.length) {
      const first = state.invalidFields[invalidKeys[0]];
      state.err = `无法保存：有 ${invalidKeys.length} 个 JSON 字段语法错误（code: ${first.code}；hint: 先把标红的 JSON 改对，或点「重新读取」还原）`;
      emit();
      notify(`✗ 有 ${invalidKeys.length} 个 JSON 字段语法错误，已阻止保存`);
      return;
    }
    // 默认关闭；只有「从关到开」才弹确认，避免每次保存都打扰。
    const wasRolloverOn = (() => {
      try { return JSON.parse(state.saved || "{}").unified?.socialV2?.context?.rolloverEnabled === true; } catch { return false; }
    })();
    const willRolloverOn = state.unified?.socialV2?.context?.rolloverEnabled === true;
    if (!wasRolloverOn && willRolloverOn) {
      const ok = window.confirm([
        "开启「会话太长自动换新会话」后：",
        "",
        "• 当前上下文超过阈值时，下一轮会新建 DSH 会话；",
        "• 旧会话停止并归档，聊天上下文不再续接，只靠交接摘要和记忆卡接上；",
        "• 可能出现忘了前文、回答不连贯；",
        "• 换会话后缓存要重建，短期费用/延迟可能上升。",
        "",
        "默认关闭，只建议明确需要控制长期上下文费用时开启。确定开启？",
      ].join("\n"));
      if (!ok) { state.busy = ""; emit(); return; }
    }
    state.busy = "save"; state.err = ""; state.warnings = []; state.notes = [];
    emit();
    const resetSessions = state.adminDiscardContext;
    const shouldRestart = restartBridge || resetSessions;
    try {
      let r;
      try {
        r = await api("/config", { method: "POST", body: { qq: state.normalizedQq, bili: state.bili, unified: state.unified, restartBridge: shouldRestart, resetSessions, baseStamp: state.configStamps } });
      } catch (e) {
        // 409：配置在加载后被别处改过。不要盲目覆盖 —— 提示重新读取。
        if (/CONFIG_STALE|已被别处修改/.test(String(e.message))) {
          // 不要把 409 里的 stamps 直接套到当前 draft 上：那会让“再点一次保存”
          // 覆盖掉别人刚写的配置。必须显式「重新读取」后再改。
          state.err = `保存被拒绝：${e.message}。请点「重新读取」后再改。`;
          emit();
          notify(`⚠️ ${e.message}`);
          return;
        }
        throw e;
      }
      if (r.qq) state.qq = r.qq;
      if (r.bili) state.bili = r.bili;
      if (r.unified) state.unified = r.unified;
      // 保存成功后同步版本戳；否则下一次保存会拿旧戳，被自己的第一次写盘判成 CONFIG_STALE。
      if (r.stamps) state.configStamps = r.stamps;
      state.saved = JSON.stringify({ qq: r.qq ?? state.normalizedQq, bili: r.bili ?? state.bili, unified: r.unified ?? state.unified });
      state.touched = new Set();
      state.invalidFields = {};
      if (resetSessions) state.adminDiscardContext = false;
      const resetDone = r.sessionsReset === true || r.biliSessionsReset === true;
      const nextWarnings = Array.isArray(r.warnings) ? r.warnings : [];
      const nextNotes = Array.isArray(r.notes) ? r.notes : [];
      state.warnings = nextWarnings;
      state.notes = nextNotes;
      emit();
      notify(`✓ 已保存${resetSessions ? (resetDone ? "，已重置相关会话上下文" : "，没有可重置的在线会话") : ""}${r.bridge ? (r.bridge.ok ? "，桥接已重启" : "，桥接重启失败") : ""}${nextWarnings.length ? "（有提示）" : ""}`);
      await loadOverview();
    } catch (e) { state.err = `保存失败：${e.message}`; state.warnings = []; state.notes = []; emit(); } finally { state.busy = ""; emit(); }
  };

  const reload = async () => { await loadOverview(); await loadConfig(); };

  const reset = () => {
    const parsed = JSON.parse(state.saved);
    state.qq = parsed.qq;
    state.bili = parsed.bili;
    state.unified = parsed.unified;
    state.adminDiscardContext = false;
    state.touched = new Set();
    state.invalidFields = {};
    emit();
    notify("已撤销未保存的改动");
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadOverview, loadConfig, reload, save, reset,
    setQqPath, setBiliPath, setUnifiedPath, setAdmin,
    markInvalid, notify,
    setBusy, setErr, setConfigStamps, setWarnings, setNotes, setAdminDiscardContext,
  };
}

/** 本 bundle 内的唯一实例。跨 bundle 靠 ctx.provide("coreecho.settings", store)。 */
export const settingsStore = createSettingsStore();

/** 服务名：渠道 bundle 用 ctx.get(SETTINGS_SERVICE) 拿同一份草稿。 */
export const SETTINGS_SERVICE = "coreecho.settings";

/**
 * 拆分 P2-2b：页签跳转信道（跨 bundle 的「去 CoreEcho 的某个页签」）。
 *
 * 为什么单独一刀：QQTab 里有两张指路卡 —— goTab?.("purpose")（:523）与 goTab?.("bili")（:554），
 * 而「目的」与「B站」页留在 coreecho。QQTab 一旦搬进 coreecho-qq，它手上的 goTab 就必须能
 * 「把 coreecho 叫到前台并落在指定页签」，否则那两张卡变成死按钮（§1.7 不允许静默失效）。
 *
 * 两种状态都要照顾，这是 keyed slot 带来的麻烦：
 *   · coreecho 的壳**正挂着**（用户在 CoreEcho 面板里，渠道包只是被嵌进来或刚跳走又跳回）
 *     → 直接调壳注册的 setTab，不重新挂载，体验是「当场翻页」。
 *   · 壳**被卸载**（用户停在 coreecho-qq 整栏面板上）
 *     → 没有人持有 tab 状态，只能把目标记成 pending，等 selectPanel("coreecho")
 *     让壳重新挂载时由 useState 初始化器取走。
 * 只写 setter 不做 pending，第二种情况会丢跳转；只做 pending 不写 setter，第一种情况
 * 会白白重挂载一次（滚动位置与展开态全丢）。所以两边都要。
 */
export function createNavChannel() {
  let liveSetter = null;      // 壳挂载时注册的 setTab
  let pendingTab = null;      // 壳没挂载时攒着的目标
  const listeners = new Set();

  return {
    /** 壳挂载：交出自己的 setTab，并清掉属于自己的 pending（避免下次挂载误吃陈旧目标）。 */
    attach(setTab) {
      liveSetter = setTab;
      return () => { if (liveSetter === setTab) liveSetter = null; };
    },
    /** 壳初始化时取走 pending（取完即清，只生效一次）。 */
    takePending() {
      const t = pendingTab;
      pendingTab = null;
      return t;
    },
    /**
     * 跳转请求。渠道侧用法：`nav?.go("purpose")`，随后自己调
     * ctx.layout.selectPanel("coreecho")（信管不管面板切换，只管目标页签）。
     * 壳内用法就是老的 goTab 语义。
     */
    go(tabId) {
      if (liveSetter) { liveSetter(tabId); return true; }
      pendingTab = tabId;
      for (const l of [...listeners]) l();
      return false;
    },
    /** 仅供真机探针/调试读，不参与渲染。 */
    peek() { return { hasLiveSetter: !!liveSetter, pending: pendingTab }; },
  };
}

export const settingsNav = createNavChannel();

/** 服务名：渠道 bundle 用 ctx.get(NAV_SERVICE)?.go(tabId)。 */
export const NAV_SERVICE = "coreecho.nav";
