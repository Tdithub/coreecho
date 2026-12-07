# 场景闸门影子正式开启采样（2026-12-07）

> 用户安排：「场景闸门的真机采样」。

## 状态：之前根本没在采

- 插件 `plugins/coreecho/qq-scene-gate.mjs` 的 `DEFAULT_SCENE_GATE_CONFIG` 是 `{ enabled: false }`，
  而**统一配置里压根没有 `socialV2.tools.sceneGate` 这个键**（`~/.dsh/coreecho/config.json` 的
  `socialV2.tools` 只有 35 个工具开关）→ `readConfig()` 拿到 `undefined` → 归一成 `enabled:false`
  → `decideSceneTool` 走零开销早退，连样本都不会写。
- 样本文件在 `~/.dsh/coreecho/scene-gate-shadow.jsonl`（**不是**仓库 `state/`，这也是我第一次找错路径的原因），
  里面只有 2026-12-05 测试时留下的 3 行。

## 改了什么

统一配置（`~/.dsh/coreecho/config.json`）新增：

```json
"socialV2": { "tools": { "sceneGate": { "enabled": true, "shadow": true } } }
```

- `shadow: true` = **只记样本、不拦任何调用**（真拦要显式 `shadow:false`）。
- 备份：`C:\Users\Muxi\.dsh\_backups\coreecho-unified-config-2026-12-07T07-45-51-540Z.json`（删前写的，含原样 JSON）。

## 接线验证（没等真流量，先用真实配置跑判定）

```
配置原样: {"enabled":true,"shadow":true} → 归一: {"enabled":true,"shadow":true}
group:616202223 bili_video   → allowed=false venue=qq-group    category=bili  样本=会记
group:616202223 mcp__cua__click → allowed=false venue=qq-group  category=cua   样本=会记
private:2021116102 bili_video → allowed=false venue=qq-private category=bili  样本=会记
```

说明：配置读取链路（统一配置 → `normalizeSceneGateConfig` → `decideSceneTool` → `shadowSample`）已通，
只差真流量。

## 生效条件与观察方法

- 插件在 `apply()` 里 `readConfig()` **一次**并缓存在闭包里 → 已存在的 QQ agent 会话不会立刻换配置；
  **下一个新建的 QQ agent 会话**（下一次唤醒按需新建时）才吃到新配置。
- 观察（任一出现即开始有数据）：

```powershell
Get-Content C:\Users\Muxi\.dsh\coreecho\scene-gate-shadow.jsonl -Tail 5
# 或者看条数
(Get-Content C:\Users\Muxi\.dsh\coreecho\scene-gate-shadow.jsonl).Count
```

## 回滚

把 `socialV2.tools.sceneGate` 删掉（或 `enabled:false`）即可回到零开销路径；已写的样本是追加日志，删掉也不影响运行。

## 残余（要盯的三件事）

1. 样本只记 `allowed === false` 的调用 —— 它测的是「真拦会拦掉什么」，不是「所有调用分布」。
2. `private` 场景对 `bili_video` 也判 `allowed:false`，需用真流量确认这是不是政策本意（影子不拦，先看数据）。
3. 场景判定依赖桥接 `/api/sessions` 的 `sessionId ↔ QQ key` 映射，查不到就 fail-open；影子期样本量会偏低。
