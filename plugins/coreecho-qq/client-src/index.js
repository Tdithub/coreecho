/**
 * coreecho-qq —— QQ 渠道的整栏面板（拆分 P2-2c：从骨架长成真的设置页）
 *
 * 装的是什么：QQTab（渠道详细参数：管理员/白名单黑名单/群策略/鱼群保护/仿真（2026-12-01
 * 起两代并一档，只剩 reserved2 那套）/唤醒潜水/发送节奏/黑话学习/花费统计/省钱清单）+ 一条和 CoreEcho 面板一模一样的保存条。
 *
 * 数据从哪来：**coreecho 的 cordis 服务**（ctx.get("coreecho.settings")）。
 * 为什么不能自带一份数据层：那样就是双份草稿脑裂 —— P2-1（commit 2e7d326）就是为消灭它。
 * 为什么不能走 React context / kit 模块单例：kit 源码被两份 esbuild 各打一份，
 *   createContext 跑两遍 = 两个不同 context 对象，跨 bundle 天然不通（见 coreecho store.js 头注释）。
 * 为什么在**调用点**取服务而不是 apply() 里取：apply 的执行顺序没有保证，coreecho 的 apply
 *   晚于本包时装配期只会拿到 undefined，面板永久报「拿不到服务」（假故障）。官方先例同样是
 *   调用点取（dsh-client-ui-entry-customization src/client/index.ts:45）。
 * 为什么用 ctx.get 而不是写进 inject：inject 是硬依赖 —— 停 coreecho 会连带拖坏本包，
 *   而本包设计上是可单独停用/单独存在的（P0 真机已验 set_bundle 能停用）。
 *
 * 主题：内容必须包在 .qbw-app 里 —— kit/styles.js 的 CSS 变量挂在 `.qbw-app,.qbw-jump`
 * 而不是 :root（P9 深色修复的结果）。不包它，整套控件会退成浅色兜底 hex。
 *
 * 判别器（真机脚本靠它认人）：根类名 .qbw-app .qbw-channel。coreecho 的壳画 .qbw-side
 * 纵向板块条，本面板**不画**它 —— 所以「coreecho 壳已卸载」的判据是 `.qbw-side` 不在，
 * 不是 `.qbw-app` 不在（后者在 P2-2c 之前成立，之后两边都有 .qbw-app，必须换锚点）。
 */
import { setReact } from "../../coreecho-ui/kit/runtime.js";
import { initSettingsCtx } from "../../coreecho-ui/kit/settings-context.js";
import { useStyleOnce } from "../../coreecho-ui/kit/styles.js";
import { Btn, StatusDot } from "../../coreecho-ui/kit/ui.js";
import { QQTab } from "./tabs/QQTab.js";
import { QQ_FIELDS, TOOL_LABELS, QQ_ADV_CATEGORIES } from "./qq-fields.js";

window.__ModuleLoader__.load({
  id: "coreecho-qq",
  factory: (require) => {
    const React = require("react");
    const { createElement: h, useEffect, useState } = React;
    setReact(React);
    // 本 bundle 自己的 context 对象（kit 被各打一份，和 coreecho 那个不是同一个 —— 无所谓，
    // QQTab 也在本 bundle 里，Provider 和 consumer 天然配对）。
    const SettingsCtx = initSettingsCtx();

    const SETTINGS_SERVICE = "coreecho.settings";
    const NAV_SERVICE = "coreecho.nav";

    // 宿主 coreecho 的 API 前缀（P0 真机验过：第二个 bundle 能调第一个 bundle 注册的路由）。
    // 注意本面板现在**不直接打它** —— 读写都走 store 服务，由 coreecho 的 store.js 发请求。
    // 留着是给「接入自测」用的：它能证明跨 bundle 的 URL 仍然可达（P3 后端外移前的基线证据）。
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

    function QQChannelPanel() {
      useStyleOnce();
      const store = getSettings();
      const snap = useStoreSnapshot(store);
      // 「接入自测」卡的状态（P0 遗留的直连探针，现在只是佐证，不参与渲染主流程）
      const [probe, setProbe] = useState({ loading: false, ok: false, error: "" });
      const [jumpMsg, setJumpMsg] = useState("");
      // 服务重读用的心跳：coreecho 晚于本包加载时，首帧拿不到 store，落进回落卡；
      // 点「重试」要重新读一次服务 —— getSettings() 是渲染期取值，所以只要触发重渲染就行。
      const [retryTick, setRetryTick] = useState(0);

      // 挂载时把数据拉齐：概览每次刷新（连接状态是这页的头部信息），
      // 配置只在**没读过**时读 —— 无脑重读会冲掉用户在 CoreEcho 那边改了还没保存的草稿
      //（和 coreecho 的壳同一套语义，commit 2e7d326 定的规矩）。
      useEffect(() => {
        if (!store) return;
        store.loadOverview();
        if (store.getSnapshot().qq === null) store.loadConfig();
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

      // 挂载自动跑一次直连探针：ui-p0.mjs 的 ③ 只轮询屏幕文本、不点按钮（P0.5 时它是点的，
      // P2-2c 起渠道面板的自测卡属于「附带证据」而不是「待操作界面」），不自动跑就永远没有结论。
      useEffect(() => {
        runProbe();
      }, []);

      // ── 服务没拿到：不渲染半截页面，给一条能行动的错误（§1.7）──
      if (!store || !snap) {
        return h("div", { className: "qbw-app qbw-channel" },
          h("div", { className: "qbw-shell" },
            h("header", { className: "qbw-head" },
              h("div", { className: "qbw-head-id" },
                h("p", { className: "qbw-kicker" }, "DeepSeek Harness · CoreEcho · QQ 渠道"),
                h("h3", { className: "qbw-title" }, "QQ 渠道详设"),
                h("p", { className: "qbw-sub" }, "详细参数在独立插件 coreecho-qq 里，草稿和 CoreEcho 面板共用同一份。"),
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
      const bridge = overview?.bridge ?? {};
      const qqStart = unified?.platforms?.start?.qq !== false;

      // ctx 面：QQTab（:440）与 kit 控件（components.js:70 notify / :208 markInvalid）要的键全喂齐。
      // 和 coreecho 壳的 ctx 逐字同形，只差 openNotices / onResource —— 那两个是本壳没有的弹层，
      // 而 QQTab 不碰它们（grep 全树只有 tabs/QQTab.js:440 一处 useSettings()）。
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
              h("p", { className: "qbw-kicker" }, "DeepSeek Harness · CoreEcho · QQ 渠道"),
              h("h3", { className: "qbw-title" }, "QQ 渠道详设"),
              h("p", { className: "qbw-sub" }, "桥接参数、白名单、群策略、仿真与节奏 —— 这些不属于 CoreEcho 的渠道卡，属于渠道自己。")),
            h("div", { className: "qbw-head-right" },
              h("div", { className: "qbw-dots" },
                // 状态胶囊可点跳转（2026-11-30，用户 m04859）：这枚胶囊报的是「桥接活没活」，
                // 而桥接的启停与端口/PID 都在 CoreEcho 的渠道卡上 —— 点它就过去。
                // 版本号不可点（它不指代任何一个页面），保持原来的 span。
                // 平台排版 v3（2026-11-30，用户 m05130）：「平台」板块并入「扩展」，
                // 渠道卡现在是扩展板块的第一节 → 目标 id 从 "platforms" 换成 "extensions"。
                // ⚠️ "platforms" 现在既不是板块 id 也不是页签 id，goTab 到它会渲染空白。
                h(StatusDot, { ok: qqStart && bridge.running && bridge.ok, warn: qqStart && bridge.running && !bridge.ok,
                  onClick: () => goTab("extensions"), title: "跳到 CoreEcho 的「扩展」板块（桥接启停、端口、PID 在上方渠道卡）" },
                  qqStart ? (bridge.running ? (bridge.ok ? "QQ 桥接" : "桥接异常") : "桥接未运行") : "QQ 关"),
                h(StatusDot, null, `v${overview?.version ?? "—"}`)),
              h(Btn, { kind: "qbw-btn2", onClick: backToCoreEcho }, "跳回 CoreEcho"))),
          h("div", { className: "qbw-body" },
            h("div", { className: "qbw-hint", style: { marginBottom: "8px" } },
              store ? "✓ 已拿到 coreecho.settings 服务（同一份草稿，与 CoreEcho 面板共享，改在哪边都是它）"
                : `✗ 拿不到 coreecho.settings 服务 —— coreecho 未启用或尚未加载`),
            err ? h("div", { className: "qbw-err", style: { marginBottom: "8px" } }, err) : null,
            invalidCount ? h("div", { className: "qbw-err", style: { marginBottom: "8px" } },
              `✗ ${invalidCount} 个 JSON 字段语法错误，保存已被拦截（code: invalid.json-syntax）。改对后再保存，或点「重新读取」还原。`) : null,
            warnings?.length ? h("div", { className: "qbw-warnbox", style: { marginBottom: "8px" } },
              h("div", { style: { fontWeight: 700, marginBottom: "4px" } }, "⚠️ 已保存，但有以下提示："),
              warnings.map((warning, index) => h("div", { key: index }, warning))) : null,
            notes?.length ? h("div", { className: "qbw-hint", style: { marginBottom: "8px" } }, notes.join(" ")) : null,
            jumpMsg ? h("div", { className: "qbw-hint", style: { marginBottom: "8px" } }, jumpMsg) : null,
            // key 固定：本面板只有一个页签，不需要像 coreecho 那样按 tab 重挂载放进场动画
            h("div", { className: "qbw-pane", key: "qq-detail" }, h(QQTab)),
            // 接入自测：P0/P0.5/P2-2b 的脚手架。它证的仍是同一件事 ——
            // 本 bundle 能打到宿主注册的路由、能拿到宿主的服务。
            // 常驻可见、不收进 <details>：折叠内容不进 innerText，而 ui-p0.mjs / ui-p22b-nav.mjs
            // 的判据全是 body.innerText 文本探测（真机教训）。
            // ⚠️ 位置（2026-12-02，用户 m07971 第 2 点）：它必须在 .qbw-body 里面。
            // 原来它是 .qbw-shell 的兄弟、直接挂在 .qbw-app 下，而 .qbw-app 是
            // `display:flex; flex-direction:row` —— 于是这一块和整个壳抢横向空间，
            // 右侧被它占掉三分之二，正文明明是整栏面板却只剩一条窄缝。
            h("div", { className: "qbw-group", style: { marginTop: "14px" } },
              h("h4", null, "接入自测（P0 / P0.5 / P2-2b）"),
              h("div", { className: "qbw-hint" },
                "回跳自测（P0.5）：本面板不占侧栏，只能从 CoreEcho「扩展」板块最上面的渠道卡跳进来，所以它必须能跳回去。" +
                "跳转信道自测（P2-2b）：QQTab 的「去目的页」「去 B站 页」两张指路卡的目标留在 coreecho，" +
                "而此刻壳被卸载 —— 走的是 store.js 的 createNavChannel() pending 分支。"),
              h("div", { className: "qbw-actions" },
                h(Btn, { kind: "qbw-btn2", onClick: () => goTab("purpose") }, "跳去「目的」页"),
                h(Btn, { kind: "qbw-btn2", onClick: () => goTab("bili") }, "跳去「B站」页"),
                h(Btn, { kind: "qbw-btn2", onClick: runProbe, disabled: probe.loading }, probe.loading ? "读取中…" : "直连宿主 /overview")),
              probe.ok ? h("div", { className: "qbw-ok" }, "✓ 拿到了 coreecho 宿主的 /overview 响应（跨 bundle URL 可达）") : null,
              probe.error ? h("div", { className: "qbw-err" }, `✗ 调不到宿主路由：${probe.error}`) : null)),
          h("div", { className: "qbw-foot" },
            h(Btn, {
              onClick: () => store.save(true),
              disabled: !!busy || !dirty || invalidCount > 0 || unified?.platforms?.start?.qq === false,
              title: invalidCount > 0 ? "有 JSON 字段语法错误，先改对再保存"
                : (unified?.platforms?.start?.qq === false ? "QQ 启动开关已关闭；先打开再重启" : "保存配置并重启 QQ 桥接，让 QQ 侧设置立即生效"),
            }, busy === "save" ? "保存中…" : "保存并生效"),
            h(Btn, { kind: "qbw-btn2", onClick: () => store.save(false), disabled: !!busy || !dirty || invalidCount > 0, title: invalidCount > 0 ? "有 JSON 字段语法错误，先改对再保存" : "只写配置文件；QQ 侧要下次重启桥接才生效" }, "仅保存（不重启）"),
            h(Btn, { kind: "qbw-btn2", onClick: store.reset, disabled: !!busy || !dirty }, "撤销改动"),
            h(Btn, { kind: "qbw-btn2", onClick: store.reload, disabled: !!busy }, "重新读取"),
            h("span", { className: "spacer" }),
            dirty ? h("span", { className: "qbw-dirty" }, `● ${dirtyCount ? `已改 ${dirtyCount} 处，` : ""}还没保存（改了不点保存 = 没生效）`) : h("span", { className: "qbw-ok" }, "已保存")),
        ),
        toastText ? h("div", { className: "qbw-toast", role: "status" }, toastText) : null,
      );

      return h(SettingsCtx.Provider, { value: ctx }, view);
    }

    function QQChannelIcon(props) {
      const size = props?.size ?? 20;
      return h("svg", {
        viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": "true",
        fill: "none", stroke: "currentColor", strokeWidth: "1.6",
        strokeLinecap: "round", strokeLinejoin: "round",
      },
        h("rect", { x: "3.5", y: "5.5", width: "17", height: "12", rx: "3" }),
        h("path", { d: "M7.5 10.5h9M7.5 13.5h5.5", opacity: ".7" }),
      );
    }

    const NS = "coreecho-qq";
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
          ctx.slots.register({ name: "main", key: NS }, QQChannelPanel),
          "coreecho-qq: channel panel"),
        "coreecho-qq: channel panel",
      );
      // 1 图标方案（m01349 定案）：**不注册 sidebar.panellist**。
      // 入口只有 CoreEcho 一枚图标，渠道面板靠 coreecho 的 ctx.layout.selectPanel("coreecho-qq") 跳进来。
      // 停用本 bundle 后 main 的 key 消失，coreecho 那边的跳转按钮会自然落到 goTab 兜底
      //（layout 契约：未注册 key 抛 `layout.selectPanel: main panel "x" is not registered` 并保持原选择）。
      // P0 曾注册过这条图标并真机 7/7 验通（commit 54c3cf2），现按定案撤下；
      // 图标形态的验收脚本留在 scripts/ui-p0.mjs 里，改回 3 图标时把下面注释的代码放回来即可：
      // ctx.effect(
      //   () => ctx.slots.inject("sidebar.panellist", () =>
      //     ctx.slots.register({ name: "sidebar.panellist", id: NS, order: 10, label: "QQ 渠道" }, QQChannelIcon),
      //     "coreecho-qq: sidebar icon"),
      //   "coreecho-qq: sidebar icon",
      // );
    }

    return { inject, apply, QQChannelPanel, QQ_FIELDS, TOOL_LABELS, QQ_ADV_CATEGORIES };
  },
});
