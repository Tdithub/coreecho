# 记忆纠正后的传播审计｜旧记录仍进入好感、回想与睡眠重放（只读，未改代码）

只读审计（基线 `origin/main@adc8cd2a`）：`correctMemoryRecord` 之后，旧记录仍留在人物好感的负面证据里，仍可被回想，回想置信回冲与睡眠重放还会把它的 confidence 加回去；建议先定“纠正语义契约”，本轮未改任何业务代码。

## 现象

- 交接提出：纠正记录后，“旧记录仍可能影响好感、回想、睡眠重放”。
- 复现步骤：`node scripts/audit-correction-propagation.mjs`（纯合成记录，只调 `core/` 纯函数，不读写仓库数据）。
- 影响面：人物认知块与好感计算读到旧负效价；不丢数据、不改存储；尚无线上修复。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Linux（Android 宿主），Node v24.22.3 |
| CoreEcho 版本 | 基线 `origin/main@adc8cd2a`；`review-history@7805a543` 的四个 core 文件与之一致（md5 相同） |
| 安装方式 | git 工作树只读核对 |

## 根因

- 代码位置（文件:行，均指 `adc8cd2a`）：
  - 纠正写入：`core/memory-card.js:4257-4325`（`correctMemoryRecord`）
    - `4269-4270`：旧记录 `confidence × 0.5`，写 `correctedAt`
    - `4280-4285`：另存中性记录 `source: 'correction'`、`corrects` 指向原 id
  - 字段消费面：`correctedAt` / `corrects` 全仓只出现在序列化（`core/memory-card.js:1498-1500`）与纠正/回看函数（`4257-4335`）；**好感、回想、睡眠重放、人物认知均不读取**
  - 好感聚合：`core/liking.js:117-190`（`aggregateValence`）；`149` 行 `c = w * conf`，`155` 行只跳过 `中性`，`163` 行把旧记录放进 `evidence`
  - 回想回冲：`core/memory-card.js:3550-3680`（`touchMemories`）；`3667-3668` 在 `metacognition.enabled` 时 `confidence += confBoost`
  - 睡眠重放：`core/memory-consolidation.js:249-315`（`sleepConsolidate`）；`295-298` 重放夜 `confidence += confBoost`、`weight` 按 `replayBoost` 增长
  - 人物认知：`core/mind-model.js:327` 直接对传入记忆算 `liking`；`336-338` 回想候选只按 `targetOf` 过滤；`345` 输出 `recalled`
  - 插件入口：`plugins/coreecho/lib/memory-card.js:1183-1198`
- 问题链条：纠正只做“打折可信度 + 另存正确说法”；后续四个消费者没有“已纠正”概念，唯一改动过的 `confidence` 又会被回想/睡眠重放逐步加回。
- 为什么之前没发现：现有测试覆盖纠正记录的创建、回溯、存盘与单次回想/睡眠，缺一条“纠正后继续调用多个子系统”的全链路对照。

## 完整逻辑（给用户看的那一遍）

- **链路**：`memory_correct` 插件工具 → `correctMemoryRecord` 写旧记录 `confidence/correctedAt` 并新增中性记录 → 唤醒时 `mind-model.cognize` 取记忆卡全部记录算 `liking` 与 `recallFor` → `touchMemories` 命中后回冲 → 睡眠 `sleepConsolidate` 重放。
- **机制**：纠正没有改变“旧记录仍参与所有读取”的契约。`confidence` 只改变加权占比：单条负证据时分子分母同时缩放，`net` 不变；有正负多条时改变占比，但旧负效价没有退出计算（合成场景正负两条时 `net −0.052 → +0.078`）。
- **爆炸半径**：静默（无报错、无提示）= 3；影响人物认知块与好感数值；不丢数据、不花钱。
- **取舍**：A. 只折减 confidence（现状）；B. 让旧断言退出好感/回想；C. 只对特定主张与时间段失效。未定契约前不做行为改动。
- **生效与重启**：本轮无运行态改动，无需重启。

## 修法

本轮未实现，只给最小边界：

1. 先定义“纠正到底纠正什么”：只折减 confidence、旧断言退出效价与好感证据、仅对特定主张和时间段生效，还是连同回想与上下文注入一起隐藏。
2. 契约确定后，用**一个共享判定函数**读取 `correctedAt`/`corrects`，统一接入四处：`liking.js` `aggregateValence`、`mind-model.js` 回想候选（及记忆卡选择）、`touchMemories`、`sleepConsolidate`，并补一条纠正后跨子系统的合成回归测试。
3. 未选 B/C 前，不建议直接加全局 `correctedAt` 排除规则。

## 验证

- 自动化：`node scripts/audit-correction-propagation.mjs`（新增只读合成脚本）
- 实测输出（2026-12-24，Node v24.22.3）：
  - 纠正：`confidence 0.95 → 0.475`，`correctedAt` 写入，中性纠正记录 `source='correction'`、`corrects` 指向旧 id；旧记录仍在 `liking.evidence`
  - 人物认知：`mood.net = −0.2237`，`recalled` 仍含旧记录原文
  - 回想命中（元认知开启）：`confidence 0.475 → 0.525`，`weight 1.88 → 2.042`
  - 睡眠重放 4 晚（合成 `weight=8`）：`confidence 0.475 → 0.525 → 0.575 → 0.625 → 0.675`，`weight 8 → 8.32`
  - 正负两条：纠正后 `net −0.052 → +0.078`，旧记录仍在 `evidence`
- 现有基线测试：`node scripts/test-memory-card.mjs` 83/83，`node scripts/test-memory-consolidation.mjs` 76 项断言（全绿只说明既有测试通过，不代表传播缺口已修）。
- 没验证到的部分：未在真实角色数据或运行中的桥接/插件上复跑；未评估线上配置是否开启 `metacognition`。

## 遗留 / 后续

- 需要补的测试：纠正后 `liking` / 回想 / `touchMemories` / `sleepConsolidate` 的跨子系统合成对照。
- 需要定的契约：纠正语义（见“修法”第 1 条）。
- 关联：tk13ec（纠正传播审计）、`review-history@7805a543`（另一候选分支，未合入主线）。
