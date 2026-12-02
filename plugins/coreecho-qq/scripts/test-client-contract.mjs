/**
 * QQ 渠道包契约（不启浏览器）：
 *   · 加载 coreecho-qq 的 client.js，检查 QQ_FIELDS 真的从这个 bundle 导出（字段表跟消费者走）；
 *   · 承载拆分 P2-2c 从 coreecho 分裂过来的 7 处运行时断言（deny/allow 不重复、鱼群四字段、
 *     上线补历史五字段 + 默认开、对话收尾六字段 + 不是潜水）—— 这些断言问的是「QQ 字段表里
 *     有没有这些路径」，字段表搬过来之后只有本包能答，coreecho 那边已经拿不到 client.QQ_FIELDS；
 *   · 检查渠道面板的形状：订阅宿主服务、不自己存配置、保存条齐全、§1.7 的错误可见。
 *
 * 为什么要单独一份而不并进 coreecho 的契约脚本：coreecho 的脚本 import 的是 coreecho 的产物，
 * 而 QQ_FIELDS 已经不在那份产物里（index.js:585 的 exports 已删，并有反向钉守着）。
 * 文本断言那一半（约 40 条「这个形状还在产品里吗」）没有分裂 —— coreecho 的脚本把本包的
 * client-src 一起拼进扫描根，机械搬 40 条的风险是静默掉覆盖率。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");

const idle = () => {};
const React = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  createContext: (value) => ({ _value: value, Provider: "provider", Consumer: "consumer" }),
  useContext: (ctx) => ctx?._value,
  useCallback: (fn) => fn,
  useEffect: idle,
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  useState: (value) => [typeof value === "function" ? value() : value, idle],
};

let client = null;
globalThis.window = {
  __ModuleLoader__: {
    load({ factory }) {
      // 本包没有 module/exports 包装（P0 骨架就是直接 return 对象），照这个形态取返回值。
      client = factory((name) => (name === "react" ? React : {}));
    },
  },
};

await import("../lib/client.js");
assert.ok(client, "coreecho-qq 的 client.js 没有被 ModuleLoader 加载");
assert.ok(Array.isArray(client.QQ_FIELDS), "QQ_FIELDS 没有从渠道 bundle 导出（字段表应跟 QQTab 一起搬过来）");
assert.ok(client.TOOL_LABELS && typeof client.TOOL_LABELS === "object", "TOOL_LABELS 没有从渠道 bundle 导出（它是对象，不是数组）");
assert.ok(Array.isArray(client.QQ_ADV_CATEGORIES), "QQ_ADV_CATEGORIES 没有从渠道 bundle 导出");
assert.ok(client.QQChannelPanel, "渠道面板组件没有导出");

// ── 从 coreecho 分裂过来的 7 处运行时断言（意图逐字不变）──
const qqPaths = client.QQ_FIELDS.flatMap((group) => group.fields.map((field) => field.path.join(".")));
for (const dup of ["deny.private", "deny.groups", "deny.users"]) {
  assert.ok(!qqPaths.includes(dup), `黑名单应只在卡片里编辑（${dup} 不能被高级参数重复一份）`);
}
assert.ok(!qqPaths.includes("allow.groups") && !qqPaths.includes("allow.private"), "白名单应只在卡片里编辑，避免两处输入框");

const qqFishPaths = client.QQ_FIELDS.filter((g) => g.group.includes("鱼群")).flatMap((g) => g.fields.map((f) => f.path.join(".")));
for (const wanted of ["fishGuard.namePrefixes", "fishGuard.nameContains", "fishGuard.nameSuffixes", "fishGuard.groupNameSuffixes"]) {
  assert.ok(qqFishPaths.includes(wanted), `QQ鱼群保护缺少字段：${wanted}`);
}
// 上线补历史消息（2026-10-24 用户要求：设置里可关，默认勾选打开）。
const qqHistoryPaths = client.QQ_FIELDS.filter((g) => g.group.includes("上线补历史")).flatMap((g) => g.fields.map((f) => f.path.join(".")));
for (const wanted of ["socialV2.history.enabled", "socialV2.history.limit", "socialV2.history.maxAgeMinutes", "socialV2.history.wake", "socialV2.history.includePrivate"]) {
  assert.ok(qqHistoryPaths.includes(wanted), `QQ 上线补历史缺少字段：${wanted}`);
}
assert.ok(client.QQ_FIELDS.find((g) => g.group.includes("上线补历史"))?.note.includes("默认开"), "上线补历史必须标明默认开启");
// 对话收尾判断（2026-10-24 用户要求：发完最后一句可判断这段是否结束，不必每句都回）。
const qqClosurePaths = client.QQ_FIELDS.filter((g) => g.group.includes("对话收尾")).flatMap((g) => g.fields.map((f) => f.path.join(".")));
for (const wanted of [
  "socialV2.closure.enabled", "socialV2.closure.cooldownMs",
  "socialV2.closure.requireNoOpenQuestion", "socialV2.closure.promptInWake",
  "socialV2.closure.maxSummaryChars", "socialV2.closure.maxNextOpeningChars",
]) {
  assert.ok(qqClosurePaths.includes(wanted), `QQ 对话收尾缺少字段：${wanted}`);
}
assert.ok(client.QQ_FIELDS.find((g) => g.group.includes("对话收尾"))?.note.includes("不是潜水"), "对话收尾必须向用户说明「不是潜水」");

// ── 渠道面板的形状 ──
const source = fs.readFileSync(path.join(ROOT, "client-src", "index.js"), "utf8");

// 草稿只有一份：面板必须订宿主的服务，绝不自建第二套状态。
assert.ok(source.includes('SETTINGS_SERVICE = "coreecho.settings"'), "面板没有声明要取 coreecho.settings 服务");
assert.ok(source.includes("getSettings()"), "面板没有在调用点取服务（装配期取值会因装配顺序永久假报不可用）");
assert.ok(!source.includes("useState(null)") || !/const \[qq, setQq\]/.test(source), "面板不该自己持有 qq 配置状态（双份草稿）");
assert.ok(source.includes("useStoreSnapshot"), "面板没有订阅 store 的快照（不订阅就收不到 CoreEcho 那边的改动）");
assert.ok(source.includes("NAV_SERVICE = \"coreecho.nav\"") && source.includes("getNav()"), "面板没有接跳转信道服务");

// 主题变量的作用域是 .qbw-app（不是 :root），不包它整套退成浅色兜底 hex。
assert.ok(source.includes('className: "qbw-app qbw-channel"'), "面板根节点没有 .qbw-app（拿不到主题变量，深色模式下会整套退色）");
assert.ok(source.includes("useStyleOnce()"), "面板没有注入样式（本包不依赖 coreecho 的样式副作用）");

// 保存条：四个动作 + dirty 文案，缺一不可（面板里没有 CoreEcho 的页脚可借）。
for (const want of ["保存并生效", "仅保存", "撤销改动", "重新读取", "dirtyCount"]) {
  assert.ok(source.includes(want), `面板保存条缺少「${want}」`);
}
assert.ok(source.includes("save(true)") && source.includes("save(false)"), "保存条没有区分「保存并生效 / 仅保存」两种落盘方式");

// §1.7 失败可见：服务取不到、跳转失败、探针失败都要有一条能行动的话。
assert.ok(source.includes("拿不到 coreecho.settings 服务"), "服务缺席时没有渲染错误卡（半截页面或空白）");
assert.ok(source.includes("setRetryTick"), "错误卡的重试要触发重渲染，清空文案不会重读服务");
assert.ok(source.includes("__qbwPanelErr") || source.includes("jumpMsg"), "跳转失败没有把原因显示出来");

// QQTab 是本页的真正内容，且它只能用 ctx 面上已有的键。
const qqTab = fs.readFileSync(path.join(ROOT, "client-src", "tabs", "QQTab.js"), "utf8");
assert.ok(source.includes("h(QQTab"), "面板没有渲染 QQTab");
const destructure = qqTab.match(/const \{([^}]*)\} = useSettings\(\);/);
assert.ok(destructure, "QQTab 没有从 useSettings() 取配置（搬过来后接线断了）");
const needed = destructure[1].split(",").map((s) => s.trim().split(":")[0].trim()).filter(Boolean);
const ctxFace = source.match(/const ctx = \{([\s\S]*?)\n      \};/);
assert.ok(ctxFace, "面板没有装配 ctx 面");
for (const key of needed) {
  assert.ok(ctxFace[1].includes(`${key}:`) || ctxFace[1].includes(`${key},`), `ctx 面缺少 QQTab 要的「${key}」`);
}

// 反向钉：面板不许自己写配置文件的旁路（写盘只有一条路 = store 的 save）。
assert.ok(!source.includes("setQqPath(") || source.includes("setQqPath: store.setQqPath"), "面板绕开 store 自己改配置路径");
assert.ok(!/fetch\(["']\/dsh-coreecho\/api\/config/.test(source), "面板直接打配置写接口（必须走 store.save）");

// 头部状态胶囊点击跳转（2026-11-30，用户 m04859「点击可以快速跳到对应页」）：
// 本面板那枚「QQ 桥接」胶囊报的是桥接活没活，而桥接的启停与端口/PID 都在 CoreEcho 的
// 渠道卡上 —— 平台排版 v3（用户 m05130）之后那张卡并入「扩展」板块第一节，所以目标是
// goTab("extensions")。⚠️ "platforms" 现在既不是板块 id 也不是页签 id，goTab 到它渲染空白。
assert.ok(source.includes('onClick: () => goTab("extensions")'), "QQ 桥接胶囊没有接到「跳到扩展板块」");
assert.ok(!source.includes('=> goTab("platforms")'), '"platforms" 已不是可跳转的 id，胶囊回调里不该出现它');
assert.ok(source.includes('title: "跳到 CoreEcho 的「扩展」板块（桥接启停、端口、PID 在上方渠道卡）"'), "QQ 桥接胶囊缺少说明去哪的 title");
// 版本号那枚必须保持不可点（它不指代任何一页），否则 ui-settings-editable 会把它当控件要求可交互。
assert.ok(source.includes('h(StatusDot, null, `v${overview?.version ?? "—"}`)'), "版本号胶囊应保持不可点（没有 onClick）");

console.log("coreecho-qq client contract tests OK");
