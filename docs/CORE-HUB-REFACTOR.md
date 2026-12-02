# CORE 中心化重构 · 瘦身方案（Core Hub Refactor）

> 定于 2026-11-22（用户 m00487）：**一切围绕 core**——core 是唯一的核，其他功能全部拆成挂在 core 上的子插件。
> 本文是拆分的事实清单与执行方案，不含行为改动。第一步瘦身，第二步按
> `docs/CORE-CENTRIC-ARCHITECTURE.md` 与桌面 v19 文稿继续完善 core。

---

## 0. 为什么现在能拆（地基已经在）

不是从零开始，三块地基已经落地：

| 地基 | 位置 | 现状 |
|---|---|---|
| 只读契约 | `src/core-contract.js`（230 行） | `CORE_CONTRACT_VERSION = '1.0.0'`、`normalizeEnvelope` / `decide` / `queryCore` / `assertReadOnlyService` |
| 宿主适配 | `plugins/coreecho/lib/core-service-host.js`（108 行） | 把「怎么读一份只读快照」接到契约工厂上，纯函数零 IO |
| 插件间暴露 | `plugins/coreecho/lib/index.js:205-218` | `ctx.provide('coreecho', coreService)`；老宿主无 `ctx.provide` 时降级只记日志 |
| 多包同 bundle 先例 | `plugins/coreecho/cordis.patch.yml` + `qq-mode/` | 一个 bundle 插两行：主插件 + 独立包（`qq-mode/package.json` 自己的 `main`/`exports`，`inject: ['settings']`） |

## 1. 现状事实（2026-11-22 实测）

- 单体入口：`plugins/coreecho/lib/index.js` **4364 行 / 232 KB**；客户端 `lib/client.js` **731 KB**（源 `client-src/`：`index.js` 409 KB + `components.js` 71 KB + `fields.js` 47 KB + `tabs/` 5 个）。
- `lib/` 下 **43 个模块**；最大的几个：`updates.js` 100 KB、`scheduler.js` 79 KB、`pet-chat.js` 38 KB、`pet.js` 35 KB、`token-budget.js` 31 KB、`embedding-packs.js` 31 KB、`store.js` 31 KB、`memory-card.js` 27 KB。
- API 面 **43 个路由族**（`API_PREFIX` 之后的第一段）：`align / bili/ / bridge / browse / characters / compat/scan / config / diagnostics / dsh/* / embedding-packs / extensions / fish-guard/qq / gate-events / group-policy / limit-mute / logs / memory / memory-card(+/full) / mode / overview / owner-audit / persona(+/classify) / pet / platforms / preferences/scan / privacy/explain / purpose / resources/open / snowluma/* / token-budget / updates / vector-memory / voice(+/packs, /tts-check) / watch-history`。
- 后台定时器 **12 处**（`index.js`）：bridge 自启/修复（120s）、脑线 gist（20s 后 + 2min）、脑线 seed（12s 一次）、角色自动存档（10s 后 + 6h）、平台同步、pet host 文件（120s）、记忆卡整理（10min）等。
- 子目录：`tools/`（`bili.mjs` + `lib/` + `commands/` + `diagnostics/` + `verify/` + `templates/`）、`platforms/tieba/`（预留）、`extensions/`（`bili-live`、`sts2`）、`runtime/`（`embedding-service.mjs`）、`presets/`（3 个 agent preset patch）、`persona/`、`locale/`。

## 2. 三层模型

```
┌─ core（核，永远是唯一的）───────────────────────────────┐
│  src/core-contract.js     只读契约 v1.0.0（信封/判定/取用）│
│  src/core-terminal.js     决策终端（五因子 + 情绪预测）    │
│  src/perceive.js          感知（显著性四因子）             │
│  src/brainline.js         感时记忆（3 天/2000 条窗口）     │
│  src/forever.js           永久层（她可主动忘）             │
│  src/memory-card.js       长期记忆（唯一写者）             │
│  src/forgetting-curve.js  遗忘曲线 / W 权重                │
└────────────────────────────────────────────────────────┘
              ▲ 只读：ctx.get('coreecho')
┌─ 宿主层 coreecho（保留）───────────────────────────────┐
│  配置读写（store）、路由聚合、唯一写者（记忆卡维护）      │
│  角色系统、隐私闸门、脑线/forever 适配、token 记账        │
└────────────────────────────────────────────────────────┘
              ▲ 各自 ctx.get('coreecho')
┌─ 子插件（可独立禁用）──────────────────────────────────┐
│  bili / updates / pet / voice / scheduler / token-budget  │
│  embedding-packs / cua / coopanion / dispatch            │
└────────────────────────────────────────────────────────┘
```

**三条不变式（拆分后必须一直成立）**

1. **插件只经 `api` 拿能力**，不 `import` core 内部模块，不读 core 的私有状态文件。
2. **写只有一个入口**：记忆卡宿主是唯一写者；插件只拿只读门面，想写就走宿主的显式 API（如 `POST /api/memory-card` 的 action）。api 上**不存在**写通道（`config.set` / `bili.run` 白名单之外的一切写入口）。
3. **可独立禁用**：设置页「扩展」页关掉（或删目录）即整块消失，core 与宿主照常工作；反之 core 不 import 任何插件。

## 3. 插件的标准形状（2026-11-25 起：只有一个加载器）

**旧的两套加载器已收掉**：`subplugins/`（cordis 静态 `insert` + `apply(ctx)`）与
`extensions/`（运行时 readdir + `activate(api)`）并存时，写插件的人得先选边，两套边界
强度还不一致。现在唯一加载器 = `ExtensionHost`，插件一律放 `extensions/<id>/`。

```jsonc
// plugins/coreecho/extensions/bili/manifest.json
{
  "id": "bili",                 // 必须与目录名一致
  "name": "B站（观看历史 / 偏好扫描）",
  "version": "0.2.0",
  "entry": "index.js",
  "enabled": true,              // 只有 firstParty 才能默认 true
  "firstParty": true,           // 随 CoreEcho 分发的第一方功能
  "capabilities": ["actions"],  // 强能力白名单（如 "bili.run"）
  "platforms": ["bili"]
}
```

```js
// plugins/coreecho/extensions/bili/index.js
export async function activate(api) {
  if (typeof api?.registerApi !== 'function') return; // 宿主能力缺席 → 降级不抛
  api.registerApi('/dsh-coreecho/api/watch-history', handler); // 绝对路径，老 URL 不变
  api.registerRoute('GET', '/status', handler);                // 或挂到 /dsh-coreecho/ext/<id>/
}
```

**禁止事项**（写进 review checklist）：插件不得 `import '../../lib/index.js'` 或 `src/`；不得直写
`memory-card.json` / `brainline.jsonl` / `forever.jsonl` / `core-shadow.jsonl`；不得注册与宿主同名的
路由前缀；不得在 `activate` 里做长耗时 IO（挪到定时器）；`activate` 拿不到宿主能力时不许抛。

## 4. 拆分批次（每批都能独立回退）

| 批次 | 子插件 | 涉及文件 | 回退方式 | 验收 |
|---|---|---|---|---|
| **1** | `bili` | `bili-qr-login.mjs`、`bili-workspace.js`、`tools/bili.mjs` + `tools/lib/*`、`src/bili-memory.js`、`tools/lib/fish-guard.mjs` | 设置页关掉扩展（或删 `extensions/bili/`）+ 还原 `index.js` 的 import | 43 个路由里 `bili/*`、`watch-history`、`preferences/scan`、`fish-guard/qq` 行为不变；`test-bili-automation` / `test-msgfeed-oid` 绿 |
| **1** | `updates` | `updates.js`(100KB)、`runtime/`、更新 helper | 同上 | `test-updates*`（6 个）+ `test-update-apply-result` 绿 |
| **1** | `pet` | `pet.js`、`pet-chat.js`、`pet-purpose.js`、`pet-api.js` | 同上 | `test-pet-*`（8 个）绿 |
| **2** | `voice` | `voice-health.js`、`src/voice-*.js`、`src/voice-packs.js` | 同上 | `test-voice-*`（5 个）绿 |
| **2** | `scheduler` | `scheduler.js`(79KB) | 同上 | `test-scheduler` 类 + 定时器不重复 |
| **2** | `token-budget` | `token-budget.js`、`token-usage-pure.js`、`src/token-ledger.js` | 同上 | `test-token-budget-service` 绿 |
| **2** | `embedding` | `embedding-packs.js`、`vector-memory.js`、`runtime/embedding-service.mjs` | 同上 | `test-embedding-packs-wiring` 绿 |
| **2** | `cua` / `coopanion` / `dispatch` | 各自单文件 | 同上 | 工具注册仍在、`test-host-smoke` 绿 |
| **3** | 客户端 UI | `lib/client.js`(731KB) ← `client-src/` | 保留 `client-src` 源，按 tab 拆 slot | 设置页各 tab 打开正常、`ui:audit` 绿 |

**顺序理由**：先拆「有自己的外部进程 / 自己的目录 / 只对外发 HTTP」的（bili、updates、pet），它们与 core 的耦合是**读配置 + 发通知**，不是共享内存状态；`scheduler` / `token-budget` 与宿主状态耦合最紧，放第二批；客户端 UI 最后动，因为它只是消费路由，路由稳定了再拆最省事。

## 5. 与「第二步：按 v19 完善 core」的关系

瘦身不阻塞 core 的完善，两条线并行但**改的是不同文件**：

- 瘦身改 `plugins/coreecho/**`（装配、路由、UI）；
- 完善 core 改 `src/**`（perceive / brainline / forever / core-terminal / forgetting-curve）。

v19 文稿到 `src/` 的映射与缺口见 `docs/CORE-CENTRIC-ARCHITECTURE.md`、`docs/BRAINLINE-SKELETON.md`；当前明确还缺的：§27 三机制（效价翻转合并 / 闪光灯 / 睡眠巩固）接线、forever 注入语义、双效价 appraise 落地。

## 6. 已落地的第一步（2026-11-22）

- `plugins/coreecho/subplugins/bili/`：**子插件包骨架**（自己的 `package.json` + `index.js`，
  `name='coreecho/bili'`、`inject=['coreecho']`、`apply` 拿不到契约时降级不抛）。
- `scripts/test-subplugin-contract.mjs`（`npm run test:subplugin-contract`，**9 断言**）：
  对 `subplugins/` 下每个包强制三条不变式——不许 import 宿主/内核内部模块、不许碰
  `memory-card.json`/`brainline.jsonl`/`forever.jsonl`、`apply` 不许抛、路由前缀不许与宿主 43 个路由族撞车。
  负向验证：临时造一个违规子插件（import `../../lib/memory-card.js` + `apply` 抛错）→ 3 条断言报 FAIL，删除后恢复 9 passed。
  注意：import 判据用**绝对路径**判（`plugins/coreecho/lib/` 与 `src/` 前缀），不是字符串 `/lib/`
  ——否则 `tools/lib/*.mjs`（合法的纯函数工具）也会被误杀。

### 6.1 宿主 API Service（`coreecho.host`）—— 2026-11-25 已删除

~~`coreecho.host`（`lib/host-api.js`，`HOST_API_VERSION='1.0.0'`）是给 `subplugins/` 那套 cordis
加载器准备的第二个契约：`registerApi(path,handler)` / `json` / `currentCharacter()` / `guards()` / `log`。~~

`subplugins/` 收掉、B站搬进 `extensions/bili/` 之后它零消费者，留着就是「两个契约」的病根，
所以 `lib/host-api.js` 与 `ctx.provide('coreecho.host', …)` 一起删掉。宿主设施改为**依赖注入**给
`ExtensionHost.createApi`：`registerHostRoute`（= 宿主 `route()`，扩展据此 `api.registerApi(绝对路径)`）、
`json`、`currentCharacter`。契约测试 `scripts/test-plugin-contract.mjs` 里有一条专门防回潮
（`lib/host-api.js` 不许再出现、`cordis.patch.yml` 不许再挂 `subplugins/`）。

### 6.2 第一批：bili 已搬走两条路由（2026-11-25 从 `subplugins/bili` 迁到 `extensions/bili`）

| 路由 | 原位置 | 现在 | 行为 |
|---|---|---|---|
| `GET /dsh-coreecho/api/watch-history` | `lib/index.js:3633 handleWatchHistory` | `extensions/bili/index.js` | 字段与原来完全一致（`items/actions/stats/file/character`），`actions` 是汇总对象不是数组 |
| `GET /dsh-coreecho/api/preferences/scan` | `lib/index.js:3657 handlePreferenceScan` | `extensions/bili/index.js` | 20s 超时、`sources/target/limit` 解析照旧 |

- 宿主侧：删除两条 dispatch 分支与三个已无用 import（`readWatchHistory`/`enrichWatchHistory`/`scanPreferences`）；
  `lib/index.js` 从 4508 行降到 4477 行。
- **地址不变**：`extensions/bili` 用 `api.registerApi('/dsh-coreecho/api/watch-history', …)` 注册绝对路径
  （走宿主 `route('api', …)` 同一套守卫），`client-src` 里两处硬编码 URL 与 730KB `lib/client.js` 都不用动。
- 测试：`scripts/test-bili-extension.mjs`（`npm run test:bili-extension`，7 断言）路由注册、handler 真跑、
  无宿主降级不抛、宿主不再注册这两条、patch 不再挂 subplugins；`scripts/test-plugin-contract.mjs`
  （`npm run test:plugin-contract`，31 断言）对 `extensions/` 每个包强制五条不变式 + firstParty 门控。
- `plugins/coreecho/scripts/test-host-smoke.mjs` 升级：不再手工 import 子插件，改为等 `apply()` 内部
  `void activateExtensions()` 异步激活 `extensions/bili`（最多等 10 秒），搬走的两条路由继续在冒烟覆盖面里。

## 7. 待拍板

1. ~~先拆哪一块~~ → 已定：`bili`（m00637）；
2. ~~子插件形态~~ → 已定：`extensions/<id>/`（manifest + `activate(api)`），唯一加载器（2026-11-25）；
3. 客户端 UI 是否跟着第一批一起拆（建议不跟，放第三批）。
