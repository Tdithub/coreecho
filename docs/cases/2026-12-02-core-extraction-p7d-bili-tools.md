# 2026-12-02 核心提取 P7d：B站 CLI 工具链搬进 coreecho-plus

## 链路和问题

`plugins/coreecho/tools/`（`bili.mjs` 总入口 + `commands/` 35 + `lib/` 27 + verify / diagnostics / docs / templates，约 80 文件）是 B站 行动层：评论、私信、动态、弹幕、夜间排程、额度闸门、观看历史。它整块属于 B站 功能，却放在核心包里。

## 机制及取舍

- `git mv plugins/coreecho/tools plugins/coreecho-plus/tools`，整目录平移，内部相对路径（`HERE` 拼 `notify.mjs` / `dynamic.mjs`，`ffmpeg.mjs` 的 `ROOT/bin`）不受影响。
- 对外两处相对引用改指：`tools/commands/notify.mjs` → `../../../coreecho/lib/paths.js`（QQ 配置路径常量）；`tools/lib/outbound-guard.mjs` 引 `src/identity-guard.js` 深度不变（同为仓库下三级）。
- 宿主 `plugins/coreecho/lib/paths.js` 的 `BILI_TOOLS_DIR` 改为 `PLUGIN_ROOT/../coreecho-plus/tools`；`BILI_MJS`、`api.bili.run`、通知自检、调度器提示词里的命令行都跟着走。setup-dsh 已把 `~/.dsh/plugins/coreecho-plus` 链到仓库，所以已安装用户的绝对路径也成立。
- 宿主的 `scheduler.js` / `automation.js` / `store.js` / `index.js` 仍 import 工具链里的纯函数（额度、动态类型、时间窗、鱼塘守卫默认值）——这是「核心宿主借插件的 B站 逻辑」，属下一步「宿主 B站 调度器外迁」要解开的耦合，本步只改路径、不改行为。
- `extensions/bili/index.js` 回到同包相对路径 `../../tools/lib/`。
- `package.json` `files`：核心去掉 `tools`，coreecho-plus 加 `tools` / `extensions`。

## 影响、验证与回滚

- 16 个根测试 + 4 个插件测试的路径改指；`test-plus-bundle` 加 P7d 断言（132 passed）。
- 全量 audit 零 FAILED；`plugins/coreecho` `npm test` 全绿。
- 已装用户：B站 会话提示词里的工具路径会自动变成 `coreecho-plus/tools/bili.mjs`，无需重配；手工写死旧路径的脚本需改。
- 回滚：revert 本提交。
