# 注入块登记：notes 全局段 + 工作台（2026-12-10）

## 背景

12-10 立了规矩：**新加注入块必须先在 `docs/CORE-CENTRIC-ARCHITECTURE.md §1.5` 登记**
（谁产、归哪档、讲什么、与谁重叠）。同一天 PC 端推了两笔，正好各加了一块：

```text
24f1b6c3 feat(notes)   plugins/coreecho-plus/host/notes.js
                      「最近两天的日记 + 整理稿锚点」→ DSH systemPrompt.section 全局段
（同日）working-memory  core/working-memory.js 工作台（我这边）
```

## 登记结果

| 块 | 产出方 | 档 | 讲什么 | 约束 |
| --- | --- | --- | --- | --- |
| 最近两天的日记 + 我整理过的 | `plugins/coreecho-plus/host/notes.js` | review | 日记 + 锚点，**全局段** | 场景感知（群聊短 / 群聊不给私密锚点 / dispatch 不给）；QQ 桥接调同一 `renderNotes`——单一来源 |
| 工作台 | `core/working-memory.js` | working | 此刻在聊什么 / 没说出口的 | 不是记忆：无 W、无分层、过期即弃 |

同时补注：【昨天】/【这周】（digest）已丢弃模板垃圾行，仍标「与日记重叠、应降级」。

## 一处核实：PC 报的「origin rev-sync 红」不成立

他们报告 `test-core-rev-sync.mjs` 在 origin/main 上是红的（过期 15 个 core 文件），
建议 bump。**实际复现结论相反**：

```text
方法：git worktree add /tmp/oc origin/main → 在该干净副本跑 test-core-rev-sync
结果：✅ 核心引用一致性通过（24f1b6c3）

原因推测：他们看到的红是 push 之前的中间态
（notes.js 里 6 处 import 还写着 v13，他们后来自己刷成 v14 才推的）。
所以不需要再补 bump，也不存在「宿主加载旧 core」的风险。
```

⚠️ 顺带一条教训：在干净 worktree 里跑审计**不能**用来判断真实通过数（缺 node_modules，
那次显示 185/205），只能用来判断**与依赖无关的守卫**（rev-sync / boundary 这类纯文件检查）。

## 单一来源确认

```text
src/bridge.js:219  import { renderNotes } from '../plugins/coreecho-plus/host/notes.js'
                   → QQ 路（桥接自己拼提示词）与 DSH 全局段**共用一个渲染器**
                   → 不会出现「两处各拼一份锚点/日记」
```

这条比我担心的双份要好：他们选了「抽一个渲染器两边都用」，而不是复制。
