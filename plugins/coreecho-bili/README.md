# coreecho-bili —— B站 渠道独立插件

CoreEcho 拆分（2026-11-30，P3-B）的第二个独立渠道 bundle：**coreecho 只负责接入，渠道的功能长在自己包里**。与 `../coreecho-qq/` 同构，先读那份 README 的「为什么能这么拆」与接线章节，这里只写差异。

## 现在这是什么状态

**前端已分家，后端还没迁。** 本包只做三件事，而且只验证这三件事：

1. 它是一个能被 DSH loader 解析的独立 bundle（`cordis.patch.yml` 一行，行名 = 包名）；
2. 它的 client 半边开出**自己的**整栏面板（`main` key=`coreecho-bili`），**不注册** `sidebar.panellist`（1 图标定案，入口靠 coreecho「平台接入」的跳转按钮）；
3. B站 的详细设置（账号/作息/口味/分享/互动/额度/四类动态/鱼群判定与保护/倾听/日记与推送/视频缓存/工具链 + 观看历史与点赞历史）整块住在本包里：`client-src/tabs/BiliTab.js` + `client-src/bili-fields.js`（BILI_FIELDS / BILI_ADV_CATEGORIES / QQ_BILI_SHARE_FIELDS 三张表）。

`index.js` 的宿主半边是空壳（`export function apply() {}`）—— 有意的：路由还在 coreecho 那边（extensions/bili 经 `api.registerApi` 挂在 `/dsh-coreecho/api/*`），这里先只提供「一个能被解析的宿主 entry」。P3 把 bili.* 的写门面搬进来时再换 URL。

## 与 coreecho-qq 的三个实际差异（读码定出来的）

1. **BiliTab 用了跨渠道键。** 它 `useSettings()` 解构里含 `normalizedQq` + `setQqPath`：`QqShareSection`（BiliTab.js:43）写的 `biliBridge.*` 物理上在 QQ 配置里（语义「源 B站 → 目标 QQ」）。所以本壳的 ctx 照样喂这两个键 —— 两壳共享 coreecho 的同一份 store 单例，天然可行，但契约脚本显式钉住了（缺键即红）。
2. **保存条不按 QQ 启动开关置灰。** 后端 `save(true)` 只重启 QQ 桥接（coreecho/lib/index.js:1456-1465），开关关掉时它推一条 warning 跳过重启、写盘照样成功。照抄 QQ 壳的 `disabled: start.qq === false` 会新造出「QQ 关了就不能改 B站 设置」的 bug。按钮 title 里把「只有这一条重启通道；B站 侧按她自己的调度生效」写明了。
3. **BiliTab 不调 goTab**（全文件只有 :601 一处 `useSettings()`，无跳转），所以本壳的跳转信道只服务于「跳回 CoreEcho」与自测卡的两个跳转按钮（目的/概览都在 coreecho 那边）。

## 构建与验证

```bash
# 客户端产物（esbuild → lib/client.js，iife/browser/chrome100，react 不进包，factory id = 包名）
node plugins/coreecho-bili/scripts/build-client.mjs

# 包契约（不启浏览器：字段表导出形状 + 面板形状 + ctx 面逐键核对）
node plugins/coreecho-bili/scripts/test-client-contract.mjs
```

真机验收脚本是 `../coreecho-bili/scripts/ui-bili-panel.mjs`（本包内，与 coreecho-qq 的 `ui-qq-panel.mjs` 同构）：从 coreecho「平台接入」跳进来 → 断言面板落地/服务可达/B站 详细卡形状（观看历史、鱼群状态、口味编辑、扫码弹窗）→ 跳回 CoreEcho → console 零错误。产物 `docs/ui-bili-*.png`。

## 接进 profile

与 coreecho-qq 同一套两层 junction（`~/.dsh/plugins/coreecho-bili` → 仓库插件目录；`~/.dsh/profiles/desktop/node_modules/coreecho-bili` → 上面那个链接），profile 的 `dependencies` 写 `link:` 行、`dsh.profile.bundles` 追加 `"coreecho-bili"`。

**正式并入时要把 `BUNDLE_NAMES`（`scripts/setup-dsh.mjs:145`）扩成 `['coreecho','coreecho-qq','coreecho-bili']`**，让安装器接管，别留手工接线。

接线后宿主不会自动重读：用 `plugin_manager set_bundle(target:"coreecho-bili", enabled:false)` 再 `enabled:true`（PITFALLS #129）。

## 后续阶段

| 阶段 | 做什么 |
|---|---|
| P3 | 后端写门面外移：`bili.*` 的实现从 coreecho 的 `lib/index.js` + `lib/extensions.js` 搬进本包 `index.js`，URL 换 `/dsh-coreecho-bili/api` |
| P4 | bridge.js（18,738 行，2026-12-01 实测；本条旧文「17092」是未复核误引）剥出 5 个 bili-* 模块 —— 不在本轮 |
| P5 | 跨域层（记忆同步 / `qq.biliBridge` 开关 / admin 投影）改走 Service 注册，coreecho 只做编排 |
