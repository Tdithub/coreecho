import { fmtTime, fmtBytes, parseIdListText, flatten, inferKind, clone, getPath, pathKeys, setPath, p, labelize, flattenFields, parseBudgetInput, formatBudgetInput, fmtMoney, fmtTokenNum, fmtBudgetValue, budgetRatio, fmtPercent } from "../../coreecho-ui/kit/utils.js";
import { setReact } from "../../coreecho-ui/kit/runtime.js";
import { initSettingsCtx } from "../../coreecho-ui/kit/settings-context.js";
import { ProgressBar, StatusDot, Btn } from "../../coreecho-ui/kit/ui.js";
import { api, browseNative, API } from "../../coreecho-ui/kit/api.js";
import { CSS_TAG, CSS, useStyleOnce } from "../../coreecho-ui/kit/styles.js";
// 拆分 P3-B：BILI_FIELDS / QQ_BILI_SHARE_FIELDS 随 BiliTab 搬进 coreecho-bili，
// 本文件只剩 Browse（VoiceTab / ToolDependencies 用），不再 import 字段表。
import { Row, ListInput, Field, FieldGroups, JsonCell, AreaButton, AreaModalCard, SettingsModal, Section, AdvancedSettings, IdListEditor, WindowsEditor, ErrorModal, NUMS } from "../../coreecho-ui/kit/components.js";
import { ExtensionsTab } from "./tabs/ExtensionsTab.js";
import { AdvancedTab } from "./tabs/AdvancedTab.js";
import { DiagnosticsTab } from "./tabs/DiagnosticsTab.js";
import { CharactersTab } from "./tabs/CharactersTab.js";
import { OverviewTab } from "./tabs/OverviewTab.js";
import { PurposeTab } from "./tabs/PurposeTab.js";
// 拆分 P3-B：BiliTab 已搬进 coreecho-bili，本 bundle 不再 import 它。
import { VoiceTab } from "./tabs/VoiceTab.js";
import { MemoryTab } from "./tabs/MemoryTab.js";
import { ToolDependencies } from "./tabs/ToolDependencies.js";
import { NotificationBell } from "./panel/NotificationBell.js";
import { WhaleMark, WhaleParticles } from "./panel/WhaleMark.js";
import { SettingsJumpCard } from "./panel/SettingsJumpCard.js";
import { CoreEchoPanelIcon } from "./panel/CoreEchoPanelIcon.js";
import { bindPanelNav, openMonitorPanel, hasPanelNav, CHANNEL_PANEL } from "./panel/panel-nav.js";
// 拆分 P2-1：配置草稿数据层（模块级 store）+ 订阅 hook + 跨 bundle 服务名。
import { settingsStore, useStoreSnapshot, SETTINGS_SERVICE, settingsNav, NAV_SERVICE } from "./store.js";

/**
 *  rfcore —— 客户端半边：DSH 左侧栏的「CoreEcho」全局面板。
 *
 * 这是合体后唯一的设置入口。11 个平铺页签（寻址真源，id 不可改）按 IA v5 收敛成 5 个板块：
 *   平台（概览 + 工具依赖）/ 心智（角色 + 目的 + 语音）/ 记忆 / 扩展（扩展包 + QQ + B站）/ 维护（诊断 + 全部参数）
 * 定位：CoreEcho 是全局 AI 助手，QQ / B站 只是她说话的渠道 —— 平台板块只管接得上、跑得起来，
 * 渠道的详细参数归扩展包。
 *
 * 数据流：本组件 ⇄ /dsh-coreecho/api/*（同源 fetch）⇄ 原生配置文件。
 * 不制造第二份配置：QQ 仍写 <coreecho>/config.json，B站仍写
 * ~/.dsh/coreecho/bili.config.json，跨域设置写 ~/.dsh/coreecho/config.json。
 */
window.__ModuleLoader__.load({
  id: "coreecho",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const {
      createElement: h,
      useCallback,
      useEffect,
      useMemo,
      useRef,
      useState,
    } = React;
    setReact(React);
    const SettingsCtx = initSettingsCtx();


    // ── 主组件 ──────────────────────────────────────────────────────────────
    // 「QQ」页签 = QQ 扩展（extensions/qq）的界面：模式/群策略/鱼群保护/SnowLuma 账号。
    // 「B站」页签 = B站 扩展（extensions/bili）的界面：账号/分享/参数 + 观看历史。
    // 扩展停用时整个页签隐藏（概览里的入口也跟着隐藏），去「扩展 → 功能扩展」重新打开。
    // 页签注册表：数据表驱动（P3）。needs = 该页签依赖的扩展 id；扩展停用 = 页签隐藏，直落（旧书签/跳转）给回落卡。
    // 扩展 slot 后延：ExtensionHost 目前只做后端 registerApi 路由、不提供 UI，QQ/B站 组件仍内联在 client-src；
    // 等宿主支持「扩展 manifest 声明 UI」后，扩展往本表 append {id,label,component,needs} 即完成 slot 化。
    // 平铺页签表（仍以旧 id 为准）：它是「寻址」的唯一真源 —— 跨 tab 跳转（goTab）、
    // 后端限制事件里的 evidence.tab、旧书签都还传这些 id，所以 id 一个都不能改。
    const TAB_REGISTRY = [
      { id: "overview", label: "概览", component: OverviewTab },
      { id: "characters", label: "角色", component: CharactersTab },
      { id: "purpose", label: "目的", component: PurposeTab },
      // 拆分 P2-2c：QQ 详设的组件已搬进独立 bundle coreecho-qq（QQTab.js 在这里不存在了）。
      // id 保留 —— 它是寻址真源（后端 evidence.tab、旧跳转、goTab("qq") 都还传这个 id），
      // 一个都不能改；只是渲染变成回落卡（见 renderEntry 的 moved 分支）。
      // needs 也保留：扩展 extensions/qq 停用 = 渠道 bundle 也没有界面可言，
      // 回落卡要说清两件事（搬走了 / 扩展停了），所以 moved 判在 needs 判之前。
      { id: "qq", label: "QQ", moved: CHANNEL_PANEL.qq, needs: "qq" },
      { id: "voice", label: "语音", component: VoiceTab },
      // 拆分 P3-B：B站 详设的组件已搬进独立 bundle coreecho-bili（BiliTab.js 在这里不存在了）。
      // 与 qq 同一套规矩：id 与 needs 都保留（寻址真源不能改），渲染走 moved 回落卡。
      { id: "bili", label: "B站", moved: CHANNEL_PANEL.bili, needs: "bili" },
      { id: "memory", label: "记忆", component: MemoryTab },
      { id: "extensions", label: "扩展", component: ExtensionsTab },
      { id: "tool-deps", label: "工具依赖", component: ToolDependencies },
      { id: "advanced", label: "全部参数", component: AdvancedTab },
      { id: "diag", label: "诊断", component: DiagnosticsTab },
    ];
    // 侧边栏 IA（v5，2026-11-29）：11 个平铺页签收敛成 5 个板块，按「心智/记忆是本体、
    // 平台是渠道」的设计稿定位归类（不再是 P6 的 4 板块把一切都塞进「扩展」抽屉）。
    //   sections = 该板块的落地页，进去按顺序全部渲染；
    //   subs     = 板块内的二级页，点进去只渲染那一个组件（内容区顶部出胶囊条）。
    // 平台板块只做连接状态：overview 现在是「每渠道一张注册表卡」，卡片上贴着该渠道
    // 独有的启停钮；QQ/B站 的「详细参数」不属于平台板块，它们在独立 bundle（coreecho-qq /
    // coreecho-bili）的整栏面板里，入口就是那张卡的「打开 X 详设 →」。目的/语音是意志与
    // 表达，归「心智」。
    // 平台排版 v2（2026-11-30，用户 m04347）：tool-deps 从平台板块挪到扩展板块 —— 它装着
    // SnowLuma 安装与「一键启动」这类装机/聚合动作，本来就不是某个渠道的连接状态；把它留在
    // 平台页会让同一批运行态在两页里各显示一遍。
    // 板块 id 自成一级寻址；板块 id 与旧页签 id 混用同一份 state，所以 setTab("qq")（旧跳转/
    // 后端 evidence.tab）仍按 TAB_REGISTRY 的 id 命中它所属板块的二级页，与板块怎么排无关。
    // 平台排版 v3（2026-11-30，用户 m05130「在平台和扩展里都可以打开这个入口，其实功能上有
    // 重复了，平台并入扩展里面吧」）：「平台」这一级板块取消，overview 成为扩展板块的第一个
    // 落地节 —— 五板变四板。理由不是省一个按钮，而是 v2 之后两板各持一半渠道相关内容，
    // 「打开 QQ 详设」在平台页的渠道卡上有、扩展页的扩展包卡上也有，同一件事两个落点，
    // 用户不知道该记哪个。合并后一屏从上到下 = 渠道连接状态 → 装机与一键启停 → 扩展包管理，
    // 正好是「接上 → 跑起来 → 再加能力」的顺序，详设入口只留渠道卡那一份。
    // ⚠️ 陷阱：platforms 从此不再是板块 id，也不是页签 id。任何 setTab("platforms") /
    // goTab("platforms") 都会让 groupOf() 返回 null → renderTab() 渲染空白。配置路径
    // ["platforms","start",…] 与 ["platforms","hideConsoles"] 是另一回事（那是 unified
    // config.json 里的键），不受影响，别一起改。
    const NAV = [
      { id: "mind", label: "心智", ico: "✦", sections: ["characters"], subs: ["purpose", "voice"] },
      { id: "memory", label: "记忆", ico: "◈", sections: ["memory"], subs: [] },
      // 拆分 P3-B：两个渠道的二级页都不在本壳了（组件在各自的 bundle 里）。扩展板块于是
      // 从「扩展包管理落地页」扩成「装机依赖 + 一键启动 + 扩展包管理」—— v2 的聚合启停落点；
      // v3 再把渠道连接状态卡（overview）接在最前面。
      { id: "extensions", label: "扩展", ico: "◇", sections: ["overview", "tool-deps", "extensions"], subs: [] },
      { id: "maintain", label: "维护", ico: "◉", sections: ["diag", "advanced"], subs: [] },
    ];
    // 默认落点 = 扩展板块：进去第一眼就是各渠道的连接状态卡（原平台板块的全部内容），
    // 往下滑是装机依赖与一键启停。原来 DEFAULT_TAB 是 "platforms"，那个板块 id 已不存在。
    const DEFAULT_TAB = "extensions";
    // P8 面板头：一级板块的标题与一句话说明。切板块时头部跟着换，替代旧弹窗里那句固定的 qbw-sub。
    // 平台排版 v3：platforms 这一项随板块一起删（它不再是板块 id，留着也永远命中不到）。
    const PAGE_META = {
      mind: { title: "心智", sub: "人格卡、主动找主人的目的、说话与发声方式——她是本体，平台只是她说话的嘴" },
      memory: { title: "记忆", sub: "记忆卡、向量召回与容量" },
      // 平台排版 v3：这里现在是「渠道连接状态 + 装机依赖 + 一键启动 + 扩展包管理」。
      // 两个渠道的详设都不在本壳（在 coreecho-qq / coreecho-bili 的整栏面板里）。
      extensions: { title: "扩展", sub: "渠道连接状态、一键启动、SnowLuma 安装，以及功能扩展包的管理" },
      maintain: { title: "维护", sub: "自检、日志、备份恢复，以及全部参数的原始视图" },
    };
    // 纵向导航图标（IA v5：一板块一枚线性 svg。平台排版 v3 之后是四枚）。ico 字段里的字符
    // 是 P6 的占位，面板改成真图形后字符只留给老布局兜底用，所以两套并存。
    // 描边一律 currentColor：颜色由 .qbw-nav-item 的 color 继承，本文件不出现十六进制
    //（scripts/test-ui-contrast.mjs 第 7 条会 walk 除 styles.js 外的每个 client-src/*.js）。
    // 原 platforms 那枚（三个节点接一条总线）随板块一起删了 —— NAV 里不再有那个 id，
    // navIco() 也拿不到它，留着就是死代码。渠道卡的图形表达在 OverviewTab 的每张卡里，
    // 不需要板块图标再担一次「我是渠道」这个语义。
    const NAV_ICONS = {
      // 心智 = 四角星（一点灵光，不是流程图标）
      mind: [
        h("path", { key: "a", d: "M12 2.8l2.1 6.1 6.1 2.1-6.1 2.1L12 19.2l-2.1-6.1L3.8 11l6.1-2.1z" }),
        h("path", { key: "b", d: "M18.6 3.2v3.2M20.2 4.8H17", opacity: ".55" }),
      ],
      memory: [
        h("path", { key: "a", d: "M9.5 3.5A3 3 0 0 0 7 8.2 3.4 3.4 0 0 0 6 15a3.2 3.2 0 0 0 3.5 4.6A2.8 2.8 0 0 0 15 20a2.6 2.6 0 0 0 4-3.6A3.3 3.3 0 0 0 18.6 8 3.1 3.1 0 0 0 15 4.4a3.3 3.3 0 0 0-5.5-.9z" }),
        h("path", { key: "b", d: "M12 7v10", opacity: ".5" }),
      ],
      extensions: [
        h("path", { key: "a", d: "M12 3l7.5 4.3v8.6L12 20.2 4.5 15.9V7.3z" }),
        h("path", { key: "b", d: "M12 12l7.5-4.7M12 12v8.2M12 12L4.5 7.3", opacity: ".55" }),
      ],
      maintain: [
        h("path", { key: "a", d: "M3 12h4l2.5-5 3 9L15 12h6" }),
      ],
    };
    const navIco = (id) => h("svg", {
      viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
      strokeWidth: "1.6", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true",
    }, ...(NAV_ICONS[id] ?? []));
    // 背景气泡层：14 颗，数值写死（不用 Math.random）——每次渲染一致，也不会因热更跳位置。
    // 只给几何与节奏，颜色全在 styles.js 的 .qbw-bubbles i 里。
    const BUBBLES = [
      { left: "4%", size: 7, dur: 17, delay: 0 }, { left: "11%", size: 4, dur: 22, delay: 3.5 },
      { left: "18%", size: 9, dur: 14, delay: 7 }, { left: "26%", size: 3, dur: 25, delay: 1.5 },
      { left: "33%", size: 6, dur: 19, delay: 10 }, { left: "41%", size: 4, dur: 23, delay: 5 },
      { left: "49%", size: 8, dur: 16, delay: 12.5 }, { left: "56%", size: 3, dur: 26, delay: 2 },
      { left: "63%", size: 5, dur: 20, delay: 8.5 }, { left: "71%", size: 7, dur: 15, delay: 14 },
      { left: "78%", size: 4, dur: 24, delay: 6 }, { left: "85%", size: 6, dur: 18, delay: 11 },
      { left: "91%", size: 3, dur: 27, delay: 4 }, { left: "97%", size: 5, dur: 21, delay: 9.5 },
    ];
    const bubbles = BUBBLES.map((b, i) => h("i", {
      key: i,
      style: { left: b.left, width: `${b.size}px`, height: `${b.size}px`, animationDuration: `${b.dur}s`, animationDelay: `${b.delay}s` },
    }));
    // needs 扩展停用时的回落卡文案（只有依赖扩展的页签会命中）。
    const EXTENSION_TAB_FALLBACK = {
      qq: { title: "QQ 扩展已停用", code: "extensions/qq", intro: "QQ 板块已经拆成一个扩展（", hint: "配置与桥接状态都还在，不用重配。" },
      bili: { title: "B站 扩展已停用", code: "extensions/bili", intro: "B站 与观看历史已经合并成一个扩展（", hint: "配置与历史数据都还在，不用重配。" },
    };
    const NAMES = { nav: "CoreEcho" };

    function QQBIliWhaleSection() {
      useStyleOnce();
      // 拆分 P2-1：配置草稿整体搬进模块级 store（client-src/store.js）。
      // 为什么必须离开组件：main 是 keyed slot，切到渠道面板时本组件被**卸载**，
      // 而 voice(:150)/purpose(:208)/advanced(:11)/memory(:13)/bili(:601) 五个页都在写
      // qq 切片 —— 草稿留在 useState 里就等于「切一次渠道，改了一半的东西全丢」。
      // 组件这边只留纯视图态（tab / 弹层开合 / 记忆卡弹窗 / 波纹）。
      // 下面按原名解构，是为了让 JSX 与 ctx 一个字都不用改（行为等价是本阶段的验收标准）。
      // 拆分 P2-2b：页签跳转走信道，不再只是本地 setTab。
      // 初始化器先取 pending —— 渠道面板（壳被卸载时）调过 nav.go("purpose") 再
      // selectPanel("coreecho") 回来，这一次挂载要落到那个页签，而不是 DEFAULT_TAB。
      const [tab, setTab] = useState(() => settingsNav.takePending() ?? DEFAULT_TAB);
      const snap = useStoreSnapshot(settingsStore);
      const {
        overview, qq, bili, unified, normalizedQq,
        touched, invalidFields,
        busy, err, warnings, notes, toastText, dirty,
      } = snap;
      const {
        setQqPath, setBiliPath, setUnifiedPath, setAdmin, markInvalid,
        setBusy, setErr, setWarnings, setNotes, setAdminDiscardContext,
        notify, save, reload, reset, loadOverview, loadConfig,
      } = settingsStore;
      // 拆分 P2-2c：moved 回落卡上「打开详设」失败时的原因（selectPanel 抛的原文）。
      // 纯视图态，不进 store —— 它不属于配置草稿，只是这一屏的错误可见（§1.7）。
      const [movedError, setMovedError] = useState("");
      // 记忆卡容量弹窗：80/90/100% 三档；页面开着时每分钟查一次（用户不一定停在「记忆」页）。
      const [memoryAlert, setMemoryAlert] = useState(null);
      const memorySnoozeRef = useRef(0);
      // 通知流抽屉的开合（P8）：受控在壳层，因为诊断页的「打开通知流」要能在面板内直接把它点开，
      // 不再走 openMonitorPanel() 跳来跳去。
      const [bellOpen, setBellOpen] = useState(false);
      // 点击波纹（v6 的小动画）：在面板范围内委托监听 pointerdown，往命中的可点控件里插一个
      // .qbw-ripple，动画结束自己摘掉。用委托而不是每个组件里各写一份 —— 控件散在 11 个 tab 里，
      // 改一处不如加一个选择器表。styles.js 里这些类都已有 position:relative;overflow:hidden。
      useEffect(() => {
        const RIPPLE_HOSTS = ".qbw-btn, .qbw-nav-item, .qbw-subnav-item, .qbw-bell, .qbw-chip, .qbw-dot-link";
        const onDown = (e) => {
          const host = e.target?.closest?.(RIPPLE_HOSTS);
          if (!host || host.disabled) return;
          const rect = host.getBoundingClientRect();
          const d = Math.max(rect.width, rect.height) * 1.15;
          const span = document.createElement("span");
          span.className = "qbw-ripple";
          span.style.width = `${d}px`;
          span.style.height = `${d}px`;
          span.style.left = `${e.clientX - rect.left - d / 2}px`;
          span.style.top = `${e.clientY - rect.top - d / 2}px`;
          host.appendChild(span);
          setTimeout(() => span.remove(), 600);
        };
        document.addEventListener("pointerdown", onDown);
        return () => document.removeEventListener("pointerdown", onDown);
      }, []);
      // 砍网盘（2026-12-02，用户 m07971 第 1 点「把网盘下载板块给砍了吧」）：
      // 这里原有 RESOURCE_LINKS / RESOURCE_NAMES / openResource / copyResourceLink 一整套
      // 和末尾那个「获取网盘资源」modal，配 4 个网盘（夸克/UC/迅雷/百度）的打开+复制。
      // 连同后端 /resources/open、/voice/packs/netdisk、lib/embedding-packs.js 的
      // openEmbeddingShare、core/vector-memory.js 的 packShareUrl/Password/Dir 一起撤掉。
      // 离线包不再有内置分发渠道：要装就一直走各卡片自己的「导入离线包…」/「导入 zip」。
      // 拆分 P2-1：loadOverview / loadConfig 的实现在 store.js。这里的挂载语义有一个必须改的点：
      // 原来每次挂载都 loadConfig()，因为草稿在 useState 里、重挂载本来就是从零开始；
      // 现在草稿活在模块级 store 里、跨卸载存活，若无脑重读就会把「切走再切回来」时
      // 还没保存的改动直接冲掉 —— 那正是本次拆分要消灭的毛病，不能自己又犯一遍。
      // 所以：配置只在第一次（store 还没数据）读；概览照旧每次挂载刷新（状态可能在别处变了）。
      useEffect(() => {
        loadOverview();
        if (settingsStore.getSnapshot().qq === null) loadConfig();
      }, []);

      // 拆分 P2-2b：壳挂着的时候把 setTab 交给跳转信道，
      // 于是渠道面板嵌进来的指路卡（或同 bundle 的任何调用方）能当场翻页；
      // 壳卸载时 attach 的清理函数收回，之后的 go() 就落进 pending 等下次挂载。
      useEffect(() => settingsNav.attach(setTab), []);

      useEffect(() => {
        let stop = false;
        const check = async () => {
          try {
            const r = await api("/memory-card");
            if (stop) return;
            if (r.enabled === false) { setMemoryAlert(null); return; }
            const s = r.status ?? {};
            const level = Math.max(Number(s.level) || 0, Number(s.alertLevel) || 0);
            const acknowledged = Number(s.acknowledgedLevel) || 0;
            if (level > acknowledged && Date.now() > memorySnoozeRef.current) {
              setMemoryAlert({ ...s, level });
            } else {
              setMemoryAlert(null);
            }
          } catch {}
        };
        check();
        const timer = setInterval(check, 60_000);
        return () => { stop = true; clearInterval(timer); };
      }, []);

      // 拆分 P2-1：setQqPath/setBiliPath/setUnifiedPath/setAdmin、dirty、normalizedQq、
      // save/reload/reset 全部搬进 store.js（逻辑逐字保留，只把 setState 换成 state 突变 + recompute）。
      // dirty 与 normalizedQq 原来是 useState/useMemo 派生，现在由 store 在写入时算好，
      // 见上面从 snap 里解构的那几行。

      // 容量弹窗的三个出口：立即压缩 / 2 小时后再提醒 / 本次不再提醒（确认到当前档位）。
      const compressMemoryCardNow = async () => {
        setBusy("mc-alert");
        try {
          const r = await api("/memory-card", { method: "POST", body: { action: "compact", targetRatio: 0.8 } });
          notify(`✓ 记忆卡已压缩（降级 ${r.steps ?? 0} 档）`);
          setMemoryAlert(null);
          setTab("memory");
          await loadOverview();
        } catch (e) { notify(`✗ ${e.message}`); } finally { setBusy(""); }
      };
      const dismissMemoryAlert = async (acknowledge) => {
        const level = Number(memoryAlert?.level) || 0;
        setMemoryAlert(null);
        if (!acknowledge) {
          memorySnoozeRef.current = Date.now() + 2 * 60 * 60 * 1000;
          return;
        }
        try { await api("/memory-card", { method: "POST", body: { action: "ack", level } }); } catch {}
      };

      if (!qq || !bili || !unified) {
        // 骨架也要是面板形态：.qbw-app 是横向 flex（导航 | 右列），所以加载态照样套 .qbw-shell。
        return h("div", { className: "qbw-app" },
          h("div", { className: "qbw-shell" },
            h("div", { className: "qbw-head" }, h("p", { className: "qbw-kicker" }, "DeepSeek Harness · CoreEcho"), h("h3", { className: "qbw-title" }, "CoreEcho"), h("p", { className: "qbw-sub" }, "正在读取配置…")),
            h("div", { className: "qbw-body" }, err ? h("div", { className: "qbw-err" }, err) : h("div", { className: "qbw-hint" }, "读取中…")),
            h("div", { className: "qbw-foot" }, h(Btn, { onClick: reload, disabled: !!busy }, "重试"))));
      }

      const bridge = overview?.bridge ?? {};
      // 砍链一刀：const biliStatus = overview?.bili 随 B 向状态面（biliToQqStatus）一起没了。
      const platformStart = overview?.platformStart ?? {};
      const qqStart = platformStart.qq !== false;
      const biliStart = platformStart.bili !== false;
      // 扩展开关：停用 = 依赖它的页签（qq/bili）从设置窗口消失。只有 needs 命中时才查这里。
      const extEnabled = (id) => {
        const ext = (overview?.extensions ?? []).find((e) => e.id === id) ?? null;
        return ext ? ext.enabled !== false : true;
      };
      const entryById = (id) => TAB_REGISTRY.find((t) => t.id === id) ?? null;
      const entryVisible = (id) => {
        const entry = entryById(id);
        return entry ? !entry.needs || extEnabled(entry.needs) : false;
      };
      // 任何 id（板块 id 或旧页签 id）→ 它所属的板块；找不到说明是未知 id，渲染空。
      // 拆分 P2-2c：moved 页签（qq）不在任何板块的 sections/subs 里，但寻址仍会命中它
      //（后端 evidence.tab、旧链接、bundle 停用时的 goTab 兜底）—— 没有这一步 groupOf("qq")
      // 返回 null，renderTab 渲染空白，回落卡永远到不了屏幕上。把它挂到「扩展」板块下渲染。
      const groupOf = (id) => NAV.find((g) => g.id === id)
        ?? NAV.find((g) => g.sections.includes(id) || g.subs.includes(id))
        ?? (entryById(id)?.moved ? NAV.find((g) => g.id === "extensions") : null)
        ?? null;
      // 侧边栏：板块恒在（板块自己的 sections 不依赖扩展），子项按 needs 过滤。
      const visibleNav = NAV.map((g) => ({ ...g, subs: g.subs.filter(entryVisible) }));

      // 拆分 P2-2c：组件搬走的页签（moved = 目标 bundle id）的回落卡。
      // 命中场景只有两种：① 后端限制事件/旧链接带着 goTab("qq") 过来；
      // ② 平台三卡的「打开 QQ 详设 →」在渠道 bundle 被停用时兜底走 goTab("qq")。
      // 两种都需要一条能行动的话，不能让页面空白（§1.7）；文案和 EXTENSION_TAB_FALLBACK
      //（扩展停用）分开 —— 那是「界面关了」，这是「界面搬到别的插件里」。
      const renderMoved = (entry) => {
        const panelId = entry.moved;
        return h("div", { className: "qbw-card", key: `moved-${entry.id}` },
          h("h4", null, `${entry.label} 详细设置已搬进独立插件`),
          h("p", null, "拆分之后 ", h("code", { className: "qbw-code" }, panelId),
            " 自己是一块面板：这一页的参数（桥接、白名单、群策略、仿真与节奏）都在那里改，",
            "草稿和 CoreEcho 共用同一份，不会有两套设置。"),
          h("p", { className: "qbw-hint" },
            "连接状态与启动开关在「扩展」板块最上面的渠道卡上 —— 这里只放渠道自己的参数。"),
          h("div", { className: "qbw-actions" },
            h(Btn, {
              onClick: () => {
                if (openMonitorPanel(panelId)) return;
                // selectPanel 抛错（未注册 = bundle 停用/没装）时留在本页说清原因，
                // 并把桥接留下的原文一起显示（panel-nav.js 写 globalThis.__qbwPanelErr）。
                setMovedError(globalThis.__qbwPanelErr || `打不开面板 ${panelId}：宿主没有 layout 服务，或该插件已停用。`);
              },
            }, `打开 ${entry.label} 详设 →`),
            h(Btn, { kind: "qbw-btn2", onClick: () => setTab("extensions") }, "去扩展板块看渠道卡")),
          movedError ? h("div", { className: "qbw-err", style: { marginTop: "6px" } }, movedError) : null,
          hasPanelNav() ? null : h("p", { className: "qbw-hint" }, "提示：宿主未提供 layout 服务，跳转按钮不可用。"));
      };
      const renderEntry = (id) => {
        const entry = entryById(id);
        if (!entry) return null;
        if (entry.moved) return renderMoved(entry);
        // 页签已隐藏，但旧书签/跳转仍可能落到这里：给一条明确出路。
        if (entry.needs && !extEnabled(entry.needs)) {
          const meta = EXTENSION_TAB_FALLBACK[entry.needs];
          if (!meta) return null;
          return h("div", { className: "qbw-card", key: `fallback-${id}` },
            h("h4", null, meta.title),
            h("p", null, meta.intro, h("code", { className: "qbw-code" }, meta.code), "）。"),
            h("p", null, "在「扩展 → 功能扩展」里重新启用它，这一页就会出现；", meta.hint),
            h("div", { className: "qbw-actions" },
              h(Btn, { onClick: () => setTab("extensions") }, "去扩展页开启")));
        }
        return h(entry.component, { key: `tab-${id}` });
      };
      const renderTab = () => {
        const group = groupOf(tab);
        if (!group) return null;
        // 落在板块 id 上 = 渲染板块全部落地页（顺序）；落在具体页签 id 上 = 只渲染它。
        const ids = tab === group.id ? group.sections : [tab];
        const nodes = ids.map(renderEntry).filter(Boolean);
        return nodes.length ? nodes : null;
      };

      const ctx = {
        qq, bili, unified, normalizedQq,
        setQqPath, setBiliPath, setUnifiedPath, setAdmin,
        overview, busy, setBusy, dirty, dirtyCount: touched.size, invalidFields, markInvalid,
        notify, reload, save,
        // 拆分 P2-2b：goTab 走跳转信道而不是裸 setTab。壳挂着时行为逐字不变
        // （信道当场调 setTab），差别只在壳卸载后仍能接单 —— 渠道面板的指路卡靠它。
        goTab: (id) => settingsNav.go(id),
        // 通知流抽屉：诊断页在面板内直接点开它，不再「跳自己」
        openNotices: () => setBellOpen(true),
        setAdminDiscardContext,
      };
      // 状态胶囊点击跳转（2026-11-30，用户 m04859「这里加个功能吧，点击可以快速跳到对应页」）。
      // 语义只有一条：胶囊报的是什么，就跳到「那个东西的归属页」。
      //   · QQ / B站 → 各自渠道 bundle 的整栏面板（详设在那里）；
      //   · 生物钟   → 「扩展」板块（平台排版 v3 之后渠道卡在这一板块的最上面，
      //     B站 卡上有 启动开关 / 生物钟 两行，全局层卡有启停结论）。
      // 渠道 bundle 停用或没装时 openMonitorPanel 返回 false（selectPanel 抛，原文留在
      // globalThis.__qbwPanelErr）—— 这时落回 setTab(旧 id)，渲染 moved 回落卡：那张卡本身就
      // 是一条能说清「界面搬到别的插件里 + 怎么再试」的出路（§1.7 不许静默失效），
      // 所以这里不再另写错误态，免得同一个失败在两处各说一遍。
      const goChannelDot = (entryId) => {
        const panel = CHANNEL_PANEL[entryId];
        if (panel && openMonitorPanel(panel)) return;
        setTab(entryId);
      };
      // P8 壳层：.qbw-app 是全出血面板（纵向导航 | 右列），不再是设置弹窗里的卡片。
      // 嵌套 = app[ bubbles, side(nav 鲸鱼+四大块+版本), shell[ head(标题+状态胶囊+铃铛), head-actions, body(告警条+subnav+pane), foot ] ]。
      // 类名一个没改（ui-shot / ui-settings-editable 认这些锚点）；只有 subnav 从 .qbw-side
      // 的缩进竖排移到了内容区顶部的胶囊条 —— 脚本里的祖先选择器要跟着去掉 .qbw-side。
      const group = groupOf(tab);
      const meta = PAGE_META[group?.id] ?? { title: "CoreEcho", sub: "QQ 的桥接与参数、B站养鱼参数、记忆卡与向量召回" };
      const subs = (group?.subs ?? []).filter(entryVisible);
      const view = h("div", { className: "qbw-app" },
        h("div", { className: "qbw-bubbles", "aria-hidden": "true" }, bubbles),
        h("nav", { className: "qbw-side", "aria-label": "CoreEcho 板块" },
          h("div", { className: "qbw-nav-mark" },
            h("div", { className: "qbw-whale-wrap" }, h(WhaleMark), h(WhaleParticles)),
            h("span", { className: "name" }, "CoreEcho")),
          visibleNav.map((g) => {
            const groupActive = group?.id === g.id;
            return h("button", {
              key: g.id,
              className: "qbw-nav-item" + (groupActive ? " on" : ""),
              onClick: () => setTab(g.id),
              "aria-current": groupActive ? "page" : undefined,
            },
              h("span", { className: "qbw-nav-ico", "aria-hidden": "true" }, navIco(g.id)),
              h("span", { className: "qbw-nav-lbl" }, g.label));
          }),
          h("div", { className: "qbw-nav-foot" },
            h("span", { className: "ver" }, `v${overview?.version ?? "—"}`))),
        h("div", { className: "qbw-shell" },
          h("header", { className: "qbw-head" },
            h("div", { className: "qbw-head-fx", "aria-hidden": "true" }),
            h("div", { className: "qbw-head-id" },
              h("p", { className: "qbw-kicker" }, "DeepSeek Harness · CoreEcho"),
              h("h3", { className: "qbw-title" }, meta.title),
              h("p", { className: "qbw-sub" }, meta.sub)),
            h("div", { className: "qbw-head-right" },
              h("div", { className: "qbw-dots" },
                h(StatusDot, { ok: qqStart && bridge.running && bridge.ok, warn: qqStart && bridge.running && !bridge.ok,
                  onClick: () => goChannelDot("qq"), title: "跳到 QQ 渠道的详细设置（独立插件 coreecho-qq）" },
                  qqStart ? "QQ" : "QQ 关"),
                h(StatusDot, { ok: biliStart && overview?.scheduler?.running,
                  warn: biliStart && !overview?.scheduler?.running,
                  onClick: () => setTab("extensions"), title: "跳到「扩展」板块看 B站 生物钟与启动开关" },
                  // 砍链一刀：原「B站」胶囊读 biliToQqStatus 的 available（B 向简报是否生成），
                  // 链删后那个指标不存在了；渠道活没活剩下的唯一实时指标就是生物钟，两枚合并，
                  // 不留两枚同源的重复（这正是本轮排版改造要消灭的东西）。
                  biliStart ? (overview?.scheduler?.running ? "B站生物钟" : "生物钟未跑") : "B站 关")),
              h(NotificationBell, { open: bellOpen, onOpenChange: setBellOpen, onGoTab: setTab }))),
          /* P9：head 的全局「获取网盘资源」按钮早先就砍掉了（与各页入口重复）。
             砍网盘（2026-12-02，用户 m07971 第 1 点）之后连 modal 与各页入口也一并撤了，
             这里彻底不再有网盘相关节点。 */
          h("div", { className: "qbw-body" },
            err ? h("div", { className: "qbw-err", style: { marginBottom: "8px" } }, err) : null,
            Object.keys(invalidFields).length ? h("div", { className: "qbw-err", style: { marginBottom: "8px" } },
              `✗ ${Object.keys(invalidFields).length} 个 JSON 字段语法错误，保存已被拦截（code: invalid.json-syntax）。改对后再保存，或点「重新读取」还原。`) : null,
            warnings.length ? h("div", { className: "qbw-warnbox", style: { marginBottom: "8px" } },
              h("div", { style: { fontWeight: 700, marginBottom: "4px" } }, "⚠️ 已保存，但有以下提示："),
              warnings.map((warning, index) => h("div", { key: index }, warning))) : null,
            notes.length ? h("div", { className: "qbw-hint", style: { marginBottom: "8px" } },
              notes.join(" ")) : null,
            // IA v5：胶囊条不再只属于「扩展」——心智（目的/语音）与扩展（QQ/B站）都有二级页。
            // subs 由 group?.subs 过滤而来，没有二级页的板块这里天然是空。
            subs.length
              ? h("div", { className: "qbw-subnav", "aria-label": `${group?.label ?? ""}子页` }, subs.map((subId) => {
                  const sub = entryById(subId);
                  const subOn = tab === subId;
                  return h("button", {
                    key: subId,
                    className: "qbw-subnav-item" + (subOn ? " on" : ""),
                    onClick: () => setTab(subId),
                    "aria-current": subOn ? "page" : undefined,
                  }, sub.label);
                }))
              : null,
            // key=tab：切板块时整页重挂载，qbw-page-in 进场动画才会重放
            h("div", { className: "qbw-pane", key: tab }, renderTab())),
          h("div", { className: "qbw-foot" },
            h(Btn, { onClick: () => save(true), disabled: !!busy || !dirty || Object.keys(invalidFields).length > 0 || unified?.platforms?.start?.qq === false, title: Object.keys(invalidFields).length > 0 ? "有 JSON 字段语法错误，先改对再保存" : (unified?.platforms?.start?.qq === false ? "QQ 启动开关已关闭；先打开再重启" : "保存配置并重启 QQ 桥接，让 QQ 侧设置立即生效") }, busy === "save" ? "保存中…" : "保存并生效"),
            h(Btn, { kind: "qbw-btn2", onClick: () => save(false), disabled: !!busy || !dirty || Object.keys(invalidFields).length > 0, title: Object.keys(invalidFields).length > 0 ? "有 JSON 字段语法错误，先改对再保存" : "只写配置文件；QQ 侧要下次重启桥接才生效" }, "仅保存（不重启）"),
            h(Btn, { kind: "qbw-btn2", onClick: reset, disabled: !!busy || !dirty }, "撤销改动"),
            h(Btn, { kind: "qbw-btn2", onClick: reload, disabled: !!busy }, "重新读取"),
            h("span", { className: "spacer" }),
            dirty ? h("span", { className: "qbw-dirty" }, `● ${touched.size ? `已改 ${touched.size} 处，` : ""}还没保存（改了不点保存 = 没生效）`) : h("span", { className: "qbw-ok" }, "已保存"))),
        toastText ? h("div", { className: "qbw-toast", role: "status" }, toastText) : null,
        memoryAlert ? h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) dismissMemoryAlert(false); } },
          h("div", { className: "qbw-modal" },
            h("h3", null, "🧠 记忆卡快满了"),
            h("p", null, `记忆卡已经用到 ${memoryAlert.percent ?? 0}%（${memoryAlert.chars ?? 0}/${memoryAlert.maxChars ?? 0} 字）。`),
            h("div", { className: "qbw-meter " + ((memoryAlert.level ?? 0) >= 2 ? "bad" : "warn") },
              h("i", { style: { width: `${Math.min(100, Number(memoryAlert.percent) || 0)}%` } })),
            h("p", null, "继续增长会挤掉提示词预算。压缩只会把最不重要的旧记忆先变模糊，置顶的、和主人相关的重要记忆不会动。"),
            h("div", { className: "qbw-actions" },
              h(Btn, { onClick: compressMemoryCardNow, disabled: !!busy }, busy === "mc-alert" ? "压缩中…" : "立即压缩到 80%"),
              h(Btn, { kind: "qbw-btn2", onClick: () => { setTab("memory"); setMemoryAlert(null); } }, "去记忆页看看"),
              h(Btn, { kind: "qbw-btn2", onClick: () => dismissMemoryAlert(false) }, "2 小时后再提醒"),
              h(Btn, { kind: "qbw-btn2", onClick: () => dismissMemoryAlert(true) }, "本次不再提醒")))) : null,
      );

      return h(SettingsCtx.Provider, { value: ctx }, view);
    }

    // inject 必须声明 'layout' 才拿得到 ctx.layout（cordis 按服务名装配，先例 =
    // dsh-client-ui-plugin-manager 的 export const inject=[…,'layout',…]）。
    // 此前只写 ["slots"]，ctx.layout 恒为 undefined → panel-nav 的跳转静默降级（P0.5 真机抓到）。
    // 代价：layout 服务不可用时整个 client 插件不加载 —— layout 是随包 ui-layout 提供的内置服务，
    // web 平台必然在，且 dsh.client.platform 已限定 web，可接受。
    const inject = ["slots", "layout"];
    const NS = "coreecho";

    function apply(ctx) {
      // 拆分 P2-1：把配置草稿 store 暴露成 cordis 服务，供渠道 bundle（coreecho-qq / -bili）
      // 用 ctx.get(SETTINGS_SERVICE) 拿**同一份**草稿。
      // 为什么不能靠 React context 或 kit 模块单例：kit 源码被两份 esbuild 各打一份，
      // createContext 会跑两遍 → 两个不同的 context，跨 bundle 天然不通；模块级全局同理只在本 bundle 内有效。
      // 为什么渠道侧用 ctx.get 而不是写进 inject：inject 是硬依赖，宿主没这个服务就不加载整个插件；
      // ctx.get 拿不到就是 undefined，渠道面板可以退化成「请先到 CoreEcho 打开一次」的提示卡
      // （契约 = dsh-cordis-client-runner src/client/providers.ts:44-46 与 guard.ts:220，
      //  先例 = dsh-client-ui-entry-customization src/client/index.ts:45 的 ctx.get('pluginNavigation')?.openList()）。
      ctx.effect(() => ctx.provide(SETTINGS_SERVICE, settingsStore), "coreecho: settings store service");
      // 拆分 P2-2b：跳转信道也暴露成服务。渠道 bundle（QQTab 搬过去之后）的指路卡
      // 调 ctx.get(NAV_SERVICE)?.go("purpose") 再自己 selectPanel("coreecho")，
      // 壳没挂着时目标会存成 pending，由下次挂载取走。
      ctx.effect(() => ctx.provide(NAV_SERVICE, settingsNav), "coreecho: nav channel service");
      // layout 是可选服务：没有它时设置页的跳转卡降级成文案（面板本身不受影响）。
      try { bindPanelNav(ctx.layout?.selectPanel?.bind(ctx.layout)); } catch { bindPanelNav(null); }
      // P8：设置控制台整体搬进左侧栏面板，settings.section（order:7，id 不变）只剩一张跳转卡。
      // 注册留着是因为宿主按 id 寻址它（深链 / settings.section.icon 都对这条 id），删了会破别的。
      ctx.effect(
        () =>
          ctx.slots.inject("settings.section", () =>
            ctx.slots.register(
              { name: "settings.section", id: NS, order: 7, label: () => NAMES.nav },
              SettingsJumpCard,
            ),
            "coreecho: settings jump card",
          ),
        "coreecho: settings jump card",
      );
      // 左侧栏全局面板（P8）：设置控制台 + 右上角铃铛通知流，一个图标一个未读徽标。
      // sidebar.panellist 的 id 必须等于 main 的 key，点图标后中央栏整栏切换。
      ctx.effect(
        () => ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: NS, locale: NS }, QQBIliWhaleSection),
          "coreecho: console panel"),
        "coreecho: console panel",
      );
      ctx.effect(
        () => ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register({ name: "sidebar.panellist", id: NS, order: 9, label: () => NAMES.nav, locale: NS }, CoreEchoPanelIcon),
          "coreecho: sidebar icon"),
        "coreecho: sidebar icon",
      );
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.QQBIliWhaleSection = QQBIliWhaleSection;
    // 拆分 P3-B：BILI_FIELDS / QQ_BILI_SHARE_FIELDS 已随 BiliTab 搬进 coreecho-bili，
    // 本 bundle 不再导出（字段表跟消费者走，留一份导出就是两份真源）。
    // 仅供 Node 契约测试验证路径归一化；浏览器运行时不使用。
    exports.__test = { pathKeys, setPath };
    return module.exports;
  },
});
