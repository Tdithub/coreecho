# coreecho-qq —— QQ 渠道独立插件

CoreEcho 拆分（2026-11-29）的第一个独立渠道 bundle：**coreecho 只负责接入，渠道的功能长在自己包里**。

## 现在这是什么状态

**P0 骨架，后端还没迁。** 这个包目前只做三件事，而且只验证这三件事：

1. 它是一个能被 DSH loader 解析的独立 bundle（`cordis.patch.yml` 一行，行名 = 包名）；
2. 它的 client 半边能在左侧栏开出**自己的**图标（`sidebar.panellist` id=`coreecho-qq`）与**自己的**整栏面板（`main` key=`coreecho-qq`）；
3. 它的 client 能打到 coreecho 宿主注册的 `/dsh-coreecho/api/*` 路由 —— 也就是说，**跨 bundle 共用后端 URL 是通的**。

所以面板上那张「宿主连通性自检」卡是真在调 coreecho 的 `/overview`，不是摆设。QQ 的详细设置（管理员/白名单/群策略/鱼群保护/一代二代仿真/唤醒潜水/发送节奏/黑话学习）、SnowLuma 接入卡、加载账号 modal、桥接日志，**此刻仍在 `../coreecho/client-src/tabs/QQTab.js` 与 `fields.js` 的 `QQ_FIELDS` 里**，后续阶段搬进来。

`index.js` 的宿主半边是空壳（`export function apply() {}`）—— 这是有意的：路由还在 coreecho 那边，这里先只提供「一个能被解析的宿主 entry」。

## 为什么能这么拆（前提，别再重新论证一遍）

- DSH 的 `main` slot 是 **keyed**、keyDomain 开放（"any string the owner dispatches, no compile-time key set"），`sidebar.panellist` 是 **list**、`replaceRisk: none`，官方文档原话「a fresh id is added beside the shipped entries」。
- 本机已有第三方先例：`dsh-media-desk` 与 `dshmarket` 都是「自带 sidebar 图标 + 自带整栏面板」。
- 所以「每个平台各开一栏」**不需要任何宿主新特性**。代价是侧栏图标变多（QQ/B站 各一枚），这是 UX 事实，不是技术债。
- ⚠️ 行名/`name` 必须解析到**本包自身**，不能写成 `../coreecho/...`：cordis 的 Registry 以 callback 函数本体为 identity key，同一个模块标识符被两个 loader 源解析成两份会报 `multiple Loader sources` 并 fatal（同 `../coreecho/cordis.patch.yml` 里 qq-mode 那条注释讲的机制）。

## 构建与验证

```bash
# 客户端产物（esbuild → lib/client.js，iife/browser/chrome100，react 不进包）
node plugins/coreecho-qq/scripts/build-client.mjs

# 真机验收：第二个 bundle 能不能各开一栏
node plugins/coreecho-qq/scripts/ui-p0.mjs
```

`ui-p0.mjs` 断言五条：① 侧栏出现「QQ 渠道」且点得动 → ② 整栏面板挂载并渲染自己的内容 → ③ client 调通 coreecho 宿主的 `/dsh-coreecho/api/overview` → ④ 回 CoreEcho 五板块仍在（不是替换）→ ⑤ 页面 console 无错误。任一 false → exit 1。产物 `docs/ui-p0-*.png`。

**2026-11-29 真机结果：7/7 通过，console 无错误。** 侧栏三枚图标并存（CoreEcho / QQ 渠道 / 自动化任务），QQ 渠道面板读到 `QQ 桥接运行中 true / 端口 3100 / 模式 reserved2`。

## 接进 profile（P0 是手工接线）

P0 阶段用 `C:\Users\Muxi\coreecho\_backups\wire-coreecho-qq.mjs`（幂等、可 `--revert`，会先备份 profile package.json）做两层 junction：

```
~/.dsh/plugins/coreecho-qq                      → 仓库 plugins/coreecho-qq
~/.dsh/profiles/desktop/node_modules/coreecho-qq → 上面那个链接
```

再往 profile 的 `dependencies` 写 `link:` 行、`dsh.profile.bundles` 追加 `"coreecho-qq"`。这与 `scripts/setup-dsh.mjs` 的 `ensureBundle` + `patchProfilePackage` 完全同构，只是不跑它那套 preset/MCP 重装。

**正式并入时要把 `BUNDLE_NAMES`（`scripts/setup-dsh.mjs:145`）从 `['coreecho']` 扩成含 `coreecho-qq` / `coreecho-bili`**，让安装器接管，别留手工接线。

接线后宿主不会自动重读：用 `plugin_manager set_bundle(target:"coreecho-qq", enabled:false)` 再 `enabled:true` 即可（PITFALLS #129）。

## 后续阶段

| 阶段 | 做什么 |
|---|---|
| P1 | 抽公共 UI kit 包（Field/FieldGroups/Section/Modal 族 + utils 纯函数），三个 bundle 共用，不互相读 DOM |
| P2 | 前端分家：QQTab.js + QQ_FIELDS 迁进本包，本包自己一份 esbuild |
| P3 | 后端写门面外移：`qq.*` 的实现从 coreecho 的 `lib/index.js` + `lib/extensions.js` 搬进本包 `index.js`，URL 换 `/dsh-coreecho-qq/api` |
| P5 | 跨域层（记忆同步 / admin 投影 / `qq.biliBridge` 开关）改走 Service 注册，coreecho 只做编排 |

钉子脚本（`test-plugin-contract.mjs`、`test-client-contract.mjs`、`ui-tabs.mjs`、`ui-settings-editable.mjs`）在 P2/P3 会成片失效，届时按 bundle 分裂。
