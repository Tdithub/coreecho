# 2026-12-02 核心提取 P7c：QQ / B站 / 直播 / sts2 宿主扩展搬进 coreecho-plus

## 链路和问题

2026-11-25 深度拆分把 QQ、B站 板块从宿主 `plugins/coreecho/lib/index.js` 搬成了扩展（`extensions/<id>/`，经 `api.registerApi` 自挂路由、写动作走 `api.qqWrites` / `api.biliWrites` 门面），但扩展目录仍在核心包 `plugins/coreecho/extensions/` 里。

## 机制及取舍

- `git mv` 四个扩展到 `plugins/coreecho-plus/extensions/`。
- 宿主 `plugins/coreecho/lib/paths.js` 新增 `PLUS_EXTENSIONS_DIR` / `EXTENSION_DIRS`；`ExtensionHost.discover()` 按顺序扫两处，同 id 先到先得（核心自带的优先），目录不存在静默跳过 —— 没装 coreecho-plus 时核心照常启动，只是没有 QQ/B站 页。
- `normalizeManifest(raw, dirName, root)` 的 `dir` 改为按实际所在根拼。扩展状态文件（启停/配置）按 id 记，不受目录影响，老用户不用重配。
- `extensions/bili/index.js` 用到的观看历史工具（`tools/lib/watch-*.mjs`、`pref-scan.mjs`）仍在核心 tools 下（B站 CLI 本体也在那里），import 改指 `../../../coreecho/tools/lib/`。tools 搬家另起一步。
- 能力闸门（`CAPABILITY_GATES`）与禁止写通道（`FORBIDDEN_API_PATHS`）不变：插件包里的扩展拿到的仍是同一套收窄 API。

## 影响、验证与回滚

- `scripts/test-launch-components.mjs`、`scripts/test-notify-channels.mjs` 读扩展源码的路径改指。
- `test-plus-bundle` 加 P7c 断言（四个扩展在本包、核心已移走、paths 指向、宿主 discover() 能发现 qq/bili）。
- 全量 audit 零 FAILED；`plugins/coreecho` `npm test` 全绿（host-smoke / automation-config-api / api-dispatch 走真宿主注册路由）。
- 回滚：revert 本提交。
