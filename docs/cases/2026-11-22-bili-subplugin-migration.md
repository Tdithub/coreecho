# 2026-11-22 · bili 子插件第一批搬迁（watch-history / preferences-scan）

## 现象

「一切围绕 core」的第一步要把宿主 `plugins/coreecho/lib/index.js`（4364 行 / 232KB）瘦身成子插件，
第一个搬 bili。但骨架搭好、`cordis.patch.yml` 挂上之后有个**结构性障碍**：
子插件不许 import 宿主 `lib/` 或内核 `src/`（不变式 ①），那它**怎么回 HTTP**？怎么知道当前角色是谁？

另外 `scripts/test-subplugin-contract.mjs` 的 import 判据是字符串匹配 `/lib/`，
而 bili 要用的纯函数工具就在 `plugins/coreecho/tools/lib/*.mjs`——这条判据会把**合法**依赖也判违规。

## 根因

1. 只有 `coreecho`（core 只读契约）一个 Service，它装的是 **core 语义**（记忆快照 / 判定 / 取用），
   不含「宿主设施」。子插件要的路由注册、统一守卫、当前角色，本就不属于 core 语义，
   硬塞进 `coreecho` 会污染契约。
2. 契约测试用子串匹配路径，没有区分「宿主内部实现」与「纯函数工具」。

## 修法

### 1. 新增第二个受控 Service：`coreecho.host`（`lib/host-api.js`，`HOST_API_VERSION='1.0.0'`）

```js
createHostApi({ json, isLoopbackReq, sameOrigin, route, currentCharacter, log })
// → 冻结对象 { version, registerApi(path, handler), json, currentCharacter(), guards(), log }
```

- `registerApi` 内部走宿主既有的 `route('api', path, handler)`，所以**回环 / 同源 / content-type /
  连接拒绝四道守卫一处不少**——子插件不会各自实现一遍安全策略，也不会漏。
- 没有任何写通道：只有「注册路由 + 只读」。
- `lib/index.js` 在 `route()` 定义之后 `ctx.provide('coreecho.host', hostApi)`。
- 子插件在 **handler 内惰性** `ctx.get('coreecho.host')`，不在 `apply` 时缓存 → 加载顺序无关。

两个 Service 的分工：

| Service | 来源 | 给什么 | 写通道 |
|---|---|---|---|
| `coreecho` | `lib/core-service-host.js` → `src/core-contract.js` | 记忆快照、判定、取用 | 无 |
| `coreecho.host` | `lib/host-api.js` | 路由注册（带守卫）、回包、当前角色 | 无 |

### 2. 契约测试判据改成绝对路径

```js
const HOST_LIB = path.join(PLUGIN, 'lib') + path.sep;
const CORE_SRC = path.join(ROOT, 'src') + path.sep;
const abs = path.resolve(dir, spec);
assert.ok(!abs.startsWith(HOST_LIB), ...);
assert.ok(!abs.startsWith(CORE_SRC), ...);
```

`tools/lib/*.mjs` 是纯函数工具（读文件、算统计），不属于宿主内部实现，**允许**。

### 3. 搬走两条路由

| 路由 | 原位置 | 现在 |
|---|---|---|
| `GET /dsh-coreecho/api/watch-history` | `lib/index.js` `handleWatchHistory` | `subplugins/bili/index.js` |
| `GET /dsh-coreecho/api/preferences/scan` | `lib/index.js` `handlePreferenceScan` | `subplugins/bili/index.js` |

宿主侧删掉两条 dispatch 分支 + 三个已无用 import（`readWatchHistory` / `enrichWatchHistory` / `scanPreferences`），
`lib/index.js` 4508 → 4477 行。`cordis.patch.yml` 追加：

```yaml
    - id: coreecho-bili
      name: ./subplugins/bili/index.js
      config: { enabled: true }
```

## 验证

- `npm run test:bili-subplugin`（新，**6 断言**）：两条路由注册了；`watch-history` 用假 req/res 真跑通
  （`ok/items/actions/character` 结构一致）；没有 host API 时降级不抛且不注册；`enabled:false` 不注册；
  宿主**已不再**注册这两条（防抢路由/双注册）；patch 已挂载。
- `npm run test:subplugin-contract` **9 passed**（改判据后仍绿）。
- `node plugins/coreecho/scripts/test-host-smoke.mjs` → **SMOKE OK**：
  mock ctx 补了 `provide/get`，装配宿主后**同时挂 bili 子插件**，搬走的两条路由继续在冒烟覆盖面里
  （否则「搬出去 = 从此没人守」）。
- 周边：`test-admin-config-api` / `test-client-contract` / `test-character-api` / `test-privacy` /
  `test-align` / `test-store` / `test-platform-start-host` / `test-bili-automation` / `test-msgfeed-oid` 全绿。
- `test-memory-card-api` 失败是**既有基线**：`git stash` 后在 HEAD 上同样失败（`promptQq` 缺「主人」），与本次无关。

## 影响面 / 回退

- 影响面：两条只读 GET 路由的**归属**变了，响应字段一字未改；前端 `client-src` 调的是同一路径，无需改。
- 回退：删 `cordis.patch.yml` 的 `coreecho-bili` 两行 + 把两条 dispatch 分支加回 `index.js`。
- 未做：bili 其余能力（扫码登录、工作台、自动化、鱼群保护）仍在宿主，下一轮搬。

## 遗留

1. `actions` 字段是**汇总对象**（`{total, comments, watchedOnly, ...}`）不是数组——写测试时踩了一次，
   照着原实现抄才没走样。
2. 子插件 `apply` 在拿不到 host 时**静默降级**：线上如果 `cordis.patch.yml` 顺序把 bili 排在 coreecho 前面，
   会「加载了但没路由」。当前 patch 顺序正确；若将来动态加载，需要在 `inject` 之外再做一次延迟注册。
