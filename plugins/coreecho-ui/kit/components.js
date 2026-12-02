// CoreEcho 公共 UI kit —— 三个 bundle（coreecho / coreecho-qq / coreecho-bili）共用的呈现层。
// 拆分 P1（2026-11-30）从 plugins/coreecho/client-src/components.js 抽出，逐块搬运，逻辑零改动。
//
// 切线规则（对齐「coreecho 只负责接入」）：
//   · 这里只放**不打任何后端路由、不承载跨域语义**的纯控件：表单行、列表输入、JSON 单元格、
//     参数组抽屉、弹窗骨架、折叠分区、作息窗口编辑器、通用错误弹窗。
//   · 需要宿主路由（/dsh/repair、/owner-audit、/bili/verify-user）或平台接入语义的卡片
//     （管理员=QQ与B站同一人的跨域投影、白名单/黑名单=出站范围、平台启动开关、插件体检、
//      安全闸弹窗、错误报告/限制提醒）留在 ../coreecho/client-src/host-cards.js。
//   · 反向依赖禁止：本文件不引用 host-cards 任何符号（切分器逐名检查后 abort）。
//
// 消费方式：各 bundle 的 build-client.mjs 用**相对路径**引这里的源码，构建期合并进各自的
// lib/client.js，不出第二份运行时包（m01349 定案）。相对而非 bare 说明符：沙盒 node_modules
// 是指向主检出的 junction，bare 需往里塞 per-checkout 的 coreecho-ui 链接，做不到干净；
// 相对路径 esbuild 与 Node（test-client-render / test-client-contract）都能原生解析。
import { h, useEffect, useRef, useState } from "./runtime.js";
import { useSettings } from "./settings-context.js";
import { browseNative } from "./api.js";
import { Btn } from "./ui.js";
import { parseIdListText, getPath, p } from "./utils.js";

export function Row({ label, hint, children, badge }) {
  return h("div", { className: "qbw-row" },
    h("div", null,
      h("div", { className: "qbw-label" }, label, badge ? h("span", { className: "qbw-badge" }, badge) : null),
      hint ? h("div", { className: "qbw-hint" }, hint) : null),
    children);
}

// 逗号分隔的列表输入框（2026-10-23 修）：
// 以前每次按键都把 text 按逗号切开再 join 回去，逗号还没输进去就被吞掉 ✗。
// 现在本地保存原始文本，输入过程中允许逗号；解析后的数组同步给父组件，失焦时再规范化。
export function ListInput({ value, onChange, readOnly, placeholder, className }) {
  const list = Array.isArray(value) ? value.map(String) : [];
  const joined = list.join("，");
  const [text, setText] = useState(joined);
  const focused = useRef(false);
  const last = useRef(joined);
  useEffect(() => {
    if (!focused.current && joined !== last.current) {
      last.current = joined;
      setText(joined);
    }
  }, [joined]);
  const parse = (raw) => [...new Set(String(raw ?? "").split(/[,，]/).map((s) => s.trim()).filter(Boolean))];
  const commit = (nextText) => {
    const next = parse(nextText);
    last.current = next.join("，");
    onChange(next);
  };
  return h("input", {
    className,
    value: text,
    readOnly,
    placeholder,
    autoComplete: "off",
    onFocus: () => { focused.current = true; },
    onChange: (e) => { setText(e.target.value); commit(e.target.value); },
    onBlur: () => {
      focused.current = false;
      const next = parse(text);
      last.current = next.join("，");
      setText(next.join("，"));
      onChange(next);
    },
  });
}

export function Field({ f, value, onChange, readOnly, fieldKey }) {
  const { notify } = useSettings() ?? {};
  const common = { className: "qbw-input" + (f.wide ? " wide" : ""), title: f.hint || f.label };
  let control;
  if (f.kind === "switch") {
    control = h("input", { className: "qbw-switch", type: "checkbox", checked: !!value, disabled: readOnly, title: (f.hint || f.label) + "（勾选/取消后保存生效）", onChange: (e) => onChange(e.target.checked) });
  } else if (f.kind === "number") {
    control = h("input", { ...common, type: "number", step: f.step ?? "any", min: f.min, max: f.max, value: value ?? "", readOnly, onChange: (e) => onChange(e.target.value === "" ? undefined : Number(e.target.value)) });
  } else if (f.kind === "select") {
    control = h("select", { className: "qbw-select", value: value ?? "", disabled: readOnly, title: (f.hint || f.label) + "（选择后保存生效）", onChange: (e) => onChange(e.target.value) },
      (f.options ?? []).map((opt) => {
        const [v, l] = Array.isArray(opt) ? opt : [opt, opt];
        return h("option", { key: v, value: v, title: l + "（选择后保存生效）" }, l);
      }));
  } else if (f.kind === "list") {
    control = h(ListInput, {
      className: common.className,
      value,
      readOnly,
      placeholder: f.placeholder ?? "逗号分隔",
      onChange,
    });
  } else if (f.kind === "times") {
    control = h(ListInput, {
      className: common.className,
      value,
      readOnly,
      placeholder: "07:00，11:00",
      onChange,
    });
  } else if (f.kind === "textarea") {
    control = h("textarea", { className: "qbw-textarea" + (f.wide ? " wide" : ""), value: value ?? "", readOnly, title: f.hint || f.label, style: f.rows ? { minHeight: `${f.rows * 18}px` } : undefined, onChange: (e) => onChange(e.target.value) });
  } else if (f.kind === "json") {
    control = h(JsonCell, { value, onChange, readOnly, placeholder: f.placeholder, fieldKey });
  } else if (f.kind === "password") {
    control = h("input", { ...common, type: "password", value: value ?? "", readOnly, placeholder: f.placeholder ?? "已设置（保持 ******** 不变）", onChange: (e) => onChange(e.target.value) });
  } else {
    control = h("input", { ...common, value: value ?? "", readOnly, placeholder: f.placeholder, onChange: (e) => onChange(e.target.value) });
    if (f.browse && !readOnly) {
      control = h("div", { style: { display: "flex", gap: "8px", alignItems: "center" } },
        control,
        h("button", {
          type: "button",
          className: "qbw-btn2",
          onClick: async () => {
            const r = await browseNative(f.browse, f.label || "选择路径").catch((e) => ({ ok: false, error: e.message }));
            if (r.ok && r.path) onChange(String(r.path));
            else if (!r.cancelled) (notify || console.warn)(r.error || "打不开选择框，请手动填写");
          },
        }, "浏览…"));
    }
  }
  return h(Row, { label: f.label, hint: f.hint, badge: f.badge }, control);
}

// 高级设置里的参数组：QQ / B站 共用同一套渲染，避免两份 map 慢慢漂移。
export function FieldGroups({ groups, cfg, set, readOnly, groupExtra, onSave, categories, extras = [] }) {
  const [openGroup, setOpenGroup] = useState(null);
  const [search, setSearch] = useState("");
  const active = groups.find((g) => g.group === openGroup) || null;
  const cats = Array.isArray(categories) && categories.length
    ? categories
    : [{ title: "设置", members: null }];
  const categoryOf = (groupName) => {
    const hit = cats.find((c) => !c.members || c.members.includes(groupName));
    return hit ? hit.title : (cats[cats.length - 1]?.title ?? "其他");
  };
  const byCat = new Map(cats.map((c) => [c.title, { groups: [], extras: [] }]));
  for (const g of groups) {
    const title = categoryOf(g.group);
    if (!byCat.has(title)) byCat.set(title, { groups: [], extras: [] });
    byCat.get(title).groups.push(g);
  }
  for (const e of extras) {
    const title = e.category && byCat.has(e.category) ? e.category : (cats[cats.length - 1]?.title ?? "其他");
    if (!byCat.has(title)) byCat.set(title, { groups: [], extras: [] });
    byCat.get(title).extras.push(e.node);
  }
  const needle = search.trim().toLowerCase();
  const results = needle ? groups.flatMap((g) => {
    const out = [];
    if (g.group.toLowerCase().includes(needle)) out.push({ group: g, label: g.group, path: g.group });
    for (const f of g.fields) {
      const hay = `${f.label} ${f.hint || ""} ${f.path.join(".")}`.toLowerCase();
      if (hay.includes(needle)) out.push({ group: g, label: f.label, path: `${g.group} > ${f.label}` });
    }
    return out;
  }).slice(0, 40) : [];
  return h("div", null,
    h("div", { className: "qbw-search", style: { marginBottom: "8px" } },
      h("input", {
        className: "qbw-input",
        placeholder: "搜索设置：如 token防爆破、开启防爆破、唤醒",
        value: search,
        onChange: (e) => setSearch(e.target.value),
      })),
    needle ? h("div", { className: "qbw-list" },
      results.length ? results.map((r, i) => h("button", {
        type: "button", key: `${r.group.group}-${r.label}-${i}`, className: "qbw-area-btn",
        onClick: () => setOpenGroup(r.group.group),
        title: `打开 ${r.group.group}`,
      },
        h("div", { style: { minWidth: 0, textAlign: "left" } },
          h("div", { className: "qbw-area-title" }, r.path),
          h("div", { className: "qbw-hint" }, `点击打开「${r.group.group}」`)),
        h("span", { className: "qbw-area-arrow" }, "›")))
        : h("div", { className: "qbw-hint" }, "没有匹配的设置。"))
      : [...byCat.entries()].map(([title, bucket]) => {
        if (!bucket.groups.length && !bucket.extras.length) return null;
        return h("div", { key: title, className: "qbw-category" },
          h("h5", { className: "qbw-category-title" }, title),
          ...bucket.extras,
          bucket.groups.map((g) => h(AreaButton, {
            key: g.group,
            title: g.group,
            note: g.note || `${g.fields.length} 项设置`,
            badge: g.fields.length,
            onClick: () => setOpenGroup(g.group),
          })));
      }),
    active ? h(SettingsModal, {
      title: active.group,
      note: active.note,
      onClose: () => setOpenGroup(null),
      onSave,
    },
      typeof groupExtra === "function" ? groupExtra(active) : null,
      active.fields.map((f) => h(Field, {
        key: f.path.join("."),
        // P4b：JSON 字段的语法错误要能反查到具体字段，保存前据此拦截。
        fieldKey: active.group + "#" + f.path.join("."),
        f,
        value: getPath(cfg, f.path),
        readOnly: typeof readOnly === "function" ? readOnly(f) : readOnly,
        onChange: (v) => set(f.path, v),
      }))) : null);
}

export function JsonCell({ value, onChange, readOnly, placeholder, fieldKey }) {
  const { markInvalid } = useSettings() ?? {};
  const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [err, setErr] = useState("");
  const invalidRef = useRef(false);
  useEffect(() => { setText(JSON.stringify(value ?? null, null, 2)); setErr(""); invalidRef.current = false; markInvalid?.(fieldKey, null); }, [JSON.stringify(value ?? null)]);
  // 弹窗关闭/切组时若还停在一段坏 JSON 上，撤掉「不可保存」标记，别把拦截带到别的组。
  useEffect(() => () => { if (invalidRef.current) { markInvalid?.(fieldKey, null); invalidRef.current = false; } }, [fieldKey]);
  return h("div", { style: { minWidth: "260px", flex: 1 } },
    h("textarea", {
      className: "qbw-textarea", style: { minHeight: "90px" },
      value: text, readOnly, placeholder,
      onChange: (e) => {
        const next = e.target.value;
        setText(next);
        try {
          onChange(JSON.parse(next));
          setErr("");
          invalidRef.current = false;
          markInvalid?.(fieldKey, null);
        } catch (error) {
          // P4b：解析失败不能只显示红字 —— 保存时会写回旧值，静默丢掉用户的输入。
          setErr(`⚠️ JSON 语法错误（code: invalid.json-syntax）：${error.message}。修好之前不能保存。`);
          invalidRef.current = true;
          markInvalid?.(fieldKey, { code: "invalid.json-syntax", message: error.message });
        }
      },
    }),
    err ? h("div", { className: "qbw-err" }, err) : null);
}

// ── 设置区域按钮 + 弹窗：高级设置里的每组参数收成一个按钮 ─────────────
export function AreaButton({ title, note, badge, onClick }) {
  return h("button", { type: "button", className: "qbw-area-btn", title: note || title, "data-tip": note || title, onClick },
    h("div", { style: { minWidth: 0, textAlign: "left" } },
      h("div", { className: "qbw-area-title" }, title, badge ? h("span", { className: "qbw-badge" }, badge) : null),
      note ? h("div", { className: "qbw-hint" }, note) : null),
    h("span", { className: "qbw-area-arrow" }, "›"));
}

export function AreaModalCard({ title, note, onSave, busy, children, badge }) {
  const [open, setOpen] = useState(false);
  return h("div", null,
    h(AreaButton, { title, note, badge, onClick: () => setOpen(true) }),
    open ? h(SettingsModal, { title, note, onClose: () => setOpen(false), onSave, busy }, children) : null);
}

export function SettingsModal({ title, note, onClose, onSave, busy, children }) {
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!onSave) { onClose?.(); return; }
    setSaving(true);
    try { await onSave(); onClose?.(); }
    finally { setSaving(false); }
  };
  return h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) onClose?.(); } },
    h("div", { className: "qbw-modal qbw-settings-modal", style: { maxWidth: "760px", maxHeight: "84vh" } },
      h("h3", null, title),
      note ? h("p", { className: "qbw-hint" }, note) : null,
      h("div", { className: "qbw-settings-body" }, children),
      h("div", { className: "qbw-actions qbw-settings-foot" },
        onSave ? h(Btn, { onClick: save, disabled: saving || !!busy }, saving || busy === "save" ? "保存中…" : "保存") : null,
        h(Btn, { kind: "qbw-btn2", onClick: onClose, disabled: saving }, "取消"))));
}

export function Section({ title, note, children, defaultOpen = false, collapsible = true }) {
  const [open, setOpen] = useState(defaultOpen || !collapsible);
  return h("div", null,
    h("div", {
      className: "qbw-group",
      style: { cursor: collapsible ? "pointer" : "default" },
      onClick: collapsible ? () => setOpen((v) => !v) : undefined,
    },
      collapsible ? h("span", { style: { width: "14px", display: "inline-block" } }, open ? "▾" : "▸") : null,
      title,
      note ? h("small", null, note) : null),
    open || !collapsible ? h("div", { className: "qbw-rows" }, children) : null);
}

// 每个标签页只留最关键的几张卡；其余统一收进这个抽屉。
// 抽屉里的分组用 <Section collapsible={false}>，避免“折叠套折叠”点两次。
export function AdvancedSettings({ children, note = "不常用的参数都在这里；展开后同样可改，改完统一点底部保存" }) {
  return h(Section, { title: "高级设置", note, defaultOpen: false }, children);
}

// ── 管理员卡片（QQ / B站 两个标签页共用同一份身份）──────────────────────
// 为什么放在最上面：用户要求管理员的 QQ 号与 B站 UID 默认是同一个人，
// 这是比「鱼群保护 / 作息」更基础的身份设置。两个标签页改的是同一个
// unified.admin，保存时由宿主投影到 qq.ownerQQ 与 bili.owner.mid。
// 主人特权操作审计：只读桥接写好的 state/owner-audit.jsonl。
export function IdListEditor({ value, onChange, placeholder, ownerQQ = "", emptyHint = "" }) {
  const list = (Array.isArray(value) ? value : []).map(String);
  const asText = list.join("，");
  const [text, setText] = useState(asText);
  const last = useRef(asText);
  useEffect(() => {
    if (asText !== last.current) { last.current = asText; setText(asText); }
  }, [asText]);
  const parsed = parseIdListText(text);
  const commit = (nextText) => {
    const next = parseIdListText(nextText);
    last.current = next.join("，");
    onChange(next);
  };
  const change = (nextText) => { setText(nextText); commit(nextText); };
  const remove = (id) => {
    const next = parsed.filter((item) => item !== id);
    setText(next.join("，")); commit(next.join("，"));
  };
  return h("div", null,
    h("input", {
      className: "qbw-input wide", value: text, placeholder,
      onChange: (e) => change(e.target.value),
      onBlur: () => { const next = parseIdListText(text); setText(next.join("，")); commit(next.join("，")); },
    }),
    h("div", { style: { display: "flex", gap: "5px", flexWrap: "wrap", marginTop: "7px" } },
      parsed.length
        ? parsed.map((id) => h("span", {
            key: id,
            className: "qbw-chip" + (ownerQQ && id === String(ownerQQ) ? " on" : "") + (/^\d{4,15}$/.test(id) ? "" : " bad"),
          },
            ownerQQ && id === String(ownerQQ) ? "管理员 " : "",
            id,
            h("span", {
              title: "移除", style: { cursor: "pointer", opacity: 0.65, marginLeft: "1px" },
              onClick: () => remove(id),
            }, "×")))
        : h("span", { className: "qbw-hint" }, emptyHint || "（空）")));
}

export const NUMS = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫"];
export function WindowsEditor({ value, onChange }) {
  const list = Array.isArray(value) ? value : [];
  const normalizeTime = (raw) => String(raw ?? "").trim()
    .replace(/：/g, ":")
    .replace(/[０-９]/g, (ch) => String("０１２３４５６７８９".indexOf(ch)));
  const upd = (i, patch) => onChange(list.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  const del = (i) => onChange(list.filter((_, j) => j !== i));
  const add = () => onChange([...list, { start: "20:00", end: "22:00", wakes: 1 }]);
  return h("div", null,
    list.length === 0 ? h("div", { className: "qbw-warnbox" }, "没有窗口 = 永远不醒；至少加一个。") : null,
    h("div", { className: "qbw-list" }, list.map((w, i) => h("div", { className: "qbw-item", key: i },
      h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
        h("span", { className: "qbw-hint", style: { minWidth: "18px" } }, NUMS[i] ?? String(i + 1)),
        h("input", { className: "qbw-input", style: { width: "90px", minWidth: "90px" }, value: w.start ?? "", onChange: (e) => upd(i, { start: e.target.value }), onBlur: (e) => upd(i, { start: normalizeTime(e.target.value) }) }),
        h("span", { className: "qbw-hint" }, "–"),
        h("input", { className: "qbw-input", style: { width: "90px", minWidth: "90px" }, value: w.end ?? "", onChange: (e) => upd(i, { end: e.target.value }), onBlur: (e) => upd(i, { end: normalizeTime(e.target.value) }) }),
        h("span", { className: "qbw-hint" }, "醒来"),
        h("input", { className: "qbw-input", style: { width: "64px", minWidth: "64px" }, type: "number", min: 1, max: 12, value: w.wakes ?? 1, onChange: (e) => upd(i, { wakes: Number(e.target.value) || 1 }) }),
        h("span", { className: "qbw-hint" }, "次")),
      h(Btn, { kind: "qbw-btn2", disabled: list.length <= 1, onClick: () => del(i), title: list.length <= 1 ? "至少保留一个窗口；要换时间直接改" : "删掉这个窗口" }, "×")))),
    h("div", { className: "qbw-u-mt8" },
      h(Btn, { kind: "qbw-btn2", onClick: add }, "+ 添加窗口"),
      h("span", { className: "qbw-hint", style: { marginLeft: "8px" } }, "至少保留一个窗口；最后一个的 × 会置灰，想换时段直接改时间")));
}

// 插件冲突体检报告：只读结果；明确写出“未覆盖项”，避免把“没查到”当“兼容”。
export function ErrorModal({ title, message, hint, tried, actions = [], disabled, onClose }) {
  return h("div", { className: "qbw-modal-backdrop", onClick: (e) => { if (e.target === e.currentTarget) onClose?.(); } },
    h("div", { className: "qbw-modal" },
      h("h3", null, "⚠️ " + (title || "操作失败")),
      message ? h("p", null, message) : null,
      hint ? h("p", { className: "qbw-hint" }, hint) : null,
      (tried || []).length
        ? h("details", { className: "qbw-u-mt4" },
          h("summary", { style: { cursor: "pointer", fontSize: "12px", opacity: 0.8 } }, `试过 ${tried.length} 个位置（点开看）`),
          h("ul", { style: { margin: "6px 0 0", paddingLeft: "18px", fontSize: "11.5px", lineHeight: "17px", wordBreak: "break-all" } },
            tried.map((p, i) => h("li", { key: i }, p))))
        : null,
      h("div", { className: "qbw-actions" },
        ...(actions || []).map((a) => h(Btn, {
          key: a.label, ...(a.kind ? { kind: a.kind } : {}), disabled: disabled || a.disabled, onClick: a.onClick,
        }, a.label)),
        h(Btn, { kind: "qbw-btn2", onClick: onClose }, "关闭"))));
}

