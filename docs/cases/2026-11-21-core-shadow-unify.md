# 案例：shadow 观测统一 —— 一处写、脱敏、带门禁

- 日期：2026-11-21
- 分支：`feat/core-contract`（接在 rebase 合流 `9fd6dfb`、schema 延迟修复 `9fd776a` 之后）
- 标签：[localpatch:core-shadow-privacy]
- 关联：docs/CORE-CENTRIC-ARCHITECTURE.md §10.5、docs/cases/2026-11-21-core-shadow.md

## 现象

shadow 观察期已经有**两套互不一致的实现**同时在写 `~/.dsh/coreecho/core-shadow.jsonl`：

1. 另一会话的 bridge 直写（`src/bridge.js:15986` → `coreShadowRecord` v1）：
   `message` 直接 `slice(0,120)` 留原话、`memories[].text` 截 60 字原文——**手机号/密码会原样落盘**；
2. 本会话的记忆摄取 tick 观测链（`plugins/coreecho/lib/core-shadow-observer.js`）：
   有脱敏，但挂在「每 10 分钟摄取」而不是「她真的醒来要说话」，记的是没人看的决策。

用户拍板（m00903）「**按照我们现在的吧**」：留我们的脱敏口径，观测点统一在 bridge 真实唤醒处。

## 根因

- 两会话并行推进 shadow，rebase 后两份代码并存，同一文件两种行格式，汇总必然混。
- 旧 bridge 直写的行**没有 `v` 字段**——不能靠版本号识别，只能靠字段特征。
- 真正缺的硬约束：**观测文件里一个字都不该是原文**。记忆卡原文可能含主人私聊，
  截断不等于脱敏。

## 完整逻辑

```
唯一观测点：src/bridge.js corePromptLine（真实唤醒节拍）
   └─ shadow 分支：appendCoreShadow(coreShadowRecord({key,venue,relation,message,out})) → return ''
                        │
                        ▼
        src/core-terminal.js coreShadowRecord v2
          · message → sanitizeText(maxChars:200)：严重命中整条丢，只记 textDropped 原因
          · memories[] → 只留 {valence,weight,confidence}，**text 字段不存在**
          · liking.target 纯数字（QQ号）→ '[编号]'
                        │
                        ▼
        scripts/summarize-core-shadow.mjs（npm run core:shadow:report）
          · 三格式归一（bridge-legacy / observer-v1 / v2），识别靠字段特征
          · 分布统计 + 点火门禁 C1–C4（对齐设计稿 §10.3）
```

退役链路：`plugins/coreecho/lib/index.js` 不再 `createShadowObserver`、不再传 `onIngested`；
`core-shadow-observer.js` / `observeShadow()` / `memory-card.js` 的 `onIngested` 形参保留在树里
（独立测试仍覆盖，未来桌宠侧可复用），但**没有任何生产调用方**。

## 修法

| 文件 | 改动 |
| --- | --- |
| `src/core-terminal.js` | `coreShadowRecord` → v2：`sanitizeText` 脱敏 + 记忆去原文 + QQ 号打码 |
| `plugins/coreecho/lib/index.js` | 删观测块（约 25 行）+ 两个 import；timer 不再传 `onIngested` |
| `scripts/summarize-core-shadow.mjs` | 重写：三格式兼容 + C1–C4 门禁 + 旧格式明文警告 |
| `scripts/test-core-wiring.mjs` | 断言 v2 口径：`memories[0].text === undefined`、`target==='[编号]'`、PII 整条丢 |
| `scripts/test-core-shadow.mjs` | 金丝雀⑨改写：宿主不许挂第二套；bridge shadow 分支只许记+返回空 |

## 验证（沙盒）

| 检查 | 结果 |
| --- | --- |
| `test-core-shadow` / `test-core-wiring` / `test-core-contract` / `test-core-service-wiring` | 全 OK |
| `test-core-terminal` 16 / `test-schema` 18 / `test-memory-card` 36 | 全过 |
| `test-core-rev-sync` | ✅ 通过 |
| 汇总脚本对真实 `core-shadow.jsonl` | 识别 `bridge-legacy:6`，门禁 2/4，报旧格式明文警告 |
| 汇总脚本对三格式混合夹具 | 三种格式各 1 行全部正确入统，坏行跳过 |
| 全量审计 `npm run test:audit` | **155/180**，25 个失败与主检出 local@0288509 基线**逐项完全一致**，零回归 |

新增 PII 断言：含「手机号 13812345678 + 密码 hunter2」的消息，`text` 必须为空、
`textDropped` 必须有原因、整条 JSON 里不得出现这两个串。

### 实测（未做）

按 §11.1 守则显式记「未做」：本次只跑沙盒。真实环境生效需**重启 QQ 桥接**（bridge 只在启动时
加载代码），重启动作留给发布窗口；重启后验证步骤：① 等她真被叫醒说话，② 确认
`core-shadow.jsonl` 出现 `v:2` 行且无 `message` 字段、记忆条无 `text`，③ `npm run core:shadow:report`
格式分布里 `v2` 占比上升、`bridge-legacy` 不再增长，④ 线上 QQ 唤醒/发送行为零变化。

## 踩坑

1. **金丝雀误报自己**：断言窗口取 `if (shadow) {` 后 400 字符，把紧随其后 enabled 档的
   `return corePromptBlock(...)` 框了进来，报「shadow 分支出现行为驱动」。修法：截到 shadow 分支
   自己的 `return '';` 为止。教训：源码金丝雀的取样窗口必须精确到语句，不能按字符数拍脑袋。
2. **旧数据无版本号**：真实 6 行全是 `v:undefined`，第一版归一逻辑 `row.v ?? 1` 把它们全标成
   observer-v1，格式统计失真。改成按 `ts`/`at`/`prediction` 嵌套形态识别。

## 回滚与残余

- 回滚：revert 本次提交即回到双口径（不建议——那是泄漏口）；观测文件可直接删，无迁移。
- 残余：
  - 现存 6 行旧格式明文仍在 `~/.dsh/coreecho/core-shadow.jsonl`，**建议归档旧文件**再继续观察；
  - `observeShadow`/`core-shadow-observer.js` 目前无生产调用方，留作未来桌宠侧的观测件；
  - 真实环境生效需**重启 QQ 桥接**（bridge 只在启动时加载代码），本案例未做实测重启。

## 发布交接块（可直接转发）

> **改动**：shadow 观测统一为一处写（bridge 真实唤醒处），口径换成脱敏版 `coreShadowRecord` v2；
> 退役记忆摄取 tick 那套第二观测链；汇总脚本兼容三种历史格式并输出点火门禁 C1–C4。
> **是什么**：堵掉「观测文件里落原话/手机号」的泄漏口，同时让观察期数据可信、可判读。
> **怎么生效**：代码在 `src/bridge.js`，需重启 QQ 桥接；配置 `memoryCard.core.shadow=true` 不变。
> **怎么验证**：`npm run test:core-shadow`、`npm run test:core-wiring`；`npm run core:shadow:report`。
> **怎么回滚**：revert 本提交；或直接删 `~/.dsh/coreecho/core-shadow.jsonl`。
> **风险**：低——shadow 只写文件不注入 prompt，金丝雀禁止 shadow 分支出现任何注入/发送调用。
