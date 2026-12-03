// coreecho 宿主专有卡片（拆分 P1 从 client-src/components.js 切出，逐块搬运，逻辑零改动）。
//
// 为什么留这里而不进公共 kit：每一张要么打 coreecho 自己的后端路由，要么承载「跨渠道」语义 ——
// 管理员=QQ 与 B站 是同一个人、白名单/黑名单=出站范围、平台启动=接入层开关、体检/限制提醒/
// 安全闸=宿主运维面。它们不属于任何一个渠道，所以不跟着 coreecho-qq / coreecho-bili 走；
// 这正是 coreecho「只负责接入」时剩下的那部分。
//
// 纯控件（Row/Field/Section/SettingsModal/IdListEditor…）在公共 kit 里，下面按名引用。
import { h, useState } from "../../coreecho-ui/kit/runtime.js";
import { api } from "../../coreecho-ui/kit/api.js";
import { Btn } from "../../coreecho-ui/kit/ui.js";
import { IdListEditor } from "../../coreecho-ui/kit/components.js";
// 拆分 P2-2a：DshRepairCard / AuditModal / AdminGentleEnableModal / AdminGentleDisableModal / AdminCard / PlatformStartCard 上移进 kit/shared-cards.js（kit 是构建期共享源码，各 bundle 各打一份）。


// ── 作息窗口编辑器 ──────────────────────────────────────────────────────
export function CompatModal({ report, error, onClose, onRetry, busy, toast }) {
  const issues = Array.isArray(report?.issues) ? report.issues : [];
  const sevLabel = { blocker: "阻断", high: "高风险", warn: "警告", info: "信息" };
  const confLabel = { confirmed: "已确认", inferred: "按已知规则推断", unknown: "未覆盖/未知" };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(report ?? error, null, 2));
      toast?.("✓ 报告已复制");
    } catch (e) {
      toast?.(`✗ 复制失败：${e.message}；请截图报告`);
    }
  };
  const issueRows = issues.map((it, i) => h("div", {
    key: `${it.code}-${i}`,
    style: { border: "1px solid var(--qbw-line-mid)", borderRadius: "8px", padding: "9px 10px", marginTop: "8px" },
  },
    h("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } },
      h("b", null, it.title || it.code),
      h("span", { className: "qbw-badge " + (it.severity === "blocker" || it.severity === "high" ? "bad" : "warn") },
        `${sevLabel[it.severity] ?? it.severity} · ${confLabel[it.confidence] ?? it.confidence}`),
      h("span", { className: "qbw-hint" }, it.code)),
    h("div", { className: "qbw-hint", style: { marginTop: "3px" } }, `影响：${it.impact || "未说明"}`),
    h("div", { className: "qbw-hint", style: { marginTop: "2px" } }, `建议：${it.recommendation || "未说明"}`),
    it.evidence ? h("details", { className: "qbw-u-mt4" },
      h("summary", { className: "qbw-hint" }, "证据"),
      h("pre", { className: "qbw-out", style: { maxHeight: "150px", overflow: "auto", marginTop: "3px", whiteSpace: "pre-wrap", wordBreak: "break-all" } },
        JSON.stringify(it.evidence, null, 2))) : null));
  const unknown = report?.coverage?.unknownBundles ?? [];
  return h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose?.(); } },
    h("div", { className: "qbw-modal", style: { width: "min(720px, 94vw)", maxHeight: "86vh", overflow: "auto" } },
      h("h3", null, error ? "插件体检失败" : "插件冲突体检"),
      error ? h("div", null,
        h("div", { className: "qbw-err" }, `${error.code ? `（${error.code}）` : ""}${error.message}`),
        h("div", { className: "qbw-hint", style: { marginTop: "6px" } }, error.hint || "确认 DSH 已安装、profile 可读后重试。"))
        : h("div", null,
          h("div", { className: "qbw-hint" },
            report?.ok
              ? "未发现已知冲突。注意：这不等于“兼容”，未覆盖项见下。"
              : "发现需要处理的风险；报告只读，不会自动改配置。"),
          h("div", { className: "qbw-hint", style: { marginTop: "4px" } },
            `profile：${report?.profile?.name ?? "未知"} · CoreEcho ${report?.versions?.coreecho ?? "?"} · DSH ${report?.versions?.dsh ?? "未知"} · ${report?.scannedAt ?? ""}`),
          h("div", { className: "qbw-hint", style: { marginTop: "4px" } },
            `已看：${report?.coverage?.packages ?? 0} 个包 / ${report?.coverage?.bundles?.length ?? 0} 个 bundle；已知工具 ${report?.coverage?.toolsKnown?.length ?? 0} 个`),
          unknown.length ? h("div", { className: "qbw-hint", style: { color: "var(--qbw-warn-text)", marginTop: "4px" } },
            `未枚举工具的插件 ${unknown.length} 个：${unknown.map((x) => x.name).join("、")}`) : null,
          (report?.coverage?.unchecked ?? []).length
            ? h("div", { className: "qbw-hint", style: { marginTop: "2px" } }, `未检查：${report.coverage.unchecked.join("、")}`)
            : null,
          h("div", { className: "qbw-u-mt8" }, issues.length ? issueRows : h("div", { className: "qbw-hint" }, "没有已知问题。"))),
      h("div", { className: "qbw-actions", style: { marginTop: "12px" } },
        h(Btn, { kind: "qbw-btn2", onClick: copy, disabled: !report && !error }, "复制报告"),
        h(Btn, { kind: "qbw-btn2", onClick: onRetry, disabled: !!busy }, busy === "compat" ? "体检中…" : "重新体检"),
        h(Btn, { onClick: onClose, disabled: !!busy }, "关闭"))));
}

// 闸门 L2/L3 弹窗：必须说明“哪个门、挡了什么、影响、下一步”，不能只弹“已拒绝”。
export function GateAlertModal({ event, onClose, onAck }) {
  if (!event) return null;
  const urgent = event.level === "L3";
  const canRepairDsh = event.gate === "dsh" && (event.event === "dsh-profile-mcp-missing" || event.event === "dsh-profile-mcp-script-missing");
  const [repairing, setRepairing] = useState(false);
  const [repairMsg, setRepairMsg] = useState("");
  const repairDsh = async () => {
    setRepairing(true);
    setRepairMsg("");
    try {
      const r = await api("/dsh/repair", { method: "POST", body: {} });
      if (!r.ok) throw new Error(r.error || "修复失败");
      setRepairMsg(r.hint || "已写回；请完全退出并重开 DSH。");
    } catch (e) {
      setRepairMsg(`✗ ${e.message}${e.hint ? `；${e.hint}` : ""}`);
    } finally { setRepairing(false); }
  };
  return h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) onClose?.(); } },
    h("div", { className: "qbw-modal", style: { width: "min(620px, 94vw)", maxHeight: "86vh", overflow: "auto" } },
      h("h3", null, urgent ? "安全/成本警报（L3）" : "需要处理的安全提醒（L2）"),
      h("div", { className: "qbw-hint" }, `${event.level} · ${event.gate} · ${event.event}`),
      h("p", { className: "qbw-u-mt8" }, event.impact || event.reason?.message || "闸门触发了拦截。"),
      event.reason?.message ? h("div", { className: "qbw-hint" }, `原因：${event.reason.message}`) : null,
      // 具体是哪个工具/哪个会话：turn-guard 的事件只给泛化文案，用户看不懂"哪个工具在循环"。
      event.evidence?.tool ? h("div", { className: "qbw-hint", style: { marginTop: "4px" } }, `工具：${event.evidence.tool}${event.evidence.count ? `（${event.evidence.count} 次）` : ""}`) : null,
      event.evidence?.fingerprint ? h("div", { className: "qbw-hint", style: { marginTop: "2px", opacity: 0.75, wordBreak: "break-all" } }, `错误：${String(event.evidence.fingerprint).slice(Math.max(0, String(event.evidence.fingerprint).indexOf(":") + 1), 220)}`) : null,
      event.subject?.key ? h("div", { className: "qbw-hint", style: { marginTop: "2px" } }, `会话：${event.subject.key}`) : null,
      event.recommendation ? h("div", { className: "qbw-hint", style: { marginTop: "4px" } }, `建议：${event.recommendation}`) : null,
      h("div", { className: "qbw-hint", style: { marginTop: "4px" } }, "这条记录会保留；确认后不再自动弹同一事件。"),
      repairMsg ? h("div", { className: "qbw-hint", style: { marginTop: "6px", color: "var(--qbw-warn-text)" } }, repairMsg) : null,
      h("div", { className: "qbw-actions", style: { marginTop: "12px" } },
        canRepairDsh ? h(Btn, { onClick: repairDsh, disabled: repairing || !!repairMsg }, repairing ? "修复中…" : "修复 DSH 注册（MCP / bundle）") : null,
        h(Btn, { onClick: () => onAck?.(event.id) }, urgent ? "确认并关闭" : "确认"),
        h(Btn, { kind: "qbw-btn2", onClick: onClose }, "稍后"))));
}

// 通用错误报告弹窗（AGENTS 1.7）：失败必须可见 + 给下一步。
// 只在"用户必须知道并做个选择"的失败上用；普通提示仍用 toast。
export function LimitReportCard({ events = [], goTab, onAck, onMute }) {
  if (!events.length) return null;
  // 设置项被移除后，历史持久化报告仍可能引用它。用可校验的 setting id 前缀识别，降级成「该设置已移除」并隐藏跳转按钮（见 PITFALLS「删掉设置项后，历史诊断报告还指着它」）。
  const REMOVED_SETTING_PREFIXES = ["socialV2.tokenGuard."];
  const isRemoved = (ev) => {
    const s = ev?.evidence?.setting;
    return typeof s === "string" && REMOVED_SETTING_PREFIXES.some((p) => s.startsWith(p));
  };
  return h("div", { className: "qbw-card", style: { borderColor: "var(--qbw-warn-border)", marginTop: "10px" } },
    h("h4", null, "错误报告 / 限制提醒 ", h("span", { className: "qbw-badge warn" }, `${events.filter((ev) => !ev.ack).length} 条未确认`)),
    h("p", { className: "qbw-hint" }, "这些不是“随便失败了”：是某个设置上限或超时把动作挡住了。这里不弹窗；你可以去改设置，或确认这是你有意设的限制。"),
    events.slice(0, 8).map((ev) => {
      const removed = isRemoved(ev);
      return h("div", { key: ev.id, className: "qbw-item", style: { marginTop: "6px" } },
      h("div", null,
        h("div", { className: "qbw-label" },
          removed ? "该设置已移除" : (ev.reason?.message || ev.event),
          h("span", { className: "qbw-badge" }, ev.ack ? "已确认" : "未确认")),
        removed
          ? h("div", { className: "qbw-hint" }, `原提醒：${ev.reason?.message || ev.event}（配置项 ${ev.evidence?.setting || "?"} 已移除，无需再处理）`)
          : h("div", { className: "qbw-hint" }, ev.recommendation || ev.impact || ""),
        removed || !ev.evidence?.path ? null : h("div", { className: "qbw-hint" }, "设置位置：" + ev.evidence.path),
        removed || !ev.evidence?.setting ? null : h("div", { className: "qbw-hint" }, `配置项：${ev.evidence.setting} · 当前 ${ev.evidence.current ?? "?"} / 上限 ${ev.evidence.limit ?? "?"}`)),
      h("div", { className: "qbw-actions", style: { borderTop: "none", marginTop: "2px", paddingTop: "0" } },
        removed ? null : h(Btn, { kind: "qbw-btn2", onClick: () => goTab?.(ev.evidence?.tab || "qq") }, "去改设置"),
        ev.ack ? null : h(Btn, { kind: "qbw-btn2", onClick: () => onAck?.(ev.id) }, "知道了（本限制提醒）"),
        ev.ack ? null : h(Btn, { kind: "qbw-btn2", onClick: () => onMute?.(ev) }, "永久不再显示")));
    }));
}


