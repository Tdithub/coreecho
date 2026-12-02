# 抽出宿主无关运行时（runtime/ · Layer 1.5）· 2026-12-01

## 1. 这一刀为什么必要

用户 m00224 的两条口径，第二条是：**CoreEcho 的设计是桌面全局助手，目前只是临时当插件用；要的是改造，不是小修。**

对照 `docs/CORE-CENTRIC-ARCHITECTURE.md` 的分层，现状卡在一处很荒唐的地方：

- `core/` 已经是纯函数 + 显式 `paths` 注入（不读 `process.env`、不碰 `~/.dsh`）；
- 但「**跑一轮维护**」这件事长在 `plugins/coreecho/lib/memory-card.js` 里（734 行）：它读 `readUnified()`、解析角色目录、写 `backupFile()`、清 `promptCache`、发 owner 通知。

于是出现一个结构性悖论：**核心能算，却跑不起来**；想把核心搬到桌面上，第一步竟是要去抄插件壳。这不是「再抽几个函数」能解决的，缺的是**组合根**——谁负责把 `paths / config / now / log / 模型回调` 凑齐，按对顺序调 core，并对外给出只读的决策面。

## 2. 两条路线的比较（AGENTS 1.2：先比较再动手）

| 路线 | 做法 | 为什么不选 / 为什么选 |
| --- | --- | --- |
| A. 把插件壳「桌面化」 | 让 `plugins/coreecho/lib/memory-card.js` 兼容脱离 DSH | ❌ 那是小修，且方向反了：壳里塞满 QQ/B站/设置页/通知，桌面宿主等于要先装一个假 DSH |
| B. 新增 `runtime/` 组合根，插件壳逐步委托 | 路径解析 + tick 编排 + 只读决策面独立成宿主无关层 | ✅ 选这条。三种宿主共用一份代码；「不许回头连宿主」可以用静态扫描钉死，不靠人记 |

选 B 还有一个现实收益：**桌面能不能跑，今天就能验证**。临时目录里 ingest→tick→decide→renderBlock 全走一遍，不需要先造一个托盘程序。

## 3. 新增与修改

| 文件 | 内容 |
| --- | --- |
| `runtime/paths.js`（新） | `resolveRuntimePaths(dataDir)`。记忆卡路径**委托** `core` 的 `resolveMemoryCardPaths()`，不手抄 |
| `runtime/index.js`（新） | `createCoreRuntime({dataDir, paths, memoryPaths, config, now, log, refineEmotion, runtimeSharing, readInboxLines, readBiliEntries, inboxMaxBytes})` → 冻结对象 |
| `runtime/README.md`（新） | 面、三条刚性、已知边界 |
| `scripts/test-core-runtime.mjs`（新） | 23 项断言，见 §4 |
| `src/{perceive,brainline,gist,forever}.js`（改） | `privacy.js` 的 import 从 `../plugins/coreecho/lib/` 改指 `../core/support/`（同一模块实例，见 §6） |
| `scripts/test-audit.mjs`（改） | 挂上 `test-core-runtime.mjs` |
| `plugins/coreecho/lib/memory-card.js`（改） | `runMemoryCardMaintenance` 把四步委托给 `createCoreRuntime().tick()`，壳只留宿主的活（见 §8） |

runtime 面：

```
createCoreRuntime → { version, paths, engine, service,
  snapshot, status, decide, renderBlock,        // 只读
  ingest, tick, startTick, close }              // 写（唯一写者）
```

`tick()` 顺序与插件壳一致：**maintain →（`refineEmotion !== false` 且有 judgeQueue 才）refine → reconsolidate → affect → 有变动才 saveMemoryCardOutputs**。后三步都是 core 的纯函数，顺序不能换（三个都会改 W，后者吃前者的结果）。

`tick()` 的失败语义分两档（这是把它交给宿主的关键）：

- **maintain 失败** = 真失败 → `{ok:false, code:'tick.maintain-failed', error, hint}`，不抛；
- **三步微调失败** = 不中断（主流程已经落盘了）→ 记进 `errors.{refine|reconsolidate|affect|save}`，`ok` 仍为 `true`；不许静默。

返回值还有 `raw`（core 的原始维护结果，宿主用它做 `addedQq`／`fullStatus`／shadow 审计）与 `saved`（本轮是否因微调二次落盘）。

## 4. 验证（实测）

```
node scripts/test-core-runtime.mjs        → core-runtime OK (23 项)
npm run test:audit                        → 168/188（基线 167/187，+1 即本测试）
                                            20 条失败名单与基线逐名一致，无新增红
```

23 项分五节，各自钉的是不同的坑：

1. **静态边界**：runtime/ 的每条 import 必须在白名单（core 门面 / src 契约 / runtime 自己 / node 内建）；代码里不许出现 `plugins/`、`bridge`、`dsh`、`snowluma`。
2. **路径解析**：三个入口都不给时直接抛；顶层键齐备；记忆卡路径与 core **逐键相等**（学自 `test-memory-paths-align.mjs` 的教训：漏键不崩，是静默停摆）；`memoryPaths` 口子按宿主给的表走、root 取记忆目录上一级。
3. **端到端**：临时目录真跑；快照深冻结；`tick` 并发第二次返回 `tick.busy`。
4. **只读面**：`service` 不暴露写通道；`decide` 跑前后卡文件 size+mtime 不变；**默认关**（`meta.disabled:true`）与**点火档**（打开 `core.enabled + predict + liking` 后给出 decision 和召回记忆）各测一次。
5. **失败可见**：把 `memory-card.json` 换成目录，`tick` 必须返回 `{ok:false, code:'tick.maintain-failed', error, hint}`，不抛不吞。
6. **给宿主的接口**：`tick` 要带回 `raw`（原始维护结果，壳靠它拼 `addedQq`/`fullStatus`）与 `errors`（微调失败）；`refineEmotion:false` 只跳过重判、不拖垮整轮。

另跑了 12 个相关旧测试（perceive / brainline / brainline-host / brainline-bugfix-regression / gist / forever / forever-host / core-boundary / core-rev-sync / core-line / core-wiring / core-contract），**全绿**。

## 5. 开发过程里踩到的两个坑（写进测试注释了）

**坑一：注释里的 `/*` 会吃掉代码。** 给测试写「不许 import `plugins/**`」这种说明时，`/*` 被块注释正则当成开口，一路吃到后面某个 JSDoc 的 `*/` —— 整个 import 区被吞，测试以为是空文件。修法：`stripComments` **先剥整行 `//` 注释**（头注释没了），再处理块注释；不要先跑 `/\*[\s\S]*?\*\//`。

**坑二：收件箱喂对象 ≠ 喂行。** `core` 的 `ingestInboxLines` 自己 `JSON.parse(raw)` 每一行；runtime 一开始把行解析成对象再传下去，结果每行都 parse 失败被静默跳过。症状极具迷惑性：`tick.ok === true`，但卡里**一条记录也没有**（`counts.qq === 0`）。这就是「端到端必须真跑」的理由——静态检查、类型检查、单元测试全都发现不了它。现在 runtime 只搬运原始行，解析与容错全归 core。

## 6. `privacy.js` 反向依赖的修法

`src/perceive.js`、`src/brainline.js`、`src/gist.js`、`src/forever.js` 原本写的是：

```js
import { sanitizeText } from '../plugins/coreecho/lib/privacy.js';
```

而 `plugins/coreecho/lib/privacy.js` 本身只有 2 行：`export * from '../../../core/support/privacy.js'`，并注明「原 specifier 不带 rev，保证模块实例唯一（core-terminal 也走同一份）」。

所以直接改指 `../core/support/privacy.js` 是**同一个模块实例**，行为零变化；收益是感知/脑线/gist/forever 这层不再反向指向插件壳，之后它们才能跟着核心一起搬到桌面上。（`test-core-rev-sync` 只对 `plugins/`、`src/`、`core/` 的 rev 做要求，privacy 是既有的无 rev 例外。）

## 7. 边界在哪（别指望这一层做了更多）

- 备份轮转、owner 通知、`promptCache`、shadow 审计行**仍留在插件壳**——那些是宿主服务，不是核心。
- `renderBlock` 只渲染不落盘；「最近一次落盘副本」是宿主的事。
- 收件箱默认只读尾巴 4 MB；轮转由写入侧负责。
- **本层不做**情绪再激活接线、unconscious 出池、context-continuity / persona-review 的 LLM 基建——那是后续独立的活，别混进这一刀。
- **W 值（λ0 = 0.01、forgetting.enabled = true）是用户拍板值**，与 spec-sync 一样，本层一律不动。

## 8. 插件壳委托给 runtime（已做）

`plugins/coreecho/lib/memory-card.js:409 runMemoryCardMaintenance` 原来是：串行化 → 关档清块 → 每日备份 → `maintainMemoryCard(...)` → 写 shadow 行 → 自己按顺序调 `refineEmotionWeights` / `reconsolidateFromHistory` / `refreshAffectWeights`（每步后各自 `saveMemoryCardOutputs` 并重置 `promptCache`）。现在中间那一段换成一次 `tick`：

```js
const runtime = createCoreRuntime({
  memoryPaths: pathsNow(),          // 随角色切换，每次现算（插件才知道「当前角色」）
  config: { memoryCard: config },
  now: () => now,
  readInboxLines, readBiliEntries,  // 插件版读取器：inbox 多代轮转 + 锁 + 截尾 4000 行
  runtimeSharing,                   // 私聊读群记忆的白/黑名单（宿主策略）
  refineEmotion: true,
});
const tick = await runtime.tick({ forceDecay, mood: currentMoodValence(now) });
```

壳里仍然留着、也必须留着的：`config.enabled === false` 的清块分支、每日备份与坏卡快照、`promptCache` 重置、shadow 审计行（写 `forgetting-shadow.jsonl`）、`memoryCardStatusNow` / `fullMemoryCardStatus` 的对外字段。`tick.ok === false` 时按旧语义抛 `Error`（带 `code` / `hint`），调用方（`index.js:880/1374/1534/1756`、`compactMemoryCardNow`）一行都不用改。

两处**行为差异**（已确认无消费者依赖）：

1. 二次落盘从「每步一次」变成「全部微调跑完后一次」——`savedAfterRefine/Recon/Affect` 三个字段随之删除（grep 全仓无消费者，仅 `memory-card.js` 内部自用）。
2. shadow 行从「maintain 之后、refine 之前」挪到「tick 之后」。它读的是 `tick.forgetting`（即 maintain 的 `result.forgetting`），内容不变。

顺带清掉 5 个因此不再使用的 import（`maintainMemoryCard` / `collectEmotionJudgeQueue` / `refineEmotionWeights` / `refreshAffectWeights` / `reconsolidateFromHistory`）——插件不再直接编排核心步骤，这正是这一刀的目的。

验证：`plugins/coreecho/scripts/test-memory-card-api.mjs`（OK）、`scripts/test-memory-card-throttle.mjs`（OK，多次传 `now` 的节流护栏）、`test-memory-card.mjs` / `test-forget-v2-wiring.mjs` / `test-emotion-fade.mjs` / `test-person-decay.mjs` / `test-injection-observe.mjs` / `test-memory-paths-align.mjs` 全绿，`npm run test:audit` 仍 **168/188**（20 条存量红逐名一致，其中 `test-memory-card-wiring` 本来就是红的：它断言的是旧 `plugins/**` 源码文本）。

## 9. 下一步（桌面核心的剩余活）

1. **桌面宿主**：`startTick()` + 一个托盘入口 + `%APPDATA%/coreecho` 数据目录；角色目录解析要一起搬（`src/character-persona.js` 现在还在 `src/`，属第二层）。
2. 命令总线（架构稿 Phase 4）、`src/bridge.js` 的三波拆分（Phase 5）。
3. `runMemoryCardMaintenance` 每轮现建一个 runtime（无 IO，成本可忽略）；桌面宿主应建**一个**长生命周期实例，插件壳切角色时再重建——两处都要守住「唯一写者」。

## 10. 回滚

本刀相对 **f3a76d1**（spec-sync）为 **+4 文件新、4 文件改**（runtime 两个、测试一个、audit 名单一个，外加插件 memory-card.js）；回滚只影响「核心由谁编排」，**不影响任何线上记忆数据**：除测试用的临时目录外，没有写过任何真实数据目录。

- 不想用 runtime：删掉 `runtime/`、`scripts/test-core-runtime.mjs`，并从 `scripts/test-audit.mjs` 名单里去掉该项。
- 不想动 privacy 指向：`git checkout -- src/perceive.js src/brainline.js src/gist.js src/forever.js`（四种都指向同一模块，回退也不会改变行为）。
- 插件不想委托：`git checkout -- plugins/coreecho/lib/memory-card.js`（回到自己按顺序调 core 的旧写法，runtime 仍可独立使用）。

## 11. 交接

- 当前提交落在 **`feat/emotion-v50`** 工作树（本会话一直在该分支上，与 spec-sync 同一条线；未碰 `dev`，未 bump 版本，未打 tag，未推远程）。
- 正式发布前仍需在发布分支合并 `dev` 并按 `docs/RELEASE-QUEUE.md` 的批次走。
