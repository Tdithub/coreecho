# 2026-12-02 核心提取：语音留在核心（撤回 P4a / P4b-1 / P4b-2）

## 链路和问题

核心提取计划原把语音列为第一批外迁插件，已做三步：P4a（8 个实现文件进 `plugins/coreecho-voice/lib/`，`src/` 留转发壳）、
P4b-1（`/api/voice/packs/*` 20 条路由进 bundle）、P4b-2（其余 4 条语音路由进 bundle、删转发壳、`voice-health.js` 归位）。
用户随后决定：「语音功能可以留在核心」。

## 机制及取舍

- 三笔提交 `3453a90` / `78de173` / `8b09049` 一次 `git revert`，语音代码、路由、测试、`BUNDLE_NAMES` 恢复到提取前（dev `82724ea`）的样子；
  `plugins/coreecho-voice` 目录整个消失。
- 选 revert 而不是「留 bundle 只是不发」：语音留在核心时，多一层 bundle 只会多一份位置耦合（VM harness 注入、`REPO_ROOT` 上溯、测试路径）而没有收益。
- `docs/CORE-EXTRACTION-PLAN.md` 同步：核心边界加第 7 条「语音留在核心」，目标形态去掉 `coreecho-voice`，P4 行标「取消」。
- 搬家过程学到的两条仍然有效，后续 P5–P9 照用：
  1. 路由依赖**按调用注入**（`sendJson`/`readBody` 是按请求闭包的；活对象用 getter）。
  2. 任何从 `src/bridge.js` 顶层 import 搬走的符号，都要在 `scripts/audit-bridge-harness.mjs` 里注入，否则 VM 里所有请求 500。

## 影响、验证与回滚

- 语音相关脚本（test-voice / test-voice-system / test-voice-packs-default / test-voice-diagnostics / test-audit-setup / test-voice-health / test-host-smoke）单跑全绿；全量 audit 结果见提交说明。
- 回滚：revert 本提交即可回到 P4b-2 状态。

## 发布交接

无（插件只在本地用；本次只是把语音放回核心）。
