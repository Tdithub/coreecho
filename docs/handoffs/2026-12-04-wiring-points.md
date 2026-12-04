# 交接说明：两处需要真机侧接线的点（2026-12-04）

> 本会话（功能开发侧）已把机制层与纯逻辑落地，但有两处「降级/熔断」的可观测点必须由
> 真机侧（维护/调试侧）在 bridge 里接线，功能开发侧无法替接（core 层不能反向依赖 src/）。

---

## 1. embedding 降级日志（静默降级可观测 #2）

**背景**：`vector.model-space-mismatch`（向量空间不匹配，服务返回 `bge-m3@1024-f16-v1`
而配置期望 `bge-m3@1024-cloud-v1`）会导致向量召回静默失效，只剩关键词/情绪路径。
这个错误是 **core/vector-memory.js 抛出的**（core 层不能 import src 的 degradation-log）。

**要做的**：在 bridge 里 catch 到这个错误的地方，记一笔降级：

```js
import { recordDegradation } from './degradation-log.js?rev=20261204-v13';

// 调用向量召回/embedding 的地方，catch 里：
catch (err) {
  if (err?.code === 'vector.model-space-mismatch') {
    recordDegradation(STATE_DIR, {
      kind: 'embedding-model-space-mismatch',
      detail: String(err?.message ?? ''),
    }, fs);
  }
  // 原有降级逻辑（退回关键词/情绪召回）……
}
```

- 类别已定义在 `src/degradation-log.js` 的 `DEGRADATION_KINDS`。
- 已接好的参考：`src/vision-providers.js` 的 `planDescribeCandidates(onDegradation)`（看图目标不可用即记）。
- 读取端：`recentDegradations(dir, fs, { limit, since })`，可在诊断页展示「当前降级状态」。

## 2. 安全总闸的自动熔断事件（#4）

**背景**：`src/emergency-switch.js` 已实现 `emergencyState`（manualOff 一键全断 + autoTrip 自动熔断）。
`manualOff`（手动一键全断）已在宿主 `runMemoryCardMaintenance` 接入，能直接用。
但 **autoTrip 依赖「高危事件」计数**，这个计数必须由真机侧在 OOM / 疑似泄露 / 死循环的检测点记录。

**要做的**：在 bridge 里高危事件发生处记一笔（与 degradation-log 共用 state 目录，独立文件）：

```js
import { recordDegradation } from './degradation-log.js?rev=20261204-v13';

// OOM / 疑似密钥泄露 / 正则死循环 等高危点，记成 high-risk 事件：
recordDegradation(STATE_DIR, { kind: 'oom', detail: '……' }, fs);
// kind ∈ HIGH_RISK_KINDS：'oom' | 'sensitive-leak' | 'regex-loop' | 'crash-loop'
```

- `emergencyState({ config: unified.emergency, events: recentDegradations(...).events })` 里
  窗口内高危事件数 ≥ `highRiskThreshold`（默认 3）即自动熔断。
- 手动一键全断：`config.emergency.manualOff = true`（无需接线，已生效）。
- 熔断后宿主维护入口会清空注入块并停止维护（已接入 `runMemoryCardMaintenance`）。

---

## 配置开关位置（供两处统一）

```jsonc
// config.json（顶层 unified）
{
  "emergency": { "manualOff": false, "autoTrip": true, "highRiskThreshold": 3, "windowMs": 3600000 },
  "memoryCard": {
    "orchestration": { "enabled": false, "tier": {...}, "budget": {...} }
  }
}
```

- `orchestration` 已进 `normalizeMemoryCardConfig` 白名单（本会话修过），两处读取现在一致。
- rev 已全仓 bump 到 `20261204-v13`，宿主热重载后能读到新模块。

## 3. 实时醒/睡门控（LLM 决策，已接线）

**背景**：`src/wake-decision.js`（queryCore + cognize + complete → 醒/不醒）+ `src/local-models.js`
（本地模型文件夹）已完成，并**已接入 bridge**（`sendWakePromptV2` 里与规则 attend-gate 并跑，
`recordWakeDecisionShadow`，fire-and-forget，只记日志不改变行为）。

**配置**（`config.json` 的 `socialV2` 下）：

```jsonc
{
  "socialV2": {
    "wakeDecision": { "enabled": false, "shadow": true, "endpoint": "http://127.0.0.1:11434/v1/chat/completions", "model": "qwen2.5-27b" }
  }
}
```

- `endpoint` / `model` 指向本地 27B（ollama/llama.cpp 的 OpenAI 兼容口）或云模型；
- 本地模型文件放 `<state>/local-models/`（`models.json` 注册），`buildLocalComplete` 自动生成 complete；
- 默认 `enabled:false`，先观察 `[wake-decision]` 日志里她「会怎么醒」，再决定要不要替掉规则 attend-gate。
- **注意**：embedding 模型（bge/qwen3-embedding）不能当 LLM——它只出向量，不做生成。
---

## 真机侧实施记录（2026-12-04 10:2x，维护侧回执）

两处接线**已完成并跑过全量审计**（267/280 passed，13 条 live/skip），实现与本文档原方案的三处偏离，都是有理由的：

1. **写入目录用 `COREECHO_DIR` 而不是 `STATE_DIR`**（文档原写 `STATE_DIR`）。
   读取端是 DSH 宿主插件，它的 state 根是 `<DSH_HOME>/coreecho`；bridge 自己的 `STATE_DIR`
   是 `<repo>/state`，两边不是同一个目录。写错边插件永远读空。已用单测钉住路径。
2. **加了同 kind 限速**（默认 10 分钟，`sensitive-leak` 1 小时，`crash-loop` 不限）。
   B7 的 catch 是每轮唤醒都会踩的，不限速会把账本刷爆、自己凑满 autoTrip 阈值。
3. **`countHighRisk` 兼容 ISO 字符串时间戳**（新增 `eventTimeMs`）。
   账户落盘写的是 ISO 字符串，原来用 `Number(e.at)` 判窗口会得 NaN → 恒 0，
   自动熔断读真实日志后永远不触发（单测全用数字 at，所以一直是绿的）。已补回归用例。

已接的点：
- `src/bridge.js` `coreSemanticScoreMap` catch、`vectorRecallBlockForWake` 索引空间预检 + catch
  → `embedding-model-space-mismatch`
- `auditAndSend` 敏感拦截 → `sensitive-leak`
- `process.on('uncaughtException')` → `crash-loop`
- 新增 `startMemoryWatch()`：10 分钟查一次 RSS，超 1.5GB → `oom`
- `plugins/coreecho/lib/memory-card.js` 的 `emergencyState` 改成读真实事件（`readRecentDegradations`），
  并在总闸关闭时**补清按会话群块**（`memory-card-prompt-qq-groups.json`）——
  原来只在「关记忆卡」分支清，reserved2 下桥接只要 map 存在就直接用、不回退全局块，
  等于总闸关了群里还在注入旧记忆。

`DEGRADATION_KINDS` 已补登 `oom / sensitive-leak / regex-loop / crash-loop`（与
`HIGH_RISK_KINDS` 同名），让「降级日志 = 一本账」，避免接线时误判「不在清单就不记」。
