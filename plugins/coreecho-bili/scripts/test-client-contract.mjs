/**
 * B站 渠道包契约（不启浏览器）：与 coreecho-qq/scripts/test-client-contract.mjs 同构。
 *   · 加载 coreecho-bili 的 client.js，检查三张字段表真的从这个 bundle 导出（字段表跟消费者走）；
 *   · 承载拆分 P3-B 从 coreecho 分裂过来的运行时断言（额度/四类动态路径、biliBridge 分享段、
 *     cardMode 下拉、鱼群七字段、agent.sandbox、share.via 首项、口味分组）—— 这些断言问的是
 *     「B站 字段表里有没有这些路径」，字段表搬过来之后只有本包能答，coreecho 那边已拿不到；
 *   · 检查渠道面板的形状：订阅宿主服务、不自己存配置、保存条齐全、§1.7 的错误可见、
 *     ctx 面喂齐 BiliTab(:601) 解构出来的每一个键（含跨渠道的 setQqPath/normalizedQq）。
 *
 * 为什么要单独一份：BILI_FIELDS / QQ_BILI_SHARE_FIELDS 已不在 coreecho 的产物里
 *（它的 exports 已删并有反向钉守着）。文本断言那一半没有分裂 —— coreecho 的脚本把本包的
 * client-src 一起拼进扫描根，机械搬的风险是静默掉覆盖率。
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
      // 本包没有 module/exports 包装（与 coreecho-qq 同一形态），照这个形态取返回值。
      client = factory((name) => (name === "react" ? React : {}));
    },
  },
};

await import("../lib/client.js");
assert.ok(client, "coreecho-bili 的 client.js 没有被 ModuleLoader 加载");
assert.ok(Array.isArray(client.BILI_FIELDS), "BILI_FIELDS 没有从渠道 bundle 导出（字段表应跟 BiliTab 一起搬过来）");
assert.ok(Array.isArray(client.QQ_BILI_SHARE_FIELDS), "QQ_BILI_SHARE_FIELDS 没有从渠道 bundle 导出（它住在 BiliTab 的 QqShareSection 里）");
assert.ok(Array.isArray(client.BILI_ADV_CATEGORIES), "BILI_ADV_CATEGORIES 没有从渠道 bundle 导出");
assert.ok(client.BiliChannelPanel, "渠道面板组件没有导出");

// ── 从 coreecho 分裂过来的运行时断言（意图逐字不变）──
const biliPaths = client.BILI_FIELDS.flatMap((group) => group.fields.map((field) => field.path.join(".")));
for (const wanted of [
  "limits.daily",
  "limits.replyDaily",
  "limits.taDaily",
  "limits.mineDaily",
  "limits.minePerPerson",
  "limits.globalMin",
  "limits.perUpMin",
  "limits.perVideoMin",
  "limits.perThreadMin",
  "dynamics.enabled",
  "dynamics.gapMin",
  "dynamics.kinds.best.enabled",
  "dynamics.kinds.best.slot",
  "dynamics.kinds.best.minLen",
  "dynamics.kinds.best.maxLen",
  "dynamics.kinds.best.prefix",
  "dynamics.kinds.gaming.slot",
]) {
  assert.ok(biliPaths.includes(wanted), `B站页缺少可编辑字段：${wanted}`);
}

const sharePaths = client.QQ_BILI_SHARE_FIELDS.map((field) => field.path.join("."));
for (const wanted of [
  "biliBridge.enabled",
  "biliBridge.share.enabled",
  "biliBridge.share.times",
  "biliBridge.share.groups",
  "biliBridge.share.gapMs",
  "biliBridge.share.cardMode",
  "biliBridge.dynamics.enabled",
  "biliBridge.dynamics.pollIntervalMs",
  "biliBridge.dynamics.groups",
]) {
  assert.ok(sharePaths.includes(wanted), `QQ 分享段缺少字段：${wanted}`);
}

const cardModeField = client.QQ_BILI_SHARE_FIELDS.find((f) => f.path.join(".") === "biliBridge.share.cardMode");
assert.equal(cardModeField?.kind, "select", "分享形式必须是下拉，不是布尔开关");
assert.deepEqual((cardModeField.options ?? []).map(([v]) => v), ["text", "miniapp", "off"]);

const biliFishPaths = client.BILI_FIELDS.filter((g) => g.group.includes("鱼群")).flatMap((g) => g.fields.map((f) => f.path.join(".")));
for (const wanted of ["fishGuard.namePrefixes", "fishGuard.nameContains", "fishGuard.nameSuffixes", "fishGuard.extraFishMids", "fishGuard.likeGapMinMs", "fishGuard.failedLikeCooldownHours", "fishGuard.forceGather"]) {
  assert.ok(biliFishPaths.includes(wanted), `B站鱼群保护缺少字段：${wanted}`);
}

const biliAgentField = client.BILI_FIELDS.flatMap((g) => g.fields).find((f) => f.path.join(".") === "agent.sandbox");
assert.ok(biliAgentField, "B站页缺少 agent.sandbox 会话权限设置");
assert.equal(biliAgentField.kind, "select");
assert.deepEqual((biliAgentField.options ?? []).map(([v]) => v), ["danger-full-access", "workspace-write"]);

const shareViaField = client.BILI_FIELDS.flatMap((g) => g.fields).find((f) => f.path.join(".") === "share.via");
assert.ok(shareViaField, "B站页缺少 share.via");
assert.equal(shareViaField.kind, "select");
assert.equal(shareViaField.options?.[0]?.[0], "dynamic", "share.via 默认项必须是 dynamic");

const tasteGroup = client.BILI_FIELDS.find((g) => g.group.includes("口味"));
assert.ok(tasteGroup, "B站参数里缺少口味分组");
assert.ok(tasteGroup.fields.some((f) => f.path.join(".") === "preferences.like"), "口味分组缺少 preferences.like");

// ── 渠道面板的形状 ──
const source = fs.readFileSync(path.join(ROOT, "client-src", "index.js"), "utf8");

// 草稿只有一份：面板必须订宿主的服务，绝不自建第二套状态。
assert.ok(source.includes('SETTINGS_SERVICE = "coreecho.settings"'), "面板没有声明要取 coreecho.settings 服务");
assert.ok(source.includes("getSettings()"), "面板没有在调用点取服务（装配期取值会因装配顺序永久假报不可用）");
assert.ok(source.includes("useStoreSnapshot"), "面板没有订阅 store 的快照（不订阅就收不到 CoreEcho 那边的改动）");
assert.ok(source.includes('NAV_SERVICE = "coreecho.nav"') && source.includes("getNav()"), "面板没有接跳转信道服务");

// 主题变量的作用域是 .qbw-app（不是 :root），不包它整套退成浅色兜底 hex。
assert.ok(source.includes('className: "qbw-app qbw-channel"'), "面板根节点没有 .qbw-app（拿不到主题变量，深色模式下会整套退色）");
assert.ok(source.includes("useStyleOnce()"), "面板没有注入样式（本包不依赖 coreecho 的样式副作用）");

// 保存条：四个动作 + dirty 文案，缺一不可（面板里没有 CoreEcho 的页脚可借）。
for (const want of ["保存并生效", "仅保存", "撤销改动", "重新读取", "dirtyCount"]) {
  assert.ok(source.includes(want), `面板保存条缺少「${want}」`);
}
assert.ok(source.includes("save(true)") && source.includes("save(false)"), "保存条没有区分「保存并生效 / 仅保存」两种落盘方式");
// P3-B 的关键差异：保存条**不按 QQ 启动开关置灰**。后端 save(true) 只重启 QQ 桥接，
// 开关关掉时它推 warning 跳过重启、写盘照样成功；照抄 QQ 壳会新造出「QQ 关了就不能改 B站 设置」。
assert.ok(!source.includes("platforms?.start?.qq === false"), "B站 保存条不该被 QQ 启动开关置灰（后端只重启 QQ 桥接）");

// §1.7 失败可见：服务取不到、跳转失败、探针失败都要有一条能行动的话。
assert.ok(source.includes("拿不到 coreecho.settings 服务"), "服务缺席时没有渲染错误卡（半截页面或空白）");
assert.ok(source.includes("setRetryTick"), "错误卡的重试要触发重渲染，清空文案不会重读服务");
assert.ok(source.includes("__qbwPanelErr") || source.includes("jumpMsg"), "跳转失败没有把原因显示出来");

// BiliTab 是本页的真正内容，且它只能用 ctx 面上已有的键。
const biliTab = fs.readFileSync(path.join(ROOT, "client-src", "tabs", "BiliTab.js"), "utf8");
assert.ok(source.includes("h(BiliTab"), "面板没有渲染 BiliTab");
assert.ok(biliTab.includes('from "../bili-fields.js"'), "BiliTab 还在从 coreecho 的 fields.js 取字段表（搬过来后接线断了）");
const destructure = biliTab.match(/const \{([^}]*)\} = useSettings\(\);/);
assert.ok(destructure, "BiliTab 没有从 useSettings() 取配置（搬过来后接线断了）");
const needed = destructure[1].split(",").map((s) => s.trim().split(":")[0].trim()).filter(Boolean);
const ctxFace = source.match(/const ctx = \{([\s\S]*?)\n      \};/);
assert.ok(ctxFace, "面板没有装配 ctx 面");
for (const key of needed) {
  assert.ok(ctxFace[1].includes(`${key}:`) || ctxFace[1].includes(`${key},`), `ctx 面缺少 BiliTab 要的「${key}」`);
}
// QqShareSection 写 biliBridge.* 走的是 setQqPath —— 跨渠道键必须显式在面上。
assert.ok(ctxFace[1].includes("setQqPath:") && ctxFace[1].includes("normalizedQq"), "ctx 面缺跨渠道键（QqShareSection 会炸）");

// 反向钉：面板不许自己写配置文件的旁路（写盘只有一条路 = store 的 save）。
assert.ok(!source.includes("setBiliPath(") || source.includes("setBiliPath: store.setBiliPath"), "面板绕开 store 自己改配置路径");
assert.ok(!/fetch\(["']\/dsh-coreecho\/api\/config/.test(source), "面板直接打配置写接口（必须走 store.save）");

// 头部状态胶囊点击跳转（2026-11-30，用户 m04859「点击可以快速跳到对应页」）：
// 生物钟的启停与「启动开关」在 CoreEcho 的渠道卡上（本页只有作息参数），所以这枚胶囊必须
// 走 goTab(...)（信道 + selectPanel）。平台排版 v3（用户 m05130）之后那张卡并入「扩展」板块。
assert.ok(source.includes('onClick: () => goTab("extensions")'), "生物钟胶囊没有接到「跳到扩展板块」");
assert.ok(!source.includes('=> goTab("platforms")'), '"platforms" 已不是可跳转的 id，胶囊回调里不该出现它');
assert.ok(source.includes('title: "跳到 CoreEcho 的「扩展」板块（生物钟启停、启动开关在上方渠道卡）"'), "生物钟胶囊缺少说明去哪的 title");
// 「B站」与版本号两枚必须保持不可点：点「B站」等于跳到自己，没有意义。
// 砍链一刀（2026-12-01）：原「B站」胶囊（读 overview.bili 的 B 向同步状态）随同步通道
// 删除。原来的反向钉「不该可点」已成假绿（被钉的形态整个不存在）→ 翻成墓碑正向检查：
// biliStatus 这个变量本身不许回来，回来就是同步状态面复活。
assert.ok(!source.includes('biliStatus'), "「B站」胶囊应已随 overview.bili 删除，biliStatus 变量不该还在");
assert.ok(source.includes('h(StatusDot, null, `v${overview?.version ?? "—"}`)'), "版本号胶囊应保持不可点（没有 onClick）");

console.log("coreecho-bili client contract tests OK");
