# 2026-12-02 · 发版门禁抓到三处遗留：体检测试等「唤醒额度」/ 扩展路由测试走老派发口 / 测试链挂已删脚本

## 1. 现象

发 1.1.0 时按 `docs/RELEASE.md` 跑 `cd plugins/coreecho && npm test`，
在 `scripts/test-doctor.mjs:89` 炸：

```
TypeError: Cannot read properties of undefined (reading 'level')
    at file:///C:/Users/Muxi/coreecho/plugins/coreecho/scripts/test-doctor.mjs:89:21
```

第 8 块在 `buildInstallChecks(...)` 的结果里找名为 `唤醒额度` 的检查项，
拿到 `undefined`。根仓库的 `npm run test:audit` **全绿**——因为 audit 只跑根 `scripts/`，
插件目录的 `scripts/` 不在名单里。

## 2. 根因

`e7234ff`（2026-11-27）「移除唤醒次数防爆破（token-guard）整套子系统」把
`plugins/coreecho/lib/doctor.js` 里的额度检查项删了（−16 行），
`lib/index.js` 也不再把 `wakeGuard` 传进 `buildInstallChecks`（−1 行），
但 **`scripts/test-doctor.mjs` 的第 8 块没跟着删**：它继续构造 `wakeGuard` 入参、
继续断言会有 warn 的「唤醒额度」项。同一提交改过 `test-client-contract.mjs`，
唯独漏了这份。

所以这不是 1.1.0 引入的回归，是 **11-27 起就红着的遗留**，只是没人跑插件测试。
根因形状与 `test-core-service-wiring` 当年一模一样：**测试写死了已被删除的形状，
而它不在任何门禁名单里**。

## 3. 改法

只动测试，不动产品代码：

- 第 8 块从「断言额度项存在且分级正确」改成反向钉子——
  **额度项必须不存在**（`唤醒额度` 已随 token-guard 退场），并保留「传了 `wakeGuard` 也不该冒出检查项」这层。
- 第 9 块去掉 `src.includes('wakeGuard: runtimeBridge?.wakeGuard')`，
  改钉反向：`lib/index.js` 里**不该**再出现 `wakeGuard:`；
  `diagnoseSnowLuma(runtimeBridge?.snowluma` 那条接线断言保留。

反正是「功能被主动删除」的墓碑，按仓库惯例写成反向钉子，比整块删掉更防复发：
将来谁把 token-guard 加回来，这两条会立刻变红，逼他同时想清楚体检要不要恢复。

## 4. 验证

- `node plugins/coreecho/scripts/test-doctor.mjs` → ✅ 新手体检判定通过。
- 整个插件套件 `cd plugins/coreecho && npm test` 重跑，见发版记录。

## 4b. 第二处：扩展路由测试还走宿主老派发口

同一轮 `npm test` 里 `scripts/test-automation-config-api.mjs` 报 `404 !== 200`（GET /bili/automation）。

它的 `invoke()` 写死 `routes.find(r => r.path === '/dsh-coreecho/api')`，即宿主总派发口。
但 2026-11-25 深度拆分把 B站 能力搬进了 `plugins/coreecho/extensions/bili/index.js`，
由扩展用 `api.registerApi`（`lib/extensions.js:294`）按**绝对路径** `/dsh-coreecho/api/bili/automation`
（`extensions/bili/index.js` 的 `ROUTES.automation`，:32）注册，不再经过宿主 prefix dispatch。

改法与 `scripts/test-host-smoke.mjs:85` 的 `subRoute()` 对齐：
新增 `waitRoute(pathname, timeoutMs = 10000)` 轮询（扩展是异步激活的，要等一下），
`invoke` 先按 `/dsh-coreecho/api${p}` 绝对路径找，找不到才退回 `/dsh-coreecho/api`。
`node scripts/test-automation-config-api.mjs` → exit 0 / automation config API tests OK。

## 4c. 第三处：插件测试链里挂着早已删除的脚本

`plugins/coreecho/package.json` 的 `scripts.test` 尾部还在 `node ../../scripts/test-token-budget-service.mjs`，
该文件在 `58dc900`「移除每日 token 额度子系统」时已随整套额度一起删除（同批删了
`test-token-budget.mjs` / `-bridge` / `-service` 三个）。于是 `npm test` 跑完 23 条测试后
以 `MODULE_NOT_FOUND` 收尾——前面全绿、最后一条假红。

改法：把那一截从测试链摘掉（额度子系统是用户拍板整体删除的，不是回归，不需要补脚本）。
摘完用一次性脚本核对链上 23 条的路径都真实存在（从插件目录相对解析），再整链重跑。

> 三处都是同一个形状：**东西被主动删/搬了，引用它的人没跟上**，而它们都不在根 audit 名单里。

## 5. 影响面

- 产品代码零改动；只有三个测试/清单文件：`plugins/coreecho/scripts/test-doctor.mjs`、
  `plugins/coreecho/scripts/test-automation-config-api.mjs`、`plugins/coreecho/package.json`（测试链）。
- 不影响根 `npm run test:audit`（它不跑插件目录），所以清单里的数字不变。
- 教训：**发版门禁里那条 `cd plugins/coreecho && npm test` 不是形式主义**——
  根 audit 全绿完全掩盖了这个红。

## 6. 还没做

- 插件目录这套测试仍然只在发版时手跑，没有进 audit 的反向守卫。
  要不要把 `plugins/*/scripts/test-*.mjs` 也纳入门禁，是下一件独立的事（会拉长 audit 时间）。
