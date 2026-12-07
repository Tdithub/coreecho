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

## 5. 四维场景 + 矩阵（2026-12-07 16:38 用户要求补全）

用户指出「来之前先通过闸门」并强调**渠道、时间、人物**是重要变量。原实现只吃 `key→venue` 与 `isOwner`，
`decideSceneTool` 里 `message: ''` 写死空串，等于没有时间、没有人物。

### 补齐后

| 维度 | 字段 | 取值 |
| --- | --- | --- |
| 渠道 | `channel` | `group` / `private`（由会话 key 直接得出） |
| 时间 | `band` | `lateNight` 0–5 · `morning` 6–8 · `day` 9–17 · `evening` 18–22 · `night` 23（本地时区） |
| 人物 | `speakerRole` | `owner` / `member`（群里非主人）/ `guest`（私聊非主人） |
| 工具 | `category` / `tool` | 沿用 `tool-registry.js` 的归类 |

### 矩阵（`socialV2.tools.sceneGate.matrix`）

第一条命中的规则说了算，**命中即定、不命中才回落旧的 info-flow 策略**——所以矩阵是增量的，
不写规则时行为与上一版逐字一致。规则维度缺省 = 通配：

```json
{ "match": { "channel": "group", "band": "lateNight", "category": "bili" }, "action": "deny", "reason": "深夜群里不刷 B 站" }
{ "match": { "channel": "private", "speakerRole": "owner", "category": "bili" }, "action": "allow", "reason": "主人私聊放 B 站" }
```

### 采样口径变化

`shadowSample` 从「只记被拦的」改成**放行也记**——只看拦下侧看不到放行分布，阈值和矩阵没法调。
样本新增 `channel / band / speakerRole / allowed / decision / reason`，`decision` 取值
`disabled | policy-allow | policy-deny | matrix-allow | matrix-deny`；**仍然不含消息正文**（隐私）。

### 当前线上配置（影子，不拦）

`sceneGate = { enabled: true, shadow: true, matrix: [4 条示例规则] }`，配置每 60 秒重读，
但**插件代码本身要 DSH 重启才加载**（守卫在 preset 里，随宿主启动注册）。

### 附：上一版「已开采样」是误判（2026-12-07 16:41 修正）

插件读配置读的是 `file.tools.sceneGate`，而统一配置里它在 `socialV2.tools.sceneGate` ——
**读错层级 → 永远拿到 `enabled:false` → 采样文件一直是旧的 3 行**。已修（插件同时认两个位置），
并用 `pickSceneGateConfig()` + 三条断言钉住（`socialV2` 必须认、老位置兼容、无配置=关）。
教训：判定链"直接调函数"验证通过 ≠ 线上生效，插件读配置的**层级**要单独测。
