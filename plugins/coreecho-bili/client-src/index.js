/**
 * coreecho-bili —— B站 渠道的整栏面板（拆分 P3-B：与 coreecho-qq 同构）
 *
 * 装的是什么：BiliTab（渠道详细参数：账号/作息/口味/分享/互动/额度/四类动态/
 * 鱼群判定与保护/倾听/日记与推送/视频缓存/工具链 + 观看历史与点赞历史）。
 *
 * 数据从哪来：**coreecho 的 cordis 服务**（ctx.get("coreecho.settings")）。
 * 规矩与 coreecho-qq 完全一致，那里的头注释（为什么不能自带数据层、为什么不能走
 * React context / kit 模块单例、为什么在调用点取服务、为什么用 ctx.get 不进 inject）
 * 逐条适用于本包，不重复抄一遍。
 *
 * 与 QQ 壳的三个实际差异（读码定出来的，不是照抄方便）：
 *  1. BiliTab（:601）除了 bili/unified 还解构 **normalizedQq + setQqPath** ——
 *     QqShareSection（:43）写的 biliBridge.* 物理上在 QQ 配置里（语义「源 B站 → 目标 QQ」）。
 *     所以 ctx 必须照样喂这两个键，否则分享段直接炸。
 *  2. 保存条**不按 QQ 启动开关置灰**。后端 save(true) 只重启 QQ 桥接
 *     （lib/index.js:1456-1465），开关关掉时它推一条 warning 跳过重启、写盘照样成功；
 *     照抄 QQ 壳的 `disabled: start.qq === false` 会让「QQ 关了就不能改 B站 设置」，
 *     那是拆分新造的 bug，不是行为对齐。
 *  3. BiliTab 不调 goTab（grep 全树只有 :601 一处 useSettings()，无跳转），
 *     所以本壳的跳转信道只服务于「跳回 CoreEcho」与自测卡的两个跳转按钮。
 *
 * 主题：内容必须包在 .qbw-app 里 —— kit/styles.js 的 CSS 变量挂在 `.qbw-app,.qbw-jump`
 * 而不是 :root。不包它，整套控件会退成浅色兜底 hex。
 *
 * 判别器（真机脚本靠它认人）：根类名 .qbw-app .qbw-channel。coreecho 的壳画 .qbw-side
 * 纵向板块条，本面板**不画**它 —— 所以「coreecho 壳已卸载」的判据是 `.qbw-side` 不在。
 */
import { setReact } from "../../coreecho-ui/kit/runtime.js";
import { initSettingsCtx } from "../../coreecho-ui/kit/settings-context.js";
import { useStyleOnce } from "../../coreecho-ui/kit/styles.js";
import { Btn, StatusDot } from "../../coreecho-ui/kit/ui.js";
import { BiliTab } from "./tabs/BiliTab.js";
import { BILI_FIELDS, QQ_BILI_SHARE_FIELDS, BILI_ADV_CATEGORIES } from "./bili-fields.js";

window.__ModuleLoader__.load({
  id: "coreecho-bili",
  factory: (require) => {
    const React = require("react");
    const { createElement: h, useEffect, useState } = React;
    setReact(React);
    // 本 bundle 自己的 context 对象（kit 被各打一份，和 coreecho 那个不是同一个 —— 无所谓，
    // BiliTab 也在本 bundle 里，Provider 和 consumer 天然配对）。
    const SettingsCtx = initSettingsCtx();

    const SETTINGS_SERVICE = "coreecho.settings";
    const NAV_SERVICE = "coreecho.nav";

    // 宿主 coreecho 的 API 前缀（P0 真机验过：第二个 bundle 能调第一个 bundle 注册的路由）。
    // 本面板渲染主流程**不直接打它** —— 读写都走 store 服务，由 coreecho 的 store.js 发请求。
    // 留着是给「接入自测」用的：证明跨 bundle 的 URL 仍然可达（P3 后端外移前的基线证据）。
    const HOST_API = "/dsh-coreecho/api";

    async function get(path) {
      const res = await fetch(`${HOST_API}${path}`, { headers: { accept: "application/json" } });
      let data = {};
      try { data = await res.json(); } catch { /* 非 JSON 响应按空对象处理 */ }
      if (!res.ok) {
        const err = new Error(data?.error || `HTTP ${res.status}`);
        err.status = res.status;
        err.code = data?.code || "";
        throw err;
      }
      return data;
    }

    /**
     * 订阅 coreecho 暴露的草稿 store。
     * 和 coreecho 的 useStoreSnapshot 是同一段逻辑的副本（不能 import 宿主源码：那是反向依赖），
     * 也一样用 useState+useEffect 而不是 useSyncExternalStore —— 桩 React 表里没这个 hook，
     * 而渲染冒烟是拆分阶段唯一能抓「漏 import 标识符」的门禁。
     * store 可能是 null（coreecho 没启用/还没加载），那时不订阅、返回 null。
     */
    function useStoreSnapshot(store) {
      const [snap, setSnap] = useState(() => store?.getSnapshot() ?? null);
      useEffect(() => {
        if (!store) { setSnap(null); return undefined; }
        // 挂载到订阅之间可能已经有人写过（本面板先挂、coreecho 后写），补读一次。
        setSnap(store.getSnapshot());
        return store.subscribe(() => setSnap(store.getSnapshot()));
      }, [store]);
      return snap;
    }

    // 宿主 layout 服务（selectPanel）。apply() 里绑一次，组件里用。
    let ctxLayout = null;
    // coreecho 的两个服务**不在装配期取**（见文件头注释），只留 ctx，渲染/点击时现取。
    let ctxRef = null;
    const getSettings = () => ctxRef?.get?.(SETTINGS_SERVICE) ?? null;
    const getNav = () => ctxRef?.get?.(NAV_SERVICE) ?? null;

    function BiliChannelPanel() {
      useStyleOnce();
      const store = getSettings();
      const snap = useStoreSnapshot(store);
      // 「接入自测」卡的状态（直连探针，只是佐证，不参与渲染主流程）
      const [probe, setProbe] = useState({ loading: false, ok: false, error: "" });
      const [jumpMsg, setJumpMsg] = useState("");
      // 服务重读用的心跳：coreecho 晚于本包加载时，首帧拿不到 store，落进回落卡；
      // 点「重试」要重新读一次服务 —— getSettings() 是渲染期取值，所以只要触发重渲染就行。
      const [retryTick, setRetryTick] = useState(0);

      // 挂载时把数据拉齐：概览每次刷新（连接状态是这页的头部信息），
      // 配置只在**没读过**时读 —— 无脑重读会冲掉用户在 CoreEcho 那边改了还没保存的草稿
      //（和 coreecho / coreecho-qq 的壳同一套语义，commit 2e7d326 定的规矩）。
      useEffect(() => {
        if (!store) return;
        store.loadOverview();
        if (store.getSnapshot().bili === null) store.loadConfig();
      }, [store]);

      // 跳回 coreecho 的某个页签：走信道（壳此刻没挂 → 必落 pending），再 selectPanel 让它重挂载。
      // §1.7 不许静默失效：拿不到信道或切栏失败，必须把话留在屏幕上。
      const goTab = (tabId) => {
        const nav = getNav();
        if (!nav) {
          setJumpMsg(`✗ 拿不到 ${NAV_SERVICE} 服务 —— coreecho 未启用或还没加载，跳不过去。`);
          return false;
        }
        const wentLive = nav.go(tabId);
        try {
          ctxLayout?.selectPanel("coreecho");
        } catch (e) {
          setJumpMsg(`✗ selectPanel("coreecho") 失败：${e?.message || e}`);
          return false;
        }
        setJumpMsg(wentLive ? `已切回 CoreEcho 的「${tabId}」页签（壳正挂着，当场翻页）` : `已把「${tabId}」交给下次挂载，并切回 CoreEcho`);
        return true;
      };
      const backToCoreEcho = () => {
        try {
          ctxLayout?.selectPanel("coreecho");
          setJumpMsg("已切回 CoreEcho");
        } catch (e) {
          setJumpMsg(`✗ selectPanel("coreecho") 失败：${e?.message || e}`);
        }
      };

      const runProbe = async () => {
        setProbe({ loading: true, ok: false, error: "" });
        try {
          await get("/overview");
          setProbe({ loading: false, ok: true, error: "" });
        } catch (e) {
          setProbe({ loading: false, ok: false, error: `${e.message}${e.code ? `（${e.code}）` : ""}` });
        }
      };

      // 挂载自动跑一次直连探针：验收脚本只轮询屏幕文本、不点按钮（与 coreecho-qq 同一套判据），
      // 不自动跑就永远没有结论。
      useEffect(() => {
        runProbe();
      }, []);

      // ── 服务没拿到：不渲染半截页面，给一条能行动的错误（§1.7）──
      if (!store || !snap) {
        return h("div", { className: "qbw-app qbw-channel" },
          h("div", { className: "qbw-shell" },
            h("header", { className: "qbw-head" },
              h("div", { className: "qbw-head-id" },
                h("p", { className: "qbw-kicker" }, "DeepSeek Harness · CoreEcho · B站 渠道"),
                h("h3", { className: "qbw-title" }, "B站 渠道详设"),
                h("p", { className: "qbw-sub" }, "详细参数在独立插件 coreecho-bili 里，草稿和 CoreEcho 面板共用同一份。"),
              ),
            ),
            h("div", { className: "qbw-body" },
              h("div", { className: "qbw-card" },
                h("h4", null, "✗ 拿不到 coreecho.settings 服务"),
                h("p", null, "本面板不自己存配置（那样就是双份草稿）。现在取不到宿主的服务，说明 coreecho 没启用、或还没加载完。"),
                h("div", { className: "qbw-actions" },
                  h(Btn, { onClick: backToCoreEcho }, "跳回 CoreEcho"),
                  h(Btn, { kind: "qbw-btn2", onClick: () => setRetryTick((n) => n + 1) }, "重试（重新取一次）"),
                ),
                h("p", { className: "qbw-hint" }, retryTick ? `已重读 ${retryTick} 次，仍取不到。` : "宿主 coreecho 可能刚启用、服务还没装配完，稍等或点重试。"),
                jumpMsg ? h("div", { className: "qbw-hint" }, jumpMsg) : null,
              ),
            ),
          ),
        );
      }

      const {
        qq, bili, unified, normalizedQq, overview, busy, dirty, dirtyCount,
        invalidFields, warnings, notes, err, toastText,
      } = snap;
      const biliStart = unified?.platforms?.start?.bili !== false;

      // ctx 面：BiliTab（:601）与 kit 控件（components.js:70 notify / :208 markInvalid）要的键全喂齐。
      // 和 coreecho 壳的 ctx 逐字同形（含 setQqPath/normalizedQq —— QqShareSection 写 biliBridge.* 要用），
      // 只差 openNotices / onResource —— 那两个是本壳没有的弹层，BiliTab 不碰它们。
      const ctx = {
        qq, bili, unified, normalizedQq,
        setQqPath: store.setQqPath, setBiliPath: store.setBiliPath, setUnifiedPath: store.setUnifiedPath,
        setAdmin: store.setAdmin,
        overview, busy, setBusy: store.setBusy,
        dirty, dirtyCount, invalidFields, markInvalid: store.markInvalid,
        notify: store.notify, reload: store.reload, save: store.save,
        goTab,
        setAdminDiscardContext: store.setAdminDiscardContext,
      };

      const invalidCount = Object.keys(invalidFields).length;

      const view = h("div", { className: "qbw-app qbw-channel" },
        h("div", { className: "qbw-shell" },
          h("header", { className: "qbw-head" },
            h("div", { className: "qbw-head-fx", "aria-hidden": "true" }),
            h("div", { className: "qbw-head-id" },
              h("p", { className: "qbw-kicker" }, "DeepSeek Harness · CoreEcho · B站 渠道"),
              h("h3", { className: "qbw-title" }, "B站 渠道详设"),
              h("p", { className: "qbw-sub" }, "作息、口味、分享与额度、鱼群保护、倾听、日记与凭据 —— 这些不属于 CoreEcho 的渠道卡，属于渠道自己。")),
            h("div", { className: "qbw-head-right" },
              h("div", { className: "qbw-dots" },
                // 砍链一刀：原「B站」胶囊读 overview?.bili（= biliToQqStatus 的 B 向状态面，
                // available=简报是否生成 / enabled=通道开关），那条链已删，胶囊随之移除 ——
                // 硬留着只会永远「未就绪」假报错。渠道活没活看「生物钟」那一枚。
                // 状态胶囊可点跳转（2026-11-30，用户 m04859）：生物钟的启停与「启动开关」在
                // CoreEcho 的渠道卡上（本页只有作息参数），点它就过去。
                // 「生物钟」跳的是板块（本页就是渠道面板），版本号不可点（不指代任何一页）。
                // 平台排版 v3（2026-11-30，用户 m05130）：「平台」板块并入「扩展」，
                // 渠道卡现在是扩展板块的第一节 → 目标 id 从 "platforms" 换成 "extensions"。
                // ⚠️ "platforms" 现在既不是板块 id 也不是页签 id，goTab 到它会渲染空白。
                h(StatusDot, { ok: biliStart && overview?.scheduler?.running,
                  onClick: () => goTab("extensions"), title: "跳到 CoreEcho 的「扩展」板块（生物钟启停、启动开关在上方渠道卡）" },
                  biliStart ? "生物钟" : "生物钟关"),
                h(StatusDot, null, `v${overview?.version ?? "—"}`)),
              h(Btn, { kind: "qbw-btn2", onClick: backToCoreEcho }, "跳回 CoreEcho"))),
          h("div", { className: "qbw-body" },
            h("div", { className: "qbw-hint", style: { marginBottom: "8px" } },
              store ? "✓ 已拿到 coreecho.settings 服务（同一份草稿，与 CoreEcho 面板共享，改在哪边都是它）"
                : "✗ 拿不到 coreecho.settings 服务 —— coreecho 未启用或尚未加载"),
            err ? h("div", { className: "qbw-err", style: { marginBottom: "8px" } }, err) : null,
            invalidCount ? h("div", { className: "qbw-err", style: { marginBottom: "8px" } },
              `✗ ${invalidCount} 个 JSON 字段语法错误，保存已被拦截（code: invalid.json-syntax）。改对后再保存，或点「重新读取」还原。`) : null,
            warnings?.length ? h("div", { className: "qbw-warnbox", style: { marginBottom: "8px" } },
              h("div", { style: { fontWeight: 700, marginBottom: "4px" } }, "⚠️ 已保存，但有以下提示："),
              warnings.map((warning, index) => h("div", { key: index }, warning))) : null,
            notes?.length ? h("div", { className: "qbw-hint", style: { marginBottom: "8px" } }, notes.join(" ")) : null,
            jumpMsg ? h("div", { className: "qbw-hint", style: { marginBottom: "8px" } }, jumpMsg) : null,
            // key 固定：本面板只有一个页签，不需要像 coreecho 那样按 tab 重挂载放进场动画
            h("div", { className: "qbw-pane", key: "bili-detail" }, h(BiliTab)),
            // 接入自测：与 coreecho-qq 同一套脚手架，证的仍是同一件事 ——
            // 本 bundle 能打到宿主注册的路由、能拿到宿主的服务。
            // 整卡常驻可见，不收进 <details>：折叠内容不进 innerText，验收脚本全是文本探测。
            // ⚠️ 位置（2026-12-02，用户 m07971 第 2 点）：必须在 .qbw-body 里面。
            // 原来它挂在 .qbw-app 下、和整个 .qbw-shell 平级，而 .qbw-app 是 flex row，
            // 于是这一块跟正文抢横向空间，详情页正文被压成一条窄缝。
            h("div", { className: "qbw-group", style: { marginTop: "14px" } },
              h("h4", null, "接入自测（P3-B）"),
              h("div", { className: "qbw-hint" },
                "本面板不占侧栏，只能从 CoreEcho「扩展」板块最上面的渠道卡跳进来，所以它必须能跳回去。" +
                "跳转信道自测：此刻 coreecho 的壳被卸载，两个跳转按钮走的是 store.js 的 createNavChannel() pending 分支，" +
                "回到 CoreEcho 后才由挂载 effect 消费 —— 「目的」与「概览」都在 coreecho 那边，不在本面板里。"),
              h("div", { className: "qbw-actions" },
                h(Btn, { kind: "qbw-btn2", onClick: () => goTab("purpose") }, "跳去「目的」页"),
                h(Btn, { kind: "qbw-btn2", onClick: () => goTab("overview") }, "跳去「概览」页"),
                h(Btn, { kind: "qbw-btn2", onClick: runProbe, disabled: probe.loading }, probe.loading ? "读取中…" : "直连宿主 /overview")),
              probe.ok ? h("div", { className: "qbw-ok" }, "✓ 拿到了 coreecho 宿主的 /overview 响应（跨 bundle URL 可达）") : null,
              probe.error ? h("div", { className: "qbw-err" }, `✗ 调不到宿主路由：${probe.error}`) : null)),
          h("div", { className: "qbw-foot" },
            h(Btn, {
              onClick: () => store.save(true),
              disabled: !!busy || !dirty || invalidCount > 0,
              title: invalidCount > 0 ? "有 JSON 字段语法错误，先改对再保存"
                : "保存配置并重启 QQ 桥接。后端只有这一条重启通道；B站 侧的作息/分享改动按她自己的调度生效，不依赖这次重启。",
            }, busy === "save" ? "保存中…" : "保存并生效"),
            h(Btn, { kind: "qbw-btn2", onClick: () => store.save(false), disabled: !!busy || !dirty || invalidCount > 0, title: invalidCount > 0 ? "有 JSON 字段语法错误，先改对再保存" : "只写配置文件；要下次重启桥接才生效" }, "仅保存（不重启）"),
            h(Btn, { kind: "qbw-btn2", onClick: store.reset, disabled: !!busy || !dirty }, "撤销改动"),
            h(Btn, { kind: "qbw-btn2", onClick: store.reload, disabled: !!busy }, "重新读取"),
            h("span", { className: "spacer" }),
            dirty ? h("span", { className: "qbw-dirty" }, `● ${dirtyCount ? `已改 ${dirtyCount} 处，` : ""}还没保存（改了不点保存 = 没生效）`) : h("span", { className: "qbw-ok" }, "已保存")),
        ),
        toastText ? h("div", { className: "qbw-toast", role: "status" }, toastText) : null,
      );

      return h(SettingsCtx.Provider, { value: ctx }, view);
    }

    function BiliChannelIcon(props) {
      const size = props?.size ?? 20;
      return h("svg", {
        viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": "true",
        fill: "none", stroke: "currentColor", strokeWidth: "1.6",
        strokeLinecap: "round", strokeLinejoin: "round",
      },
        h("rect", { x: "3", y: "6.5", width: "18", height: "11", rx: "2.5" }),
        h("path", { d: "M10 10.2l4 1.8-4 1.8z", opacity: ".75" }),
      );
    }

    const NS = "coreecho-bili";
    // 'layout' 必须在 inject 名单里，ctx.layout 才会被装配（P0.5 真机教训，见 coreecho 同款注释）。
    const inject = ["slots", "layout"];

    function apply(ctx) {
      // layout 是可选服务（同 coreecho 的处理）：老宿主 / 非 Web 平台拿不到它，
      // 面板本身不受影响，只是「跳回 CoreEcho」按钮降级成提示文案。
      ctxLayout = ctx.layout ?? null;
      // coreecho 的两个服务（草稿 store + 跳转信道）**不在这里取**：apply 顺序没有保证，
      // coreecho 晚于本包时此刻只会拿到 undefined → 面板永久假报「拿不到服务」。
      // 所以只留 ctx 引用，由组件在渲染/点击时现取（用 ctx.get 而不是写进 inject：
      // inject 是硬依赖，停 coreecho 会连带拖坏本包）。
      ctxRef = ctx;
      ctx.effect(
        () => ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: NS }, BiliChannelPanel),
          "coreecho-bili: channel panel"),
        "coreecho-bili: channel panel",
      );
      // 1 图标方案（m01349 定案）：**不注册 sidebar.panellist**。
      // 入口只有 CoreEcho 一枚图标，渠道面板靠 coreecho 的 ctx.layout.selectPanel("coreecho-bili") 跳进来。
      // 停用本 bundle 后 main 的 key 消失，coreecho 那边的跳转按钮会自然落到 goTab 兜底
      //（layout 契约：未注册 key 抛 `layout.selectPanel: main panel "x" is not registered` 并保持原选择）。
      // 图标形态的验收脚本与 coreecho-qq 共用 scripts/ui-p0.mjs 的判据，改回 3 图标时把下面注释放开即可：
      // ctx.effect(
      //   () => ctx.slots.inject("sidebar.panellist", () =>
      //     ctx.slots.register({ name: "sidebar.panellist", id: NS, order: 11, label: "B站 渠道" }, BiliChannelIcon),
      //     "coreecho-bili: sidebar icon"),
      //   "coreecho-bili: sidebar icon",
      // );
    }

    return { inject, apply, BiliChannelPanel, BILI_FIELDS, QQ_BILI_SHARE_FIELDS, BILI_ADV_CATEGORIES };
  },
});
