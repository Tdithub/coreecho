# 交接：CORE-HUB 瘦身（第一批 bili 起步）

> 时间：2026-11-22
> 上一份交接（脑线 / gist / forever / shadow）见桌面 `2026-11-22-core-brainline-handoff.md`。
> 本份只讲**方向变了之后**的进度：一切围绕 core，先把其余功能瘦身成子插件。

## 0. 用户定的方向（原话）

> 「我们要设立一个大方向，首先我们所有改动都围绕着core，我们这个项目的主要核心在于core，
> 万物连与core，链接其他工具插件使用，所以第一步我们要'瘦身'把其余功能做成子插件，
> 第二步 根据这份文档继续完善core」

两个已拍板的选择：

1. **从 bili 开始**（耦合最低、爆炸半径最小）；
2. **子插件形态 = bundle 内独立包 + `cordis.patch.yml` 一行**（同 `qq-mode`，不发布 npm）。
   代价：已装 profile 要重装/更新 bundle 才生效。

## 1. 这一步做完了什么

提交（按时间）：

| commit | 内容 |
|---|---|
| `7972a7e` | `docs/CORE-HUB-REFACTOR.md` 瘦身方案（地基 / 现状 / 三层模型 / 不变式 / 三批顺序 / 验收与回退） |
| `e59e42a` | bili 子插件包骨架 + `scripts/test-subplugin-contract.mjs`（9 断言）+ `test:subplugin-contract` |
| `a2e0a56` | **宿主 API Service `coreecho.host`** + bili 第一批搬走两条只读路由 + 判据改绝对路径 + 冒烟挂子插件 |
| `495bbee` | 遗忘曲线 v2（七细标签 g 表 / 闪光灯耐受 / W_FLOOR 永久残底，§22 §27b，纯函数默认关） |
| `62dccda` | **安全修复**：`videoVision.apiKey` 未脱敏（随 `/api/config` 明文回包）+ host API 补只读 `readConfig` + `test:host-api` |

### 1.0 意外发现：一个配置 key 一直在明文外泄

`plugins/coreecho/lib/store.js` 的 `SECRET_PATHS` 是**手写白名单**，只列了
`dsh.authToken` / `snowluma.accessToken` / `webSearch.apiKey` / `consoleToken`。
现场配置里还有一个 `videoVision.apiKey`（`ofm-…`，36 位）——不在名单里，
于是 `redactForUi()` 原样透出，`GET /dsh-coreecho/api/config` 把它**明文**回给本机任何请求。

修法：补进 `SECRET_PATHS`（`save` 侧 `restoreMaskedSecrets` 用同一份名单还原，两边不会错位），
并在 `test-host-api` 里钉住「名单必须覆盖已知写字面 key 的路径」。
**教训**：白名单式脱敏必须配一条「新配置项有没有漏」的断言；否则新加的 key 默认是明文的。

### 1.1 为什么要第二个 Service

子插件不许 import 宿主 `lib/` 或内核 `src/`（不变式 ①），那它怎么回 HTTP？
所以宿主提供 `coreecho.host`（`plugins/coreecho/lib/host-api.js`，`HOST_API_VERSION='1.0.0'`）：

```js
{ version, registerApi(path, handler), json(res, code, body), currentCharacter(), guards(), log }
```

- `registerApi` 内部走宿主已有的 `route('api', path, handler)`，
  ⇒ 回环 / 同源 / content-type / 连接拒绝**四道守卫一处不少**（子插件不会各写一遍、也不会漏）。
- **没有任何写通道**：只读 + 注册路由。
- 与 `coreecho`（core 只读契约，`src/core-contract.js` + `lib/core-service-host.js`）**分工不同**：
  `coreecho` 管 core 语义（记忆快照 / 判定 / 取用），`coreecho.host` 管宿主设施。

子插件在 **handler 内惰性** `ctx.get('coreecho.host')`（不在 `apply` 时缓存）→ 加载顺序不影响。

### 1.2 搬走了哪两条

| 路由 | 原位置 | 现在 |
|---|---|---|
| `GET /dsh-coreecho/api/watch-history` | `lib/index.js` `handleWatchHistory` | `subplugins/bili/index.js` |
| `GET /dsh-coreecho/api/preferences/scan` | `lib/index.js` `handlePreferenceScan` | `subplugins/bili/index.js` |

响应字段**一字未改**（`items/actions/stats/file/character`；`actions` 是汇总对象不是数组）。
宿主 `lib/index.js` 4508 → 4477 行，删了 dispatch 与三个已无用 import。

### 1.3 测试判据的坑

契约测试原来用字符串匹配 `/lib/` 判「不许 import 宿主内部模块」，
但 bili 要用的纯函数工具就在 `plugins/coreecho/tools/lib/*.mjs` → **合法依赖被判违规**。
改成绝对路径判 `plugins/coreecho/lib/` 与 `src/` 前缀，`tools/lib/*` 放行。

## 2. 验证

- `npm run test:bili-subplugin`（新，6 断言）：路由注册、handler 真跑、无 host 降级不抛、
  `enabled:false` 不注册、宿主不再注册这两条、patch 已挂载。
- `npm run test:subplugin-contract` 9 passed。
- `node plugins/coreecho/scripts/test-host-smoke.mjs` → **SMOKE OK**（mock ctx 支持 `provide/get`，
  装配后同时挂 bili 子插件——搬走的功能继续在冒烟覆盖面里）。
- 周边全绿：`test-admin-config-api` / `test-client-contract` / `test-character-api` / `test-privacy` /
  `test-align` / `test-store` / `test-platform-start-host` / `test-bili-automation` / `test-msgfeed-oid`。
- `test-memory-card-api` 失败是**既有基线**（`git stash` 后在 HEAD 上同样失败：`promptQq` 缺「主人」）。

## 3. 下一个卡点（需要拍板的设计问题）

bili 剩下的路由几乎全在 `handleBili`（`lib/index.js` 326 行），分两类：

**A. 只读 GET —— 可以直接搬**，但需要 host API 补一个**只读**配置访问器
（`/bili/deps`、`/bili/pending`、`/bili/automation`、`/bili/notify-config`、`/bili/accounts`、`/bili/fish-guard`）：

```js
host.readConfig()        // 脱敏快照，只读   ← 已在 62dccda 落地
```

不加这个，子插件只能 import `lib/unified-config.js`（宿主内部模块）→ 违反不变式 ①。

**B. 写配置 / 走登录态 —— 不能直接搬**（`account/cookie`、`account/reset`、`qr/start|poll|cancel`、
`verify-user`、`pending-approve|reject`、`share-now`、`timeout-mute`）。
这些要改配置、要发命令，而「配置的唯一写者是宿主」是不变式 ②。
两条路：

1. **host API 开受控写入口**：`host.writeConfig(patch, {why})`（校验 + 审计 + 只允许白名单键）；
2. **先不搬**：这些留在宿主，子插件只做只读展示（推荐先这样，等 core 完善后再评估）。

## 4. 下一步顺序（建议）

1. host API 加 `readConfig()`（只读、脱敏），搬 A 类只读 GET 到 bili 子插件；
2. 第一批剩下：`updates`、`pet`；
3. 第二批：`voice` / `scheduler` / `token-budget` / `embedding` / `cua` / `coopanion` / `dispatch`；
4. 第三批：客户端 UI（`lib/client.js` 731KB ← `client-src/`，按 tab 拆 slot）；
5. 与「v19 完善 core」并行：瘦身改 `plugins/coreecho/**`，完善 core 改 `src/**`，两条线文件不重叠。

## 5. 红线（仍然有效）

- `core.enabled` 保持 **false**；
- 版本 **0.1.0** 不 bump；
- 不动 `src/bridge.js` 主链；
- 不发布。

## 6. 现场状态提醒

`characters/char-mw5te5m9/memory/brainline.jsonl` 仍是 80 行全 `dir=seed`、`p` 全 null
⇒ **运行中的宿主仍是旧代码**，gist 定时器、forever 诊断、本次的子插件都要**重启宿主**才生效。
重启后 `cordis.patch.yml` 的改动才会被加载（已装 profile 还需重装/更新 bundle）。