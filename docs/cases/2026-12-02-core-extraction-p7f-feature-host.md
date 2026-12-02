# 2026-12-02 核心提取 P7f：桌宠 / CUA / 调度子 agent / 账单 / SnowLuma 安装探测的宿主接线搬进 coreecho-plus

## 链路和问题

P8a/P8b/P7a 搬走了这些功能的实现，但宿主侧的注册/服务层仍在核心 `plugins/coreecho/lib/`：

| 模块 | 作用 |
| --- | --- |
| `coopanion.js` | 注册 `coopanion_send` 工具 + 桌宠闹钟轮询 |
| `cua.js` | 注册 `cua` 工具，拉起 Windows helper |
| `dispatch.js` | 注册 `coreecho_dispatch`（查资料子 agent） |
| `billing.js` | 账单服务（设置页计费页签数据） |
| `snowluma-install.js` | 探测 SnowLuma（QQ 网关）安装位置 |

## 机制及取舍

- `git mv` 到 `plugins/coreecho-plus/host/`（与 P7e 同一目录约定）；对插件 `lib/` 的引用变同包 `../lib/`，对宿主 `paths.js` 改 `../../coreecho/lib/paths.js`；`cua.js` 的 helper 路径本来就按 `QQBOT_ROOT` 绝对拼，不受影响。
- 宿主 `index.js` 五处 import 改指 —— 宿主仍是装配点（注册工具要 DSH `ctx`）。
- 行为不变。

## 影响、验证与回滚

- 5 个测试改指；`test-plus-bundle` P7e 段扩到九个模块。
- 全量 audit 零 FAILED；`plugins/coreecho` `npm test` 全绿。
- 回滚：revert 本提交。
