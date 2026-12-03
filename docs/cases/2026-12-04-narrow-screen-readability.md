# 窄屏（720）下维护页两处读不下去：路径表断在词中间、首屏被可选提示占满

日期：2026-12-04　｜　影响版本：设置页「维护」标签（1.3.0 及之前）

## 一、现象

把 DSH 主窗压到约 706×1003（等价 720 窄屏）逐个板块复看，维护页有两处没法看：

- **「路径」表的长路径被挤成两行、断在词中间**：`C:\Users\Muxi\coreecho\state\bridge.log` 显示成 `bridge.j` + `s`，`...config.json` 显示成 `config.js` + `on`。既读不出是哪条路径，也没法一眼抄走。
- **首屏被两条黄色可选告警占满**：`本地推理（9880 GPT-SoVITS 没起）` 与 `云端语音（8767 voice-cloud.bat 未监听）` 排在必检项前面，必检项被挤到折叠线以下；而 voxd（8765）是好的，主链本来没有故障。

第三处（右下角桌宠压住内容）**不在本仓库代码里**，见「五、影响面与教训」。

## 二、根因

1. **路径表没有缩略策略**。`.qbw-kv` 是两列网格，值列宽度不够时按字符折行，长路径没有 `ellipsis` 也没有 `title`，窄屏必然断词。
2. **可选组件和必检项混在同一个数组里**。`plugins/coreecho/lib/index.js` 的 `handleDiagnostics` 把 `ffmpeg`、三个语音端口、`语音配置` 与「插件目录 / 桥接 / 隐私策略」一起 `push` 进 `checks`，响应里没有「这条是可选」的标记，前端只能按顺序渲染 → 谁排前面谁先占首屏。
3. **健康判定原本靠名字兜底**：`{ ok: allChecks.every((c) => c.ok || c.name.includes('可选')) }`。只有名字里写了「（可选）」的项能放行；语音端口那类没有名字标记的可选项一缺，整个「体检」就判成「有项不可用」——主链好好的，红牌却是可选组件给的。

## 三、修法

**后端（标记，不改变谁必检）** `plugins/coreecho/lib/index.js`

- `add(name, ok, detail = '', extra = {})`：多一个 `extra` 透传，用来给条目打 `{ optional: true }`。
- 打上 `optional: true` 的四类：`ffmpeg（可选）`、非 `voxd` 的两个语音端口（`const optional = item.key !== 'voxd'`）、`语音配置` 那条「本地路由但本地引擎没起」。`voxd` 仍必检——它是语音主链。
- 健康判定改为只看必检项，并把两个计数回给前端：

```js
const isOptional = (c) => c.optional === true || String(c.name).includes('可选');
const requiredFailed = allChecks.filter((c) => !isOptional(c) && !c.ok).length;
const optionalWarn = allChecks.filter((c) => isOptional(c) && !c.ok).length;
json(res, 200, { ok: requiredFailed === 0, requiredFailed, optionalWarn, checks: allChecks, installOk: installOk(install), install: installJob, bridge, paths: pathSummary() });
```

**前端（分组 + 缩略 + 可复制）** `plugins/coreecho/client-src/tabs/DiagnosticsTab.js`

- `isOptionalCheck(c)`：`c.optional === true || /（可选）$/.test(c.name)`；`checks` 分成 `requiredChecks` 与 `optionalChecks` 两段渲染。
- 必检项留在「体检」卡里；可选提示折成一张 `可选提示（N）` 卡（`Section` 默认收起，note 写「不影响收发主链」），与必检卡并排——窄屏下就是一行标题，不再抢首屏。`requiredFailed` 顺手进了「体检」卡的红牌：`有项不可用（N）`。
- `shortPath(raw)`：只显示末两段（`…\state\bridge.log`），前后缀按 `\` / `/` 自适应，长度不比原文短就原样显示。
- 路径 `<span>` 带 `title`（悬停看全路径）、`cursor: copy`，点一下 `navigator.clipboard.writeText` 复制并 toast；环境不给剪贴板时提示手动选中，不静默失败。
- `plugins/coreecho/lib/client.js` 是生成物，用 `node plugins/coreecho/scripts/build-client.mjs` 重建，不手改。

**为什么不改 CSS 折行**：`.qbw-kv` 全局在用（几十张卡），改折行策略会连带影响所有表格；路径这种「一长串无空格」的值，缩略 + 悬停 + 复制比硬折行更接近真正需求。

## 四、验证

- `node plugins/coreecho/scripts/build-client.mjs` → 生成物里能 grep 到 `shortPath` / `optionalChecks` / `requiredFailed`，`checkRows` 已消失。
- `node plugins/coreecho/scripts/test-client-contract.mjs` → OK。
- `cd plugins/coreecho && npm test` → `PLUGIN_EXIT=0`（含 `test-host-smoke` 对 `/dsh-coreecho/api/diagnostics` 的返回键断言）。
- 全量 `npm run test:audit` → 见提交说明（本轮 261/274 通过、13 条环境闸跳过、零 FAILED）。
- 窄屏复看：压到 706 宽后维护页首屏只有一张体检卡 + 一行「可选提示（2）」，路径列显示 `…\state\bridge.log`，悬停出全路径、点击有 toast。

## 五、影响面与教训

- **HTTP 契约只增字段**：`requiredFailed` / `optionalWarn` 是新增，`ok` 语义收紧为「必检项全过」（比以前更准：可选组件缺了不再把体检判红）。`checks` 里多了 `optional` 字段，老前端忽略它也能照常渲染。
- **不影响主链**：这里的「主链」= 收发消息、语音合成、桥接状态；voxd 仍然必检，掉线照样红。
- 桌宠那一处：右下角常驻的是 DSH 自带桌宠（`~/.dsh/pet.json` → `display.visible`），窗口窄了它必然压内容。关掉桌宠即可（`display.visible: false` 或在 DSH 设置里关），**不为它给面板加边距**——那是拿主界面去适配一个可关的装饰。
- 教训：① 可选依赖不该出现在首屏告警里，它要么折叠、要么根本不发告警；② 一长串无空格的路径值，缩略 + 悬停 + 复制比折行有用；③ 健康判定要按「必检项」算，别靠名字里有没有「可选」两个字。

### 追加（同日，第二遍复看之后）

首版把缩略规则只用在「路径」卡，复看时发现**体检项的 detail 里也有长路径**（%USERPROFILE%\coreecho\src\bridge.js、…\tools\bili.mjs、…\char-mw5te5m9\persona.md），照样会断在词中间，只是断点不如路径卡扎眼。于是把规则提出来做成通用件：

- `isPathLike(s)`：`/[\\/]/.test(s) && s.length > 28` —— 只有「像路径且确实长」才缩；短路径（`C:\Users\Muxi\coreecho`，22 字）原样显示，不为了整齐把能读全的值也截掉。
- `valueEl(text)`：体检 detail 与路径卡共用同一个渲染函数，带 `title` 悬停看全、点一下复制。
- `checkGlyph(c)`：`c.ok ? "✓" : (c.level === "warn" || isOptionalCheck(c) ? "⚠️" : "✗")` —— 可选组件缺了画 ⚠️ 不画 ✗。它只是「这条没装/没起」，画红叉会让人以为故障；既然已经折进「可选提示」卡，图标也该跟语义一致。

复看结果（706 宽逐屏）：体检卡所有 detail 单行不破词；路径卡 pluginRoot 显示 `…\plugins\coreecho`，qqbotRoot 因不足 28 字保持全路径；可选卡折叠态只占一行标题。
