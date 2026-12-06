# 点火：11 个开关一次性打开 + 决策账（core.telemetry）

> 2026-12-06。用户指令（m00648）：「把 coreecho 没点火的配置打开，设计稿里是互相影响的，那些关了反而测不出真实情况，开始在进行测试」。
> 这条指令**跳过了设计稿 §10.3 的 C1–C4 前置门**（C1 差 500 条、C4 人工抽样约 13/20 不达 90%），
> 是「先让真实链路跑起来、再拿真实数据判」的取舍，不是门禁通过。决策记录见 §10.3 的 2026-12-06 补记。

## 现象

- 用户看到什么（原话保留）：点火前 `memoryCard.core = { shadow: true }`，`cognition/tier/emotionWeight 五项/rerank.purpose` 全 false，
  `core.wakeRhythm.shadow = true`。她的唤醒提示词里从来没有`【心里的倾向】`，决策脑算了但没人用。
- 复现步骤：`node scripts/summarize-core-shadow.mjs` 看 878 条影子 → 决策有区分度但 C4 人工抽样不达标（详见 `2026-12-06-core-evidence-gate.md`）；
  `memoryCard.core` 只有 shadow 一档时，任何`enabled:true` 的尝试都要先重启桥接才看得到效果。
- 影响面：只影响 QQ 唤醒提示词（每轮多一段`【心里的倾向】`）；不碰记忆权重、不删数据、不发外部消息。回退是改配置 + 重启，30 秒。

## 环境

| 项 | 值 |
| --- | --- |
| 系统 / DSH 版本 | Windows / DSH `0.2.1-rc.5` |
| CoreEcho 版本 | 仓库 `main`（未发布，编辑会话不改 version） |
| 安装方式 | junction：`~/.dsh/coreecho/config.json` → `~/.dsh/surfcore/config.json` |
| 桥接进程 | `node src/bridge.js`，控制台 `http://127.0.0.1:3100` |

## 根因

- 代码位置：`src/bridge/core-line.js:81-96`（三态判定）、`core/core-terminal.js`（决策与渲染）、`src/bridge.js:11479-11503`（`readUnifiedMemorySettings`，按 `mtimeMs:size` 缓存）。
- 问题链条（「互相影响」的真实机制）：`core-line.js` 里 shadow 档**强制**把子引擎全开（`venueGate/predict/schema/liking` 全 `{enabled:true}`），
  fire 档走 `sub()`——**没显式配就是 `{enabled:false}`**。于是把 `shadow:true` 换成 `enabled:true` 而不补子引擎配置时，
  `decision` 恒为 `null`，注入块只剩图式（离线渲染实测）。「只翻一个开关」= 测的不是真实形态。
- 为什么之前没发现：阴影期一直用 shadow 档，那条路径全开；fire 路径的「灰度默认关」只写在注释里，没有测试钉住「fire 未配置子引擎时 decision 为空」这个事实。

## 完整逻辑（给用户看的那一遍）

- **链路**：QQ 消息 → `src/bridge.js` 唤醒 → `buildWakePromptV2`（`:13010`）→ `corePromptLine`（`:13124`）→ `src/bridge/core-line.js:81`
  → `readUnifiedMemorySettings()` 读 `~/.dsh/coreecho/config.json`（junction → surfcore）→ `queryCore`（`core/core-terminal.js`）
  → fire：`corePromptBlock(out)` 拼进 base；shadow：`appendCoreShadow(coreShadowRecord(...))` 写 `~/.dsh/coreecho/core-shadow.jsonl` 并返回 `''`。
- **机制**：三态由两个布尔决定——`shadow`(`coreCfg.shadow === true`)、`fire`(`enabled === true && !shadow`)；两者都不成立就零成本返回 `''`。
  子引擎配置在 shadow 档被强制全开、在 fire 档按显式配置灰度（`sub()`）。`readUnifiedMemorySettings` 按文件 `mtime+size` 缓存，
  所以**改配置不需要重启**就能进下一轮唤醒；但**改代码（core-line.js）必须重启桥接**。
- **爆炸半径**：1 个进程（桥接）× 1 个读者（`buildWakePromptV2`）→ 静默风险 3 分（注入错了不影响链路跑通，只是她说话被带偏）；
  不碰密钥、不花钱、不改用户数据（telemetry 只写一行数值形状的影子记录，原文经 `sanitizeText` 脱敏）。
- **取舍**：A「只翻 `memoryCard.core.enabled`」——最小改动，但子引擎默认关，决策恒空，等于没点；B「shadow 档原封不动 + fire 档补全子引擎」
  （选这条）——让点火形态和 shadow 期**同一套引擎**，观测口径可比；C「直接删掉 shadow 分支」——推翻设计稿 §10.1 两态语义，回滚成本高。
- **生效与重启**：配置 → 下一轮唤醒即生效（mtime 缓存）；`src/bridge/core-line.js` → 重启桥接（`restart.bat`）。

## 修法

配置（`~/.dsh/coreecho/config.json`，改前备份 `~/.dsh/_backups/coreecho-config-20261206-1338-点火前.json`）：

| 键 | 改前 | 改后 |
| --- | --- | --- |
| `memoryCard.core` | `{shadow:true}` | `{enabled:true, affect:true, venueGate:{enabled:true}, predict:{enabled:true,topK:3,minSimilarity:0.15}, schema:{enabled:true}, liking:{enabled:true}, telemetry:true}` |
| `cognition.enabled` | false | true |
| `tier.enabled` | false | true |
| `emotionWeight.{fade,satiation,peakEnd,spacing,recharge}.enabled` | false ×5 | true ×5 |
| `rerank.purpose.enabled` | false | true |
| `memoryCard.brainline` | 缺省（enabled:false） | `{enabled:true, seedOnStart:true}` |
| `core.wakeRhythm.shadow` | true | false（`enforce` 早已 true） |

代码（一行门 + 一段记账，`src/bridge/core-line.js`）：

```js
const telemetry = coreCfg.telemetry === true;   // 点火后仍留决策账（默认关）
...
if (telemetry) {
  try {
    appendCoreShadow({ ...coreShadowRecord({ key, venue, relation, message: String(msgText ?? ''), out }), mode: 'fire' });
  } catch { /* 观测失败不影响注入 */ }
}
return corePromptBlock(out, { maxChars: coreCfg.maxChars });
```

**为什么加 telemetry**：fire 路径原本**一行不落**，点火当天起就再也统计不出决策分布；而设计稿 §10.4.1 的行为观察期
要拿「心里想的」决策分布跟「嘴上说的」回话对照。默认 `false` → 不配就不写，行为零变化；配了才多一行 `mode:'fire'`。

- 回滚：把 `memoryCard.core` 改回 `{shadow:true}`（或删掉 `telemetry`）→ 重启桥接。备份文件在 `~/.dsh/_backups/`。

## 验证

- 自动化：`node scripts/test-core-line.mjs` → **16/16 通过**（新增 2 条：telemetry 默认不写/开了就写 `mode:'fire'`；`coreShadowRecord` 抛错时注入不受影响）。
  `npm run test:audit` → **286/299 通过、13 条跳过、exit 0**。
- 失败路径：`appendCoreShadow` 内部吞异常并写 `[core-wiring] 影子记录写入失败`；`coreShadowRecord` 抛错时由外层 `try` 兜住仍注入——
  测试 `telemetry 记账抛错 → 注入不受影响` 钉住这条。
- 集成验证（线上真实进程 PID 32608）：
  - `GET /api/debug/prompt?full=1&key=private:2021116102` → HTTP 200，提示词 23402 字，含`【心里的倾向】`：
    `浮上来的旧事都没带上情绪分量，你还谈不上偏哪边——按眼前实情自己判断。`（零证据诚实文案）
  - 同接口 `key=group:616202223` → HTTP 200，含`【心里的倾向】`：`对着眼前这个人，你偏「回避」——想退一步（趋近度 0.3，情绪强度 0.2227）。`
  - 决策账落地（`core-shadow.jsonl` 879-880 行）：
    `2026-12-06T05:49:22.825Z | private:2021116102 | fire | 观望 | ev=3 | am=0`、
    `2026-12-06T05:49:23.107Z | group:616202223 | fire | 回避 | ev=1 | am=1`。
- **已知污染**：上面这两行 `05:49:2x Z` 是**探针**（`/api/debug/prompt`）经真实链路产生的，不是真实唤醒；
  统计 fire 分布时要按时间戳排除探针那几条（探针与真实唤醒走同一个函数，没法从数据上区分）。
- 没验证到的：真实唤醒下的注入（探针只证明函数链路通）；点火后行为变化（回话长度/主动发起率/话术占比）；margin 第二层修法未落地。

## 遗留 / 后续

- **C4 真实数据**：累积 fire 行后按「零证据 → 观望」与「margin」两档抽 20 条重判一次。
- **margin 第二层**（未拍板）：现价非观望 |Vp−Vn| 分布 <0.01 13 条、0.01–0.03 14、0.03–0.05 12；建议 `margin>=0.05` 才表态（趋近 89 / 观望 748 / 回避 41）。
- **语义召回两库不对齐**：向量索引 5843 条 vs 记忆卡 2554 条，`semanticKeyOf` 取前 60 字，卡记录对不上就退 bigram。
- **未点的非核心开关**（有意保留）：`updates.enabled=false`、`memory.qqToBili.enabled=false`、`agent.shadow=true`、`tools.sceneGate.shadow=true`。
