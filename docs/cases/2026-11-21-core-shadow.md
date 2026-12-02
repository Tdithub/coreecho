# 案例：Phase 2 前置 —— core 终端 shadow 观察期（算但不点火）

- 日期：2026-11-21
- 分支：`feat/core-contract`（Phase 0 契约 `123e709`、Phase 1 接线 `7c6cc8c` 之后的第三步）
- 标签：[localpatch:core-shadow]
- 关联：docs/CORE-CENTRIC-ARCHITECTURE.md §10 Q1 / §10.3、docs/cases/2026-11-21-core-service-wiring.md

## 现象

Q1（`queryCore` 何时默认开）拍板为「**先 shadow 跑一段时间观察**」，但当时终端只有两态：
`enabled:false`（直接短路，什么都不算）和 `enabled:true`（算且改变行为）。中间那档
「算出来但不影响任何行为」不存在，于是「观察」无处落地——要么不点火看不到数据，
要么直接点火赌一把。

## 环境

- 工作树 `C:\Users\Muxi\coreecho-core-contract`（branch feat/core-contract）
- 新 worktree 复现清单见 §10.2（junction `node_modules` + 拷 gitignored 的 `config.json`）
- 守则 §10.1：**沙盒先验证测，绿了再实测**；case 必须分沙盒/实测两栏

## 根因

1. `src/core-terminal.js` 的开头是硬短路：`if (cfg.enabled !== true) { meta.disabled = true; return }`。
   没有第二档，观察期无路可走。
2. 即使能算，也没有地方落盘——`queryCore` 是纯函数，谁来调用、按什么节拍调用、记哪些字段都没定，
   等于「影子跑完就蒸发」。
3. 观测一旦随手接进真实链路（唤醒判断 / 发送内容），性质就变了：那不是 shadow，是没声明就点火。
   所以必须有一条机制层面的界线，而不是口头约定。

## 完整逻辑

### shadow 与 enabled 必须走同一条代码路径

这是本改动最重要的设计判断。如果 shadow 走一条「简化版」路径，观测到的就不是将来要开的那套，
观察期白跑。落地为 `src/core-terminal.js` 的 `running` 判定：

```js
const running = cfg.enabled === true || cfg.shadow === true;
if (!running) { out.meta.disabled = true; return out; }
out.meta.shadow = cfg.enabled !== true && cfg.shadow === true;
if (cfg.shadow === true) out.meta.enabled = true; // 管线确实在跑，如实报告
```

三档语义与 `test-core-shadow.mjs` 第 ② 段的不变式（**shadow 与 enabled 的
affect/decision/prediction 必须 deepEqual**）：

| 配置 | `meta.disabled` | `meta.enabled` | `meta.shadow` | 决策管线 |
| --- | --- | --- | --- | --- |
| `{}` | true | false | — | 短路 |
| `{shadow:true}` | 无 | true | **true** | 完整跑，结果只用于观测 |
| `{enabled:true}` | 无 | true | false | 完整跑，结果驱动行为 |
| `{enabled:true, shadow:true}` | 无 | true | false | 真开优先，shadow 恒 false |

### 四条边界（写在 `core-shadow-observer.js` 头注释里）

```
plugins/coreecho/lib/core-shadow-observer.js
  record() ─┬─ meta.disabled === true → 直接 return false（关着不记噪音）
            ├─ sanitizeText(text, {maxChars:200})  严重命中 → text:'' + textDropped:原因
            ├─ 白名单取字段（decision 只留平面键，嵌套对象一律不进）
            └─ appendFileSync(..., mode 0o600) 超 4MB 先滚 .1；写失败 disabled=true 只报一次
```

1. **零行为影响**：只写观测文件，绝不改配置/写记忆卡/碰 inbox；结果不外传。
2. **有上限**：单文件 4MB，满滚 `.1`，只留一份历史（抄 `src/context-telemetry.js` 的 rotation 写法）。
3. **先脱敏再落盘**：记「决策形状」不记原话；严重命中整条丢，只留 `textDropped` 原因用于统计拦截率。
4. **写失败即静默停**：观测失败不许影响她说话——`disabled=true`，只 log 一次，不重试风暴。

### 触发点为什么选记忆卡摄取

`startMemoryCardTimer({ onIngested })` 里用 before/after 的 record id 差集算增量：

```js
const beforeIds = new Set((loadMemoryCard(pathsNow())?.records ?? []).map((r) => r.id));
const result = await runMemoryCardMaintenance();
const fresh = result.card.records.filter((r) => !beforeIds.has(r.id));
if (fresh.length) onIngested(fresh);   // 外面包 try/catch，观测失败不影响维护
```

理由：inbox 由 **QQ 桥接进程**写，本进程只定期摄取；shadow 必须挂在真正发生摄取的地方，
节拍才跟真实交互一致。走 `appendMemoryInboxEvent` 就要改 `src/bridge.js`（另一会话在途改动），
违反隔离原则。每条记录一次决策，**上限 5 条/轮**（补历史时不至于把观测文件瞬间灌满）。

### 汇总查询

`scripts/summarize-core-shadow.mjs`（`npm run core:shadow:report`）：记录数 / 时间跨度 /
venue 分布 / 情绪档分布 / 记忆可见率 / 预测均值 / **决策动作分布** / 脱敏丢弃原因 / 异常信号
（shadow 恒 false、记忆可见率 0%、预测全空、决策全空）。

## 修法

| 文件 | 改动 |
| --- | --- |
| `src/core-terminal.js` | +shadow 档：`running` 判定、`meta.shadow`、shadow 下 `meta.enabled=true` |
| `plugins/coreecho/lib/core-shadow-observer.js` | 新增：JSONL 观测器（脱敏/滚动/静默停） |
| `plugins/coreecho/lib/core-service-host.js` | 追加 `observeShadow({service, observer, envelope})`（唯一允许在真实事件里调终端的地方） |
| `plugins/coreecho/lib/memory-card.js` | `startMemoryCardTimer({ log, callBridge, onIngested })` + 增量差集回调 |
| `plugins/coreecho/lib/index.js` | +观测块：创建观测器、`observeFreshMemories`（≤5 条/轮）、挂到 timer |
| `scripts/test-core-shadow.mjs` | 新增：9 段断言 |
| `scripts/summarize-core-shadow.mjs` | 新增：观测汇总 CLI |
| `package.json` | +2：`test:core-shadow`、`core:shadow:report` |

## 验证

守则 §10.1：分两栏。**实测栏未跑，见「遗留」。**

### 沙盒（已全绿）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| shadow 语义 + 观测器 | `npm run test:core-shadow` | core shadow tests OK |
| 契约本体（回归） | `npm run test:core-contract` | core contract tests OK |
| 接线（回归） | `npm run test:core-service-wiring` | core service wiring tests OK |
| rev 一致性 | `node scripts/test-core-rev-sync.mjs` | ✅ 核心引用一致性通过 |
| 全量审计 | `npm run test:audit` | 154/179，失败集合与主检出基线相同，零回归 |
| 汇总脚本（空库） | `node scripts/summarize-core-shadow.mjs` | 打印「没有观测数据」+ 提示，不抛 |
| 汇总脚本（有数据） | 3 行夹具（正常/PII/坏行） | 2 行入统、坏行跳过、`textDropped:private-topic` 计数正确 |
| 真实形状端到端 | `queryCore` → `observer.record` | `decision:"趋近"` 正确落盘（见踩坑 ①） |

新测试九段守什么：① 配置收敛（只认 `=== true`）；② 三档语义 + **shadow≡enabled 深比较**；
③ `queryCore` 不改传入记忆卡；④ 观测器 disabled 不记不建文件、嵌套 decision 不进观测；
⑤ PII 整条不留只留形状；⑥ 4MB 滚动；⑦ 写失败静默停只报一次；⑧ `observeShadow` 端到端 +
关着不记 + **字符串决策必须落盘**；⑨ 金丝雀：观测块体里不许出现
`sendMessage`/`qq_send`/`bili.`/`wake`/`startActivation`——shadow 一旦回流到行为就不是 shadow。

### 实测（待做）

1. 在合体层配置里加 `"core": { "shadow": true }`（`readUnified()` 每次现读，**不需重启**）。
2. 等记忆卡摄取（启动 8 秒后首次 + 每 10 分钟），确认 `~/.dsh/coreecho/core-shadow.jsonl` 出现行。
3. `npm run core:shadow:report` 看分布；确认线上行为零变化（QQ 唤醒/发送、B站 生物钟照旧）。
4. 观察期结束后按 §10.3 的四条翻转条件决定是否 `enabled=true`。

## 踩坑

1. **字符串决策被吞成 null（真实 bug）**：`queryCore` 的 `decision` 来自
   `predict-affect.decide()`，是**字符串** `'趋近'/'回避'/'观望'`，而观测器 `pickDecision()`
   原本只认对象（`typeof !== 'object' → null`）。结果真实 shadow 数据里决策**永远为空**，
   汇总脚本报「决策全空」。我最初的夹具手写了对象形状（`{action:'approach'}`），
   **正好把这个坑盖住**——夹具不真实的测试等于没测。修法：`typeof === 'string'` 直接留（截 200 字），
   并在测试 ⑧ 补一条「用真实 `queryCore` 产出必须落成字符串」的回归断言。
2. **PowerShell `Set-Content -Encoding utf8` 会写 BOM**：夹具第一行变成 `\ufeff{...}`，`JSON.parse` 失败，
   3 行只入统 1 行。改用 Node 写夹具（与 Phase 0 的 commit subject BOM 是同一族坑）。
3. **`--input-type=module` 与 `node -e` 的引号**：内联脚本里写中文 JSON 字符串容易在 pwsh 转义里崩，
   最终统一改成「写临时 .cjs/.mjs 文件再跑」，用完删。
4. **`paths.js` 没有 `paths` 导出**：一度写 `import { paths as hostPaths } from './paths.js'`，运行时
   `SyntaxError: The requested module './paths.js' does not provide an export named 'paths'`。
   该文件导出的是 `STATE_DIR`/`maskPath` 等具名常量。

## 回滚与残余

- 回滚：`git revert` 本次提交。shadow 是新增档位，默认 `shadow:false`，不改任何现有行为；
  观测文件可直接删除，无数据迁移。
- 残余（记 §10 清单）：
  - **Q2**：预测/图式/好感三个子模块仍默认关，shadow 期间只跑 affect + 召回（`predict.enabled`
    为 false 时 `prediction/decision` 为空，汇总会如实报「预测全空」——这是诊断信号不是故障）。
  - 补历史时一次摄取 >5 条只抽样观测前 5 条，观测样本略偏；稳态增量不受影响。
  - `describe()` 尚未暴露 shadow 开关状态（观测文件本身可查，暂不进契约）。

## 发布交接块（可直接转发）

> **改动**：core 终端新增 **shadow 档**——决策管线完整跑一遍但结果只落观测日志，不改变任何行为；
> 并新增 JSONL 观测器（4MB 滚动、先脱敏、写失败静默停）与汇总 CLI。
> **是什么**：Q1 拍板「先观察再点火」的落地步；「万物连于 core」在真正生效前的观察窗口。
> **怎么生效**：合体层配置加 `"core": {"shadow": true}`（`readUnified()` 现读，**无需重启**），
> 记忆卡每次摄取新记录即落一行到 `~/.dsh/coreecho/core-shadow.jsonl`（≤5 条/轮）。
> **怎么验证**：`npm run test:core-shadow`；`npm run test:audit` 与基线 154/179 一致；
> `npm run core:shadow:report` 查看分布与异常信号。
> **怎么回滚**：revert 本次提交（shadow 默认关，行为无变化），或删掉观测文件。
> **风险**：低——默认 `shadow:false`，开启后也只写文件；测试金丝雀禁止观测块出现任何
> 发送/唤醒调用，shadow 无法回流成行为。
