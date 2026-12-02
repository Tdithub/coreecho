// 跨渠道共用卡片 —— 拆分 P2-2a 从 coreecho/client-src/host-cards.js 上移进公共 kit，逐块搬运，逻辑零改动。
// 为什么在 kit：这几张 QQTab 与 BiliTab 都要用（管理员卡、平台启动开关、DSH 修复卡），
// 渠道包独立 esbuild 之后必须各自能引到；kit 是构建期共享源码，不出第二份运行时包。
// AuditModal / AdminGentle*Modal 外部零引用，但被 AdminCard 内部用，所以跟它一起走。
// 只被单个渠道用的卡（白名单 / 黑名单 = QQ）不在这里 —— 它们进 coreecho-qq。
// 这里也不能引 coreecho 的 fields.js：字段原语在 kit/fields-core.js。

import { h, useEffect, useState } from "./runtime.js";
import { api } from "./api.js";
import { Btn } from "./ui.js";
import { Row } from "./components.js";

export function DshRepairCard({ busy, setBusy, toast }) {
  const [profile, setProfile] = useState("");
  const [out, setOut] = useState("");
  const repair = async () => {
    setBusy("dsh-repair");
    try {
      const r = await api("/dsh/repair", { method: "POST", body: { profile } });
      if (!r.ok) throw new Error(r.error || "修复失败");
      setOut(String(r.output || ""));
      toast("✓ 已写回 DSH 注册；请完全退出并重开 DSH（不是刷新页面）");
    } catch (e) {
      setOut(String(e.output || ""));
      toast(`✗ ${e.message}${e.hint ? `；${e.hint}` : ""}`);
    } finally { setBusy(""); }
  };
  return h("div", { className: "qbw-card", style: { marginBottom: "10px" } },
    h("h4", null, "DSH 注册（MCP / bundle）"),
    h("p", null, "DSH 升级后如果 QQ 会话没有 qq_* 工具（只能收不能发），点这里重写 profile 的 MCP 与 bundle。"),
    h("p", { className: "qbw-hint" }, "只在 DSH 升级/注册丢失时用；脚本不会重启 DSH，点完要完全退出并重开。"),
    h("div", { className: "qbw-actions", style: { borderTop: "none", marginTop: "4px", paddingTop: "0" } },
      h("input", {
        className: "qbw-input", placeholder: "profile（留空=自动检测，如 desktop）",
        value: profile, onChange: (e) => setProfile(e.target.value),
      }),
      h(Btn, { onClick: repair, disabled: !!busy }, busy === "dsh-repair" ? "修复中…" : "修复 DSH 注册"),
      h(Btn, { kind: "qbw-btn2", disabled: !out, onClick: () => navigator.clipboard.writeText(out).then(() => toast("✓ 输出已复制")) }, "复制输出")),
    out ? h("pre", { className: "qbw-code", style: { whiteSpace: "pre-wrap", maxHeight: "220px", overflow: "auto", marginTop: "6px" } }, out) : null);
}

export function AuditModal({ onClose, toast }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try { setData(await api("/owner-audit?limit=50")); setErr(""); }
    catch (e) { setErr(e.message); }
  };
  useEffect(() => { load(); }, []);
  const mask = (id) => String(id ?? "").replace(/^(\d{3})\d+(\d{2})$/, "$1***$2");
  const openFolder = async () => {
    setBusy(true);
    try {
      const r = await api("/owner-audit/open", { method: "POST", body: { action: "open" } });
      toast?.(r.ok ? "✓ 已打开所在文件夹" : `✗ ${r.error || "打不开文件夹"}`);
    } catch (e) { toast?.(`✗ ${e.message}`); }
    finally { setBusy(false); }
  };
  const entries = Array.isArray(data?.entries) ? data.entries : [];
  return h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) onClose?.(); } },
    h("div", { className: "qbw-modal", style: { maxWidth: "760px", maxHeight: "82vh", overflow: "auto" } },
      h("h3", null, "管理操作记录",
        h("span", { style: { fontSize: "11px", opacity: 0.6, marginLeft: "8px" } }, "最近 50 条 · 只读")),
      err ? h("p", { style: { color: "var(--qbw-err-text)" } }, err) : null,
      data?.health && data.health.writable === false
        ? h("p", { style: { color: "var(--qbw-warn-text)" } }, `⚠️ 审计写入异常：${data.health.lastError || "未知错误"}`)
        : null,
      entries.length
        ? h("div", { style: { fontSize: "12px", lineHeight: "18px" } },
          entries.slice().reverse().map((e, i) => h("div", { key: i, style: { borderBottom: "1px solid var(--qbw-line-faint)", padding: "5px 0" } },
            h("div", null, h("b", null, e.event || "?"), " · ", new Date(e.at).toLocaleString("zh-CN", { hour12: false })),
            h("div", { style: { opacity: 0.8 } },
              `操作者：${e.actor?.isOwner ? "主人" : "群友"} ${mask(e.actor?.id)} · 授权：${e.auth?.rule || "—"}/${e.auth?.decision || "—"} · 结果：${e.result?.ok ? "成功" : (e.result?.errorCode || "失败")}`),
            e.ref?.session ? h("div", { style: { opacity: 0.55 } }, `关联：${e.ref.session}${e.ref.role ? " · " + e.ref.role : ""}`) : null)))
        : h("p", { className: "qbw-hint" }, "还没有记录。"),
      h("div", { className: "qbw-actions" },
        h(Btn, { kind: "qbw-btn2", onClick: load, disabled: busy }, "刷新"),
        h(Btn, { kind: "qbw-btn2", onClick: openFolder, disabled: busy }, "打开所在文件夹"),
        h(Btn, { kind: "qbw-btn2", onClick: onClose }, "关闭"))));
}

export function AdminGentleEnableModal({ onConfirm, onClose }) {
  return h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) onClose?.(); } },
    h("div", { className: "qbw-modal", style: { maxWidth: "680px", maxHeight: "84vh", overflow: "auto" } },
      h("h3", null, "⚠️ 开启“温柔 / 绝不回嘴”前请确认"),
      h("p", null, "开启后 QQ 和 B站 都会对管理员使用这套规则。这不是普通语气开关，会改变她的行为边界："),
      h("ul", { style: { paddingLeft: "20px", lineHeight: "20px" } },
        h("li", null, "对管理员更温柔、先接情绪；"),
        h("li", null, "“绝不回嘴”：不反驳、不顶撞、不阴阳、不冷嘲、不抬杠；"),
        h("li", null, "可能减少诚实纠错和边界提醒，甚至迎合不合理要求；"),
        h("li", null, "可能与人格卡、安全规则冲突；模型行为只能引导，无法硬保证；"),
        h("li", null, "每次唤醒会多占一点上下文 token；"),
        h("li", null, "已存在的旧会话可能继续受历史温柔规则影响；彻底清掉需要重置会话；"),
        h("li", null, "管理员权限、审批、白名单不受影响。")),
      h("p", { className: "qbw-hint" }, "确认理解并接受以上行为变化后再开启。确认后仍需点页面底部保存。"),
      h("div", { className: "qbw-actions", style: { marginTop: "12px" } },
        h(Btn, { onClick: onConfirm }, "确认开启"),
        h(Btn, { kind: "qbw-btn2", onClick: onClose }, "取消"))));
}

export function AdminGentleDisableModal({ onKeep, onDiscard, onClose }) {
  return h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) onClose?.(); } },
    h("div", { className: "qbw-modal", style: { maxWidth: "700px", maxHeight: "84vh", overflow: "auto" } },
      h("h3", null, "关闭温柔模式"),
      h("p", null, "关闭后，当前提示词不再注入管理员专属的语气/身份标记；管理员权限、审批、白名单不变。"),
      h("p", null, "但旧会话历史里已经写进去的“温柔 / 绝不回嘴”不会自动消失，模型仍可能按旧规则说话。你可以选择："),
      h("ul", { style: { paddingLeft: "20px", lineHeight: "20px" } },
        h("li", null, h("b", null, "只关闭，保留上下文："), "不丢聊天记忆；但旧语气可能残留，直到历史自然滚出或会话重置。"),
        h("li", null, h("b", null, "关闭并丢弃上下文："), "清空相关会话上下文，旧规则不再存在；但当前聊天记忆会丢失，且无法恢复。")),
      h("p", { className: "qbw-hint" }, "不确定就选“保留上下文”；之后仍可在设置里重置会话。选择后仍需点页面底部保存；丢弃上下文的选项会自动重启桥接。"),
      h("div", { className: "qbw-actions", style: { marginTop: "12px" } },
        h(Btn, { kind: "qbw-btn2", onClick: onKeep }, "只关闭，保留上下文"),
        h(Btn, { onClick: onDiscard }, "关闭并丢弃上下文"),
        h(Btn, { kind: "qbw-btn2", onClick: onClose }, "取消"))));
}

export function AdminCard({ admin, onChange, qqPrivate = [], qqAllowAll = false, toast, onDiscardContext, onSave, busy, canSave = true }) {
  const [auditOpen, setAuditOpen] = useState(false);
  const [gentlePrompt, setGentlePrompt] = useState(null); // enable | disable
  const [uidCheck, setUidCheck] = useState(null); // {ok, match, actualName, error, hint}
  const [uidChecking, setUidChecking] = useState(false);
  const value = admin && typeof admin === "object" ? admin : {};
  const set = (key, next) => onChange({ ...value, [key]: next });
  const configured = Boolean(value.qq || value.biliMid || value.biliName);
  const aligned = Boolean(value.qq && value.biliMid);
  const privateList = (Array.isArray(qqPrivate) ? qqPrivate : []).map(String);
  const blockedPrivate = Boolean(value.qq) && !qqAllowAll && !privateList.includes(String(value.qq));
  const badge = aligned ? "ok" : configured ? "warn" : "bad";
  const badgeText = aligned ? "同一个人 ✓" : configured ? "只填了一边" : "未设置";
  const digits = (next) => String(next ?? "").replace(/[^\d]/g, "");
  // 核查 UID 与昵称是否同一个人：查 B站 公开名片，把真实昵称带回来比对。
  const checkUid = async () => {
    const mid = String(value.biliMid ?? "").trim();
    if (!/^\d{4,20}$/.test(mid)) {
      setUidCheck({ ok: false, error: "B站 UID 必须是 4~20 位数字", hint: "个人空间地址 space.bilibili.com/<数字> 里的那串数字" });
      return;
    }
    setUidChecking(true); setUidCheck(null);
    try {
      const r = await api("/bili/verify-user", { method: "POST", body: { mid, name: String(value.biliName ?? "").trim() } });
      setUidCheck(r);
      if (r.ok && r.match) toast(`✓ UID 与昵称一致：${r.actualName}（${r.mid}）`);
      else if (r.ok && !r.match) toast(`✗ 昵称对不上：B站 是「${r.actualName}」`);
      else toast(`✗ ${r.error || "核查失败"}`);
    } catch (e) {
      setUidCheck({ ok: false, error: e.message, hint: "检查网络能否访问 api.bilibili.com；稍后重试" });
      toast(`✗ 核查失败：${e.message}`);
    } finally { setUidChecking(false); }
  };
  return h("div", { className: "qbw-admin" },
    h("div", { className: "qbw-admin-head" },
      h("div", null,
        h("div", { className: "qbw-admin-title" },
          "管理员（QQ ⇄ B站 · 同一个人）",
          h("span", { className: "qbw-badge " + badge }, badgeText),
          h("span", { className: "qbw-pill" }, value.gentle === true ? "温柔 · 不回嘴" : "普通模式 · 只按人格卡")),
        h("div", { className: "qbw-hint" },
          "默认就是同一个人：这里填一次，QQ 的 ownerQQ 和 B站 的 owner.mid 会同时写成这两个号（QQ 侧保存后需重启桥接，B站 下一轮生效）。"))),
    h("div", { className: "qbw-admin-grid" },
      h("label", { className: "qbw-admin-field" },
        h("span", null, "管理员 QQ"),
        h("input", {
          className: "qbw-input", inputMode: "numeric", placeholder: "例如 3287064288",
          value: value.qq ?? "",
          onChange: (e) => set("qq", digits(e.target.value)),
        }),
        h("small", null, "审批、管理命令、封闭模式都用这个 QQ")),
      h("label", { className: "qbw-admin-field" },
        h("span", null, "管理员 B站 UID（mid）"),
        h("input", {
          className: "qbw-input", inputMode: "numeric", placeholder: "例如 37634003",
          value: value.biliMid ?? "",
          onChange: (e) => set("biliMid", digits(e.target.value)),
        }),
        h("small", null, "B站 评论区 / 私信 / 直播间认主用这个 mid（4~20 位数字）"),
        h("div", { style: { display: "flex", gap: "8px", alignItems: "center", marginTop: "6px", flexWrap: "wrap" } },
          h(Btn, { kind: "qbw-btn2", onClick: checkUid, disabled: uidChecking || !String(value.biliMid ?? "").trim() },
            uidChecking ? "核查中…" : "核查 UID 与昵称"),
          uidCheck
            ? h("span", { className: "qbw-hint", style: { color: uidCheck.ok ? (uidCheck.match ? "var(--qbw-ok-text)" : "var(--qbw-warn-text)") : "var(--qbw-err-text)" } },
              uidCheck.ok
                ? (uidCheck.match
                  ? `✓ 同一个人：${uidCheck.actualName}（${uidCheck.mid}）`
                  : `⚠ B站 上的昵称是「${uidCheck.actualName}」`)
                : `✗ ${uidCheck.error || "核查失败"}`)
            : null),
        uidCheck && uidCheck.ok && !uidCheck.match
          ? h(Btn, { kind: "qbw-btn2", onClick: () => { set("biliName", uidCheck.actualName || ""); setUidCheck({ ...uidCheck, match: true, inputName: uidCheck.actualName }); } }, "用 B站 昵称填上")
          : null,
        uidCheck && !uidCheck.ok && uidCheck.hint
          ? h("small", null, `建议：${uidCheck.hint}`)
          : null),
      h("label", { className: "qbw-admin-field" },
        h("span", null, "怎么称呼 TA"),
        h("input", {
          className: "qbw-input", placeholder: "留空就用 B站 昵称",
          value: value.displayName ?? "",
          onChange: (e) => set("displayName", e.target.value),
        }),
        h("small", null, "人格卡和提示词里都用这个称呼")),
      h("label", { className: "qbw-admin-field" },
        h("span", null, "B站 昵称"),
        h("input", {
          className: "qbw-input", placeholder: "例如 你的B站昵称",
          value: value.biliName ?? "",
          onChange: (e) => set("biliName", e.target.value),
        }),
        h("small", null, "B站 提示词里用来认人"))),
    h("div", { className: "qbw-admin-foot" },
      h("label", { className: "qbw-admin-check" },
        h("input", {
          type: "checkbox", className: "qbw-switch",
          checked: value.gentle === true,
          onChange: (e) => setGentlePrompt(e.target.checked ? "enable" : "disable"),
        }),
        h("span", null, "对管理员更温柔、绝不回嘴")),
      h("span", { className: "qbw-hint" },
        value.gentle === true
          ? "QQ 消息和 B站 回复都适用；关闭前会解释旧上下文的影响。"
          : "默认关闭；开启前会弹窗列出全部行为风险，管理员权限不受影响。")),
    blockedPrivate
      ? h("div", { className: "qbw-warnbox" }, "⚠️ 管理员 QQ 不在私聊白名单 allow.private 里：私聊会被拦截（白名单为空时也没人放行）。去下面的「QQ 白名单」把 TA 加进去。")
      : null,
    configured && !aligned
      ? h("div", { className: "qbw-warnbox" }, "⚠️ 只填了一边：QQ 和 B站 要分别是同一个人的两个号，两边才都认得出。")
      : null,
    h("div", { className: "qbw-actions", style: { marginTop: "8px" } },
      h(Btn, { kind: "qbw-btn3", onClick: () => setAuditOpen(true) }, "管理操作记录（最近 50 条）"),
      onSave ? h(Btn, { onClick: onSave, disabled: !!busy || !canSave }, busy ? "保存中…" : "保存管理员并重启桥接") : null,
      onSave ? h("span", { className: "qbw-hint" }, "QQ 侧改完必须重启桥接才生效；这里只保存一次。") : null),
    gentlePrompt === "enable"
      ? h(AdminGentleEnableModal, {
        onClose: () => setGentlePrompt(null),
        onConfirm: () => {
          set("gentle", true);
          onDiscardContext?.(false);
          setGentlePrompt(null);
        },
      })
      : null,
    gentlePrompt === "disable"
      ? h(AdminGentleDisableModal, {
        onClose: () => setGentlePrompt(null),
        onKeep: () => {
          set("gentle", false);
          onDiscardContext?.(false);
          setGentlePrompt(null);
        },
        onDiscard: () => {
          set("gentle", false);
          onDiscardContext?.(true);
          setGentlePrompt(null);
        },
      })
      : null,
    auditOpen ? h(AuditModal, { onClose: () => setAuditOpen(false), toast }) : null);
}

// ── QQ 白名单（群 / 人）──────────────────────────────────────────────────
// 功能一直都在（allow.groups / allow.private），但以前只藏在 QQ 页折叠的
// 「白名单与权限」组里，用户找不到。这里单独做成卡片，并把常见错误
// （管理员不在私聊白名单、白名单为空时全放行）直接显示出来。

// ── 平台启动开关（2026-10-24 用户要求）──────────────────────────────────
// 不是所有用户都想同时开 QQ 和 B站。开关放在各自标签页顶部：
//   · 开 = DSH 启动时自动拉起该平台，并纳入「一键启动」；
//   · 关 = 不自动启动、不被「一键启动」带上；保存后宿主会停掉正在跑的那一边。
// 唯一真相是全局层（unified）config.json 的 platforms.start.{qq,bili}（不是两份配置各存一份）。
export function PlatformStartCard({ platform, hint, enabled, onChange, running, overview }) {
  const start = overview?.platformStart ?? {};
  const savedEnabled = start[platform] !== false;
  const nextEnabled = enabled !== false;
  const pending = nextEnabled !== savedEnabled;
  // 平台排版 v2（2026-11-30）：这句话原来写死「可在「概览」点单平台启动或「一键启动」」，
  // 而启动卡已从概览砍掉。现在两个落点都在 CoreEcho 的「扩展」板块：单平台启停贴在该渠道
  // 的连接卡上，聚合的「一键启动」在紧接着的下一节。
  // 平台排版 v3（2026-11-30，用户 m05130）：「平台」板块并入「扩展」，所以两处指路合成一处 ——
  // 这张卡本身活在渠道面板里（QQTab.js:493 / BiliTab.js:703），说「下方」是错的，
  // 得说清是 CoreEcho 那一栏。B站 从来没有单平台启动钮（宿主有 start-bili 动作，
  // 但全仓没有前端调用点），所以它的单侧启动只能走「一键启动」——文案按平台分开写，
  // 免得叫用户去点一个不存在的按钮。
  const where = platform === "qq"
    ? "可在 CoreEcho 的「扩展」板块：QQ 渠道卡上有 启动/重启/停止，往下还有一组「一键启动」。"
    : "可在 CoreEcho 的「扩展」板块把它勾进「一键启动」。";
  return h("div", { className: "qbw-card", style: { marginBottom: "10px" } },
    h("h4", null, `${platform === "qq" ? "QQ" : "B站"} 启动`),
    h(Row, {
      label: "是否启动",
      hint,
    }, h("input", {
      type: "checkbox",
      checked: nextEnabled,
      onChange: (e) => onChange(e.target.checked),
    })),
    h("div", { className: "qbw-hint" },
      pending
        ? `改动还没保存：保存后会${nextEnabled ? "启动并纳入「一键启动」" : "停掉正在运行的一边，也不再参与「一键启动」"}。`
        : nextEnabled
          ? (savedEnabled && running ? "当前：运行中" : `当前：未运行；${where}`)
          : "当前：已关闭；不会被「一键启动」带上。"));
}

