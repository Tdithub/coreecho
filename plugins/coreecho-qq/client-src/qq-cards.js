// 拆分 P2-2c：QQ 白/黑名单卡从 coreecho 的 client-src/host-cards.js 整段搬进本包（逻辑逐字未改）。
// 这两张只服务 QQ 渠道（allow.* / deny.*），宿主不留；公共控件仍从 kit 引。
import { h } from "../../coreecho-ui/kit/runtime.js";
import { Btn } from "../../coreecho-ui/kit/ui.js";
import { IdListEditor } from "../../coreecho-ui/kit/components.js";

// 逗号分隔的 ID 输入框：本地保留原始文本（能正常打逗号），同时把解析结果
// 同步给父组件；chips 可单个删除。外部 reset / reload 时跟着更新。
export function WhitelistCard({ allow = {}, allowAll = false, ownerQQ = "", onAllowChange, onAllowAllChange }) {
  const groups = Array.isArray(allow?.groups) ? allow.groups.map(String) : [];
  const people = Array.isArray(allow?.private) ? allow.private.map(String) : [];
  const ownerMissing = Boolean(ownerQQ) && !people.includes(String(ownerQQ));
  const setList = (key) => (list) => onAllowChange(key, list);
  return h("div", { className: "qbw-admin", style: { borderColor: "var(--qbw-ok-border)", background: "linear-gradient(135deg,color-mix(in srgb, var(--qbw-ok) 10%, transparent),color-mix(in srgb, var(--qbw-brand) 6%, transparent))" } },
    h("div", { className: "qbw-admin-head" },
      h("div", null,
        h("div", { className: "qbw-admin-title" },
          "QQ 白名单（群 / 人）",
          h("span", { className: "qbw-badge " + (groups.length && people.length && !ownerMissing ? "ok" : "warn") }, `群 ${groups.length} · 人 ${people.length}`),
          allowAll ? h("span", { className: "qbw-badge warn" }, "空名单 = 全放行") : null),
        h("div", { className: "qbw-hint" },
          "只有名单里的群和私聊 QQ 能触发 QQ 侧智能体；没进名单的会被拦截。改完点底部「保存」，重启 QQ 桥接后生效。"))),
    h("div", { className: "qbw-admin-grid" },
      h("div", { className: "qbw-admin-field" },
        h("span", null, "群白名单（allow.groups）"),
        h(IdListEditor, {
          value: groups,
          placeholder: "群号，逗号分隔：123456789，987654321",
          emptyHint: "还没有群：机器人不会在任何群响应（除非开启下面的全放行）",
          onChange: setList("groups"),
        }),
        h("small", null, "群号在 QQ 群资料里看；填 5~12 位数字")),
      h("div", { className: "qbw-admin-field" },
        h("span", null, "私聊白名单（allow.private）"),
        h(IdListEditor, {
          value: people, ownerQQ: String(ownerQQ || ""),
          placeholder: "QQ 号，逗号分隔：12345678，87654321",
          emptyHint: "还没有人：所有私聊都会被拦截（管理员也进不来）",
          onChange: setList("private"),
        }),
        h("small", null, "管理员的 QQ 必须在里面，否则审批 / 私聊都不通"))),
    ownerMissing
      ? h("div", { className: "qbw-warnbox" },
          "⚠️ 管理员 QQ ", h("b", null, String(ownerQQ)), " 不在私聊白名单里：私聊和审批会被拦截。",
          h("span", { style: { marginLeft: "8px" } },
            h(Btn, { kind: "qbw-btn2", onClick: () => setList("private")([...people, String(ownerQQ)]) }, "把管理员加进去")))
      : null,
    allowAll
      ? h("div", { className: "qbw-dangerbox" }, "⚠️ 「白名单为空时全部放行」开着：任何群 / 任何 QQ 都能触发智能体。建议先填名单，再关掉这个开关。")
      : null,
    h("div", { className: "qbw-admin-foot" },
      h("label", { className: "qbw-admin-check" },
        h("input", {
          type: "checkbox", className: "qbw-switch", checked: allowAll,
          onChange: (e) => onAllowAllChange(e.target.checked),
        }),
        h("span", null, "白名单为空时全部放行（不推荐）")),
      h("span", { className: "qbw-hint" }, "黑名单（deny.*）优先于白名单，在下面的「QQ 黑名单」卡片里设置。")));
}

// ── QQ 黑名单（人 / 群 / 私聊）──────────────────────────────────────────
// 2026-10-23 用户要求：「白名单那里底下加一个黑名单功能，不响应黑名单中的人的消息，无论什么群」。
// 三档分别对应 config.deny.users / deny.groups / deny.private：
//   users   → 按**人**拦：无论在哪个群、还是私聊，他说的话都不响应（不入库、不触发唤醒）；
//   groups  → 按群拦：整个群不响应（即使它在白名单里）；
//   private → 按私聊对象拦。
// 以前 deny.private / deny.groups 藏在「黑名单（高级）」折叠组里，和白名单隔着好几屏；
// 现在统一收到这张卡，和 allow.* 一一对应，同一份数据只留一处可改（PITFALLS #27 的教训）。
export function BlacklistCard({ deny = {}, ownerQQ = "", onDenyChange }) {
  const people = Array.isArray(deny?.users) ? deny.users.map(String) : [];
  const groups = Array.isArray(deny?.groups) ? deny.groups.map(String) : [];
  const privates = Array.isArray(deny?.private) ? deny.private.map(String) : [];
  const ownerBlocked = Boolean(ownerQQ) && people.includes(String(ownerQQ));
  // 「只在私聊里被拉黑」的人：群里照样会回复。2026-10-23 真实踩过——
  // 要「彻底不理这个人」却填进了私聊黑名单，然后在群里测试发现还在回。
  const privateOnly = privates.filter((id) => !people.includes(id));
  const total = people.length + groups.length + privates.length;
  const setList = (key) => (list) => onDenyChange(key, list);
  return h("div", { className: "qbw-admin", style: { borderColor: "var(--qbw-err-border)", background: "linear-gradient(135deg,color-mix(in srgb, var(--qbw-err) 8%, transparent),color-mix(in srgb, var(--qbw-warn) 5%, transparent))" } },
    h("div", { className: "qbw-admin-head" },
      h("div", null,
        h("div", { className: "qbw-admin-title" },
          "QQ 黑名单（人 / 群 / 私聊）",
          h("span", { className: "qbw-badge " + (total ? "warn" : "") }, `人 ${people.length} · 群 ${groups.length} · 私聊 ${privates.length}`)),
        h("div", { className: "qbw-hint" },
          "黑名单优先于白名单：名单里的群 / 私聊 / 人，桥接直接不响应 —— 不回复、不触发唤醒、不写进上下文和记忆。改完点底部「保存」，重启 QQ 桥接后生效。"))),
    h("div", { className: "qbw-admin-grid" },
      h("div", { className: "qbw-admin-field" },
        h("span", null, "拉黑的人（deny.users）"),
        h(IdListEditor, {
          value: people,
          placeholder: "QQ 号，逗号分隔：12345678，87654321",
          emptyHint: "还没有人：任何人都能触发（仍受上面的白名单约束）",
          onChange: setList("users"),
        }),
        h("small", null, "无论在哪个群、还是私聊，这个 QQ 说的话都不响应")),
      h("div", { className: "qbw-admin-field" },
        h("span", null, "拉黑的群（deny.groups）"),
        h(IdListEditor, {
          value: groups,
          placeholder: "群号，逗号分隔：123456789",
          emptyHint: "还没有群：白名单里的群都能触发",
          onChange: setList("groups"),
        }),
        h("small", null, "整个群不响应；即使它在群白名单里")),
      h("div", { className: "qbw-admin-field" },
        h("span", null, "仅拦私聊（deny.private）"),
        h(IdListEditor, {
          value: privates,
          placeholder: "QQ 号，逗号分隔：12345678",
          emptyHint: "还没有人：白名单里的私聊都能触发",
          onChange: setList("private"),
        }),
        h("small", null, "⚠️ 只在私聊里不理他；他在群里照常会被回复"))),
    privateOnly.length
      ? h("div", { className: "qbw-warnbox" },
          "⚠️ 有 ", h("b", null, String(privateOnly.length)), " 个人只填在「仅拦私聊」里：他们在群里照样会被回复。",
          h("span", { style: { marginLeft: "8px" } },
            h(Btn, { kind: "qbw-btn2", onClick: () => setList("users")([...new Set([...people, ...privateOnly])]) }, `把这 ${privateOnly.length} 人加到「拉黑的人」`)))
      : null,
    ownerBlocked
      ? h("div", { className: "qbw-dangerbox" },
          "⚠️ 管理员 QQ ", h("b", null, String(ownerQQ)), " 在黑名单里：审批、私聊、管理命令都会被忽略，智能体会静默失联。",
          h("span", { style: { marginLeft: "8px" } },
            h(Btn, { kind: "qbw-btn2", onClick: () => setList("users")(people.filter((id) => id !== String(ownerQQ))) }, "把管理员移出黑名单")))
      : null,
    h("div", { className: "qbw-admin-foot" },
      h("span", { className: "qbw-hint" },
        "「拉黑的人」只拦入站：她主动发消息仍受 allow.groups / allow.private 约束；拉黑也不会删掉已经记进记忆卡的内容。")));
}
