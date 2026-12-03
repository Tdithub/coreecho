/**
 * 设置页契约（不启浏览器）：
 *   · 加载 client.js 的 factory，检查宿主自己留下的形状（记忆页/角色页/概览/扩展/工具依赖/全部参数/诊断）；
 *   · 检查自动化快照接口被调用。
 *   · 拆分 P3-B（2026-11-30）：B站 的字段表断言（额度/四类动态/biliBridge 分享段/cardMode/
 *     鱼群七字段/agent.sandbox/share.via/口味分组）问的是「BILI_FIELDS 里有没有这些路径」，
 *     字段表已随 BiliTab 搬进 coreecho-bili → 见 plugins/coreecho-bili/scripts/test-client-contract.mjs。
 *     本脚本只留下文本断言（「这个形状还在产品里吗」）与一条反向钉。
 *
 * 运行：node scripts/test-client-contract.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const idle = () => {};
const React = {
  createElement: () => null,
  createContext: () => ({ _currentValue: null }),
  useContext: () => null,
  useCallback: (fn) => fn,
  useEffect: idle,
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  useState: (value) => [typeof value === 'function' ? value() : value, idle],
};

let client = null;
globalThis.window = {
  __ModuleLoader__: {
    load({ factory }) {
      const module = { exports: {} };
      client = factory((name) => (name === 'react' ? React : {}));
    },
  },
};

await import('../lib/client.js');
assert.ok(client, 'client.js 没有被 ModuleLoader 加载');
// 拆分 P3-B：BILI_FIELDS / QQ_BILI_SHARE_FIELDS 已随 BiliTab 搬进 coreecho-bili，
// 本 bundle 不再导出它们（字段表跟消费者走，留一份导出就是两份真源）。
assert.ok(!client.BILI_FIELDS, 'coreecho bundle 不该再导出 BILI_FIELDS（应只在 coreecho-qq 同级的 coreecho-bili 里）');
assert.ok(!client.QQ_BILI_SHARE_FIELDS, 'coreecho bundle 不该再导出 QQ_BILI_SHARE_FIELDS（它住在 BiliTab 的 QqShareSection 里，跟着搬走了）');

// 源码文本断言读 client-src/ 源树（构建产物 lib/client.js 被 esbuild 剥离注释，不能作为文本断言来源）；
// 运行时断言（factory 加载 + 导出）仍走上面的 `import('../lib/client.js')`，验证构建产物本身。
function readTree(dir) {
  let out = '';
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out += readTree(p);
    else if (entry.isFile() && entry.name.endsWith('.js')) out += `${fs.readFileSync(p, 'utf8')}\n`;
  }
  return out;
}
// 拆分 P1（2026-11-30）：纯控件（Field/Section/ListInput/SettingsModal/IdListEditor…）与
// runtime/ui/utils/api/styles/settings-context 六个公共模块搬进了 plugins/coreecho-ui/kit/，
// 宿主专有卡片切进 client-src/host-cards.js（仍在 client-src 树内，自动被扫到）。
// 文本断言的语义是「这套 UI 的源码里存在这个形状」，所以把 kit 一起拼进来源，断言逐条不改。
// 拆分 P2-2c（2026-11-30）：QQTab.js / qq-fields.js / qq-cards.js / cards/token-budget.js 搬进
// 独立 bundle coreecho-qq，下面约 40 条文本断言（白名单卡、CostCard、鱼群状态卡、ClosureCard…）
// 问的都是「这个形状还在产品里吗」，跟文件搬到哪个包无关 → 加第三条扫描根让它们跨搬迁存活，
// 一个字都不用改。代价：本门禁开始断言兄弟包的源码存在，这是有意的 —— 分裂成两份脚本
// 要机械搬 40 条，漏一条就是静默掉覆盖率。
// 注意：只有文本断言扩了扫描根；运行时断言（client.QQ_FIELDS 那 7 处）是真的拿不到，
// 已分裂到 plugins/coreecho-qq/scripts/test-client-contract.mjs。
// 拆分 P3-B（2026-11-30）：BiliTab.js / bili-fields.js 搬进独立 bundle coreecho-bili，
// 下面约 30 条文本断言（WatchHistoryCard、FishGuardStatusCard、TasteEditor、BiliQrModal、
// 扫码登录、口味权重、作息…）问的都是「这个形状还在产品里吗」，跟文件搬到哪个包无关 →
// 加第四条扫描根让它们跨搬迁存活，一个字都不用改。运行时断言（client.BILI_FIELDS 那 5 处）
// 已分裂到 plugins/coreecho-bili/scripts/test-client-contract.mjs。
const source =
  readTree(path.join(import.meta.dirname, '..', 'client-src')) +
  readTree(path.join(import.meta.dirname, '..', '..', 'coreecho-ui', 'kit')) +
  readTree(path.join(import.meta.dirname, '..', '..', 'coreecho-qq', 'client-src')) +
  readTree(path.join(import.meta.dirname, '..', '..', 'coreecho-bili', 'client-src'));
assert.ok(source.includes('"/bili/automation"'), '设置页没有调用 /bili/automation');
assert.ok(source.includes('AutomationCard'), '设置页没有今天用量卡片');
assert.ok(source.includes('QqShareSection'), '设置页没有 QQ 分享段');
// PITFALLS #21：QQ 分享段以前藏在 B站 页最底部、还是折叠的，用户找不到。
assert.ok(source.includes('定时分享视频到群'), 'QQ 分享段标题必须写人话（含「定时分享视频到群」）');
assert.ok(source.includes('"/bili/share-now"'), '缺少「立即分享一次」接口调用');
assert.ok(source.includes('goTab'), 'QQ 页缺少跳转到 B站 页的入口');
// 拆分 P3-B：cardMode 的下拉形状断言问的是 QQ_BILI_SHARE_FIELDS 表的内容，
// 字段表已随 BiliTab 搬进 coreecho-bili → 见 plugins/coreecho-bili/scripts/test-client-contract.mjs。

// QQ 白名单必须在设置页有一张常驻卡片（PITFALLS #27：以前只藏在折叠的「白名单与权限」组里）。
assert.ok(source.includes('WhitelistCard'), 'QQ 页缺少白名单卡片');
assert.ok(source.includes('QQ 白名单（群 / 人）'), '白名单卡片标题必须写人话');
assert.ok(source.includes('allow.groups') && source.includes('allow.private'), '白名单卡片没有绑定 allow.groups / allow.private');
assert.ok(source.includes('把管理员加进去'), '缺少「管理员不在私聊白名单」的修复入口');
// QQ 黑名单（2026-10-23 用户要求：白名单底下加黑名单，无论什么群都不响应黑名单里的人）。
assert.ok(source.includes('BlacklistCard'), 'QQ 页缺少黑名单卡片');
assert.ok(source.includes('QQ 黑名单（人 / 群 / 私聊）'), '黑名单卡片标题必须写人话');
assert.ok(source.includes('deny.users'), '黑名单卡片没有绑定 deny.users（人的黑名单）');
assert.ok(source.includes('把管理员移出黑名单'), '缺少「管理员在黑名单里」的修复入口');
// 2026-10-23 实测踩坑：把要「彻底拉黑」的人填进了私聊黑名单，群里却还在回。
// 卡片必须把「仅拦私聊」说清楚，并给一键迁移到「拉黑的人」。
assert.ok(source.includes('仅拦私聊'), '私聊黑名单没有标明「只在私聊里生效」');
assert.ok(source.includes('加到「拉黑的人」'), '缺少「只填在私聊黑名单」的一键迁移按钮');
// 拆分 P2-2c：QQ_FIELDS 已随 QQTab 搬进 coreecho-qq，本 bundle 不再导出它。
// 「deny.* 不能被高级参数重复一份」这类断言问的是 QQ 字段表的内容，
// 所以跟着字段表走 → plugins/coreecho-qq/scripts/test-client-contract.mjs。
assert.ok(source.includes('h(BlacklistCard'), 'QQ 页没有渲染黑名单卡片');
assert.ok(source.includes('onDenyChange: (key, list) => set(["deny", key], list)'), '黑名单卡片没有接线到 deny.*');
for (const key of ['users', 'groups', 'private']) {
  assert.ok(source.includes(`setList("${key}")`), `黑名单卡片缺少 ${key} 的输入框`);
  assert.ok(source.includes(`deny.${key}`), `黑名单卡片的标题/提示里没有写出 deny.${key}`);
}
assert.ok(!source.includes('const qqPaths'), 'QQ_FIELDS 的运行时断言应已分裂到 coreecho-qq 的契约脚本');
assert.ok(!client.QQ_FIELDS, 'coreecho bundle 不该再导出 QQ_FIELDS（字段表跟消费者走，留一份导出就是两份真源）');

// 目的机制（2026-10-24 用户要求：定期、稳定地主动找主人，分享🧀或索取）。
// 2026-11-25 桌宠板块拆除：载体只剩 QQ，前端不再有「载体选择」卡片，也不再有桌宠对话测试卡。
assert.ok(source.includes('function PurposeCard'), '缺少「主动找主人 · 目的机制」卡片');
assert.ok(source.includes('主动找主人 · 目的机制'), '目的机制卡片标题必须写人话');
assert.ok(source.includes('function PurposeTab'), '缺少独立的「目的」页组件');
assert.ok(source.includes('id: "purpose", label: "目的"'), '设置页缺少「目的」标签');
assert.ok(source.includes('h(PurposeCard, { cfg: qq'), '「目的」页没有渲染目的卡片');
assert.ok(!source.includes('h(PurposeCard, { cfg, set, busy, setBusy, toast })'), 'QQ 页不应再重复渲染目的机制卡片（同一份设置只留一处）');
// IA v5 砍批：PurposeCarrierStatusCard（载体状态卡）移除——「载体」概念把意志层
// 绑死单一渠道，与设计稿（recallFor 是 core 层统一入口）冲突；卡上那句「这一句
// 固定由 QQ 私聊发出去」已并进 PurposeTab 的 infobox。切片右端改用 PurposeTab。
const purposeCardSource = source.slice(source.indexOf('function PurposeCard'), source.indexOf('export function PurposeTab'));
for (const key of ['enabled', 'gapMinMs', 'gapMaxMs', 'initialDelayMinMs', 'dailyMax', 'quietStart', 'quietEnd', 'idleThresholdMs', 'materialWindowHours', 'biliWindowDays', 'maxMaterials', 'minMaterials', 'maxCandidates', 'retryMs', 'maxAttempts', 'promptMaxChars', 'ownerUin']) {
  assert.ok(purposeCardSource.includes(`"${key}"`), `目的机制卡片缺少 ${key} 的编辑入口`);
}
for (const endpoint of ['"/purpose/status"', '"/purpose/preview"', '"/purpose/run"']) {
  assert.ok(source.includes(endpoint), `设置页没有调用 ${endpoint}`);
}
// 桌宠板块拆除后：前端不得再有载体选择 / 桌宠对话测试 / 桌宠页。
assert.ok(!source.includes('function PurposeCarrierCard'), '目的页不应再有「载体选择」卡片（载体只剩 QQ）');
assert.ok(!source.includes('function PetChatTestCard'), '目的页不应再有桌宠对话测试卡');
assert.ok(!source.includes('function PetTab'), '设置页不应再有桌宠页');
assert.ok(!source.includes('"/pet/'), '设置页不应再调用 /pet/* 接口');
assert.ok(!source.includes('"purpose", "petModality"') && !source.includes('"purpose", "petFallbackToQQ"'), '不应再写入桌宠专用的 purpose 字段');
const pluginIndexSource = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'index.js'), 'utf8');
// 路由分发已抽到 lib/api-dispatch.js（前缀表里 purpose → handlePurpose）。
const dispatchSource = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'api-dispatch.js'), 'utf8');
assert.ok(dispatchSource.includes("['purpose', 'purpose']"), '插件缺少 /purpose 路由');
assert.ok(pluginIndexSource.includes('handlePurpose'), '插件缺少 /purpose 处理器');
assert.ok(!pluginIndexSource.includes('createPetApiService') && !pluginIndexSource.includes('path: petApi.prefix'), '插件不应再注册桌宠专用 pet-api');
assert.ok(!pluginIndexSource.includes('createPetChatService') && !pluginIndexSource.includes('createPetPurposeService'), '插件不应再装配桌宠对话 / 桌宠目的服务');
const bridgeSource = fs.readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'src', 'bridge.js'), 'utf8');
// 2026-11-25 桌宠板块拆除：桥接不再读桌宠专注模式文件（否则残留 focus.json 会永久压住 QQ 主动搭话）。
assert.ok(!bridgeSource.includes('petFocusEnabled') && !bridgeSource.includes('PET_FOCUS_FILE'), '桥接不应再读桌宠专注模式文件');
// 旧桥接代理动作保留（控制台/旧链接仍可用）。
for (const action of ['purpose-status', 'purpose-preview', 'purpose-run']) {
  assert.ok(pluginIndexSource.includes(`action === '${action}'`), `插件代理缺少 ${action} 动作`);
}

// 平台启动开关（2026-10-24 用户要求：不是所有用户都想同时开 QQ / B站）：
//   · QQ / B站 页各一个「是否启动」开关，写全局层 platforms.start.{qq,bili}；
//   · 人格卡不再在概览重复显示（统一到「角色」页，和角色包在一起）。
// 平台排版 v2（2026-11-30 用户 m04347「平台启动功能太繁琐，重复的东西很多」）改了落点，
// 但**没有减少任何一种能力**，所以下面这批钉按「能力还在不在」重锚，不按「在哪一页」：
//   · 聚合启停「一键启动 CoreEcho / 一键停止（全部）」从概览启动卡搬进「扩展」板块
//     （tabs/ToolDependencies.js:206-251），勾选项只剩两个渠道；
//   · 单渠道启停（启动/重启/停止）贴在渠道卡上（tabs/OverviewTab.js 的 platformRow）——
//     这是全仓独一份，coreecho-qq 的 QQTab.js:487 只有「重启」；
//   · 语音的本地/云端分支选择从来不是启动卡的功能，它在语音页
//     （tabs/VoiceTab.js:552-556 的 name:"voicePick" 两枚 radio + :556 的 toggle），
//     所以旧钉的「语音分支」换成断言 voicePick；
//   · 「去 X 页改启动开关」两枚指路钮砍掉：开关就在同一张卡的 kv 里，
//     叫用户去另一页改眼前的开关是这次要消灭的重复。
// 平台排版 v3（2026-11-30 用户 m05130「在平台和扩展里都可以打开这个入口，其实功能上有
// 重复了，平台并入扩展里面吧」）：「平台」板块整个并入「扩展」，OverviewTab 成为该板块
// 第一节。下面 :188 那条「去平台页 →」的钉随之翻成反向钉，:204 的生物钟目标从
// "platforms" 改成 "extensions"（"platforms" 现在既不是板块 id 也不是页签 id）。
assert.ok(source.includes('function PlatformStartCard'), '缺少平台启动开关卡片');
assert.ok(source.includes('"platforms", "start", "qq"'), 'QQ 启动开关没有绑定 platforms.start.qq');
assert.ok(source.includes('"platforms", "start", "bili"'), 'B站 启动开关没有绑定 platforms.start.bili');
assert.ok(source.includes('h(PlatformStartCard'), 'QQ / B站 页没有渲染启动开关卡片');
for (const label of ['一键启动 CoreEcho', '一键停止（全部）', '加载 QQ 账号', '隐藏启动后的命令行黑框']) {
  assert.ok(source.includes(label), `聚合启停缺少：${label}`);
}
// 聚合启停与单渠道启停必须分家在两页，否则就是 v2 之前那种「同一件事四条路径」的重复。
assert.ok(source.includes('runLaunch("start")') && source.includes('runLaunch("stop")'), '聚合启停缺少启动/停止两条路径');
assert.ok(source.includes('act("start")') && source.includes('act("restart")') && source.includes('act("stop")'), '渠道卡缺少单渠道 启动/重启/停止');
for (const action of ['start-selected', 'stop-selected']) {
  assert.ok(source.includes(`"${action}"`), `设置页没有调用 ${action}`);
  assert.ok(pluginIndexSource.includes(`action === '${action}'`), `插件代理缺少 ${action} 动作`);
}
assert.ok(source.includes('voicePick'), '语音缺少本地/云端分支选择（应在语音页自己的 voicePick 里）');
assert.ok(source.includes('start-qq') || source.includes('start-selected'), '缺少启动入口');
assert.ok(!source.includes('一键启动（含 SnowLuma）'), '旧的一键启动按钮应被整合');
assert.ok(!source.includes('随 DSH 启动自动拉起 QQ 桥接'), '旧 bridge.autoStart 开关应迁到 QQ 页的「是否启动」');
// v2 的反向钉：旧位置真的没有了（这组才是 v2 的验收核心）
assert.ok(!source.includes('去 QQ 页改启动开关') && !source.includes('去 B站 页改启动开关'), '「去 X 页改启动开关」指路钮应已砍掉（开关就在卡上）');
assert.ok(!source.includes('voiceBranch'), '旧的 voiceBranch 状态应随启动卡一起删掉（分支选择在语音页 voicePick）');
// v3 的反向钉：「平台」板块与它那两个指路落点都不该再出现。
// 注意这两条要查**带引号的代码形态**（"去平台页 →" / `=> setTab("platforms")`），不能查裸串 ——
// ToolDependencies.js:12 与 index.js:108-109 的注释里正写着这两个词解释「为什么砍掉」，
// 裸串匹配会把诚实的注释当成残留（source 是四棵树的拼接，含全部注释）。
assert.ok(!source.includes('"去平台页 →"'), '「去平台页 →」按钮应已砍掉（渠道卡就在同一板块的第一节）');
assert.ok(!source.includes('=> setTab("platforms")') && !source.includes('=> goTab("platforms")'),
  '"platforms" 不再是板块 id 也不是页签 id，任何跳转回调里都不该出现它');
assert.ok(source.includes('人格卡在「角色」页维护'), '概览移除人格卡后缺少指路文案');

// 头部状态胶囊点击跳转（2026-11-30，用户 m04859「这里加个功能吧，点击可以快速跳到对应页」）：
//   · StatusDot 给了 onClick 就渲染 <button class="qbw-dot qbw-dot-link">，没给仍是 <span>
//     —— 版本号那枚必须保持 span（它不指代任何一页），所以两个分支都要钉住；
//   · 渠道 panelId 的唯一真源是 panel/panel-nav.js 的 CHANNEL_PANEL，TAB_REGISTRY 的 moved 与
//     胶囊跳转都引用它，不许再抄第三份字面量（OverviewTab.js 与 ExtensionsTab.js 那两份已收掉）。
assert.ok(source.includes('if (!onClick) return h("span"'), 'StatusDot 必须保留不可点分支（版本号那枚是 span）');
assert.ok(source.includes('className: `${cls} qbw-dot-link`'), 'StatusDot 的可点分支必须落到 .qbw-dot-link（样式与波纹委托都认它）');
assert.ok(source.includes('export const CHANNEL_PANEL = { qq: "coreecho-qq", bili: "coreecho-bili" }'), 'CHANNEL_PANEL 必须是 panel/panel-nav.js 导出的唯一真源');
assert.ok(source.includes('moved: CHANNEL_PANEL.qq') && source.includes('moved: CHANNEL_PANEL.bili'), 'TAB_REGISTRY 的 moved 应引用 CHANNEL_PANEL，不要再写字面量');
assert.ok(!source.includes('moved: "coreecho-'), 'TAB_REGISTRY 里不该再有第二份 coreecho-qq/bili 字面量（要引用 CHANNEL_PANEL）');
assert.ok(source.includes('const goChannelDot = (entryId)') && source.includes('openMonitorPanel(panel)') && source.includes('setTab(entryId)'),
  '壳层缺少胶囊跳转的统一入口（跳渠道面板，失败落回落卡两条路都要在）');
assert.ok(source.includes('onClick: () => goChannelDot("qq")'), 'QQ 胶囊必须可点（跳 coreecho-qq 详设面板）');
// 砍链一刀（2026-12-01）：头部「B站」胶囊随同步通道删除（它读的 overview.bili 没了，
// 留着就是永远「未就绪」的假报错）；B站 状态改由「生物钟」那一枚承担，两态化。
assert.ok(!source.includes('goChannelDot("bili")'), '头部「B站」胶囊应已随 overview.bili 删除，不许带着读不到的状态回来');
// 生物钟 不归任何渠道面板，所以它是三枚里唯一「在本壳里翻页」的那枚；v3 之后落点是「扩展」
// （渠道卡就在这一板块第一节），title 原文同时是验收脚本的稳定判据，改文案要同步脚本。
assert.ok(source.includes('onClick: () => setTab("extensions")') && source.includes('跳到「扩展」板块看 B站 生物钟与启动开关'),
  '生物钟 胶囊必须跳「扩展」板块（它不归任何渠道面板，v3 之后渠道卡在这一节）');
// 这条不能只查 '.qbw-dot-link' —— kit/styles.js 里全是这个类名，会白给一个真值。
// 查逗号 + 引号收尾的那个形态，它只在 index.js 的 RIPPLE_HOSTS 选择器表里出现。
assert.ok(source.includes(', .qbw-dot-link"'), '波纹委托的 RIPPLE_HOSTS 必须包含 .qbw-dot-link（否则可点胶囊没有点击波纹）');

// 平台排版 v4（2026-12-01，用户 m07104「渠道卡片和扩展卡片都有一个，能不能都聚合在一个卡片里」）：
//   · 渠道扩展包（QQ / B站）的管理块内嵌进渠道卡 —— 共享组件 ExtPackControls（cards/ext-pack.js）
//     被两处复用，toggle/reload/JSON 语义只写一份；
//   · 「功能扩展」一节按 CHANNEL_PANEL 的键过滤，只剩非渠道的能力包（sts2、bili-live、第三方）；
//   · 跨卡指路的整句文案随合并消失。墓碑钉查整句原文 —— v4 注释谈旧形态用的是转述，
//     不许逐字引用被禁句（#143 同族：墓碑钉也会咬自己的注释）。
assert.ok(source.includes('export function ExtPackControls'), '缺少共享的扩展包管理块 ExtPackControls（cards/ext-pack.js）');
assert.ok(source.includes('embedded: true'), '渠道卡没内嵌扩展管理块（v4 合并未生效）');
assert.ok(source.includes('const channelIds = Object.keys(CHANNEL_PANEL)'), '功能扩展一节没滤掉渠道扩展包（同一渠道会出现在两张卡上）');
assert.ok(source.includes('"扩展运行中"'), '渠道卡标题行应带扩展包状态 badge（渠道活没活与扩展开没开是两件事）');
assert.ok(source.includes('扩展列表读取中'), '扩展列表没回来前必须明说读取中，不能拿空列表冒充「没有扩展包」（§1.7）');
assert.ok(!source.includes('详细设置不在这一页'), 'v4 后该指路句应整体消失：渠道扩展不再出现在功能扩展一节');
assert.ok(!source.includes('本板块上方的'), 'v4 后跨卡指路措辞应消失：一渠道一张卡');

// 设置页 IA（2026-10-24 大清理）：人设/角色合并，关键设置常驻，其余进「高级设置」。
assert.ok(source.includes('function AdvancedSettings'), '缺少统一的「高级设置」折叠组件');
assert.ok(source.includes('function Section({ title, note, children, defaultOpen = false, collapsible = true })'), 'Section 必须支持 collapsible（高级设置里不再折叠套折叠）');
assert.ok(source.includes('function PersonaEditor'), '人格卡编辑器没有抽成内嵌组件');
assert.ok(source.includes('一页编辑') || source.includes('四层'), '人格卡编辑器缺少一页四层说明');
assert.ok(source.includes('保存全部'), '人格卡编辑器缺少保存全部入口');
assert.ok(source.includes('persona.daily.md') || source.includes('人格日常'), '人格卡编辑器缺少日常层');
assert.ok(source.includes('QQ 群聊') && source.includes('QQ 私聊'), '人格卡编辑器缺少 QQ 群聊/私聊场景');
assert.ok(source.includes('拆分不会写盘') || source.includes('不会自动覆盖'), '人格卡编辑器必须说明拆分不写盘/不自动覆盖');
assert.ok(source.includes('h(PersonaEditor'), '「角色」页没有渲染人格卡编辑器');
assert.ok(!source.includes('["persona", "人设"]'), '「人设」标签必须并入「角色」，不能留第二个入口');
assert.ok(!source.includes('function PersonaTab'), '旧的 PersonaTab 必须删掉，避免两套人格卡入口');
assert.ok(!source.includes('goTab?.("persona")'), '还有按钮跳去已删除的「人设」页');
for (const [marker, page] of [
  ['h(QqFishGuardStatusCard, { busy })', 'QQ'],
  ['h(FishGuardStatusCard, { busy, toast })', 'B站'],
  ['h(MemoryCardPanel, { view: "summary"', '记忆'],
  ['h(Section, { title: "配置 JSON（高级）"', '扩展'],
  ['h(Section, { title: `备份', '诊断'],
]) {
  assert.ok(source.includes(marker), `${page}页的关键/高级组件缺失：${marker}`);
}
assert.ok(source.includes('view = "all"') && source.includes('view === "summary"') && source.includes('view === "details"'), '记忆卡没有拆成摘要/详情两态');
assert.ok(source.includes('h(MemoryCardPanel, { view: "details"'), '记忆页高级设置没有渲染记忆卡详情');
assert.ok(source.includes('collapsible: false'), '高级设置里的分组没有用 collapsible:false');

// 角色人格：设置页必须有「角色」页，能创建/加载/存档/回档。
assert.ok(source.includes('function CharactersTab'), '设置页缺少角色人格页');
assert.ok(source.includes('"角色"'), '设置页缺少「角色」标签');
assert.ok(source.includes('创建并加载'), '角色页缺少新建并加载入口');
assert.ok(source.includes('action: "load"') || source.includes('act("load"'), '角色页缺少加载角色动作');
assert.ok(source.includes('act("snapshot"'), '角色页缺少立即存档');
assert.ok(source.includes('act("restore"'), '角色页缺少回档');
assert.ok(source.includes('act("create"'), '角色页缺少创建动作');

// 观看历史 + 鱼群运行状态：用户明确要求「设置里能看到她看过什么 / 到底点没点赞」。
// 2026-11-25：观看历史不再是独立页签，已并入「B站」页（同一个扩展 extensions/bili）。
assert.ok(source.includes('function WatchHistoryCard'), '设置页缺少观看历史模块');
assert.ok(source.includes('h(WatchHistoryCard, { busy, setBusy, toast })'), '观看历史没有并进 B站 页');
assert.ok(!source.includes('["watch", "观看历史"]'), '「观看历史」页签应已并入 B站 页');
assert.ok(source.includes('needs: "bili"'), '客户端没有按扩展开关控制 B站 页签');
assert.ok(source.includes('needs: "qq"'), '客户端没有按扩展开关控制 QQ 页签');
assert.ok(source.includes('"/watch-history'), '观看历史没有调用 /watch-history');
assert.ok(source.includes('"操作"'), '观看历史缺少「操作」列');
assert.ok(source.includes('仅看了'), '观看历史缺少「仅看了」状态');
const watchActionsSource = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'coreecho-plus', 'tools', 'lib', 'watch-actions.mjs'), 'utf8');
assert.ok(watchActionsSource.includes('鱼群保护·聚拢回复'), '观看历史缺少鱼群聚拢标记');
assert.ok(source.includes('function FishGuardStatusCard'), 'B站页缺少鱼群保护运行状态卡');
assert.ok(source.includes('"/bili/fish-guard"'), '鱼群状态卡没有调用 /bili/fish-guard');
assert.ok(source.includes('上次点赞'), '鱼群状态卡没有显示上次点赞结果');
assert.ok(source.includes('最近鱼群检查'), 'B站状态卡没有显示鱼群检查记录');
assert.ok(source.includes('点赞历史'), 'B站状态卡没有显示点赞历史');
assert.ok(source.includes('likeHistory'), 'B站状态卡没有接 likeHistory');
assert.ok(source.includes('鱼群判定关键词（B站）'), 'B站页没有独立的鱼群判定关键词组');
assert.ok(source.includes('鱼群判定关键词（QQ）'), 'QQ页没有独立的鱼群判定关键词组');
assert.ok(source.includes('function ListInput'), '缺少允许输入逗号的 ListInput（旧实现会吞逗号）');
// 拆分 P3-B：B站 鱼群七字段断言问的是 BILI_FIELDS 表的内容 → coreecho-bili 的契约脚本。
// 上面三条文本断言（关键词组、ListInput）留下：它们问的是形状还在不在。
// 拆分 P2-2c：QQ 的鱼群/上线补历史/对话收尾字段断言问的是 QQ_FIELDS 表的内容，
// 字段表已随 QQTab 搬进 coreecho-qq → 见 plugins/coreecho-qq/scripts/test-client-contract.mjs。
// 下面三条文本断言留下：它们问的是「这个形状还在产品里吗」，跟文件搬到哪个包无关。
assert.ok(source.includes('closeConversation: "对话收尾"'), '工具开关缺少「对话收尾」标签');
assert.ok(source.includes('function ClosureCard'), '设置页缺少对话收尾卡片组件');
assert.ok(source.includes('h(ClosureCard, { cfg, set, overview, busy, reload })'), 'QQ 页没有渲染对话收尾卡片');
assert.ok(source.includes('收尾会留下结束点和下次的接法'), '对话收尾卡片缺少 mark_read/潜水的边界说明');
// 2026-11-27：每日 token 额度页整体移除（用户拍板：只留花费统计），这里改为「已移除」守卫。
assert.ok(!source.includes('function TokenTab'), 'Token 额度页已移除，client-src 不应再有该组件');
assert.ok(!source.includes('["tokens", "Token 额度"]'), 'Token 额度标签已移除');
assert.ok(!source.includes('api("/token-budget"'), '设置页不应再接 /token-budget 接口');
assert.ok(source.includes('function CostCard'), '花费统计卡（CostCard）应保留');
assert.ok(source.includes('function SaveTokenEntry'), '省钱清单入口（SaveTokenEntry）应保留');
// 2026-11-27：删掉设置项后，历史持久化诊断报告仍会引用它（PITFALLS「删掉设置项后，历史诊断报告还指着它」）。
// LimitReportCard 必须按 setting id 前缀识别已移除项，降级成「该设置已移除」并隐藏「去改设置」跳转。
assert.ok(source.includes('const REMOVED_SETTING_PREFIXES = ["socialV2.tokenGuard."]'), 'LimitReportCard 必须登记已移除的 setting id 前缀');
assert.ok(source.includes('removed ? "该设置已移除"'), '已移除设置的历史报告必须降级显示「该设置已移除」');
assert.ok(source.includes('removed ? null : h(Btn, { kind: "qbw-btn2", onClick: () => goTab'), '已移除设置的历史报告必须隐藏「去改设置」跳转');

// QQ 鱼群触发记录（B站 会话权限 agent.sandbox 的字段断言已分裂到 coreecho-bili 契约脚本）。
assert.ok(source.includes('function QqFishGuardStatusCard'), 'QQ 页缺少鱼群触发记录卡');
assert.ok(source.includes('"/fish-guard/qq"'), 'QQ 鱼群卡没有调用 /fish-guard/qq');
assert.ok(source.includes('最近触发'), 'QQ 鱼群卡标题没有写人话');
// 拆分 P3-B：agent.sandbox / share.via 的形状断言问的是 BILI_FIELDS 表的内容
// → plugins/coreecho-bili/scripts/test-client-contract.mjs。下面两条文本断言留下。
assert.ok(source.includes('night.minGapMin'), '作息页缺少 night.minGapMin');
assert.ok(source.includes('每窗至少 1'), '作息页提示没有写清 C 的每窗至少 1');
assert.ok(source.includes('容量警告字数') && source.includes('warnChars'), '记忆卡缺少无上限的警告字数设置');
assert.ok(source.includes('chat.presence.onlineShare'), '设置页缺少 chat 在线占比');

// 2026-10-23 用户要求：每个偏好能调权重；新用户能「一键抓取」关键词。
assert.ok(source.includes('function TasteEditor'), 'B站页缺少口味权重编辑器');
assert.ok(source.includes('/preferences/scan?'), '口味编辑器没有调用 /preferences/scan');
assert.ok(source.includes('一键抓取我的偏好'), '缺少「一键抓取」按钮');
assert.ok(source.includes('抓取账号'), '抓取结果没有显示「抓的是哪个账号」');
assert.ok(source.includes('不读浏览器登录的账号'), '抓取说明没有写清不读浏览器账号');
assert.ok(source.includes('function BiliQrModal'), '缺少扫码登录弹窗');
assert.ok(source.includes('"/bili/qr/start"'), '扫码弹窗没有调用 /bili/qr/start');
assert.ok(source.includes('/bili/qr/poll'), '扫码弹窗没有轮询 /bili/qr/poll');
assert.ok(source.includes('扫码登录小肥鱼'), 'B站 凭据卡缺少「扫码登录小肥鱼」');
assert.ok(source.includes('扫码登录主人的 B站 账号'), '主人扫码弹窗标题缺失');
assert.ok(source.includes('抓取主人'), '抓取目标缺少「抓取主人」');
assert.ok(source.includes('["preferences", "weights"]'), '口味权重没有落到 preferences.weights');
assert.ok(source.includes('权重 0 = 停用'), '口味权重缺少 0=停用 的说明');
// 拆分 P3-B：口味分组（preferences.like）的字段断言问的是 BILI_FIELDS 表的内容
// → plugins/coreecho-bili/scripts/test-client-contract.mjs。

// ── 跨平台互认 + 微博下线（2026-10-23）────────────────────────────────────────
// B站 侧唤醒必须先注入「自己是谁」：QQ 昵称/号（桥接落盘）+ B站 昵称/UID。
// 没有它，别人递来她的 QQ 主页截图，她只会当陌生人（PITFALLS #40）。
const schedulerSource = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'coreecho-plus', 'host', 'scheduler.js'), 'utf8');
assert.ok(/from '\.\.\/\.\.\/\.\.\/src\/self-identity\.js(\?rev=[^']*)?'/.test(schedulerSource), 'B站 侧没有引用统一自我卡模块');
assert.ok(schedulerSource.includes('selfIdentityBlockForBili'), 'B站 唤醒缺少自我锚点块');
assert.ok(schedulerSource.includes('readQqSelfIdentity'), 'B站 侧没有读桥接落的 QQ 自我身份');
assert.ok(/identityContextLines[\s\S]{0,400}selfIdentityBlockForBili/.test(schedulerSource), '自我锚点没有接进每轮唤醒的上下文');
// 微博明确不做：注册表里不能再有占位，设置页也不能再提。
const platformsSource = fs.readFileSync(path.join(import.meta.dirname, '..', 'lib', 'platforms.js'), 'utf8');
assert.ok(!/weibo/.test(platformsSource), 'platforms.js 里还留着 weibo 占位');
assert.ok(!/微博/.test(source), '设置页还在提微博（用户明确不做）');

// 2026-10-23 用户要求：设置页「早安」处要写明「小肥鱼需要与问候对象互为 QQ 好友」。
// QQ 对陌生人/单向好友的私聊会直接拒绝（result=16），不写清楚就会重演「到点没收到」。
assert.ok(source.includes('互为 QQ 好友'), '早安卡片没有写明「必须互为 QQ 好友」');
assert.ok(source.includes('result=16'), '早安卡片没有说明非好友私聊会被 QQ 拒绝（result=16）');

// ── 设置页“非只读项必须能改”回归（2026-10-24）──────────────────────────────
// 用户反馈：B站 作息窗口加不了/删不了、输入框打字弹回；同一类问题以前也反复出现。
// 根因是 setPath 收到字符串路径后按字符遍历，生成 n.i.g.h.t... 垃圾键：
// 界面看似改了，但读的仍是旧值，下次渲染立刻弹回。这里从三个层面钉住。
assert.ok(client.__test?.setPath, 'client 没有导出 setPath 测试钩子');
{
  const target = {};
  client.__test.setPath(target, 'night.windows', [{ start: '20:00', end: '22:00', wakes: 1 }]);
  assert.deepEqual(target, { night: { windows: [{ start: '20:00', end: '22:00', wakes: 1 }] } },
    '字符串路径必须按点号展开，不能按字符拆成 n.i.g.h.t');
  const target2 = {};
  client.__test.setPath(target2, ['socialV2', 'closure', 'enabled'], false);
  assert.deepEqual(target2, { socialV2: { closure: { enabled: false } } }, '数组路径仍必须正常工作');
  const target3 = {};
  client.__test.setPath(target3, '', 1);
  assert.deepEqual(target3, {}, '空路径不能写入垃圾键');
}
assert.ok(source.includes('set(["night", "windows"], v)'), '作息窗口没有用数组路径绑定 night.windows');
assert.ok(!source.includes('set("night.windows"'), '作息窗口还在传字符串路径（会退化成字符级嵌套）');
assert.ok(source.includes('onAllowAllChange: (value) => set(["allowAllWhenEmpty"], value)'), '「白名单为空时全部放行」没有用数组路径绑定');
assert.ok(!source.includes('set("allowAllWhenEmpty"'), '「白名单为空时全部放行」还在传字符串路径');
// 砍链一刀（2026-12-01，用户 m05130/m05181/m05737）：记忆页的「双向脱敏同步」节
// （B站→QQ 开关 / QQ→B站 开关 / 只同步这些群 / 双预览 / 审计）随 QQ⇄B站 通道整删。
// 原来这五条正向钉翻成墓碑：这些接线形态不许回来（跨平台记忆只走记忆卡 + 检索召回）。
// 墓碑断言查的是**接线形态**（带括号的调用 / const 绑定），不是裸标识符 ——
// store.js / MemoryTab.js 的砍链注释里还允许出现这些名字讲历史（PITFALLS #143 同族）。
assert.ok(!source.includes('const biliToQq ='), '记忆页不该再有 B站→QQ 开关的有效值计算（同步通道已删）');
assert.ok(!source.includes('setBiliToQqToggle('), 'biliToQqToggle 草稿机制应已随同步通道删除，不许复活');
assert.ok(!source.includes('setQqToBili('), 'qqToBili 写路径应已随同步通道删除，不许复活');
assert.ok(!source.includes('只同步这些群'), '「只同步这些群」属于已删的同步范围设置，不许回来');

// ── 通知函数接线（2026-10-30 用户反馈：语音页保存后红字 "toast is not a function"）──
// 根因：Settings 里 toast 是"浮层文案字符串"，真正的函数叫 notify；
// VoiceTab 那一处只传了 { toast }，字符串被当函数调用 → 保存成功却显示失败。
// P2 起改走 Context：renderTab 变零 props；P3 起页签走注册表（component: VoiceTab → h(entry.component)），接线搬进 ctx；
// 各 tab 在 useSettings() 里用 `notify: toast` 别名取。契约不变：局部名 toast 必须绑 notify 函数。
assert.ok(source.includes('component: VoiceTab') && source.includes('h(entry.component'), 'VoiceTab 应由页签注册表零 props 渲染（接线走 Context）');
assert.ok(source.includes('const { notify: toast, normalizedQq: qq, setQqPath: setQq, save: onSave, busy } = useSettings()'), 'VoiceTab 必须从 Context 取 notify 函数和配置/保存接线');
assert.ok(!/h\(VoiceTab, \{ toast \}\)/.test(source), 'VoiceTab 不能收裸 toast（字符串）');
{
  // 通用：所有 useSettings() destructure 里，局部名 toast 只能来自 notify: toast，
  // 不能把字符串 toast 当函数取（等价于旧 props 下钻的 `toast: notify` 契约）。
  const destructures = [...source.matchAll(/const \{([^}]*)\} = useSettings\(\)/g)];
  const bad = destructures.filter(([, ds]) => /(^|[,{]\s*)toast\s*[,}]/.test(ds));
  assert.equal(bad.length, 0, `有 Tab 在 useSettings 里把字符串 toast 当函数取：${bad.map((m) => m[0]).join(', ')}`);
}
// 拆分 P2-1（2026-11-30）：草稿数据层搬进 client-src/store.js（仍在 client-src 树内，readTree 已扫到）。
// 下面三条钉的是「形状」不是「位置」，所以跟着搬到 store 的写法，意图一个字不变。
assert.ok(source.includes('state.toastText') && source.includes('const notify = (message) =>'), '浮层文案状态应叫 toastText、通知函数叫 notify（避免两者混淆）');
assert.ok(source.includes('component: VoiceTab'), '语音页接线固定为 Context notify + 配置/保存（网盘入口已于 2026-12-02 撤掉）');
assert.ok(!source.includes('onResource: () =>'), '网盘资源入口（ctx.onResource）应已随网盘撤掉，不再出现在客户端源码里');

// ── 网盘分发已于 2026-12-02 整体撤掉（用户 m07971 第 1 点「把网盘下载板块给砍了吧」）──
// 六处 UI（语音页橙色提示块 + 按钮、记忆页按钮、向量面板三行网盘配置三处、宿主 modal 与
// 链接表、ctx.onResource、head 按钮）连同后端 /resources/open 与 /voice/packs/netdisk
// 一起删除。下面四条是墓碑：它们守的是「别再长回来」，形态带引号/带括号，免得
// 命中解释性注释（PITFALLS #143/#144）。
// 注意形态：钉带引号的 JS 字符串字面量，不钉裸中文 —— 解释性注释里会写到「获取网盘资源」
// 这几个字（说明「原来这里是啥」），裸串匹配会把诚实的注释当成残留（PITFALLS #143/#144）。
assert.ok(!source.includes('"获取网盘资源（语音、向量记忆模型）"'), '网盘入口应已删除（语音页/记忆页/modal 都不该再有）');
assert.ok(!source.includes('pan.quark.cn') && !source.includes('pan.xunlei.com'), '网盘分享链接应已删除');
assert.ok(!source.includes('api("/voice/packs/netdisk"') && !source.includes('api("/resources/open"'), '网盘后端调用应已删除');
assert.ok(!source.includes('setResourceOpen('), '网盘 modal 的状态与开关应已删除');
assert.ok(source.includes('离线包从各行的「导入」装'), '向量面板要说明离线包改走各卡片的「导入」');

// ── 桌宠板块已于 2026-11-25 拆除：不再有安装/启动入口 ──
// （旧断言「桌宠安装表单必须随请求提交」随功能一并移除）

// ── 手动导入 SnowLuma（2026-10-30 用户要求：检测按钮旁加手动选择 + 说明导入的是什么）──
assert.ok(source.includes('手动选择已安装的 SnowLuma'), '必须提供「手动选择已安装的 SnowLuma」按钮');
assert.ok(/setSnowImport\(true\)/.test(source), '按钮要打开说明弹窗（不是直接开选择框）');
assert.ok(source.includes('导入 SnowLuma 的安装位置'), '说明弹窗标题存在');
assert.ok(source.includes('SnowLuma.exe —— SnowLuma2 目录里的主程序'), '弹窗必须说清要选什么文件');
assert.ok(source.includes('不会下载、不会安装、不会移动或删除任何文件'), '弹窗必须说明不会改动文件');
assert.ok(/browseNative\("file",[^)]*"snowluma"\)/.test(source), '文件选择必须用 snowluma 过滤器');
assert.ok(!/browseNative\("file",[^)]*filter:/.test(source), '不得把原始 filter 串传给宿主');





// ── B站 登录核查 + 管理员 UID 核查 + 长 UID（2026-10-30 用户要求）──
assert.ok(source.includes('B站 登录账号'), 'B站 页要有登录账号卡片');
assert.ok(source.includes('核查登录'), '登录账号卡片要有「核查登录」');
assert.ok(/api\("\/bili\/account\/verify"/.test(source), '核查登录要调后端');
assert.ok(source.includes('✅ 登录成功'), '扫码成功后弹窗要显示成功账号');
assert.ok(source.includes('核查 UID 与昵称'), '管理员卡片要有 UID/昵称核查');
assert.ok(/api\("\/bili\/verify-user"/.test(source), 'UID 核查要调后端');
assert.ok(source.includes('4~20 位数字'), 'UID 输入要提示位数范围');
assert.ok(source.includes('用 B站 昵称填上'), '昵称不一致要能一键填上');



// ── 断线告警不再“明明连着还弹”（2026-10-31）──
assert.ok(source.includes('snowluma:send-channel-down'), '前端应识别断线告警的 dedupeKey');
assert.ok(source.includes('const stale = events.filter'), '连着时应过滤旧断线告警');
assert.ok(source.includes('body: { ids: stale.map'), '应自动确认旧断线告警');
assert.ok(source.includes('gateOverviewRef'), '用 overview 判断当前连接状态');
assert.ok(source.includes('if (!gateOverviewRef.current) return;'), '概览未就绪时不弹，避免误弹');



// ── L3 弹窗要能看出是哪个工具/哪个会话（2026-10-31）──
assert.ok(source.includes('event.evidence?.tool'), '安全提醒要显示工具名');
assert.ok(source.includes('event.evidence?.fingerprint'), '安全提醒要显示错误摘要');
assert.ok(source.includes('event.subject?.key'), '安全提醒要显示会话');





// ── SnowLuma 没启动时，不该弹“断线”L2（2026-10-31 用户反馈）──
assert.ok(source.includes('neverStarted'), '未启动（everConnected=false）也要过滤旧断线告警');
assert.ok(source.includes('sl.everConnected === false'), '按 everConnected 判断“从未启动”');

// ── DSH 注册修复入口（2026-11-01）──
assert.ok(source.includes("/dsh/repair"), "设置页要有修复 DSH 注册的入口");
assert.ok(source.includes("修复 DSH 注册"), "按钮文案要能看懂");
assert.ok(source.includes("canRepairDsh"), "L2 弹窗遇到 dsh-profile-mcp-missing 要给修复按钮");
assert.ok(source.includes('dsh-profile-mcp-script-missing'), "脚本路径漂移（条目在、脚本没了）也要给同一个修复按钮");

// ── 保存按钮/提示（2026-11-02）──
assert.ok(source.includes("保存并生效"), "主保存按钮必须明确“保存并生效”");
assert.ok(source.includes("仅保存（不重启）"), "必须保留明确的“仅保存”次按钮");
assert.ok(source.includes('className: "qbw-toast"'), "保存成功提示必须是固定 toast");
assert.ok(source.includes("qbw-settings-foot"), "弹窗保存按钮必须在固定底栏");
assert.ok(source.includes("onSaveReady"), "群管理保存要交给弹窗底栏");
assert.ok(source.includes("保存管理员并重启桥接"), "管理员卡片要有局部保存按钮");
// ── 字段级 dirty（P4a，2026-11-27；P2-1 起实现在 client-src/store.js）──
// 整串 JSON 比较会把服务端回写的键序/数字格式差异当成「有改动」，出现「没改也一直显示有改动」。
assert.ok(source.includes("touched: new Set()"), "dirty 必须改为字段级 touched 集合");
// 砍链一刀（2026-12-01）：原公式里的 state.biliToQqToggle !== null 分支随草稿机制删除；
// 这条钉逐字跟 store.js 的 recompute 现值，两边再分叉就是这里红。
assert.ok(source.includes("state.dirty = !!(state.qq && state.bili && state.unified && (state.touched.size > 0 || Object.keys(state.invalidFields).length > 0))"), "dirty 判定必须基于 touched/invalidFields，而不是整串 JSON");
assert.ok(!source.includes("JSON.stringify({ qq, bili, unified }) !== saved"), "不得再把整串 JSON 比较当 dirty 判据");
assert.ok(source.includes("dirtyCount: touched.size"), "页脚要能显示已改字段数");
// ── JSON 语法错误拦截保存（P4b，2026-11-27）──
// 解析失败只显示红字时，保存会把旧值写回去，用户输入静默丢失（UI-AND-CONSOLE §四 #5）。
assert.ok(source.includes('markInvalid?.(fieldKey, { code: "invalid.json-syntax"'), "JsonCell 必须把语法错误上报给 Context");
assert.ok(source.includes("if (invalidKeys.length)") && source.includes("已阻止保存"), "save 必须在有 JSON 语法错误时拦截");
assert.ok(source.includes("code: ${first.code}") && source.includes("hint: 先把标红的 JSON 改对"), "拦截提示必须带 code 和 hint");
// ── 长任务超时可见（P4c，2026-11-27）──
// 语音包安装轮询 240×1.5s 超时后原本静默停在「安装中」，用户以为还在装（UI-AND-CONSOLE §四 #14）。
assert.ok(source.includes('code: "voice.install-timeout"'), "安装轮询超时必须登记成显式失败，带 code");
assert.ok(source.includes("重试安装"), "安装超时后必须给重试入口");
assert.ok(!source.includes("⏳ 还在安装"), "不得再用「还在安装」把超时糊过去");
// ── 模型与思考强度（2026-11-02）──
assert.ok(source.includes("function ModelSettingsCard"), "设置页要有模型/思考强度卡");
assert.ok(source.includes("dshModelSelect"), "模型必须是目录驱动的下拉框");
assert.ok(source.includes("dshEffortSelect"), "思考强度必须是下拉框");
assert.ok(!source.includes("low / medium / high / max"), "不能再提示后端不支持的 medium");
assert.ok(source.includes("会同时修改 DSH 全局默认模型"), "模型切换必须提示全局副作用");
// ── 网盘资源入口（2026-11-06 引入，2026-12-02 撤掉）：见上方墓碑四条 ──
assert.ok(source.includes("向量记忆使用说明（人话版）"), "向量记忆 tab 顶部要有使用说明弹窗");
assert.ok(source.includes("为多个模型重建索引"), "使用说明必须讲清多模型重建入口");
assert.ok(source.includes("（已有索引）"), "多模型选择必须标注已有索引");
// 「（待补链）」那条随网盘一起撤了（2026-12-02）：它守的是网盘弹窗里百度/UC 的占位文案。
console.log('client contract tests OK');
