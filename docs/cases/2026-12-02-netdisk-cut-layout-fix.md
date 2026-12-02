# 网盘下载板块整体删除 + 渠道详设页布局修正

> 基准是用户 2026-12-02 的原话（m07971）：
> 「1、把网盘下载板块给砍了吧 2、详情页打开后只有一小块地方显示内容，一大块地方被跳转占着没用，很反逻辑 3、修好这版上传到仓库吧」
> 第 3 点（推送仓库）单独记在 `docs/RELEASE-QUEUE.md` 的交接块里，本 case 只覆盖第 1、2 点。

## 现象

- **第 1 点（网盘）**：设置面里散布着四条「网盘下载」路径 —— 语音页橙色提示块 + 按钮、记忆页同款按钮、跨面板的「获取网盘资源」弹窗（夸克 / 迅雷 / 百度待补 / UC待补 四个盘）、向量面板高级里的「网盘链接 / 提取码 / 网盘目录名」三项配置，外加后端 `/resources/open`（打开外链）与 `/voice/packs/netdisk`（返回写死的夸克分享链接）两个端点，以及 `vectorMemory.packShare*` 三个配置键。用户要求整块砍掉。
- **第 2 点（布局）**：从「扩展」板块的渠道卡点「打开 QQ 详设 →」进渠道面板后，**正文只占左边一条窄缝（实测 553px）**，右边一大片被「接入自测（P0 / P0.5 / P2-2b）」的按钮区占着。B站 渠道面板同款。
- 影响面：纯 UI + 两个只读端点，不碰用户数据、不碰密钥、不花钱。网盘那四个链接本来就是给「离线包下载不动」的人用的手兜底路径，删掉后离线包仍有各卡片自带的「导入离线包…」与云端源。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows 11 · DSH 桌面版（`D:\软件\deepseek\DeepSeek Harness.exe`，web 127.0.0.1:61242） |
| CoreEcho 版本 | dev @ `14e3bc2`（含情绪 v50 / 桌面宿主线合并后的顶） |
| 安装方式 | junction：`%USERPROFILE%\.dsh\plugins\{coreecho,coreecho-qq,coreecho-bili}` → 检出 `plugins/*` |
| 沙盒 | `git worktree add C:\Users\Muxi\coreecho-netdisk -b netdisk-cut-layout dev` |

## 根因

- **第 1 点**：不是 bug，是历史叠加。网盘入口从「资源下载」（2026-11-06 `resource-entry-unify` / `resource-links`、11-07 `resource-open-copy`）演化而来，先有跨面板弹窗，后来为了「装不上离线包」又在语音页与记忆页各加了一枚按钮，向量面板又单独长了一套「网盘链接 / 提取码 / 目录名」。三处 UI + 两个端点 + 三个配置键，谁也没负责收口。
- **第 2 点**：`plugins/coreecho-ui/kit/styles.js:122` 里 `.qbw-app{display:flex;flex-direction:row;align-items:stretch;height:100%}` —— 面板根是**横向 flex**。两个渠道壳（`plugins/coreecho-qq/client-src/index.js`、`plugins/coreecho-bili/client-src/index.js`）把「接入自测」块写在了**壳（`.qbw-shell`）外面、`.qbw-app` 的直接子节点**上，于是这块和整个壳争横向空间，壳被压到 553px，正文自然只剩窄缝。`.qbw-body` 才是块级流（`flex:1 1 auto; min-height:0; padding:4px 22px 24px; overflow:auto`），该块本来就该在 body 末尾。
- 为什么以前没发现：渠道面板的验收脚本（`ui-qq-panel.mjs` / `ui-bili-panel.mjs`）只查内容与跳转，**没有一条查「壳占满宽度」**；而开发时窗口拉得宽，视觉上像「右边留白」，直到用户在小一点的窗口里看才发现是「被占」。

## 完整逻辑（给用户看的那一遍）

- **链路**：网盘那条 —— UI 按钮 → `ctx.onResource()` 打开弹窗 → 点「打开」走 `POST /dsh-coreecho/api/resources/open`（宿主校验域名白名单 `EXTERNAL_OPEN_HOSTS` 后 `shell.openExternal`）或点「复制链接」走 `navigator.clipboard.writeText`；语音页另有一条 `GET /voice/packs/netdisk` 取写死的分享链接。布局那条 —— 渠道 bundle 的 client 组件返回 `view = [h("div",{className:"qbw-shell"}, …), h("div",{className:"qbw-group"}, 接入自测)]`，两个节点并列进横向 flex 容器。
- **机制**：网盘是「一个能力被复制三份 UI + 两个后端入口」，删的时候必须五处一起删（三处 UI、端点、配置键），只删 UI 会留死端点，只删端点会留死按钮。布局是**结构性错误**：横向 flex 里的兄弟节点按内容宽度分空间，自测块内容固定宽度，壳只能拿剩下的。
- **爆炸半径**：网盘 —— 0 个后台进程、0 个定时器、0 条用户数据；删掉后 `packShare*` 残留键仍在 `config.json` 里（按 AGENTS §1.5-6 不清洗，normalize 后无消费者）。布局 —— 只影响两块渠道面板的观感，数据面零变化。
- **取舍**：① 网盘是「删干净」还是「保留一个入口指到官网」？选删干净 —— 用户原话是「砍了」，而且离线包已有更正规的导入路径；留一个页面反而继续承担「网盘链接过期」的维护负担。② 布局是「把自测块挪进 body」还是「给 `.qbw-app` 换 flex-direction」？选挪块 —— 改 CSS 会影响 coreecho 壳（它的 nav + shell 本来就要横排）。
- **生效与重启**：client 改动要重建三包产物（`plugins/*/scripts/build-client.mjs`）并让宿主重读（`plugin_manager set_bundle` 停用再启用）。**注意**：宿主对外发的是一个聚合后的 client 包（`/plugins/??<spec 列表>&rev=…`），rev 会变，但内容来自各包 `lib/client.js`；改完必须重建产物，只改 `client-src` 不重建 = 看不到变化。

## 修法

1. **网盘 UI 三处**：`plugins/coreecho/client-src/tabs/VoiceTab.js`（删橙色提示块 + 「获取网盘资源（语音、向量记忆模型）」按钮 + 解构里的 `onResource`）、`.../tabs/MemoryTab.js`（同款按钮 + 解构）、`.../client-src/index.js`（删 `resourceOpen` state、`RESOURCE_LINKS`/`RESOURCE_NAMES`/`openResource`/`copyResourceLink`、ctx 里的 `onResource`、以及整个「获取网盘资源」modal 39 行）。
2. **网盘配置面**：`.../cards/embedding-pack.js` 删网盘链接 / 提取码 / 网盘目录名三行与 `shareDir` 提示；`core/vector-memory.js` 删 `packShareUrl/packSharePassword/packShareDir` 三个默认键与 normalize 里对应三行（`packLinks` 保留 —— 夹具脚本还在用）。
3. **网盘后端**：`plugins/coreecho/lib/index.js` 删 `/voice/packs/netdisk` 路由、`EXTERNAL_OPEN_HOSTS` + `openExternalResourceUrl()`、dispatcher 里的 `resourcesOpen` 与 `embedding-packs` 的 `open-share` 分支；`lib/api-dispatch.js` 删 `'resources/open': 'resourcesOpen'`；`lib/embedding-packs.js` 删 `openEmbeddingShare()`。每处留「砍网盘（2026-12-02，用户 m07971）」墓碑注释。
4. **布局**：两个渠道壳把「接入自测」整块从 `.qbw-shell` 外搬进 `.qbw-body` 末尾（`.qbw-pane` 之后），容器样式 `margin:"0 22px 14px"` → `marginTop:"14px"`（父级已有 padding）。**按钮与文案逐字未动** —— `ui-p0.mjs` / `ui-p22b-nav.mjs` 的判据靠它们（「回跳自测（P0.5）」「跳去「目的」页」「✓ 拿到了 coreecho 宿主的 /overview 响应」）。
5. **钉子重锚**（6 个脚本）：`plugins/coreecho/scripts/test-client-contract.mjs`（网盘 7 条正向钉翻成 5 条墓碑 + `!setResourceOpen(`）、`scripts/test-embedding-packs-wiring.mjs`、`scripts/test-session-rollover.mjs`（3 条翻墓碑）、`scripts/test-vector-memory.mjs`（packShare* 断言 undefined）。**墓碑钉必须用带引号的字符串字面量或带括号的调用形态**，裸标识符会被解释性注释误伤（#143/#144 同族，本轮又踩）。
6. 回滚方式：`git revert` 本提交即可；网盘相关的四个外链与三个配置键在备份的 config 里仍在，需要时可以手工恢复。

## 验证

- 自动化：沙盒 `npm run test:audit` 与主检出基线逐名对照，**新增回归 0**（详见下方「实测」）。
- 静态门禁：三包 `build-client` → `test-client-render`（11 组件 / 9 页面模块）→ 三份 `test-client-contract` → `test-ui-contrast` → `test-launch-components` → `test-plugin-contract`（40 passed）→ `test-eol-policy`（8 passed）→ `test-host-smoke` → `test-plugin-compat` → `test-embedding-packs-wiring` / `test-vector-memory` / `test-session-rollover` / `test-store` / `test-privacy` / `test-api-dispatch` / `test-backup-prune` 全绿。
- 真机（沙盒代码 + junction 指沙盒 + `set_bundle` 重载三包）：`ui-tabs` 53/53、`ui-qq-panel` 31/31、`ui-bili-panel` 27/27、`ui-p0` 13/13、`ui-p22b-nav` 15/15、`ui-p21-draft` 13/13、`ui-settings-editable` 425 个非只读控件全可改（FAILURES=[]）、`ui-shot` EXIT=0。
- 布局实测（CDP 探针）：修前 `.qbw-app` 的子节点是 `["qbw-shell","qbw-group"]`、`body` 宽 **553px**；修后是 `["qbw-shell"]`、`body` 宽 **1160px**（1440 窗口 − 左侧栏）。截图 `plugins/coreecho-qq/docs/ui-qq-panel.png` 可见正文铺满。

## 遗留 / 后续

- **排查过程里踩的坑（已写进 PITFALLS #149）**：第一次改布局只**插入**了新位置的那块，忘了删旧的那块 —— 于是构建产物里同时有两份「接入自测」，旧的那份仍在 `.qbw-app` 下当兄弟，症状就是「改了没生效」。我从「宿主缓存旧 client 包」这条假线索上一路排查（比对 junction、比字节数、换 rev 抓 `/plugins/??…`），花了很久才回到源码 `grep` 到重复块。教训：**症状是「改了没生效」时，第一步是 grep 自己刚改的那段代码有没有重复，不是怀疑构建/缓存链。**
- 网盘删掉后，`config.json` 里仍留着 `vectorMemory.packShareUrl/packSharePassword/packShareDir` 三个历史键（无消费者，按 AGENTS §1.5-6 不主动清洗）。
- 渠道面板的「整页可改扫描」缺口仍在（`ui-settings-editable` 不扫渠道面板，只有 `ui-qq-panel` / `ui-bili-panel` 的内容断言覆盖）。
- 文档待补：`plugins/coreecho/README.md` 里若还提到「网盘 / 资源下载」，需一并删；`docs/guides/UI-AND-CONSOLE.md` 的语音页、记忆页、向量面板三处描述。
