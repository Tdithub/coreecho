// 扩展板块：渠道连接状态（上一节）+ 聚合启停 + 工具依赖 + 功能扩展包的入口说明。
// 平台排版 v2（2026-11-30，用户 m04347「一键启动那排可以砍掉，其他的并入扩展，点扩展加一个启动按钮」）：
//   · 原本页顶部的「平台接入」三卡搬去「平台」板块（tabs/OverviewTab.js）—— 那里现在是
//     连接状态的唯一落点，每渠道独有的启停钮贴在它自己的卡上；这里不再显示平台名单。
//   · 原本在概览的「一键启动 / 一键停止」整组搬到这里，包括它独占的三样：
//     hideConsoles（写 unified.platforms.hideConsoles）、bridge.startupNotify、
//     「加载 QQ 账号」modal（/snowluma/accounts + /snowluma/load + WebUI 密码）。
//   · 语音与向量**不在**这里勾：它们不是渠道，启停在各自页
//     （VoiceTab.js:315-329 的 toggle、cards/embedding-pack.js 的一键启动/停止运行时）。
// 平台排版 v3（2026-11-30，用户 m05130「平台并入扩展里面吧」）：「平台」这一级板块取消，
// OverviewTab 成为本板块的第一节，所以这一节现在紧接在渠道卡下面 —— 同屏往下，不再是
// 另一个板块。原来那枚「去平台页 →」指路钮随之砍掉（它指的是同一屏）。
// 聚合启动走 start-selected + 显式 components，不走 start-all：
// 后端的 start-all（lib/index.js:3511）调 launchSnowLuma() 不传 hideConsoles，
// 「隐藏黑框」勾选在那条路上是死的；start-selected 经 runLaunchAction 把 body 透传给
// startComponent → opts.hideConsoles 真的生效（:3330）。弹窗通知由前端自己弹（下面 launchResult）。
import { h, useState } from "../../../coreecho-ui/kit/runtime.js";
import { useSettings } from "../../../coreecho-ui/kit/settings-context.js";
import { api, browseNative } from "../../../coreecho-ui/kit/api.js";
import { Btn } from "../../../coreecho-ui/kit/ui.js";
import { ErrorModal } from "../../../coreecho-ui/kit/components.js";
import { Browse } from "../fields.js";

export function ToolDependencies() {
  // goTab 在 v3 之后不再需要（原「去平台页 →」指的是同一屏，已砍）。
  const { overview, reload, busy, setBusy, notify: toast, unified, setUnifiedPath: setUnified } = useSettings();
  const bridge = overview?.bridge ?? {};
  const snow = overview?.snowluma ?? {};
  const launch = overview?.launch ?? {};
  const [snowError, setSnowError] = useState(null);
  const [snowImport, setSnowImport] = useState(false);
  // ── 聚合启停（原概览启动卡搬入）────────────────────────────────
  const [launchSel, setLaunchSel] = useState({ qq: true, bili: true });
  const [hideConsoles, setHideConsoles] = useState(unified?.platforms?.hideConsoles !== false);
  const [launchResult, setLaunchResult] = useState(null);
  const [launchErr, setLaunchErr] = useState(null);
  const [snowAccountOpen, setSnowAccountOpen] = useState(false);
  const [snowAccountData, setSnowAccountData] = useState(null);
  const [snowAccountErr, setSnowAccountErr] = useState(null);
  const [snowAccountBusy, setSnowAccountBusy] = useState("");
  const [snowWebuiPass, setSnowWebuiPass] = useState("");
  const platformStart = overview?.platformStart ?? {};
  const qqStart = platformStart.qq !== false;
  const biliStart = platformStart.bili !== false;
  const scheduler = overview?.scheduler ?? {};
  // B站 扩展停用时「B站 详设」不存在，勾选项与错误行一起隐藏（沿用概览原来的判据）。
  const biliExtension = (overview?.extensions ?? []).find((ext) => ext.id === "bili") ?? null;
  const biliExtensionOn = biliExtension ? biliExtension.enabled !== false : true;

  // pickedPath 为空 = 在常见位置里猜；点了「浏览…」就把用户选的路径传进去验证并保存。
  const detectSnowLuma = async (pickedPath = "") => {
    setBusy("detect-snowluma");
    try {
      const body = { action: "detect-snowluma", ...(pickedPath ? { path: pickedPath } : {}) };
      const result = await api("/bridge", { method: "POST", body });
      if (result.ok) {
        toast(`✓ ${result.message}`);
        await reload();
      } else {
        setSnowError({
          title: result.title || "没找到 SnowLuma",
          message: result.error || "没找到 SnowLuma",
          hint: result.hint || "点「浏览…」选 SnowLuma2 解压出来的根目录（里面有 app）。",
          tried: Array.isArray(result.tried) ? result.tried : [],
        });
      }
    } catch (error) {
      setSnowError({
        title: "检测失败",
        message: String(error?.message || error),
        hint: "确认 DSH 插件正常（必要时重启 DSH）后重试；还不行就点「浏览…」直接选目录。",
      });
    } finally {
      setBusy("");
    }
  };
  // 手动导入：只接受 SnowLuma 的启动文件（SnowLuma.exe / launcher.bat）。
  const pickSnowLumaFile = async () => {
    setSnowImport(false);
    try {
      const r = await browseNative("file", "选择 SnowLuma 的启动文件（SnowLuma.exe 或 app\\launcher.bat）", "snowluma");
      if (r.ok && r.path) await detectSnowLuma(String(r.path));
      else if (!r.cancelled) toast(`✗ ${r.error || "打不开选择框"}`);
    } catch (e) { toast(`✗ ${e.message}`); }
  };
  const pickSnowLuma = async () => {
    try {
      const r = await browseNative("dir", "选择 SnowLuma2 解压出来的根目录（里面有 app）");
      if (r.ok && r.path) await detectSnowLuma(String(r.path));
      else if (!r.cancelled) toast(`✗ ${r.error || "打不开选择框"}`);
    } catch (e) { toast(`✗ ${e.message}`); }
  };
  const act = async (action) => {
    setBusy(action);
    try {
      const res = await api("/bridge", { method: "POST", body: { action } });
      toast(res.ok ? `✓ ${res.message ?? "完成"}` : `✗ ${res.error ?? "失败"}`);
      await reload();
    } catch (e) { toast(`✗ ${e.message}`); } finally { setBusy(""); }
  };
  const loadSnowAccounts = async (password = snowWebuiPass) => {
    setSnowAccountBusy("read");
    try {
      const r = await api("/snowluma/accounts", { method: "POST", body: { password } });
      setSnowAccountData(r);
      if (r.ok === false) setSnowAccountErr({ code: r.code, message: r.error || "读取 SnowLuma 账号失败", hint: r.hint });
      else setSnowAccountErr(null);
    } catch (e) {
      setSnowAccountErr({ code: e.code, message: e.message, hint: e.hint });
    } finally { setSnowAccountBusy(""); }
  };
  const openSnowAccounts = () => {
    setSnowAccountOpen(true);
    void loadSnowAccounts();
  };
  const loadSnowAccount = async (pid) => {
    setSnowAccountBusy(`load:${pid}`);
    try {
      const r = await api("/snowluma/load", { method: "POST", body: { pid, password: snowWebuiPass } });
      if (r.ok === false) {
        setSnowAccountErr({ code: r.code, message: r.error || "加载 QQ 失败", hint: r.hint });
        toast(`✗ ${r.error || "加载 QQ 失败"}${r.hint ? `；${r.hint}` : ""}`);
      } else {
        setSnowAccountErr(null);
        toast("✓ 已提交加载，正在等 SnowLuma 登录…");
        await loadSnowAccounts();
        setTimeout(() => { void loadSnowAccounts(); }, 2500);
      }
    } catch (e) {
      setSnowAccountErr({ code: e.code, message: e.message, hint: e.hint });
      toast(`✗ ${e.message}${e.hint ? `；${e.hint}` : ""}`);
    } finally { setSnowAccountBusy(""); }
  };
  const runLaunch = async (mode) => {
    // 停止永远是全四项（含语音与向量），不看勾选项：勾选项只决定「启动带哪些」，
    // 「一键停止（全部）」的语义是全部停 —— 语音/向量的启停虽然挪到了各自页，
    // 但这里点停止时不能把它们留在跑着的状态（后端 stopComponent 的顺序是先语音后桥接，
    // lib/index.js:3440；test-platform-start-host.mjs 也钉了停止覆盖面）。
    const ids = mode === "stop"
      ? ["qq", "bili", "voice", "vector"]
      : Object.entries(launchSel).filter(([, on]) => on).map(([id]) => id);
    if (!ids.length) { toast("✗ 至少勾选一项"); return; }
    setBusy(mode === "stop" ? "launch-stop" : "launch-start");
    setLaunchErr(null);
    try {
      const res = await api("/bridge", { method: "POST", body: {
        action: mode === "stop" ? "stop-selected" : "start-selected",
        components: ids,
        hideConsoles: hideConsoles === true,
      } });
      setLaunchResult({ ...res, _mode: mode });
      const bad = (res.items ?? []).filter((x) => !x.ok);
      toast(bad.length
        ? `✗ ${bad.length} 项失败：${bad.map((x) => x.label).join("、")}`
        : `✓ ${mode === "stop" ? "已停止" : "已启动"}：${(res.items ?? []).map((x) => x.label).join("、")}`);
      await reload();
      const qqItem = (res.items ?? []).find((item) => item.id === "qq");
      if (mode === "start" && qqItem?.needsAccount === true) openSnowAccounts();
    } catch (e) {
      setLaunchErr({ message: e.message, code: e.code, hint: e.hint });
      toast(`✗ ${mode === "stop" ? "停止" : "启动"}失败：${e.message}${e.hint ? `；${e.hint}` : ""}`);
    } finally { setBusy(""); }
  };

  const extensions = overview?.extensions ?? [];

  return h("div", null,
    // 加载 QQ 账号 modal（原概览搬入：它是「一键启动」独占的后续流程，QQ 起来但没加载账号时自动弹）
    snowAccountOpen ? (() => {
      const rows = Array.isArray(snowAccountData?.processes) ? snowAccountData.processes : [];
      const accounts = Array.isArray(snowAccountData?.accounts) ? snowAccountData.accounts : [];
      const needPass = ["SNOWLUMA_WEBUI_PASSWORD_MISSING", "SNOWLUMA_WEBUI_LOGIN_FAILED", "SNOWLUMA_WEBUI_AUTH"].includes(String(snowAccountErr?.code || ""));
      return h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget && !snowAccountBusy) setSnowAccountOpen(false); } },
        h("div", { className: "qbw-modal", style: { maxWidth: "720px", maxHeight: "82vh", overflow: "auto" } },
          h("h3", null, "加载 QQ 账号"),
          h("p", { className: "qbw-hint" },
            // 2026-11-06：这句以前写死「SnowLuma 已启动」，控制台没起来时用户会以为是 QQ 没启动。
            String(snowAccountErr?.code || "").startsWith("SNOWLUMA_WEBUI")
              ? `读不到 SnowLuma 控制台${snowAccountErr?.hint ? `（${snowAccountErr.hint}）` : ""}。先确认 SnowLuma 在运行、控制台端口正确，再点「刷新」。`
              : "SnowLuma 已启动，但还没加载 QQ。下面是从 SnowLuma 检测到的进程；选一个点「加载」，加载后桥接会自动连上，不用再去 SnowLuma 控制台。"),
          snowAccountErr ? h("div", { className: "qbw-err", style: { margin: "6px 0", padding: "8px 10px", borderRadius: "8px", background: "var(--qbw-err-tint)" } },
            `${snowAccountErr.code ? `（${snowAccountErr.code}）` : ""}${snowAccountErr.message || "读取失败"}`,
            snowAccountErr.hint ? h("div", { className: "qbw-hint" }, `建议：${snowAccountErr.hint}`) : null) : null,
          snowAccountBusy === "read" ? h("div", { className: "qbw-hint" }, "正在读取 SnowLuma 账号…") : null,
          rows.length ? h("div", { style: { display: "flex", flexDirection: "column", gap: "8px", marginTop: "8px" } },
            rows.map((r) => h("div", { className: "qbw-row", key: `snow-proc-${r.pid}`, style: { alignItems: "center", border: "1px solid var(--qbw-line-mid)", borderRadius: "10px", padding: "8px 10px" } },
              h("div", { style: { flex: "1 1 auto", minWidth: 0 } },
                h("b", null, r.nickname || (r.uin ? `QQ ${r.uin}` : "QQ 进程")),
                h("div", { className: "qbw-hint" },
                  `${r.uin ? `QQ ${r.uin} · ` : ""}PID ${r.pid ?? "—"} · ${r.loggedIn ? "已加载" : (r.status || "可加载")}${r.injected ? " · 已注入" : ""}`),
                r.error ? h("div", { className: "qbw-hint", style: { color: "var(--qbw-err-text)" } }, r.error) : null),
              h(Btn, {
                kind: "qbw-btn2",
                disabled: !!snowAccountBusy || r.loggedIn || !r.pid,
                onClick: () => loadSnowAccount(r.pid),
              }, r.loggedIn ? "已加载" : (snowAccountBusy === `load:${r.pid}` ? "加载中…" : "加载"))))) : null,
          !rows.length && !snowAccountBusy ? h("div", { className: "qbw-hint", style: { marginTop: "8px" } },
            // 控制台读不到时进程列表必然是空的；这时叫用户「去启动 QQ」是错的建议。
            String(snowAccountErr?.code || "").startsWith("SNOWLUMA_WEBUI")
              ? "进程列表读不到：上面那条错误解决之前，这里永远是空的（和 QQ 有没有启动无关）。"
              : "没检测到可加载的 QQ 进程。先启动 QQ 客户端（不是 SnowLuma 设置页），再点「刷新」；某些 SnowLuma 版本要求先在它的控制台里登录一次。") : null,
          accounts.length ? h("div", { className: "qbw-hint", style: { marginTop: "8px" } },
            `已连接账号：${accounts.map((a) => `${a.nickname || a.uin}（${a.uin}）`).join(" · ")}`) : null,
          needPass ? h("div", { style: { marginTop: "10px", display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } },
            h("input", { type: "password", className: "qbw-input", value: snowWebuiPass, placeholder: "SnowLuma WebUI 访问密码", onChange: (e) => setSnowWebuiPass(e.target.value) }),
            h(Btn, { kind: "qbw-btn2", disabled: !!snowAccountBusy || !snowWebuiPass.trim(), onClick: () => loadSnowAccounts(snowWebuiPass) }, "用这个密码读取")) : null,
          h("div", { className: "qbw-actions", style: { marginTop: "10px" } },
            h(Btn, { kind: "qbw-btn2", disabled: !!snowAccountBusy, onClick: () => loadSnowAccounts() }, snowAccountBusy === "read" ? "刷新中…" : "刷新"),
            h(Btn, { kind: "qbw-btn2", onClick: () => setSnowAccountOpen(false), disabled: !!snowAccountBusy }, "关闭")),
          snowAccountData?.webui ? h("div", { className: "qbw-hint", style: { marginTop: "6px" } }, `SnowLuma 控制台：${snowAccountData.webui}`) : null));
    })() : null,

    // ── 聚合启停（原概览「启动」卡搬入 · 平台排版 v2）────────────────
    h("div", { className: "qbw-group" }, "一键启动 CoreEcho",
      h("small", null, "按各平台详设页的「是否启动」开关拉起渠道；单个渠道的启停在上方那张渠道卡上。")),
    h("div", { className: "qbw-grid" },
      h("div", { className: "qbw-card", style: { gridColumn: "1 / -1" } },
        h("div", { className: "qbw-hint" },
          "这里只勾「一键启动要带哪些渠道」。QQ / B站 是渠道；语音和向量记忆是她本体的引擎，"
          + "启停在各自页（语音页的语音包开关、记忆页的向量运行时），不在这里重复一份勾。"),
        h("div", { className: "qbw-actions", style: { marginTop: "6px" } },
          h("label", { className: "qbw-row", style: { alignItems: "center", gap: "6px", marginRight: "10px" } },
            h("input", { type: "checkbox", checked: launchSel.qq, onChange: (e) => setLaunchSel((v) => ({ ...v, qq: e.target.checked })) }),
            h("span", null, `QQ（含 SnowLuma）${launch.qq?.running ? " · 运行中" : " · 未运行"}`)),
          biliExtensionOn ? h("label", { className: "qbw-row", style: { alignItems: "center", gap: "6px", marginRight: "10px" } },
            h("input", { type: "checkbox", checked: launchSel.bili, onChange: (e) => setLaunchSel((v) => ({ ...v, bili: e.target.checked })) }),
            h("span", null, `B站${(launch.bili?.running ?? scheduler.running) ? " · 生物钟在跑" : " · 未运行"}`)) : null),
        !qqStart || (!biliStart && biliExtensionOn) ? h("div", { className: "qbw-hint", style: { marginTop: "4px" } },
          !qqStart ? "QQ 启动开关已关闭（在 QQ 详设页打开并保存才会被带上）。" : "",
          !biliStart && biliExtensionOn ? " B站 启动开关已关闭（在 B站 详设页打开并保存才会被带上）。" : "") : null,
        h("label", { className: "qbw-row", style: { alignItems: "center", gap: "6px", marginTop: "6px" } },
          h("input", {
            type: "checkbox", checked: hideConsoles,
            onChange: (e) => { setHideConsoles(e.target.checked); setUnified?.(["platforms", "hideConsoles"], e.target.checked); },
          }),
          h("span", null, "隐藏启动后的命令行黑框"),
          h("span", { className: "qbw-hint" }, "勾选后一键启动不再弹 cmd / SnowLuma 控制台窗口")),
        h("div", { className: "qbw-actions", style: { marginTop: "6px" } },
          h(Btn, { onClick: () => runLaunch("start"), disabled: !!busy }, busy === "launch-start" ? "启动中…" : "一键启动 CoreEcho"),
          h(Btn, { kind: "qbw-btn2", onClick: () => runLaunch("stop"), disabled: !!busy }, busy === "launch-stop" ? "停止中…" : "一键停止（全部）"),
          h(Btn, { kind: "qbw-btn2", onClick: openSnowAccounts, disabled: !!busy }, "加载 QQ 账号")),
        [["qq", "QQ"], ["bili", "B站"]].map(([id, label]) =>
          launch[id]?.lastError && (id !== "bili" || biliExtensionOn) ? h("div", { className: "qbw-hint", key: `launch-err-${id}`, style: { color: "var(--qbw-err-text)", marginTop: "2px" } },
            `${label}：${launch[id].lastError}`) : null),
        launchErr ? h("div", { className: "qbw-err", style: { marginTop: "6px" } },
          `${launchErr.code ? `（${launchErr.code}）` : ""}${launchErr.message}`,
          launchErr.hint ? h("div", { className: "qbw-hint" }, `建议：${launchErr.hint}`) : null) : null,
        (launchResult?.items ?? []).length ? h("div", { className: "qbw-u-mt6" },
          ...(launchResult.items).map((it) => h("div", { className: "qbw-kv", key: it.id },
            h("span", null, `${it.ok ? "✓" : "✗"} ${it.label}`),
            h("span", null, it.ok ? (it.message || (launchResult?._mode === "stop" ? "已停止" : "已启动")) : `${it.error || "失败"}${it.hint ? `；${it.hint}` : ""}`)))) : null,
        h("label", { className: "qbw-row", style: { alignItems: "center" } },
          h("span", { className: "qbw-label" }, "一键启动成功后弹窗提示"),
          h("input", {
            type: "checkbox",
            checked: unified?.bridge?.startupNotify !== false,
            onChange: (e) => setUnified(["bridge", "startupNotify"], e.target.checked),
          })),
        h("div", { className: "qbw-hint" }, "一键启动会按勾选项启动，已在跑的不重复启动；QQ 会按需打开已安装的 SnowLuma，并弹出「加载 QQ 账号」窗口自动检测进程（QQ 本身未登录时仍需扫码）。语音与向量记忆在各自页启停，但「一键停止」会把它们一起停掉（停止不看勾选项，永远是全部）。不会关闭 SnowLuma 本体。人格卡在「角色」页维护。"))),

    // ── 工具依赖（SnowLuma 安装 / 扩展与平台 · 原「概览·高级设置」搬入）──
    h("div", { className: "qbw-group" }, "工具依赖",
      h("small", null, "SnowLuma 安装 / 扩展与平台：装好后很少改。")),
    h("div", { className: "qbw-grid" },
      h("div", { className: "qbw-card" },
        h("h4", null, "SnowLuma 安装"),
        (bridge.running && snow.everConnected === true && snow.diagnosis?.state && snow.diagnosis.state !== "ok")
          ? h("div", { className: "qbw-err", style: { margin: "6px 0" } },
            `SnowLuma 连接异常（${snow.diagnosis.state}）：${snow.diagnosis.hint || "请检查 SnowLuma 是否运行并已登录"}`)
          : null,
        h("p", null, "第一次使用：下载官方 SnowLuma2 → 解压 → 点「检测已安装的 SnowLuma」→ 启动 QQ 并扫码。"),
        h("div", { className: "qbw-kv" }, h("span", null, "当前安装目录"), h("span", null, snow.launcherPath || "未设置")),
        h("div", { className: "qbw-actions" },
          h(Btn, { kind: "qbw-btn2", onClick: () => window.open(snow.downloadUrl || "https://github.com/SnowLuma/SnowLuma/releases/latest", "_blank", "noopener") }, "打开官方下载页"),
          h(Btn, { onClick: () => detectSnowLuma(), disabled: !!busy }, "检测已安装的 SnowLuma"),
          h(Btn, { kind: "qbw-btn2", onClick: () => setSnowImport(true), disabled: !!busy }, "手动选择已安装的 SnowLuma"),
          h(Browse, { mode: "dir", title: "选择 SnowLuma2 解压出来的根目录（里面有 app）", onPick: (picked) => detectSnowLuma(picked) }),
          h(Btn, { kind: "qbw-btn2", onClick: () => act("start-snowluma"), disabled: !!busy }, "只打开 SnowLuma"),
          h(Btn, { kind: "qbw-btn3", onClick: () => act("stop-snowluma"), disabled: !!busy }, "关闭 SnowLuma")),
        h("div", { className: "qbw-hint" }, "检测只会在常见位置里猜。装在别处（例如 D:\\软件\\SnowLuma2）就点「手动选择已安装的 SnowLuma」，选 SnowLuma.exe 或 app\\launcher.bat（也可以直接选解压根目录）。"),
        h("div", { className: "qbw-hint" }, "「手动选择」只是告诉插件你装好的 SnowLuma 在哪：不下载、不安装、不移动、不删除任何文件。"),
        h("div", { className: "qbw-hint" }, "CoreEcho 只负责检测、打开和查看连接状态；SnowLuma2 本体按 EULA 不随插件分发，安装与扫码仍需你完成。")),
      h("div", { className: "qbw-card" },
        h("h4", null, "扩展与平台"),
        h("div", { className: "qbw-kv" }, h("span", null, "已启用扩展"), h("span", null, `${extensions.filter((x) => x.enabled).length} / ${extensions.length}`)),
        // 平台排版 v3（2026-11-30，用户 m05130）：「平台」板块并入本板块后，渠道连接卡就在
        // 这一节上方同屏可见，原来那枚「去平台页 →」指路钮失去意义（指的就是自己这一屏），
        // 所以砍掉按钮，只留一句归属说明。
        h("div", { className: "qbw-kv" }, h("span", null, "渠道连接状态"), h("span", null, "在上方渠道卡（每渠道一张；v4 起扩展管理也在那张卡上）")),
        h("div", { className: "qbw-kv" }, h("span", null, "扩展包管理"), h("span", null, "在下方「功能扩展」")))),

    // ── 弹窗（原 OverviewTab 的 snowImport / snowError）────────────────
    snowImport ? h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) setSnowImport(false); } },
      h("div", { className: "qbw-modal" },
        h("h3", null, "导入 SnowLuma 的安装位置"),
        h("p", null, "这里导入的是**你已经装好的 SnowLuma 的启动文件**，不是安装包；CoreEcho 不会下载、不会安装、不会移动或删除任何文件。"),
        h("p", { className: "qbw-hint" }, "请选择下面任意一个："),
        h("ul", { style: { margin: "4px 0 8px", paddingLeft: "18px", fontSize: "12px", lineHeight: "19px" } },
          h("li", null, "SnowLuma.exe —— SnowLuma2 目录里的主程序"),
          h("li", null, "app\\launcher.bat —— 标准布局里的启动脚本"),
          h("li", null, "解压出来的 SnowLuma2 根目录（点「改为选择目录」）")),
        h("p", { className: "qbw-hint" }, "选完只会做两件事：验证这个位置确实是 SnowLuma、把安装目录记进配置。不复制、不改名、不卸载。"),
        h("div", { className: "qbw-actions" },
          h(Btn, { onClick: pickSnowLumaFile, disabled: !!busy }, "选择文件…"),
          h(Btn, { kind: "qbw-btn2", onClick: async () => { setSnowImport(false); await pickSnowLuma(); } }, "改为选择目录"),
          h(Btn, { kind: "qbw-btn2", onClick: () => setSnowImport(false) }, "取消")))) : null,
    snowError ? h(ErrorModal, {
      title: snowError.title,
      message: snowError.message,
      hint: snowError.hint,
      tried: snowError.tried,
      disabled: !!busy,
      actions: [
        { label: "浏览…选择目录", onClick: async () => { setSnowError(null); await pickSnowLuma(); } },
        { label: "打开官方下载页", kind: "qbw-btn2", onClick: () => window.open(snow.downloadUrl || "https://github.com/SnowLuma/SnowLuma/releases/latest", "_blank", "noopener") },
      ],
      onClose: () => setSnowError(null),
    }) : null);
}
