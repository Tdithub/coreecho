# runtime/ —— 宿主无关运行时（Layer 1.5）

> 一句话：**「核心怎么跑起来」从这里往下，不再依赖 DSH 插件。**
> 插件壳只是它的第一个宿主；桌面托盘、CLI、以后的主程序用同一份代码。

## 为什么有这一层

`core/` 是纯函数 + 显式 `paths` 注入，本身不读环境变量、不碰 `~/.dsh`。可「跑一轮维护」这件事
以前长在 `plugins/coreecho/lib/memory-card.js` 里：它读 `readUnified()`、解析角色目录、
写 `backupFile()`、清 `promptCache` —— 全是 DSH 插件才知道的东西。于是核心再纯，也搬不走。

这一层只做三件事：

1. **数据放哪** —— `resolveRuntimePaths(dataDir)`；
2. **按什么顺序调 core** —— `tick()`（维护 → 情绪重判 → 重巩固 → 好感重算）；
3. **对外一张只读脸** —— `decide()` / `snapshot()` / `status()` / `renderBlock()`。

进程、平台、窗口、托盘、定时器、通知一概不管（`startTick` 只是给没有调度器的宿主一个可选的小表）。

## 面

```js
import { createCoreRuntime } from './runtime/index.js';

const rt = createCoreRuntime({
  dataDir: 'C:/Users/<you>/AppData/Roaming/coreecho', // 三选一，见下「路径从哪来」
  config: { memoryCard: {}, core: { enabled: false } }, // 与 readUnified().config 同形
  now: Date.now,        // 可注入（测试用固定时间）
  log: () => {},        // 可注入（不写文件、不打印，除非宿主给）
  refineEmotion: true,  // false = 跳过「情绪重判」步（宿主没有模型时）
  runtimeSharing: {},   // 私聊读群记忆的白/黑名单（宿主策略，核心不自己读 QQ 配置）
  readInboxLines: null, // 不给就自己读 paths.memory.inbox 的尾巴（原始 JSONL 行）
  readBiliEntries: null,
  readMood: null,       // 可选：给 () => ({V, Vcp, Vcn})，decide 才会算「想起之后的心境」
});

await rt.tick();                 // 写：跑一轮维护
rt.ingest({ ... });              // 写：收一条事件进收件箱（唯一入口）
rt.snapshot();                   // 读：深冻结卡副本
rt.status();                     // 读：契约状态 + 卡片状态
rt.decide(envelope);             // 读：决策（所有表面共用）
rt.renderBlock({ platform });    // 读：渲染注入块（不写盘）
const t = rt.startTick({ intervalMs: 60_000 }); t.stop();
rt.close();
```

### 路径从哪来（三选一）

| 入口 | 给谁用 |
| --- | --- |
| `dataDir` | 桌面宿主：一个固定数据根（`%APPDATA%/coreecho`），运行时自己算全表 |
| `paths` | 宿主自己就是路径权威（已有 `resolveRuntimePaths()` 的结果），整份交进来 |
| `memoryPaths` | **插件宿主**：记忆目录随「当前角色」切换（`characters/<id>/memory`），只交记忆那一张表 |

第三种是关键：**运行时不知道「角色」这个概念**，角色是宿主的事。插件壳每次维护把
`activeMemoryPaths()` 交进来即可，桌面宿主则永远走 `dataDir`——同一份代码服务两种布局。

`tick()` **不抛**，失败分两档：

- **maintain 失败**（数据目录不可写 / 卡坏了 / 收件箱读不了）→ `{ ok:false, code:'tick.maintain-failed', error, hint }`；宿主该把 `hint` 显示给人看，而不是重试到天亮。
- **三步微调失败**（refine / reconsolidate / affect / save）→ 不中断，`ok` 仍为 `true`，错误记在 `errors` 里（`errors.refine` 等）。主流程已经落过盘了，不该因为一次权重微调失败就当作整轮失败；但也**不许静默**。

返回值里另有 `saved`（本轮是否因微调二次落盘）与 `raw`（core 的原始维护结果：`addedQq/addedBili/full.status/forgetting` 都在里面，宿主做审计要用）。

> 插件壳 `runMemoryCardMaintenance` 就是照这个约定接的：`ok:false` 时抛带 `code`/`hint` 的 Error，`ok:true` 时用 `raw` 把旧字段（`addedQq`/`fullStatus`/`card`）原样拼回去，调用方一行没改。

## 三条刚性

| # | 铁律 | 谁来守 |
|---|------|--------|
| 1 | 只 import `core/index.js?rev=…` 与 `src/core-contract.js?rev=…`；**不许** import `plugins/**`、`src/bridge.js` | `scripts/test-core-runtime.mjs` §1 静态扫描 |
| 2 | 唯一写者：只有 `tick()` / `ingest()` 写盘；`decide`/`snapshot`/`status`/`renderBlock` 只读 | 同上 §4（跑前后比对卡文件 size+mtime） |
| 3 | IO 全部依赖注入（`now`/`log`/`refineEmotion`/`runtimeSharing`/`readInboxLines`/`readBiliEntries`/`readMood`），默认值不联网、不读环境变量 | 同上 §3（临时目录端到端） |

### `readMood` 与 `reactivation`（情绪再激活，设计稿 v24 第④步）

`decide()` 是只读的，但「想起这些之后我此刻是什么心境」这件事，核心能算——设计稿
`recall_with_feedback` 的算术是 `new_V = clamp(ρ·V_cur + γ·mean(唤起), 0, 1)`，`ρ=0.9`、`γ=0.3`。

所以 runtime 给的是一条**可选**的线：宿主给了 `readMood`，`decide()` 就把心境注入
`envelope.context.mood`，返回里多一个 `reactivation`：

```js
{ applied: true,
  before: { Vcp: 0, Vcn: 0.4, V: -0.4 },
  after:  { Vcp: 0.02, Vcn: 0.36, V: -0.34 },
  delta:  { Vcp: 0.02, Vcn: -0.04, V: 0.04 },
  rho: 0.9, gamma: 0.3, count: 3, renderLine: true }
```

- **算完由维护环落盘，不是这里**：`after` 出来之后进**心境邮箱**（`src/affect-mailbox.js`），
  下一次 `tick()` 用 `takeAffect()` 取走，交给 `maintainMemoryCard({moodValence})` 写进
  `card.moodValence` —— 那是全仓唯一写 V_cur 的地方。`decide()` 自己仍旧**不写盘**。
  想知道为什么这么绕，见 [`docs/cases/2026-12-01-mood-single-writer.md`](../docs/cases/2026-12-01-mood-single-writer.md) §3。
- **谁说了算**：`currentValence()` **卡优先**（`card.moodValence` 有戳就用它），`readMood()` 只是
  「卡里从没写过」时的先验。原来唯一的心境源 `state/mood.json` 会被 `decayMood` 抹平
  （每 6 小时 −15、跨日 ×0.3），实测 2026-12-01 那份已经 18 天没动、强度归 0。
- 不给 `readMood`、卡与先验都没有 / 读的时候抛错 → `reactivation: null`，决策照旧（读心境失败不该弄坏回话）。
- `tick()` 返回里多了两个字段：`valence`（本轮落盘后的 V_cur，没写过就是 `null`）、
  `valenceWritten`（本轮实际写进去的那份，没交接就是 `null`）。
- 关掉：`config.core.reactivate.enabled = false`。
- 注入块那一句「【这会儿的心气】…」由 `config.core.reactivate.line` 控制（默认 `true`）；
  重排层那一句由 `config.memoryCard.rerank.reactivate.line` 控制（默认 `false`）。

## 写者互斥（`runtime/lock.js`）

「唯一写者」在**代码**层是约定，在**进程**层要靠锁：两个宿主跑同一个数据目录时，后写的会把先写的记忆整段抹掉，
而且一声不响。所以写盘的一方（常驻、`--once`）先拿 `state/core.lock`：

```js
import { acquireLock } from './runtime/lock.js';
const lock = acquireLock(path.join(paths.stateDir, 'core.lock'), { host: 'desktop', log });
if (!lock.ok) { /* lock.busy（别人在写） / lock.unwritable（目录不可写） */ }
lock.release(); // 只删自己的锁
```

- 独占创建（`wx`）+ 存活探测：持有者进程已死 → **接管**陈旧锁并写日志（不需要人手工删文件）；
- 同一 pid 重入按接管处理（不锁死自己）；锁内容被写坏也按接管处理，同样留日志；
- 只读的一方（`decide`/`status`）**不拿锁**——只读不该抢写权；`--status` 会如实报 `locked: true/false`。
- 它不给 SMB/网络盘兜底，也不拦绕过 runtime 的野生写者。

## 已知边界（写给下一个接手的人）

- **备份轮转、owner 通知、`promptCache`、shadow 审计行**仍在插件壳里 —— 那些是「宿主服务」，不是核心。桌面宿主想有，就得自己实现（或这一层以后加可选的 `host` 回调）。插件壳现在委托 `tick()` 跑核心那四步，这四样仍由插件自己做；见 `docs/cases/2026-12-01-core-runtime-extraction.md` §8。
- **`renderBlock` 不写盘**：注入块的「最近一次落盘副本」是宿主的事（插件用 `engine.save`）。
- **收件箱只读尾巴**（默认 4 MB）：关几周再开的桌面助手可能攒出几十 MB，整份读进来只会打满内存；
  更老的事件在上一轮维护里已经入过卡。
- **`lambda0` / `forgetting.enabled` 是用户拍板值**（0.01 / true），别当「与设计稿不一致」去改回 0.02 / false。
- **F3 定位（2026-12-02 更新）**：`context-continuity` / `persona-review` 的 LLM 回调基建已经有了
  （`src/bridge/llm-line.js` + `src/bridge/review-line.js`），但它们的入口是**桥接的显式 HTTP 端点**
  （`POST /api/memory/review`，`kind:'persona'|'context'`），不是这一层的自动路径。
  为什么不接进会话滚动：滚动是宿主壳的事，压缩要等模型、写回要落盘，两件事都不该塞进同步的
  `tick()`；真正要开的时候是把「等模型拿到摘要」放在宿主维护环里，而不是在这一层开一条异步 IO 的路。
  `unconscious` 现在**有出口了**（`core/forgetting-curve.js` 的 `extinctionStep` / `extinctionRevival`
  + `core/memory-card.js:3030 exposeSuppressed`，一次唤醒最多放两条，四道闸见
  [`docs/cases/2026-12-02-extinction-revival.md`](../docs/cases/2026-12-02-extinction-revival.md)）。
- **知识图**现在落 `card.knowledgeGraph`（`core/mind-model.js` kgToJSON/kgFromJSON/learnFromRecords），
  睡眠巩固里跑模板抽取；LLM 抽取（`llmExtractAsync`）留了函数但没接自动路径——
  落卡是宿主维护器的单写者职责。见 [`docs/cases/2026-12-02-knowledge-graph-f1.md`](../docs/cases/2026-12-02-knowledge-graph-f1.md)。
- **心境写者还没收敛**：`reactivation.after` 现在只报数，没人写回 `mood.json`。要让心境真跑起来，
  得先定「谁是心境的写者」（建议插件壳维护环，带 `source` 审计），见
  [`docs/cases/2026-12-01-emotion-reactivation.md`](../docs/cases/2026-12-01-emotion-reactivation.md) §8。

## 验证

```bash
node scripts/test-core-runtime.mjs            # 26 项
node scripts/test-core-lock.mjs               # 7 项（写者互斥）
node scripts/test-emotion-reactivation.mjs    # 17 项（核心侧算术 + 只读边界）
```

整体回归仍走 `npm run test:audit`。