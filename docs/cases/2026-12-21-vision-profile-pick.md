# 2026-12-21 看图全挂：自动挑 DSH profile 选中了 acp 空壳，providers 为空退回过期 dashscope

## 现象

- 用户 12-21 下午发现「小回音看图全挂」：桥接 `bridge.log` 里每张入站图片都是 `[media] 看图跳过(dashscope)：供应商冷却中…`、`入站图片转文字为空`（最后一条 18:00:12），`QQ 图片描述为空`；`node scripts/test-audit.mjs` 全绿，但真实图和线上不是一个 profile。
- 复现：启动桥接的环境没带 `DSH_PROFILE`/`COREECHO_PROFILE`（宿主 `autoStartBridge` 拉起的进程就是这样），且 `~/.dsh/profiles` 下同时存在 `acp`、`tui` 等只有最小 `cordis.patch.yml` 的壳 profile 和真正的 `desktop`。
- 影响面：只影响「看图转文字」这一条链路（入站图片描述、`qq_get_message_images` 前置转文字），不丢数据、不碰记忆/聊天；聊天文字照常。修完后需重启桥接加载新 `vision-providers` 模块。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH NEXT（`C:\Users\Muxi\AppData\Local\Programs\DSH NEXT\resources\app.asar\`） |
| CoreEcho 版本 | rev `20261221-v46`（修复合入后 rebase 到 `20261221-v47`） |
| 安装方式 | git（`C:\Users\Muxi\coreecho`） |
| 其它相关版本 | `~/.dsh/profiles/desktop` 的 providers：`ideastead`（key 在 credentials）等 |

## 根因

- 代码位置：`src/vision-providers.js` 的 `findProfileDir()`（修复前 :162–176）。
- 问题链条：`findProfileDir` 列出 `profiles/` 下所有目录，按 `readdir` 顺序取第一个有 `cordis.patch.yml` 的目录；桥接进程没有 `DSH_PROFILE`（`/proc`/命令行无此变量），于是按目录名先撞上 `acp` 壳（只有 217B 最小 patch、无 `modelProviders`）→ 模块加载时 `loadProviders()` 得到空 providers → 看图模块退回旧常量 `dashscope`，而本机 `DASHSCOPE_API_KEY` 已过期 → 每张图 401/冷却 → 跳过。
- 为什么之前没发现：单测/模拟都显式传 `DSH_PROFILE=desktop`（或测试临时 home 只有一个带 patch 的 profile）；线上桥接启动环境与开发终端不同，没有用例覆盖「同目录多个 profile、先撞空壳」。

## 完整逻辑（给用户看的那一遍）

- **链路**：`src/vision-providers.js` 模块初始化时调 `findProfileDir({dshHome})` → 读选中 profile 的 `cordis.patch.yml` 里 `modelProviders` → `src/bridge.js` 媒体转文字链路用该 providers 列表；没有有效 provider 就退回 `dashscope`。
- **机制**：目录枚举顺序 ≠ 配置完整度；`cordis.patch.yml` 存在只说明它是 DSH profile，不说明它声明了 providers。壳 profile（acp/tui）与真实 profile（desktop）混放时，必须按「有没有 providers」挑，而不是按「有没有 patch 文件」挑。
- **爆炸半径**：1 个桥接进程；读者只有 `vision-providers` 自身；只改选目录逻辑，不写用户数据、不碰密钥/网络/花钱路径（只读 patch 文件）。静默失败已发生在旧逻辑，修复把默认值从空壳纠正为带 providers 的 profile。
- **取舍**：备选 A——桥接启动时强制注入 `DSH_PROFILE`：依赖宿主启动器，跨进程/升级易再次丢失，且用户显式指定的 profile 仍要尊重；选 B——模块自己按「有 providers」挑，并在用户显式指定时照旧优先（且不 fallback 偷换）。B 在多 profile 共存时鲁棒，回滚只是还原函数。
- **生效与重启**：`src/vision-providers.js` 被 `src/bridge.js` 顶部 import；桥接进程需重启（`POST /api/restart` 带 consoleToken）。

## 修法

- `findProfileDir` 改为：`profile` 参数 > `DSH_PROFILE`（显式指定且有 patch 就返回该目录，仍尊重指定）> 自动挑时遍历排序后的候选，优先返回 `parseProviderConfig(patch).length > 0` 的目录，否则返回第一个有 patch 的目录；无候选返回 `''`。
- 测试 `scripts/test-vision-providers.mjs`：临时 home 里加一个无 providers 的 `aaa-shell`，断言自动挑仍返回 `desktop`；显式 `profile:'aaa-shell'` 时仍返回壳目录。
- 回滚：`git revert aff8963` 或还原 `findProfileDir` 旧循环。

## 验证

- 自动化：`node scripts/test-vision-providers.mjs` → **37 passed, 0 failed**；`node scripts/test-audit.mjs` → **216/216 scripts passed，exit 0**；`npm run test:regressions` → **19 PASS**。
- 模拟：清空 `DSH_PROFILE` 导入修复后模块、读 `desktop` providers + 仓库 `config.json`（`dsh.provider=ideastead`、`dsh.model=deepseek-v4.1-flash-1214`）+ 本机凭据，`planDescribeCandidates` 首候选 `ideastead/deepseek-v4.1-flash-1214`。
- 真实视觉 API 冒烟：生成 160×120 白底黑字「测试图 OK」图，用首候选 `ideastead/deepseek-v4.1-flash-1214` 调 `https://api.ideastead.com/v1/chat/completions`（带 data URL、max_tokens 1600）→ **HTTP 200**，返回 OCR 文本「中央显示一行黑色文字，原文为『测试图 OK』」。
- 实机：18:01:42 控制台重启桥接，18:02:53 宿主拉起新桥接 pid `73812`（mode reserved2，18:02:54 就绪）；**18:03:32 真实入站图片到达**（`fetchMediaData 收到 1 项`、`取图 #1 image 10KB`），候选列表首项 `ideastead/deepseek-v4.1-flash-1214`，**18:03:37 `[media] 已转成文字(ideastead/deepseek-v4.1-flash-1214，81 字)`**，不再出现 `看图跳过(dashscope)`。真实图链路复核通过。

## 遗留 / 后续

- 可考虑在 `bridge.log` 启动时打印选中 profile 与 provider 数量，方便下次一眼看到。
