# 概览「更新」功能整体移除：更新卡 + updates.js + `/updates` + apply-update + 7 个测试

> 用户请求（m00967）：「概览的更新可以砍掉，目前只在本地维护」；追问「砍到哪层」后用户拍板（m01002）**整套砍掉**。
> 前置：P1/P2 已合并回 main（`ddbc085`），本工作从该提交拉分支。

## 现象（为什么砍）

概览页有一整块「更新」子系统：检查 CoreEcho 本体 / 语音包 / 自定义组件的远端版本、git 快进或 zip 覆盖、通道单选（stable/dev）、下载进度、重启提示。整套东西的存在前提是「从 GitHub Release 取新版」。

而实际情况是 **只在本地维护**：没有对外发布、没人从 Release 升级。于是这套代码的每条路径都不会被走到，却持续付出成本：

- `plugins/coreecho/lib/updates.js` **2020 行**，占 `lib/` 下最大的单个模块（100KB）；
- 客户端 `UpdatesModal` ~200 行 + 概览更新卡 ~250 行 + 自动弹窗/提示/通道逻辑；
- 7 个专项测试 1676 行，其中一部分是「读 `updates.js` 源码 grep 断言」的字符串耦合测试；
- 启动后 20s 自动检查 + 每 6h 轮询，对本机维护者只是**无意义的出网请求**。

用户判断：这些不是「暂时没用」，是**永久不会用**——所以不藏着，直接删干净。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 | Windows / PowerShell 7 / Node v24.12.0 |
| 仓库 | `C:\Users\Muxi\coreecho-ui-client-refactor`（工作树） |
| 分支 | `refactor/remove-update-subsystem`（base `ddbc085`） |
| 备份 | `_backups/remove-update-subsystem-20261127-103045`（9 个待删文件原样拷贝） |
| 依据 | 本 case 之前的引用面勘察（不改地址/类名等硬约束同 P1 方案 §7） |

## 根因（为什么体量这么大却删得掉）

不是 bug，是**架构冗余**。更新子系统虽然分散在 UI / 宿主 / 脚本 / 测试四处，但它的对外接触面很窄：

- 后端只暴露两条入口：`POST /api/updates` 路由 + overview payload 里的 `updates` 字段；
- 前端只有一个 `UpdatesModal` 组件 + 概览页一段渲染；
- 跨进程只有一个 `scripts/apply-update.mjs`（由 updates.js spawn，等宿主退出后覆盖文件）。

所以「整套砍掉」的可行前提是：**先确认没有其它模块依赖这些入口**。勘察结果（grep `updates` 于 `lib/`、`src/`、`scripts/`、`public/`）：

- `src/`（桥接）零引用；
- `public/console.html` 零引用；
- 宿主里唯一残留是两张**登记表**：`lib/store.js` 的 `DEFAULT_CONFIG.updates` 默认块、`lib/api-dispatch.js` 的 `EXACT_HANDLERS.updates`；
- `plugins/coreecho/package.json` 的 `test` 链里挂着 5 个 `test-updates*.mjs`。

这三处是「默认配置 / 路由表 / 测试清单」的登记点，**不是 import**，第一轮 grep（关键词 `updates.js`、`import`）抓不到——见下方踩坑记录。

## 完整逻辑

### 链路（改前）

```
概览页 OverviewTab
  ├ 读 overview.updates（宿主每 6h 检查后写的快照）
  ├ 「检查更新」→ POST /api/updates {action:"check"}
  ├ 有更新 → 自动弹 UpdatesModal
  └ UpdatesModal「立即更新」→ POST /api/updates {action:"apply"}
        └ 宿主 handleUpdates → updates.js
              ├ git 通道：fetched refs → merge --ff-only
              ├ release 通道：下载 zip → sha256 校验 → 解压 staging
              └ 写 updates-pending.json + spawn scripts/apply-update.mjs（等宿主退出后覆盖）
```

### 机制（为什么改前会有「下载完成 ≠ 已更新」这类提示）

apply 不能在宿主进程里直接覆盖自己的安装目录（会硬崩，见 PITFALLS「在宿主进程里覆盖自己的安装目录」），所以设计成「下载到 staging → 宿主退出 → 独立进程覆盖」。这也是为什么 UI 上要有一条常驻的「完全退出 DSH 才生效」提示。

砍掉之后整条「下载→staging→独立进程覆盖」链路不存在了，相应的提示、进度条、重启 hint 也一并没有意义。

### 爆炸半径

| 区域 | 改动 | 风险 |
| --- | --- | --- |
| 概览页 UI | 删更新卡 + 自动弹窗；保留「插件体检」按钮（另起一行 actions） | 中——少一个入口，需确认没有别人指向它 |
| 客户端组件 | 删 `UpdatesModal`（203 行）+ 15 个文件的 import 清理 | 低——import 是纯声明，其它组件不用它 |
| 宿主 | 删 `lib/updates.js` 全部接线（import/服务创建/路由/自动检查/dispose） | 中——启动与关停路径都碰，但删的是独立块 |
| 配置 | 删 `DEFAULT_CONFIG.updates`；旧 config.json 里的 `updates` 键变孤儿（无害） | 低——无代码再读它 |
| 脚本/测试 | 删 `apply-update.mjs` + 7 个测试；`test-audit` 清单同步；`test-dev-publish` 重写；`test-session-rollover` 删一节；`test-client-contract` 删 4 段更新断言 | 中——测试里混着「字符串耦合」断言 |
| 发布清单 | `release/install-manifest.json` 仍含已删文件 → `test-release-manifest` 红 | 已知遗留，发布前重建 |

### 取舍

- **不保留「更新」只读展示**（比如只显示当前版本号）：用户要的是砍掉「追远端」这件事，版本号在页头已有，不需要专门的卡。
- **保留「插件体检」**：它原本和「检查更新」并排放在更新卡里，但功能是冲突检测（compat），与更新无关；删卡时把它挪成概览页单独一行 actions，避免连坐。
- **不清理旧 `config.json` 里的 `updates` 键**：没有迁移脚本，强删易误伤用户配置；让它在保存时自然消失即可。

## 修法（改动清单）

### 删除（9 个文件，`git rm`）

| 文件 | 行数 |
| --- | --- |
| `plugins/coreecho/lib/updates.js` | 2020 |
| `scripts/apply-update.mjs` | 222 |
| `scripts/test-update-apply-result.mjs` | 811 |
| `scripts/test-update-version-fallback.mjs` | 293 |
| `plugins/coreecho/scripts/test-update-helper-env.mjs` | 68 |
| `plugins/coreecho/scripts/test-updates-pending.mjs` | 56 |
| `plugins/coreecho/scripts/test-updates-version.mjs` | 97 |
| `plugins/coreecho/scripts/test-updates-voice.mjs` | 72 |
| `plugins/coreecho/scripts/test-updates.mjs` | 279 |

### 修改

| 文件 | 改动 |
| --- | --- |
| `client-src/components.js` | 删 `UpdatesModal`（原 :766-965，203 行）；保留 `CompatModal` |
| `client-src/tabs/OverviewTab.js` | 763 → 499 行。删更新 state/handlers、整张更新卡；原卡内「插件体检」按钮改为卡外单独一行 actions；删 restartHint 弹窗 + `UpdatesModal` 渲染 |
| `client-src/tabs/*.js`（11 个）+ `client-src/cards/*.js`（3 个） | import 行去掉 `UpdatesModal` |
| `lib/index.js` | 4175 → 4053 行（−122）。删 `updates.js` import、`resumePendingApply` 调用、`createUpdatesService` 块、overview payload 的 `updates` 字段、`handleUpdates` 函数、`/updates` 路由、`startAutoCheck`、`dispose` |
| `lib/apply` 相关 | 无（`apply-update.mjs` 是独立脚本） |
| `lib/api-dispatch.js` | `EXACT_HANDLERS` 删 `updates: 'updates'`（handler 已删，留着会调到 undefined） |
| `lib/store.js` | `DEFAULT_CONFIG` 删 `updates` 默认块 |
| `lib/client.js` | 重建（esbuild，663.5kb → 629.0kb） |
| `scripts/test-dev-publish.mjs` | 重写：只留 version.mjs 的 `-dev.N` 规则 + publish-dev.mjs 的发布契约，删全部更新器/通道断言 |
| `scripts/test-session-rollover.mjs` | 删「更新 busy 锁」整节 |
| `scripts/test-audit.mjs` | 测试清单删 `test-update-apply-result.mjs`、`test-update-version-fallback.mjs` |
| `plugins/coreecho/scripts/test-client-contract.mjs` | 删 4 段更新断言（restartHint、下载进度、自动弹窗、通道单选） |
| `plugins/coreecho/package.json` | `test` 链删 5 个 `test-updates*.mjs` |
| `docs/guides/UI-AND-CONSOLE.md` | 概览页表格删「更新」行；补一句「已于 2026-11-27 整体移除」 |
| `docs/guides/DATA-AND-CONFIG.md` | 配置表删 `updates` 行 |
| `docs/guides/DEV-TESTING.md` | 顶部加「更新子系统已移除，本文档流程失效」警示 |

## 验证

| 门禁 | 结果 |
| --- | --- |
| `node --check`（lib/index.js / test-dev-publish / test-session-rollover / test-audit / api-dispatch / store） | 全部 OK |
| `npm run build:client` | 629.0kb，无 import-is-undefined 警告 |
| `npm run test:client-render` | `client render smoke OK（14 个组件，12 个页面模块）` |
| `test-client-contract.mjs` | `client contract tests OK` |
| `test-ui-contrast.mjs` | `✅ 界面可见性检查通过` |
| `npm run test:audit` | 161/184（脚本总数 186 → 184，删了两个被移除的测试） |
| audit 失败集 | 23 个，全部是既有基线（字符串耦合 + 环境）；**新增失败 0**；`test-dev-publish` 由红转绿；`test-release-manifest` 仍红（P1 遗留：清单未重建，与本轮无关） |
| 残留 grep | `plugins/coreecho/lib`、`src`、`scripts` 中 `updates` / `apply-update` / `/updates` / `UpdatesModal` 零代码引用（仅 `test-dev-publish.mjs` 一行说明性注释） |

**没有验证到的部分**：真浏览器 CDP 的 `ui:tabs` / `ui:audit` 没跑（需要图形桌面），删除 UI 后概览页的实际渲染效果未经截图确认——已由 `test-client-render` 的函数级渲染兜底，但像素级布局未验。

## 遗留

1. **`release/install-manifest.json` 未重建** → `test-release-manifest` 红。发布前在干净工作树跑 `node scripts/release-manifest.mjs` 并单独提交（历史 `655dcac` 同做法）。这条是 P1 就欠下的账，本轮又多了 9 个「清单里有、文件已删」的条目。
2. **`docs/CORE-HUB-REFACTOR.md`** 仍把 `updates.js` 列为「批次 1：拆成 updates 扩展」。该批次已因整体删除而作废，未改文档（它是方案快照，改动会模糊历史）。
3. 旧的 `config.json` 里残留 `updates` 键，无代码读取，保存配置时不会主动删除。

## 发布交接块

- 分支：`refactor/remove-update-subsystem`，base `main @ ddbc085`
- 改动：9 删 / 若干改（见上表），`lib/client.js` 已重建
- 门禁：build:client / test:client-render / test-client-contract / test-ui-contrast 全绿；audit 新增失败 0
- **发布前必须**：重建 `release/install-manifest.json`（否则 `test-release-manifest` 红）
- 不碰版本号（发布环节统一改）
- 回滚：`_backups/remove-update-subsystem-20261127-103045` 覆盖回 9 个文件 + `git revert`