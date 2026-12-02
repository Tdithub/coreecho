# 两套插件加载器收成一套（subplugins → extensions）

> 2026-11-25。触发：用户问「现在的插件的整体框架是怎么样的了」，勘查后指出
> 「先收掉两套加载器——现在子插件和扩展各有一套 API 形状，写插件的人得先决定用哪套，
> 这是框架层面最容易长歪的地方」，并拍板路线 B（全并进 ExtensionHost）+ 双收窄
> （`config.set` 改只读、`bili.run` 移出 api 走 capabilities 白名单）。

## 现象

- 用户看到什么：不是报错，是**结构病**。同一个仓库里并存两套插件加载器：
  - `plugins/coreecho/subplugins/<id>/`：cordis 静态 `insert`（`cordis.patch.yml`）发现，
    入口是 ESM 包导出 `name` / `inject` / `apply(ctx, config)`，能力面只有
    `ctx.get('coreecho')` + `ctx.get('coreecho.host')`，路由自己 `ctx.webServer.register`
    （**可与宿主撞车**），启停要改 yml + 重启 DSH，**没有任何契约测试之外的热停用**。
  - `plugins/coreecho/extensions/<id>/`：运行时 `readdir` + `manifest.json` 发现，入口导出
    `activate(api)`，能力面 20 项（含 `paths`×9、`config.get/set`、`registerPlatform`、
    `registerRoute`、`on/emit`、`bili.run`、`crypto`），路由自动挂 `/dsh-coreecho/ext/<id>/`
    （天然隔离），设置页开关热启停 + disposers 清理。
- 复现步骤：`ls plugins/coreecho/subplugins plugins/coreecho/extensions`；对比两个入口函数的
  签名即可。写插件时第一件事必须回答「用哪套」。
- 影响面：**没有数据风险、没有运行时报错**，影响的是框架可维护性与边界一致性。当时线上
  `extensions/` 零负载（`bili-live` / `sts2` 都 `enabled:false`），`subplugins/` 只有 `bili`
  一个在跑（两条只读路由）——**所以那一刻改 api 形状的线上风险为零**。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 / DSH 0.2.2-rc.5（desktop） |
| CoreEcho 版本 | v1.0.0 |
| 安装方式 | git 仓库 `C:\Users\Muxi\coreecho`，插件经 `~/.dsh/coreecho` junction 加载 |
| 其它 | Node v24.12.0；桥接 PID 71428（本轮不重启桥接，改动只在宿主插件侧） |

## 根因

- 代码位置（改动前）：
  - `plugins/coreecho/lib/extensions.js`（342 行，`class ExtensionHost`）
  - `plugins/coreecho/lib/host-api.js`（99 行，`createHostApi` / `HOST_API_VERSION='1.0.0'`）
  - `plugins/coreecho/subplugins/bili/index.js`（118 行，`apply(ctx, config)`）
  - `plugins/coreecho/cordis.patch.yml` 第三个 `insert` 行 `coreecho-bili`
  - `plugins/coreecho/lib/index.js` `ctx.provide('coreecho.host', hostApi)`
- 问题链条：CORE-HUB 第一批为了「子插件不许 import 宿主 lib/」而**新增了第二个契约**
  `coreecho.host`（`lib/host-api.js`），于是出现两套发现机制、两套入口签名、两套边界强度：
  - 子插件：机制保证零写通道（只给 `registerApi`），但没有热停用、没有设置页入口；
  - 扩展：热停用 + 设置页可见，却给了 `config.set`（写配置）与 `bili.run`（`execFile` 跑任意
    B站命令）——同仓库两种安全哲学。
  两套还各自演化：`test-subplugin-contract.mjs` 9 条断言守着 `subplugins/`，
  **`extensions/` 侧一条契约测试都没有**。
- 为什么之前没发现：两套各自都能跑（`bili` 在子插件侧跑得好），矛盾只在「新写一个插件」时
  才暴露；且当时把 `coreecho.host` 当成「受控设施」的正解，没意识到它等于第二份契约。

## 完整逻辑（给用户看的那一遍）

- **链路**：`lib/index.js` `apply(ctx)` → `new ExtensionHost({...})`（唯一加载器）→
  `void activateExtensions()` 读 `extensions/<id>/manifest.json` → `import(index.js)` →
  `activate(api)` → 扩展调 `api.registerApi(绝对路径)` 或 `api.registerRoute(相对路径)`。
  绝对路径那条经宿主注入的 `registerHostRoute`（= `lib/index.js` 的 `route()`）注册，
  与宿主 44 个 API 分支共用同一套守卫（回环 / 同源 / content-type / `conn.requestRejection`）。
- **机制**：插件的写能力不是「约定不要用」，而是**装配完自检**——
  `createApi` 末尾 `assertNoWriteChannels(api, id)` 扫 `FORBIDDEN_API_PATHS`（12 条
  `[ns, member]`：`config.set` / `memory.writeMemory` / `memory.syncQqToBili` /
  `align.addLink|updateLink|removeLink|approveCandidate|rejectCandidate` /
  `bridge.start|stop|restart|call`），出现就抛，扩展加载失败（日志可见）。强能力
  （`bili.run`）要 `manifest.capabilities` 显式声明才发放，`CAPABILITY_GATES` 是白名单。
- **爆炸半径**：进程数 1（DSH 宿主，插件在宿主进程内）× 读者数 1（ExtensionHost）+
  桥接子进程不涉及 = 3 分（静默）；不碰用户数据、不碰密钥、不花钱。改动纯内存装配，
  回滚 = `git revert`。
- **取舍**：三条路线 —
  - A 全并进 cordis（删 ExtensionHost）：边界最硬、跟 DSH 原生一致，但丢热启停、丢设置页
    扩展 tab、丢 `dataDir`/`config`/`registerPlatform`/`bili.run` 扩展点，`bili-live`/`sts2` 要重写。
  - **B 全并进 ExtensionHost（选定）**：一套加载器、热启停保留、设置页天然可见、路由命名空间
    隔离、删目录就生效。唯一顾虑是 bili 若改挂 `/ext/bili/...` 会打破 `client-src` 两处硬编码
    URL 并要重建 730KB `client.js` —— 用 `api.registerApi(绝对路径)` 兼容口绕开，**URL 与
    client.js 零改动**。
  - C 只抽 `lib/plugin-api.js` 统一形状：风险最低，但两套发现/启停机制仍在，矛盾被藏起来。
  选 B 的理由：现在 `extensions/` 零负载，改 api 形状成本最低；而 A 会丢掉用户已经在用的
  设置页开关与热启停。
- **生效与重启**：改动在 DSH 宿主进程内的插件代码，**需要插件关开重载**
  （`plugin_manager set_plugin include:coreecho` 关→开）才加载；桥接子进程不受影响，
  不用重启桥接。

## 修法

- `plugins/coreecho/lib/extensions.js`
  1. 顶部 docblock 改为「唯一插件加载器」，新增 `firstParty` 概念；
  2. `normalizeManifest` 增 `firstParty: raw.firstParty === true`；
  3. 新增 `export const FORBIDDEN_API_PATHS`（12 条写通道黑名单）+ `assertNoWriteChannels()`；
  4. 新增 `export const CAPABILITY_GATES = Object.freeze(['bili.run'])`；
  5. 构造多接 `registerHostRoute` / `json` / `currentCharacter` 三个依赖；
  6. `createApi`：`config` 只剩 `get`；新增 `registerApi(absolutePath, handler)` /
     `json()` / `currentCharacter()`；`bili.run` 改为「声明了 capabilities 才挂」；末尾自检；
  7. `describe()` 增 `firstParty`。
- `plugins/coreecho/lib/index.js`
  1. 删 `import { createHostApi, HOST_API_VERSION }`；
  2. `new ExtensionHost({... registerHostRoute: route, json, currentCharacter })`；
  3. `route()` 改为返回**一次性 disposer**（扩展热停用时能摘掉路由，否则僵尸路由）；
  4. 整块删 `ctx.provide('coreecho.host', hostApi)`，留说明注释指向本 case；
  5. 两处过时注释更新（观看历史/偏好扫描现在归 `extensions/bili`）。
- `plugins/coreecho/extensions/bili/`（新）：`manifest.json`（`firstParty:true` + `enabled:true`）
  + `index.js`（`activate(api)`，用 `api.registerApi` 保住两条老 URL，工具 import 路径改对）。
- `plugins/coreecho/extensions/{bili-live,sts2}/index.js`：补「宿主没有 `registerRoute` 就降级
  不抛」的守卫（原来直接调用，宿主缺席会抛——被新契约测试第 3 条抓出来）。
- 删除：`plugins/coreecho/subplugins/`（整目录）、`plugins/coreecho/lib/host-api.js`、
  `scripts/test-subplugin-contract.mjs`、`scripts/test-bili-subplugin.mjs`、
  `scripts/test-host-api.mjs`；`cordis.patch.yml` 删 `coreecho-bili` 三段。
- 新增：`scripts/test-plugin-contract.mjs`（31 断言）、`scripts/test-bili-extension.mjs`（7 断言）；
  `package.json` 增 `test:plugin-contract` / `test:bili-extension`，删 `test:subplugin-contract` /
  `test:bili-subplugin` / `test:host-api`。
- `plugins/coreecho/scripts/test-host-smoke.mjs`：不再手工 import 子插件，改为等 `apply()` 内部
  异步 `activateExtensions()` 把 `extensions/bili` 两条路由注册出来（最多 10 秒）。
- `plugins/coreecho/extensions/README.md`：API 表重写（去掉 `config.set` / `api.bili.run` 无条件可用、
  `align`/`memory`/`bridge` 带写的描述），加「为什么没有写通道」与五条不变式。
- `docs/CORE-HUB-REFACTOR.md`：§2 不变式改写、§3 插件标准形状改成 manifest + `activate(api)`、
  §6.1 标注 `coreecho.host` 已删除、§6.2 迁移表更新、§7 拍板项更新。
- 回滚方式：`git revert <commit>`；若要单独退回某一块，把 `extensions/bili/` 删掉 +
  从 git 恢复 `subplugins/` 与 `cordis.patch.yml` 那一行即可（两条路由本身没改）。

## 验证

- 自动化（沙盒 / 本机仓库）：
  - `node scripts/test-plugin-contract.mjs` → **31 passed**（3 个扩展：bili, bili-live, sts2）；
  - `node scripts/test-bili-extension.mjs` → **7 passed**；
  - `node scripts/test-core-service-wiring.mjs` → OK；`node scripts/test-core-contract.mjs` → OK；
  - `node --check` 全过（`lib/index.js`、`lib/extensions.js`、`extensions/bili/index.js`、
    两个新测试）；
  - `npm run test:audit` → **155/180 passed，25 失败**，全部是既有失败（`test-token-guard` /
    `test-admin-gentle-ux` / `test-notify-channels` / `test-bili-interact` / `test-memory-card-wiring` /
    `test-vector-memory-wiring` / `test-embedding-packs-wiring` / `test-media-search` / `test-voice-gui` /
    `test-voice-system` / `test-dev-publish` / `test-voice-diagnostics` / `test-release-manifest` /
    `test-voice-gates` / `test-update-apply-result` / `test-plugin-compat` / `test-snowluma-channel-gate` /
    `test-launch-components` / `test-persona-layers` / `test-group-policy` / `test-context-snapshot` /
    `test-session-rollover` / `test-memory-card-act` / `test-limit-report` / `test-persona-classify`），
    **新增失败 0**。（`test-cua` 是环境 flaky，上一轮失败这一轮通过，不计入。）
- 失败路径（用户看到什么 / 下一步）：
  - 扩展在 `activate` 里抛 → ExtensionHost 逆序跑 disposers 并返回 `{ok:false,error}`，
    `pluginLog` 有「扩展启用失败」；设置页「扩展」页显示未激活。
  - 扩展 import 宿主 `lib/` 或内核 `src/` → `test:plugin-contract` 断言失败，报「不许 import 宿主内部模块」。
  - 扩展 api 上出现写通道 → `createApi` 装配时抛「扩展 API 不能暴露写通道：<id>.<ns>.<member>」，
    加载失败（比静默给写权限安全）。
  - 非 firstParty 扩展在 manifest 写 `enabled:true` → 契约测试第 6 条失败。
  - 宿主没给 `registerApi`（老宿主）→ `extensions/bili` 记日志「受限模式（不注册路由）」后返回，不抛。
- 手工/集成验证：`node plugins/coreecho/scripts/test-host-smoke.mjs` 输出可见
  `[coreecho] [ext:bili] [bili] 扩展已加载：watch-history、preferences/scan` 与
  `[coreecho] [ext] 已启用 B站（观看历史 / 偏好扫描）（bili）`，说明扩展由 ExtensionHost 真的激活了。
- **线上实测（2026-11-25 00:57 插件关开重载后，`~/.dsh/coreecho/plugin.log`）**：
  ```
  [2026-11-24T16:57:49.613Z] 已激活 v1.0.0；coreecho=%USERPROFILE%\coreecho；biliTools=…；privacy=v3
  [2026-11-24T16:57:49.618Z] [ext:bili] [bili] 扩展已加载：watch-history、preferences/scan
  [2026-11-24T16:57:49.618Z] [ext] 已启用 B站（观看历史 / 偏好扫描）（bili）
  [2026-11-24T16:57:49.619Z] 扩展启用结果：[{"id":"bili","ok":true,…,"firstParty":true,…,"routes":[]}]
  ```
  关键读法：`[ext:bili] 扩展已加载` 这行只有走 `api.registerApi` 那条分支才会打——
  如果宿主没注入 `registerHostRoute`，打的是「受限模式（不注册路由）」；所以这行证明
  **线上 ExtensionHost 真的把宿主 `route()` 注入进去了，bili 两条路由按绝对路径注册成功**。
  `routes: []` 是正常的：`routes` 数组只收 `api.registerRoute`（`/ext/<id>/` 前缀那种），
  `registerApi` 走宿主路由表，不在这里。
  重载前后 bridge PID 一直是 71428（未重启，无停机）；日志里 16:46 / 16:49 / 16:57 三次
  激活都没有任何 error/失败行。
- 没验证到的部分（老实写）：
  - **HTTP 往返没验到**：直接请求 `http://127.0.0.1:64257/dsh-coreecho/api/watch-history`
    被 DSH 的 `connection.requestRejection` 拦成 401（连 `/dsh-coreecho/health` 与 GUI 根路径
    都是 401）——这是宿主的会话守卫，只有带 DSH 会话的客户端（设置窗口）能过，不是本轮改动
    引入的。所以「路由响应内容与迁移前逐字一致」目前靠 `test-bili-extension.mjs` 的假 req/res
    断言 + `test-host-smoke` 装配断言，不是线上真实回包。
  - 设置页「扩展」页里 bili 的开关状态未点开确认（只看日志）。
  - `test-host-smoke.mjs` 在**改前改后都**因为同一处既有断言失败（
    `管理员 QQ 与 config.json ownerQQ 没对齐`，本机 `config.json` 与 `.dsh/coreecho/config.json`
    的 admin 值不一致），与本轮改动无关；已用 `git stash` 往返确认基线同样失败。

## 遗留 / 后续

- 需要补的测试：`test-host-smoke.mjs` 那处既有失败（admin.qq 与 ownerQQ 对齐）单独修，
  修好之后才能靠它做「装配级」回归。
- 需要改的文档：`docs/handoffs/2026-11-22-core-hub-batch1-handoff.md` 与
  `docs/cases/2026-11-22-bili-subplugin-migration.md` 是历史记录，**保持原样不追改**，
  只在本文里说明「subplugins/ 那套已于 2026-11-25 收掉」。
- `docs/FOLDER_MAP.md` 若列了 `subplugins/`，需要同步（下一轮核对）。
