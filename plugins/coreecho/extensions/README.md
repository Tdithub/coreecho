> **2026-12-02 核心提取 P7c**：第一方的 `qq` / `bili` / `bili-live` / `sts2` 扩展已搬到 `plugins/coreecho-plus/extensions/`（统合插件，本地用）。宿主扫描 `plugins/coreecho/extensions/` 与 `plugins/coreecho-plus/extensions/` 两处，同 id 先到先得；本目录保留给第三方/本地扩展。

# 扩展接口（唯一的插件加载器）

这里放「以后要加的功能」，不需要改合体插件主流程。

**2026-11-25 起，`extensions/` 是唯一的插件加载器。** 原来的 `subplugins/`（cordis 静态
`insert` + `apply(ctx)`）已整套收掉，B站功能迁到 `extensions/bili/`。原因：两套加载器 =
两套 API 形状，写插件的人得先选边，边界强度也不一致（见
`docs/cases/2026-11-25-single-plugin-loader.md`）。

## 目录约定

```
extensions/<id>/
  manifest.json
  index.js
```

`manifest.json`：

```json
{
  "id": "my-feature",
  "name": "我的功能",
  "version": "0.1.0",
  "description": "一句话说明",
  "entry": "index.js",
  "enabled": false,
  "firstParty": false,
  "capabilities": ["actions"],
  "platforms": ["qq", "bili"]
}
```

**默认必须 `enabled: false`**：扩展是本地代码，开启等于把执行权交给它。
设置窗口「扩展」页里显式打开后才会 `import()`。

**只有 `firstParty: true`（随 CoreEcho 分发的第一方功能，如 `bili/`）才允许
`enabled: true` 默认启用** —— `scripts/test-plugin-contract.mjs` 会强制这一条。

## 宿主 API（只读 + 路由注册，没有写通道）

`activate(api)` 拿到：

| 面 | 说明 |
| --- | --- |
| `api.config.get()` | 扩展自己的持久化配置（**只读**：写配置是宿主的权力，没有 `set`） |
| `api.dataDir` | `~/.dsh/coreecho/extensions/<id>/` |
| `api.paths` | 插件/coreecho/DSH/B站工具链的绝对路径 |
| `api.platforms` | 平台注册表；`api.registerPlatform(adapter)` 接入贴吧等新平台 |
| `api.bridge` | QQ 桥接**只读**门面：`status` |
| `api.core` | core 只读契约（冻结，判定/记忆快照），与 `ctx.get('coreecho')` 同一个对象 |
| `api.qq.readConfig()` | 只读 QQ 配置（写请走设置窗口的受控 API） |
| `api.registerRoute(method, path, handler)` | 挂到 `/dsh-coreecho/ext/<id>/<path>`（只接受本机回环） |
| `api.registerApi(absolutePath, handler)` | 注册**绝对路径**路由，与宿主同一套守卫。给从 `subplugins/` 迁过来的功能保住老 URL 用（`client.js` 里硬编码的地址不用改） |
| `api.json(res, code, body)` | 统一 JSON 回包 |
| `api.currentCharacter()` | 当前角色 `{id, name, epoch}` 或 `null` |
| `api.on(event, fn)` / `api.emit(event, payload)` | 事件总线 |
| `api.crypto.randomUUID()` | 生成 id |
| `api.bili.run(args)` | **需要 `manifest.capabilities` 里声明 `"bili.run"`**，否则 api 上根本没有这个字段 |

### 为什么没有写通道

`memory.syncQqToBili`（该同步通道 2026-12-01 已整体删除，函数本体已不存在；这里留名作为黑名单泛写名的示例）/ `bridge.start` / `config.set` 这类写入口
**不出现在 api 里**——不是「约定不要用」，是不存在（`ExtensionHost.createApi` 装配完会
自检，出现就抛）。写记忆/写配置/启停桥接只有一个入口：宿主自己的受控 API。

## 激活契约（不变式）

1. 只经 `api` 拿能力，**不许** import 宿主 `lib/` 或内核 `src/`；
2. 不写记忆文件（`memory-card.json` / `brainline.jsonl` / `forever.jsonl` / `core-shadow.jsonl`）；
3. 宿主能力缺席时**降级不抛**（激活失败会让整个扩展停用）；
4. 注册的绝对路径路由不许和宿主已注册的路由族撞车；
5. api 里不许有写通道（见上）。

`node scripts/test-plugin-contract.mjs`（`npm run test:plugin-contract`）对 `extensions/`
下每个包逐条强制。

## 平台适配器（贴吧）

`api.registerPlatform({ id, name, version, capabilities, status, readMemory, writeMemory, promptBlock })`。

主流程（记忆同步 / 设置窗口）只认这个接口，不关心平台是 QQ、B站还是贴吧。
`tieba` 已经在 `platforms/` 里以 `planned` 占位；接好适配器后把状态改成 `active` 即可。

## 现有扩展

- `bili/`：观看历史 + 偏好关键词扫描（第一方，默认启用；路由沿用
  `/dsh-coreecho/api/watch-history` 与 `/dsh-coreecho/api/preferences/scan`）
- `sts2/`：杀戮尖塔启动器（空壳，演示路由）
- `bili-live/`：B站自主直播（空壳，演示状态路由）

`sts2/` 与 `bili-live/` 默认关闭。
